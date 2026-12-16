/**
 * Escalera de bloqueos de las cuentas, compartida por el inicio de sesión de cada empresa y por la entrada general (comandia.mx/login):
 * 3 fallos seguidos → 5 min; otros 3 → 1 hora; otros 3 → bloqueo permanente (lo quita un administrador).
 * Un administrador general nunca queda bloqueado para siempre (nadie podría desbloquearlo): se repite la hora.
 */
import { ejecutar } from './db.js';
import { ErrorHttp } from './errores.js';

export interface CuentaLogin { id: number; rol: string; fallos_login: number; nivel_bloqueo: number }

/** Anota un fallo de contraseña. Devuelve el error de bloqueo si este fallo bloqueó la cuenta; si no, null. */
export async function anotarFallo(f: CuentaLogin): Promise<ErrorHttp | null> {
  const fallos = Number(f.fallos_login) + 1;
  if (fallos < 3) {
    await ejecutar('UPDATE usuarios SET fallos_login = ? WHERE id = ?', [fallos, Number(f.id)]);
    return null;
  }
  const nivel = Number(f.nivel_bloqueo) + 1;
  const permanente = nivel >= 3 && String(f.rol) !== 'admin';
  const minutos = nivel === 1 ? 5 : 60;
  await ejecutar(
    'UPDATE usuarios SET fallos_login = 0, nivel_bloqueo = ?, bloqueado = ?, bloqueo_hasta = ' + (permanente ? 'NULL' : 'DATE_ADD(NOW(), INTERVAL ? MINUTE)') + ' WHERE id = ?',
    permanente ? [Math.min(nivel, 3), 1, Number(f.id)] : [Math.min(nivel, 2), 0, minutos, Number(f.id)],
  );
  return new ErrorHttp(permanente ? 423 : 429, 'bloqueado', permanente
    ? 'Demasiados intentos fallidos: la cuenta quedó bloqueada. Pide a tu administrador que la desbloquee.'
    : `Demasiados intentos fallidos. La cuenta queda bloqueada ${minutos === 5 ? '5 minutos' : '1 hora'}.`);
}

/** Mensaje si la cuenta está bloqueada ahora mismo (permanente o temporal); null si puede intentar. */
export function bloqueoActual(f: { bloqueado: unknown; espera: unknown }): ErrorHttp | null {
  if (Number(f.bloqueado) === 1) return new ErrorHttp(423, 'bloqueado', 'Esta cuenta está bloqueada por seguridad. Pide a tu administrador que la desbloquee.');
  if (Number(f.espera) > 0) {
    const min = Math.ceil(Number(f.espera) / 60);
    return new ErrorHttp(429, 'bloqueado', `Cuenta bloqueada temporalmente por demasiados intentos. Vuelve a intentar en ${min} minuto${min === 1 ? '' : 's'}.`);
  }
  return null;
}
