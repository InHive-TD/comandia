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
import type { CajaCfg } from './cajaCfg.js';
import { fallo } from './errores.js';
import { redondear, type Cx } from './ordenes.js';

export interface Quien { id: number; rol: string }
type Fila = Record<string, unknown>;

/** El turno de esta persona en esta sucursal (null si no tiene abierto). */
export async function turnoAbierto(c: Cx, cfg: CajaCfg, u: Quien): Promise<Fila | null> {
  const base = "SELECT * FROM caja_turnos WHERE negocio_id = ? AND sucursal_id = ? AND estado = 'abierto'";
  const propio = cfg.modo === 'cajas' || (cfg.modo === 'personal' && u.rol === 'mesero');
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
  if (cfg.modo === 'cajas') {
    const f = (await c.filas('SELECT id, nombre FROM caja_cajas WHERE id = ? AND negocio_id = ? AND sucursal_id = ? AND activa = 1', [cajaId ?? 0, c.nid, c.sid]))[0];
    if (!f) {
      const hay = (await c.filas('SELECT id FROM caja_cajas WHERE negocio_id = ? AND sucursal_id = ? AND activa = 1 LIMIT 1', [c.nid, c.sid])).length > 0;
      throw fallo(hay ? 'Elige una caja.' : 'Esta sucursal todavía no tiene cajas. El administrador debe crearlas en Ajustes de caja → Cajas con nombre.');
    }
    if ((await c.filas("SELECT id FROM caja_turnos WHERE caja_id = ? AND estado = 'abierto'", [f['id']])).length > 0) throw fallo(`${String(f['nombre'])} ya tiene un turno abierto.`, 409);
    tipo = 'caja';
    caja = Number(f['id']);
  } else if (cfg.modo === 'personal' && u.rol === 'mesero') tipo = 'personal';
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
