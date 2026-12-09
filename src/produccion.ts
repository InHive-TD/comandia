/**
 * Producción de preparados (bases y salsas) con existencia propia.
 * Producir una tanda gasta los ingredientes (crudos u otros preparados) y sube la existencia del preparado;
 * al vender, el platillo gasta del preparado ya hecho (ver recetario.ts). El costo del preparado es el promedio ponderado
 * de todo lo que entró (producido y comprado), igual que cualquier insumo.
 */
import { ejecutar, fila, filas, type Tx } from './db.js';
import { fallo } from './errores.js';
import type { Cx } from './ordenes.js';
import { cargarInsumos, cargarPreps, costoDeLineas, gastoDeLineas } from './recetario.js';
import { costoTrasCompra, lotePorCompra, mover, redondo } from './rutas/admin/inventario.js';

export interface GastoProduccion { id: number; nombre: string; unidad: string; cantidad: number; costo: number; existencia: number; falta: boolean; basico: boolean }
export interface PlanProduccion { id: number; nombre: string; unidad: string; salio: number; tandas: number; gastos: GastoProduccion[]; costo_total: number; costo_unit: number }

/** Cuenta de una tanda: qué se gasta, cuánto cuesta y si alcanza. No guarda nada. `tandas` vacío = salió ÷ lo que rinde una tanda. */
export async function planProduccion(c: Cx, prepId: number, salio: number, tandas?: number): Promise<PlanProduccion> {
  const ins = await cargarInsumos(c); const preps = await cargarPreps(c);
  const p = ins.get(prepId);
  if (!p || !p.preparacion) throw fallo('Ese preparado no existe.');
  if (!p.conExistencia) throw fallo('Este preparado no lleva existencia propia. Actívalo en Inventario → Preparados.');
  if (!(p.rendimiento && p.rendimiento > 0)) throw fallo('Falta cuánto rinde una tanda de este preparado (en su receta).');
  const lineas = preps.get(prepId) ?? [];
  if (!lineas.length) throw fallo('Este preparado no tiene ingredientes. Captura su receta primero.');
  if (!(salio > 0)) throw fallo('Escribe cuánto salió.');
  const t = tandas !== undefined && tandas > 0 ? tandas : salio / p.rendimiento;
  const acc = gastoDeLineas(lineas, t, ins, preps);
  const ex = new Map<number, number>();
  if (acc.size) for (const f of await c.filas(`SELECT insumo_id, cantidad FROM inv_existencias WHERE sucursal_id = ? AND insumo_id IN (${[...acc.keys()].map(() => '?').join(',')})`, [c.sid, ...acc.keys()])) ex.set(Number(f['insumo_id']), Number(f['cantidad']));
  const gastos: GastoProduccion[] = [...acc].map(([id, q]) => {
    const i = ins.get(id);
    const existencia = ex.get(id) ?? 0;
    return { id, nombre: i?.nombre ?? '—', unidad: i?.unidad ?? '', cantidad: redondo(q, 3), costo: i?.costo ?? 0, existencia, falta: !i?.basico && existencia + 1e-9 < q, basico: !!i?.basico };
  });
  const costoTotal = redondo(gastos.reduce((a, g) => a + g.cantidad * g.costo, 0), 4);
  return { id: prepId, nombre: p.nombre, unidad: p.unidad, salio: redondo(salio, 3), tandas: redondo(t, 4), gastos, costo_total: costoTotal, costo_unit: redondo(costoTotal / salio, 4) };
}

/** Registra una tanda. Dentro de una transacción. Los ingredientes que falten no frenan la producción (la existencia puede quedar en negativo: avisa que falta registrar compras). */
export async function producir(tx: Tx, nid: number, sid: number, usuario: number, prepId: number, salio: number, o: { tandas?: number; caduca?: string | null; nota?: string | null } = {}): Promise<PlanProduccion & { produccion_id: number }> {
  const plan = await planProduccion({ ejecutar: tx.ejecutar, filas: tx.filas, nid, sid }, prepId, salio, o.tandas);
  const r = await tx.ejecutar('INSERT INTO inv_producciones (negocio_id, sucursal_id, insumo_id, cantidad, tandas, costo_total, costo_unit, usuario_id, nota) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [nid, sid, prepId, plan.salio, plan.tandas, plan.costo_total, plan.costo_unit, usuario, o.nota ? o.nota.slice(0, 255) : null]);
  for (const g of plan.gastos) {
    if (g.basico || !(g.cantidad > 0)) continue;   // control básico: se compra pero no se descuenta
    await mover(tx, { nid, sid, insumo: g.id, tipo: 'consumo', cantidad: -g.cantidad, costo: g.costo, motivo: 'produccion', nota: `Producción de ${plan.nombre}`.slice(0, 255), ref: r.insertId, usuario });
  }
  const nuevo = await costoTrasCompra(tx, nid, prepId, plan.salio, plan.costo_unit);   // antes de mover: necesita lo que había
  await mover(tx, { nid, sid, insumo: prepId, tipo: 'produccion', cantidad: plan.salio, costo: plan.costo_unit, nota: o.nota ?? null, ref: r.insertId, usuario, sinLotes: true });
  await lotePorCompra(tx, nid, sid, prepId, plan.salio, plan.costo_unit, o.caduca ?? null, null);
  if (nuevo > 0) await tx.ejecutar('UPDATE inv_insumos SET costo = ? WHERE id = ? AND negocio_id = ?', [nuevo, prepId, nid]);
  return { ...plan, produccion_id: r.insertId };
}

export interface PreparadoFila {
  id: number; nombre: string; unidad: string; rendimiento: number | null; con_existencia: boolean; tiene_receta: boolean;
  existencia: number; costo: number; costo_teorico: number;
  producido: { costo: number; cantidad: number } | null; comprado: { costo: number; cantidad: number } | null; ultima: number | null;
}

/** Preparados de la empresa con su existencia en la sucursal y de dónde sale su costo (producido, comprado y ponderado). */
export async function preparadosDe(nid: number, sid: number): Promise<PreparadoFila[]> {
  const c: Cx = { ejecutar, filas, nid, sid };
  const ins = await cargarInsumos(c); const preps = await cargarPreps(c);
  const r = await filas(
    `SELECT i.id, COALESCE(e.cantidad, 0) AS existencia FROM inv_insumos i LEFT JOIN inv_existencias e ON e.insumo_id = i.id AND e.sucursal_id = ?
      WHERE i.negocio_id = ? AND i.activo = 1 AND i.preparacion = 1 AND (i.sucursal_id IS NULL OR i.sucursal_id = ?) ORDER BY i.nombre`, [sid, nid, sid]);
  const ids = r.map((x) => Number(x['id']));
  const por = new Map<string, { costo: number; cantidad: number }>();
  let ultimas = new Map<number, number>();
  if (ids.length) {
    const marcas = ids.map(() => '?').join(',');
    for (const f of await filas(`SELECT insumo_id, tipo, SUM(cantidad) AS q, SUM(cantidad * costo) AS v FROM inv_movimientos WHERE negocio_id = ? AND tipo IN ('produccion', 'compra') AND cantidad > 0 AND insumo_id IN (${marcas}) GROUP BY insumo_id, tipo`, [nid, ...ids])) {
      const q = Number(f['q']); if (q > 0) por.set(`${f['insumo_id']}:${f['tipo']}`, { costo: redondo(Number(f['v']) / q, 4), cantidad: redondo(q, 3) });
    }
    ultimas = new Map((await filas(`SELECT p.insumo_id, p.costo_unit FROM inv_producciones p JOIN (SELECT insumo_id, MAX(id) AS m FROM inv_producciones WHERE negocio_id = ? GROUP BY insumo_id) u ON u.m = p.id WHERE p.insumo_id IN (${marcas})`, [nid, ...ids])).map((f) => [Number(f['insumo_id']), Number(f['costo_unit'])]));
  }
  return r.map((x) => {
    const id = Number(x['id']); const i = ins.get(id)!; const lineas = preps.get(id) ?? [];
    const teorico = i.rendimiento && i.rendimiento > 0 && lineas.length ? redondo(costoDeLineas(lineas, ins, preps) / i.rendimiento, 4) : 0;
    return { id, nombre: i.nombre, unidad: i.unidad, rendimiento: i.rendimiento, con_existencia: !!i.conExistencia, tiene_receta: lineas.length > 0, existencia: redondo(Number(x['existencia']), 3), costo: i.costo, costo_teorico: teorico, producido: por.get(`${id}:produccion`) ?? null, comprado: por.get(`${id}:compra`) ?? null, ultima: ultimas.get(id) ?? null };
  });
}

/** Activa o apaga la existencia propia de un preparado. Al activarla, si aún no tiene costo, arranca con el de su receta. */
export async function fijarExistencia(nid: number, prepId: number, activo: boolean): Promise<void> {
  const f = await fila('SELECT id, preparacion, rendimiento, costo FROM inv_insumos WHERE id = ? AND negocio_id = ?', [prepId, nid]);
  if (!f || Number(f['preparacion']) !== 1) throw fallo('Ese preparado no existe.');
  if (activo) {
    const c: Cx = { ejecutar, filas, nid, sid: 0 };
    const ins = await cargarInsumos(c); const preps = await cargarPreps(c);
    const lineas = preps.get(prepId) ?? [];
    const rend = Number(f['rendimiento'] ?? 0);
    if (!lineas.length || !(rend > 0)) throw fallo('Para llevar existencia propia, el preparado necesita su receta y cuánto rinde una tanda.');
    if (!(Number(f['costo']) > 0)) await ejecutar('UPDATE inv_insumos SET costo = ? WHERE id = ?', [redondo(costoDeLineas(lineas, ins, preps) / rend, 4), prepId]);
  }
  await ejecutar('UPDATE inv_insumos SET con_existencia = ? WHERE id = ? AND negocio_id = ?', [activo ? 1 : 0, prepId, nid]);
}
