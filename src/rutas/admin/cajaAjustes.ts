/**
 * Ajustes de caja (roles admin y gerente): turnos y corte, modo de caja y cajas con nombre.
 *
 *   GET  /admin/caja → { defecto, puede_general, general, efectivo_general, sucursales: [{id, nombre, propio, efectivo, cajas}] }
 *   POST { accion: 'caja_cfg', destinos: ['general'|<sucursal_id>…], cfg }   misma configuración a cada destino marcado
 *        { accion: 'caja_cfg_quitar', destinos }                             quita los valores propios
 *        (con todas: true y 'general' en destinos, también se quitan los valores propios de cada sucursal)
 *        { accion: 'caja_crear', sucursal_id, nombre } · { accion: 'caja_renombrar', id, nombre } · { accion: 'caja_activa', id, activa }
 *        { accion: 'terminal_crear', sucursal_id, nombre, proveedor?, tipo?('manual'|'conectada'), mp_terminal_id?, caja_id?, usuario_id? } · { accion: 'terminal_editar', id, nombre, proveedor?, tipo?, caja_id?, usuario_id?, activa }
 * El dueño cambia la empresa y cualquier sucursal; el gerente solo la suya.
 */
import type { FastifyInstance } from 'fastify';
import { cuerpoJson, exigirMetodo, requerirGestion } from '../../auth.js';
import { CAJA_DEFECTO, diffCaja, efectivaCaja, excesosCaja, limpiarComision, nivelesCaja, topeCaja, validarCaja } from '../../cajaCfg.js';
import { ErrorHttp, fallo } from '../../errores.js';
import { contexto } from '../../ordenes.js';
import { esPas, leerMp, NOMBRE_PAS } from '../../mercadoPago.js';
import { entero } from '../../util.js';

async function estado(c: ReturnType<typeof contexto>, alcance: number | null) {
  const niv = await nivelesCaja(c.nid);
  const sucs = await c.filas(`SELECT id, nombre FROM sucursales WHERE negocio_id = ? AND activa = 1${alcance !== null ? ' AND id = ?' : ''} ORDER BY orden, id`, alcance !== null ? [c.nid, alcance] : [c.nid]);
  const cajas = await c.filas('SELECT id, sucursal_id, nombre, activa FROM caja_cajas WHERE negocio_id = ? ORDER BY orden, id', [c.nid]);
  const terms = await c.filas('SELECT id, sucursal_id, nombre, proveedor, tipo, pasarela, mp_terminal_id, predeterminada, caja_id, usuario_id, activa FROM caja_terminales WHERE negocio_id = ? ORDER BY orden, id', [c.nid]);
  const cobradores = (await c.filas("SELECT id, nombre, rol, sucursal_id FROM usuarios WHERE negocio_id = ? AND activo = 1 AND rol IN ('caja','mesero','gerente','admin') ORDER BY nombre", [c.nid])).map((u) => ({ id: Number(u['id']), nombre: String(u['nombre']), rol: String(u['rol']) }));
  const abiertos = await c.filas("SELECT sucursal_id, COUNT(*) AS n FROM caja_turnos WHERE negocio_id = ? AND estado = 'abierto' GROUP BY sucursal_id", [c.nid]);
  const proveedores = (await c.filas('SELECT id, nombre, comision_fija, comision_pct FROM caja_proveedores WHERE negocio_id = ? ORDER BY nombre', [c.nid])).map((x) => ({ id: Number(x['id']), nombre: String(x['nombre']), comision: x['comision_fija'] === null || x['comision_pct'] === null ? null : { activa: true, fija: Number(x['comision_fija']), pct: Number(x['comision_pct']) } }));
  return {
    proveedores,
    defecto: CAJA_DEFECTO,
    cobradores,
    puede_general: alcance === null,
    general: niv.general,
    efectivo_general: efectivaCaja({ general: niv.general, sucursales: new Map() }, 0),
    sucursales: sucs.map((s) => {
      const id = Number(s['id']);
      return {
        id, nombre: String(s['nombre']), propio: niv.sucursales.get(id) ?? null, efectivo: efectivaCaja(niv, id),
        tope: alcance === null ? null : topeCaja(efectivaCaja({ general: niv.general, sucursales: new Map() }, 0), niv.sucursales.get(id) ?? {}),
        cajas: cajas.filter((x) => Number(x['sucursal_id']) === id).map((x) => ({ id: Number(x['id']), nombre: String(x['nombre']), activa: Boolean(Number(x['activa'])) })),
        terminales: terms.filter((x) => Number(x['sucursal_id']) === id).map((x) => ({ id: Number(x['id']), nombre: String(x['nombre']), proveedor: x['proveedor'] === null ? '' : String(x['proveedor']), tipo: String(x['tipo']), pasarela: esPas(x['pasarela']) ? x['pasarela'] : String(x['tipo']) === 'conectada' ? 'mercadopago' : null, mp_terminal_id: x['mp_terminal_id'] === null ? '' : String(x['mp_terminal_id']), predeterminada: Number(x['predeterminada']) === 1, caja_id: x['caja_id'] === null ? null : Number(x['caja_id']), usuario_id: x['usuario_id'] === null ? null : Number(x['usuario_id']), activa: Boolean(Number(x['activa'])) })),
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
          if (accion === 'caja_cfg' && alcance !== null) {
            const niv = await nivelesCaja(c.nid);
            const propio = niv.sucursales.get(alcance) ?? {};
            const fuera = excesosCaja(cfg, topeCaja(efectivaCaja({ general: niv.general, sucursales: new Map() }, 0), propio), propio);
            if (fuera.length) throw new ErrorHttp(403, 'validacion', `No está activado para toda la empresa: ${fuera.join(', ')}. Pídele al administrador que lo active para poder activarlo aquí.`);
          }
          if (accion === 'caja_cfg' && d === 'general') await c.ejecutar('INSERT INTO ajustes (negocio_id, clave, valor) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor)', [c.nid, clave, JSON.stringify(cfg)]);
          else if (accion === 'caja_cfg') {
            // Una sucursal guarda solo lo que cambia respecto a la empresa: así lo que decida el dueño en lo general sigue llegando, y lo que ella cambió se respeta
            const niv2 = await nivelesCaja(c.nid);
            const base = destinos.includes('general') ? cfg : efectivaCaja({ general: niv2.general, sucursales: new Map() }, 0);
            const dif = diffCaja(cfg, base);
            if (Object.keys(dif).length === 0) await c.ejecutar('DELETE FROM ajustes WHERE negocio_id = ? AND clave = ?', [c.nid, clave]);
            else await c.ejecutar('INSERT INTO ajustes (negocio_id, clave, valor) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor)', [c.nid, clave, JSON.stringify(dif)]);
          }
          else await c.ejecutar('DELETE FROM ajustes WHERE negocio_id = ? AND clave = ?', [c.nid, clave]);
        }
        // Guardar lo general NO borra lo que cada sucursal decidió por su cuenta (para quitarlo está «Quitar los propios»)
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

      if (accion === 'terminal_crear' || accion === 'terminal_editar') {
        const crear = accion === 'terminal_crear';
        let sid: number;
        let id = 0;
        if (crear) sid = entero(datos['sucursal_id']);
        else {
          const f = (await c.filas('SELECT id, sucursal_id FROM caja_terminales WHERE id = ? AND negocio_id = ?', [entero(datos['id']), c.nid]))[0];
          if (!f) throw new ErrorHttp(404, 'validacion', 'Esa terminal no existe.');
          sid = Number(f['sucursal_id']); id = Number(f['id']);
        }
        await sucOk(sid);
        const nombre = String(datos['nombre'] ?? '').trim().slice(0, 40);
        if (nombre === '') throw fallo('Escribe el nombre de la terminal (por ejemplo: Terminal 1).');
        if ((await c.filas('SELECT id FROM caja_terminales WHERE negocio_id = ? AND sucursal_id = ? AND nombre = ? AND id <> ?', [c.nid, sid, nombre, id])).length > 0) throw fallo('Ya hay una terminal con ese nombre en esa sucursal.');
        const proveedor = String(datos['proveedor'] ?? '').trim().slice(0, 30) || null;
        const tipo = String(datos['tipo'] ?? 'manual');
        if (tipo !== 'manual' && tipo !== 'conectada') throw fallo('Elige el tipo de terminal.');
        let mpTerminal: string | null = null;
        let pasarela: string | null = null;
        if (tipo === 'conectada') {
          const pedida = datos['pasarela'] ?? 'mercadopago';
          if (!esPas(pedida)) throw fallo('Elige el proveedor de la terminal conectada.');
          pasarela = pedida;
          if ((await leerMp(c.nid, pedida)).modo === 'apagado') throw fallo(`Para usar una terminal de ${NOMBRE_PAS[pedida]}, activa primero ese proveedor (Proveedores de terminales: modo simulación, prueba o producción) y guarda.`);
          mpTerminal = String(datos['mp_terminal_id'] ?? '').trim().slice(0, 80);
          if (mpTerminal === '' || /\s/.test(mpTerminal)) throw fallo(pedida === 'clip' ? 'Escribe el número de serie de la terminal Clip (sin espacios).' : pedida === 'stripe' ? 'Escribe el ID del lector de Stripe (empieza con tmr_). Usa «Buscar mis terminales» para verlo.' : 'Escribe el identificador de la terminal en Mercado Pago (por ejemplo NEWLAND_N950__N950NCB801293324). Usa «Buscar mis terminales» para verlo.');
          if ((await c.filas('SELECT id FROM caja_terminales WHERE negocio_id = ? AND pasarela = ? AND mp_terminal_id = ? AND id <> ?', [c.nid, pedida, mpTerminal, id])).length > 0) throw fallo(`Ese identificador de ${NOMBRE_PAS[pedida]} ya está asignado a otra terminal.`);
        }
        const predet = datos['predeterminada'] === true;
        const cajaId = Number(datos['caja_id'] ?? 0) || null;
        const usuarioId = Number(datos['usuario_id'] ?? 0) || null;
        if (cajaId !== null && (await c.filas('SELECT id FROM caja_cajas WHERE id = ? AND negocio_id = ? AND sucursal_id = ?', [cajaId, c.nid, sid])).length === 0) throw fallo('Esa caja no es de esta sucursal.');
        if (usuarioId !== null && (await c.filas('SELECT id FROM usuarios WHERE id = ? AND negocio_id = ?', [usuarioId, c.nid])).length === 0) throw fallo('Ese usuario no existe.');
        if (cajaId !== null && usuarioId !== null) throw fallo('Asígnala a una caja o a una persona, no a las dos.');
        if (crear) {
          const n = Number((await c.filas('SELECT COUNT(*) AS n FROM caja_terminales WHERE negocio_id = ? AND sucursal_id = ?', [c.nid, sid]))[0]?.['n'] ?? 0);
          const ins = await c.ejecutar('INSERT INTO caja_terminales (negocio_id, sucursal_id, nombre, proveedor, tipo, pasarela, mp_terminal_id, predeterminada, caja_id, usuario_id, orden) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [c.nid, sid, nombre, proveedor, tipo, pasarela, mpTerminal, predet ? 1 : 0, cajaId, usuarioId, n]);
          id = ins.insertId;
        } else {
          await c.ejecutar('UPDATE caja_terminales SET nombre = ?, proveedor = ?, tipo = ?, pasarela = ?, mp_terminal_id = ?, predeterminada = ?, caja_id = ?, usuario_id = ?, activa = ? WHERE id = ?', [nombre, proveedor, tipo, pasarela, mpTerminal, predet ? 1 : 0, cajaId, usuarioId, datos['activa'] === false ? 0 : 1, id]);
        }
        if (predet) await c.ejecutar('UPDATE caja_terminales SET predeterminada = 0 WHERE negocio_id = ? AND sucursal_id = ? AND id <> ?', [c.nid, sid, id]);   // solo una por sucursal
        return { ok: true, caja: await estado(c, alcance) };
      }

      if (accion === 'proveedor_crear' || accion === 'proveedor_editar' || accion === 'proveedor_borrar') {
        if (alcance !== null) throw new ErrorHttp(403, 'validacion', 'Solo el dueño puede cambiar los proveedores de terminales.');
        const id = accion === 'proveedor_crear' ? 0 : entero(datos['id']);
        let anterior: string | null = null;
        if (id > 0) {
          const f = (await c.filas('SELECT nombre FROM caja_proveedores WHERE id = ? AND negocio_id = ?', [id, c.nid]))[0];
          if (!f) throw new ErrorHttp(404, 'validacion', 'Ese proveedor no existe.');
          anterior = String(f['nombre']);
        }
        if (accion === 'proveedor_borrar') {
          await c.ejecutar('UPDATE caja_terminales SET proveedor = NULL WHERE negocio_id = ? AND proveedor = ?', [c.nid, anterior]);
          await c.ejecutar('DELETE FROM caja_proveedores WHERE id = ? AND negocio_id = ?', [id, c.nid]);
          return { ok: true, caja: await estado(c, alcance) };
        }
        const nombre = String(datos['nombre'] ?? '').trim().slice(0, 30);
        if (nombre === '') throw fallo('Escribe el nombre del proveedor (por ejemplo: Clip).');
        if ((await c.filas('SELECT id FROM caja_proveedores WHERE negocio_id = ? AND nombre = ? AND id <> ?', [c.nid, nombre, id])).length > 0) throw fallo('Ya hay un proveedor con ese nombre.');
        const com = datos['comision'] === null || datos['comision'] === undefined ? null : limpiarComision(datos['comision']);
        if (datos['comision'] !== null && datos['comision'] !== undefined && com === null) throw fallo('La comisión no es válida: el monto fijo va de 0 a 1000 y el porcentaje de 0 a 30.');
        if (accion === 'proveedor_crear') await c.ejecutar('INSERT INTO caja_proveedores (negocio_id, nombre, comision_fija, comision_pct) VALUES (?, ?, ?, ?)', [c.nid, nombre, com ? com.fija : null, com ? com.pct : null]);
        else {
          await c.ejecutar('UPDATE caja_proveedores SET nombre = ?, comision_fija = ?, comision_pct = ? WHERE id = ? AND negocio_id = ?', [nombre, com ? com.fija : null, com ? com.pct : null, id, c.nid]);
          if (anterior !== null && anterior !== nombre) await c.ejecutar('UPDATE caja_terminales SET proveedor = ? WHERE negocio_id = ? AND proveedor = ?', [nombre, c.nid, anterior]);   // las terminales siguen ligadas al renombrarlo
        }
        return { ok: true, caja: await estado(c, alcance) };
      }

      throw fallo('Acción desconocida.');
    },
  });
}
