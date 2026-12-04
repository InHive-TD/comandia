/**
 * Insumos «por usar primero»: lotes vencidos o que caducan pronto (aunque nunca se hayan abierto) y envases ya abiertos.
 * Lo comparten la cocina (sin costos) y el panel (por sucursal y global).
 */
import { fila, filas } from './db.js';
import { recetasActivasDe } from './recetario.js';

export interface LoteUrgente {
  id: number; insumo_id: number; insumo: string; unidad: string; cantidad: number; caduca: string; dias: number;
  abierto: boolean; valor: number; platillos: string[];
}

/** Días de aviso de la empresa (los mismos de la pestaña de caducidad). */
export async function diasAvisoDe(nid: number): Promise<number> {
  const f = await fila("SELECT valor FROM ajustes WHERE negocio_id = ? AND clave = 'inv_cfg'", [nid]);
  try { const j = f ? JSON.parse(String(f['valor'])) : {}; if (Number(j.dias_aviso) >= 1) return Math.round(Number(j.dias_aviso)); } catch { /* defaults */ }
  return 3;
}

/** ¿El módulo de inventario está encendido por la plataforma? */
export async function inventarioEncendido(nid: number): Promise<boolean> {
  const f = await fila("SELECT valor FROM ajustes WHERE negocio_id = ? AND clave = 'inventario_activo'", [nid]);
  return !!f && String(f['valor']) === '1';
}

/** Platillos que usan cada insumo (directo o dentro de una preparación). Vacío si Recetas está apagado. */
export async function platillosPorInsumo(nid: number, ids: number[]): Promise<Map<number, string[]>> {
  const usos = new Map<number, string[]>();
  if (!ids.length || !(await recetasActivasDe(nid))) return usos;
  const ph = ids.map(() => '?').join(',');
  const directos = await filas(`SELECT DISTINCT r.insumo_id AS k, p.nombre FROM inv_recetas r JOIN productos p ON p.id = r.producto_id WHERE p.negocio_id = ? AND r.insumo_id IN (${ph})`, [nid, ...ids]);
  const viaPrep = await filas(`SELECT DISTINCT pl.insumo_id AS k, p.nombre FROM inv_prep_lineas pl JOIN inv_recetas r ON r.insumo_id = pl.prep_id JOIN productos p ON p.id = r.producto_id WHERE p.negocio_id = ? AND pl.insumo_id IN (${ph})`, [nid, ...ids]);
  for (const u of [...directos, ...viaPrep]) { const k = Number(u['k']); const a = usos.get(k) ?? []; if (!a.includes(String(u['nombre'])) && a.length < 6) a.push(String(u['nombre'])); usos.set(k, a); }
  return usos;
}

/** Lotes por usar primero de una sucursal, del que caduca antes al que caduca después. */
export async function lotesUrgentes(nid: number, sid: number, dias: number): Promise<LoteUrgente[]> {
  const r = await filas(
    `SELECT l.id, l.insumo_id, l.cantidad, l.caduca, l.abierto_en, DATEDIFF(l.caduca, CURDATE()) AS dias, i.nombre, i.unidad, i.costo
       FROM inv_lotes l JOIN inv_insumos i ON i.id = l.insumo_id
      WHERE l.negocio_id = ? AND l.sucursal_id = ? AND l.cantidad > 0 AND l.caduca IS NOT NULL AND l.caduca <= CURDATE() + INTERVAL ? DAY
      ORDER BY l.caduca, i.nombre LIMIT 200`,
    [nid, sid, dias],
  );
  const usos = await platillosPorInsumo(nid, [...new Set(r.map((l) => Number(l['insumo_id'])))]);
  return r.map((l) => ({
    id: Number(l['id']), insumo_id: Number(l['insumo_id']), insumo: String(l['nombre']), unidad: String(l['unidad']), cantidad: Number(l['cantidad']),
    caduca: String(l['caduca']).slice(0, 10), dias: Number(l['dias']), abierto: l['abierto_en'] !== null && l['abierto_en'] !== undefined,
    valor: Math.round(Number(l['cantidad']) * Number(l['costo']) * 100) / 100, platillos: usos.get(Number(l['insumo_id'])) ?? [],
  }));
}

/**
 * Control por envase (beta): lo apaga la plataforma para todos (negocio 0, clave inventario_envases = '0')
 * y cada empresa lo enciende para sí (apagado por defecto). Además se activa insumo por insumo.
 */
export async function envasesEstado(nid: number): Promise<{ global: boolean; empresa: boolean; activo: boolean }> {
  const fs = await filas("SELECT negocio_id, valor FROM ajustes WHERE clave = 'inventario_envases' AND negocio_id IN (0, ?)", [nid]);
  const v = (id: number) => fs.find((f) => Number(f['negocio_id']) === id)?.['valor'];
  const global = v(0) === undefined || String(v(0)) !== '0';
  const empresa = v(nid) !== undefined && String(v(nid)) === '1';
  return { global, empresa, activo: global && empresa };
}
