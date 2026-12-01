/**
 * Ventas con descuentos (pestaña «Descuentos» del tablero de Inicio; dueño, admin y gerente con su sucursal).
 *
 *   GET /admin/ventas-detalle?desde&hasta&sucursal&modalidad&origen&estado&descuento&promo&motivo&metodo&q&orden&pagina
 *       → { resumen, por_promo, por_motivo, por_dia, por_modalidad, filas, total_filas, pagina, opciones }
 *   GET /admin/ventas-detalle?orden=ID → el desglose de un pedido (renglones, promociones, descuentos manuales)
 *
 * Precio de lista = lo que costaría el pedido sin descuentos (renglones a precio normal con extras).
 * Total = lista − promociones − descuento manual + envío. Los pedidos anteriores a las promociones salen sin descuento.
 */
import type { FastifyInstance } from 'fastify';
import { requerirGestion } from '../../auth.js';
import { MOTIVOS } from '../../control.js';
import { filas } from '../../db.js';
import { ErrorHttp, fallo } from '../../errores.js';
import { redondear } from '../../ordenes.js';
import { entero } from '../../util.js';

const num = (v: unknown): number => redondear(Number(v ?? 0));
const ent = (v: unknown): number => Math.round(Number(v ?? 0));
const POR_PAGINA = 25;
const ORDENES: Record<string, string> = {
  fecha: 'b.creado_en DESC',
  lista: 'b.lista DESC, b.creado_en DESC',
  descuento: '(b.desc_promo + b.descuento) DESC, b.creado_en DESC',
  total: 'b.total DESC, b.creado_en DESC',
};

export async function rutasVentasDescuentos(app: FastifyInstance): Promise<void> {
  app.get('/admin/ventas-detalle', async (req) => {
    const yo = await requerirGestion(req);
    const nid = req.negocio.id;
    const q = req.query as Record<string, unknown>;

    const sucursales = (await filas(`SELECT id FROM sucursales WHERE negocio_id = ?${yo.alcance !== null ? ` AND id = ${Math.trunc(yo.alcance)}` : ''}`, [nid])).map((s) => Number(s['id']));

    // ---------- Desglose de un pedido ----------
    const unico = entero(q['orden']);
    if (unico > 0) {
      const o = (await filas('SELECT id, sucursal_id, turno, total, descuento, desc_promo, costo_envio FROM ordenes WHERE id = ? AND negocio_id = ?', [unico, nid]))[0];
      if (!o || !sucursales.includes(Number(o['sucursal_id']))) throw new ErrorHttp(404, 'validacion', 'Ese pedido no existe.');
      const items = (await filas('SELECT id, nombre_producto, cantidad, precio_unitario, extras_precio, desc_promo FROM orden_items WHERE orden_id = ? ORDER BY id', [unico]))
        .map((i) => ({ nombre: String(i['nombre_producto']), cantidad: ent(i['cantidad']), lista: num((Number(i['precio_unitario']) + Number(i['extras_precio'] ?? 0)) * Number(i['cantidad'])), promo: num(i['desc_promo']) }));
      const promos = (await filas('SELECT nombre, SUM(ahorro) AS ahorro FROM orden_promos WHERE orden_id = ? GROUP BY promo_id, nombre', [unico])).map((p) => ({ nombre: String(p['nombre']), ahorro: num(p['ahorro']) }));
      const manuales = (await filas(
        `SELECT d.tipo, d.valor, d.monto, d.motivo, d.nota, d.pidio, d.anulado, u.nombre AS quien FROM orden_descuentos d LEFT JOIN usuarios u ON u.id = d.usuario_id WHERE d.orden_id = ? ORDER BY d.id`, [unico]))
        .map((d) => ({ tipo: String(d['tipo']), valor: num(d['valor']), monto: num(d['monto']), motivo: String(d['motivo']) === 'cupon' ? 'Cupón' : (MOTIVOS[String(d['motivo'])] ?? String(d['motivo'])), nota: d['nota'] === null ? '' : String(d['nota']), pidio: d['pidio'] === null ? '' : String(d['pidio']), anulado: Number(d['anulado']) === 1, quien: d['quien'] === null ? '' : String(d['quien']) }));
      return { ok: true, items, promos, manuales, envio: num(o['costo_envio']) };
    }

    // ---------- Filtros ----------
    const fecha = (v: unknown, def: string): string => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : def);
    const hoy = String((await filas('SELECT CURDATE() AS f'))[0]?.['f']);
    let desde = fecha(q['desde'], hoy);
    let hasta = fecha(q['hasta'], desde);
    if (hasta < desde) [desde, hasta] = [hasta, desde];
    if (Date.parse(hasta) - Date.parse(desde) > 366 * 86400 * 1000) throw fallo('El periodo no puede pasar de un año.');

    const sucFiltro = yo.alcance !== null ? yo.alcance : entero(q['sucursal']);
    if (sucFiltro > 0 && !sucursales.includes(sucFiltro)) throw new ErrorHttp(404, 'validacion', 'Esa sucursal no existe.');

    const cond: string[] = ['o.negocio_id = ?', 'o.fecha_turno BETWEEN ? AND ?'];
    const par: unknown[] = [nid, desde, hasta];
    if (sucFiltro > 0) { cond.push('o.sucursal_id = ?'); par.push(sucFiltro); }
    const modalidad = String(q['modalidad'] ?? '');
    if (['aqui', 'llevar', 'recoger', 'domicilio'].includes(modalidad)) { cond.push('o.modalidad = ?'); par.push(modalidad); }
    const origen = String(q['origen'] ?? '');
    if (['mostrador', 'qr', 'pickup'].includes(origen)) { cond.push('o.origen = ?'); par.push(origen); }
    const estado = String(q['estado'] ?? 'activas');
    if (estado === 'canceladas') cond.push("o.estado = 'cancelada'");
    else if (estado !== 'todas') cond.push("o.estado <> 'cancelada'");
    const desc = String(q['descuento'] ?? 'todos');
    if (desc === 'promo') cond.push('o.desc_promo > 0');
    else if (desc === 'manual') cond.push('o.descuento > 0');
    else if (desc === 'cualquiera') cond.push('(o.desc_promo > 0 OR o.descuento > 0)');
    else if (desc === 'ninguno') cond.push('(o.desc_promo = 0 AND o.descuento = 0)');
    const promo = entero(q['promo']);
    if (promo > 0) { cond.push('EXISTS (SELECT 1 FROM orden_promos op WHERE op.orden_id = o.id AND op.promo_id = ?)'); par.push(promo); }
    const motivo = String(q['motivo'] ?? '');
    if (motivo in MOTIVOS) { cond.push('EXISTS (SELECT 1 FROM orden_descuentos od WHERE od.orden_id = o.id AND od.anulado = 0 AND od.motivo = ?)'); par.push(motivo); }
    const metodo = String(q['metodo'] ?? '');
    if (['efectivo', 'tarjeta', 'transferencia'].includes(metodo)) { cond.push('EXISTS (SELECT 1 FROM pagos p WHERE p.orden_id = o.id AND p.anulado = 0 AND p.metodo = ?)'); par.push(metodo); }
    const buscar = String(q['q'] ?? '').trim().slice(0, 40);
    if (buscar !== '') {
      const n = /^#?\d{1,6}$/.test(buscar) ? Number(buscar.replace('#', '')) : null;
      if (n !== null) { cond.push('(o.turno = ? OR o.nombre_cliente LIKE ?)'); par.push(n, `%${buscar}%`); }
      else { cond.push('o.nombre_cliente LIKE ?'); par.push(`%${buscar.replace(/[%_]/g, '')}%`); }
    }

    // Tabla base: un renglón por pedido con su precio de lista
    const base = `(SELECT o.id, o.turno, o.fecha_turno, o.creado_en, o.nombre_cliente, o.modalidad, o.origen, o.estado, o.sucursal_id, o.total, o.descuento, o.desc_promo, o.costo_envio,
        (SELECT COALESCE(SUM((i.precio_unitario + COALESCE(i.extras_precio, 0)) * i.cantidad), 0) FROM orden_items i WHERE i.orden_id = o.id) AS lista
      FROM ordenes o WHERE ${cond.join(' AND ')}) b`;

    const r = (await filas(
      `SELECT COUNT(*) AS pedidos, COALESCE(SUM(b.lista), 0) AS lista, COALESCE(SUM(b.desc_promo), 0) AS promo, COALESCE(SUM(b.descuento), 0) AS manual,
              COALESCE(SUM(b.costo_envio), 0) AS envio, COALESCE(SUM(b.total), 0) AS total,
              COALESCE(SUM(b.desc_promo > 0), 0) AS con_promo, COALESCE(SUM(b.descuento > 0), 0) AS con_manual
         FROM ${base}`, par))[0];
    const lista = num(r?.['lista']);
    const promoT = num(r?.['promo']);
    const manualT = num(r?.['manual']);
    const resumen = {
      pedidos: ent(r?.['pedidos']), lista, promo: promoT, manual: manualT, envio: num(r?.['envio']), total: num(r?.['total']),
      con_promo: ent(r?.['con_promo']), con_manual: ent(r?.['con_manual']),
      pct: lista > 0 ? Math.round(((promoT + manualT) / lista) * 1000) / 10 : 0,
    };

    const porPromo = (await filas(
      `SELECT op.promo_id AS id, MAX(op.nombre) AS nombre, COUNT(DISTINCT op.orden_id) AS pedidos, SUM(op.ahorro) AS ahorro FROM orden_promos op JOIN ${base} ON b.id = op.orden_id GROUP BY op.promo_id ORDER BY ahorro DESC LIMIT 30`, par))
      .map((f) => ({ id: Number(f['id']), nombre: String(f['nombre']), pedidos: ent(f['pedidos']), ahorro: num(f['ahorro']) }));
    const porMotivo = (await filas(
      `SELECT od.motivo AS clave, COUNT(*) AS n, SUM(od.monto) AS monto FROM orden_descuentos od JOIN ${base} ON b.id = od.orden_id WHERE od.anulado = 0 GROUP BY od.motivo ORDER BY monto DESC`, par))
      .map((f) => ({ clave: String(f['clave']), etiqueta: String(f['clave']) === 'cupon' ? 'Cupón' : (MOTIVOS[String(f['clave'])] ?? String(f['clave'])), n: ent(f['n']), monto: num(f['monto']) }));
    const porDia = (await filas(
      `SELECT b.fecha_turno AS fecha, COUNT(*) AS pedidos, SUM(b.lista) AS lista, SUM(b.desc_promo) AS promo, SUM(b.descuento) AS manual, SUM(b.total) AS total FROM ${base} GROUP BY b.fecha_turno ORDER BY b.fecha_turno`, par))
      .map((f) => ({ fecha: String(f['fecha']).slice(0, 10), pedidos: ent(f['pedidos']), lista: num(f['lista']), promo: num(f['promo']), manual: num(f['manual']), total: num(f['total']) }));
    const porModalidad = (await filas(
      `SELECT b.modalidad AS clave, COUNT(*) AS pedidos, SUM(b.lista) AS lista, SUM(b.desc_promo) AS promo, SUM(b.descuento) AS manual, SUM(b.total) AS total FROM ${base} GROUP BY b.modalidad ORDER BY total DESC`, par))
      .map((f) => ({ clave: String(f['clave']), pedidos: ent(f['pedidos']), lista: num(f['lista']), promo: num(f['promo']), manual: num(f['manual']), total: num(f['total']) }));

    const porCombo = (await filas(
      `SELECT i.combo_id AS id, MAX(i.combo_nombre) AS nombre, COUNT(DISTINCT i.orden_id, i.combo_grupo) AS vendidos, COUNT(DISTINCT i.orden_id) AS pedidos,
              SUM((i.precio_unitario + COALESCE(i.extras_precio, 0)) * i.cantidad) AS monto
         FROM orden_items i JOIN ${base} ON b.id = i.orden_id WHERE i.combo_grupo IS NOT NULL GROUP BY i.combo_id ORDER BY monto DESC LIMIT 30`, par))
      .map((f) => ({ id: Number(f['id']), nombre: String(f['nombre']), vendidos: ent(f['vendidos']), pedidos: ent(f['pedidos']), monto: num(f['monto']) }));

    // Pedidos de la página pedida
    const orden = ORDENES[String(q['ordenar'] ?? 'fecha')] ?? ORDENES['fecha']!;
    const paginas = Math.max(1, Math.ceil(resumen.pedidos / POR_PAGINA));
    const pagina = Math.min(Math.max(1, entero(q['pagina']) || 1), paginas);
    const lista_ = (await filas(
      `SELECT b.id, b.turno, b.fecha_turno, b.creado_en, b.nombre_cliente, b.modalidad, b.origen, b.estado, b.lista, b.desc_promo, b.descuento, b.costo_envio, b.total,
              (SELECT nombre FROM sucursales s WHERE s.id = b.sucursal_id) AS sucursal
         FROM ${base} ORDER BY ${orden} LIMIT ${POR_PAGINA} OFFSET ${(pagina - 1) * POR_PAGINA}`, par))
      .map((f) => ({
        id: Number(f['id']), turno: ent(f['turno']), fecha: String(f['fecha_turno']).slice(0, 10), hora: String(f['creado_en'] instanceof Date ? f['creado_en'].toISOString() : f['creado_en']).slice(11, 16),
        nombre: f['nombre_cliente'] === null ? '' : String(f['nombre_cliente']), modalidad: String(f['modalidad']), origen: String(f['origen']), estado: String(f['estado']), sucursal: String(f['sucursal'] ?? ''),
        lista: num(f['lista']), promo: num(f['desc_promo']), manual: num(f['descuento']), envio: num(f['costo_envio']), total: num(f['total']),
      }));

    const opcionPromos = (await filas('SELECT id, nombre FROM promociones WHERE negocio_id = ? ORDER BY activa DESC, nombre', [nid])).map((p) => ({ id: Number(p['id']), nombre: String(p['nombre']) }));
    return {
      ok: true, desde, hasta, resumen, por_promo: porPromo, por_motivo: porMotivo, por_dia: porDia, por_modalidad: porModalidad, por_combo: porCombo,
      filas: lista_, pagina, paginas, por_pagina: POR_PAGINA,
      opciones: { promos: opcionPromos, motivos: Object.entries(MOTIVOS).map(([id, etiqueta]) => ({ id, etiqueta })) },
    };
  });
}
