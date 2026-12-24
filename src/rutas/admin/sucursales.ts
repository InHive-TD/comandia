/**
 * Sucursales de la empresa.
 *
 *   GET  → las sucursales (con # de mesas y de personas). El dueño ve todas; el gerente solo la suya.
 *   POST { accion: 'crear', nombre, direccion?, carta? }               solo el dueño. carta: 'general' (usa la carta de la empresa, por defecto),
 *                                                                       'copiar' (copia de la general, editable aparte) o 'vacia' (carta propia sin platillos)
 *   POST { accion: 'editar', id, nombre, direccion?, activa }          solo el dueño
 *
 * Una empresa siempre conserva al menos UNA sucursal activa (si no, nadie podría trabajar).
 */
import type { FastifyInstance } from 'fastify';
import { cuerpoJson, exigirMetodo, requerirGestion } from '../../auth.js';
import { borrarFotosCopiadas, copiarCartaGeneral } from '../../copiarCarta.js';
import { ejecutar, fila, filas, transaccion } from '../../db.js';
import { ErrorHttp, fallo } from '../../errores.js';
import { completarSlugsSucursales } from '../../negocio.js';
import { entero, largo, noVacio } from '../../util.js';

function leerNombre(d: Record<string, unknown>): string {
  const n = String(d['nombre'] ?? '').trim();
  if (n === '' || largo(n) > 80) throw fallo('Escribe el nombre de la sucursal (máximo 80 caracteres).');
  return n;
}

function leerDireccion(d: Record<string, unknown>): string | null {
  const v = String(d['direccion'] ?? '').trim();
  if (largo(v) > 200) throw fallo('La dirección no puede pasar de 200 caracteres.');
  return v === '' ? null : v;
}

function leerTelefono(d: Record<string, unknown>): string | null {
  const v = String(d['telefono'] ?? '').trim();
  if (v === '') return null;
  if (!/^[0-9 +()-]{7,30}$/.test(v) || v.replace(/\D/g, '').length < 7) throw fallo('El teléfono solo puede llevar números, espacios, +, guion y paréntesis (mínimo 7 dígitos).');
  return v;
}

export async function rutasSucursales(app: FastifyInstance): Promise<void> {
  app.route({
    method: ['GET', 'POST'],
    url: '/admin/sucursales',
    handler: async (req, reply) => {
      const yo = await requerirGestion(req);
      const nid = req.negocio.id;
      const alcance = yo.alcance;

      if (req.method === 'GET') {
        await completarSlugsSucursales(nid);   // sucursales viejas o recién creadas reciben su nombre corto para el QR
        const r = await filas(
          `SELECT s.id, s.slug, s.nombre, s.direccion, s.telefono, s.activa, s.orden, s.carta_propia, s.principal,
                  (SELECT COUNT(*) FROM mesas m WHERE m.sucursal_id = s.id AND m.activa = 1) AS mesas,
                  (SELECT COUNT(*) FROM zonas z WHERE z.sucursal_id = s.id) AS zonas,
                  (SELECT COUNT(*) FROM usuarios u WHERE u.activo = 1 AND (u.sucursal_id = s.id OR EXISTS (SELECT 1 FROM usuario_sucursales x WHERE x.usuario_id = u.id AND x.sucursal_id = s.id))) AS usuarios
             FROM sucursales s WHERE s.negocio_id = ?${alcance !== null ? ' AND s.id = ?' : ''} ORDER BY s.activa DESC, s.orden, s.id`,
          alcance !== null ? [nid, alcance] : [nid],
        );
        return {
          ok: true,
          sucursales: r.map((s) => ({
            id: Number(s['id']), slug: s['slug'], nombre: s['nombre'], direccion: s['direccion'], telefono: s['telefono'] ?? null, activa: Boolean(Number(s['activa'])),
            orden: Number(s['orden']), principal: Number(s['principal']) === 1, carta_propia: Boolean(Number(s['carta_propia'])), mesas: Number(s['mesas']), zonas: Number(s['zonas']), usuarios: Number(s['usuarios']),
          })),
        };
      }

      exigirMetodo(req, 'POST');
      if (alcance !== null) throw new ErrorHttp(403, 'sin_permiso', 'Solo el dueño de la empresa puede crear o cambiar sucursales.');
      const d = cuerpoJson(req);

      switch (String(d['accion'] ?? '')) {
        case 'crear': {
          const carta = String(d['carta'] ?? 'general');
          if (!['general', 'copiar', 'vacia'].includes(carta)) throw fallo('Elige cómo será la carta de la sucursal.');
          const sig = await fila('SELECT COALESCE(MAX(orden), 0) + 1 AS n FROM sucursales WHERE negocio_id = ?', [nid]);
          const fotosNuevas: string[] = [];
          let copiados = 0;
          let id = 0;
          try {
            id = await transaccion(async (tx) => {
              const hay = await tx.filas('SELECT id FROM sucursales WHERE negocio_id = ? AND principal = 1 LIMIT 1', [nid]);
              const principal = !hay.length || noVacio(d['principal']) ? 1 : 0;   // la primera sucursal siempre es la principal
              if (principal && hay.length) await tx.ejecutar('UPDATE sucursales SET principal = 0 WHERE negocio_id = ?', [nid]);
              const r = await tx.ejecutar('INSERT INTO sucursales (negocio_id, nombre, direccion, telefono, orden, carta_propia, principal) VALUES (?, ?, ?, ?, ?, ?, ?)',
                [nid, leerNombre(d), leerDireccion(d), leerTelefono(d), Number(sig?.['n']), carta === 'general' ? 0 : 1, principal]);
              if (carta === 'copiar') copiados = await copiarCartaGeneral(tx, nid, r.insertId, fotosNuevas);
              return r.insertId;
            });
          } catch (e) {
            await borrarFotosCopiadas(fotosNuevas);
            throw e;
          }
          reply.code(201);
          return { ok: true, id, copiados };
        }
        case 'editar': {
          const id = entero(d['id']);
          const activa = noVacio(d['activa']) ? 1 : 0;
          const actual = await fila('SELECT activa FROM sucursales WHERE id = ? AND negocio_id = ?', [id, nid]);
          if (!actual) throw new ErrorHttp(404, 'validacion', 'Esa sucursal no existe.');
          // No se puede pausar la última sucursal activa.
          if (!activa && Number(actual['activa']) === 1) {
            const otras = await fila('SELECT COUNT(*) AS n FROM sucursales WHERE negocio_id = ? AND activa = 1 AND id <> ?', [nid, id]);
            if (Number(otras?.['n']) === 0) throw new ErrorHttp(409, 'validacion', 'La empresa necesita al menos una sucursal activa.');
          }
          await ejecutar('UPDATE sucursales SET nombre = ?, direccion = ?, telefono = ?, activa = ? WHERE id = ? AND negocio_id = ?', [leerNombre(d), leerDireccion(d), leerTelefono(d), activa, id, nid]);
          if (!activa) {   // si se desactiva la principal, la principal pasa a otra activa
            await ejecutar('UPDATE sucursales SET principal = 0 WHERE id = ? AND negocio_id = ?', [id, nid]);
            const hay = await fila('SELECT id FROM sucursales WHERE negocio_id = ? AND principal = 1', [nid]);
            if (!hay) await ejecutar('UPDATE sucursales SET principal = 1 WHERE negocio_id = ? AND activa = 1 ORDER BY orden, id LIMIT 1', [nid]);
          }
          return { ok: true };
        }
        case 'principal': {
          const id = entero(d['id']);
          const ok = await fila('SELECT id FROM sucursales WHERE id = ? AND negocio_id = ? AND activa = 1', [id, nid]);
          if (!ok) throw new ErrorHttp(404, 'validacion', 'Esa sucursal no existe o está desactivada.');
          await transaccion(async (tx) => {
            await tx.ejecutar('UPDATE sucursales SET principal = 0 WHERE negocio_id = ?', [nid]);
            await tx.ejecutar('UPDATE sucursales SET principal = 1 WHERE id = ? AND negocio_id = ?', [id, nid]);
          });
          return { ok: true };
        }
        default:
          throw fallo('Acción no reconocida.');
      }
    },
  });
}
