/**
 * Terminales conectadas de Mercado Pago.
 *
 *   GET  /caja-mp[?id=N]        → el cobro N (se consulta a Mercado Pago si sigue pendiente) o, sin id, los pendientes de esta persona
 *   POST /caja-mp { accion: 'iniciar', ...(datos de un cobro con tarjeta + terminal_id) } · { accion: 'cancelar'|'simular', id, resultado? }
 *
 *   GET  /admin/caja-mp         → estado de la conexión (sin el token), URL del webhook y últimos cobros
 *   POST /admin/caja-mp { accion: 'guardar', modo, token?, secreto?, quitar_token? }   (solo el dueño)
 *        /admin/caja-mp { accion: 'probar' } · { accion: 'terminales' }                (lista las terminales de la cuenta)
 *
 *   POST /mp-webhook            → aviso de Mercado Pago (público; se verifica la firma si hay clave secreta y siempre se consulta el estado real)
 */
import { puedeCobrar } from '../permisos.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { cuerpoJson, exigirMetodo, requerirGestion, requerirRol } from '../auth.js';
import { cajaDe } from '../cajaCfg.js';
import { avisoMp, cancelarCobroMp, consultarCobroMp, iniciarCobroMp, pendientesDe, recientesMp, simularCobroMp } from '../cobrosMp.js';
import { ErrorHttp, fallo } from '../errores.js';
import { limpiarComision } from '../cajaCfg.js';
import { esPas, estadoPublicoMp, firmaValida, guardarMp, leerMp, modosDe, NOMBRE_PAS, PASARELAS, type ModoMp, type Pas } from '../mercadoPago.js';
import { listarTerminales, probarProveedor } from '../pasarelasApi.js';
import { reporteControl } from '../control.js';
import { contexto } from '../ordenes.js';
import { ejecutar } from '../db.js';
import { leerFacturacion, leerTicketCfg, limpiarFacturacion, limpiarTicketCfg } from '../ticketCfg.js';

function urlWebhook(req: FastifyRequest): string {
  const proto = String(req.headers['x-forwarded-proto'] ?? 'https').split(',')[0]!.trim();
  const host = String(req.headers['x-forwarded-host'] ?? req.headers['host'] ?? '').split(',')[0]!.trim();
  return `${proto}://${host}/${req.negocio.slug}/api/mp-webhook.php`;
}

export async function rutasCajaMp(app: FastifyInstance): Promise<void> {
  // ---------------------------------------------------------------- caja
  app.route({
    method: ['GET', 'POST'],
    url: '/caja-mp',
    handler: async (req) => {
      const u = await requerirRol(req, 'caja', 'admin', 'gerente', 'mesero');
      const c = contexto(req);
      const cfg = await cajaDe(c.nid, c.sid);
      if (!(await puedeCobrar(u, cfg.mesero_cobra))) throw new ErrorHttp(403, 'sin_permiso', 'No tienes permiso para hacer esto.');
      if (req.method === 'GET') {
        const id = Number((req.query as Record<string, unknown>)['id'] ?? 0) || 0;
        if (id > 0) return { ok: true, cobro: await consultarCobroMp(c.nid, id) };
        return { ok: true, pendientes: await pendientesDe(c.nid, c.sid, u.id) };
      }
      exigirMetodo(req, 'POST');
      const datos = cuerpoJson(req);
      const id = Number(datos['id'] ?? 0) || 0;
      switch (String(datos['accion'] ?? '')) {
        case 'iniciar': return { ok: true, cobro: await iniciarCobroMp(c, u, cfg, datos) };
        case 'cancelar': return { ok: true, cobro: await cancelarCobroMp(c.nid, id) };
        case 'simular': {
          const r = String(datos['resultado'] ?? '');
          if (r !== 'aprobado' && r !== 'rechazado') throw fallo('Elige el resultado a simular.');
          return { ok: true, cobro: await simularCobroMp(c.nid, id, r) };
        }
        default: throw fallo('Acción desconocida.');
      }
    },
  });

  // ---------------------------------------------------------------- administración
  app.route({
    method: ['GET', 'POST'],
    url: '/admin/caja-mp',
    handler: async (req) => {
      const u = await requerirGestion(req);
      const c = contexto(req);
      const estado = async () => {
        const proveedores: Record<string, unknown> = {};
        for (const p of PASARELAS) proveedores[p] = await estadoPublicoMp(c.nid, p);
        return { ok: true, proveedores, mp: { ...(await estadoPublicoMp(c.nid)), webhook: urlWebhook(req), puede_editar: u.rol === 'admin', recientes: await recientesMp(c.nid) }, webhook: urlWebhook(req), puede_editar: u.rol === 'admin' };
      };
      if (req.method === 'GET') return estado();
      exigirMetodo(req, 'POST');
      const datos = cuerpoJson(req);
      const pedida = datos['pasarela'] ?? 'mercadopago';
      if (!esPas(pedida)) throw fallo('Proveedor desconocido.');
      const pas: Pas = pedida;
      const nombre = NOMBRE_PAS[pas];
      switch (String(datos['accion'] ?? '')) {
        case 'guardar': {
          if (u.rol !== 'admin') throw new ErrorHttp(403, 'sin_permiso', `Solo el dueño puede cambiar la conexión con ${nombre}.`);
          const modo = String(datos['modo'] ?? '');
          if (!modosDe(pas).includes(modo)) throw fallo(`Elige el modo de ${nombre}.`);
          await guardarMp(c.nid, { modo: modo as ModoMp, token: typeof datos['token'] === 'string' ? datos['token'] : undefined, secreto: typeof datos['secreto'] === 'string' ? datos['secreto'] : undefined, quitar_token: datos['quitar_token'] === true, ...(datos['comision'] === undefined ? {} : { comision: limpiarComision(datos['comision']) }) }, pas);
          return estado();
        }
        case 'probar': {
          const cfg = await leerMp(c.nid, pas);
          if (cfg.modo === 'apagado') throw fallo(`${nombre} está apagado: elige un modo y guarda primero.`);
          return { ok: true, mensaje: await probarProveedor(pas, cfg) };
        }
        case 'terminales': {
          const cfg = await leerMp(c.nid, pas);
          if (cfg.modo === 'apagado') throw fallo(`${nombre} está apagado: elige un modo y guarda primero.`);
          return { ok: true, terminales: await listarTerminales(pas, cfg) };
        }
        default: throw fallo('Acción desconocida.');
      }
    },
  });

  // ---------------------------------------------------------------- reporte de descuentos, cortesías y cancelaciones
  app.route({
    method: 'GET',
    url: '/admin/control-reporte',
    handler: async (req) => {
      const u = await requerirGestion(req);
      const c = contexto(req);
      const q = req.query as Record<string, unknown>;
      const suc = u.rol === 'admin' ? (Number(q['sucursal'] ?? 0) || 0) : c.sid;   // el dueño ve todas o una; el gerente solo la suya
      const ok = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
      const hoy = String((await c.filas('SELECT CURDATE() AS f'))[0]?.['f']);
      const hasta = ok(q['hasta']) ? q['hasta'] : hoy;
      const desde = ok(q['desde']) ? q['desde'] : hasta;
      return { ok: true, desde, hasta, activo: (await cajaDe(c.nid, c.sid)).control, ...(await reporteControl(c, desde, hasta, suc)), sucursal: suc, puede_elegir: u.rol === 'admin' };
    },
  });

  // ---------------------------------------------------------------- datos que se imprimen en el ticket
  app.route({
    method: ['GET', 'POST'],
    url: '/admin/ticket-cfg',
    handler: async (req) => {
      const u = await requerirGestion(req);
      const c = contexto(req);
      if (req.method === 'GET') return { ok: true, ticket: await leerTicketCfg(c.nid), facturacion: await leerFacturacion(c.nid), puede_editar: u.rol === 'admin' };
      exigirMetodo(req, 'POST');
      if (u.rol !== 'admin') throw new ErrorHttp(403, 'sin_permiso', 'Solo el dueño puede cambiar los datos del ticket.');
      const cfg = limpiarTicketCfg(cuerpoJson(req)['ticket']);
      await ejecutar('INSERT INTO ajustes (negocio_id, clave, valor) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor)', [c.nid, 'ticket_cfg', JSON.stringify(cfg)]);
      return { ok: true, ticket: cfg };
    },
  });

  // ---------------------------------------------------------------- datos de facturación de la empresa
  app.route({
    method: ['GET', 'POST'],
    url: '/admin/facturacion-cfg',
    handler: async (req) => {
      const u = await requerirGestion(req);
      const c = contexto(req);
      if (req.method === 'GET') return { ok: true, facturacion: await leerFacturacion(c.nid), puede_editar: u.rol === 'admin' };
      exigirMetodo(req, 'POST');
      if (u.rol !== 'admin') throw new ErrorHttp(403, 'sin_permiso', 'Solo el dueño puede cambiar los datos de facturación.');
      const f = limpiarFacturacion(cuerpoJson(req)['facturacion'], true);
      await ejecutar('INSERT INTO ajustes (negocio_id, clave, valor) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor)', [c.nid, 'facturacion_cfg', JSON.stringify(f)]);
      return { ok: true, facturacion: f, puede_editar: true };
    },
  });

  // ---------------------------------------------------------------- aviso de Mercado Pago (público)
  app.post('/mp-webhook', async (req) => {
    try {
      const cuerpo = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const q = req.query as Record<string, unknown>;
      const dataId = String((cuerpo['data'] as Record<string, unknown> | undefined)?.['id'] ?? q['data.id'] ?? q['id'] ?? '');
      if (dataId === '') return { ok: true };
      const cfg = await leerMp(req.negocio.id);
      if (cfg.modo === 'apagado' || cfg.modo === 'simulacion') return { ok: true };
      if (cfg.secreto) {
        const firma = String(req.headers['x-signature'] ?? ''), rid = String(req.headers['x-request-id'] ?? '');
        if (!firmaValida(cfg.secreto, firma, rid, dataId)) throw new ErrorHttp(401, 'firma', 'Firma no válida.');
      }
      await avisoMp(req.negocio.id, dataId);
    } catch (e) {
      if (e instanceof ErrorHttp && e.codigo === 'firma') throw e;
      // Cualquier otro problema: se responde bien para que Mercado Pago no reintente sin parar; la caja también consulta por su cuenta
    }
    return { ok: true };
  });
}
