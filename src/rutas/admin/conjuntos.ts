/**
 * Conjuntos de platillos y categorías (los usan combos, promociones y cupones). Solo el dueño los cambia.
 *
 *   GET  /admin/conjuntos → { conjuntos:[{id,nombre,productos,categorias,por_sucursal:{[sucId]:{productos,categorias}},usado_en:[nombres]}], productos, categorias, sucursales, puede_editar }
 *   POST { accion:'guardar', id?, nombre, productos[], categorias[], por_sucursal?:{[sucId]:{productos[],categorias[]}} }
 *        { accion:'borrar', id }   (se quita también de las promociones que lo usaban)
 */
import type { FastifyInstance } from 'fastify';
import { cuerpoJson, exigirMetodo, requerirGestion } from '../../auth.js';
import { ErrorHttp, fallo } from '../../errores.js';
import { contexto, enTransaccion } from '../../ordenes.js';
import { leerConjuntos, listaIds } from '../../conjuntos.js';
import type { Contenido } from '../../conjuntos.js';

const ids = (v: unknown): number[] => [...new Set((Array.isArray(v) ? v : []).map((x) => Math.trunc(Number(x))).filter((x) => Number.isFinite(x) && x > 0))];

export async function rutasAdminConjuntos(app: FastifyInstance): Promise<void> {
  app.route({
    method: ['GET', 'POST'],
    url: '/admin/conjuntos',
    handler: async (req) => {
      const yo = await requerirGestion(req);
      const c = contexto(req);
      const puedeEditar = yo.rol === 'admin';
      if (req.method === 'GET') {
        const conjuntos = await leerConjuntos(c);
        const promos = await c.filas('SELECT nombre, conjuntos FROM promociones WHERE negocio_id = ?', [c.nid]);
        return {
          ok: true, puede_editar: puedeEditar,
          conjuntos: conjuntos.map((k) => ({ ...k, usado_en: promos.filter((p) => listaIds(p['conjuntos']).includes(k.id)).map((p) => String(p['nombre'])) })),
          productos: (await c.filas('SELECT id, nombre, categoria_id FROM productos WHERE negocio_id = ? ORDER BY nombre', [c.nid])).map((p) => ({ id: Number(p['id']), nombre: String(p['nombre']), categoria_id: Number(p['categoria_id']) })),
          categorias: (await c.filas('SELECT id, nombre FROM categorias WHERE negocio_id = ? ORDER BY orden, nombre', [c.nid])).map((k) => ({ id: Number(k['id']), nombre: String(k['nombre']) })),
          sucursales: (await c.filas('SELECT id, nombre FROM sucursales WHERE negocio_id = ? AND activa = 1 ORDER BY orden, id', [c.nid])).map((s) => ({ id: Number(s['id']), nombre: String(s['nombre']) })),
        };
      }
      exigirMetodo(req, 'POST');
      if (!puedeEditar) throw new ErrorHttp(403, 'sin_permiso', 'Solo el dueño puede cambiar los conjuntos.');
      const d = cuerpoJson(req);
      const accion = String(d['accion'] ?? '');

      if (accion === 'borrar') {
        const id = Number(d['id'] ?? 0) || 0;
        await enTransaccion(c, async (t) => {
          await t.ejecutar('DELETE FROM conjunto_sucursales WHERE conjunto_id = ?', [id]);
          await t.ejecutar('DELETE FROM conjuntos WHERE id = ? AND negocio_id = ?', [id, c.nid]);
          for (const p of await t.filas('SELECT id, conjuntos FROM promociones WHERE negocio_id = ?', [c.nid])) {
            const l = listaIds(p['conjuntos']);
            if (l.includes(id)) await t.ejecutar('UPDATE promociones SET conjuntos = ? WHERE id = ?', [JSON.stringify(l.filter((x) => x !== id)), Number(p['id'])]);
          }
        });
        return { ok: true };
      }
      if (accion !== 'guardar') throw fallo('Acción no válida.');

      const nombre = [...String(d['nombre'] ?? '').trim()].slice(0, 60).join('');
      if (nombre === '') throw fallo('Ponle un nombre al conjunto (ej. Tacos, Bebidas).');
      const validos = async (cont: Contenido, donde: string): Promise<void> => {
        if (cont.productos.length === 0 && cont.categorias.length === 0) throw fallo(`${donde}: elige al menos un platillo o categoría.`);
        if (cont.productos.length && (await c.filas(`SELECT id FROM productos WHERE negocio_id = ? AND id IN (${cont.productos.map(() => '?').join(',')})`, [c.nid, ...cont.productos])).length !== cont.productos.length) throw fallo('Algún platillo ya no existe.');
        if (cont.categorias.length && (await c.filas(`SELECT id FROM categorias WHERE negocio_id = ? AND id IN (${cont.categorias.map(() => '?').join(',')})`, [c.nid, ...cont.categorias])).length !== cont.categorias.length) throw fallo('Alguna categoría ya no existe.');
      };
      const base: Contenido = { productos: ids(d['productos']), categorias: ids(d['categorias']) };
      await validos(base, 'El conjunto');
      const sucs = new Set((await c.filas('SELECT id FROM sucursales WHERE negocio_id = ?', [c.nid])).map((s) => Number(s['id'])));
      const ps = (d['por_sucursal'] && typeof d['por_sucursal'] === 'object' ? d['por_sucursal'] : {}) as Record<string, Record<string, unknown>>;
      const propias: [number, Contenido][] = [];
      for (const [k, v] of Object.entries(ps)) {
        const sid = Number(k);
        if (!sucs.has(sid)) throw fallo('Alguna sucursal no existe.');
        const cont: Contenido = { productos: ids(v?.['productos']), categorias: ids(v?.['categorias']) };
        await validos(cont, 'La lista de la sucursal');
        propias.push([sid, cont]);
      }
      const id = Number(d['id'] ?? 0) || 0;
      const nuevo = await enTransaccion(c, async (t) => {
        let cid = id;
        if (id > 0) {
          const r = await t.ejecutar('UPDATE conjuntos SET nombre = ?, productos = ?, categorias = ? WHERE id = ? AND negocio_id = ?', [nombre, JSON.stringify(base.productos), JSON.stringify(base.categorias), id, c.nid]);
          if (r.affectedRows === 0 && (await t.filas('SELECT id FROM conjuntos WHERE id = ? AND negocio_id = ?', [id, c.nid])).length === 0) throw new ErrorHttp(404, 'validacion', 'Ese conjunto ya no existe.');
        } else {
          cid = (await t.ejecutar('INSERT INTO conjuntos (negocio_id, nombre, productos, categorias) VALUES (?,?,?,?)', [c.nid, nombre, JSON.stringify(base.productos), JSON.stringify(base.categorias)])).insertId;
        }
        await t.ejecutar('DELETE FROM conjunto_sucursales WHERE conjunto_id = ?', [cid]);
        for (const [sid, cont] of propias) await t.ejecutar('INSERT INTO conjunto_sucursales (conjunto_id, sucursal_id, productos, categorias) VALUES (?,?,?,?)', [cid, sid, JSON.stringify(cont.productos), JSON.stringify(cont.categorias)]);
        return cid;
      });
      return { ok: true, id: nuevo };
    },
  });
}
