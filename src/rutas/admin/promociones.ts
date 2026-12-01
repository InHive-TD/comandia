/**
 * Promociones automáticas (solo el dueño las cambia; apagadas por defecto).
 *
 *   GET  /admin/promociones → { activo, promos, productos, categorias, sucursales, puede_editar }
 *   POST { accion: 'activo', activo }                         enciende o apaga todas las promociones
 *        { accion: 'guardar', id?, nombre, tipo: 'nxm'|'pct', n?, m?, pct?, productos[], categorias[], dias[], hora_ini?, hora_fin?, sucursales[], modalidades[], prioridad? }
 *        { accion: 'pausar', id, activa } · { accion: 'borrar', id }
 *   GET  /admin/promociones-reporte?desde&hasta → lo ahorrado por cada promoción en el periodo
 */
import type { FastifyInstance } from 'fastify';
import { cuerpoJson, exigirMetodo, requerirGestion } from '../../auth.js';
import { ErrorHttp, fallo } from '../../errores.js';
import { contexto } from '../../ordenes.js';
import { ejecutar } from '../../db.js';
import { leerConjuntos } from '../../conjuntos.js';
import { filaAPromo, promosEncendidas } from '../../promos.js';

const MODALIDADES = ['aqui', 'llevar', 'recoger', 'domicilio'];
const hhmm = (v: unknown): string | null => {
  const t = String(v ?? '').trim();
  if (t === '') return null;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) throw fallo('La hora debe ser como 18:30.');
  return t;
};
const ids = (v: unknown): number[] => [...new Set((Array.isArray(v) ? v : []).map((x) => Math.trunc(Number(x))).filter((x) => Number.isFinite(x) && x > 0))];

export async function rutasAdminPromociones(app: FastifyInstance): Promise<void> {
  app.route({
    method: ['GET', 'POST'],
    url: '/admin/promociones',
    handler: async (req) => {
      const yo = await requerirGestion(req);
      const c = contexto(req);
      const puedeEditar = yo.rol === 'admin';
      if (req.method === 'GET') {
        const promos = (await c.filas('SELECT * FROM promociones WHERE negocio_id = ? ORDER BY activa DESC, id DESC', [c.nid])).map(filaAPromo);
        const ps = await c.filas(`SELECT ps.promo_id, ps.sucursal_id, ps.activa, ps.pct, ps.n, ps.m FROM promo_sucursales ps JOIN promociones p ON p.id = ps.promo_id WHERE p.negocio_id = ?${yo.alcance === null ? '' : ` AND ps.sucursal_id = ${Math.trunc(Number(yo.alcance))}`}`, [c.nid]);
        const conAjustes = promos.map((p) => ({ ...p, por_sucursal: Object.fromEntries(ps.filter((x) => Number(x['promo_id']) === p.id).map((x) => [Number(x['sucursal_id']), { activa: x['activa'] === null ? null : Number(x['activa']) === 1, pct: x['pct'] === null ? null : Number(x['pct']), n: x['n'] === null ? null : Number(x['n']), m: x['m'] === null ? null : Number(x['m']) }])) }));
        return {
          ok: true, puede_editar: puedeEditar, alcance: yo.alcance, activo: await promosEncendidas(c), promos: conAjustes,
          productos: (await c.filas('SELECT id, nombre, categoria_id, precio FROM productos WHERE negocio_id = ? ORDER BY nombre', [c.nid])).map((p) => ({ id: Number(p['id']), nombre: String(p['nombre']), categoria_id: Number(p['categoria_id']), precio: Number(p['precio']) })),
          categorias: (await c.filas('SELECT id, nombre FROM categorias WHERE negocio_id = ? ORDER BY orden, nombre', [c.nid])).map((k) => ({ id: Number(k['id']), nombre: String(k['nombre']) })),
          conjuntos: (await leerConjuntos(c)).map((k) => ({ id: k.id, nombre: k.nombre })),
          sucursales: (await c.filas('SELECT id, nombre FROM sucursales WHERE negocio_id = ? AND activa = 1 ORDER BY orden, id', [c.nid])).map((s) => ({ id: Number(s['id']), nombre: String(s['nombre']) })),
        };
      }
      exigirMetodo(req, 'POST');
      const d = cuerpoJson(req);
      const accion = String(d['accion'] ?? '');
      // El gerente (y el dueño) pausan o reactivan una promoción solo en su sucursal; lo demás es del dueño
      if (accion === 'sucursal') {
        const sid = yo.alcance ?? Math.trunc(Number(d['sucursal_id']));
        if (!(sid > 0) || (await c.filas('SELECT id FROM sucursales WHERE id = ? AND negocio_id = ?', [sid, c.nid])).length === 0) throw fallo('Esa sucursal no existe.');
        const pid = Math.trunc(Number(d['promo_id']));
        if ((await c.filas('SELECT id FROM promociones WHERE id = ? AND negocio_id = ?', [pid, c.nid])).length === 0) throw new ErrorHttp(404, 'validacion', 'Esa promoción ya no existe.');
        await ejecutar('INSERT INTO promo_sucursales (promo_id, sucursal_id, activa) VALUES (?,?,?) ON DUPLICATE KEY UPDATE activa = VALUES(activa)', [pid, sid, d['activa'] === true ? 1 : 0]);
        return { ok: true };
      }
      if (!puedeEditar) throw new ErrorHttp(403, 'sin_permiso', 'Solo el dueño puede cambiar las promociones.');

      if (accion === 'activo') {
        await ejecutar('INSERT INTO ajustes (negocio_id, clave, valor) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor)', [c.nid, 'promos_cfg', JSON.stringify({ activo: d['activo'] === true })]);
        return { ok: true, activo: d['activo'] === true };
      }
      if (accion === 'pausar') {
        await ejecutar('UPDATE promociones SET activa = ? WHERE id = ? AND negocio_id = ?', [d['activa'] === true ? 1 : 0, Number(d['id'] ?? 0) || 0, c.nid]);
        return { ok: true };
      }
      if (accion === 'borrar') {
        await ejecutar('DELETE ps FROM promo_sucursales ps JOIN promociones p ON p.id = ps.promo_id WHERE p.id = ? AND p.negocio_id = ?', [Number(d['id'] ?? 0) || 0, c.nid]);
        await ejecutar('DELETE FROM promociones WHERE id = ? AND negocio_id = ?', [Number(d['id'] ?? 0) || 0, c.nid]);   // los pedidos ya hechos conservan su descuento y nombre
        return { ok: true };
      }
      if (accion === 'guardar') {
        const nombre = [...String(d['nombre'] ?? '').trim()].slice(0, 60).join('');
        if (nombre === '') throw fallo('Ponle un nombre a la promoción (ej. 2x1 en tacos).');
        const tipo = d['tipo'] === 'pct' ? 'pct' : d['tipo'] === 'nxm' ? 'nxm' : null;
        if (!tipo) throw fallo('Elige el tipo de promoción.');
        let n = 2, m = 1, pct = 0;
        if (tipo === 'nxm') {
          n = Math.trunc(Number(d['n'])); m = Math.trunc(Number(d['m']));
          if (!(n >= 2 && n <= 9) || !(m >= 1 && m < n)) throw fallo('En «llevas N, pagas M», N debe ser de 2 a 9 y M menor que N (ej. 2x1, 3x2).');
        } else {
          pct = Math.round(Number(d['pct']) * 100) / 100;
          if (!(pct > 0 && pct <= 100)) throw fallo('El porcentaje debe ser mayor a 0 y no pasar de 100.');
        }
        const productos = ids(d['productos']), categorias = ids(d['categorias']), conjuntos = ids(d['conjuntos']);
        if (productos.length === 0 && categorias.length === 0 && conjuntos.length === 0) throw fallo('Elige a qué platillos, categorías o conjuntos aplica.');
        if (conjuntos.length) {
          const ok = await c.filas(`SELECT id FROM conjuntos WHERE negocio_id = ? AND id IN (${conjuntos.map(() => '?').join(',')})`, [c.nid, ...conjuntos]);
          if (ok.length !== conjuntos.length) throw fallo('Algún conjunto ya no existe.');
        }
        if (productos.length) {
          const ok = await c.filas(`SELECT id FROM productos WHERE negocio_id = ? AND id IN (${productos.map(() => '?').join(',')})`, [c.nid, ...productos]);
          if (ok.length !== productos.length) throw fallo('Algún platillo ya no existe.');
        }
        if (categorias.length) {
          const ok = await c.filas(`SELECT id FROM categorias WHERE negocio_id = ? AND id IN (${categorias.map(() => '?').join(',')})`, [c.nid, ...categorias]);
          if (ok.length !== categorias.length) throw fallo('Alguna categoría ya no existe.');
        }
        const dias = [...new Set((Array.isArray(d['dias']) ? d['dias'] : []).map((x) => Math.trunc(Number(x))).filter((x) => x >= 0 && x <= 6))].sort();
        const ini = hhmm(d['hora_ini']), fin = hhmm(d['hora_fin']);
        if ((ini === null) !== (fin === null)) throw fallo('Pon la hora de inicio y la de fin, o deja las dos vacías para todo el día.');
        const sucursales = ids(d['sucursales']);
        if (sucursales.length) {
          const ok = await c.filas(`SELECT id FROM sucursales WHERE negocio_id = ? AND id IN (${sucursales.map(() => '?').join(',')})`, [c.nid, ...sucursales]);
          if (ok.length !== sucursales.length) throw fallo('Alguna sucursal no existe.');
        }
        const modalidades = [...new Set((Array.isArray(d['modalidades']) ? d['modalidades'] : []).map(String).filter((x) => MODALIDADES.includes(x)))];
        const prioridad = Math.max(-100, Math.min(100, Math.trunc(Number(d['prioridad'] ?? 0)) || 0));
        const campos = [nombre, tipo, n, m, pct.toFixed(2), JSON.stringify(productos), JSON.stringify(categorias), dias.join(','), ini, fin, JSON.stringify(sucursales), modalidades.join(','), prioridad, JSON.stringify(conjuntos)];
        const id = Number(d['id'] ?? 0) || 0;
        // Ajustes por sucursal: { [sucursalId]: { activa: bool|null, pct?, n?, m? } }; lo vacío usa el valor general
        const ps = (d['por_sucursal'] && typeof d['por_sucursal'] === 'object' ? d['por_sucursal'] : {}) as Record<string, Record<string, unknown>>;
        const propios: { sid: number; activa: number | null; pct: string | null; n: number | null; m: number | null }[] = [];
        if (Object.keys(ps).length) {
          const existentes = new Set((await c.filas('SELECT id FROM sucursales WHERE negocio_id = ?', [c.nid])).map((x) => Number(x['id'])));
          for (const [k, v] of Object.entries(ps)) {
            const sid = Number(k); if (!existentes.has(sid)) throw fallo('Alguna sucursal no existe.');
            const vacio = (x: unknown): boolean => x === null || x === undefined || x === '';
            let pc: string | null = null, nn: number | null = null, mm: number | null = null;
            if (tipo === 'pct' && !vacio(v['pct'])) { const q = Math.round(Number(v['pct']) * 100) / 100; if (!(q > 0 && q <= 100)) throw fallo('El porcentaje de una sucursal debe ser mayor a 0 y no pasar de 100.'); pc = q.toFixed(2); }
            if (tipo === 'nxm' && (!vacio(v['n']) || !vacio(v['m']))) {
              nn = vacio(v['n']) ? n : Math.trunc(Number(v['n'])); mm = vacio(v['m']) ? m : Math.trunc(Number(v['m']));
              if (!(nn >= 2 && nn <= 9) || !(mm >= 1 && mm < nn)) throw fallo('En una sucursal, «llevas N, pagas M» debe tener N de 2 a 9 y M menor que N.');
            }
            const activa = v['activa'] === true ? 1 : v['activa'] === false ? 0 : null;
            if (activa !== null || pc !== null || nn !== null) propios.push({ sid, activa, pct: pc, n: nn, m: mm });
          }
        }
        const guardarPropios = async (pid: number): Promise<void> => {
          await ejecutar('DELETE FROM promo_sucursales WHERE promo_id = ?', [pid]);
          for (const x of propios) await ejecutar('INSERT INTO promo_sucursales (promo_id, sucursal_id, activa, pct, n, m) VALUES (?,?,?,?,?,?)', [pid, x.sid, x.activa, x.pct, x.n, x.m]);
        };
        if (id > 0) {
          const r = await ejecutar('UPDATE promociones SET nombre=?, tipo=?, n=?, m=?, pct=?, productos=?, categorias=?, dias=?, hora_ini=?, hora_fin=?, sucursales=?, modalidades=?, prioridad=?, conjuntos=? WHERE id = ? AND negocio_id = ?', [...campos, id, c.nid]);
          if (r.affectedRows === 0 && (await c.filas('SELECT id FROM promociones WHERE id = ? AND negocio_id = ?', [id, c.nid])).length === 0) throw new ErrorHttp(404, 'validacion', 'Esa promoción ya no existe.');
          if (d['por_sucursal'] !== undefined) await guardarPropios(id);
          return { ok: true, id };
        }
        const r = await ejecutar('INSERT INTO promociones (negocio_id, nombre, tipo, n, m, pct, productos, categorias, dias, hora_ini, hora_fin, sucursales, modalidades, prioridad, conjuntos) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', [c.nid, ...campos]);
        if (propios.length) await guardarPropios(r.insertId);
        return { ok: true, id: r.insertId };
      }
      throw fallo('Acción no válida.');
    },
  });

  app.route({
    method: 'GET',
    url: '/admin/promociones-reporte',
    handler: async (req) => {
      await requerirGestion(req);
      const c = contexto(req);
      const q = req.query as Record<string, unknown>;
      const ok = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
      const hoy = String((await c.filas('SELECT CURDATE() AS f'))[0]?.['f']);
      const hasta = ok(q['hasta']) ? q['hasta'] : hoy;
      const desde = ok(q['desde']) ? q['desde'] : hasta;
      const filas = await c.filas(
        `SELECT op.promo_id, MAX(op.nombre) AS nombre, COUNT(DISTINCT op.orden_id) AS pedidos, SUM(op.ahorro) AS ahorro
           FROM orden_promos op JOIN ordenes o ON o.id = op.orden_id
          WHERE o.negocio_id = ? AND o.estado <> 'cancelada' AND o.fecha_turno BETWEEN ? AND ? GROUP BY op.promo_id ORDER BY ahorro DESC`,
        [c.nid, desde, hasta],
      );
      return { ok: true, desde, hasta, filas: filas.map((f) => ({ promo_id: Number(f['promo_id']), nombre: String(f['nombre']), pedidos: Number(f['pedidos']), ahorro: Number(f['ahorro']) })) };
    },
  });
}
