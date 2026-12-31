/**
 * Pantallas extra de Cocina:
 *   GET  /cocina/pendiente?parrilla=ID   → total por platillo de lo que falta preparar en las órdenes abiertas (todo el personal)
 *   GET  /cocina/entregadas?q=           → últimas órdenes entregadas (para reabrir con prioridad, que ya hace POST /cocina «reabrir_entregada»)
 *   GET  /admin/cocina/velocidad?periodo=hoy|7|30[&sucursal=ID]   → qué tan rápido sale cada orden contra la meta (administrador y gerente)
 *   POST /admin/cocina/velocidad { meta_min }                      → cambia la meta en minutos
 */
import type { FastifyInstance } from 'fastify';
import { cuerpoJson, exigirMetodo, requerirGestion, requerirRol } from '../auth.js';
import { ejecutar, filas } from '../db.js';
import { fallo } from '../errores.js';
import { contexto } from '../ordenes.js';
import { entero } from '../util.js';
import { ajuste } from './admin/inventario.js';
import { permisosDe, requerirPermiso } from '../permisos.js';
import { parrillaDeRenglon, parrillasActivas, parrillasDe } from './admin/parrillas.js';

const META_DEFECTO = 12;
/** Interruptores (apagados por defecto): «Pendiente por preparar» en Cocina y «Entregadas». */
export const pantallasActivas = async (nid: number): Promise<{ pendiente: boolean; entregadas: boolean }> => ({
  pendiente: (await ajuste(nid, 'pendiente_activo')) === '1', entregadas: (await ajuste(nid, 'entregadas_activo')) === '1',
});
const apagada = (): never => { throw fallo('Esta pantalla no está activada.', 403); };
const metaDe = async (nid: number): Promise<number> => { const v = Number(await ajuste(nid, 'cocina_meta_min')); return v >= 1 && v <= 180 ? v : META_DEFECTO; };

export const INTERFACES_PEDIDOS = ['clasica', 'mosaico', 'panel'];
/** Interfaz elegida para levantar pedidos (la clásica si el dueño no ha elegido otra). */
export async function interfazPedidos(nid: number): Promise<string> {
  const r = await filas("SELECT valor FROM ajustes WHERE negocio_id = ? AND clave = 'interfaz_pedidos'", [nid]);
  const v = String(r[0]?.['valor'] ?? '');
  return INTERFACES_PEDIDOS.includes(v) ? v : 'clasica';
}

export const INTERFACES_COCINA = ['clasica', 'tablero', 'tickets'];
/** Interfaz por defecto de la pantalla de Cocina (la clásica de carriles si el dueño no elige otra). Cada dispositivo puede cambiarla en su pantalla. */
export async function interfazCocina(nid: number): Promise<string> {
  const v = String((await ajuste(nid, 'interfaz_cocina')) ?? '');
  return INTERFACES_COCINA.includes(v) ? v : 'clasica';
}

/** La pantalla del cliente usa siempre la interfaz «app» (ya no se elige otra). */
export async function interfazCliente(_nid: number): Promise<{ interfaz: string; igual: boolean; efectiva: string }> {
  return { interfaz: 'app', igual: false, efectiva: 'app' };
}

export async function rutasCocinaExtra(app: FastifyInstance): Promise<void> {
  app.get('/cocina/pendiente', async (req) => {
    await requerirRol(req, 'taquero', 'admin', 'gerente');
    const c = contexto(req);
    if (!(await pantallasActivas(c.nid)).pendiente) apagada();
    const q = req.query as Record<string, unknown>;
    const rows = await c.filas(
      `SELECT i.producto_id, i.nombre_producto, i.categoria, i.cantidad, i.orden_id, o.modalidad
         FROM orden_items i JOIN ordenes o ON o.id = i.orden_id
        WHERE o.negocio_id = ? AND o.sucursal_id = ? AND o.estado IN ('nueva','preparando') AND i.estado <> 'listo' AND o.creado_en >= NOW() - INTERVAL 1 DAY
          AND NOT (o.estado = 'nueva' AND o.hora_prometida IS NOT NULL AND o.activada_en IS NULL)`, [c.nid, c.sid],
    );
    const on = await parrillasActivas(c.nid, c.sid);
    const parrillas = on ? await parrillasDe(c.nid) : [];
    const filtro = on ? entero(q['parrilla']) : 0;
    const por = new Map<string, { producto_id: number | null; nombre: string; categoria: string; parrilla: string; cantidad: number; ordenes: Set<number> }>();
    for (const r of rows) {
      const pid = r['producto_id'] === null ? null : Number(r['producto_id']);
      const par = on ? parrillaDeRenglon(parrillas, r['categoria'], pid, String(r['modalidad'])) : null;
      if (filtro > 0 && par !== filtro) continue;
      const k = `${pid ?? 'x'}|${String(r['nombre_producto'])}`;
      const a = por.get(k) ?? { producto_id: pid, nombre: String(r['nombre_producto']), categoria: String(r['categoria'] ?? ''), parrilla: par === null ? '' : (parrillas.find((p) => p.id === par)?.nombre ?? ''), cantidad: 0, ordenes: new Set<number>() };
      a.cantidad += Number(r['cantidad']); a.ordenes.add(Number(r['orden_id'])); por.set(k, a);
    }
    const platillos = [...por.values()].map((a) => ({ producto_id: a.producto_id, nombre: a.nombre, categoria: a.categoria, parrilla: a.parrilla, cantidad: a.cantidad, ordenes: a.ordenes.size }))
      .sort((a, b) => b.cantidad - a.cantidad || a.nombre.localeCompare(b.nombre));
    return { ok: true, parrillas: parrillas.map((p) => ({ id: p.id, nombre: p.nombre })), platillos, total: platillos.reduce((s, x) => s + x.cantidad, 0) };
  });

  app.get('/cocina/entregadas', async (req) => {
    const yo = await requerirPermiso(req, 'entregadas_ver');
    const c = contexto(req);
    if (!(await pantallasActivas(c.nid)).entregadas) apagada();
    const q = String((req.query as Record<string, unknown>)['q'] ?? '').trim().slice(0, 40);
    const buscar = q === '' ? '' : ' AND (o.nombre_cliente LIKE ? OR o.mesa LIKE ? OR CONCAT(o.fecha_turno, \'-\', LPAD(o.turno, 3, \'0\')) LIKE ? OR LPAD(o.turno, 3, \'0\') LIKE ?)';
    const like = `%${q.replace(/[%_]/g, '')}%`;
    const r = await c.filas(
      `SELECT o.id, o.fecha_turno, o.turno, o.nombre_cliente, o.modalidad, o.mesa,
              (SELECT COALESCE(SUM(i.cantidad), 0) FROM orden_items i WHERE i.orden_id = o.id) AS unidades,
              DATE_FORMAT(t.entregado_en, '%H:%i') AS hora, t.duracion_seg
         FROM ordenes o
         LEFT JOIN tiempos_pedido t ON t.orden_id = o.id AND t.entrega_n = 1
        WHERE o.negocio_id = ? AND o.sucursal_id = ? AND o.estado = 'entregada' AND o.creado_en >= NOW() - INTERVAL 1 DAY${buscar}
        ORDER BY COALESCE(t.entregado_en, o.creado_en) DESC, o.id DESC LIMIT 60`,
      q === '' ? [c.nid, c.sid] : [c.nid, c.sid, like, like, like, like],
    );
    return {
      ok: true, meta_min: await metaDe(c.nid), puede_reabrir: yo.rol === 'admin' || yo.rol === 'gerente' || (await permisosDe(yo.id)).includes('entregadas_reabrir'),
      ordenes: r.map((o) => ({
        id: Number(o['id']), turno: `${o['fecha_turno']}-${String(o['turno']).padStart(3, '0')}`, cliente: o['nombre_cliente'] ?? '', modalidad: String(o['modalidad']), mesa: o['mesa'] ?? null,
        unidades: Number(o['unidades']), hora: o['hora'] ?? '', minutos: o['duracion_seg'] === null || o['duracion_seg'] === undefined ? null : Math.round(Number(o['duracion_seg']) / 6) / 10,
      })),
    };
  });

  // Finalizados: entregados y cobrados, por día o por rango (hasta 31 días). Solo consulta; reabrir solo vale para pedidos de hoy.
  app.get('/cocina/finalizados', async (req) => {
    const yo = await requerirRol(req);
    const c = contexto(req);
    const q = req.query as Record<string, unknown>;
    const f = (v: unknown): string | null => (/^\d{4}-\d{2}-\d{2}$/.test(String(v ?? '')) ? String(v) : null);
    const desde = f(q['desde']), hasta = f(q['hasta']) ?? desde;
    const lim = desde ? await filas('SELECT DATEDIFF(?, ?) AS d, DATEDIFF(CURDATE(), ?) AS atras, CURDATE() AS hoy', [hasta, desde, desde]) : [];
    const dias = Number(lim[0]?.['d'] ?? -1);
    if (!desde || !hasta || dias < 0) throw fallo('Elige un rango de fechas válido.', 400);
    if (dias > 30) throw fallo('Puedes consultar hasta 31 días a la vez.', 400);
    const ords = await c.filas(
      `SELECT o.id, o.fecha_turno, o.turno, o.nombre_cliente, o.modalidad, o.mesa, o.total, DATE_FORMAT(o.fecha_turno, '%Y-%m-%d') AS dia,
              DATE_FORMAT(COALESCE(t.entregado_en, o.creado_en), '%H:%i') AS hora, u.nombre AS mesero,
              (SELECT p.metodo FROM pagos p WHERE p.orden_id = o.id AND p.anulado = 0 ORDER BY p.id DESC LIMIT 1) AS metodo,
              (SELECT DATE_FORMAT(p.creado_en, '%H:%i') FROM pagos p WHERE p.orden_id = o.id AND p.anulado = 0 ORDER BY p.id DESC LIMIT 1) AS hora_cobro
         FROM ordenes o
         LEFT JOIN tiempos_pedido t ON t.orden_id = o.id AND t.entrega_n = 1
         LEFT JOIN usuarios u ON u.id = o.creado_por
        WHERE o.negocio_id = ? AND o.sucursal_id = ? AND o.estado = 'entregada' AND (o.pagado = 1 OR o.total = 0) AND o.fecha_turno BETWEEN ? AND ?
        ORDER BY o.fecha_turno DESC, COALESCE(t.entregado_en, o.creado_en) DESC, o.id DESC LIMIT 300`,
      [c.nid, c.sid, desde, hasta],
    );
    const ids = ords.map((o) => Number(o['id']));
    const lineas = new Map<number, { cantidad: number; nombre: string; notas: string; extras: string[]; precio: number }[]>();
    if (ids.length) {
      const marcas = ids.map(() => '?').join(',');
      const items = await c.filas(`SELECT id, orden_id, nombre_producto, cantidad, notas, precio_unitario, extras_precio FROM orden_items WHERE orden_id IN (${marcas}) ORDER BY plato, id`, ids);
      const xs = items.length ? await c.filas(`SELECT item_id, nombre FROM orden_item_extras WHERE item_id IN (${items.map(() => '?').join(',')}) ORDER BY id`, items.map((i) => Number(i['id']))) : [];
      const exPorItem = new Map<number, string[]>();
      for (const x of xs) exPorItem.set(Number(x['item_id']), [...(exPorItem.get(Number(x['item_id'])) ?? []), String(x['nombre'])]);
      for (const i of items) {
        const k = Number(i['orden_id']);
        lineas.set(k, [...(lineas.get(k) ?? []), { cantidad: Number(i['cantidad']), nombre: String(i['nombre_producto']), notas: String(i['notas'] ?? ''), extras: exPorItem.get(Number(i['id'])) ?? [], precio: Number(i['cantidad']) * (Number(i['precio_unitario']) + Number(i['extras_precio'])) }]);
      }
    }
    const hoy = String(lim[0]?.['hoy'] ?? '').slice(0, 10);
    const puede = yo.rol === 'admin' || yo.rol === 'gerente' || (await permisosDe(yo.id)).includes('entregadas_reabrir');
    return {
      ok: true, puede_reabrir: puede,
      ordenes: ords.map((o) => ({
        id: Number(o['id']), turno: `${o['fecha_turno']}-${String(o['turno']).padStart(3, '0')}`, dia: String(o['dia']), cliente: o['nombre_cliente'] ?? '', modalidad: String(o['modalidad']), mesa: o['mesa'] ?? null,
        total: Number(o['total']), hora: o['hora'] ?? '', mesero: o['mesero'] ?? '', metodo: o['metodo'] ?? '', hora_cobro: o['hora_cobro'] ?? '',
        de_hoy: String(o['dia']) === hoy, items: lineas.get(Number(o['id'])) ?? [],
      })),
    };
  });

  app.get('/admin/cocina/velocidad', async (req) => {
    const yo = await requerirGestion(req);
    const nid = req.negocio.id;
    const q = req.query as Record<string, unknown>;
    const periodo = String(q['periodo'] ?? '7');
    const f = (v: unknown): string | null => (/^\d{4}-\d{2}-\d{2}$/.test(String(v ?? '')) ? String(v) : null);
    const rango = f(q['desde']) && f(q['hasta']);
    const desde = periodo === 'hoy' ? 'CURDATE()' : periodo === '30' ? 'CURDATE() - INTERVAL 29 DAY' : 'CURDATE() - INTERVAL 6 DAY';
    const sid = yo.alcance ?? entero(q['sucursal']);
    const meta = await metaDe(nid);
    // Solo cuenta la primera entrega de cada pedido: reabrirlo no cambia ni agrega tiempos
    const base = `FROM tiempos_pedido WHERE negocio_id = ? AND entrega_n = 1 AND ${rango ? 'fecha BETWEEN ? AND ?' : `fecha >= ${desde}`}${sid ? ' AND sucursal_id = ?' : ''}`;
    const p: unknown[] = [nid, ...(rango ? [f(q['desde']), f(q['hasta'])] : []), ...(sid ? [sid] : [])];
    const resumen = (await filas(`SELECT COUNT(*) AS n, COALESCE(AVG(duracion_seg), 0) AS prom, COALESCE(MAX(duracion_seg), 0) AS maxi, COALESCE(SUM(duracion_seg <= ${meta * 60}), 0) AS dentro ${base}`, p))[0];
    const horas = await filas(`SELECT HOUR(entregado_en) AS h, COUNT(*) AS n, AVG(duracion_seg) AS prom, SUM(duracion_seg <= ${meta * 60}) AS dentro ${base} GROUP BY HOUR(entregado_en) ORDER BY h`, p);
    const tipos = await filas(`SELECT modalidad, COUNT(*) AS n, AVG(duracion_seg) AS prom, SUM(duracion_seg <= ${meta * 60}) AS dentro ${base} GROUP BY modalidad ORDER BY n DESC`, p);
    const n = Number(resumen?.['n'] ?? 0);
    const pct = (d: unknown, t: unknown): number => (Number(t) > 0 ? Math.round((Number(d) / Number(t)) * 100) : 0);
    const min = (s: unknown): number => Math.round(Number(s) / 6) / 10;
    return {
      ok: true, meta_min: meta, periodo, ordenes: n, dentro_pct: pct(resumen?.['dentro'], n), promedio_min: min(resumen?.['prom']), mas_lenta_min: min(resumen?.['maxi']),
      por_hora: horas.map((h) => ({ hora: Number(h['h']), ordenes: Number(h['n']), dentro_pct: pct(h['dentro'], h['n']), promedio_min: min(h['prom']) })),
      por_tipo: tipos.map((t) => ({ tipo: String(t['modalidad']), ordenes: Number(t['n']), dentro_pct: pct(t['dentro'], t['n']), promedio_min: min(t['prom']) })),
    };
  });

  /** Interfaz para levantar pedidos: clásica (por defecto), mosaico o panel. Una por empresa. */
  app.get('/admin/pedidos/interfaz', async (req) => {
    const yo = await requerirGestion(req);
    return { ok: true, interfaz: await interfazPedidos(req.negocio.id), puede: yo.alcance === null };
  });
  app.post('/admin/pedidos/interfaz', async (req) => {
    exigirMetodo(req, 'POST');
    const yo = await requerirGestion(req);
    if (yo.alcance !== null) throw fallo('Solo el administrador de la empresa cambia la interfaz para levantar pedidos.', 403);
    const v = String(cuerpoJson(req)['interfaz'] ?? '');
    if (!INTERFACES_PEDIDOS.includes(v)) throw fallo('Esa interfaz no existe.');
    await ejecutar("INSERT INTO ajustes (negocio_id, clave, valor) VALUES (?, 'interfaz_pedidos', ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor)", [req.negocio.id, v]);
    req.resumenBitacora = `Cambió la interfaz para levantar pedidos a «${v}»`;
    return { ok: true, interfaz: v };
  });

  /** Interfaz por defecto de Cocina: clásica (carriles), tablero (por avance) o tickets (por llegada). */
  app.get('/admin/cocina/interfaz', async (req) => {
    const yo = await requerirGestion(req);
    return { ok: true, interfaz: await interfazCocina(req.negocio.id), puede: yo.alcance === null };
  });
  app.post('/admin/cocina/interfaz', async (req) => {
    exigirMetodo(req, 'POST');
    const yo = await requerirGestion(req);
    if (yo.alcance !== null) throw fallo('Solo el administrador de la empresa cambia la interfaz por defecto de Cocina.', 403);
    const v = String(cuerpoJson(req)['interfaz'] ?? '');
    if (!INTERFACES_COCINA.includes(v)) throw fallo('Esa interfaz no existe.');
    await ejecutar("INSERT INTO ajustes (negocio_id, clave, valor) VALUES (?, 'interfaz_cocina', ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor)", [req.negocio.id, v]);
    req.resumenBitacora = `Cambió la interfaz por defecto de Cocina a «${v}»`;
    return { ok: true, interfaz: v };
  });

  app.get('/admin/cocina/pantallas', async (req) => {
    const yo = await requerirGestion(req);
    return { ok: true, ...(await pantallasActivas(req.negocio.id)), puede: yo.alcance === null };
  });

  app.post('/admin/cocina/pantallas', async (req) => {
    exigirMetodo(req, 'POST');
    const yo = await requerirGestion(req);
    if (yo.alcance !== null) throw fallo('Solo el administrador de la empresa enciende o apaga estas pantallas.', 403);
    const d = cuerpoJson(req);
    for (const [k, clave, txt] of [['pendiente', 'pendiente_activo', 'Pendiente por preparar'], ['entregadas', 'entregadas_activo', 'Entregadas']] as const) {
      if (d[k] === undefined) continue;
      await ejecutar("INSERT INTO ajustes (negocio_id, clave, valor) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor)", [req.negocio.id, clave, d[k] === true ? '1' : '0']);
      req.resumenBitacora = `${d[k] === true ? 'Encendió' : 'Apagó'} la pantalla «${txt}»`;
    }
    return { ok: true, ...(await pantallasActivas(req.negocio.id)) };
  });

  app.post('/admin/cocina/velocidad', async (req) => {
    exigirMetodo(req, 'POST');
    await requerirGestion(req);
    const m = Math.round(Number(cuerpoJson(req)['meta_min']));
    if (!(m >= 1 && m <= 180)) throw fallo('La meta va de 1 a 180 minutos.');
    await ejecutar("INSERT INTO ajustes (negocio_id, clave, valor) VALUES (?, 'cocina_meta_min', ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor)", [req.negocio.id, String(m)]);
    req.resumenBitacora = `Cambió la meta de velocidad de Cocina a ${m} min`;
    return { ok: true, meta_min: m };
  });
}
