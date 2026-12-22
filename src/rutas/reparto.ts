/**
 * Reparto a domicilio (ver ../reparto.ts).
 *
 *   GET  /reparto → portal del repartidor: { cfg, yo, listos, en_camino, entregados, efectivo }
 *   POST /reparto { accion, orden_id } →
 *        tomar      el repartidor toma un pedido «Listo para reparto» y sale (queda «En camino»)
 *        avisar     anota la hora en que se avisó al cliente (el mensaje de WhatsApp lo abre la pantalla)
 *        entregar   { cobrado } marca entregado; con cobrado=true registra el saldo como pago en efectivo del repartidor
 *        devolver   regresa el pedido a «Listos» (se tomó por error o no se pudo entregar)
 *   GET  /reparto/repartidores → repartidores de la sucursal (para que Caja asigne)
 *   POST /reparto/asignar { orden_id, repartidor_id } → Caja asigna (0 = quitar la asignación)
 *   GET/POST /admin/reparto → ajustes (solo el dueño)
 */
import type { FastifyInstance } from 'fastify';
import { cuerpoJson, exigirMetodo, requerirRol } from '../auth.js';
import { ejecutar } from '../db.js';
import { fallo } from '../errores.js';
import { actualizarPagado, cerrarOrden, contexto, enTransaccion, montoPagado, redondear, textoTurno } from '../ordenes.js';
import { armarMensaje, limpiarCfg, repartoCfg, type RepartoCfg } from '../reparto.js';
import { entero } from '../util.js';

const SELECT_ORDEN = `SELECT o.id, o.fecha_turno, o.turno, o.nombre_cliente, o.telefono, o.direccion, o.referencias, o.total, o.pagado, o.notas, o.repartidor_id,
       DATE_FORMAT(o.creado_en, '%H:%i') AS hora,
       TIMESTAMPDIFF(MINUTE, o.reparto_salida_en, NOW()) AS salio_hace,
       DATE_FORMAT(o.reparto_aviso_en, '%H:%i') AS aviso,
       DATE_FORMAT(o.reparto_entrega_en, '%H:%i') AS entregado_a,
       COALESCE((SELECT SUM(i.cantidad) FROM orden_items i WHERE i.orden_id = o.id), 0) AS piezas,
       COALESCE((SELECT SUM(p.monto) FROM pagos p WHERE p.orden_id = o.id AND p.anulado = 0), 0) AS abonado
  FROM ordenes o`;

const telefonoWa = (t: unknown): string | null => {
  const d = String(t ?? '').replace(/\D/g, '');
  return d.length === 10 ? `52${d}` : d.length === 12 && d.startsWith('52') ? d : null;
};

export async function rutasReparto(app: FastifyInstance): Promise<void> {
  app.route({
    method: ['GET', 'POST'],
    url: '/reparto',
    handler: async (req) => {
      const yo = await requerirRol(req, 'repartidor', 'admin', 'gerente');
      const c = contexto(req);
      const cfg = await repartoCfg(c.nid);
      if (!cfg.activo) throw fallo('El reparto a domicilio no está activado. Actívalo en Ajustes de pedidos → A domicilio.', 403);

      if (req.method === 'POST') {
        const d = cuerpoJson(req);
        const accion = String(d['accion'] ?? '');
        const ordenId = entero(d['orden_id']);
        if (ordenId < 1) throw fallo('Falta el pedido.');
        const o = (await c.filas('SELECT id, sucursal_id, modalidad, estado, repartidor_id, reparto_salida_en, nombre_cliente, telefono, fecha_turno, turno, total FROM ordenes WHERE id = ? AND negocio_id = ? AND sucursal_id = ?', [ordenId, c.nid, c.sid]))[0];
        if (!o || o['modalidad'] !== 'domicilio') throw fallo('Ese pedido ya no existe.', 404);
        const suyo = Number(o['repartidor_id']) === yo.id;
        const salio = o['reparto_salida_en'] !== null;
        const titulo = textoTurno(String(o['fecha_turno'] ?? ''), o['turno'] === null ? null : Number(o['turno'])) ?? `#${ordenId}`;
        req.resumenBitacora = `Reparto · ${titulo} · ${accion}`;

        if (accion === 'tomar') {
          if (o['estado'] !== 'lista') throw fallo('Ese pedido todavía no está listo para reparto.', 409);
          if (salio) throw fallo(suyo ? 'Ya vas en camino con ese pedido.' : 'Otro repartidor ya lo tomó.', 409);
          if (o['repartidor_id'] !== null && !suyo) throw fallo('Ese pedido está asignado a otra persona.', 409);
          if (o['repartidor_id'] === null && cfg.asignacion === 'caja') throw fallo('En este negocio Caja asigna los pedidos de reparto.', 403);
          const r = await ejecutar("UPDATE ordenes SET repartidor_id = ?, reparto_salida_en = NOW() WHERE id = ? AND negocio_id = ? AND estado = 'lista' AND reparto_salida_en IS NULL AND (repartidor_id IS NULL OR repartidor_id = ?)", [yo.id, ordenId, c.nid, yo.id]);
          if (r.affectedRows === 0) throw fallo('Otro repartidor ya lo tomó.', 409);
          return { ok: true };
        }
        if (!suyo && yo.rol === 'repartidor') throw fallo('Ese pedido lo lleva otra persona.', 403);
        if (accion === 'avisar') {
          if (!salio) throw fallo('Primero toma el pedido.', 409);
          await ejecutar('UPDATE ordenes SET reparto_aviso_en = NOW() WHERE id = ? AND negocio_id = ?', [ordenId, c.nid]);
          return { ok: true };
        }
        if (accion === 'devolver') {
          if (o['estado'] !== 'lista') throw fallo('Ese pedido ya no está en reparto.', 409);
          await ejecutar('UPDATE ordenes SET repartidor_id = NULL, reparto_salida_en = NULL, reparto_aviso_en = NULL WHERE id = ? AND negocio_id = ?', [ordenId, c.nid]);
          return { ok: true };
        }
        if (accion === 'entregar') {
          if (!salio) throw fallo('Primero toma el pedido.', 409);
          if (o['estado'] !== 'lista') throw fallo('Ese pedido ya no está en reparto.', 409);
          await cerrarOrden(c, ordenId);   // marca entregado y guarda el tiempo de entrega (igual que Cocina)
          let cobrado = 0;
          await enTransaccion(c, async (t) => {
            await t.ejecutar('UPDATE ordenes SET reparto_entrega_en = NOW() WHERE id = ? AND negocio_id = ?', [ordenId, t.nid]);
            if (d['cobrado'] === true) {
              const tot = (await t.filas('SELECT total FROM ordenes WHERE id = ? AND negocio_id = ? FOR UPDATE', [ordenId, t.nid]))[0];
              const saldo = redondear(Number(tot?.['total'] ?? 0) - (await montoPagado(t, ordenId)));
              if (saldo > 0.004) {
                await t.ejecutar("INSERT INTO pagos (negocio_id, sucursal_id, orden_id, monto, propina, comision, metodo, creado_por) VALUES (?, ?, ?, ?, 0, 0, 'efectivo', ?)", [t.nid, c.sid, ordenId, saldo.toFixed(2), yo.id]);
                cobrado = saldo;
                await actualizarPagado(t, ordenId);
              }
            }
          });
          return { ok: true, cobrado };
        }
        throw fallo('Acción no válida.');
      }

      // ------------------------------------------------------------ GET
      const nombreNegocio = req.negocio.nombre;
      const tarjeta = (f: Record<string, unknown>) => {
        const saldo = redondear(Number(f['total']) - Number(f['abonado']));
        const pedido = textoTurno(String(f['fecha_turno'] ?? ''), f['turno'] === null ? null : Number(f['turno'])) ?? `#${f['id']}`;
        const tel = String(f['telefono'] ?? '');
        const wa = telefonoWa(tel);
        const mensaje = armarMensaje(cfg.mensaje, { cliente: String(f['nombre_cliente']), repartidor: yo.nombre, negocio: nombreNegocio, pedido: `#${String(pedido).slice(-3)}` });
        return {
          id: Number(f['id']), pedido: `#${String(pedido).slice(-3)}`, cliente: f['nombre_cliente'], telefono: tel, direccion: f['direccion'] ?? '', referencias: f['referencias'] ?? '',
          total: Number(f['total']), saldo: saldo > 0.004 ? saldo : 0, pagado: saldo <= 0.004, piezas: Number(f['piezas']), notas: f['notas'] ?? '', hora: f['hora'],
          salio_hace: f['salio_hace'] === null ? null : Number(f['salio_hace']), aviso: f['aviso'] ?? null, entregado_a: f['entregado_a'] ?? null,
          asignado: f['repartidor_id'] !== null && Number(f['repartidor_id']) === yo.id,
          wa: wa ? `https://wa.me/${wa}?text=${encodeURIComponent(mensaje)}` : null,
        };
      };
      const base = `WHERE o.negocio_id = ? AND o.sucursal_id = ? AND o.modalidad = 'domicilio'`;
      const listos = (await c.filas(
        `${SELECT_ORDEN} ${base} AND o.estado = 'lista' AND o.reparto_salida_en IS NULL AND (o.repartidor_id = ?${cfg.asignacion === 'caja' ? '' : ' OR o.repartidor_id IS NULL'}) ORDER BY o.repartidor_id IS NULL, o.creado_en`,
        [c.nid, c.sid, yo.id],
      )).map(tarjeta);
      const enCamino = (await c.filas(`${SELECT_ORDEN} ${base} AND o.estado = 'lista' AND o.repartidor_id = ? AND o.reparto_salida_en IS NOT NULL ORDER BY o.reparto_salida_en`, [c.nid, c.sid, yo.id])).map(tarjeta);
      const entregados = (await c.filas(`${SELECT_ORDEN} ${base} AND o.estado = 'entregada' AND o.repartidor_id = ? AND DATE(o.reparto_entrega_en) = CURDATE() ORDER BY o.reparto_entrega_en DESC LIMIT 100`, [c.nid, c.sid, yo.id])).map(tarjeta);
      const ef = (await c.filas("SELECT COALESCE(SUM(monto), 0) AS m FROM pagos WHERE negocio_id = ? AND sucursal_id = ? AND creado_por = ? AND metodo = 'efectivo' AND anulado = 0 AND DATE(creado_en) = CURDATE()", [c.nid, c.sid, yo.id]))[0];
      const sinListos = cfg.asignacion === 'caja' ? 'Caja te asignará los pedidos.' : '';
      return { ok: true, cfg: { asignacion: cfg.asignacion }, yo: { id: yo.id, nombre: yo.nombre }, listos, en_camino: enCamino, entregados, efectivo: Number(ef?.['m'] ?? 0), ayuda_vacio: sinListos };
    },
  });

  /** Repartidores de la sucursal (para que Caja asigne un pedido). */
  app.get('/reparto/repartidores', async (req) => {
    await requerirRol(req, 'caja', 'admin', 'gerente');
    const c = contexto(req);
    const cfg = await repartoCfg(c.nid);
    if (!cfg.activo) return { ok: true, activo: false, asignacion: cfg.asignacion, repartidores: [] };
    const lista = await c.filas(
      `SELECT u.id, u.nombre, (SELECT COUNT(*) FROM ordenes o WHERE o.negocio_id = u.negocio_id AND o.repartidor_id = u.id AND o.estado = 'lista') AS pedidos
         FROM usuarios u
        WHERE u.negocio_id = ? AND u.rol = 'repartidor' AND u.activo = 1
          AND (u.sucursal_id = ? OR EXISTS (SELECT 1 FROM usuario_sucursales x WHERE x.usuario_id = u.id AND x.sucursal_id = ?))
        ORDER BY u.nombre`,
      [c.nid, c.sid, c.sid],
    );
    return { ok: true, activo: true, asignacion: cfg.asignacion, repartidores: lista.map((r) => ({ id: Number(r['id']), nombre: r['nombre'], pedidos: Number(r['pedidos']) })) };
  });

  app.post('/reparto/asignar', async (req) => {
    await requerirRol(req, 'caja', 'admin', 'gerente');
    const c = contexto(req);
    const cfg = await repartoCfg(c.nid);
    if (!cfg.activo) throw fallo('El reparto a domicilio no está activado.', 403);
    if (cfg.asignacion === 'toma') throw fallo('En este negocio el repartidor toma sus pedidos. Cámbialo en Ajustes de pedidos → A domicilio para asignarlos desde Caja.', 403);
    const d = cuerpoJson(req);
    const ordenId = entero(d['orden_id']);
    const repId = entero(d['repartidor_id']);
    const o = (await c.filas('SELECT modalidad, estado, reparto_salida_en FROM ordenes WHERE id = ? AND negocio_id = ? AND sucursal_id = ?', [ordenId, c.nid, c.sid]))[0];
    if (!o || o['modalidad'] !== 'domicilio') throw fallo('Ese pedido no es a domicilio.', 404);
    if (!['nueva', 'preparando', 'lista'].includes(String(o['estado']))) throw fallo('Ese pedido ya no está activo.', 409);
    if (o['reparto_salida_en'] !== null) throw fallo('Ese pedido ya salió con el repartidor. Pídele que lo devuelva para reasignarlo.', 409);
    if (repId > 0) {
      const r = (await c.filas("SELECT id FROM usuarios WHERE id = ? AND negocio_id = ? AND rol = 'repartidor' AND activo = 1", [repId, c.nid]))[0];
      if (!r) throw fallo('Ese repartidor no existe o está desactivado.');
    }
    await ejecutar('UPDATE ordenes SET repartidor_id = ? WHERE id = ? AND negocio_id = ?', [repId > 0 ? repId : null, ordenId, c.nid]);
    req.resumenBitacora = repId > 0 ? `Reparto · pedido ${ordenId} asignado` : `Reparto · pedido ${ordenId} sin asignar`;
    return { ok: true };
  });

  app.route({
    method: ['GET', 'POST'],
    url: '/admin/reparto',
    handler: async (req) => {
      await requerirRol(req, 'admin');
      if (req.method === 'POST') {
        exigirMetodo(req, 'POST');
        const cfg: RepartoCfg = limpiarCfg(cuerpoJson(req));
        await ejecutar("INSERT INTO ajustes (negocio_id, clave, valor) VALUES (?, 'reparto_cfg', ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor)", [req.negocio.id, JSON.stringify(cfg)]);
        return { ok: true, cfg };
      }
      return { ok: true, cfg: await repartoCfg(req.negocio.id) };
    },
  });
}
