/**
 * Cobros enviados a una terminal conectada (Mercado Pago Point). Un renglón de caja_mp_cobros por intento.
 *
 *   iniciar  → se validan las mismas reglas que un cobro normal (registrarCobro en modo «solo calcular»), se manda la orden a la terminal
 *   consultar→ pregunta a Mercado Pago (o lo recibe del webhook) y, si se aprobó, registra el pago UNA sola vez
 *   cancelar / simular (solo simulación y pruebas)
 *
 * Estados: creado · en_terminal · cancelando · pagado · rechazado · cancelado · expirado · sin_registrar (se cobró en la terminal pero el pago no se pudo anotar)
 */
import { randomUUID } from 'node:crypto';
import type { Usuario } from './auth.js';
import { cajaDe, type CajaCfg } from './cajaCfg.js';
import { ejecutar, filas } from './db.js';
import { ErrorHttp, fallo } from './errores.js';
import { esPas, leerMp, NOMBRE_PAS, type Pas, type Veredicto } from './mercadoPago.js';
import { cancelarCobro, crearCobro, leerCobro, simularCobro } from './pasarelasApi.js';
import { enTransaccion, redondear, type Cx } from './ordenes.js';
import { CobroCalculado, registrarCobro } from './rutas/caja.js';

type Fila = Record<string, unknown>;
export const MINUTOS_ORDEN = 3;
const MINUTOS_LIMITE = MINUTOS_ORDEN + 2;
const PENDIENTES = ['creado', 'en_terminal', 'cancelando'];
const esPendiente = (e: string): boolean => PENDIENTES.includes(e);

export interface CobroMp {
  id: number; estado: string; total: number; orden_id: number; terminal: string; detalle: string | null; modo: string;
  pendiente: boolean; puede_simular: boolean; segundos: number; pasarela: string; proveedor: string;
}

/** Proveedor del cobro (los anteriores a Stripe y Clip son de Mercado Pago). */
const pasDe = (f: Fila): Pas => (esPas(f['pasarela']) ? f['pasarela'] : 'mercadopago');
/** Identificador de la terminal en el proveedor (lector, número de serie…). */
const terminalPas = async (nid: number, f: Fila): Promise<string> => String((await filas('SELECT mp_terminal_id FROM caja_terminales WHERE id = ? AND negocio_id = ?', [f['terminal_id'], nid]))[0]?.['mp_terminal_id'] ?? '');

async function presentar(nid: number, f: Fila): Promise<CobroMp> {
  const t = (await filas('SELECT nombre FROM caja_terminales WHERE id = ? AND negocio_id = ?', [f['terminal_id'], nid]))[0];
  const estado = String(f['estado']);
  const modo = String(f['modo']);
  return {
    id: Number(f['id']), estado, total: Number(f['total']), orden_id: Number(f['orden_id']), terminal: t ? String(t['nombre']) : '', detalle: f['detalle'] === null ? null : String(f['detalle']),
    modo, pendiente: esPendiente(estado), puede_simular: esPendiente(estado) && (modo === 'simulacion' || modo === 'prueba'),
    segundos: Math.max(0, Number(f['edad'] ?? 0)), pasarela: pasDe(f), proveedor: NOMBRE_PAS[pasDe(f)],
  };
}

const cargar = async (nid: number, id: number): Promise<Fila> => {
  const f = (await filas('SELECT *, TIMESTAMPDIFF(SECOND, creado_en, NOW()) AS edad FROM caja_mp_cobros WHERE id = ? AND negocio_id = ?', [id, nid]))[0];
  if (!f) throw new ErrorHttp(404, 'validacion', 'Ese cobro ya no existe.');
  return f;
};

/** Valida con las reglas de siempre y manda el cobro a la terminal conectada elegida. */
export async function iniciarCobroMp(c: Cx, u: Usuario, cfgCaja: CajaCfg, datos: Record<string, unknown>): Promise<CobroMp> {
  const pedido = { ...datos, metodo: 'tarjeta' };
  let calc: CobroCalculado | null = null;
  try {
    await enTransaccion(c, (t) => registrarCobro(t, u, cfgCaja, pedido, { soloCalcular: true, mp: { orderId: 'x', ref: null } }));
  } catch (e) { if (e instanceof CobroCalculado) calc = e; else throw e; }
  if (!calc || calc.terminalId === null) throw fallo('Elige la terminal conectada con la que se cobra.');
  const term = (await filas('SELECT id, nombre, tipo, pasarela, mp_terminal_id FROM caja_terminales WHERE id = ? AND negocio_id = ?', [calc.terminalId, c.nid]))[0];
  if (!term || term['tipo'] !== 'conectada' || !term['mp_terminal_id']) throw fallo('Esa terminal no es una terminal conectada.');
  const pas: Pas = esPas(term['pasarela']) ? term['pasarela'] : 'mercadopago';
  const mp = await leerMp(c.nid, pas);
  if (mp.modo === 'apagado') throw fallo(`Los cobros con ${NOMBRE_PAS[pas]} no están activados (Ajustes de caja → Proveedores de terminales).`);
  const total = redondear(calc.monto + calc.propina + calc.comision);
  if (total < 1) throw fallo('El importe a cobrar es demasiado pequeño.');

  // Una terminal atiende un cobro a la vez, y un pedido no se cobra dos veces al mismo tiempo
  const ocupada = (await filas(`SELECT id FROM caja_mp_cobros WHERE negocio_id = ? AND estado IN ('creado','en_terminal','cancelando') AND creado_en > NOW() - INTERVAL ${MINUTOS_LIMITE} MINUTE AND (terminal_id = ? OR orden_id = ?) LIMIT 1`, [c.nid, term['id'], Number(datos['orden_id'])]))[0];
  if (ocupada) throw new ErrorHttp(409, 'terminal_ocupada', 'Esa terminal (o ese pedido) ya tiene un cobro en curso. Espera a que termine o cancélalo.');

  const idem = randomUUID();
  const ins = await ejecutar('INSERT INTO caja_mp_cobros (negocio_id, sucursal_id, orden_id, terminal_id, usuario_id, idem, modo, estado, total, carga, pasarela) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [c.nid, c.sid, Number(datos['orden_id']), term['id'], u.id, idem, mp.modo, 'creado', total.toFixed(2), JSON.stringify(pedido), pas]);
  const id = ins.insertId;
  try {
    let orderId: string;
    if (mp.modo === 'simulacion') orderId = 'SIM-' + idem.slice(0, 12);
    else orderId = await crearCobro(pas, mp, { terminalId: String(term['mp_terminal_id']), total, referencia: `cmd-${c.nid}-${id}`, descripcion: `Pedido ${Number(datos['orden_id'])}`, idem, minutos: MINUTOS_ORDEN });
    await ejecutar("UPDATE caja_mp_cobros SET mp_order_id = ?, estado = 'en_terminal' WHERE id = ?", [orderId, id]);
  } catch (e) {
    await ejecutar("UPDATE caja_mp_cobros SET estado = 'cancelado', detalle = ? WHERE id = ?", [(e as Error).message.slice(0, 230), id]);
    throw e;
  }
  return presentar(c.nid, await cargar(c.nid, id));
}

async function usuarioDe(nid: number, id: number, sid: number): Promise<Usuario> {
  const f = (await filas('SELECT id, nombre, usuario, rol, sucursal_id FROM usuarios WHERE id = ? AND negocio_id = ?', [id, nid]))[0];
  if (!f) throw fallo('El usuario que inició el cobro ya no existe.');
  return { id: Number(f['id']), nombre: String(f['nombre']), usuario: String(f['usuario']), rol: f['rol'] as Usuario['rol'], sucursalId: f['sucursal_id'] === null ? null : Number(f['sucursal_id']), sucursalesPermitidas: null, sucursalActiva: sid, alcance: null };
}

/** Aplica el resultado de Mercado Pago. Se puede llamar muchas veces (consulta, webhook): el pago se registra una sola vez. */
async function aplicar(nid: number, id: number, v: Veredicto, ref: string | null, detalle: string | null): Promise<void> {
  if (v === 'pendiente') return;
  await enTransaccion({ ejecutar, filas, nid, sid: 0 }, async (t) => {
    const f = (await t.filas('SELECT * FROM caja_mp_cobros WHERE id = ? AND negocio_id = ? FOR UPDATE', [id, nid]))[0];
    if (!f || !esPendiente(String(f['estado']))) return;
    if (v !== 'pagado') {
      await t.ejecutar('UPDATE caja_mp_cobros SET estado = ?, detalle = ? WHERE id = ?', [v, detalle, id]);
      return;
    }
    const ya = (await t.filas('SELECT id FROM pagos WHERE negocio_id = ? AND mp_order_id = ? LIMIT 1', [nid, f['mp_order_id']]))[0];
    if (ya) { await t.ejecutar("UPDATE caja_mp_cobros SET estado = 'pagado', pago_id = ? WHERE id = ?", [ya['id'], id]); return; }
    const sid = Number(f['sucursal_id']);
    try {
      const u = await usuarioDe(nid, Number(f['usuario_id']), sid);
      const cx: Cx = { ejecutar, filas, nid, sid };
      await registrarCobro(cx, u, await cajaDe(nid, sid), JSON.parse(String(f['carga'])) as Record<string, unknown>, { mp: { orderId: String(f['mp_order_id']), ref } });
      const p = (await filas('SELECT id FROM pagos WHERE negocio_id = ? AND mp_order_id = ? LIMIT 1', [nid, f['mp_order_id']]))[0];   // conexión aparte: el pago se guardó en su propia transacción
      await t.ejecutar("UPDATE caja_mp_cobros SET estado = 'pagado', pago_id = ? WHERE id = ?", [p ? p['id'] : null, id]);
    } catch (e) {
      // El dinero ya se cobró en la terminal pero el pago no se pudo anotar (por ejemplo, el pedido ya se había pagado de otra forma): queda a la vista
      await t.ejecutar("UPDATE caja_mp_cobros SET estado = 'sin_registrar', detalle = ? WHERE id = ?", [`Se cobró en la terminal pero no se pudo anotar: ${(e as Error).message}`.slice(0, 230), id]);
    }
  });
}

const ultimaConsulta = new Map<number, number>();

/** Estado actual del cobro; si sigue pendiente le pregunta a Mercado Pago (como mucho cada ~1.5 s por cobro). */
export async function consultarCobroMp(nid: number, id: number, sinEspera = false): Promise<CobroMp> {
  let f = await cargar(nid, id);
  if (esPendiente(String(f['estado']))) {
    const pas = pasDe(f);
    const mp = await leerMp(nid, pas);
    const ahora = Date.now();
    if (mp.modo !== 'simulacion' && f['mp_order_id'] && (sinEspera || ahora - (ultimaConsulta.get(id) ?? 0) > 1500)) {
      ultimaConsulta.set(id, ahora);
      try {
        const o = await leerCobro(pas, mp, String(f['mp_order_id']), await terminalPas(nid, f));
        await aplicar(nid, id, o.v, o.ref, o.detalle || null);
      } catch (e) {
        if (!(e instanceof ErrorHttp) || e.codigo === 'mp_token' || e.codigo === 'pas_token') throw e;   // un fallo pasajero de red no cierra el cobro: se vuelve a intentar
      }
      f = await cargar(nid, id);
    }
    if (esPendiente(String(f['estado'])) && Number(f['edad']) > MINUTOS_LIMITE * 60) {
      await aplicar(nid, id, 'expirado', null, 'Pasó el tiempo sin que se pagara en la terminal.');
      f = await cargar(nid, id);
    }
  }
  return presentar(nid, f);
}

export async function cancelarCobroMp(nid: number, id: number): Promise<CobroMp> {
  const f = await cargar(nid, id);
  if (!esPendiente(String(f['estado']))) return presentar(nid, f);
  const pas = pasDe(f);
  const mp = await leerMp(nid, pas);
  if (mp.modo === 'simulacion') await aplicar(nid, id, 'cancelado', null, 'Cancelado desde la caja.');
  else {
    try {
      await cancelarCobro(pas, mp, String(f['mp_order_id']), randomUUID(), await terminalPas(nid, f));
      await ejecutar("UPDATE caja_mp_cobros SET estado = 'cancelando', detalle = 'Cancelación solicitada…' WHERE id = ? AND estado IN ('creado','en_terminal')", [id]);
    } catch (e) {
      // Si ya no se puede cancelar (por ejemplo, ya se pagó), se consulta para reflejar lo que realmente pasó
      const r = await consultarCobroMp(nid, id);
      if (r.pendiente) throw e;
      return r;
    }
  }
  return consultarCobroMp(nid, id, true);
}

/** Solo en modo simulación o prueba: fuerza el resultado de un cobro pendiente. */
export async function simularCobroMp(nid: number, id: number, resultado: 'aprobado' | 'rechazado'): Promise<CobroMp> {
  const f = await cargar(nid, id);
  if (!esPendiente(String(f['estado']))) return presentar(nid, f);
  const pas = pasDe(f);
  const mp = await leerMp(nid, pas);
  if (mp.modo === 'simulacion') await aplicar(nid, id, resultado === 'aprobado' ? 'pagado' : 'rechazado', null, resultado === 'aprobado' ? null : 'Rechazado (simulado).');
  else if (mp.modo === 'prueba') await simularCobro(pas, mp, String(f['mp_order_id']), resultado, await terminalPas(nid, f));
  else throw fallo('Simular solo está disponible en los modos de simulación y de prueba.');
  return consultarCobroMp(nid, id, true);
}

/** Aviso (webhook) de Mercado Pago: se localiza el cobro por el id de la orden y se consulta el estado real. */
export async function avisoMp(nid: number, ordenMp: string): Promise<void> {
  const f = (await filas('SELECT id FROM caja_mp_cobros WHERE negocio_id = ? AND mp_order_id = ? LIMIT 1', [nid, ordenMp]))[0];
  if (f) await consultarCobroMp(nid, Number(f['id']), true);
}

/** Cobros pendientes de esta persona en esta sucursal (para retomar la espera si se recarga la pantalla). */
export async function pendientesDe(nid: number, sid: number, usuarioId: number): Promise<CobroMp[]> {
  const r = await filas(`SELECT *, TIMESTAMPDIFF(SECOND, creado_en, NOW()) AS edad FROM caja_mp_cobros WHERE negocio_id = ? AND sucursal_id = ? AND usuario_id = ? AND (estado IN ('creado','en_terminal','cancelando') OR (estado = 'sin_registrar' AND creado_en > NOW() - INTERVAL 15 MINUTE)) ORDER BY id DESC LIMIT 5`, [nid, sid, usuarioId]);
  const salida: CobroMp[] = [];
  for (const f of r) salida.push(await consultarCobroMp(nid, Number(f['id'])));
  return salida;
}

/** Últimos cobros por terminal conectada (para el administrador). */
export async function recientesMp(nid: number) {
  const r = await filas("SELECT c.id, c.sucursal_id, c.orden_id, c.estado, c.total, c.detalle, c.modo, DATE_FORMAT(c.creado_en, '%d/%m %H:%i') AS cuando, t.nombre AS terminal, u.nombre AS quien FROM caja_mp_cobros c LEFT JOIN caja_terminales t ON t.id = c.terminal_id LEFT JOIN usuarios u ON u.id = c.usuario_id WHERE c.negocio_id = ? ORDER BY c.id DESC LIMIT 15", [nid]);
  return r.map((f) => ({ id: Number(f['id']), orden_id: Number(f['orden_id']), estado: String(f['estado']), total: Number(f['total']), detalle: f['detalle'] === null ? null : String(f['detalle']), modo: String(f['modo']), cuando: String(f['cuando']), terminal: f['terminal'] === null ? '' : String(f['terminal']), quien: f['quien'] === null ? '' : String(f['quien']) }));
}
