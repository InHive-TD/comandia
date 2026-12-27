/**
 * QR por mesa (ver src/qrMesas.ts). Lo usan el dueño (cualquier sucursal) y el gerente (solo la suya).
 *
 *   GET  ?sucursal=ID                                    → { cfg, zonas: [{ id, nombre, mesas: [{ id, nombre, token }] }] }  («Sin ubicar» = id 0)
 *   POST { accion: 'config', sucursal_id, activo, fija, solo_aqui }
 *   POST { accion: 'regenerar', mesa_id }                → nuevo código (el QR anterior deja de servir)
 *   POST { accion: 'whatsapp', sucursal_id, numero, mensaje, tipos }   → «Compartir por WhatsApp» de la sucursal (`whatsapp_cfg@<suc>`; el GET lo devuelve en `wa`)
 */
import type { FastifyInstance } from 'fastify';
import { cuerpoJson, exigirMetodo, requerirGestion } from '../../auth.js';
import { ejecutar, fila, filas } from '../../db.js';
import { ErrorHttp, fallo } from '../../errores.js';
import { type Cx } from '../../ordenes.js';
import { asegurarTokens, cfgQrMesas, guardarCfgQr, limpiarCfgQr, nuevoToken } from '../../qrMesas.js';
import { entero, largo } from '../../util.js';

const MENSAJE_WA = '¡Hola! Haz tu pedido en {negocio} aquí: {enlace}';

/** Número de WhatsApp del negocio: 10 dígitos de México (se antepone 52) o internacional de 11 a 15 dígitos; vacío = sin número. */
function leerNumeroWa(v: unknown): string {
  let d = String(v ?? '').replace(/\D+/g, '');
  if (d === '') return '';
  if (d.length === 10) d = '52' + d;
  if (d.length < 11 || d.length > 15) throw fallo('Escribe el WhatsApp con 10 dígitos (ej. 322 123 4567).');
  return d;
}

const TIPOS_WA = ['domicilio', 'recoger', 'llevar'];
const TIPOS_WA_DEFECTO = ['domicilio', 'recoger'];

async function leerWa(c: Cx, sid: number): Promise<{ numero: string; mensaje: string; tipos: string[] }> {
  const f = (await c.filas('SELECT valor FROM ajustes WHERE negocio_id = ? AND clave = ?', [c.nid, `whatsapp_cfg@${sid}`]))[0];
  try { const o = JSON.parse(String(f?.['valor'] ?? '{}')) as Record<string, unknown>; const t = Array.isArray(o['tipos']) ? (o['tipos'] as unknown[]).map(String).filter((x) => TIPOS_WA.includes(x)) : TIPOS_WA_DEFECTO; return { numero: String(o['numero'] ?? ''), mensaje: String(o['mensaje'] ?? '') || MENSAJE_WA, tipos: t }; } catch { return { numero: '', mensaje: MENSAJE_WA, tipos: TIPOS_WA_DEFECTO }; }
}

export async function rutasAdminQrMesas(app: FastifyInstance): Promise<void> {
  app.route({
    method: ['GET', 'POST'],
    url: '/admin/qr-mesas',
    handler: async (req) => {
      const yo = await requerirGestion(req);
      const nid = req.negocio.id;
      const sucursalPropia = async (pedida: number): Promise<number> => {
        const id = yo.alcance ?? pedida;
        const s = await fila('SELECT id FROM sucursales WHERE id = ? AND negocio_id = ?', [id, nid]);
        if (!s) throw new ErrorHttp(404, 'validacion', 'Esa sucursal no existe.');
        return id;
      };

      if (req.method === 'GET') {
        const sid = await sucursalPropia(entero((req.query as Record<string, unknown>)['sucursal']));
        const c: Cx = { ejecutar, filas, nid, sid };
        await asegurarTokens(c, sid);
        const zonas = await filas('SELECT id, nombre FROM zonas WHERE negocio_id = ? AND sucursal_id = ? ORDER BY orden, id', [nid, sid]);
        const mesas = await filas('SELECT id, nombre, zona_id, qr_token FROM mesas WHERE negocio_id = ? AND sucursal_id = ? AND activa = 1 ORDER BY orden, id', [nid, sid]);
        const de = (zid: number | null) => mesas.filter((m) => (m['zona_id'] === null ? null : Number(m['zona_id'])) === zid)
          .map((m) => ({ id: Number(m['id']), nombre: String(m['nombre']), token: String(m['qr_token']) }));
        const grupos = zonas.map((z) => ({ id: Number(z['id']), nombre: String(z['nombre']), mesas: de(Number(z['id'])) }));
        const sin = de(null);
        if (sin.length > 0) grupos.push({ id: 0, nombre: 'Sin ubicar', mesas: sin });
        return { ok: true, cfg: await cfgQrMesas(c, sid), wa: await leerWa(c, sid), zonas: grupos.filter((g) => g.mesas.length > 0) };
      }

      exigirMetodo(req, 'POST');
      const d = cuerpoJson(req);
      const accion = String(d['accion'] ?? '');
      if (accion === 'config') {
        const sid = await sucursalPropia(entero(d['sucursal_id']));
        const cfg = limpiarCfgQr(d);
        await guardarCfgQr({ ejecutar, filas, nid, sid }, sid, cfg);
        return { ok: true, cfg };
      }
      if (accion === 'whatsapp') {
        const sid = await sucursalPropia(entero(d['sucursal_id']));
        const mensaje = String(d['mensaje'] ?? '').trim() || MENSAJE_WA;
        if (largo(mensaje) > 300) throw fallo('El mensaje no puede pasar de 300 caracteres.');
        const tipos = Array.isArray(d['tipos']) ? (d['tipos'] as unknown[]).map(String).filter((x) => TIPOS_WA.includes(x)) : TIPOS_WA_DEFECTO;
        if (tipos.length === 0) throw fallo('Elige al menos un tipo de pedido para el enlace.');
        const wa = { numero: leerNumeroWa(d['numero']), mensaje, tipos };
        await ejecutar('INSERT INTO ajustes (negocio_id, clave, valor) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor)', [nid, `whatsapp_cfg@${sid}`, JSON.stringify(wa)]);
        return { ok: true, wa };
      }
      if (accion === 'regenerar') {
        const id = entero(d['mesa_id']);
        const m = await fila('SELECT id, sucursal_id FROM mesas WHERE id = ? AND negocio_id = ?', [id, nid]);
        if (!m || (yo.alcance !== null && Number(m['sucursal_id']) !== yo.alcance)) throw new ErrorHttp(404, 'validacion', 'Esa mesa no existe.');
        const token = nuevoToken();
        await ejecutar('UPDATE mesas SET qr_token = ? WHERE id = ? AND negocio_id = ?', [token, id, nid]);
        return { ok: true, token };
      }
      throw fallo('Acción no válida.');
    },
  });
}
