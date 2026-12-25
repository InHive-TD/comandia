/**
 * Apertura y cierre de sucursal: la jornada de inventario de cada sucursal.
 *   - Configuración por sucursal: frecuencia del conteo (diaria, cada N días, semanal), insumos «críticos» y rotativo por día de la semana.
 *   - Apertura: se confirma lo que quedó del cierre anterior o se corrige (conteo) y se suman entradas.
 *   - Cierre: conteo del día; la diferencia contra el sistema queda en el kárdex como movimiento «conteo».
 * El «día» de la jornada cambia a las 4 a.m. para que un cierre pasada la medianoche cuente para el día que se trabajó.
 * Las existencias se mueven siempre con `mover` (inventario.ts); aquí solo se decide qué se cuenta y qué día.
 */
import { type Tx, ejecutar, fila, filas, transaccion } from './db.js';
import { fallo } from './errores.js';
import { entero } from './util.js';
import { costoTrasCompra, existenciaActual, lotePorCompra, mover, numero, redondo } from './rutas/admin/inventario.js';

export const MOTIVOS_CONTEO: Record<string, string> = {
  conteo: 'Sin motivo',
  porcion: 'Porciones distintas a la receta',
  no_registrada: 'Merma no registrada',
  error_captura: 'Error al capturar',
  robo: 'Faltante o robo',
  otro: 'Otro',
};

export interface CfgJornada {
  activo: boolean;
  frecuencia: 'diaria' | 'cada_n' | 'semanal';
  cada_n: number;
  dia_semana: number;
  /** Días de la semana de conteo (0 = domingo) cuando la frecuencia es «semanal» (uno o varios). */
  dias: number[];
  rotativo: boolean;
  ancla: string | null;
}
export const CFG_INICIAL: CfgJornada = { activo: false, frecuencia: 'diaria', cada_n: 2, dia_semana: 0, dias: [0], rotativo: true, ancla: null };

/** Lista de días 0-6 sin repetir y ordenada, a partir de un texto «1,3,5» o de una lista. */
export function limpiarDias(x: unknown): number[] {
  const bruto = Array.isArray(x) ? x : String(x ?? '').split(',');
  const out = new Set<number>();
  for (const v of bruto) { if (v === '' || v === null) continue; const n = Math.round(Number(v)); if (n >= 0 && n <= 6) out.add(n); }
  return [...out].sort((a, b) => a - b);
}

/** Fecha operativa (AAAA-MM-DD) y día de la semana (0 = domingo) de ahora, con corte a las 4 a.m. */
export async function hoyOperativo(): Promise<{ fecha: string; dia: number }> {
  const f = await fila("SELECT DATE_FORMAT(NOW() - INTERVAL 4 HOUR, '%Y-%m-%d') AS f, DAYOFWEEK(NOW() - INTERVAL 4 HOUR) - 1 AS d");
  return { fecha: String(f?.['f']), dia: Number(f?.['d']) };
}

export async function cfgDe(nid: number, sid: number): Promise<CfgJornada> {
  const f = await fila("SELECT activo, frecuencia, cada_n, dia_semana, dias_semana, rotativo, DATE_FORMAT(ancla, '%Y-%m-%d') AS ancla FROM inv_jornada_cfg WHERE negocio_id = ? AND sucursal_id = ?", [nid, sid]);
  if (!f) return { ...CFG_INICIAL };
  const diaSem = Number(f['dia_semana']);
  const dias = limpiarDias(f['dias_semana']);   // las configuraciones anteriores solo tenían un día: se toma ese
  return { activo: Number(f['activo']) === 1, frecuencia: f['frecuencia'] as CfgJornada['frecuencia'], cada_n: Number(f['cada_n']), dia_semana: diaSem, dias: dias.length ? dias : [diaSem], rotativo: Number(f['rotativo']) === 1, ancla: f['ancla'] ? String(f['ancla']) : null };
}

/** ¿Hoy es día de conteo para esta sucursal? (diaria: siempre; cada N días: desde la fecha de arranque; semanal: el día elegido) */
export function tocaContar(cfg: CfgJornada, fecha: string, dia: number): boolean {
  if (!cfg.activo) return false;
  if (cfg.frecuencia === 'diaria') return true;
  if (cfg.frecuencia === 'semanal') return cfg.dias.includes(dia);
  if (!cfg.ancla) return true;
  const dias = Math.round((Date.parse(fecha) - Date.parse(cfg.ancla)) / 86_400_000);
  return dias >= 0 && dias % Math.max(1, cfg.cada_n) === 0;
}

export interface InsumoJornada { id: number; nombre: string; categoria: string | null; unidad: string; existencia: number; critico: boolean; dia: number | null; toca: boolean; prep: boolean }

/** Insumos con control exacto habilitados en la sucursal, con su existencia y si les toca contarse hoy. */
export async function insumosDeJornada(nid: number, sid: number, cfg: CfgJornada, dia: number, toca: boolean): Promise<InsumoJornada[]> {
  const r = await filas(
    `SELECT i.id, i.nombre, i.categoria, i.unidad, i.preparacion, i.con_existencia, COALESCE(j.critico, 0) AS conteo_critico, j.dia AS conteo_dia, COALESCE(e.cantidad, 0) AS existencia
       FROM inv_insumos i LEFT JOIN inv_existencias e ON e.insumo_id = i.id AND e.sucursal_id = ?
       LEFT JOIN inv_jornada_insumo j ON j.insumo_id = i.id AND j.sucursal_id = ?
      WHERE i.negocio_id = ? AND i.activo = 1 AND i.control = 'exacto' AND (i.sucursal_id IS NULL OR i.sucursal_id = ?)
        AND NOT EXISTS (SELECT 1 FROM inv_insumo_off o WHERE o.insumo_id = i.id AND o.sucursal_id = ?)
      ORDER BY i.categoria IS NULL, i.categoria, i.nombre`,
    [sid, sid, nid, sid, sid],
  );
  return r.map((x) => {
    const critico = Number(x['conteo_critico']) === 1;
    const d = x['conteo_dia'] === null ? null : Number(x['conteo_dia']);
    // Semanal: ese día se cuenta todo. Si no: los críticos y, si hay rotativo, lo que cae en el día de la semana (automático = id mod 7).
    // Un preparado con existencia propia caduca pronto: se cuenta siempre que toque contar (es «crítico» por naturaleza).
    const esPrep = Number(x['preparacion']) === 1 && Number(x['con_existencia']) === 1;
    const id = Number(x['id']);
    // Con varios días de la semana, los no críticos se reparten entre esos días (el día fijo del insumo cuenta si es uno de ellos).
    const repartido = cfg.frecuencia === 'semanal' && cfg.dias.length > 1 && cfg.rotativo;
    const asignado = d !== null && cfg.dias.includes(d) ? d : cfg.dias[id % Math.max(1, cfg.dias.length)];
    const hoy = !toca ? false : esPrep ? true : cfg.frecuencia === 'semanal' ? (repartido ? critico || asignado === dia : true) : critico || (cfg.rotativo && (d ?? id % 7) === dia);
    return { id: Number(x['id']), nombre: String(x['nombre']), categoria: x['categoria'] === null ? null : String(x['categoria']), unidad: String(x['unidad']), existencia: redondo(Number(x['existencia']), 3), critico, dia: d, toca: hoy, prep: esPrep };
  });
}

export interface Jornada { id: number; fecha: string; apertura_en: string | null; apertura_por: string | null; apertura_ajustes: number; cierre_en: string | null; cierre_por: string | null; cierre_contados: number; cierre_difs: number; cierre_valor: number }

export async function jornadaDe(nid: number, sid: number, fecha: string, crear = false): Promise<Jornada | null> {
  if (crear) await ejecutar('INSERT IGNORE INTO inv_jornadas (negocio_id, sucursal_id, fecha) VALUES (?, ?, ?)', [nid, sid, fecha]);
  const f = await fila(
    `SELECT j.*, DATE_FORMAT(j.fecha, '%Y-%m-%d') AS f, ua.nombre AS apertura_nombre, uc.nombre AS cierre_nombre
       FROM inv_jornadas j LEFT JOIN usuarios ua ON ua.id = j.apertura_por LEFT JOIN usuarios uc ON uc.id = j.cierre_por
      WHERE j.negocio_id = ? AND j.sucursal_id = ? AND j.fecha = ?`,
    [nid, sid, fecha],
  );
  if (!f) return null;
  return { id: Number(f['id']), fecha: String(f['f']), apertura_en: f['apertura_en'] ? String(f['apertura_en']) : null, apertura_por: f['apertura_nombre'] ? String(f['apertura_nombre']) : null, apertura_ajustes: Number(f['apertura_ajustes']), cierre_en: f['cierre_en'] ? String(f['cierre_en']) : null, cierre_por: f['cierre_nombre'] ? String(f['cierre_nombre']) : null, cierre_contados: Number(f['cierre_contados']), cierre_difs: Number(f['cierre_difs']), cierre_valor: Number(f['cierre_valor']) };
}

export interface ConteoEntrada { insumo_id?: unknown; contado?: unknown; motivo?: unknown }
export interface Diferencia { insumo: string; unidad: string; antes: number; contado: number; diferencia: number; valor: number }

/** Aplica un conteo físico (reemplaza la existencia; la diferencia queda en el kárdex). `coinciden` = insumos que se contaron y estaban bien. Dentro de una transacción. */
export async function aplicarConteos(tx: Tx, nid: number, sid: number, usuario: number, conteos: ConteoEntrada[], coinciden: number[], nota: string): Promise<{ diferencias: Diferencia[]; contados: number }> {
  const ids = [...new Set([...conteos.map((c) => entero(c.insumo_id)), ...coinciden])].filter((x) => x > 0);
  if (ids.length === 0) return { diferencias: [], contados: 0 };
  const marcas = ids.map(() => '?').join(',');
  const insumos = new Map((await tx.filas(`SELECT id, nombre, unidad, costo FROM inv_insumos WHERE negocio_id = ? AND activo = 1 AND control = 'exacto' AND id IN (${marcas})`, [nid, ...ids])).map((x) => [Number(x['id']), x]));
  const diferencias: Diferencia[] = [];
  let contados = 0;
  for (const c of conteos) {
    const ins = insumos.get(entero(c.insumo_id));
    if (!ins || c.contado === null || c.contado === undefined || String(c.contado).trim() === '') continue;
    const contado = redondo(numero(c.contado, `Lo contado de ${String(ins['nombre'])}`), 3);
    const antes = await existenciaActual(tx, Number(ins['id']), sid);
    contados++;
    const dif = redondo(contado - antes, 3);
    if (dif === 0) continue;
    const motivo = Object.hasOwn(MOTIVOS_CONTEO, String(c.motivo ?? '')) ? String(c.motivo) : 'conteo';
    await mover(tx, { nid, sid, insumo: Number(ins['id']), tipo: 'conteo', cantidad: dif, costo: Number(ins['costo']), motivo, nota: `${nota}: contado ${contado}, el sistema tenía ${antes}`.slice(0, 255), usuario });
    diferencias.push({ insumo: String(ins['nombre']), unidad: String(ins['unidad']), antes, contado, diferencia: dif, valor: redondo(dif * Number(ins['costo']), 2) });
  }
  const aparte = new Set(conteos.map((c) => entero(c.insumo_id)));
  for (const id of coinciden) if (!aparte.has(id) && insumos.has(id)) contados++;
  return { diferencias, contados };
}

export interface EntradaInv { insumo_id?: unknown; cantidad?: unknown; costo?: unknown; caduca?: unknown; proveedor_id?: unknown }

/** Registra entradas (compra recibida sin pedido previo): suma a la existencia, crea lotes y actualiza el costo si trae uno. Dentro de una transacción; devuelve el id de la compra. */
export async function aplicarEntradas(tx: Tx, nid: number, sid: number, usuario: number, entradas: EntradaInv[], referencia: string): Promise<number | null> {
  const validas = entradas.filter((e) => String(e.cantidad ?? '').trim() !== '');
  if (validas.length === 0) return null;
  const ids = [...new Set(validas.map((e) => entero(e.insumo_id)))];
  const insumos = new Map((await tx.filas(`SELECT id, nombre FROM inv_insumos WHERE negocio_id = ? AND activo = 1 AND id IN (${ids.map(() => '?').join(',')})`, [nid, ...ids])).map((x) => [Number(x['id']), x]));
  const lineas = validas.map((e) => {
    const ins = insumos.get(entero(e.insumo_id));
    if (!ins) throw fallo('Uno de los insumos de la entrada ya no existe.');
    const costo = String(e.costo ?? '').trim() === '' ? 0 : redondo(numero(e.costo, `El costo de ${String(ins['nombre'])}`), 4);
    const caduca = String(e.caduca ?? '').trim() === '' ? null : String(e.caduca).trim();
    if (caduca !== null && (!/^\d{4}-\d{2}-\d{2}$/.test(caduca) || Number.isNaN(Date.parse(caduca)))) throw fallo(`La fecha de caducidad de ${String(ins['nombre'])} no es válida.`);
    return { insumo: Number(ins['id']), cantidad: redondo(numero(e.cantidad, `La cantidad de ${String(ins['nombre'])}`, { permitirCero: false }), 3), costo, caduca };
  });
  const total = redondo(lineas.reduce((a, l) => a + l.cantidad * l.costo, 0), 2);
  const c = await tx.ejecutar("INSERT INTO inv_compras (negocio_id, sucursal_id, proveedor_id, estado, referencia, total, usuario_id, recibida_en) VALUES (?, ?, NULL, 'recibida', ?, ?, ?, NOW())", [nid, sid, referencia.slice(0, 60), total, usuario]);
  for (const l of lineas) {
    await tx.ejecutar('INSERT INTO inv_compra_items (compra_id, insumo_id, cantidad, costo, caduca, costo_real) VALUES (?, ?, ?, ?, ?, ?)', [c.insertId, l.insumo, l.cantidad, l.costo, l.caduca, l.costo]);
    const nuevo = await costoTrasCompra(tx, nid, l.insumo, l.cantidad, l.costo);   // antes de mover: necesita lo que había
    await mover(tx, { nid, sid, insumo: l.insumo, tipo: 'compra', cantidad: l.cantidad, costo: l.costo, ref: c.insertId, usuario });
    await lotePorCompra(tx, nid, sid, l.insumo, l.cantidad, l.costo, l.caduca, c.insertId);
    if (nuevo > 0) await tx.ejecutar('UPDATE inv_insumos SET costo = ? WHERE id = ? AND negocio_id = ?', [nuevo, l.insumo, nid]);
  }
  return c.insertId;
}

/** Guarda la configuración de una sucursal y marca insumos críticos / día de rotación (solo los que vengan en la lista). */
export async function guardarCfg(nid: number, sid: number, d: Record<string, unknown>): Promise<void> {
  const frecuencia = String(d['frecuencia'] ?? 'diaria');
  if (!['diaria', 'cada_n', 'semanal'].includes(frecuencia)) throw fallo('Elige cada cuándo se cuenta el inventario.');
  const cadaN = Math.round(Number(d['cada_n'] ?? 2));
  if (frecuencia === 'cada_n' && !(cadaN >= 2 && cadaN <= 30)) throw fallo('«Cada cuántos días» debe estar entre 2 y 30.');
  const dias = limpiarDias(d['dias_semana'] ?? (d['dia_semana'] !== undefined ? [d['dia_semana']] : []));
  if (frecuencia === 'semanal' && !dias.length) throw fallo('Marca al menos un día de la semana.');
  const diaSem = dias[0] ?? 0;
  const activo = d['activo'] === true || d['activo'] === 1 || d['activo'] === '1';
  const rotativo = d['rotativo'] !== false && d['rotativo'] !== 0 && d['rotativo'] !== '0';
  const previa = await cfgDe(nid, sid);
  const hoy = (await hoyOperativo()).fecha;
  // La fecha de arranque del «cada N días» se fija al activar (o al cambiar de N) para que el calendario sea estable.
  const ancla = frecuencia === 'cada_n' && (!previa.ancla || previa.frecuencia !== 'cada_n' || previa.cada_n !== cadaN || !previa.activo) ? hoy : previa.ancla;
  await transaccion(async (tx) => {
    await tx.ejecutar(
      `INSERT INTO inv_jornada_cfg (negocio_id, sucursal_id, activo, frecuencia, cada_n, dia_semana, dias_semana, rotativo, ancla) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE activo = VALUES(activo), frecuencia = VALUES(frecuencia), cada_n = VALUES(cada_n), dia_semana = VALUES(dia_semana), dias_semana = VALUES(dias_semana), rotativo = VALUES(rotativo), ancla = VALUES(ancla)`,
      [nid, sid, activo ? 1 : 0, frecuencia, cadaN, diaSem, dias.join(','), rotativo ? 1 : 0, ancla],
    );
    if (Array.isArray(d['criticos'])) {
      const crit = new Set((d['criticos'] as unknown[]).map((x) => entero(x)));
      const dias = (d['dias'] && typeof d['dias'] === 'object' ? d['dias'] : {}) as Record<string, unknown>;
      const todos = await tx.filas('SELECT id FROM inv_insumos WHERE negocio_id = ? AND activo = 1', [nid]);
      const filasNuevas: unknown[][] = [];
      for (const x of todos) {
        const id = Number(x['id']);
        const dia = dias[String(id)];
        const diaN = dia === undefined || dia === null || dia === '' ? null : Math.round(Number(dia));
        const valido = diaN !== null && diaN >= 0 && diaN <= 6 ? diaN : null;
        if (crit.has(id) || valido !== null) filasNuevas.push([nid, sid, id, crit.has(id) ? 1 : 0, valido]);
      }
      await tx.ejecutar('DELETE FROM inv_jornada_insumo WHERE negocio_id = ? AND sucursal_id = ?', [nid, sid]);
      for (let i = 0; i < filasNuevas.length; i += 200) {
        const lote = filasNuevas.slice(i, i + 200);
        await tx.ejecutar(`INSERT INTO inv_jornada_insumo (negocio_id, sucursal_id, insumo_id, critico, dia) VALUES ${lote.map(() => '(?, ?, ?, ?, ?)').join(',')}`, lote.flat());
      }
    }
  });
}
