/**
 * Tope del dueño: nadie por debajo puede dar lo que no se dio desde arriba.
 * Un gerente solo puede ENCENDER, en su sucursal, un interruptor que está encendido para toda la empresa
 * (o que el dueño ya dejó encendido en esa sucursal). Apagar o ajustar siempre puede.
 */
import { filas } from './db.js';
import { ErrorHttp } from './errores.js';

export const TEXTO_TOPE = 'Lo activa el administrador de la empresa.';

/** ¿Está encendido para toda la empresa? (valor «1» en la clave general). */
export async function generalEncendido(nid: number, clave: string): Promise<boolean> {
  const r = await filas('SELECT valor FROM ajustes WHERE negocio_id = ? AND clave = ?', [nid, clave]);
  return String(r[0]?.['valor'] ?? '') === '1';
}

/** Lanza 403 si un gerente (alcance ≠ null) intenta encender «nombre» y ni la empresa ni el dueño lo habían encendido. */
export async function exigirTope(alcance: number | null, nid: number, clave: string, sid: number, activo: boolean, nombre: string): Promise<void> {
  if (alcance === null || !activo) return;
  if (await generalEncendido(nid, clave)) return;
  const propio = await filas('SELECT valor FROM ajustes WHERE negocio_id = ? AND clave = ?', [nid, `${clave}@${sid}`]);
  if (String(propio[0]?.['valor'] ?? '') === '1') return;
  throw new ErrorHttp(403, 'validacion', `«${nombre}» no está activado para toda la empresa. Pídele al administrador que lo active para poder activarlo aquí.`);
}

/** Cuando un gerente ENCIENDE algo que la empresa ya tiene encendido, su sucursal no guarda un «sí» propio: simplemente hereda.
 *  Así, si el dueño lo apaga para toda la empresa, se apaga también en esa sucursal; y solo queda guardado lo que el gerente APAGÓ,
 *  que se respeta aunque el dueño apague y vuelva a encender. Un «sí» propio ya guardado por el dueño se conserva. */
export async function heredarEnSucursal(alcance: number | null, nid: number, clave: string, sid: number, activo: boolean): Promise<boolean> {
  if (alcance === null || !activo) return false;
  if (!(await generalEncendido(nid, clave))) return false;
  const propio = await filas('SELECT valor FROM ajustes WHERE negocio_id = ? AND clave = ?', [nid, `${clave}@${sid}`]);
  return String(propio[0]?.['valor'] ?? '') !== '1';
}
