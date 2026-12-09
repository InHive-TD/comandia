/**
 * Registro de actividad (solo lectura; no existe forma de editarlo ni borrarlo).
 *   GET /admin/bitacora?usuario=ID&sucursal=ID&desde=AAAA-MM-DD&hasta=AAAA-MM-DD&q=texto&antes=ID  → hasta 100 registros, del más nuevo al más viejo
 *   GET /admin/bitacora/usuarios                                                                      → personas que aparecen en el registro (para el filtro)
 *   GET /admin/bitacora/verificar                                                                     → revisa que la cadena de códigos esté íntegra (administrador de la empresa)
 * El administrador ve toda la empresa; el gerente, solo su sucursal.
 */
import type { FastifyInstance } from 'fastify';
import { requerirGestion, type Usuario } from '../../auth.js';
import { permisosDe } from '../../permisos.js';
import { filas } from '../../db.js';
import { ErrorHttp } from '../../errores.js';
import { verificarCadena } from '../../bitacora.js';
import { entero } from '../../util.js';

export async function rutasAdminBitacora(app: FastifyInstance): Promise<void> {
  /** Administrador: siempre. Gerente: solo con el permiso delegado «Ver registro de actividad» (y solo su sucursal). */
  const quienVe = async (req: Parameters<typeof requerirGestion>[0]): Promise<Usuario> => {
    const yo = await requerirGestion(req);
    if (yo.alcance !== null && !(await permisosDe(yo.id)).includes('bitacora_ver')) throw new ErrorHttp(403, 'sin_permiso', 'No tienes permiso para ver el registro de actividad. Pídelo al administrador.');
    return yo;
  };

  app.get('/admin/bitacora', async (req) => {
    const yo = await quienVe(req);
    const q = req.query as Record<string, unknown>;
    const nid = req.negocio.id;
    const cond = ['b.negocio_id = ?']; const par: unknown[] = [nid];
    if (yo.alcance !== null) { cond.push('b.sucursal_id = ?'); par.push(yo.alcance); }
    else if (entero(q['sucursal']) > 0) { cond.push('b.sucursal_id = ?'); par.push(entero(q['sucursal'])); }
    if (entero(q['usuario']) > 0) { cond.push('b.usuario_id = ?'); par.push(entero(q['usuario'])); }
    const fecha = (v: unknown): string | null => (/^\d{4}-\d{2}-\d{2}$/.test(String(v ?? '')) ? String(v) : null);
    if (fecha(q['desde'])) { cond.push('b.creado_en >= ?'); par.push(fecha(q['desde'])); }
    if (fecha(q['hasta'])) { cond.push('b.creado_en < ? + INTERVAL 1 DAY'); par.push(fecha(q['hasta'])); }
    const texto = String(q['q'] ?? '').trim().slice(0, 60);
    if (texto) { cond.push('(b.accion LIKE ? OR b.ruta LIKE ? OR b.resumen LIKE ?)'); par.push(`%${texto}%`, `%${texto}%`, `%${texto}%`); }
    if (entero(q['antes']) > 0) { cond.push('b.id < ?'); par.push(entero(q['antes'])); }
    const r = await filas(
      `SELECT b.id, b.usuario_id, b.usuario_nombre, b.rol, b.sucursal_id, s.nombre AS sucursal, b.metodo, b.ruta, b.accion, b.entidad_id, b.resumen, b.estado, b.ip, b.creado_en
         FROM bitacora b LEFT JOIN sucursales s ON s.id = b.sucursal_id WHERE ${cond.join(' AND ')} ORDER BY b.id DESC LIMIT 101`,
      par,
    );
    return { ok: true, hay_mas: r.length > 100, registros: r.slice(0, 100).map((x) => ({ id: Number(x['id']), usuario_id: x['usuario_id'] === null ? null : Number(x['usuario_id']), usuario: x['usuario_nombre'], rol: x['rol'], sucursal: x['sucursal'], metodo: x['metodo'], ruta: x['ruta'], accion: x['accion'], entidad_id: x['entidad_id'], resumen: x['resumen'], estado: Number(x['estado']), ip: x['ip'], fecha: x['creado_en'] })) };
  });

  app.get('/admin/bitacora/usuarios', async (req) => {
    const yo = await quienVe(req);
    const r = await filas(
      `SELECT usuario_id AS id, MAX(usuario_nombre) AS nombre, MAX(rol) AS rol FROM bitacora WHERE negocio_id = ? AND usuario_id IS NOT NULL${yo.alcance === null ? '' : ' AND sucursal_id = ?'} GROUP BY usuario_id ORDER BY nombre`,
      yo.alcance === null ? [req.negocio.id] : [req.negocio.id, yo.alcance],
    );
    return { ok: true, usuarios: r.map((x) => ({ id: Number(x['id']), nombre: x['nombre'], rol: x['rol'] })) };
  });

  app.get('/admin/bitacora/verificar', async (req) => {
    const yo = await requerirGestion(req);
    if (yo.alcance !== null) throw new ErrorHttp(403, 'sin_permiso', 'Solo el administrador de la empresa puede verificar el registro completo.');
    const r = await verificarCadena(req.negocio.id);
    return { ok: true, ...r, integra: r.roto === null };
  });
}
