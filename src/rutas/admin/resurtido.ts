/**
 * Cocina y equipo: preparar y pedir resurtido desde Cocina (módulo de inventario encendido + interruptor «inv_cocina»).
 *   GET  /admin/resurtido/estado                  → qué ve esta persona en Cocina: { activo, preparar, resurtir, jornada }
 *   GET  /admin/resurtido?sucursal=ID             → insumos con existencia y aviso abierto (permiso «Pedir resurtido»)
 *   POST /admin/resurtido { accion: 'avisar', sucursal_id, avisos: [{ insumo_id, nivel: 'poco'|'agotado' }] }
 *   GET  /admin/resurtido/equipo                  → interruptor y quién tiene cada permiso (administrador y gerente)
 *   POST /admin/resurtido/equipo { activo?, asignaciones: { clave: [ids] } }   (el interruptor solo lo cambia el administrador)
 * Los avisos llegan a «Por comprar» y se cierran solos cuando el insumo entra en una compra recibida.
 */
import type { FastifyInstance } from 'fastify';
import { cuerpoJson, exigirMetodo, requerirGestion, requerirRol } from '../../auth.js';
import { ejecutar, fila, filas, transaccion } from '../../db.js';
import { ErrorHttp, fallo } from '../../errores.js';
import { ENTREGADAS_DEFECTO, permisosDe, requerirPermiso } from '../../permisos.js';
import { pantallasActivas } from '../cocinaExtra.js';
import { entero } from '../../util.js';
import { recetasEncendidas } from '../../recetario.js';
import { ajuste, redondo } from './inventario.js';
import { causaActiva, contarPendientes, exigirAlCerrar } from '../../agotados.js';

/** Permisos que se reparten desde Inventario → Ajustes. */
export const PERMISOS_ENTREGADAS = ['entregadas_ver', 'entregadas_reabrir'] as const;
export const PERMISOS_COCINA = ['produccion_registrar', 'resurtido_pedir', 'agotados_indicar', 'mermas_registrar'] as const;

/** ¿Mermas está encendido (inventario activo + interruptor «inv_mermas»)? */
export async function mermasActivas(nid: number): Promise<boolean> {
  return (await ajuste(nid, 'inventario_activo')) === '1' && (await ajuste(nid, 'inv_mermas')) === '1';
}

export async function cocinaInvActiva(nid: number): Promise<boolean> {
  return (await ajuste(nid, 'inventario_activo')) === '1' && (await ajuste(nid, 'inv_cocina')) === '1';
}

/** Cierra los avisos abiertos de estos insumos en la sucursal (porque llegaron en una compra). */
export async function cerrarAvisos(nid: number, sid: number, insumos: number[]): Promise<void> {
  if (!insumos.length) return;
  await ejecutar(`UPDATE inv_avisos SET estado = 'atendido', cerrado_en = NOW() WHERE negocio_id = ? AND sucursal_id = ? AND estado = 'abierto' AND insumo_id IN (${insumos.map(() => '?').join(',')})`, [nid, sid, ...insumos]);
}

async function rolesAsignados(nid: number): Promise<Record<string, string[]>> {
  const base: Record<string, string[]> = { produccion_registrar: [], resurtido_pedir: [], agotados_indicar: [], mermas_registrar: [] };
  try { const m = JSON.parse((await ajuste(nid, 'inv_cocina_roles')) ?? '{}') as Record<string, string[]>; for (const k of Object.keys(base)) if (Array.isArray(m[k])) base[k] = m[k].map(String); } catch { /* sin puestos asignados */ }
  return base;
}

export async function rutasAdminResurtido(app: FastifyInstance): Promise<void> {
  const sucursalDe = async (nid: number, alcance: number | null, pedida: unknown, actual?: number): Promise<number> => {
    const id = alcance ?? (entero(pedida) || (actual ?? 0));
    const s = await fila('SELECT id FROM sucursales WHERE id = ? AND negocio_id = ?', [id, nid]);
    if (!s) throw new ErrorHttp(404, 'validacion', 'Esa sucursal no existe.');
    return id;
  };

  app.get('/admin/resurtido/estado', async (req) => {
    const u = await requerirRol(req);
    const nid = req.negocio.id;
    const activo = await cocinaInvActiva(nid);
    const gestion = u.rol === 'admin' || u.rol === 'gerente';
    const p = await permisosDe(u.id);
    const agotados = gestion || p.includes('agotados_indicar');
    const pant = await pantallasActivas(nid);
    const sid = u.sucursalActiva ?? req.sucursalId ?? 0;
    return {
      ok: true, activo, gestion,
      preparar: activo && (await recetasEncendidas({ ejecutar, filas, nid, sid: 0 })) && (gestion || p.includes('produccion_registrar')),
      mermas: (await mermasActivas(nid)) && (gestion || p.includes('mermas_registrar')),
      resurtir: activo && (gestion || p.includes('resurtido_pedir')),
      jornada: activo && (gestion || p.includes('jornada') || p.includes('inventario_conteo')),
      agotados, causa: await causaActiva(nid), agotados_pendientes: agotados && sid ? await contarPendientes(nid, sid) : 0,
      pendiente: pant.pendiente && (gestion || u.rol === 'taquero'),
      entregadas: pant.entregadas && (gestion || p.includes('entregadas_ver')),
      reabrir: gestion || p.includes('entregadas_reabrir'),
    };
  });

  app.get('/admin/resurtido', async (req) => {
    const yo = await requerirPermiso(req, 'resurtido_pedir');
    const nid = req.negocio.id;
    if (!(await cocinaInvActiva(nid))) throw new ErrorHttp(403, 'modulo_apagado', 'Esta función no está activada.');
    const sid = await sucursalDe(nid, yo.alcance, (req.query as Record<string, unknown>)['sucursal'], req.sucursalId);
    const r = await filas(
      `SELECT i.id, i.nombre, i.categoria, i.unidad, i.minimo, COALESCE(e.cantidad, 0) AS existencia,
              a.nivel AS aviso, a.creado_en AS aviso_en, a.motivo AS aviso_motivo, ua.nombre AS aviso_por
         FROM inv_insumos i
         LEFT JOIN inv_existencias e ON e.insumo_id = i.id AND e.sucursal_id = ?
         LEFT JOIN inv_avisos a ON a.insumo_id = i.id AND a.sucursal_id = ? AND a.estado = 'abierto'
         LEFT JOIN usuarios ua ON ua.id = a.usuario_id
        WHERE i.negocio_id = ? AND i.activo = 1 AND i.preparacion = 0 AND (i.sucursal_id IS NULL OR i.sucursal_id = ?)
          AND NOT EXISTS (SELECT 1 FROM inv_insumo_off o WHERE o.insumo_id = i.id AND o.sucursal_id = ?)
        ORDER BY i.nombre`,
      [sid, sid, nid, sid, sid],
    );
    return {
      ok: true, sucursal_id: sid,
      insumos: r.map((x) => {
        const existencia = redondo(Number(x['existencia']), 3); const minimo = Number(x['minimo']);
        return { id: Number(x['id']), nombre: x['nombre'], categoria: x['categoria'] ?? null, unidad: x['unidad'], existencia, minimo, bajo: minimo > 0 && existencia <= minimo, aviso: x['aviso'] ?? null, aviso_por: x['aviso_por'] ?? null, aviso_motivo: x['aviso_motivo'] ?? null, aviso_en: x['aviso_en'] ?? null };
      }),
    };
  });

  app.post('/admin/resurtido', async (req, reply) => {
    exigirMetodo(req, 'POST');
    const yo = await requerirPermiso(req, 'resurtido_pedir');
    const nid = req.negocio.id;
    if (!(await cocinaInvActiva(nid))) throw new ErrorHttp(403, 'modulo_apagado', 'Esta función no está activada.');
    const d = cuerpoJson(req);
    if (String(d['accion'] ?? '') !== 'avisar') throw fallo('Acción no reconocida.');
    const sid = await sucursalDe(nid, yo.alcance, d['sucursal_id'], req.sucursalId);
    const avisos = (Array.isArray(d['avisos']) ? (d['avisos'] as Record<string, unknown>[]) : []).slice(0, 200)
      .map((a) => ({ insumo: entero(a['insumo_id']), nivel: a['nivel'] === 'agotado' ? 'agotado' : 'poco' }))
      .filter((a) => a.insumo > 0);
    if (!avisos.length) throw fallo('Marca al menos un insumo.');
    await transaccion(async (tx) => {
      for (const a of avisos) {
        const ok = await tx.filas('SELECT id FROM inv_insumos WHERE id = ? AND negocio_id = ?', [a.insumo, nid]);
        if (!ok.length) continue;
        const ab = (await tx.filas("SELECT id, nivel FROM inv_avisos WHERE negocio_id = ? AND sucursal_id = ? AND insumo_id = ? AND estado = 'abierto'", [nid, sid, a.insumo]))[0];
        if (ab) await tx.ejecutar('UPDATE inv_avisos SET nivel = ?, usuario_id = ?, creado_en = NOW() WHERE id = ?', [a.nivel === 'agotado' || String(ab['nivel']) === 'agotado' ? 'agotado' : 'poco', yo.id, Number(ab['id'])]);
        else await tx.ejecutar("INSERT INTO inv_avisos (negocio_id, sucursal_id, insumo_id, nivel, usuario_id, estado) VALUES (?, ?, ?, ?, ?, 'abierto')", [nid, sid, a.insumo, a.nivel, yo.id]);
      }
    });
    req.resumenBitacora = `Avisó que hace falta resurtir ${avisos.length} insumo(s)`;
    reply.code(201);
    return { ok: true, avisos: avisos.length };
  });

  /** Equipo de la sucursal (o de toda la empresa para el administrador): quién puede preparar y quién pedir resurtido. */
  const equipo = async (nid: number, alcance: number | null, claves: readonly string[] = PERMISOS_COCINA) => {
    const us = await filas(
      `SELECT u.id, u.nombre, u.rol, s.nombre AS sucursal FROM usuarios u LEFT JOIN sucursales s ON s.id = u.sucursal_id
        WHERE u.negocio_id = ? AND u.activo = 1 AND u.rol IN ('taquero','caja','mesero')${alcance !== null ? ' AND u.sucursal_id = ?' : ''} ORDER BY u.nombre`,
      alcance !== null ? [nid, alcance] : [nid],
    );
    const ids = us.map((u) => Number(u['id']));
    const asig = ids.length ? await filas(`SELECT usuario_id, permiso FROM usuario_permisos WHERE permiso IN (${claves.map((c) => `'${c}'`).join(',')}) AND usuario_id IN (${ids.map(() => '?').join(',')})`, ids) : [];
    return { us, asig };
  };

  app.get('/admin/resurtido/equipo', async (req) => {
    const yo = await requerirGestion(req);
    const nid = req.negocio.id;
    const { us, asig } = await equipo(nid, yo.alcance);
    const NOMBRE_ROL: Record<string, string> = { taquero: 'Cocina', caja: 'Caja', mesero: 'Mesero' };
    return {
      ok: true, activo: await cocinaInvActiva(nid), mermas: await mermasActivas(nid), roles: [{ id: 'taquero', nombre: 'Cocina' }, { id: 'caja', nombre: 'Caja' }, { id: 'mesero', nombre: 'Meseros' }],
      asignados_roles: await rolesAsignados(nid), exigir_agotados: await exigirAlCerrar(nid), interruptor_global: (await ajuste(nid, 'inventario_activo')) === '1', puede_activar: yo.alcance === null,
      usuarios: us.map((u) => ({ id: Number(u['id']), rol_id: String(u['rol']), nombre: u['nombre'], rol: NOMBRE_ROL[String(u['rol'])] ?? String(u['rol']), sucursal: u['sucursal'] ?? null })),
      asignados: Object.fromEntries(PERMISOS_COCINA.map((c) => [c, asig.filter((a) => String(a['permiso']) === c).map((a) => Number(a['usuario_id']))])),
    };
  });

  app.post('/admin/resurtido/equipo', async (req) => {
    exigirMetodo(req, 'POST');
    const yo = await requerirGestion(req);
    const nid = req.negocio.id;
    const d = cuerpoJson(req);
    if (d['activo'] !== undefined) {
      if (yo.alcance !== null) throw new ErrorHttp(403, 'sin_permiso', 'Solo el administrador de la empresa enciende o apaga esta función.');
      await ejecutar("INSERT INTO ajustes (negocio_id, clave, valor) VALUES (?, 'inv_cocina', ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor)", [nid, d['activo'] === true ? '1' : '0']);
    }
    if (d['mermas'] !== undefined) {
      if (yo.alcance !== null) throw new ErrorHttp(403, 'sin_permiso', 'Solo el administrador de la empresa enciende o apaga Mermas.');
      await ejecutar("INSERT INTO ajustes (negocio_id, clave, valor) VALUES (?, 'inv_mermas', ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor)", [nid, d['mermas'] === true ? '1' : '0']);
      req.resumenBitacora = d['mermas'] === true ? 'Activó Mermas' : 'Desactivó Mermas';
    }
    if (d['exigir_agotados'] !== undefined) {
      if (yo.alcance !== null) throw new ErrorHttp(403, 'sin_permiso', 'Solo el administrador de la empresa cambia esta regla.');
      await ejecutar("INSERT INTO ajustes (negocio_id, clave, valor) VALUES (?, 'inv_agotados_exigir', ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor)", [nid, d['exigir_agotados'] === true ? '1' : '0']);
    }
    if (d['asignaciones_roles'] && yo.alcance !== null) throw new ErrorHttp(403, 'sin_permiso', 'Solo el administrador de la empresa asigna por puesto.');
    if (d['asignaciones_roles'] && typeof d['asignaciones_roles'] === 'object') {
      const m: Record<string, string[]> = {};
      for (const clave of PERMISOS_COCINA) { const l = (d['asignaciones_roles'] as Record<string, unknown>)[clave]; m[clave] = Array.isArray(l) ? l.map(String).filter((x) => ['taquero', 'caja', 'mesero'].includes(x)) : []; }
      await ejecutar("INSERT INTO ajustes (negocio_id, clave, valor) VALUES (?, 'inv_cocina_roles', ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor)", [nid, JSON.stringify(m)]);
      req.resumenBitacora = 'Cambió qué puestos pueden preparar y pedir resurtido desde Cocina';
    }
    const asign = d['asignaciones'];
    if (asign && typeof asign === 'object') {
      const { us } = await equipo(nid, yo.alcance);
      const validos = new Set(us.map((u) => Number(u['id'])));
      await transaccion(async (tx) => {
        for (const clave of PERMISOS_COCINA) {
          const lista = (asign as Record<string, unknown>)[clave];
          if (!Array.isArray(lista)) continue;
          const quiere = new Set(lista.map(entero).filter((id) => validos.has(id)));
          for (const id of validos) {
            await tx.ejecutar('DELETE FROM usuario_permisos WHERE usuario_id = ? AND permiso = ?', [id, clave]);
            if (quiere.has(id)) await tx.ejecutar('INSERT INTO usuario_permisos (usuario_id, permiso) VALUES (?, ?)', [id, clave]);
          }
        }
      });
      req.resumenBitacora = 'Cambió quién puede preparar y pedir resurtido desde Cocina';
    }
    return { ok: true };
  });

  /** Pedidos entregados: quién los ve y quién los reabre (se configura en Ajustes de Tomar pedidos). */
  const NOMBRE_ROL: Record<string, string> = { taquero: 'Cocina', caja: 'Caja', mesero: 'Mesero' };
  app.get('/admin/entregadas/equipo', async (req) => {
    const yo = await requerirGestion(req);
    const nid = req.negocio.id;
    const { us, asig } = await equipo(nid, yo.alcance, PERMISOS_ENTREGADAS);
    let roles: Record<string, string[]> = { ...ENTREGADAS_DEFECTO };
    try { const m = JSON.parse((await ajuste(nid, 'entregadas_roles')) ?? '{}') as Record<string, string[]>; for (const k of PERMISOS_ENTREGADAS) if (Array.isArray(m[k])) roles[k] = m[k].map(String); } catch { roles = { ...ENTREGADAS_DEFECTO }; }
    return {
      ok: true, roles: [{ id: 'taquero', nombre: 'Cocina' }, { id: 'caja', nombre: 'Caja' }, { id: 'mesero', nombre: 'Meseros' }],
      asignados_roles: roles, puede_activar: yo.alcance === null,
      usuarios: us.map((u) => ({ id: Number(u['id']), rol_id: String(u['rol']), nombre: u['nombre'], rol: NOMBRE_ROL[String(u['rol'])] ?? String(u['rol']), sucursal: u['sucursal'] ?? null })),
      asignados: Object.fromEntries(PERMISOS_ENTREGADAS.map((c) => [c, asig.filter((a) => String(a['permiso']) === c).map((a) => Number(a['usuario_id']))])),
    };
  });

  app.post('/admin/entregadas/equipo', async (req) => {
    exigirMetodo(req, 'POST');
    const yo = await requerirGestion(req);
    const nid = req.negocio.id;
    const d = cuerpoJson(req);
    if (d['asignaciones_roles'] && yo.alcance !== null) throw new ErrorHttp(403, 'sin_permiso', 'Solo el administrador de la empresa asigna por puesto.');
    if (d['asignaciones_roles'] && typeof d['asignaciones_roles'] === 'object') {
      const m: Record<string, string[]> = {};
      for (const clave of PERMISOS_ENTREGADAS) { const l = (d['asignaciones_roles'] as Record<string, unknown>)[clave]; m[clave] = Array.isArray(l) ? l.map(String).filter((x) => ['taquero', 'caja', 'mesero'].includes(x)) : []; }
      await ejecutar("INSERT INTO ajustes (negocio_id, clave, valor) VALUES (?, 'entregadas_roles', ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor)", [nid, JSON.stringify(m)]);
      req.resumenBitacora = 'Cambió qué puestos ven y reabren pedidos entregados';
    }
    const asign = d['asignaciones'];
    if (asign && typeof asign === 'object') {
      const { us } = await equipo(nid, yo.alcance, PERMISOS_ENTREGADAS);
      const validos = new Set(us.map((u) => Number(u['id'])));
      await transaccion(async (tx) => {
        for (const clave of PERMISOS_ENTREGADAS) {
          const lista = (asign as Record<string, unknown>)[clave];
          if (!Array.isArray(lista)) continue;
          const quiere = new Set(lista.map(entero).filter((id) => validos.has(id)));
          for (const id of validos) {
            await tx.ejecutar('DELETE FROM usuario_permisos WHERE usuario_id = ? AND permiso = ?', [id, clave]);
            if (quiere.has(id)) await tx.ejecutar('INSERT INTO usuario_permisos (usuario_id, permiso) VALUES (?, ?)', [id, clave]);
          }
        }
      });
      req.resumenBitacora = 'Cambió quién ve y reabre pedidos entregados';
    }
    return { ok: true };
  });
}
