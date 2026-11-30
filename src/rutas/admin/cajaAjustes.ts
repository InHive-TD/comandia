/**
 * Ajustes de caja (roles admin y gerente): turnos y corte, modo de caja y cajas con nombre.
 *
 *   GET  /admin/caja → { defecto, puede_general, general, efectivo_general, sucursales: [{id, nombre, propio, efectivo, cajas}] }
 *   POST { accion: 'caja_cfg', destinos: ['general'|<sucursal_id>…], cfg }   misma configuración a cada destino marcado
 *        { accion: 'caja_cfg_quitar', destinos }                             quita los valores propios
 *        (con todas: true y 'general' en destinos, también se quitan los valores propios de cada sucursal)
 *        { accion: 'caja_crear', sucursal_id, nombre } · { accion: 'caja_renombrar', id, nombre } · { accion: 'caja_activa', id, activa }
 * El dueño cambia la empresa y cualquier sucursal; el gerente solo la suya.
 */
import type { FastifyInstance } from 'fastify';
import { cuerpoJson, exigirMetodo, requerirGestion } from '../../auth.js';
import { CAJA_DEFECTO, efectivaCaja, nivelesCaja, validarCaja } from '../../cajaCfg.js';
import { ErrorHttp, fallo } from '../../errores.js';
import { contexto } from '../../ordenes.js';
import { entero } from '../../util.js';

async function estado(c: ReturnType<typeof contexto>, alcance: number | null) {
  const niv = await nivelesCaja(c.nid);
  const sucs = await c.filas(`SELECT id, nombre FROM sucursales WHERE negocio_id = ? AND activa = 1${alcance !== null ? ' AND id = ?' : ''} ORDER BY orden, id`, alcance !== null ? [c.nid, alcance] : [c.nid]);
  const cajas = await c.filas('SELECT id, sucursal_id, nombre, activa FROM caja_cajas WHERE negocio_id = ? ORDER BY orden, id', [c.nid]);
  const abiertos = await c.filas("SELECT sucursal_id, COUNT(*) AS n FROM caja_turnos WHERE negocio_id = ? AND estado = 'abierto' GROUP BY sucursal_id", [c.nid]);
  return {
    defecto: CAJA_DEFECTO,
    puede_general: alcance === null,
    general: niv.general,
    efectivo_general: efectivaCaja({ general: niv.general, sucursales: new Map() }, 0),
    sucursales: sucs.map((s) => {
      const id = Number(s['id']);
      return {
        id, nombre: String(s['nombre']), propio: niv.sucursales.get(id) ?? null, efectivo: efectivaCaja(niv, id),
        cajas: cajas.filter((x) => Number(x['sucursal_id']) === id).map((x) => ({ id: Number(x['id']), nombre: String(x['nombre']), activa: Boolean(Number(x['activa'])) })),
        turnos_abiertos: Number(abiertos.find((a) => Number(a['sucursal_id']) === id)?.['n'] ?? 0),
      };
    }),
  };
}

export async function rutasAdminCaja(app: FastifyInstance): Promise<void> {
  app.route({
    method: ['GET', 'POST'],
    url: '/admin/caja',
    handler: async (req) => {
      const yo = await requerirGestion(req);
      const c = contexto(req);
      const alcance = yo.alcance;
      if (req.method === 'GET') return { ok: true, caja: await estado(c, alcance) };

      exigirMetodo(req, 'POST');
      const datos = cuerpoJson(req);
      const accion = String(datos['accion'] ?? '');
      const sucOk = async (sid: number) => {
        if ((await c.filas('SELECT id FROM sucursales WHERE id = ? AND negocio_id = ?', [sid, c.nid])).length === 0) throw new ErrorHttp(404, 'validacion', 'Esa sucursal no existe.');
        if (alcance !== null && alcance !== sid) throw new ErrorHttp(403, 'validacion', 'No puedes cambiar esa sucursal.');
      };

      if (accion === 'caja_cfg' || accion === 'caja_cfg_quitar') {
        const destinos = (Array.isArray(datos['destinos']) ? datos['destinos'] : []).map(String);
        if (destinos.length === 0) throw fallo('Elige para quién es (empresa o sucursales).');
        let cfg = CAJA_DEFECTO;
        if (accion === 'caja_cfg') { try { cfg = validarCaja(datos['cfg']); } catch (e) { throw fallo((e as Error).message); } }
        for (const d of destinos) {
          const clave = d === 'general' ? 'caja_cfg' : `caja_cfg@${Math.trunc(Number(d))}`;
          if (d === 'general') { if (alcance !== null) throw new ErrorHttp(403, 'validacion', 'Solo el dueño de la empresa puede cambiar esto para toda la empresa.'); }
          else await sucOk(Math.trunc(Number(d)));
          if (accion === 'caja_cfg') await c.ejecutar('INSERT INTO ajustes (negocio_id, clave, valor) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor)', [c.nid, clave, JSON.stringify(cfg)]);
          else await c.ejecutar('DELETE FROM ajustes WHERE negocio_id = ? AND clave = ?', [c.nid, clave]);
        }
        // «Todas las sucursales» = toda la empresa: se quitan los valores propios de las sucursales para que todas (y las nuevas) usen el general
        if (datos['todas'] === true && destinos.includes('general')) await c.ejecutar("DELETE FROM ajustes WHERE negocio_id = ? AND clave LIKE 'caja\\_cfg@%'", [c.nid]);
        return { ok: true, caja: await estado(c, alcance) };
      }

      if (accion === 'caja_crear') {
        const sid = entero(datos['sucursal_id']);
        await sucOk(sid);
        const nombre = String(datos['nombre'] ?? '').trim().slice(0, 40);
        if (nombre === '') throw fallo('Escribe el nombre de la caja (por ejemplo: Caja 1).');
        if ((await c.filas('SELECT id FROM caja_cajas WHERE negocio_id = ? AND sucursal_id = ? AND nombre = ?', [c.nid, sid, nombre])).length > 0) throw fallo('Ya hay una caja con ese nombre en esa sucursal.');
        const n = Number((await c.filas('SELECT COUNT(*) AS n FROM caja_cajas WHERE negocio_id = ? AND sucursal_id = ?', [c.nid, sid]))[0]?.['n'] ?? 0);
        await c.ejecutar('INSERT INTO caja_cajas (negocio_id, sucursal_id, nombre, orden) VALUES (?, ?, ?, ?)', [c.nid, sid, nombre, n]);
        return { ok: true, caja: await estado(c, alcance) };
      }

      if (accion === 'caja_renombrar' || accion === 'caja_activa') {
        const f = (await c.filas('SELECT id, sucursal_id FROM caja_cajas WHERE id = ? AND negocio_id = ?', [entero(datos['id']), c.nid]))[0];
        if (!f) throw new ErrorHttp(404, 'validacion', 'Esa caja no existe.');
        await sucOk(Number(f['sucursal_id']));
        if (accion === 'caja_renombrar') {
          const nombre = String(datos['nombre'] ?? '').trim().slice(0, 40);
          if (nombre === '') throw fallo('Escribe el nombre de la caja.');
          if ((await c.filas('SELECT id FROM caja_cajas WHERE negocio_id = ? AND sucursal_id = ? AND nombre = ? AND id <> ?', [c.nid, f['sucursal_id'], nombre, f['id']])).length > 0) throw fallo('Ya hay una caja con ese nombre en esa sucursal.');
          await c.ejecutar('UPDATE caja_cajas SET nombre = ? WHERE id = ?', [nombre, f['id']]);
        } else {
          const activa = datos['activa'] === true;
          if (!activa && (await c.filas("SELECT id FROM caja_turnos WHERE caja_id = ? AND estado = 'abierto'", [f['id']])).length > 0) throw fallo('Esa caja tiene un turno abierto: ciérralo antes de desactivarla.');
          await c.ejecutar('UPDATE caja_cajas SET activa = ? WHERE id = ?', [activa ? 1 : 0, f['id']]);
        }
        return { ok: true, caja: await estado(c, alcance) };
      }

      throw fallo('Acción desconocida.');
    },
  });
}
