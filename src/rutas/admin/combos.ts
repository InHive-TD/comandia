/**
 * Combos: administración (apagados por defecto).
 *
 *   GET  /admin/combos → { activo, combos, productos, sucursales, puede_editar }
 *   POST { accion: 'activo', activo }                      enciende o apaga todos los combos (solo dueño)
 *        { accion: 'guardar', id?, nombre, descripcion, precio, espacios:[{nombre,cantidad,opciones:[{producto_id,extra}]}],
 *          dias[], hora_ini?, hora_fin?, modalidades[], sucursales:[{sucursal_id, precio|null, activo}] }   (solo dueño)
 *        { accion: 'pausar', id, activo } · { accion: 'borrar', id }                                      (solo dueño)
 *        { accion: 'sucursal', id, sucursal_id, activo }   el gerente pausa o reactiva un combo en SU sucursal
 */
import type { FastifyInstance } from 'fastify';
import { cuerpoJson, exigirMetodo, requerirGestion } from '../../auth.js';
import { combosEncendidos, estadoCombo, leerCombos } from '../../combos.js';
import { type Formulario, leerFormulario } from '../../formulario.js';
import { borrarFoto, procesarFoto } from '../../fotos.js';
import { fila } from '../../db.js';
import { ejecutar } from '../../db.js';
import { ErrorHttp, fallo } from '../../errores.js';
import { contexto, enTransaccion } from '../../ordenes.js';
import { leerConjuntos } from '../../conjuntos.js';

const MODALIDADES = ['aqui', 'llevar', 'recoger', 'domicilio'];
const hhmm = (v: unknown): string | null => {
  const t = String(v ?? '').trim();
  if (t === '') return null;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) throw fallo('La hora debe ser como 18:30.');
  return t;
};
const dinero = (v: unknown, que: string, permiteCero = false): number => {
  const n = Math.round(Number(v) * 100) / 100;
  if (!Number.isFinite(n) || n < 0 || n > 99999 || (!permiteCero && n === 0)) throw fallo(`${que} no es válido.`);
  return n;
};

export async function rutasAdminCombos(app: FastifyInstance): Promise<void> {
  app.route({
    method: ['GET', 'POST'],
    url: '/admin/combos',
    handler: async (req) => {
      const yo = await requerirGestion(req);
      const c = contexto(req);
      const esDueno = yo.alcance === null;
      if (req.method === 'GET') {
        const sucursales = (await c.filas(`SELECT id, nombre, principal FROM sucursales WHERE negocio_id = ? AND activa = 1${esDueno ? '' : ` AND id = ${Math.trunc(Number(yo.alcance))}`} ORDER BY orden, id`, [c.nid]))
          .map((s) => ({ id: Number(s['id']), nombre: String(s['nombre']), principal: Number(s['principal']) === 1 }));
        let combos = await leerCombos(c);
        if (!esDueno) combos = combos.filter((k) => k.sucursales.some((s) => s.sucursal_id === yo.alcance)).map((k) => ({ ...k, sucursales: k.sucursales.filter((s) => s.sucursal_id === yo.alcance) }));
        // Modificadores ACTIVOS de cada platillo, con su sección y si vienen marcados por defecto (para el selector en árbol)
        const modsDe = new Map<number, { id: number; nombre: string; grupo: string; defecto: boolean }[]>();
        for (const f of await c.filas(`SELECT pe.producto_id, e.id, e.nombre, COALESCE(NULLIF(e.grupo, ''), 'Otros') AS grupo, (e.defecto = 1 OR EXISTS (SELECT 1 FROM extra_defecto_platillo d WHERE d.extra_id = e.id AND d.producto_id = pe.producto_id)) AS defecto FROM producto_extras pe JOIN extras e ON e.id = pe.extra_id JOIN productos p ON p.id = pe.producto_id WHERE p.negocio_id = ? AND e.activo = 1 ORDER BY e.grupo, e.nombre`, [c.nid])) {
          const k = Number(f['producto_id']);
          modsDe.set(k, [...(modsDe.get(k) ?? []), { id: Number(f['id']), nombre: String(f['nombre']), grupo: String(f['grupo']), defecto: Number(f['defecto']) === 1 }]);
        }
        const ahora = String((await c.filas("SELECT DATE_FORMAT(NOW(), '%Y-%m-%d %H:%i:%s') AS f"))[0]?.['f']);
        const enc = await combosEncendidos(c);
        const nombresSuc = esDueno ? sucursales : sucursales;
        return {
          ok: true, puede_editar: esDueno, activo: enc, combos: combos.map((k) => ({ ...k, estado: estadoCombo(k, enc, ahora, nombresSuc) })), sucursales,
          conjuntos: (await leerConjuntos(c)).map((k) => ({ id: k.id, nombre: k.nombre })),
          productos: (await c.filas('SELECT id, nombre, categoria_id, precio, opciones_obligatorias FROM productos WHERE negocio_id = ? ORDER BY nombre', [c.nid])).map((p) => ({ id: Number(p['id']), nombre: String(p['nombre']), categoria_id: Number(p['categoria_id']), precio: Number(p['precio']), obligatorias: Number(p['opciones_obligatorias']) === 1, modificadores: modsDe.get(Number(p['id'])) ?? [] })),
          categorias: (await c.filas('SELECT id, nombre FROM categorias WHERE negocio_id = ? ORDER BY orden, nombre', [c.nid])).map((k2) => ({ id: Number(k2['id']), nombre: String(k2['nombre']) })),
        };
      }
      exigirMetodo(req, 'POST');
      const d = cuerpoJson(req);
      const accion = String(d['accion'] ?? '');
      const id = Math.trunc(Number(d['id'] ?? 0)) || 0;

      if (accion === 'sucursal') {   // el gerente (o el dueño) pausa o reactiva un combo en una sucursal
        const sid = Math.trunc(Number(d['sucursal_id'] ?? 0)) || 0;
        if (!esDueno && sid !== yo.alcance) throw new ErrorHttp(403, 'sin_permiso', 'Solo puedes cambiar los combos de tu sucursal.');
        const r = await ejecutar('UPDATE combo_sucursales cs JOIN combos k ON k.id = cs.combo_id SET cs.activo = ? WHERE cs.combo_id = ? AND cs.sucursal_id = ? AND k.negocio_id = ?', [d['activo'] === true ? 1 : 0, id, sid, c.nid]);
        if (r.affectedRows === 0) throw new ErrorHttp(404, 'validacion', 'Ese combo no está asignado a la sucursal.');
        return { ok: true };
      }
      if (!esDueno) throw new ErrorHttp(403, 'sin_permiso', 'Solo el dueño puede configurar los combos.');

      if (accion === 'activo') {
        await ejecutar('INSERT INTO ajustes (negocio_id, clave, valor) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor)', [c.nid, 'combos_cfg', JSON.stringify({ activo: d['activo'] === true })]);
        return { ok: true, activo: d['activo'] === true };
      }
      if (accion === 'pausar') {
        await ejecutar('UPDATE combos SET activo = ? WHERE id = ? AND negocio_id = ?', [d['activo'] === true ? 1 : 0, id, c.nid]);
        return { ok: true };
      }
      if (accion === 'borrar') {   // los pedidos ya hechos conservan el nombre y el precio del combo
        await enTransaccion(c, async (t) => {
          const k = (await t.filas('SELECT id, foto FROM combos WHERE id = ? AND negocio_id = ?', [id, c.nid]))[0];
          if (!k) return;
          await borrarFoto((k['foto'] as string | null) ?? null, c.nid);
          await t.ejecutar('DELETE o FROM combo_opciones o JOIN combo_espacios e ON e.id = o.espacio_id WHERE e.combo_id = ?', [id]);
          await t.ejecutar('DELETE FROM combo_espacios WHERE combo_id = ?', [id]);
          await t.ejecutar('DELETE FROM combo_sucursales WHERE combo_id = ?', [id]);
          await t.ejecutar('DELETE FROM combos WHERE id = ?', [id]);
        });
        return { ok: true };
      }
      if (accion !== 'guardar') throw fallo('Acción no válida.');

      const nombre = [...String(d['nombre'] ?? '').trim()].slice(0, 60).join('');
      if (nombre === '') throw fallo('Ponle un nombre al combo (ej. Combo 3 tacos + refresco).');
      const descripcion = [...String(d['descripcion'] ?? '').trim()].slice(0, 200).join('');
      const precio = dinero(d['precio'], 'El precio del combo');
      const auto = d['auto'] === true ? 1 : 0;
      const espacios = Array.isArray(d['espacios']) ? d['espacios'] : [];
      if (espacios.length < 1 || espacios.length > 8) throw fallo('El combo necesita de 1 a 8 espacios (ej. «Tacos», «Bebida»).');
      const prods = await c.filas('SELECT id, nombre, opciones_obligatorias FROM productos WHERE negocio_id = ?', [c.nid]);
      const validos = new Set(prods.map((p) => Number(p['id'])));
      const grupoDe = new Map<number, string>();
      for (const f of await c.filas('SELECT id, grupo FROM extras WHERE negocio_id = ?', [c.nid])) grupoDe.set(Number(f['id']), String(f['grupo'] ?? ''));
      const obligDe = new Map<number, string[] & { nombre?: string }>();
      for (const f of await c.filas('SELECT id, nombre, grupo_obligatorio FROM productos WHERE negocio_id = ? AND opciones_obligatorias = 1', [c.nid])) { const g: string[] & { nombre?: string } = String(f['grupo_obligatorio'] ?? '').split('|').filter((x) => x !== ''); g.nombre = String(f['nombre']); obligDe.set(Number(f['id']), g); }
      const extrasDe = new Map<number, Set<number>>();
      for (const f of await c.filas('SELECT pe.producto_id, pe.extra_id FROM producto_extras pe JOIN productos p ON p.id = pe.producto_id WHERE p.negocio_id = ?', [c.nid])) { const k = Number(f['producto_id']); if (!extrasDe.has(k)) extrasDe.set(k, new Set()); extrasDe.get(k)?.add(Number(f['extra_id'])); }
      const conjuntosValidos = new Set((await c.filas('SELECT id FROM conjuntos WHERE negocio_id = ?', [c.nid])).map((f) => Number(f['id'])));
      const espLimpios = espacios.map((e: unknown, i: number) => {
        const o = (e ?? {}) as Record<string, unknown>;
        const en = [...String(o['nombre'] ?? '').trim()].slice(0, 40).join('');
        if (en === '') throw fallo(`Ponle nombre al espacio ${i + 1} (ej. Tacos, Bebida).`);
        const cantidad = Math.trunc(Number(o['cantidad']));
        if (!(cantidad >= 1 && cantidad <= 9)) throw fallo(`En «${en}», las piezas a elegir deben ser de 1 a 9.`);
        const vistos = new Set<number>();
        const opciones = (Array.isArray(o['opciones']) ? o['opciones'] : []).map((x: unknown) => {
          const p = (x ?? {}) as Record<string, unknown>;
          const pid = Math.trunc(Number(p['producto_id']));
          if (!validos.has(pid)) throw fallo(`En «${en}», algún platillo ya no existe.`);
          const ok = extrasDe.get(pid) ?? new Set<number>();
          const extras = [...new Set((Array.isArray(p['extras']) ? p['extras'] : []).map((x: unknown) => Math.trunc(Number(x))).filter((x: number) => ok.has(x)))];
          // Si el platillo exige elegir una opción, las permitidas deben incluir al menos una de esa sección
          const oblig = obligDe.get(pid);
          if (oblig && extras.length && !extras.some((x) => { const g = grupoDe.get(x) ?? ''; return oblig.length === 0 || oblig.includes(g); })) throw fallo(`En «${en}», «${oblig.nombre}» exige elegir ${oblig.length ? oblig.join(' o ') : 'una opción'} y no dejaste ninguna disponible. Marca al menos una (por ejemplo con «Seleccionar todo»).`);
          return { producto_id: pid, extra: dinero(p['extra'] ?? 0, `El cargo extra en «${en}»`, true), extras };
        }).filter((p) => (vistos.has(p.producto_id) ? false : (vistos.add(p.producto_id), true)));
        const conjuntos = [...new Set((Array.isArray(o['conjuntos']) ? o['conjuntos'] : []).map((x: unknown) => Math.trunc(Number(x))).filter((x: number) => Number.isFinite(x) && x > 0))] as number[];
        if (conjuntos.some((x) => !conjuntosValidos.has(x))) throw fallo(`En «${en}», algún conjunto ya no existe.`);
        if ((opciones.length < 1 && conjuntos.length < 1) || opciones.length > 40) throw fallo(`«${en}» necesita al menos un platillo o un conjunto a elegir.`);
        return { nombre: en, cantidad, opciones, conjuntos };
      });
      const dias = [...new Set((Array.isArray(d['dias']) ? d['dias'] : []).map((x) => Math.trunc(Number(x))).filter((x) => x >= 0 && x <= 6))].sort();
      const ini = hhmm(d['hora_ini']), fin = hhmm(d['hora_fin']);
      if ((ini === null) !== (fin === null)) throw fallo('Pon la hora de inicio y la de fin, o deja las dos vacías para todo el día.');
      const modalidades = [...new Set((Array.isArray(d['modalidades']) ? d['modalidades'] : []).map(String).filter((x) => MODALIDADES.includes(x)))];
      const sucs = await c.filas('SELECT id FROM sucursales WHERE negocio_id = ?', [c.nid]);
      const sucValidas = new Set(sucs.map((s) => Number(s['id'])));
      const asignadas = new Map<number, { precio: number | null; activo: boolean }>();
      for (const x of Array.isArray(d['sucursales']) ? d['sucursales'] : []) {
        const o = (x ?? {}) as Record<string, unknown>;
        const sid = Math.trunc(Number(o['sucursal_id']));
        if (!sucValidas.has(sid)) throw fallo('Alguna sucursal no existe.');
        const pr = o['precio'] === null || o['precio'] === '' || o['precio'] === undefined ? null : dinero(o['precio'], 'El precio de la sucursal');
        asignadas.set(sid, { precio: pr, activo: o['activo'] !== false });
      }

      const idFinal = await enTransaccion(c, async (t) => {
        let kid = id;
        if (kid > 0) {
          const r = await t.ejecutar('UPDATE combos SET nombre=?, descripcion=?, precio=?, dias=?, hora_ini=?, hora_fin=?, modalidades=?, auto=? WHERE id = ? AND negocio_id = ?', [nombre, descripcion || null, precio.toFixed(2), dias.join(','), ini, fin, modalidades.join(','), auto, kid, c.nid]);
          if (r.affectedRows === 0) throw new ErrorHttp(404, 'validacion', 'Ese combo ya no existe.');
          await t.ejecutar('DELETE o FROM combo_opciones o JOIN combo_espacios e ON e.id = o.espacio_id WHERE e.combo_id = ?', [kid]);
          await t.ejecutar('DELETE FROM combo_espacios WHERE combo_id = ?', [kid]);
          await t.ejecutar('DELETE FROM combo_sucursales WHERE combo_id = ?', [kid]);
        } else {
          const r = await t.ejecutar('INSERT INTO combos (negocio_id, nombre, descripcion, precio, dias, hora_ini, hora_fin, modalidades, auto) VALUES (?,?,?,?,?,?,?,?,?)', [c.nid, nombre, descripcion || null, precio.toFixed(2), dias.join(','), ini, fin, modalidades.join(','), auto]);
          kid = r.insertId;
        }
        let orden = 0;
        for (const e of espLimpios) {
          const re = await t.ejecutar('INSERT INTO combo_espacios (combo_id, nombre, cantidad, orden, conjuntos) VALUES (?,?,?,?,?)', [kid, e.nombre, e.cantidad, orden++, JSON.stringify(e.conjuntos)]);
          for (const o of e.opciones) await t.ejecutar('INSERT INTO combo_opciones (espacio_id, producto_id, extra, extras) VALUES (?,?,?,?)', [re.insertId, o.producto_id, o.extra.toFixed(2), JSON.stringify(o.extras)]);
        }
        for (const [sid, v] of asignadas) await t.ejecutar('INSERT INTO combo_sucursales (combo_id, sucursal_id, precio, activo) VALUES (?,?,?,?)', [kid, sid, v.precio === null ? null : v.precio.toFixed(2), v.activo ? 1 : 0]);
        return kid;
      });
      return { ok: true, id: idFinal };
    },
  });

  // Foto del combo (multipart): subir o quitar. Solo el dueño.
  app.route({
    method: 'POST',
    url: '/admin/combos-foto',
    handler: async (req) => {
      const yo = await requerirGestion(req);
      if (yo.alcance !== null) throw new ErrorHttp(403, 'sin_permiso', 'Solo el dueño puede configurar los combos.');
      const c = contexto(req);
      const f: Formulario = await leerFormulario(req);
      const id = Math.trunc(Number(f.texto('id'))) || 0;
      const k = await fila('SELECT foto FROM combos WHERE id = ? AND negocio_id = ?', [id, c.nid]);
      if (!k) throw new ErrorHttp(404, 'validacion', 'Ese combo ya no existe.');
      const anterior = (k['foto'] as string | null) ?? null;
      let nueva: string | null = anterior;
      if (f.foto) nueva = await procesarFoto(f.foto, c.nid);
      else if (f.texto('accion') === 'quitar') nueva = null;
      if (nueva !== anterior) {
        await ejecutar('UPDATE combos SET foto = ? WHERE id = ? AND negocio_id = ?', [nueva, id, c.nid]);
        await borrarFoto(anterior, c.nid);
      }
      return { ok: true, foto: nueva };
    },
  });
}
