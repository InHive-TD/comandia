/**
 * Configuración de la pantalla del cliente que se decide por empresa y por sucursal:
 * tipos de pedido (comer aquí / para llevar / recoger), elegir plato por plato y datos de pago por transferencia.
 *
 *   GET  /admin/cliente-config → { puede_general, general: Nivel, sucursales: [{ id, nombre, propio: Nivel, efectivo: Config }] }
 *   POST { accion: 'tipos', ambito: 'general'|'sucursal', sucursal_id?, modalidades: [...], mixto, mesa?: 'no'|'opcional'|'obligatoria' }
 *   POST { accion: 'cuentas', cuentas: [{ id?, tipo, nombre, numero, beneficiario, institucion, para }] }   (hasta 5; `para` = 'todas' o ids de sucursal; un gerente solo corrige o deshabilita las suyas)
 *   POST { accion: 'transferencia', ambito, sucursal_id?, activo }   acepta o no pago por transferencia (si la empresa la apaga, el gerente no puede encenderla)
 *
 * El dueño cambia la empresa y cualquier sucursal; el gerente solo la suya (si manda otro id se ignora).
 */
import type { FastifyInstance } from 'fastify';
import { cuerpoJson, exigirMetodo, requerirGestion } from '../../auth.js';
import { ejecutar, filas } from '../../db.js';
import { ErrorHttp, fallo } from '../../errores.js';
import type { CuentaPago } from '../../clienteConfig.js';
import { MAX_CUENTAS, MODOS_MESA, TIPOS_CUENTA, TIPOS_PEDIDO, cargarAjustesCliente, configEfectiva, eligeMesaDe, leerCuentas, nivelCliente } from '../../clienteConfig.js';
import { entero, largo, noVacio } from '../../util.js';

export async function rutasClienteConfig(app: FastifyInstance): Promise<void> {
  app.route({
    method: ['GET', 'POST'],
    url: '/admin/cliente-config',
    handler: async (req) => {
      const yo = await requerirGestion(req);
      const nid = req.negocio.id;
      const alcance = yo.alcance;

      const estado = async () => {
        const a = await cargarAjustesCliente(nid);
        const sucs = await filas(`SELECT id, slug, nombre FROM sucursales WHERE negocio_id = ? AND activa = 1${alcance !== null ? ` AND id = ${Math.trunc(alcance)}` : ''} ORDER BY orden, id`, [nid]);
        return {
          ok: true,
          puede_general: alcance === null,
          elige_mesa: eligeMesaDe(a),
          ver_mods: a.get('cliente_ver_mods') !== '0',
          general: nivelCliente(a, null),
          sucursales: sucs.map((s) => ({ id: Number(s['id']), slug: s['slug'], nombre: s['nombre'], propio: nivelCliente(a, Number(s['id'])), efectivo: configEfectiva(a, Number(s['id'])) })),
          // Cuentas de transferencia: el dueño ve todas; un gerente solo las que se le asignaron a su sucursal (no las de toda la empresa)
          cuentas: leerCuentas(a).filter((c) => alcance === null || (c.para !== 'todas' && c.para.includes(Math.trunc(alcance)))),
        };
      };

      if (req.method === 'GET') return estado();
      exigirMetodo(req, 'POST');
      const d = cuerpoJson(req);

      /** Sufijo de la clave: '' = empresa (solo dueño), '@id' = sucursal. */
      const sufijo = async (): Promise<string> => {
        if (String(d['ambito'] ?? '') === 'general') {
          if (alcance !== null) throw new ErrorHttp(403, 'validacion', 'Solo el dueño de la empresa puede cambiar esto para toda la empresa.');
          return '';
        }
        const sid = alcance ?? entero(d['sucursal_id']);
        const s = await filas('SELECT id FROM sucursales WHERE id = ? AND negocio_id = ?', [sid, nid]);
        if (s.length === 0) throw new ErrorHttp(404, 'validacion', 'Esa sucursal no existe.');
        return `@${sid}`;
      };
      const guardar = (clave: string, valor: string) =>
        ejecutar('INSERT INTO ajustes (negocio_id, clave, valor) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor)', [nid, clave, valor]);

      switch (String(d['accion'] ?? '')) {
        case 'ver_mods':
          if (alcance !== null) throw new ErrorHttp(403, 'validacion', 'Solo el dueño de la empresa puede cambiar esto.');
          await guardar('cliente_ver_mods', noVacio(d['activo']) ? '1' : '0');
          return estado();
        case 'elige_mesa':
          if (alcance !== null) throw new ErrorHttp(403, 'validacion', 'Solo el dueño de la empresa puede cambiar esto.');
          await guardar('cliente_mesa_elige', noVacio(d['activo']) ? '1' : '0');
          return estado();
        case 'tipos': {
          const suf = await sufijo();
          if (alcance !== null) {   // tope del dueño: el gerente no enciende en su sucursal lo que la empresa no tiene
            const a0 = await cargarAjustesCliente(nid), gen = nivelCliente(a0, null), prop = nivelCliente(a0, alcance);
            const permitidos = new Set([...(gen.modalidades ?? TIPOS_PEDIDO), ...(prop.modalidades ?? [])]);
            const pedidas0 = Array.isArray(d['modalidades']) ? (d['modalidades'] as unknown[]) : [];
            if (pedidas0.some((t) => TIPOS_PEDIDO.includes(t as never) && !permitidos.has(t as never))) throw fallo('Ese tipo de pedido no está activado para toda la empresa. Pídele al administrador que lo active.', 403);
            if (d['mixto'] !== undefined && noVacio(d['mixto']) && gen.mixto !== true && prop.mixto !== true) throw fallo('Elegir plato por plato no está activado para toda la empresa. Pídele al administrador que lo active para poder activarlo aquí.', 403);
            if (d['ubicacion'] !== undefined && noVacio(d['ubicacion']) && gen.ubicacion !== true && prop.ubicacion !== true) throw fallo('Pedir la ubicación no está activado para toda la empresa. Pídele al administrador que lo active para poder activarlo aquí.', 403);
          }
          if (d['modalidades'] !== undefined) {   // sin «modalidades» solo se cambian los demás campos (ej. la mesa desde Cliente)
            const pedidas = Array.isArray(d['modalidades']) ? d['modalidades'] : [];
            const mods = TIPOS_PEDIDO.filter((t) => pedidas.includes(t));
            if (mods.length === 0) throw fallo('Deja al menos un tipo de pedido activo.');
            await guardar(`cliente_modalidades${suf}`, JSON.stringify(mods));
          }
          if (d['mixto'] !== undefined) await guardar(`cliente_mixto${suf}`, noVacio(d['mixto']) ? '1' : '0');
          const mesa = MODOS_MESA.find((m) => m === d['mesa']);
          if (mesa) await guardar(`cliente_mesa${suf}`, mesa);
          if (d['envio'] !== undefined) {
            const envio = Number(d['envio']);
            if (!Number.isFinite(envio) || envio < 0 || envio > 9999) throw fallo('El costo de envío debe ir de 0 a 9,999.');
            await guardar(`cliente_envio${suf}`, String(Math.round(envio * 100) / 100));
          }
          if (d['envio_gratis'] !== undefined) {
            const g = Number(d['envio_gratis']);
            if (!Number.isFinite(g) || g < 0 || g > 99999) throw fallo('El monto de envío gratis debe ir de 0 a 99,999 (0 = sin envío gratis).');
            await guardar(`cliente_envio_gratis${suf}`, String(Math.round(g * 100) / 100));
          }
          if (d['ubicacion'] !== undefined) await guardar(`cliente_ubicacion${suf}`, noVacio(d['ubicacion']) ? '1' : '0');
          return estado();
        }
        case 'cuentas': {
          const crudas = Array.isArray(d['cuentas']) ? (d['cuentas'] as Record<string, unknown>[]) : [];
          if (crudas.length > MAX_CUENTAS) throw fallo(`Puedes guardar hasta ${MAX_CUENTAS} cuentas.`);
          const largos = { clabe: 18, tarjeta: 16 } as const;
          const validar = (c: Record<string, unknown>, i: number): Omit<CuentaPago, 'id' | 'para' | 'activa'> => {
            const tipo = TIPOS_CUENTA.find((t) => t === c['tipo']) ?? 'clabe';
            const numero = String(c['numero'] ?? '').replace(/\D+/g, '');
            const nombre = String(c['nombre'] ?? '').trim();
            const quien = nombre || `La cuenta ${i + 1}`;
            if (tipo === 'cuenta' ? !/^\d{6,20}$/.test(numero) : numero.length !== largos[tipo]) {
              throw fallo(tipo === 'clabe' ? `${quien}: la CLABE interbancaria debe tener 18 dígitos.` : tipo === 'tarjeta' ? `${quien}: el número de tarjeta debe tener 16 dígitos.` : `${quien}: el número de cuenta debe tener entre 6 y 20 dígitos.`);
            }
            const beneficiario = String(c['beneficiario'] ?? '').trim();
            const institucion = String(c['institucion'] ?? '').trim();
            if (largo(nombre) > 40 || largo(beneficiario) > 80 || largo(institucion) > 80) throw fallo('El nombre de la cuenta no puede pasar de 40 caracteres, ni el beneficiario o la institución de 80.');
            return { tipo, nombre, numero, beneficiario, institucion };
          };
          const actuales = leerCuentas(await cargarAjustesCliente(nid));
          let nuevas: CuentaPago[];
          if (alcance === null) {
            const sucs = new Set((await filas('SELECT id FROM sucursales WHERE negocio_id = ?', [nid])).map((s) => Number(s['id'])));
            nuevas = crudas.map((c, i) => {
              const para: CuentaPago['para'] = c['para'] === 'todas' ? 'todas' : (Array.isArray(c['para']) ? (c['para'] as unknown[]).map(Number).filter((n) => sucs.has(n)) : []);
              if (para !== 'todas' && para.length === 0) throw fallo(`${String(c['nombre'] ?? '').trim() || `La cuenta ${i + 1}`}: elige dónde se muestra.`);
              const id = typeof c['id'] === 'string' && /^[\w-]{1,24}$/.test(c['id']) ? c['id'] : Math.random().toString(36).slice(2, 10);
              return { id, ...validar(c, i), para, activa: c['activa'] !== false };
            });
          } else {
            // Un gerente solo corrige los datos de las cuentas que se le asignaron: no agrega, no quita ni cambia dónde se muestran
            const mias = (c: CuentaPago): boolean => c.para !== 'todas' && c.para.includes(Math.trunc(alcance));
            nuevas = actuales.map((act) => {
              const c = mias(act) ? crudas.find((x) => x['id'] === act.id) : undefined;
              return c ? { ...act, ...validar(c, 0), activa: c['activa'] !== false } : act;
            });
          }
          await guardar('cliente_cuentas', JSON.stringify(nuevas));
          req.resumenBitacora = 'Cambió las cuentas de transferencia';
          return estado();
        }
        case 'transferencia': {
          const suf = await sufijo();
          const activo = noVacio(d['activo']);
          if (activo && alcance !== null && !(nivelCliente(await cargarAjustesCliente(nid), null).transferencia ?? false)) {
            throw fallo('El pago por transferencia no está activado en toda la empresa. Pídele al dueño que lo active para poder activarlo aquí.', 403);
          }
          await guardar(`cliente_transferencia${suf}`, activo ? '1' : '0');
          return estado();
        }
        default:
          throw fallo('Acción no reconocida.');
      }
    },
  });
}
