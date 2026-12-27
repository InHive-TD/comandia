/**
 * QR por mesa (opcional, APAGADO por defecto; se enciende por sucursal en Sucursales y mesas → Enlace y QR → QR mesas).
 *
 * Cada mesa tiene su propio código aleatorio (mesas.qr_token) y NO su número: el número se podría adivinar para pedir a nombre
 * de otra mesa. Regenerar el código invalida el QR anterior (por si se pierde o se filtra); renombrar la mesa no lo cambia.
 *
 * Ajuste `qr_mesas@<sucursal>` = { activo, fija, solo_aqui }
 *   fija:      el comensal no puede cambiar la mesa (la decide el servidor, no la pantalla).
 *   solo_aqui: desde estos QR solo se puede «comer aquí» (el servidor lo impone).
 */
import { randomBytes } from 'node:crypto';
import type { Cx } from './ordenes.js';

export interface CfgQrMesas { activo: boolean; fija: boolean; solo_aqui: boolean }
export const CFG_QR_MESAS_DEFECTO: CfgQrMesas = { activo: false, fija: true, solo_aqui: true };

/** Valida lo guardado o recibido: lo que falte toma el valor de fábrica (activo: apagado; fija y solo_aqui: encendidos). */
export function limpiarCfgQr(v: unknown): CfgQrMesas {
  const o = (v !== null && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  return { activo: o['activo'] === true, fija: o['fija'] !== false, solo_aqui: o['solo_aqui'] !== false };
}

export async function cfgQrMesas(c: Cx, sid: number): Promise<CfgQrMesas> {
  const f = (await c.filas('SELECT valor FROM ajustes WHERE negocio_id = ? AND clave = ?', [c.nid, `qr_mesas@${sid}`]))[0];
  if (!f) return { ...CFG_QR_MESAS_DEFECTO };
  try { return limpiarCfgQr(JSON.parse(String(f['valor']))); } catch { return { ...CFG_QR_MESAS_DEFECTO }; }
}

export async function guardarCfgQr(c: Cx, sid: number, cfg: CfgQrMesas): Promise<void> {
  await c.ejecutar('INSERT INTO ajustes (negocio_id, clave, valor) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor)', [c.nid, `qr_mesas@${sid}`, JSON.stringify(cfg)]);
}

/** 12 caracteres (72 bits) seguros para una dirección. */
export const nuevoToken = (): string => randomBytes(9).toString('base64url');

/** Da su código a las mesas que aún no lo tienen (mesas anteriores a esta función o recién creadas). */
export async function asegurarTokens(c: Cx, sid: number): Promise<void> {
  const sin = await c.filas('SELECT id FROM mesas WHERE negocio_id = ? AND sucursal_id = ? AND qr_token IS NULL', [c.nid, sid]);
  for (const m of sin) {
    for (let intento = 0; intento < 5; intento++) {
      try { await c.ejecutar('UPDATE mesas SET qr_token = ? WHERE id = ? AND negocio_id = ? AND qr_token IS NULL', [nuevoToken(), m['id'], c.nid]); break; }
      catch (e) { if (!/duplicate/i.test(String((e as Error).message))) throw e; }   // código repetido (casi imposible): se prueba otro
    }
  }
}

export interface MesaQr { mesa_id: number; nombre: string; fija: boolean; solo_aqui: boolean }

/** La mesa a la que pertenece un código, SOLO si el QR por mesa está encendido en la sucursal del contexto. Si no, null. */
export async function mesaDeQr(c: Cx, token: unknown): Promise<MesaQr | null> {
  const t = typeof token === 'string' ? token.trim() : '';
  if (!/^[A-Za-z0-9_-]{8,16}$/.test(t)) return null;
  const cfg = await cfgQrMesas(c, c.sid);
  if (!cfg.activo) return null;
  const m = (await c.filas('SELECT id, nombre FROM mesas WHERE negocio_id = ? AND sucursal_id = ? AND activa = 1 AND qr_token = ?', [c.nid, c.sid, t]))[0];
  if (!m) return null;
  return { mesa_id: Number(m['id']), nombre: String(m['nombre']), fija: cfg.fija, solo_aqui: cfg.solo_aqui };
}
