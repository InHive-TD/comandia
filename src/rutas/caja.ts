/**
 * Caja (roles caja, admin y gerente): cobrar pedidos, propinas y resumen del día.
 *
 *   GET  /caja?fecha=AAAA-MM-DD (opcional, por defecto hoy)
 *        → pedidos del día con su saldo, sus pagos y un resumen (ventas, propinas, por método).
 *   POST /caja { accion: 'cobrar', orden_id, metodo, monto?, propina? }
 *        /caja { accion: 'anular', pago_id }
 *
 * Cobrar es independiente de entregar: se puede pagar antes de que esté listo o entregar sin haber cobrado todavía.
 * La propina se guarda aparte de la venta. Con tarjeta se suma una comisión al cliente (la configura cada proveedor de terminales).
 */
import type { FastifyInstance } from 'fastify';
import { cuerpoJson, exigirMetodo, requerirRol, type Usuario } from '../auth.js';
import { puedeCobrar } from '../permisos.js';
import { cajaDe, calcularComision, type CajaCfg, type Comision } from '../cajaCfg.js';
import { leerMp, type Pas } from '../mercadoPago.js';
import { abrirTurno, terminalesVisibles, turnoAbierto } from '../cajaTurnos.js';
import { aplicarCupon, cuponDeOrden, cuponesEncendidos, quitarCupon } from '../cupones.js';
import { MOTIVOS, aplicarDescuento, puede, quitarDescuento } from '../control.js';
import { ErrorHttp, fallo } from '../errores.js';
import { actualizarPagado, contexto, enTransaccion, montoPagado, redondear, textoTurno, type Cx } from '../ordenes.js';

const METODOS = ['efectivo', 'tarjeta', 'transferencia'] as const;

/** Lee un importe de dinero: vacío = 0; debe ser número entre 0 y `max`. */
function dineroValido(v: unknown, nombre: string, max: number): number {
  if (v === null || v === undefined || v === '') return 0;
  const num = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : Number.NaN;
  if (!Number.isFinite(num)) throw fallo(`El campo "${nombre}" debe ser un número.`);
  const r = redondear(num);
  if (r < 0 || r > max) throw fallo(`El campo "${nombre}" no es válido.`);
  return r;
}

/** ¿Es una fecha real "AAAA-MM-DD"? */
function fechaValida(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

interface Pago {
  id: number;
  monto: number;
  propina: number;
  comision: number;
  metodo: string;
  anulado: boolean;
  hora: string;
  cobro: unknown;
  terminal: string | null;   // terminal de tarjeta con la que se cobró
  ref: string | null;        // últimos dígitos de la transacción con tarjeta
  partes: { nombre: string; unidades: number }[];   // qué platillos cubrió (si se cobró por plato o por platillo)
}

/** Resultado de un cobro de prueba (ver `soloCalcular`): nada se guarda. */
export class CobroCalculado extends Error {
  constructor(public readonly monto: number, public readonly propina: number, public readonly comision: number, public readonly metodo: string, public readonly terminalId: number | null) { super('cobro calculado'); }
}
export interface OpcionesCobro {
  /** Valida todo y calcula lo que se cobraría, sin guardar: lanza CobroCalculado (así «iniciar» un cobro por terminal conectada usa las mismas reglas). */
  soloCalcular?: boolean;
  /** Pago confirmado por una terminal conectada: id de la orden de Mercado Pago y últimos dígitos (si los trae). */
  mp?: { orderId: string; ref: string | null };
}

/** Registra un cobro (efectivo, tarjeta o transferencia) con todas las reglas de turno, terminal y cuenta dividida. */
export async function registrarCobro(c: Cx, usuario: Usuario, cfgCaja: CajaCfg, datos: Record<string, unknown>, op: OpcionesCobro = {}) {
    const ordenId = Number(datos['orden_id'] ?? 0) || 0;
    const metodo = String(datos['metodo'] ?? '');
    if (!(METODOS as readonly string[]).includes(metodo)) throw fallo('Elige cómo pagó: efectivo, tarjeta o transferencia.');
    const propina = dineroValido(datos['propina'] ?? 0, 'propina', 100000);
    if (!cfgCaja.propina && propina > 0) throw fallo('Las propinas están desactivadas en esta sucursal.');

    return enTransaccion(c, async (t) => {
      const o = (await t.filas('SELECT estado, total, sucursal_id FROM ordenes WHERE id = ? AND negocio_id = ? FOR UPDATE', [ordenId, t.nid]))[0];
      if (!o) throw fallo('Ese pedido ya no existe.', 404);
      if (o['estado'] === 'cancelada') throw fallo('Ese pedido está cancelado: no se puede cobrar.', 409);
      const saldo = redondear(Number(o['total']) - (await montoPagado(t, ordenId)));
      if (saldo <= 0.004) throw fallo('Ese pedido ya está pagado. Recarga la pantalla.', 409);
      // Cuenta dividida por plato o por platillo: se cobran las piezas elegidas. Sin "items": todo lo que falta, o "monto" (una parte).
      const partes: { item_id: number; unidades: number; monto: number }[] = [];
      let montoItems: number | null = null;
      if (Array.isArray(datos['items']) && datos['items'].length > 0) {
        const renglones = await t.filas('SELECT id, cantidad, precio_unitario, extras_precio, desc_promo FROM orden_items WHERE orden_id = ? FOR UPDATE', [ordenId]);
        const ya = new Map<number, number>();
        for (const x of await t.filas('SELECT pi.item_id, SUM(pi.unidades) AS u FROM pago_items pi JOIN pagos p ON p.id = pi.pago_id WHERE p.orden_id = ? AND p.anulado = 0 GROUP BY pi.item_id', [ordenId])) ya.set(Number(x['item_id']), Number(x['u']));
        const pedido = new Map<number, number>();
        for (const it of datos['items'] as unknown[]) {
          const o = it as Record<string, unknown>;
          const iid = Math.trunc(Number(o?.['item_id'])), u = Math.trunc(Number(o?.['unidades']));
          if (!Number.isFinite(iid) || !Number.isFinite(u) || u < 1) throw fallo('La selección de platillos no es válida.');
          pedido.set(iid, (pedido.get(iid) ?? 0) + u);
        }
        let suma = 0;
        for (const [iid, u] of pedido) {
          const r = renglones.find((x) => Number(x['id']) === iid);
          if (!r) throw fallo('Uno de los platillos ya no está en el pedido. Recarga la pantalla.', 409);
          const quedan = Number(r['cantidad']) - (ya.get(iid) ?? 0);
          if (u > quedan) throw fallo('Uno de los platillos ya se había cobrado. Recarga la pantalla.', 409);
          const m = redondear(u * (Number(r['precio_unitario']) + Number(r['extras_precio']) - Number(r['desc_promo']) / Number(r['cantidad'])));   // precio ya con la promoción
          suma += m;
          partes.push({ item_id: iid, unidades: u, monto: m });
        }
        // Si con esto queda todo cobrado, se cobra el saldo exacto (cualquier diferencia de centavos se absorbe aquí)
        const todo = renglones.every((r) => Number(r['cantidad']) - (ya.get(Number(r['id'])) ?? 0) - (pedido.get(Number(r['id'])) ?? 0) <= 0);
        montoItems = todo ? saldo : Math.min(redondear(suma), saldo);
      }
      const monto = montoItems !== null ? montoItems : datos['monto'] !== undefined && datos['monto'] !== null && datos['monto'] !== '' ? dineroValido(datos['monto'], 'monto', 100000) : saldo;
      if (monto <= 0 || monto > saldo + 0.004) {
        throw fallo(`El monto debe ser mayor a cero y no pasar de lo que falta por pagar (${saldo.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}).`);
      }
      // Turnos de caja (si el negocio los usa): el cobro queda ligado al turno de quien cobra. Solo el efectivo exige tenerlo abierto.
      let turnoId: number | null = null;
      let miTurno: Record<string, unknown> | null = null;
      if (cfgCaja.turnos) {
        let tr = await turnoAbierto(t, cfgCaja, usuario);
        if (!tr && !cfgCaja.pedir_fondo && (cfgCaja.modo !== 'cajas' || usuario.rol === 'repartidor')) {
          await abrirTurno(t, cfgCaja, usuario, 0, null);   // caja compartida / personal sin fondo: se abre sola con el primer cobro
          tr = await turnoAbierto(t, cfgCaja, usuario);
        }
        if (!tr && metodo === 'efectivo') throw new ErrorHttp(409, 'turno_requerido', 'Abre tu turno de caja para cobrar en efectivo.');
        turnoId = tr ? Number(tr['id']) : null;
        miTurno = tr;
      }
      // Terminal de tarjeta (si el negocio las registra): se elige entre las que esta persona puede usar
      let terminalId: number | null = null;
      let terminalTipo = 'manual';
      let comProveedor: Comision | null = null;
      let pasTerminal: Pas = 'mercadopago';
      if (cfgCaja.terminales && metodo === 'tarjeta') {
        const vis = await terminalesVisibles(t, cfgCaja, usuario, miTurno);
        if (vis.length > 0) {
          const pedida = Number(datos['terminal_id'] ?? 0) || 0;
          if (pedida > 0) {
            if (!vis.some((x) => x.id === pedida)) throw fallo('Esa terminal no está disponible para ti.');
            terminalId = pedida;
          } else if (vis.length === 1) terminalId = vis[0]!.id;
          else throw fallo('Elige la terminal con la que se cobró.');
          const tv = vis.find((x) => x.id === terminalId);
          terminalTipo = tv?.tipo ?? 'manual';
          comProveedor = tv?.comision ?? null;
          pasTerminal = tv?.pasarela ?? 'mercadopago';
        }
      }
      if (terminalTipo === 'conectada' && !op.mp) throw fallo('Esa terminal es conectada: el cobro se envía a la terminal desde la pantalla de cobro.');
      // Comisión de tarjeta: la del proveedor de la terminal (Mercado Pago si es conectada); sin comisión configurada, no se cobra
      let comision = 0;
      if (metodo === 'tarjeta') comision = calcularComision(monto, (terminalTipo === 'conectada' ? (await leerMp(t.nid, pasTerminal)).comision : comProveedor) ?? { activa: false, fija: 0, pct: 0 });
      if (op.soloCalcular) throw new CobroCalculado(monto, propina, comision, metodo, terminalId);
      // Últimos dígitos de la transacción con tarjeta (si el negocio los pide)
      let refTarjeta: string | null = null;
      if (metodo === 'tarjeta' && cfgCaja.ref_tarjeta !== 'no' && terminalTipo === 'manual') {   // las terminales conectadas ya devuelven su propio folio
        const r = String(datos['ref_tarjeta'] ?? '').trim();
        if (r === '') { if (cfgCaja.ref_tarjeta === 'obligatorio') throw fallo('Captura los últimos dígitos de la transacción (los que muestra la terminal).'); }
        else if (!/^\d{4,6}$/.test(r)) throw fallo('Los últimos dígitos son de 4 a 6 números.');
        else refTarjeta = r;
      }
      if (op.mp) refTarjeta = op.mp.ref;
      const ins = await t.ejecutar(
        'INSERT INTO pagos (negocio_id, sucursal_id, orden_id, monto, propina, comision, metodo, creado_por, turno_id, terminal_id, caja_id, ref_tarjeta, mp_order_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [t.nid, Number(o['sucursal_id']), ordenId, monto.toFixed(2), propina.toFixed(2), comision.toFixed(2), metodo, usuario.id, turnoId, terminalId, miTurno && miTurno['caja_id'] !== null ? Number(miTurno['caja_id']) : null, refTarjeta, op.mp ? op.mp.orderId : null],
      );
      for (const pt of partes) await t.ejecutar('INSERT INTO pago_items (pago_id, item_id, unidades, monto) VALUES (?, ?, ?, ?)', [ins.insertId, pt.item_id, pt.unidades, pt.monto.toFixed(2)]);
      const pagado = await actualizarPagado(t, ordenId);
      return { ok: true, pagado, saldo: redondear(saldo - monto), comision };
    });
}

export async function rutasCaja(app: FastifyInstance): Promise<void> {
  app.route({
    method: ['GET', 'POST'],
    url: '/caja',
    handler: async (req) => {
      const usuario = await requerirRol(req, 'caja', 'admin', 'gerente', 'mesero');
      const c = contexto(req);
      const cfgCaja = await cajaDe(c.nid, c.sid);
      if (!(await puedeCobrar(usuario, cfgCaja.mesero_cobra))) throw new ErrorHttp(403, 'sin_permiso', 'No tienes permiso para hacer esto.');

      // ------------------------------------------------------------ GET
      if (req.method === 'GET') {
        let fecha = String((req.query as Record<string, unknown>)['fecha'] ?? '');
        if (fecha === '') fecha = String((await c.filas('SELECT CURDATE() AS f'))[0]?.['f']);
        else if (!fechaValida(fecha)) throw fallo('La fecha no es válida.');

        const ordenes = await c.filas(
          `SELECT id, fecha_turno, turno, nombre_cliente, estado, total, modalidad, repartidor_id, reparto_salida_en, mesa, mesa_zona, origen, creado_en, telefono, pago_previsto, direccion, referencias, costo_envio, descuento, desc_promo
             FROM ordenes WHERE negocio_id = ? AND sucursal_id = ? AND fecha_turno = ? ORDER BY turno DESC LIMIT 500`,
          [c.nid, c.sid, fecha],
        );

        const pagosPorOrden = new Map<number, Pago[]>();
        const itemsPorOrden = new Map<number, { combo: string | null; cantidad: number; nombre: unknown; id: number; plato: number; llevar: boolean; unitario: number; extras: string[]; pagadas: number }[]>();
        const cambiosPorOrden = new Map<number, { detalle: unknown; hora: unknown; tras_entrega: boolean }[]>();
        const promosPorOrden = new Map<number, { nombre: string; ahorro: number }[]>();
        if (ordenes.length > 0) {
          const pids = ordenes.map((o) => Number(o['id']));
          for (const x of await c.filas(`SELECT orden_id, nombre, SUM(ahorro) AS a FROM orden_promos WHERE orden_id IN (${pids.map(() => '?').join(',')}) GROUP BY orden_id, promo_id, nombre`, pids)) {
            promosPorOrden.set(Number(x['orden_id']), [...(promosPorOrden.get(Number(x['orden_id'])) ?? []), { nombre: String(x['nombre']), ahorro: Number(x['a']) }]);
          }
        }
        const cuponPorOrden = new Map<number, { codigo: string; monto: number }>();
        for (const o of ordenes) { const k = await cuponDeOrden(c, Number(o['id'])); if (k) cuponPorOrden.set(Number(o['id']), k); }
        const descPorOrden = new Map<number, Record<string, unknown>[]>();
        if (cfgCaja.control && ordenes.length > 0) {
          const dids = ordenes.map((o) => Number(o['id']));
          const ds = await c.filas(
            `SELECT d.id, d.orden_id, d.item_id, d.tipo, d.valor, d.monto, d.motivo, u.nombre AS autorizo, i.nombre_producto AS platillo
               FROM orden_descuentos d LEFT JOIN usuarios u ON u.id = d.usuario_id LEFT JOIN orden_items i ON i.id = d.item_id
              WHERE d.negocio_id = ? AND d.anulado = 0 AND d.tipo <> 'cupon' AND d.orden_id IN (${dids.map(() => '?').join(',')}) ORDER BY d.id`,
            [c.nid, ...dids],
          );
          for (const d of ds) descPorOrden.set(Number(d['orden_id']), [...(descPorOrden.get(Number(d['orden_id'])) ?? []), { ...d, id: Number(d['id']), valor: Number(d['valor']), monto: Number(d['monto']) }]);
        }
        if (ordenes.length > 0) {
          const ids = ordenes.map((o) => Number(o['id']));
          const marcas = ids.map(() => '?').join(',');
          const pagos = await c.filas(
            `SELECT p.id, p.orden_id, p.monto, p.propina, p.comision, p.metodo, p.anulado, p.ref_tarjeta, DATE_FORMAT(p.creado_en, '%H:%i') AS hora, u.nombre AS cobro, ct.nombre AS terminal
               FROM pagos p LEFT JOIN usuarios u ON u.id = p.creado_por LEFT JOIN caja_terminales ct ON ct.id = p.terminal_id
              WHERE p.negocio_id = ? AND p.orden_id IN (${marcas}) ORDER BY p.id`,
            [c.nid, ...ids],
          );
          for (const p of pagos) {
            const k = Number(p['orden_id']);
            pagosPorOrden.set(k, [
              ...(pagosPorOrden.get(k) ?? []),
              { id: Number(p['id']), monto: Number(p['monto']), propina: Number(p['propina']), comision: Number(p['comision']), metodo: String(p['metodo']), anulado: Boolean(Number(p['anulado'])), hora: String(p['hora']), cobro: p['cobro'], terminal: p['terminal'] === null || p['terminal'] === undefined ? null : String(p['terminal']), ref: p['ref_tarjeta'] === null || p['ref_tarjeta'] === undefined ? null : String(p['ref_tarjeta']), partes: [] },
            ]);
          }
          // Renglones con su precio y cuántas piezas ya se pagaron (para cobrar por plato o por platillo)
          const extrasDe = new Map<number, string[]>();
          for (const x of await c.filas(`SELECT e.item_id, e.nombre FROM orden_item_extras e JOIN orden_items i ON i.id = e.item_id WHERE i.orden_id IN (${marcas}) ORDER BY e.id`, ids)) {
            const k = Number(x['item_id']);
            extrasDe.set(k, [...(extrasDe.get(k) ?? []), String(x['nombre'])]);
          }
          const pagadasDe = new Map<number, number>();
          const partesDe = new Map<number, { item_id: number; unidades: number }[]>();
          for (const x of await c.filas(`SELECT pi.item_id, pi.unidades, p.id AS pago_id, p.anulado FROM pago_items pi JOIN pagos p ON p.id = pi.pago_id WHERE p.orden_id IN (${marcas})`, ids)) {
            const k = Number(x['item_id']);
            if (!Number(x['anulado'])) pagadasDe.set(k, (pagadasDe.get(k) ?? 0) + Number(x['unidades']));
            const pk = Number(x['pago_id']);
            partesDe.set(pk, [...(partesDe.get(pk) ?? []), { item_id: k, unidades: Number(x['unidades']) }]);
          }
          const nombreItem = new Map<number, string>();
          for (const i of await c.filas(`SELECT id, orden_id, plato, llevar, cantidad, nombre_producto, precio_unitario, extras_precio, desc_promo, combo_nombre FROM orden_items WHERE orden_id IN (${marcas}) ORDER BY plato, id`, ids)) {
            const k = Number(i['orden_id']);
            const iid = Number(i['id']);
            nombreItem.set(iid, String(i['nombre_producto']));
            itemsPorOrden.set(k, [...(itemsPorOrden.get(k) ?? []), {
              cantidad: Number(i['cantidad']), nombre: i['nombre_producto'], combo: i['combo_nombre'] === null ? null : String(i['combo_nombre']),
              id: iid, plato: Number(i['plato']), llevar: Boolean(Number(i['llevar'])), unitario: redondear(Number(i['precio_unitario']) + Number(i['extras_precio']) - Number(i['desc_promo']) / Number(i['cantidad'])),
              extras: extrasDe.get(iid) ?? [], pagadas: Math.min(Number(i['cantidad']), pagadasDe.get(iid) ?? 0),
            }]);
          }
          for (const lista of pagosPorOrden.values()) for (const pg of lista) pg.partes = (partesDe.get(pg.id) ?? []).map((x) => ({ nombre: nombreItem.get(x.item_id) ?? 'Platillo', unidades: x.unidades }));
          for (const x of await c.filas(`SELECT orden_id, detalle, despues_de_entrega, DATE_FORMAT(creado_en, '%H:%i') AS hora FROM orden_cambios WHERE orden_id IN (${marcas}) ORDER BY id`, ids)) {
            const k = Number(x['orden_id']);
            cambiosPorOrden.set(k, [...(cambiosPorOrden.get(k) ?? []), { detalle: x['detalle'], hora: x['hora'], tras_entrega: Boolean(Number(x['despues_de_entrega'])) }]);
          }
        }

        const porMetodo: Record<string, { monto: number; propina: number; comision: number; n: number }> = {};
        for (const m of METODOS) porMetodo[m] = { monto: 0, propina: 0, comision: 0, n: 0 };
        const porTerminal = new Map<string, { terminal: string; n: number; monto: number; propina: number }>();
        const resumen = { cobrado: 0, propinas: 0, por_cobrar: 0, n_por_cobrar: 0, entregadas_sin_pagar: 0, por_metodo: porMetodo };

        const salida = ordenes.map((o) => {
          const id = Number(o['id']);
          const pagos = pagosPorOrden.get(id) ?? [];
          const vigentes = pagos.filter((p) => !p.anulado);
          const pagadoMonto = redondear(vigentes.reduce((s, p) => s + p.monto, 0));
          const propina = redondear(vigentes.reduce((s, p) => s + p.propina, 0));
          const total = Number(o['total']);
          const cancelada = o['estado'] === 'cancelada';
          const saldo = cancelada ? 0 : redondear(total - pagadoMonto); // negativo = pagó de más
          const devolver = cancelada ? pagadoMonto : Math.max(0, -saldo);

          for (const p of vigentes) {
            resumen.cobrado += p.monto;
            resumen.propinas += p.propina;
            if (p.metodo === 'tarjeta') {
              const nom = p.terminal ?? 'Sin terminal';
              const x = porTerminal.get(nom) ?? { terminal: nom, n: 0, monto: 0, propina: 0 };
              x.n++; x.monto = redondear(x.monto + p.monto); x.propina = redondear(x.propina + p.propina);
              porTerminal.set(nom, x);
            }
            const pm = porMetodo[p.metodo];
            if (pm) {
              pm.monto += p.monto;
              pm.propina += p.propina;
              pm.comision += p.comision;
              pm.n++;
            }
          }
          if (!cancelada && saldo > 0.004 && total > 0) {
            resumen.por_cobrar += saldo;
            resumen.n_por_cobrar++;
            if (o['estado'] === 'entregada') resumen.entregadas_sin_pagar++;
          }
          return {
            id, turno: textoTurno(String(o['fecha_turno']), o['turno'] === null ? null : Number(o['turno'])), cliente: o['nombre_cliente'], estado: o['estado'],
            modalidad: o['modalidad'], mesa: o['mesa'], mesa_zona: o['mesa_zona'], pago_previsto: o['pago_previsto'], repartidor_id: o['repartidor_id'] === null ? null : Number(o['repartidor_id']), en_camino: o['reparto_salida_en'] !== null, telefono: o['modalidad'] === 'recoger' || o['modalidad'] === 'domicilio' ? o['telefono'] : null, direccion: o['modalidad'] === 'domicilio' ? o['direccion'] : null, referencias: o['modalidad'] === 'domicilio' ? o['referencias'] : null, costo_envio: Number(o['costo_envio'] ?? 0), descuento: Number(o['descuento'] ?? 0), desc_promo: Number(o['desc_promo'] ?? 0), promos: promosPorOrden.get(id) ?? [], descuentos: descPorOrden.get(id) ?? [], cupon: cuponPorOrden.get(id) ?? null, origen: o['origen'],
            hora: String(o['creado_en']).slice(11, 16), total, pagado: pagadoMonto, propina, saldo, devolver: redondear(devolver),
            items: itemsPorOrden.get(id) ?? [], cambios: cambiosPorOrden.get(id) ?? [], // nota de "pedido modificado" (qué se cambió)
            pagos,
          };
        });
        resumen.cobrado = redondear(resumen.cobrado);
        resumen.propinas = redondear(resumen.propinas);
        resumen.por_cobrar = redondear(resumen.por_cobrar);
        return { ok: true, fecha, cupones: await cuponesEncendidos(c), control: cfgCaja.control ? { puede: { descuento: puede(cfgCaja, usuario, 'descuento'), cortesia: puede(cfgCaja, usuario, 'cortesia'), cancelar: puede(cfgCaja, usuario, 'cancelar') }, motivos: MOTIVOS } : null, ordenes: salida, resumen: { ...resumen, por_terminal: [...porTerminal.values()] } };
      }

      // ------------------------------------------------------------ POST
      exigirMetodo(req, 'POST');
      const datos = cuerpoJson(req);

      switch (String(datos['accion'] ?? '')) {
        case 'cobrar':
          return registrarCobro(c, usuario, cfgCaja, datos);

        case 'descuento':
          return { ok: true, ...(await aplicarDescuento(c, usuario, cfgCaja, datos)) };

        case 'cupon':
        case 'quitar_cupon': {
          const oid = Number(datos['orden_id'] ?? 0) || 0;
          if ((await c.filas('SELECT id FROM ordenes WHERE id = ? AND negocio_id = ? AND sucursal_id = ?', [oid, c.nid, c.sid])).length === 0) throw fallo('Ese pedido no existe en esta sucursal.', 404);
          return { ok: true, ...(datos['accion'] === 'cupon' ? await aplicarCupon(c, oid, datos['codigo'], usuario.id) : await quitarCupon(c, oid, usuario.id)) };
        }

        case 'quitar_descuento':
          return { ok: true, ...(await quitarDescuento(c, usuario, cfgCaja, datos)) };

        case 'anular': {
          const pagoId = Number(datos['pago_id'] ?? 0) || 0;
          const motivo = String(datos['motivo'] ?? '').trim().slice(0, 120);
          if (cfgCaja.turnos && motivo.length < 3) throw fallo('Escribe el motivo para anular el pago.');
          return enTransaccion(c, async (t) => {
            const p = (await t.filas('SELECT orden_id, anulado, turno_id, metodo, monto, propina FROM pagos WHERE id = ? AND negocio_id = ? FOR UPDATE', [pagoId, t.nid]))[0];
            if (!p) throw fallo('Ese pago ya no existe.', 404);
            if (Number(p['anulado']) === 0) {
              // Un pago de un turno ya cerrado solo lo anula un gerente o el dueño; la devolución en efectivo sale del turno vigente
              let devolucion = false;
              if (p['turno_id'] !== null) {
                const tp = (await t.filas('SELECT estado FROM caja_turnos WHERE id = ?', [p['turno_id']]))[0];
                if (tp && tp['estado'] === 'cerrado') {
                  if (!['admin', 'gerente'].includes(usuario.rol)) throw new ErrorHttp(403, 'sin_permiso', 'Ese cobro es de un turno ya cerrado: solo un gerente o el dueño puede anularlo.');
                  devolucion = p['metodo'] === 'efectivo';
                }
              }
              await t.ejecutar('UPDATE pagos SET anulado = 1, anulado_en = NOW(), anulado_por = ?, anulado_motivo = ? WHERE id = ? AND negocio_id = ?', [usuario.id, motivo || null, pagoId, t.nid]);
              if (devolucion) {
                const vig = await turnoAbierto(t, cfgCaja, usuario);
                if (vig) await t.ejecutar("INSERT INTO caja_movimientos (negocio_id, turno_id, tipo, monto, motivo, creado_por) VALUES (?, ?, 'devolucion', ?, ?, ?)", [t.nid, vig['id'], (Number(p['monto']) + Number(p['propina'])).toFixed(2), `Pago anulado de un turno cerrado${motivo ? ': ' + motivo : ''}`.slice(0, 120), usuario.id]);
              }
            }
            await actualizarPagado(t, Number(p['orden_id']));
            return { ok: true };
          });
        }

        default:
          throw fallo('Acción desconocida.');
      }
    },
  });
}
