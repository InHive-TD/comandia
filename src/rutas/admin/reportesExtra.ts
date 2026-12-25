/**
 * Reportes de personal, control, inventario y reservas (pestañas del tablero de Inicio; dueño, admin y gerente con su sucursal).
 *
 *   GET /admin/reportes-extra?seccion=personal|control|inventario|reservas&desde&hasta&sucursal[&persona&tipo]
 *
 *  - personal: por persona (mesero, cajero…) lo que tomó, cobró, propinas, turnos, entradas y salidas de su caja, entregas, devoluciones y
 *    diferencias de corte; más la lista de movimientos de caja y de turnos.
 *  - control: cancelaciones, descuentos y cortesías (bitácora de control) por persona y motivo, y pagos anulados.
 *  - inventario: movimientos por tipo, mermas, consumo, compras y caducidad (solo si el módulo está activo).
 *  - reservas: por estado, día, hora y origen.
 * Todo respeta el periodo y la sucursal; el gerente solo ve la suya.
 */
import type { FastifyInstance } from 'fastify';
import { requerirGestion } from '../../auth.js';
import { MOTIVOS } from '../../control.js';
import { filas } from '../../db.js';
import { ErrorHttp, fallo } from '../../errores.js';
import { diasAvisoDe } from '../../insumosUrgentes.js';
import { redondear } from '../../ordenes.js';
import { entero } from '../../util.js';

const num = (v: unknown): number => redondear(Number(v ?? 0));
const ent = (v: unknown): number => Math.round(Number(v ?? 0));
const TIPOS_CAJA = ['entrada', 'salida', 'retiro', 'entrega', 'recepcion', 'devolucion'];

export async function rutasReportesExtra(app: FastifyInstance): Promise<void> {
  app.get('/admin/reportes-extra', async (req) => {
    const yo = await requerirGestion(req);
    const nid = req.negocio.id;
    const q = req.query as Record<string, unknown>;

    const fecha = (v: unknown, def: string): string => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : def);
    const hoy = String((await filas('SELECT CURDATE() AS f'))[0]?.['f']);
    let desde = fecha(q['desde'], hoy);
    let hasta = fecha(q['hasta'], desde);
    if (hasta < desde) [desde, hasta] = [hasta, desde];
    if (Date.parse(hasta) - Date.parse(desde) > 366 * 86400 * 1000) throw fallo('El periodo no puede pasar de un año.');

    const sucursales = (await filas(`SELECT id, nombre FROM sucursales WHERE negocio_id = ?${yo.alcance !== null ? ` AND id = ${Math.trunc(yo.alcance)}` : ''}`, [nid]))
      .map((s) => Number(s['id']));
    const sucFiltro = yo.alcance !== null ? yo.alcance : entero(q['sucursal']);
    if (sucFiltro > 0 && !sucursales.includes(sucFiltro)) throw new ErrorHttp(404, 'validacion', 'Esa sucursal no existe.');
    const suc = sucFiltro > 0;
    /** Parámetros comunes: negocio, periodo y (si hay) sucursal. */
    const par: unknown[] = suc ? [nid, desde, hasta, sucFiltro] : [nid, desde, hasta];
    const seccion = String(q['seccion'] ?? '');

    const usuarios = new Map<number, { nombre: string; rol: string }>();
    for (const u of await filas('SELECT id, nombre, rol FROM usuarios WHERE negocio_id = ?', [nid])) usuarios.set(Number(u['id']), { nombre: String(u['nombre']), rol: String(u['rol']) });
    const quien = (id: unknown): { nombre: string; rol: string } => usuarios.get(Number(id)) ?? { nombre: '(usuario eliminado)', rol: '' };

    // ======================= Caja y personal =======================
    if (seccion === 'personal') {
      const persona = entero(q['persona']);
      const tipo = TIPOS_CAJA.includes(String(q['tipo'] ?? '')) ? String(q['tipo']) : '';
      const filaDe = (id: number) => ({
        id, ...quien(id), pedidos: 0, vendido: 0, cancelados: 0, efectivo: 0, tarjeta: 0, transferencia: 0, propinas: 0, cobros: 0, anulados: 0, anulado_monto: 0,
        turnos: 0, diferencia: 0, faltante: 0, sobrante: 0, mov: Object.fromEntries(TIPOS_CAJA.map((t) => [t, 0])) as Record<string, number>,
      });
      const por = new Map<number, ReturnType<typeof filaDe>>();
      const de = (id: unknown) => { const k = Number(id ?? 0); if (!por.has(k)) por.set(k, filaDe(k)); return por.get(k)!; };

      for (const f of await filas(
        `SELECT o.creado_por AS u, SUM(o.estado <> 'cancelada') AS pedidos, COALESCE(SUM(CASE WHEN o.estado <> 'cancelada' THEN o.total END), 0) AS vendido, SUM(o.estado = 'cancelada') AS cancelados
           FROM ordenes o WHERE o.negocio_id = ? AND o.fecha_turno BETWEEN ? AND ?${suc ? ' AND o.sucursal_id = ?' : ''} AND o.creado_por IS NOT NULL GROUP BY o.creado_por`, par)) {
        const r = de(f['u']); r.pedidos = ent(f['pedidos']); r.vendido = num(f['vendido']); r.cancelados = ent(f['cancelados']);
      }
      for (const f of await filas(
        `SELECT p.creado_por AS u, p.metodo, SUM(p.monto) AS monto, SUM(p.propina) AS propina, COUNT(*) AS n
           FROM pagos p WHERE p.negocio_id = ? AND DATE(p.creado_en) BETWEEN ? AND ?${suc ? ' AND p.sucursal_id = ?' : ''} AND p.anulado = 0 AND p.creado_por IS NOT NULL GROUP BY p.creado_por, p.metodo`, par)) {
        const r = de(f['u']); const k = String(f['metodo']);
        if (k === 'efectivo' || k === 'tarjeta' || k === 'transferencia') r[k] += num(f['monto']);
        r.propinas = num(r.propinas + num(f['propina'])); r.cobros += ent(f['n']);
      }
      for (const f of await filas(
        `SELECT p.anulado_por AS u, COUNT(*) AS n, SUM(p.monto) AS monto
           FROM pagos p WHERE p.negocio_id = ? AND DATE(p.anulado_en) BETWEEN ? AND ?${suc ? ' AND p.sucursal_id = ?' : ''} AND p.anulado = 1 AND p.anulado_por IS NOT NULL GROUP BY p.anulado_por`, par)) {
        const r = de(f['u']); r.anulados = ent(f['n']); r.anulado_monto = num(f['monto']);
      }
      for (const f of await filas(
        `SELECT t.usuario_id AS u, COUNT(*) AS turnos, COALESCE(SUM(CASE WHEN t.estado = 'cerrado' THEN t.diferencia END), 0) AS dif,
                COALESCE(SUM(CASE WHEN t.estado = 'cerrado' AND t.diferencia < 0 THEN t.diferencia END), 0) AS falta, COALESCE(SUM(CASE WHEN t.estado = 'cerrado' AND t.diferencia > 0 THEN t.diferencia END), 0) AS sobra
           FROM caja_turnos t WHERE t.negocio_id = ? AND DATE(t.abierto_en) BETWEEN ? AND ?${suc ? ' AND t.sucursal_id = ?' : ''} GROUP BY t.usuario_id`, par)) {
        const r = de(f['u']); r.turnos = ent(f['turnos']); r.diferencia = num(f['dif']); r.faltante = num(f['falta']); r.sobrante = num(f['sobra']);
      }
      for (const f of await filas(
        `SELECT m.creado_por AS u, m.tipo, SUM(m.monto) AS monto FROM caja_movimientos m JOIN caja_turnos t ON t.id = m.turno_id
          WHERE m.negocio_id = ? AND DATE(m.creado_en) BETWEEN ? AND ?${suc ? ' AND t.sucursal_id = ?' : ''} AND m.creado_por IS NOT NULL GROUP BY m.creado_por, m.tipo`, par)) {
        de(f['u']).mov[String(f['tipo'])] = num(f['monto']);
      }
      const personas = [...por.values()].filter((r) => r.id > 0 && (r.pedidos || r.cobros || r.turnos || r.anulados || Object.values(r.mov).some((v) => v !== 0)))
        .sort((a, b) => b.vendido + b.efectivo + b.tarjeta + b.transferencia - (a.vendido + a.efectivo + a.tarjeta + a.transferencia));

      const filtroMov = `m.negocio_id = ? AND DATE(m.creado_en) BETWEEN ? AND ?${suc ? ' AND t.sucursal_id = ?' : ''}${persona > 0 ? ' AND m.creado_por = ?' : ''}${tipo ? ' AND m.tipo = ?' : ''}`;
      const parMov = [...par, ...(persona > 0 ? [persona] : []), ...(tipo ? [tipo] : [])];
      const movimientos = (await filas(
        `SELECT m.id, DATE_FORMAT(m.creado_en, '%Y-%m-%d') AS fecha, DATE_FORMAT(m.creado_en, '%H:%i') AS hora, m.tipo, m.monto, m.motivo, m.creado_por AS u, t.id AS turno, c.nombre AS caja, s.nombre AS sucursal
           FROM caja_movimientos m JOIN caja_turnos t ON t.id = m.turno_id LEFT JOIN caja_cajas c ON c.id = t.caja_id LEFT JOIN sucursales s ON s.id = t.sucursal_id
          WHERE ${filtroMov} ORDER BY m.id DESC LIMIT 400`, parMov))
        .map((f) => ({ id: Number(f['id']), fecha: String(f['fecha']), hora: String(f['hora']), tipo: String(f['tipo']), monto: num(f['monto']), motivo: f['motivo'] === null ? '' : String(f['motivo']), quien: quien(f['u']).nombre, turno: Number(f['turno']), caja: f['caja'] === null ? '' : String(f['caja']), sucursal: String(f['sucursal'] ?? '') }));
      const totalesMov = (await filas(`SELECT m.tipo, COUNT(*) AS n, SUM(m.monto) AS monto FROM caja_movimientos m JOIN caja_turnos t ON t.id = m.turno_id WHERE ${filtroMov} GROUP BY m.tipo`, parMov))
        .map((f) => ({ tipo: String(f['tipo']), n: ent(f['n']), monto: num(f['monto']) }));
      const motivos = (await filas(
        `SELECT COALESCE(NULLIF(m.motivo, ''), '(sin motivo)') AS motivo, COUNT(*) AS n, SUM(m.monto) AS monto FROM caja_movimientos m JOIN caja_turnos t ON t.id = m.turno_id
          WHERE ${filtroMov} AND m.tipo IN ('salida','retiro') GROUP BY motivo ORDER BY monto DESC LIMIT 12`, parMov)).map((f) => ({ clave: String(f['motivo']), n: ent(f['n']), monto: num(f['monto']) }));

      const turnos = (await filas(
        `SELECT t.id, t.tipo, t.estado, DATE_FORMAT(t.abierto_en, '%Y-%m-%d %H:%i') AS abierto, DATE_FORMAT(t.cerrado_en, '%Y-%m-%d %H:%i') AS cerrado, t.usuario_id AS u, t.cerrado_por AS cp,
                t.fondo_inicial, t.esperado, t.contado, t.diferencia, t.nota, c.nombre AS caja, s.nombre AS sucursal
           FROM caja_turnos t LEFT JOIN caja_cajas c ON c.id = t.caja_id LEFT JOIN sucursales s ON s.id = t.sucursal_id
          WHERE t.negocio_id = ? AND DATE(t.abierto_en) BETWEEN ? AND ?${suc ? ' AND t.sucursal_id = ?' : ''}${persona > 0 ? ' AND t.usuario_id = ?' : ''} ORDER BY t.id DESC LIMIT 200`, [...par, ...(persona > 0 ? [persona] : [])]))
        .map((f) => ({ id: Number(f['id']), tipo: String(f['tipo']), estado: String(f['estado']), abierto: String(f['abierto']), cerrado: f['cerrado'] === null ? null : String(f['cerrado']), quien: quien(f['u']).nombre, cerro: f['cp'] === null ? null : quien(f['cp']).nombre,
          fondo: num(f['fondo_inicial']), esperado: f['esperado'] === null ? null : num(f['esperado']), contado: f['contado'] === null ? null : num(f['contado']), diferencia: f['diferencia'] === null ? null : num(f['diferencia']), nota: f['nota'] === null ? '' : String(f['nota']), caja: f['caja'] === null ? '' : String(f['caja']), sucursal: String(f['sucursal'] ?? '') }));

      const suma = (k: (r: (typeof personas)[number]) => number): number => num(personas.reduce((a, r) => a + k(r), 0));
      return {
        ok: true, desde, hasta, personas, movimientos, totales_mov: totalesMov, motivos_salida: motivos, turnos,
        resumen: { vendido: suma((r) => r.vendido), cobrado: suma((r) => r.efectivo + r.tarjeta + r.transferencia), propinas: suma((r) => r.propinas), turnos: suma((r) => r.turnos), diferencia: suma((r) => r.diferencia), faltante: suma((r) => r.faltante), sobrante: suma((r) => r.sobrante), anulado: suma((r) => r.anulado_monto) },
        opciones: { personas: [...usuarios.entries()].map(([id, u]) => ({ id, nombre: u.nombre, rol: u.rol })), tipos: TIPOS_CAJA },
      };
    }

    // ======================= Control: cancelaciones, descuentos, cortesías =======================
    if (seccion === 'control') {
      const cond = `b.negocio_id = ? AND DATE(b.creado_en) BETWEEN ? AND ?${suc ? ' AND b.sucursal_id = ?' : ''}`;
      const porTipo = (await filas(`SELECT b.tipo, COUNT(*) AS n, COALESCE(SUM(b.monto), 0) AS monto FROM control_bitacora b WHERE ${cond} GROUP BY b.tipo`, par)).map((f) => ({ tipo: String(f['tipo']), n: ent(f['n']), monto: num(f['monto']) }));
      const porPersona = (await filas(`SELECT b.usuario_id AS u, b.tipo, COUNT(*) AS n, COALESCE(SUM(b.monto), 0) AS monto FROM control_bitacora b WHERE ${cond} GROUP BY b.usuario_id, b.tipo`, par));
      const mapa = new Map<number, { id: number; nombre: string; rol: string; tipos: Record<string, { n: number; monto: number }> }>();
      for (const f of porPersona) {
        const id = Number(f['u']);
        if (!mapa.has(id)) mapa.set(id, { id, ...quien(id), tipos: {} });
        mapa.get(id)!.tipos[String(f['tipo'])] = { n: ent(f['n']), monto: num(f['monto']) };
      }
      const porMotivo = (await filas(`SELECT b.motivo, COUNT(*) AS n, COALESCE(SUM(b.monto), 0) AS monto FROM control_bitacora b WHERE ${cond} GROUP BY b.motivo ORDER BY monto DESC`, par))
        .map((f) => ({ clave: String(f['motivo']), etiqueta: String(f['motivo']) === 'cupon' ? 'Cupón' : (MOTIVOS[String(f['motivo'])] ?? String(f['motivo'])), n: ent(f['n']), monto: num(f['monto']) }));
      const lista = (await filas(
        `SELECT b.id, DATE_FORMAT(b.creado_en, '%Y-%m-%d') AS fecha, DATE_FORMAT(b.creado_en, '%H:%i') AS hora, b.tipo, b.monto, b.detalle, b.motivo, b.nota, b.pidio, b.usuario_id AS u, o.turno
           FROM control_bitacora b LEFT JOIN ordenes o ON o.id = b.orden_id WHERE ${cond} ORDER BY b.id DESC LIMIT 300`, par))
        .map((f) => ({ id: Number(f['id']), fecha: String(f['fecha']), hora: String(f['hora']), tipo: String(f['tipo']), monto: num(f['monto']), detalle: f['detalle'] === null ? '' : String(f['detalle']), motivo: String(f['motivo']) === 'cupon' ? 'Cupón' : (MOTIVOS[String(f['motivo'])] ?? String(f['motivo'])), nota: f['nota'] === null ? '' : String(f['nota']), pidio: f['pidio'] === null ? '' : String(f['pidio']), quien: quien(f['u']).nombre, pedido: f['turno'] === null ? null : Number(f['turno']) }));
      const anulados = (await filas(
        `SELECT p.id, DATE_FORMAT(p.anulado_en, '%Y-%m-%d %H:%i') AS cuando, p.monto, p.metodo, p.anulado_motivo AS motivo, p.anulado_por AS u, o.turno
           FROM pagos p LEFT JOIN ordenes o ON o.id = p.orden_id WHERE p.negocio_id = ? AND DATE(p.anulado_en) BETWEEN ? AND ?${suc ? ' AND p.sucursal_id = ?' : ''} AND p.anulado = 1 ORDER BY p.anulado_en DESC LIMIT 100`, par))
        .map((f) => ({ id: Number(f['id']), cuando: String(f['cuando']), monto: num(f['monto']), metodo: String(f['metodo']), motivo: f['motivo'] === null ? '' : String(f['motivo']), quien: f['u'] === null ? '' : quien(f['u']).nombre, pedido: f['turno'] === null ? null : Number(f['turno']) }));
      return { ok: true, desde, hasta, por_tipo: porTipo, por_persona: [...mapa.values()], por_motivo: porMotivo, lista, pagos_anulados: anulados };
    }

    // ======================= Inventario =======================
    if (seccion === 'inventario') {
      const flag = (await filas("SELECT valor FROM ajustes WHERE negocio_id = ? AND clave = 'inventario_activo'", [nid]))[0];
      if (!flag || String(flag['valor']) !== '1') return { ok: true, activo: false };
      const cond = `m.negocio_id = ? AND DATE(m.creado_en) BETWEEN ? AND ?${suc ? ' AND m.sucursal_id = ?' : ''}`;
      const valor = 'SUM(ABS(m.cantidad) * m.costo)';
      const porTipo = (await filas(`SELECT m.tipo, COUNT(*) AS n, COALESCE(${valor}, 0) AS valor FROM inv_movimientos m WHERE ${cond} GROUP BY m.tipo`, par)).map((f) => ({ tipo: String(f['tipo']), n: ent(f['n']), valor: num(f['valor']) }));
      const mermaMotivo = (await filas(`SELECT COALESCE(m.motivo, '—') AS clave, COUNT(*) AS n, COALESCE(${valor}, 0) AS valor FROM inv_movimientos m WHERE ${cond} AND m.tipo = 'merma' GROUP BY clave ORDER BY valor DESC`, par)).map((f) => ({ clave: String(f['clave']), n: ent(f['n']), valor: num(f['valor']) }));
      const mermaPersona = (await filas(`SELECT m.usuario_id AS u, COUNT(*) AS n, COALESCE(${valor}, 0) AS valor FROM inv_movimientos m WHERE ${cond} AND m.tipo = 'merma' GROUP BY m.usuario_id ORDER BY valor DESC LIMIT 12`, par)).map((f) => ({ clave: f['u'] === null ? 'Sistema' : quien(f['u']).nombre, n: ent(f['n']), valor: num(f['valor']) }));
      const topConsumo = (await filas(`SELECT i.nombre, i.unidad, SUM(ABS(m.cantidad)) AS cantidad, COALESCE(${valor}, 0) AS valor FROM inv_movimientos m JOIN inv_insumos i ON i.id = m.insumo_id WHERE ${cond} AND m.tipo = 'consumo' GROUP BY i.id ORDER BY valor DESC LIMIT 15`, par))
        .map((f) => ({ nombre: String(f['nombre']), unidad: String(f['unidad']), cantidad: Math.round(Number(f['cantidad']) * 1000) / 1000, valor: num(f['valor']) }));
      const topMerma = (await filas(`SELECT i.nombre, i.unidad, SUM(ABS(m.cantidad)) AS cantidad, COALESCE(${valor}, 0) AS valor FROM inv_movimientos m JOIN inv_insumos i ON i.id = m.insumo_id WHERE ${cond} AND m.tipo = 'merma' GROUP BY i.id ORDER BY valor DESC LIMIT 15`, par))
        .map((f) => ({ nombre: String(f['nombre']), unidad: String(f['unidad']), cantidad: Math.round(Number(f['cantidad']) * 1000) / 1000, valor: num(f['valor']) }));
      const compras = (await filas(
        `SELECT COALESCE(p.nombre, 'Sin proveedor') AS clave, COUNT(*) AS n, COALESCE(SUM(c.total), 0) AS total FROM inv_compras c LEFT JOIN inv_proveedores p ON p.id = c.proveedor_id
          WHERE c.negocio_id = ? AND DATE(c.creado_en) BETWEEN ? AND ?${suc ? ' AND c.sucursal_id = ?' : ''} AND c.estado = 'recibida' GROUP BY clave ORDER BY total DESC`, par)).map((f) => ({ clave: String(f['clave']), n: ent(f['n']), total: num(f['total']) }));
      const diasAviso = await diasAvisoDe(nid);   // los mismos días que se configuran en Inventario → Ajustes → Caducidad
      const cad = (await filas(
        `SELECT COALESCE(SUM(l.caduca < CURDATE()), 0) AS vencidos, COALESCE(SUM(l.caduca >= CURDATE() AND l.caduca <= CURDATE() + INTERVAL ? DAY), 0) AS por_caducar, COALESCE(SUM(CASE WHEN l.caduca <= CURDATE() + INTERVAL ? DAY THEN l.cantidad * l.costo END), 0) AS valor
           FROM inv_lotes l WHERE l.negocio_id = ?${suc ? ' AND l.sucursal_id = ?' : ''} AND l.cantidad > 0 AND l.caduca IS NOT NULL`, suc ? [diasAviso, diasAviso, nid, sucFiltro] : [diasAviso, diasAviso, nid]))[0];
      const lista = (await filas(
        `SELECT m.id, DATE_FORMAT(m.creado_en, '%Y-%m-%d') AS fecha, DATE_FORMAT(m.creado_en, '%H:%i') AS hora, m.tipo, m.cantidad, m.costo, m.motivo, m.nota, m.usuario_id AS u, i.nombre, i.unidad
           FROM inv_movimientos m JOIN inv_insumos i ON i.id = m.insumo_id WHERE ${cond} AND m.tipo <> 'consumo' ORDER BY m.id DESC LIMIT 300`, par))
        .map((f) => ({ id: Number(f['id']), fecha: String(f['fecha']), hora: String(f['hora']), tipo: String(f['tipo']), cantidad: Math.round(Number(f['cantidad']) * 1000) / 1000, unidad: String(f['unidad']), valor: num(Math.abs(Number(f['cantidad'])) * Number(f['costo'])), motivo: f['motivo'] === null ? '' : String(f['motivo']), nota: f['nota'] === null ? '' : String(f['nota']), nombre: String(f['nombre']), quien: f['u'] === null ? 'Sistema' : quien(f['u']).nombre }));
      return { ok: true, activo: true, desde, hasta, por_tipo: porTipo, merma_motivo: mermaMotivo, merma_persona: mermaPersona, top_consumo: topConsumo, top_merma: topMerma, compras, caducidad: { vencidos: ent(cad?.['vencidos']), por_caducar: ent(cad?.['por_caducar']), valor: num(cad?.['valor']), dias: diasAviso }, lista };
    }

    // ======================= Reservas =======================
    if (seccion === 'reservas') {
      const cond = `r.negocio_id = ? AND DATE(r.inicio) BETWEEN ? AND ?${suc ? ' AND r.sucursal_id = ?' : ''}`;
      const g = async (expr: string) => (await filas(`SELECT ${expr} AS clave, COUNT(*) AS n, COALESCE(SUM(r.personas), 0) AS personas FROM reservas r WHERE ${cond} GROUP BY clave ORDER BY clave`, par)).map((f) => ({ clave: String(f['clave']), n: ent(f['n']), personas: ent(f['personas']) }));
      const porEstado = await g('r.estado');
      const porOrigen = await g('r.origen');
      const porDia = await g('DATE(r.inicio)');
      const porHora = await g('HOUR(r.inicio)');
      const tot = (await filas(`SELECT COUNT(*) AS n, COALESCE(SUM(r.personas), 0) AS personas, COALESCE(AVG(r.personas), 0) AS prom FROM reservas r WHERE ${cond}`, par))[0];
      const mesas = (await filas(`SELECT m.nombre AS clave, COUNT(*) AS n, COALESCE(SUM(r.personas), 0) AS personas FROM reservas r JOIN mesas m ON m.id = r.mesa_id WHERE ${cond} AND r.estado IN ('activa','sentada') GROUP BY m.id ORDER BY n DESC LIMIT 10`, par)).map((f) => ({ clave: String(f['clave']), n: ent(f['n']), personas: ent(f['personas']) }));
      return { ok: true, desde, hasta, por_estado: porEstado, por_origen: porOrigen, por_dia: porDia, por_hora: porHora, por_mesa: mesas, total: ent(tot?.['n']), personas: ent(tot?.['personas']), promedio: Math.round(Number(tot?.['prom'] ?? 0) * 10) / 10 };
    }

    // ======================= Cruces (dos temas en una sola respuesta) =======================
    if (seccion === 'cruce') {
      const cruce = String(q['cruce'] ?? '');
      const dias = Math.max(1, Math.round((Date.parse(hasta) - Date.parse(desde)) / 86400000) + 1);
      const sO = suc ? ' AND o.sucursal_id = ?' : '';
      const condO = `o.negocio_id = ? AND o.fecha_turno BETWEEN ? AND ?${sO} AND o.estado <> 'cancelada'`;

      if (cruce === 'ofertas') {
        const grupos = (await filas(`SELECT (o.desc_promo > 0) AS con, COUNT(*) AS pedidos, COALESCE(SUM(o.total), 0) AS vendido, COALESCE(SUM(o.desc_promo), 0) AS ahorro FROM ordenes o WHERE ${condO} GROUP BY con`, par));
        const g = (v: number) => { const f = grupos.find((x) => Number(x['con']) === v); const n = ent(f?.['pedidos']); const vend = num(f?.['vendido']); return { pedidos: n, vendido: vend, ticket: n > 0 ? num(vend / n) : 0, ahorro: num(f?.['ahorro']) }; };
        const porPromo = (await filas(
          `SELECT op.promo_id AS id, MAX(op.nombre) AS nombre, COUNT(DISTINCT op.orden_id) AS pedidos, COALESCE(SUM(op.ahorro), 0) AS ahorro, COALESCE(SUM(o.total) / COUNT(DISTINCT op.orden_id), 0) AS ticket
             FROM orden_promos op JOIN ordenes o ON o.id = op.orden_id WHERE ${condO} GROUP BY op.promo_id ORDER BY ahorro DESC LIMIT 20`, par))
          .map((f) => ({ id: Number(f['id']), nombre: String(f['nombre']), pedidos: ent(f['pedidos']), ahorro: num(f['ahorro']), ticket: num(f['ticket']) }));
        return { ok: true, desde, hasta, con: g(1), sin: g(0), por_promo: porPromo };
      }

      if (cruce === 'perdidas') {
        const cb = (await filas(`SELECT b.tipo, COUNT(*) AS n, COALESCE(SUM(b.monto), 0) AS monto FROM control_bitacora b WHERE b.negocio_id = ? AND DATE(b.creado_en) BETWEEN ? AND ?${suc ? ' AND b.sucursal_id = ?' : ''} GROUP BY b.tipo`, par))
          .map((f) => ({ tipo: String(f['tipo']), n: ent(f['n']), monto: num(f['monto']) }));
        const flag = (await filas("SELECT valor FROM ajustes WHERE negocio_id = ? AND clave = 'inventario_activo'", [nid]))[0];
        const invActivo = !!flag && String(flag['valor']) === '1';
        let mermas: { nombre: string; unidad: string; cantidad: number; valor: number }[] = [];
        let mermaTotal = 0;
        if (invActivo) {
          const cond = `m.negocio_id = ? AND DATE(m.creado_en) BETWEEN ? AND ?${suc ? ' AND m.sucursal_id = ?' : ''} AND m.tipo = 'merma'`;
          mermas = (await filas(`SELECT i.nombre, i.unidad, SUM(ABS(m.cantidad)) AS cantidad, COALESCE(SUM(ABS(m.cantidad) * m.costo), 0) AS valor FROM inv_movimientos m JOIN inv_insumos i ON i.id = m.insumo_id WHERE ${cond} GROUP BY i.id ORDER BY valor DESC LIMIT 10`, par))
            .map((f) => ({ nombre: String(f['nombre']), unidad: String(f['unidad']), cantidad: Math.round(Number(f['cantidad']) * 1000) / 1000, valor: num(f['valor']) }));
          mermaTotal = num((await filas(`SELECT COALESCE(SUM(ABS(m.cantidad) * m.costo), 0) AS v FROM inv_movimientos m WHERE ${cond}`, par))[0]?.['v']);
        }
        return { ok: true, desde, hasta, control: cb, inventario_activo: invActivo, mermas, merma_total: mermaTotal };
      }

      if (cruce === 'inventario') {
        const flag = (await filas("SELECT valor FROM ajustes WHERE negocio_id = ? AND clave = 'inventario_activo'", [nid]))[0];
        if (!flag || String(flag['valor']) !== '1') return { ok: true, activo: false };
        const sM = suc ? ' AND m.sucursal_id = ?' : '';
        const filasI = await filas(
          `SELECT i.id, i.nombre, i.unidad, i.minimo,
                  COALESCE((SELECT SUM(e.cantidad) FROM inv_existencias e WHERE e.insumo_id = i.id${suc ? ' AND e.sucursal_id = ?' : ''}), 0) AS existe,
                  COALESCE((SELECT SUM(ABS(m.cantidad)) FROM inv_movimientos m WHERE m.insumo_id = i.id AND m.tipo = 'consumo' AND DATE(m.creado_en) BETWEEN ? AND ?${sM}), 0) AS consumo
             FROM inv_insumos i WHERE i.negocio_id = ? AND i.activo = 1`,
          suc ? [sucFiltro, desde, hasta, sucFiltro, nid] : [desde, hasta, nid]);
        const lista = filasI.map((f) => {
          const existe = Math.round(Number(f['existe']) * 1000) / 1000, consumo = Number(f['consumo']), diario = consumo / dias;
          return { nombre: String(f['nombre']), unidad: String(f['unidad']), existe, minimo: Number(f['minimo']), diario: Math.round(diario * 100) / 100, dias_restan: diario > 0 ? Math.round((existe / diario) * 10) / 10 : null };
        }).filter((x) => x.diario > 0).sort((a, b) => (a.dias_restan ?? 1e9) - (b.dias_restan ?? 1e9)).slice(0, 15);
        return { ok: true, activo: true, desde, hasta, dias, lista };
      }

      if (cruce === 'reservas') {
        const horasP = (await filas(`SELECT HOUR(o.creado_en) AS h, COUNT(*) AS n, COALESCE(SUM(o.total), 0) AS vendido FROM ordenes o WHERE ${condO} GROUP BY h ORDER BY h`, par));
        const horasR = (await filas(`SELECT HOUR(r.inicio) AS h, COUNT(*) AS n, COALESCE(SUM(r.personas), 0) AS personas FROM reservas r WHERE r.negocio_id = ? AND DATE(r.inicio) BETWEEN ? AND ?${suc ? ' AND r.sucursal_id = ?' : ''} AND r.estado NOT IN ('cancelada') GROUP BY h ORDER BY h`, par));
        const est = (await filas(`SELECT r.estado, COUNT(*) AS n FROM reservas r WHERE r.negocio_id = ? AND DATE(r.inicio) BETWEEN ? AND ?${suc ? ' AND r.sucursal_id = ?' : ''} GROUP BY r.estado`, par));
        const total = est.reduce((a, f) => a + ent(f['n']), 0), noLlego = ent(est.find((f) => String(f['estado']) === 'no_llego')?.['n']);
        const hs = new Set<number>([...horasP.map((f) => ent(f['h'])), ...horasR.map((f) => ent(f['h']))]);
        const porHora = [...hs].sort((a, b) => a - b).map((h) => ({ h, pedidos: ent(horasP.find((f) => ent(f['h']) === h)?.['n']), vendido: num(horasP.find((f) => ent(f['h']) === h)?.['vendido']), reservas: ent(horasR.find((f) => ent(f['h']) === h)?.['n']), personas: ent(horasR.find((f) => ent(f['h']) === h)?.['personas']) }));
        return { ok: true, desde, hasta, por_hora: porHora, total, no_llego: noLlego, pct_no_llego: total > 0 ? Math.round((noLlego / total) * 100) : 0 };
      }

      if (cruce === 'personal') {
        const mapa = new Map<number, { id: number; nombre: string; rol: string; cobros: number; cobrado: number; controles: number; monto_control: number }>();
        const de = (u: unknown) => { const k = Number(u); if (!mapa.has(k)) mapa.set(k, { id: k, ...quien(k), cobros: 0, cobrado: 0, controles: 0, monto_control: 0 }); return mapa.get(k)!; };
        for (const f of await filas(`SELECT p.creado_por AS u, COUNT(*) AS n, COALESCE(SUM(p.monto), 0) AS monto FROM pagos p WHERE p.negocio_id = ? AND DATE(p.creado_en) BETWEEN ? AND ?${suc ? ' AND p.sucursal_id = ?' : ''} AND p.anulado = 0 AND p.creado_por IS NOT NULL GROUP BY p.creado_por`, par)) { const r = de(f['u']); r.cobros = ent(f['n']); r.cobrado = num(f['monto']); }
        for (const f of await filas(`SELECT b.usuario_id AS u, COUNT(*) AS n, COALESCE(SUM(b.monto), 0) AS monto FROM control_bitacora b WHERE b.negocio_id = ? AND DATE(b.creado_en) BETWEEN ? AND ?${suc ? ' AND b.sucursal_id = ?' : ''} GROUP BY b.usuario_id`, par)) { const r = de(f['u']); r.controles = ent(f['n']); r.monto_control = num(f['monto']); }
        const lista = [...mapa.values()].map((r) => ({ ...r, pct: r.cobrado > 0 ? Math.round((r.monto_control / r.cobrado) * 1000) / 10 : null })).sort((a, b) => b.monto_control - a.monto_control);
        return { ok: true, desde, hasta, lista };
      }

      if (cruce === 'hora') {
        const filasH = await filas(
          `SELECT HOUR(o.creado_en) AS h, COUNT(*) AS pedidos, COALESCE(AVG(t.duracion_seg), 0) / 60 AS min, COALESCE(SUM(t.resultado = 'atrasado'), 0) AS atrasados, COUNT(t.id) AS entregas
             FROM ordenes o LEFT JOIN tiempos_pedido t ON t.orden_id = o.id WHERE ${condO} GROUP BY h ORDER BY h`, par);
        return { ok: true, desde, hasta, por_hora: filasH.map((f) => ({ h: ent(f['h']), pedidos: ent(f['pedidos']), min: Math.round(Number(f['min']) * 10) / 10, atrasados: ent(f['atrasados']), entregas: ent(f['entregas']) })) };
      }

      if (cruce === 'clientes') {
        const f = await filas(
          `SELECT x.con, COUNT(*) AS clientes, SUM(x.n >= 2) AS regresan FROM (
             SELECT o.telefono, MAX(o.desc_promo > 0) AS con, COUNT(*) AS n FROM ordenes o WHERE ${condO} AND o.telefono IS NOT NULL AND o.telefono <> '' GROUP BY o.telefono) x GROUP BY x.con`, par);
        const g = (v: number) => { const r = f.find((y) => Number(y['con']) === v); const c = ent(r?.['clientes']); return { clientes: c, regresan: ent(r?.['regresan']), pct: c > 0 ? Math.round((ent(r?.['regresan']) / c) * 100) : 0 }; };
        return { ok: true, desde, hasta, con: g(1), sin: g(0) };
      }

      throw fallo('Cruce desconocido.');
    }

    throw fallo('Sección desconocida.');
  });
}
