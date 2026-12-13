/**
 * Horarios del menú: administración (apagado por defecto).
 *
 *   GET  /admin/horarios → { activo, horarios, categorias, productos, sucursales, puede_editar }
 *   POST { accion: 'activo', activo }                                  enciende o apaga los horarios (solo dueño)
 *        { accion: 'guardar', id?, nombre, hora_ini, hora_fin, dias[], productos[], categorias[],
 *          sucursales:[{sucursal_id, hora_ini|null, hora_fin|null}], activo }   (solo dueño)
 *        { accion: 'borrar', id }                                      (solo dueño)
 */
import type { FastifyInstance } from 'fastify';
import { cuerpoJson, exigirMetodo, requerirGestion } from '../../auth.js';
import { ejecutar } from '../../db.js';
import { ErrorHttp, fallo } from '../../errores.js';
import { contexto, enTransaccion } from '../../ordenes.js';
import { horariosEncendidos, leerHorarios } from '../../horarios.js';

const hhmm = (v: unknown, que: string): string => {
  const t = String(v ?? '').trim();
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) throw fallo(`${que} debe ser una hora como 18:30.`);
  return t;
};
const hhmmONulo = (v: unknown, que: string): string | null => (v === null || v === undefined || String(v).trim() === '' ? null : hhmm(v, que));
const ids = (v: unknown): number[] => [...new Set((Array.isArray(v) ? v : []).map((x) => Math.trunc(Number(x))).filter((x) => Number.isFinite(x) && x > 0))];

export async function rutasAdminHorarios(app: FastifyInstance): Promise<void> {
  app.route({
    method: ['GET', 'POST'],
    url: '/admin/horarios',
    handler: async (req) => {
      const yo = await requerirGestion(req);
      const c = contexto(req);
      const esDueno = yo.alcance === null;
      if (req.method === 'GET') {
        const sucursales = (await c.filas(`SELECT id, nombre, principal FROM sucursales WHERE negocio_id = ? AND activa = 1${esDueno ? '' : ` AND id = ${Math.trunc(Number(yo.alcance))}`} ORDER BY orden, id`, [c.nid]))
          .map((s) => ({ id: Number(s['id']), nombre: String(s['nombre']), principal: Number(s['principal']) === 1 }));
        let horarios = await leerHorarios(c);
        if (!esDueno) horarios = horarios.filter((h) => h.sucursales.some((s) => s.sucursal_id === yo.alcance)).map((h) => ({ ...h, sucursales: h.sucursales.filter((s) => s.sucursal_id === yo.alcance) }));
        return {
          ok: true, puede_editar: esDueno, activo: await horariosEncendidos(c), horarios, sucursales,
          categorias: (await c.filas('SELECT id, nombre FROM categorias WHERE negocio_id = ? ORDER BY orden, nombre', [c.nid])).map((k) => ({ id: Number(k['id']), nombre: String(k['nombre']) })),
          productos: (await c.filas('SELECT id, nombre, categoria_id, precio FROM productos WHERE negocio_id = ? ORDER BY nombre', [c.nid])).map((p) => ({ id: Number(p['id']), nombre: String(p['nombre']), categoria_id: Number(p['categoria_id']), precio: Number(p['precio']), modificadores: [] })),
        };
      }
      exigirMetodo(req, 'POST');
      if (!esDueno) throw new ErrorHttp(403, 'sin_permiso', 'Solo el dueño puede configurar los horarios del menú.');
      const d = cuerpoJson(req);
      const accion = String(d['accion'] ?? '');
      const id = Math.trunc(Number(d['id'] ?? 0)) || 0;

      if (accion === 'activo') {
        await ejecutar('INSERT INTO ajustes (negocio_id, clave, valor) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor)', [c.nid, 'horarios_cfg', JSON.stringify({ activo: d['activo'] === true })]);
        return { ok: true, activo: d['activo'] === true };
      }
      if (accion === 'borrar') {
        const r = await ejecutar('DELETE FROM menu_horarios WHERE id = ? AND negocio_id = ?', [id, c.nid]);
        if (r.affectedRows > 0) await ejecutar('DELETE FROM menu_horario_sucursales WHERE horario_id = ?', [id]);
        return { ok: true };
      }
      if (accion !== 'guardar') throw fallo('Acción no válida.');

      const nombre = [...String(d['nombre'] ?? '').trim()].slice(0, 40).join('');
      if (nombre === '') throw fallo('Ponle nombre al horario (ej. Desayuno, Comida, Cena).');
      const ini = hhmm(d['hora_ini'], 'La hora de inicio'), fin = hhmm(d['hora_fin'], 'La hora final');
      if (ini === fin) throw fallo(`En «${nombre}», la hora de inicio y la final no pueden ser iguales.`);
      const dias = [...new Set((Array.isArray(d['dias']) ? d['dias'] : []).map((x) => Math.trunc(Number(x))).filter((x) => x >= 0 && x <= 6))].sort();
      const productos = ids(d['productos']), categorias = ids(d['categorias']);
      if (productos.length) {
        const ok = await c.filas(`SELECT id FROM productos WHERE negocio_id = ? AND id IN (${productos.map(() => '?').join(',')})`, [c.nid, ...productos]);
        if (ok.length !== productos.length) throw fallo('Algún platillo ya no existe.');
      }
      if (categorias.length) {
        const ok = await c.filas(`SELECT id FROM categorias WHERE negocio_id = ? AND id IN (${categorias.map(() => '?').join(',')})`, [c.nid, ...categorias]);
        if (ok.length !== categorias.length) throw fallo('Alguna categoría ya no existe.');
      }
      if (!productos.length && !categorias.length) throw fallo(`«${nombre}» necesita al menos una categoría o un platillo.`);
      const sucValidas = new Set((await c.filas('SELECT id FROM sucursales WHERE negocio_id = ?', [c.nid])).map((s) => Number(s['id'])));
      const sucs = new Map<number, { ini: string | null; fin: string | null }>();
      for (const x of Array.isArray(d['sucursales']) ? d['sucursales'] : []) {
        const o = (x ?? {}) as Record<string, unknown>;
        const sid = Math.trunc(Number(o['sucursal_id']));
        if (!sucValidas.has(sid)) throw fallo('Alguna sucursal no existe.');
        const si = hhmmONulo(o['hora_ini'], 'La hora de inicio de la sucursal'), sf = hhmmONulo(o['hora_fin'], 'La hora final de la sucursal');
        if ((si === null) !== (sf === null)) throw fallo('En una sucursal pon las dos horas o deja las dos vacías.');
        sucs.set(sid, { ini: si, fin: sf });
      }
      if (!sucs.size) throw fallo(`«${nombre}» necesita al menos una sucursal.`);

      const idFinal = await enTransaccion(c, async (t) => {
        let hid = id;
        if (hid > 0) {
          const r = await t.ejecutar('UPDATE menu_horarios SET nombre=?, hora_ini=?, hora_fin=?, dias=?, productos=?, categorias=?, activo=? WHERE id = ? AND negocio_id = ?', [nombre, ini, fin, dias.join(','), JSON.stringify(productos), JSON.stringify(categorias), d['activo'] === false ? 0 : 1, hid, c.nid]);
          if (r.affectedRows === 0) throw new ErrorHttp(404, 'validacion', 'Ese horario ya no existe.');
          await t.ejecutar('DELETE FROM menu_horario_sucursales WHERE horario_id = ?', [hid]);
        } else {
          const r = await t.ejecutar('INSERT INTO menu_horarios (negocio_id, nombre, hora_ini, hora_fin, dias, productos, categorias, activo) VALUES (?,?,?,?,?,?,?,?)', [c.nid, nombre, ini, fin, dias.join(','), JSON.stringify(productos), JSON.stringify(categorias), d['activo'] === false ? 0 : 1]);
          hid = r.insertId;
        }
        for (const [sid, v] of sucs) await t.ejecutar('INSERT INTO menu_horario_sucursales (horario_id, sucursal_id, hora_ini, hora_fin) VALUES (?,?,?,?)', [hid, sid, v.ini, v.fin]);
        return hid;
      });
      return { ok: true, id: idFinal };
    },
  });
}
