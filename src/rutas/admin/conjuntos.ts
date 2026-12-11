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
        // Modificadores ACTIVOS de cada platillo, con su categoría de modificador (grupo)
        const modsDe = new Map<number, { id: number; nombre: string; grupo: string; defecto: boolean }[]>();
        for (const f of await c.filas(`SELECT pe.producto_id, e.id, e.nombre, COALESCE(NULLIF(e.grupo, ''), 'Otros') AS grupo, (e.defecto = 1 OR EXISTS (SELECT 1 FROM extra_defecto_platillo d WHERE d.extra_id = e.id AND d.producto_id = pe.producto_id)) AS defecto FROM producto_extras pe JOIN extras e ON e.id = pe.extra_id WHERE e.negocio_id = ? AND e.activo = 1 ORDER BY e.orden, e.nombre`, [c.nid])) {
          const k = Number(f['producto_id']); const df = Number(f['defecto']) === 1;
          modsDe.set(k, [...(modsDe.get(k) ?? []), { id: Number(f['id']), nombre: String(f['nombre']), grupo: String(f['grupo']), defecto: df }]);
        }
        return {
          ok: true, puede_editar: puedeEditar,
          conjuntos: conjuntos.map((k) => ({ ...k, usado_en: promos.filter((p) => listaIds(p['conjuntos']).includes(k.id)).map((p) => String(p['nombre'])) })),
          productos: (await c.filas('SELECT id, nombre, categoria_id FROM productos WHERE negocio_id = ? ORDER BY nombre', [c.nid])).map((p) => ({ id: Number(p['id']), nombre: String(p['nombre']), categoria_id: Number(p['categoria_id']), modificadores: modsDe.get(Number(p['id'])) ?? [] })),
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
      // modificadores que limitan a un platillo: solo los que ese platillo tiene; el platillo entra solo en la lista si no estaba
      const permitidos = new Map<number, Set<number>>();
      for (const f of await c.filas('SELECT pe.producto_id, pe.extra_id FROM producto_extras pe JOIN productos p ON p.id = pe.producto_id WHERE p.negocio_id = ?', [c.nid])) {
        const k = Number(f['producto_id']); if (!permitidos.has(k)) permitidos.set(k, new Set()); permitidos.get(k)?.add(Number(f['extra_id']));
      }
      // lo que viene marcado por defecto en cada platillo (activo): siempre entra en la lista, no se puede quitar
      const marcadosDe = new Map<number, number[]>();
      for (const f of await c.filas('SELECT pe.producto_id, e.id FROM producto_extras pe JOIN extras e ON e.id = pe.extra_id JOIN productos p ON p.id = pe.producto_id WHERE p.negocio_id = ? AND e.activo = 1 AND (e.defecto = 1 OR EXISTS (SELECT 1 FROM extra_defecto_platillo d WHERE d.extra_id = e.id AND d.producto_id = pe.producto_id))', [c.nid])) {
        const k = Number(f['producto_id']); marcadosDe.set(k, [...(marcadosDe.get(k) ?? []), Number(f['id'])]);
      }
      const limpiarMods = (v: unknown, productos: number[]): Record<number, number[]> => {
        const r: Record<number, number[]> = {};
        if (v && typeof v === 'object' && !Array.isArray(v)) for (const [k, l] of Object.entries(v as Record<string, unknown>)) {
          const pid = Number(k); const ok = permitidos.get(pid); if (!ok || !productos.includes(pid)) continue;
          const a = [...new Set([...ids(l), ...(marcadosDe.get(pid) ?? [])])].filter((x) => ok.has(x)); if (ids(l).length) r[pid] = a;
        }
        return r;
      };
      const base: Contenido = { productos: ids(d['productos']), categorias: ids(d['categorias']), modificadores: {} };
      base.modificadores = limpiarMods(d['modificadores'], base.productos);
      await validos(base, 'El conjunto');
      const sucs = new Set((await c.filas('SELECT id FROM sucursales WHERE negocio_id = ?', [c.nid])).map((s) => Number(s['id'])));
      const ps = (d['por_sucursal'] && typeof d['por_sucursal'] === 'object' ? d['por_sucursal'] : {}) as Record<string, Record<string, unknown>>;
      const propias: [number, Contenido][] = [];
      for (const [k, v] of Object.entries(ps)) {
        const sid = Number(k);
        if (!sucs.has(sid)) throw fallo('Alguna sucursal no existe.');
        const cont: Contenido = { productos: ids(v?.['productos']), categorias: ids(v?.['categorias']), modificadores: {} };
        cont.modificadores = limpiarMods(v?.['modificadores'], cont.productos);
        await validos(cont, 'La lista de la sucursal');
        propias.push([sid, cont]);
      }
      const id = Number(d['id'] ?? 0) || 0;
      const nuevo = await enTransaccion(c, async (t) => {
        let cid = id;
        if (id > 0) {
          const r = await t.ejecutar('UPDATE conjuntos SET nombre = ?, productos = ?, categorias = ?, modificadores = ? WHERE id = ? AND negocio_id = ?', [nombre, JSON.stringify(base.productos), JSON.stringify(base.categorias), JSON.stringify(base.modificadores), id, c.nid]);
          if (r.affectedRows === 0 && (await t.filas('SELECT id FROM conjuntos WHERE id = ? AND negocio_id = ?', [id, c.nid])).length === 0) throw new ErrorHttp(404, 'validacion', 'Ese conjunto ya no existe.');
        } else {
          cid = (await t.ejecutar('INSERT INTO conjuntos (negocio_id, nombre, productos, categorias, modificadores) VALUES (?,?,?,?,?)', [c.nid, nombre, JSON.stringify(base.productos), JSON.stringify(base.categorias), JSON.stringify(base.modificadores)])).insertId;
        }
        await t.ejecutar('DELETE FROM conjunto_sucursales WHERE conjunto_id = ?', [cid]);
        for (const [sid, cont] of propias) await t.ejecutar('INSERT INTO conjunto_sucursales (conjunto_id, sucursal_id, productos, categorias, modificadores) VALUES (?,?,?,?,?)', [cid, sid, JSON.stringify(cont.productos), JSON.stringify(cont.categorias), JSON.stringify(cont.modificadores)]);
        return cid;
      });
      return { ok: true, id: nuevo };
    },
  });
}
