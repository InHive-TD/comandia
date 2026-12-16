/**
 * Entrada general del personal: comandia.mx/login.
 *   POST /api/entrar { correo, password } → { ok, empresas: [{ slug, nombre }] }
 * Solo dice en QUÉ empresas coincide ese correo con esa contraseña. El inicio de sesión de verdad lo hace la pantalla
 * en /<empresa>/api/login (con sus bloqueos, su sesión y la regla de un dispositivo por usuario) y luego manda a cada
 * quien a su pantalla según su rol. Así la seguridad es la misma que entrando por la dirección de la empresa.
 * Protecciones: máximo 10 intentos fallidos por conexión y 6 por correo cada 10 minutos; mensaje genérico; tiempo parejo.
 */
import bcrypt from 'bcryptjs';
import type { FastifyInstance } from 'fastify';
import { cuerpoJson } from '../auth.js';
import { anotarFallo, bloqueoActual } from '../bloqueos.js';
import { ejecutar, fila, filas } from '../db.js';
import { ErrorHttp } from '../errores.js';

const HASH_RELLENO = bcrypt.hashSync('relleno-para-igualar-tiempos', 10);
const esperar = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const MENSAJE = 'Correo o contraseña incorrectos. Si no tienes correo registrado, entra por la dirección de tu restaurante.';

export async function rutasEntradaGeneral(app: FastifyInstance): Promise<void> {
  app.post('/api/entrar', async (req) => {
    const d = cuerpoJson(req);
    const correo = String(d['correo'] ?? '').trim().toLowerCase();
    const password = String(d['password'] ?? '');
    if (!correo || !password || [...correo].length > 150 || password.length > 200) throw new ErrorHttp(400, 'datos', 'Escribe tu correo y tu contraseña.');
    const ip = req.ip.slice(0, 45);
    const etiqueta = ('@g:' + correo).slice(0, 40);
    await ejecutar('DELETE FROM intentos_login WHERE creado_en < (NOW() - INTERVAL 1 DAY)');
    const porIp = await fila("SELECT COUNT(*) AS n FROM intentos_login WHERE negocio_id = 0 AND ip = ? AND usuario LIKE '@g:%' AND creado_en > (NOW() - INTERVAL 10 MINUTE)", [ip]);
    const porCorreo = await fila('SELECT COUNT(*) AS n FROM intentos_login WHERE negocio_id = 0 AND usuario = ? AND creado_en > (NOW() - INTERVAL 10 MINUTE)', [etiqueta]);
    if (Number(porIp?.['n']) >= 10 || Number(porCorreo?.['n']) >= 6) throw new ErrorHttp(429, 'bloqueado', 'Demasiados intentos. Espera 10 minutos e inténtalo de nuevo.');

    // Mismas reglas que el inicio de sesión de cada empresa: una cuenta bloqueada no se prueba, y cada fallo cuenta para su bloqueo.
    const cand = await filas(
      `SELECT u.id, u.rol, u.password_hash, u.clave_pendiente, u.bloqueado, u.fallos_login, u.nivel_bloqueo,
              GREATEST(0, TIMESTAMPDIFF(SECOND, NOW(), u.bloqueo_hasta)) AS espera, n.slug, n.nombre
         FROM usuarios u JOIN negocios n ON n.id = u.negocio_id
        WHERE LOWER(u.correo) = ? AND u.activo = 1 AND n.activo = 1 LIMIT 10`,
      [correo],
    );
    const coinciden: { slug: string; nombre: string }[] = [];
    let aviso: ErrorHttp | null = null;
    for (const c of cand.length ? cand : [null]) {
      const bloqueo = c ? bloqueoActual({ bloqueado: c['bloqueado'], espera: c['espera'] }) : null;
      if (bloqueo) { aviso = aviso ?? bloqueo; continue; }
      const pendiente = !!c && Number(c['clave_pendiente']) === 1;
      const ok = await bcrypt.compare(password, c && !pendiente ? String(c['password_hash']) : HASH_RELLENO);
      if (c && ok && !pendiente) { coinciden.push({ slug: String(c['slug']), nombre: String(c['nombre']) }); continue; }
      if (c && !pendiente) {
        const cerrada = await anotarFallo({ id: Number(c['id']), rol: String(c['rol']), fallos_login: Number(c['fallos_login']), nivel_bloqueo: Number(c['nivel_bloqueo']) });
        if (cerrada) aviso = aviso ?? cerrada;
      }
    }
    if (!coinciden.length) {
      await ejecutar('INSERT INTO intentos_login (negocio_id, ip, usuario) VALUES (0, ?, ?)', [ip, etiqueta]);
      await esperar(400);
      throw aviso ?? new ErrorHttp(401, 'credenciales', MENSAJE);
    }
    return { ok: true, empresas: coinciden };
  });
}
