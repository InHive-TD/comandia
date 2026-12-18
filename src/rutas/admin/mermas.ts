/**
 * Mermas desde Cocina, Caja y Tomar pedidos (además de Administración).
 *   GET  /admin/mermas?sucursal=   → insumos de la sucursal con su existencia, motivos y lo registrado hoy
 *   POST /admin/mermas { sucursal_id?, insumo_id, cantidad, motivo, nota? }
 * Funciona solo si Mermas está encendido (Inventario → Ajustes) y la persona tiene el permiso «mermas_registrar»
 * (administrador y gerente siempre lo tienen). Quien lo tiene por delegación no ve costos.
 */
import type { FastifyInstance } from 'fastify';
import { cuerpoJson, exigirMetodo } from '../../auth.js';
import { fila, filas, transaccion } from '../../db.js';
import { ErrorHttp, fallo } from '../../errores.js';
import { requerirPermiso } from '../../permisos.js';
import { entero } from '../../util.js';
import { existenciaActual, mover, numero, redondo, texto } from './inventario.js';
import { mermasActivas } from './resurtido.js';

export const MOTIVOS_MERMA_CAJA: Record<string, string> = {
  caducado: 'Caducó',
  danado: 'Dañado o se cayó',
  error_cocina: 'Error de cocina',
  cortesia: 'Cortesía',
  robo: 'Faltante o robo',
  otro: 'Otro',
};

export async function rutasAdminMermas(app: FastifyInstance): Promise<void> {
  const contexto = async (req: Parameters<typeof requerirPermiso>[0], pedida: unknown) => {
    const yo = await requerirPermiso(req, 'mermas_registrar');
    const nid = req.negocio.id;
    if (!(await mermasActivas(nid))) throw new ErrorHttp(403, 'modulo_apagado', 'Mermas no está activado.');
    const id = yo.alcance ?? (entero(pedida) || (req.sucursalId ?? 0));
    const s = await fila('SELECT id FROM sucursales WHERE id = ? AND negocio_id = ?', [id, nid]);
    if (!s) throw new ErrorHttp(404, 'validacion', 'Esa sucursal no existe.');
    return { yo, nid, sid: id, gestion: yo.rol === 'admin' || yo.rol === 'gerente' };
  };

  app.get('/admin/mermas', async (req) => {
    const { yo, nid, sid, gestion } = await contexto(req, (req.query as Record<string, unknown>)['sucursal']);
    const ins = await filas(
      `SELECT i.id, i.nombre, i.categoria, i.unidad, i.costo, COALESCE(e.cantidad, 0) AS existencia
         FROM inv_insumos i
         LEFT JOIN inv_existencias e ON e.insumo_id = i.id AND e.sucursal_id = ?
        WHERE i.negocio_id = ? AND i.activo = 1 AND (i.sucursal_id IS NULL OR i.sucursal_id = ?)
          AND NOT EXISTS (SELECT 1 FROM inv_insumo_off o WHERE o.insumo_id = i.id AND o.sucursal_id = ?)
        ORDER BY i.categoria IS NULL, i.categoria, i.nombre`, [sid, nid, sid, sid]);
    const hoy = await filas(
      `SELECT m.id, m.cantidad, m.motivo, m.nota, m.creado_en, i.nombre AS insumo, i.unidad, u.nombre AS quien
         FROM inv_movimientos m JOIN inv_insumos i ON i.id = m.insumo_id LEFT JOIN usuarios u ON u.id = m.usuario_id
        WHERE m.negocio_id = ? AND m.sucursal_id = ? AND m.tipo = 'merma' AND m.creado_en >= DATE(NOW() - INTERVAL 4 HOUR) + INTERVAL 4 HOUR
        ORDER BY m.id DESC LIMIT 30`, [nid, sid]);
    return {
      ok: true, sucursal_id: sid, gestion, yo: yo.id,
      motivos: Object.entries(MOTIVOS_MERMA_CAJA).map(([id, nombre]) => ({ id, nombre })),
      insumos: ins.map((i) => ({ id: Number(i['id']), nombre: i['nombre'], categoria: i['categoria'] ?? 'Otros', unidad: i['unidad'], existencia: Number(i['existencia']), ...(gestion ? { costo: Number(i['costo']) } : {}) })),
      hoy: hoy.map((m) => ({ id: Number(m['id']), insumo: m['insumo'], unidad: m['unidad'], cantidad: Math.abs(Number(m['cantidad'])), motivo: MOTIVOS_MERMA_CAJA[String(m['motivo'])] ?? m['motivo'], nota: m['nota'] ?? null, quien: m['quien'] ?? null, hora: m['creado_en'] })),
    };
  });

  app.post('/admin/mermas', async (req, reply) => {
    exigirMetodo(req, 'POST');
    const d = cuerpoJson(req);
    const { yo, nid, sid } = await contexto(req, d['sucursal_id']);
    const insumo = await fila(
      `SELECT i.id, i.nombre, i.unidad, i.costo FROM inv_insumos i WHERE i.id = ? AND i.negocio_id = ? AND i.activo = 1 AND (i.sucursal_id IS NULL OR i.sucursal_id = ?)`, [entero(d['insumo_id']), nid, sid]);
    if (!insumo) throw new ErrorHttp(404, 'validacion', 'Ese insumo no existe.');
    const cantidad = redondo(numero(d['cantidad'], 'La cantidad', { permitirCero: false }), 3);
    const motivo = String(d['motivo'] ?? '');
    if (!Object.hasOwn(MOTIVOS_MERMA_CAJA, motivo)) throw fallo('Elige el motivo de la merma.');
    const nota = texto(d['nota'], 'La nota', 255);
    if (motivo === 'otro' && !nota) throw fallo('Cuando el motivo es «Otro», escribe una nota.');
    await transaccion(async (tx) => {
      const hay = await existenciaActual(tx, Number(insumo['id']), sid);
      if (cantidad > hay) throw fallo(`Solo hay ${redondo(hay, 3)} ${insumo['unidad']} de ${insumo['nombre']}. Pide al administrador que haga un conteo si la existencia no es correcta.`);
      await mover(tx, { nid, sid, insumo: Number(insumo['id']), tipo: 'merma', cantidad: -cantidad, costo: Number(insumo['costo']), motivo, nota, usuario: yo.id });
    });
    req.resumenBitacora = `Registró una merma: ${cantidad} ${insumo['unidad']} de ${insumo['nombre']} (${MOTIVOS_MERMA_CAJA[motivo]})`;
    reply.code(201);
    return { ok: true };
  });
}
