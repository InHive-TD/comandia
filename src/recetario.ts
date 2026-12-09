/**
 * Recetario y descuento automático de inventario.
 *
 *  - Receta de un platillo = lista de ingredientes por porción. Puede tener un ajuste por sucursal (si la sucursal tiene
 *    receta propia, esa reemplaza a la general). Cada ingrediente va en cualquier unidad compatible con la del insumo
 *    (30 g aunque el insumo esté en kg) y puede llevar % de merma de limpieza (rinde 90 % → se gasta 1/0.9).
 *  - Una «preparación» (salsa, marinado…) es un insumo con su propia receta y un rendimiento: se gasta por explosión,
 *    es decir, 50 ml de salsa descuentan la parte proporcional de tomate, chile y cebolla.
 *  - El consumo se sincroniza de forma idempotente por pedido (`sincronizarConsumo`): compara lo que el pedido DEBE
 *    haber gastado según su estado con lo ya descontado y aplica solo la diferencia. Así cancelar, editar o regresar
 *    un pedido repone el inventario sin lógica especial en cada pantalla.
 */
import type { FastifyReply, FastifyRequest } from 'fastify';
import { ejecutar, filas } from './db.js';
import { type Cx, enTransaccion } from './ordenes.js';
import { convertirInsumo, leerEquiv, type Puentes } from './unidades.js';
import { devolverLotes, drenarLotes } from './lotes.js';
import { fallo } from './errores.js';

export type Cuando = 'apagado' | 'enviar' | 'listo' | 'cobrar';
export interface CfgInv { activo: boolean; cuando: Cuando; sin_stock: 'permitir' | 'frenar'; obligatorias: boolean; dias_aviso: number; desde: string | null }
export const CFG_DEFECTO: CfgInv = { activo: false, cuando: 'cobrar', sin_stock: 'permitir', obligatorias: false, dias_aviso: 3, desde: null };

export async function leerCfgInv(c: Cx): Promise<CfgInv> {
  const f = (await c.filas("SELECT valor FROM ajustes WHERE negocio_id = ? AND clave = 'inv_cfg'", [c.nid]))[0];
  let j: Partial<CfgInv> = {};
  try { j = f ? JSON.parse(String(f['valor'])) : {}; } catch { /* valor dañado: defaults */ }
  const elegido = (['apagado', 'enviar', 'listo', 'cobrar'] as const).find((x) => x === j.cuando);
  const cuando = elegido ?? 'cobrar';   // sin elección guardada: «Al cobrar» (el interruptor de Recetas sigue apagado hasta que se encienda)
  return {
    // Interruptor de la empresa: lo que ya tenía el descuento encendido antes de que existiera el interruptor sigue encendido; lo demás llega apagado.
    activo: typeof j.activo === 'boolean' ? j.activo : elegido !== undefined && elegido !== 'apagado',
    cuando,
    sin_stock: j.sin_stock === 'frenar' ? 'frenar' : 'permitir',
    obligatorias: j.obligatorias === true,
    dias_aviso: Number.isFinite(Number(j.dias_aviso)) && Number(j.dias_aviso) >= 1 && Number(j.dias_aviso) <= 60 ? Math.round(Number(j.dias_aviso)) : 3,
    desde: typeof j.desde === 'string' ? j.desde : null,
  };
}
export async function guardarCfgInv(c: Cx, cfg: CfgInv): Promise<void> {
  await c.ejecutar("INSERT INTO ajustes (negocio_id, clave, valor) VALUES (?, 'inv_cfg', ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor)", [c.nid, JSON.stringify(cfg)]);
}
/** ¿La empresa tiene Recetas encendido? (para rutas que no traen el contexto de pedidos) */
export async function recetasActivasDe(nid: number): Promise<boolean> {
  return (await leerCfgInv({ nid, filas } as unknown as Cx)).activo;
}
/** ¿El módulo (inventario + recetas) está encendido por la plataforma para esta empresa? */
export async function recetasEncendidas(c: Cx): Promise<boolean> {
  const f = await c.filas("SELECT clave, valor FROM ajustes WHERE negocio_id = ? AND clave IN ('inventario_activo','inventario_recetas')", [c.nid]);
  return f.filter((x) => String(x['valor']) === '1').length === 2;
}

export interface LineaReceta { insumo: number; cantidad: number; unidad: string | null; merma: number }
interface InsumoInfo { id: number; nombre: string; unidad: string; costo: number; basico?: boolean; conExistencia?: boolean; preparacion: boolean; rendimiento: number | null; gramos: number | null; densidad: number | null; equiv: Puentes['equiv'] }

async function cargarInsumos(c: Cx): Promise<Map<number, InsumoInfo>> {
  const m = new Map<number, InsumoInfo>();
  for (const i of await c.filas('SELECT id, nombre, unidad, costo, preparacion, rendimiento, pieza_gramos, densidad, equiv, control, con_existencia FROM inv_insumos WHERE negocio_id = ?', [c.nid])) {
    m.set(Number(i['id']), { basico: String(i['control']) === 'basico', conExistencia: Number(i['con_existencia']) === 1, id: Number(i['id']), nombre: String(i['nombre']), unidad: String(i['unidad']), costo: Number(i['costo']), preparacion: Number(i['preparacion']) === 1, rendimiento: i['rendimiento'] === null ? null : Number(i['rendimiento']), gramos: i['pieza_gramos'] === null ? null : Number(i['pieza_gramos']), densidad: i['densidad'] === null ? null : Number(i['densidad']), equiv: leerEquiv(i['equiv']) });
  }
  return m;
}
const aLinea = (f: Record<string, unknown>): LineaReceta => ({ insumo: Number(f['insumo_id']), cantidad: Number(f['cantidad']), unidad: f['unidad'] === null || f['unidad'] === undefined ? null : String(f['unidad']), merma: Number(f['merma'] ?? 0) });

/** Recetas de varios platillos para una sucursal: la propia de la sucursal si existe, si no la general. */
export async function recetasDe(c: Cx, productos: number[], sid: number): Promise<Map<number, LineaReceta[]>> {
  const out = new Map<number, LineaReceta[]>();
  if (!productos.length) return out;
  const ph = productos.map(() => '?').join(',');
  for (const f of await c.filas(`SELECT producto_id, insumo_id, cantidad, unidad, merma FROM inv_recetas WHERE producto_id IN (${ph})`, productos)) {
    const k = Number(f['producto_id']); out.set(k, [...(out.get(k) ?? []), aLinea(f)]);
  }
  const propias = new Map<number, LineaReceta[]>();
  for (const f of await c.filas(`SELECT producto_id, insumo_id, cantidad, unidad, merma FROM inv_receta_sucursal WHERE sucursal_id = ? AND producto_id IN (${ph})`, [sid, ...productos])) {
    const k = Number(f['producto_id']); propias.set(k, [...(propias.get(k) ?? []), aLinea(f)]);
  }
  for (const [k, v] of propias) out.set(k, v);
  return out;
}

/** Suma al acumulado (en la unidad de cada insumo base) lo que gastan estas líneas × `factor`; las preparaciones se explotan. */
function explotar(lineas: LineaReceta[], factor: number, ins: Map<number, InsumoInfo>, prep: Map<number, LineaReceta[]>, acc: Map<number, number>, nivel = 0): void {
  if (nivel > 5) return;
  for (const l of lineas) {
    const i = ins.get(l.insumo);
    if (!i) continue;
    const c = convertirInsumo(l.cantidad, l.unidad ?? i.unidad, i.unidad, i) ?? l.cantidad;
    const conMerma = l.merma > 0 && l.merma < 95 ? c / (1 - l.merma / 100) : c;
    const q = conMerma * factor;
    if (i.preparacion && !i.conExistencia) {   // con existencia propia se gasta de lo ya preparado, no de sus ingredientes
      const sub = prep.get(i.id) ?? [];
      if (i.rendimiento && i.rendimiento > 0 && sub.length) explotar(sub, q / i.rendimiento, ins, prep, acc, nivel + 1);
      else acc.set(i.id, (acc.get(i.id) ?? 0) + q);   // preparación sin receta: se gasta como un insumo más
    } else acc.set(i.id, (acc.get(i.id) ?? 0) + q);
  }
}
async function cargarPreps(c: Cx): Promise<Map<number, LineaReceta[]>> {
  const m = new Map<number, LineaReceta[]>();
  for (const f of await c.filas('SELECT l.prep_id, l.insumo_id, l.cantidad, l.unidad, l.merma FROM inv_prep_lineas l JOIN inv_insumos i ON i.id = l.prep_id WHERE i.negocio_id = ?', [c.nid])) {
    const k = Number(f['prep_id']); m.set(k, [...(m.get(k) ?? []), aLinea(f)]);
  }
  return m;
}

/** Costo de una porción (suma de ingredientes explotados × costo del insumo). */
export function costoDeLineas(lineas: LineaReceta[], ins: Map<number, InsumoInfo>, prep: Map<number, LineaReceta[]>): number {
  const acc = new Map<number, number>();
  explotar(lineas, 1, ins, prep, acc);
  let t = 0;
  for (const [id, q] of acc) t += q * (ins.get(id)?.costo ?? 0);
  return t;
}
/** Gasto por insumo (en su unidad base) de unas líneas × factor; los preparados con existencia propia se gastan como un insumo más. */
export function gastoDeLineas(lineas: LineaReceta[], factor: number, ins: Map<number, InsumoInfo>, prep: Map<number, LineaReceta[]>): Map<number, number> {
  const acc = new Map<number, number>();
  explotar(lineas, factor, ins, prep, acc);
  return acc;
}
export { cargarInsumos, cargarPreps };

/* ------------------------------------------------------------------ */
/*  Consumo por pedido                                                 */
/* ------------------------------------------------------------------ */
interface ItemC { id: number; producto: number; cantidad: number; estado: string }

/** Gasto (por insumo base) de los renglones dados, ya con sus modificadores. */
async function gastoDeItems(c: Cx, items: ItemC[], sid: number, ins: Map<number, InsumoInfo>, prep: Map<number, LineaReceta[]>): Promise<Map<number, Map<number, number>>> {
  const porItem = new Map<number, Map<number, number>>();
  if (!items.length) return porItem;
  const recetas = await recetasDe(c, [...new Set(items.map((i) => i.producto))], sid);
  const ex = new Map<number, number[]>();
  for (const f of await c.filas(`SELECT item_id, extra_id FROM orden_item_extras WHERE item_id IN (${items.map(() => '?').join(',')})`, items.map((i) => i.id))) {
    const k = Number(f['item_id']); ex.set(k, [...(ex.get(k) ?? []), Number(f['extra_id'])]);
  }
  const todosExtras = [...new Set([...ex.values()].flat())];
  const lineasExtra = new Map<number, { insumo: number; cantidad: number; unidad: string | null; modo: string }[]>();
  if (todosExtras.length) {
    for (const f of await c.filas(`SELECT extra_id, insumo_id, cantidad, unidad, modo FROM inv_receta_extras WHERE extra_id IN (${todosExtras.map(() => '?').join(',')})`, todosExtras)) {
      const k = Number(f['extra_id']); lineasExtra.set(k, [...(lineasExtra.get(k) ?? []), { insumo: Number(f['insumo_id']), cantidad: Number(f['cantidad']), unidad: f['unidad'] === null ? null : String(f['unidad']), modo: String(f['modo']) }]);
    }
  }
  for (const it of items) {
    const acc = new Map<number, number>();
    explotar(recetas.get(it.producto) ?? [], it.cantidad, ins, prep, acc);
    for (const x of ex.get(it.id) ?? []) {
      for (const l of lineasExtra.get(x) ?? []) {
        const base: LineaReceta[] = [{ insumo: l.insumo, cantidad: l.cantidad, unidad: l.unidad, merma: 0 }];
        const suma = new Map<number, number>();
        explotar(base, it.cantidad * (l.modo === 'resta' ? -1 : 1), ins, prep, suma);
        for (const [k, v] of suma) acc.set(k, (acc.get(k) ?? 0) + v);
      }
    }
    for (const [k, v] of acc) if (v <= 0) acc.delete(k);   // un «sin cebolla» nunca deja un gasto negativo
    porItem.set(it.id, acc);
  }
  return porItem;
}

const r3 = (n: number): number => Math.round(n * 1000) / 1000;

/** Deja el consumo de UN pedido como debe estar según su estado actual (y la configuración). */
async function reconciliarOrden(c: Cx, ordenId: number, cfg: CfgInv): Promise<void> {
  await enTransaccion(c, async (t) => {
    const o = (await t.filas('SELECT id, estado, pagado, sucursal_id FROM ordenes WHERE id = ? AND negocio_id = ? FOR UPDATE', [ordenId, t.nid]))[0];
    if (!o) return;
    const sid = Number(o['sucursal_id']);
    const items: ItemC[] = (await t.filas('SELECT id, producto_id, cantidad, estado FROM orden_items WHERE orden_id = ?', [ordenId])).map((i) => ({ id: Number(i['id']), producto: Number(i['producto_id']), cantidad: Number(i['cantidad']), estado: String(i['estado']) }));
    const cancelada = String(o['estado']) === 'cancelada';
    const pagado = Number(o['pagado']) === 1;
    const debe = items.filter((i) => !cancelada && (cfg.cuando === 'enviar' || (cfg.cuando === 'listo' && i.estado === 'listo') || (cfg.cuando === 'cobrar' && pagado)));
    const ins = await cargarInsumos(t); const prep = await cargarPreps(t);
    const deseado = await gastoDeItems(t, debe, sid, ins, prep);
    const guardado = new Map<string, number>();
    for (const f of await t.filas('SELECT item_id, insumo_id, cantidad FROM inv_consumo WHERE orden_id = ?', [ordenId])) guardado.set(`${f['item_id']}:${f['insumo_id']}`, Number(f['cantidad']));
    const llaves = new Set<string>(guardado.keys());
    for (const [item, mapa] of deseado) for (const insumo of mapa.keys()) llaves.add(`${item}:${insumo}`);
    for (const k of llaves) {
      const [item, insumo] = k.split(':').map(Number) as [number, number];
      const quiere = r3(deseado.get(item)?.get(insumo) ?? 0);
      const tiene = guardado.get(k) ?? 0;
      const delta = r3(quiere - tiene);
      if (delta === 0) continue;
      const i = ins.get(insumo);
      if (i?.basico) continue;   // control básico: se compra pero no se descuenta por receta
      await t.ejecutar(
        'INSERT INTO inv_existencias (insumo_id, sucursal_id, negocio_id, cantidad) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE cantidad = cantidad + VALUES(cantidad)',
        [insumo, sid, t.nid, -delta],
      );
      await t.ejecutar(
        "INSERT INTO inv_movimientos (negocio_id, sucursal_id, insumo_id, tipo, cantidad, costo, motivo, ref_id) VALUES (?, ?, ?, 'consumo', ?, ?, ?, ?)",
        [t.nid, sid, insumo, -delta, i?.costo ?? 0, delta > 0 ? 'venta' : 'reversa', ordenId],
      );
      if (delta > 0) await drenarLotes(t, t.nid, sid, insumo, delta);
      else await devolverLotes(t, t.nid, sid, insumo, -delta);
      if (quiere === 0) await t.ejecutar('DELETE FROM inv_consumo WHERE item_id = ? AND insumo_id = ?', [item, insumo]);
      else await t.ejecutar('INSERT INTO inv_consumo (orden_id, item_id, insumo_id, sucursal_id, cantidad) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE cantidad = VALUES(cantidad)', [ordenId, item, insumo, sid, quiere]);
    }
  });
}

/** Cierra en cadena para que dos peticiones simultáneas de la misma sucursal no se pisen. */
const colas = new Map<string, Promise<void>>();

/** Revisa los pedidos recientes de la sucursal y ajusta el inventario de los que cambiaron. No lanza errores: nunca debe frenar una venta. */
export function sincronizarConsumo(c: Cx): Promise<void> {
  const k = `${c.nid}:${c.sid}`;
  const ant = colas.get(k) ?? Promise.resolve();
  const sig = ant.then(() => trabajo(c)).catch(() => undefined);
  colas.set(k, sig);
  void sig.then(() => { if (colas.get(k) === sig) colas.delete(k); });
  return sig;
}
async function trabajo(c: Cx): Promise<void> {
  const cfg = await leerCfgInv(c);
  const encendido = cfg.activo && cfg.cuando !== 'apagado' && cfg.desde !== null && (await recetasEncendidas(c));
  if (!encendido) return;
  const rows = await c.filas(
    `SELECT o.id, CONCAT(o.estado, '|', o.pagado, '|', ${cfg.cuando === 'cobrar' ? "'-'" : "'x'"}, '|', COALESCE((SELECT GROUP_CONCAT(CONCAT(i.id, ':', i.producto_id, ':', i.cantidad, ':', i.estado, ':', (SELECT COUNT(*) FROM orden_item_extras e WHERE e.item_id = i.id)) ORDER BY i.id SEPARATOR ',') FROM orden_items i WHERE i.orden_id = o.id), '')) AS firma, f.firma AS previa
       FROM ordenes o LEFT JOIN inv_consumo_firma f ON f.orden_id = o.id
      WHERE o.negocio_id = ? AND o.sucursal_id = ? AND o.creado_en >= ? AND (o.creado_en >= NOW() - INTERVAL 2 DAY OR o.estado IN ('nueva','preparando','lista'))`,
    [c.nid, c.sid, cfg.desde],
  );
  for (const r of rows) {
    const firma = `${cfg.cuando}#${String(r['firma'])}`.slice(0, 2000);
    if (r['previa'] !== null && String(r['previa']) === firma) continue;
    await reconciliarOrden(c, Number(r['id']), cfg);
    await c.ejecutar('INSERT INTO inv_consumo_firma (orden_id, firma) VALUES (?, ?) ON DUPLICATE KEY UPDATE firma = VALUES(firma)', [r['id'], firma]);
  }
}

/* ------------------------------------------------------------------ */
/*  Existencias al vender («frenar» si no alcanza)                     */
/* ------------------------------------------------------------------ */
/** Si la empresa eligió frenar la venta sin existencias, revisa que lo que se pide alcance. `lineas`: platillo, cantidad y modificadores. */
export async function verificarExistencias(c: Cx, lineas: { producto: number; cantidad: number; extras: number[] }[]): Promise<void> {
  const cfg = await leerCfgInv(c);
  if (!cfg.activo || cfg.cuando === 'apagado' || cfg.sin_stock !== 'frenar' || !(await recetasEncendidas(c))) return;
  const ins = await cargarInsumos(c); const prep = await cargarPreps(c);
  const items: ItemC[] = lineas.map((l, i) => ({ id: -(i + 1), producto: l.producto, cantidad: l.cantidad, estado: 'pendiente' }));
  const recetas = await recetasDe(c, [...new Set(items.map((i) => i.producto))], c.sid);
  const acc = new Map<number, number>();
  for (const it of items) explotar(recetas.get(it.producto) ?? [], it.cantidad, ins, prep, acc);
  for (const l of lineas) {
    if (!l.extras.length) continue;
    const ph = l.extras.map(() => '?').join(',');
    for (const f of await c.filas(`SELECT insumo_id, cantidad, unidad, modo FROM inv_receta_extras WHERE modo = 'suma' AND extra_id IN (${ph})`, l.extras)) {
      explotar([{ insumo: Number(f['insumo_id']), cantidad: Number(f['cantidad']), unidad: f['unidad'] === null ? null : String(f['unidad']), merma: 0 }], l.cantidad, ins, prep, acc);
    }
  }
  if (!acc.size) return;
  const ex = new Map<number, number>();
  for (const f of await c.filas(`SELECT insumo_id, cantidad FROM inv_existencias WHERE sucursal_id = ? AND insumo_id IN (${[...acc.keys()].map(() => '?').join(',')})`, [c.sid, ...acc.keys()])) ex.set(Number(f['insumo_id']), Number(f['cantidad']));
  const faltan: string[] = [];
  for (const [id, q] of acc) if ((ex.get(id) ?? 0) + 1e-9 < q) faltan.push(ins.get(id)?.nombre ?? 'un insumo');
  if (faltan.length) throw fallo(`No hay suficiente ${faltan.slice(0, 3).join(', ')}${faltan.length > 3 ? ' y más' : ''} para preparar ese pedido.`, 409);
}

/** Gancho de respuesta: tras cualquier cambio de pedidos, cocina o caja, el inventario se pone al día (sin demorar la respuesta). */
export async function sincronizarTrasPeticion(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  try {
    if (req.method === 'GET' || reply.statusCode >= 400 || !req.negocio || typeof req.sucursalId !== 'number') return;
    if (!/\/(ordenes|cocina|caja|cliente\/pedido|voz)/.test(req.url)) return;
    void sincronizarConsumo({ ejecutar, filas, nid: req.negocio.id, sid: req.sucursalId });
  } catch { /* nunca afecta a la respuesta */ }
}

/** Platillos cuya receta usa algo que ya venció o caduca pronto en la sucursal (para marcarlos en cocina: «úsalo primero»). */
export async function platillosUsarPrimero(c: Cx): Promise<Set<number>> {
  const cfg = await leerCfgInv(c);
  if (!cfg.activo || cfg.cuando === 'apagado' || !(await recetasEncendidas(c))) return new Set();
  const ins = (await c.filas('SELECT DISTINCT insumo_id FROM inv_lotes WHERE negocio_id = ? AND sucursal_id = ? AND cantidad > 0 AND caduca IS NOT NULL AND caduca <= CURDATE() + INTERVAL ? DAY', [c.nid, c.sid, cfg.dias_aviso])).map((r) => Number(r['insumo_id']));
  if (!ins.length) return new Set();
  const ph = ins.map(() => '?').join(',');
  const preps = (await c.filas(`SELECT DISTINCT prep_id FROM inv_prep_lineas WHERE insumo_id IN (${ph})`, ins)).map((r) => Number(r['prep_id']));
  const todos = [...ins, ...preps];
  const ph2 = todos.map(() => '?').join(',');
  const out = new Set<number>();
  for (const r of await c.filas(`SELECT DISTINCT producto_id FROM inv_recetas WHERE insumo_id IN (${ph2}) UNION SELECT DISTINCT producto_id FROM inv_receta_sucursal WHERE sucursal_id = ? AND insumo_id IN (${ph2})`, [...todos, c.sid, ...todos])) out.add(Number(r['producto_id']));
  return out;
}
