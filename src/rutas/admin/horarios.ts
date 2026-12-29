/**
 * Horarios del menú: administración (apagado por defecto).
 *
 *   GET  /admin/horarios → { activo, horarios, categorias, productos, sucursales, puede_editar }
 *   POST { accion: 'activo', activo }                                  enciende o apaga los horarios (solo dueño)
 *        { accion: 'guardar', id?, nombre, hora_ini, hora_fin, dias[], productos[], categorias[],
 *          modificadores:{platilloId:[modificadorId]},
 *          sucursales:[{sucursal_id, hora_ini|null, hora_fin|null, menu?:{productos,categorias,modificadores}|null}], activo }   (solo dueño)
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
        const modsDe = new Map<number, { id: number; nombre: string; grupo: string; defecto: boolean }[]>();
        for (const f of await c.filas(`SELECT pe.producto_id, e.id, e.nombre, COALESCE(NULLIF(e.grupo, ''), 'Otros') AS grupo,
                (e.defecto = 1 OR EXISTS (SELECT 1 FROM extra_defecto_platillo d WHERE d.extra_id = e.id AND d.producto_id = pe.producto_id)) AS defecto
           FROM producto_extras pe JOIN extras e ON e.id = pe.extra_id JOIN productos p ON p.id = pe.producto_id
          WHERE p.negocio_id = ? AND e.negocio_id = p.negocio_id AND e.activo = 1 ORDER BY e.orden, e.id`, [c.nid])) {
          const k = Number(f['producto_id']);
          modsDe.set(k, [...(modsDe.get(k) ?? []), { id: Number(f['id']), nombre: String(f['nombre']), grupo: String(f['grupo']), defecto: Number(f['defecto']) === 1 }]);
        }
        return {
          ok: true, puede_editar: esDueno, activo: await horariosEncendidos(c), horarios, sucursales,
          categorias: (await c.filas('SELECT id, nombre FROM categorias WHERE negocio_id = ? ORDER BY orden, nombre', [c.nid])).map((k) => ({ id: Number(k['id']), nombre: String(k['nombre']) })),
          productos: (await c.filas('SELECT id, nombre, categoria_id, precio FROM productos WHERE negocio_id = ? ORDER BY nombre', [c.nid])).map((p) => ({ id: Number(p['id']), nombre: String(p['nombre']), categoria_id: Number(p['categoria_id']), precio: Number(p['precio']), modificadores: modsDe.get(Number(p['id'])) ?? [] })),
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
      // modificadores que limitan a un platillo: solo los que ese platillo tiene y solo si el platillo va suelto en la lista; los que vienen marcados por defecto siempre entran
      const tiene = new Map<number, Set<number>>(), marcados = new Map<number, number[]>();
      for (const f of await c.filas(`SELECT pe.producto_id, e.id, (e.defecto = 1 OR EXISTS (SELECT 1 FROM extra_defecto_platillo d WHERE d.extra_id = e.id AND d.producto_id = pe.producto_id)) AS defecto
          FROM producto_extras pe JOIN extras e ON e.id = pe.extra_id JOIN productos p ON p.id = pe.producto_id WHERE p.negocio_id = ? AND e.activo = 1`, [c.nid])) {
        const k = Number(f['producto_id']); if (!tiene.has(k)) tiene.set(k, new Set()); tiene.get(k)?.add(Number(f['id']));
        if (Number(f['defecto']) === 1) marcados.set(k, [...(marcados.get(k) ?? []), Number(f['id'])]);
      }
      const limpiarMods = (v: unknown, productos: number[]): Record<number, number[]> => {
        const r: Record<number, number[]> = {};
        if (v && typeof v === 'object' && !Array.isArray(v)) for (const [k, l] of Object.entries(v as Record<string, unknown>)) {
          const pid = Number(k), ok = tiene.get(pid);
          if (!ok || !productos.includes(pid) || !ids(l).length) continue;
          r[pid] = [...new Set([...ids(l), ...(marcados.get(pid) ?? [])])].filter((x) => ok.has(x));
        }
        return r;
      };
      const validarMenu = async (m: { productos: number[]; categorias: number[] }, donde: string): Promise<void> => {
        if (m.productos.length) {
          const ok = await c.filas(`SELECT id FROM productos WHERE negocio_id = ? AND id IN (${m.productos.map(() => '?').join(',')})`, [c.nid, ...m.productos]);
          if (ok.length !== m.productos.length) throw fallo('Algún platillo ya no existe.');
        }
        if (m.categorias.length) {
          const ok = await c.filas(`SELECT id FROM categorias WHERE negocio_id = ? AND id IN (${m.categorias.map(() => '?').join(',')})`, [c.nid, ...m.categorias]);
          if (ok.length !== m.categorias.length) throw fallo('Alguna categoría ya no existe.');
        }
        if (!m.productos.length && !m.categorias.length) throw fallo(`${donde} necesita al menos una categoría o un platillo.`);
      };
      const productos = ids(d['productos']), categorias = ids(d['categorias']);
      const modificadores = limpiarMods(d['modificadores'], productos);
      await validarMenu({ productos, categorias }, `«${nombre}»`);
      const sucValidas = new Set((await c.filas('SELECT id FROM sucursales WHERE negocio_id = ?', [c.nid])).map((s) => Number(s['id'])));
      const sucs = new Map<number, { ini: string | null; fin: string | null; menu: { productos: number[]; categorias: number[]; modificadores: Record<number, number[]> } | null }>();
      for (const x of Array.isArray(d['sucursales']) ? d['sucursales'] : []) {
        const o = (x ?? {}) as Record<string, unknown>;
        const sid = Math.trunc(Number(o['sucursal_id']));
        if (!sucValidas.has(sid)) throw fallo('Alguna sucursal no existe.');
        const si = hhmmONulo(o['hora_ini'], 'La hora de inicio de la sucursal'), sf = hhmmONulo(o['hora_fin'], 'La hora final de la sucursal');
        if ((si === null) !== (sf === null)) throw fallo('En una sucursal pon las dos horas o deja las dos vacías.');
        let menu: { productos: number[]; categorias: number[]; modificadores: Record<number, number[]> } | null = null;
        const mp = o['menu'];
        if (mp && typeof mp === 'object' && !Array.isArray(mp)) {
          const m = mp as Record<string, unknown>;
          menu = { productos: ids(m['productos']), categorias: ids(m['categorias']), modificadores: {} };
          menu.modificadores = limpiarMods(m['modificadores'], menu.productos);
          await validarMenu(menu, `«${nombre}» en esa sucursal`);
        }
        sucs.set(sid, { ini: si, fin: sf, menu });
      }
      if (!sucs.size) throw fallo(`«${nombre}» necesita al menos una sucursal.`);

      const idFinal = await enTransaccion(c, async (t) => {
        let hid = id;
        if (hid > 0) {
          const r = await t.ejecutar('UPDATE menu_horarios SET nombre=?, hora_ini=?, hora_fin=?, dias=?, productos=?, categorias=?, modificadores=?, activo=? WHERE id = ? AND negocio_id = ?', [nombre, ini, fin, dias.join(','), JSON.stringify(productos), JSON.stringify(categorias), JSON.stringify(modificadores), d['activo'] === false ? 0 : 1, hid, c.nid]);
          if (r.affectedRows === 0) throw new ErrorHttp(404, 'validacion', 'Ese horario ya no existe.');
          await t.ejecutar('DELETE FROM menu_horario_sucursales WHERE horario_id = ?', [hid]);
        } else {
          const r = await t.ejecutar('INSERT INTO menu_horarios (negocio_id, nombre, hora_ini, hora_fin, dias, productos, categorias, modificadores, activo) VALUES (?,?,?,?,?,?,?,?,?)', [c.nid, nombre, ini, fin, dias.join(','), JSON.stringify(productos), JSON.stringify(categorias), JSON.stringify(modificadores), d['activo'] === false ? 0 : 1]);
          hid = r.insertId;
        }
        for (const [sid, v] of sucs) await t.ejecutar('INSERT INTO menu_horario_sucursales (horario_id, sucursal_id, hora_ini, hora_fin, menu_propio, productos, categorias, modificadores) VALUES (?,?,?,?,?,?,?,?)', [hid, sid, v.ini, v.fin, v.menu ? 1 : 0, v.menu ? JSON.stringify(v.menu.productos) : null, v.menu ? JSON.stringify(v.menu.categorias) : null, v.menu ? JSON.stringify(v.menu.modificadores) : null]);
        return hid;
      });
      return { ok: true, id: idFinal };
    },
  });
}
