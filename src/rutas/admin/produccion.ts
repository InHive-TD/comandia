/**
 * Producción de preparados (bases y salsas con existencia propia). Ver src/produccion.ts.
 *   GET  /admin/produccion?sucursal=ID[&insumo=ID&cantidad=N[&tandas=N]]  → preparados con existencia y costos, producido hoy y, si se pide, la cuenta de una tanda
 *   POST { accion: 'producir', sucursal_id, insumo_id, cantidad, tandas?, caduca?, nota? }   (permiso «Registrar producción»)
 *   POST { accion: 'existencia', insumo_id, activo }                                          (administrador y gerente)
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { cuerpoJson, exigirMetodo, requerirGestion } from '../../auth.js';
import { ejecutar, fila, filas, transaccion } from '../../db.js';
import { ErrorHttp, fallo } from '../../errores.js';
import { fijarExistencia, planProduccion, preparadosDe, producir } from '../../produccion.js';
import { requerirPermiso } from '../../permisos.js';
import { recetasEncendidas } from '../../recetario.js';
import { entero } from '../../util.js';
import { numero, redondo } from './inventario.js';

/** Quita todo lo que sea costo de lo que ve quien no gestiona (cocina, caja, mesero). */
function sinCostos<T>(v: T): T {
  if (Array.isArray(v)) return v.map(sinCostos) as unknown as T;
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([k]) => !/^costo/.test(k)).map(([k, x]) => [k, sinCostos(x)])) as T;
  return v;
}

export async function rutasAdminProduccion(app: FastifyInstance): Promise<void> {
  const moduloActivo = async (nid: number): Promise<void> => {
    if (!(await recetasEncendidas({ ejecutar, filas, nid, sid: 0 }))) throw new ErrorHttp(403, 'modulo_apagado', 'Recetas no está activado para esta empresa.');
  };
  const sucursalDe = async (req: FastifyRequest, alcance: number | null, pedida: unknown): Promise<number> => {
    const id = alcance ?? (entero(pedida) || (req.sucursalId ?? 0));
    const s = await fila('SELECT id FROM sucursales WHERE id = ? AND negocio_id = ?', [id, req.negocio.id]);
    if (!s) throw new ErrorHttp(404, 'validacion', 'Esa sucursal no existe.');
    return id;
  };

  app.get('/admin/produccion', async (req) => {
    const yo = await requerirPermiso(req, 'produccion_registrar');
    const nid = req.negocio.id;
    await moduloActivo(nid);
    const q = req.query as Record<string, unknown>;
    const sid = await sucursalDe(req, yo.alcance, q['sucursal']);
    const preparados = await preparadosDe(nid, sid);
    const hoy = (await filas(
      `SELECT p.id, p.insumo_id, i.nombre, i.unidad, p.cantidad, p.costo_unit, p.nota, u.nombre AS quien, p.creado_en
         FROM inv_producciones p JOIN inv_insumos i ON i.id = p.insumo_id LEFT JOIN usuarios u ON u.id = p.usuario_id
        WHERE p.negocio_id = ? AND p.sucursal_id = ? AND p.creado_en >= DATE(NOW() - INTERVAL 4 HOUR) + INTERVAL 4 HOUR ORDER BY p.id DESC LIMIT 30`, [nid, sid]))
      .map((x) => ({ id: Number(x['id']), insumo_id: Number(x['insumo_id']), nombre: x['nombre'], unidad: x['unidad'], cantidad: Number(x['cantidad']), costo_unit: Number(x['costo_unit']), nota: x['nota'] ?? null, quien: x['quien'] ?? null, creado_en: x['creado_en'] }));
    const out: Record<string, unknown> = { ok: true, sucursal_id: sid, preparados, historial: hoy, gestion: yo.rol === 'admin' || yo.rol === 'gerente' };
    if (entero(q['insumo']) > 0 && Number(q['cantidad']) > 0) {
      const t = Number(q['tandas']);
      out['plan'] = await planProduccion({ ejecutar, filas, nid, sid }, entero(q['insumo']), Number(q['cantidad']), t > 0 ? t : undefined);
    }
    return yo.rol === 'admin' || yo.rol === 'gerente' ? out : sinCostos(out);
  });

  app.post('/admin/produccion', async (req, reply) => {
    exigirMetodo(req, 'POST');
    const d = cuerpoJson(req);
    const accion = String(d['accion'] ?? '');
    const nid = req.negocio.id;
    await moduloActivo(nid);

    if (accion === 'existencia') {
      const yo = await requerirGestion(req);
      void yo;
      const id = entero(d['insumo_id']);
      const activo = d['activo'] === true || d['activo'] === 1;
      await fijarExistencia(nid, id, activo);
      const n = await fila('SELECT nombre FROM inv_insumos WHERE id = ?', [id]);
      req.resumenBitacora = `${activo ? 'Activó' : 'Apagó'} la existencia propia de ${String(n?.['nombre'] ?? 'un preparado')}`;
      return { ok: true };
    }

    if (accion !== 'producir') throw fallo('Acción no reconocida.');
    const yo = await requerirPermiso(req, 'produccion_registrar');
    const sid = await sucursalDe(req, yo.alcance, d['sucursal_id']);
    const salio = redondo(numero(d['cantidad'], 'Lo que salió', { permitirCero: false }), 3);
    const tandas = String(d['tandas'] ?? '').trim() === '' ? undefined : numero(d['tandas'], 'Las tandas', { permitirCero: false });
    const caduca = String(d['caduca'] ?? '').trim() === '' ? null : String(d['caduca']).trim();
    if (caduca !== null && (!/^\d{4}-\d{2}-\d{2}$/.test(caduca) || Number.isNaN(Date.parse(caduca)))) throw fallo('La fecha de caducidad no es válida.');
    const r = await transaccion((tx) => producir(tx, nid, sid, yo.id, entero(d['insumo_id']), salio, { tandas, caduca, nota: String(d['nota'] ?? '').trim() || null }));
    req.resumenBitacora = `Produjo ${r.salio} ${r.unidad} de ${r.nombre}`;
    reply.code(201);
    return { ok: true, produccion: r };
  });
}
