/**
 * Turnos de caja (módulo opcional; ver cajaCfg.ts). Un turno es el periodo en que alguien (o una caja) tiene a su cargo el efectivo:
 * se abre con un fondo, recibe cobros y movimientos, y se cierra contando lo que hay (diferencia = contado − esperado).
 *
 *   compartida → un turno «general» por sucursal; todos los que cobran usan el mismo cajón.
 *   personal   → quien levanta pedidos (mesero) tiene su propio turno «personal» y lo entrega al cerrar al turno general (caja principal).
 *   cajas      → «Caja 1», «Caja 2»…: un turno «caja» por caja, abierto por quien trabaja en ella.
 *
 * Solo el efectivo necesita caja: con tarjeta o transferencia no hay dinero físico que custodiar.
 */
import type { CajaCfg, Comision } from './cajaCfg.js';
import { filas } from './db.js';
import { esPas, leerMp, type Pas } from './mercadoPago.js';
import { fallo } from './errores.js';
import { redondear, type Cx } from './ordenes.js';

export interface Quien { id: number; rol: string }
type Fila = Record<string, unknown>;

/** El turno de esta persona en esta sucursal (null si no tiene abierto). */
export async function turnoAbierto(c: Cx, cfg: CajaCfg, u: Quien): Promise<Fila | null> {
  const base = "SELECT * FROM caja_turnos WHERE negocio_id = ? AND sucursal_id = ? AND estado = 'abierto'";
  // El repartidor siempre lleva su propia caja (personal): el efectivo que cobra en la calle se entrega a la caja principal al cerrar
  const propio = cfg.modo === 'cajas' || (cfg.modo === 'personal' && u.rol === 'mesero') || u.rol === 'repartidor';
  const r = propio
    ? await c.filas(`${base} AND usuario_id = ? AND tipo IN ('caja','personal') ORDER BY id LIMIT 1`, [c.nid, c.sid, u.id])
    : await c.filas(`${base} AND tipo = 'general' ORDER BY id LIMIT 1`, [c.nid, c.sid]);
  return r[0] ?? null;
}

/** Lee un importe: debe ser un número entre 0 y `max`. */
export function dinero(v: unknown, nombre: string, max = 10_000_000): number {
  const num = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : Number.NaN;
  if (!Number.isFinite(num)) throw fallo(`El campo "${nombre}" debe ser un número.`);
  const r = redondear(num);
  if (r < 0 || r > max) throw fallo(`El campo "${nombre}" no es válido.`);
  return r;
}

/** Abre un turno (debe llamarse dentro de una transacción: bloquea la sucursal para que no se abran dos a la vez). */
export async function abrirTurno(c: Cx, cfg: CajaCfg, u: Quien, fondo: number, cajaId: number | null): Promise<number> {
  await c.filas('SELECT id FROM sucursales WHERE id = ? AND negocio_id = ? FOR UPDATE', [c.sid, c.nid]);
  if (await turnoAbierto(c, cfg, u)) throw fallo('Ya hay un turno abierto.', 409);
  let tipo: 'general' | 'personal' | 'caja' = 'general';
  let caja: number | null = null;
  if (cfg.modo === 'cajas' && u.rol !== 'repartidor') {
    const f = (await c.filas('SELECT id, nombre FROM caja_cajas WHERE id = ? AND negocio_id = ? AND sucursal_id = ? AND activa = 1', [cajaId ?? 0, c.nid, c.sid]))[0];
    if (!f) {
      const hay = (await c.filas('SELECT id FROM caja_cajas WHERE negocio_id = ? AND sucursal_id = ? AND activa = 1 LIMIT 1', [c.nid, c.sid])).length > 0;
      throw fallo(hay ? 'Elige una caja.' : 'Esta sucursal todavía no tiene cajas. El administrador debe crearlas en Ajustes de caja → Cajas con nombre.');
    }
    if ((await c.filas("SELECT id FROM caja_turnos WHERE caja_id = ? AND estado = 'abierto'", [f['id']])).length > 0) throw fallo(`${String(f['nombre'])} ya tiene un turno abierto.`, 409);
    tipo = 'caja';
    caja = Number(f['id']);
  } else if (u.rol === 'repartidor' || (cfg.modo === 'personal' && u.rol === 'mesero')) tipo = 'personal';
  const ins = await c.ejecutar('INSERT INTO caja_turnos (negocio_id, sucursal_id, tipo, caja_id, usuario_id, fondo_inicial) VALUES (?, ?, ?, ?, ?, ?)', [c.nid, c.sid, tipo, caja, u.id, fondo.toFixed(2)]);
  return ins.insertId;
}

/** Cobros y movimientos de un turno, y el efectivo que debería haber en el cajón. */
export async function sumasTurno(c: Cx, turnoId: number, fondo: number) {
  const por: Record<string, { monto: number; propina: number; n: number }> = { efectivo: { monto: 0, propina: 0, n: 0 }, tarjeta: { monto: 0, propina: 0, n: 0 }, transferencia: { monto: 0, propina: 0, n: 0 } };
  for (const f of await c.filas('SELECT metodo, SUM(monto) AS m, SUM(propina) AS pr, COUNT(*) AS n FROM pagos WHERE negocio_id = ? AND turno_id = ? AND anulado = 0 GROUP BY metodo', [c.nid, turnoId])) {
    const k = String(f['metodo']);
    if (por[k]) por[k] = { monto: redondear(Number(f['m'])), propina: redondear(Number(f['pr'])), n: Number(f['n']) };
  }
  let entradas = 0, salidas = 0;
  for (const f of await c.filas('SELECT tipo, SUM(monto) AS m FROM caja_movimientos WHERE turno_id = ? GROUP BY tipo', [turnoId])) {
    if (['entrada', 'recepcion'].includes(String(f['tipo']))) entradas += Number(f['m']);
    else salidas += Number(f['m']);
  }
  entradas = redondear(entradas); salidas = redondear(salidas);
  const efectivo = por['efectivo']!;
  return { por_metodo: por, entradas, salidas, esperado: redondear(fondo + efectivo.monto + efectivo.propina + entradas - salidas) };
}

export interface TerminalVisible { id: number; nombre: string; proveedor: string | null; tipo: string; pasarela: Pas | null; comision: Comision | null; sugerida: boolean }

/** Terminales que esta persona puede usar ahora (activas, de la sucursal; con «propia», solo las suyas y las libres) y cuál se sugiere. */
export async function terminalesVisibles(c: Cx, cfg: CajaCfg, u: Quien, turno: Fila | null): Promise<TerminalVisible[]> {
  if (!cfg.terminales) return [];
  const todas = await c.filas('SELECT id, nombre, proveedor, tipo, pasarela, predeterminada, caja_id, usuario_id FROM caja_terminales WHERE negocio_id = ? AND sucursal_id = ? AND activa = 1 ORDER BY orden, id', [c.nid, c.sid]);
  const miCaja = turno && turno['caja_id'] !== null && turno['caja_id'] !== undefined ? Number(turno['caja_id']) : null;
  const libre = (t: Fila) => t['caja_id'] === null && t['usuario_id'] === null;
  const mia = (t: Fila) => (miCaja !== null && Number(t['caja_id']) === miCaja) || (t['usuario_id'] !== null && Number(t['usuario_id']) === u.id);
  const vis = todas.filter((t) => !cfg.terminal_propia || libre(t) || mia(t));
  let sug: number | null = null;
  const dePrimera = vis.find((t) => miCaja !== null && Number(t['caja_id']) === miCaja) ?? vis.find((t) => t['usuario_id'] !== null && Number(t['usuario_id']) === u.id);
  const pred = vis.find((t) => Number(t['predeterminada']) === 1);
  if (dePrimera) sug = Number(dePrimera['id']);   // la asignada a mi caja o a mi persona manda
  else if (pred) sug = Number(pred['id']);        // si no, la predeterminada de la sucursal
  else if (vis.length === 1) sug = Number(vis[0]!['id']);
  else if (vis.length > 1) {
    const ult = (await c.filas('SELECT terminal_id FROM pagos WHERE negocio_id = ? AND creado_por = ? AND terminal_id IS NOT NULL ORDER BY id DESC LIMIT 1', [c.nid, u.id]))[0];
    if (ult && vis.some((t) => Number(t['id']) === Number(ult['terminal_id']))) sug = Number(ult['terminal_id']);
  }
  // Comisión del proveedor de cada terminal manual (si el proveedor tiene la suya)
  const provs = new Map<string, Comision>();
  for (const x of await c.filas('SELECT nombre, comision_fija, comision_pct FROM caja_proveedores WHERE negocio_id = ? AND comision_fija IS NOT NULL AND comision_pct IS NOT NULL', [c.nid])) provs.set(String(x['nombre']).toLowerCase(), { activa: true, fija: Number(x['comision_fija']), pct: Number(x['comision_pct']) });
  return vis.map((t) => ({ id: Number(t['id']), nombre: String(t['nombre']), proveedor: t['proveedor'] === null ? null : String(t['proveedor']), tipo: String(t['tipo']), pasarela: esPas(t['pasarela']) ? t['pasarela'] : String(t['tipo']) === 'conectada' ? 'mercadopago' : null, comision: t['proveedor'] === null ? null : provs.get(String(t['proveedor']).toLowerCase()) ?? null, sugerida: Number(t['id']) === sug }));
}

/** Tarjeta cobrada por terminal en un turno (para conciliar con cada aparato). */
export async function tarjetaPorTerminal(c: Cx, turnoId: number) {
  return (await c.filas("SELECT ct.nombre AS nombre, SUM(p.monto) AS m, SUM(p.propina) AS pr, COUNT(*) AS n FROM pagos p LEFT JOIN caja_terminales ct ON ct.id = p.terminal_id WHERE p.negocio_id = ? AND p.turno_id = ? AND p.metodo = 'tarjeta' AND p.anulado = 0 GROUP BY p.terminal_id, ct.nombre ORDER BY ct.nombre", [c.nid, turnoId]))
    .map((f) => ({ terminal: f['nombre'] === null ? 'Sin terminal' : String(f['nombre']), n: Number(f['n']), monto: redondear(Number(f['m'])), propina: redondear(Number(f['pr'])) }));
}

/** Comisión de la terminal por defecto de una sucursal (la que vería Pedidos al estimar el total con tarjeta); null si no hay o no tiene. */
export async function comisionPredeterminada(negocioId: number, sucursalId: number): Promise<Comision | null> {
  const ts = await filas('SELECT tipo, pasarela, proveedor, predeterminada FROM caja_terminales WHERE negocio_id = ? AND sucursal_id = ? AND activa = 1 ORDER BY orden, id', [negocioId, sucursalId]);
  const t = ts.find((x) => Number(x['predeterminada']) === 1) ?? (ts.length === 1 ? ts[0] : undefined);
  if (!t) return null;
  if (String(t['tipo']) === 'conectada') return (await leerMp(negocioId, esPas(t['pasarela']) ? t['pasarela'] : 'mercadopago')).comision;
  if (t['proveedor'] === null) return null;
  const f = (await filas('SELECT comision_fija, comision_pct FROM caja_proveedores WHERE negocio_id = ? AND nombre = ? AND comision_fija IS NOT NULL AND comision_pct IS NOT NULL', [negocioId, String(t['proveedor'])]))[0];
  return f ? { activa: true, fija: Number(f['comision_fija']), pct: Number(f['comision_pct']) } : null;
}
