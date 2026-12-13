/**
 * Cupones (solo el dueño los cambia; apagados por defecto). El gerente los consulta (solo los de su sucursal).
 *
 *   GET  /admin/cupones → { activo, puede_editar, cupones:[{…, usos}], productos, categorias, conjuntos, sucursales }
 *   POST { accion:'activo', activo }
 *        { accion:'guardar', id?, codigo, nombre, tipo:'pct'|'monto', valor, minimo?, limite:'uno'|'max'|'ilimitado', max_usos?, desde?, hasta?,
 *          productos[], categorias[], conjuntos[], sucursales[], modalidades[] }
 *        { accion:'pausar', id, activo } · { accion:'borrar', id }   (un cupón ya usado no se borra: se pausa)
 */
import type { FastifyInstance } from 'fastify';
import { cuerpoJson, exigirMetodo, requerirGestion } from '../../auth.js';
import { ejecutar } from '../../db.js';
import { ErrorHttp, fallo } from '../../errores.js';
import { contexto } from '../../ordenes.js';
import { leerConjuntos } from '../../conjuntos.js';
import { cuponesEncendidos, filaACupon, normalizarCodigo, usosDe } from '../../cupones.js';
import { esDuplicado } from '../../util.js';

const MODALIDADES = ['aqui', 'llevar', 'recoger', 'domicilio'];
const ids = (v: unknown): number[] => [...new Set((Array.isArray(v) ? v : []).map((x) => Math.trunc(Number(x))).filter((x) => Number.isFinite(x) && x > 0))];
const fecha = (v: unknown, que: string): string | null => {
  const t = String(v ?? '').trim();
  if (t === '') return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) throw fallo(`La fecha «${que}» no es válida.`);
  return t;
};

export async function rutasAdminCupones(app: FastifyInstance): Promise<void> {
  app.route({
    method: ['GET', 'POST'],
    url: '/admin/cupones',
    handler: async (req) => {
      const yo = await requerirGestion(req);
      const c = contexto(req);
      const esDueno = yo.rol === 'admin';
      if (req.method === 'GET') {
        let cupones = (await c.filas('SELECT * FROM cupones WHERE negocio_id = ? ORDER BY activo DESC, id DESC', [c.nid])).map(filaACupon);
        if (!esDueno) cupones = cupones.filter((k) => !k.sucursales.length || k.sucursales.includes(Number(yo.alcance)));
        const conUsos = [];
        for (const k of cupones) conUsos.push({ ...k, usos: await usosDe(c, k.id) });
        return {
          ok: true, puede_editar: esDueno, activo: await cuponesEncendidos(c), cupones: conUsos,
          productos: (await c.filas('SELECT id, nombre FROM productos WHERE negocio_id = ? ORDER BY nombre', [c.nid])).map((p) => ({ id: Number(p['id']), nombre: String(p['nombre']) })),
          categorias: (await c.filas('SELECT id, nombre FROM categorias WHERE negocio_id = ? ORDER BY orden, nombre', [c.nid])).map((k) => ({ id: Number(k['id']), nombre: String(k['nombre']) })),
          conjuntos: (await leerConjuntos(c)).map((k) => ({ id: k.id, nombre: k.nombre })),
          sucursales: (await c.filas('SELECT id, nombre, principal FROM sucursales WHERE negocio_id = ? AND activa = 1 ORDER BY orden, id', [c.nid])).map((s) => ({ id: Number(s['id']), nombre: String(s['nombre']), principal: Number(s['principal']) === 1 })),
        };
      }
      exigirMetodo(req, 'POST');
      if (!esDueno) throw new ErrorHttp(403, 'sin_permiso', 'Solo el dueño puede cambiar los cupones.');
      const d = cuerpoJson(req);
      const accion = String(d['accion'] ?? '');

      if (accion === 'activo') {
        await ejecutar('INSERT INTO ajustes (negocio_id, clave, valor) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor)', [c.nid, 'cupones_cfg', JSON.stringify({ activo: d['activo'] === true })]);
        return { ok: true };
      }
      if (accion === 'pausar') {
        await ejecutar('UPDATE cupones SET activo = ? WHERE id = ? AND negocio_id = ?', [d['activo'] === true ? 1 : 0, Number(d['id'] ?? 0) || 0, c.nid]);
        return { ok: true };
      }
      if (accion === 'borrar') {
        const id = Number(d['id'] ?? 0) || 0;
        if ((await usosDe(c, id)) > 0 || (await c.filas('SELECT id FROM orden_descuentos WHERE cupon_id = ? LIMIT 1', [id])).length) throw fallo('Ese cupón ya se usó en pedidos: no se puede borrar. Pausalo para que deje de aceptarse.', 409);
        await ejecutar('DELETE FROM cupones WHERE id = ? AND negocio_id = ?', [id, c.nid]);
        return { ok: true };
      }
      if (accion !== 'guardar') throw fallo('Acción no válida.');

      const codigo = normalizarCodigo(d['codigo']);
      if (codigo.length < 3) throw fallo('El código debe tener de 3 a 20 letras o números (ej. VERANO10).');
      const nombre = [...String(d['nombre'] ?? '').trim()].slice(0, 60).join('') || codigo;
      const tipo = d['tipo'] === 'monto' ? 'monto' : d['tipo'] === 'pct' ? 'pct' : null;
      if (!tipo) throw fallo('Elige si descuenta un porcentaje o un monto.');
      const valor = Math.round(Number(d['valor']) * 100) / 100;
      if (!(valor > 0)) throw fallo('Escribe cuánto descuenta.');
      if (tipo === 'pct' && valor > 100) throw fallo('El porcentaje no puede pasar de 100.');
      if (tipo === 'monto' && valor > 100000) throw fallo('Ese monto es demasiado grande.');
      const minimo = Math.max(0, Math.round(Number(d['minimo'] ?? 0) * 100) / 100 || 0);
      const limite = d['limite'] === 'uno' ? 'uno' : d['limite'] === 'max' ? 'max' : 'ilimitado';
      let maxUsos: number | null = null;
      if (limite === 'max') {
        maxUsos = Math.trunc(Number(d['max_usos']));
        if (!(maxUsos >= 1 && maxUsos <= 1000000)) throw fallo('Escribe cuántos usos permite en total (1 o más).');
      }
      const desde = fecha(d['desde'], 'desde'), hasta = fecha(d['hasta'], 'hasta');
      if (desde && hasta && desde > hasta) throw fallo('La fecha de inicio no puede ser después de la de fin.');
      const productos = ids(d['productos']), categorias = ids(d['categorias']), conjuntos = ids(d['conjuntos']), sucursales = ids(d['sucursales']);
      const existen = async (tabla: string, lista: number[], msg: string): Promise<void> => {
        if (lista.length && (await c.filas(`SELECT id FROM ${tabla} WHERE negocio_id = ? AND id IN (${lista.map(() => '?').join(',')})`, [c.nid, ...lista])).length !== lista.length) throw fallo(msg);
      };
      await existen('productos', productos, 'Algún platillo ya no existe.');
      await existen('categorias', categorias, 'Alguna categoría ya no existe.');
      await existen('conjuntos', conjuntos, 'Algún conjunto ya no existe.');
      await existen('sucursales', sucursales, 'Alguna sucursal no existe.');
      const modalidades = [...new Set((Array.isArray(d['modalidades']) ? d['modalidades'] : []).map(String).filter((x) => MODALIDADES.includes(x)))];
      const campos = [codigo, nombre, tipo, valor.toFixed(2), minimo.toFixed(2), limite, maxUsos, desde, hasta, JSON.stringify(productos), JSON.stringify(categorias), JSON.stringify(conjuntos), JSON.stringify(sucursales), modalidades.join(',')];
      const id = Number(d['id'] ?? 0) || 0;
      try {
        if (id > 0) {
          const r = await ejecutar('UPDATE cupones SET codigo=?, nombre=?, tipo=?, valor=?, minimo=?, limite=?, max_usos=?, desde=?, hasta=?, productos=?, categorias=?, conjuntos=?, sucursales=?, modalidades=? WHERE id = ? AND negocio_id = ?', [...campos, id, c.nid]);
          if (r.affectedRows === 0 && (await c.filas('SELECT id FROM cupones WHERE id = ? AND negocio_id = ?', [id, c.nid])).length === 0) throw new ErrorHttp(404, 'validacion', 'Ese cupón ya no existe.');
          return { ok: true, id };
        }
        const r = await ejecutar('INSERT INTO cupones (negocio_id, codigo, nombre, tipo, valor, minimo, limite, max_usos, desde, hasta, productos, categorias, conjuntos, sucursales, modalidades) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', [c.nid, ...campos]);
        return { ok: true, id: r.insertId };
      } catch (e) {
        if (esDuplicado(e)) throw fallo(`Ya existe un cupón con el código ${codigo}.`, 409);
        throw e;
      }
    },
  });
}
