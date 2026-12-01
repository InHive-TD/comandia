/**
 * Mercado Pago Point (terminales conectadas): configuración de la empresa y cliente de la API de Orders.
 *
 *   ajustes.mp_cfg → JSON { modo, token (cifrado), secreto (cifrado) }  — una cuenta de Mercado Pago por empresa.
 *
 * Modos:  apagado · simulacion (no llama a Mercado Pago: se aprueba o rechaza a mano) · prueba (credenciales de prueba, terminal virtual)
 *         · produccion (cobros reales).
 * El token nunca sale del servidor: a la pantalla solo llegan los últimos 4 caracteres.
 * La URL base se puede cambiar con MP_API_BASE (solo para pruebas internas contra un servidor simulado).
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { ejecutar, filas } from './db.js';
import { ErrorHttp, fallo } from './errores.js';
import { cifrar, descifrar } from './secreto.js';
import { limpiarComision, type Comision } from './cajaCfg.js';

export type ModoMp = 'apagado' | 'simulacion' | 'prueba' | 'produccion';
/** Proveedores de terminales conectadas. Cada uno guarda su configuración en ajustes (mp_cfg · stripe_cfg · clip_cfg) con el mismo formato. */
export type Pas = 'mercadopago' | 'stripe' | 'clip';
export const PASARELAS: readonly Pas[] = ['mercadopago', 'stripe', 'clip'];
export const NOMBRE_PAS: Record<Pas, string> = { mercadopago: 'Mercado Pago', stripe: 'Stripe Terminal', clip: 'Clip' };
const CLAVES: Record<Pas, string> = { mercadopago: 'mp_cfg', stripe: 'stripe_cfg', clip: 'clip_cfg' };
/** Clip no tiene modo de prueba. */
export const modosDe = (p: Pas): readonly string[] => (p === 'clip' ? ['apagado', 'simulacion', 'produccion'] : MODOS_MP);
export const esPas = (v: unknown): v is Pas => typeof v === 'string' && (PASARELAS as readonly string[]).includes(v);
export const MODOS_MP: readonly string[] = ['apagado', 'simulacion', 'prueba', 'produccion'];

export interface MpCfg { modo: ModoMp; token: string | null; secreto: string | null; /** Comisión propia de las terminales de Mercado Pago; null = usa la general de la caja. */ comision: Comision | null }

const base = (): string => (process.env['MP_API_BASE'] ?? 'https://api.mercadopago.com').replace(/\/+$/, '');

export async function leerMp(negocioId: number, pas: Pas = 'mercadopago'): Promise<MpCfg> {
  const f = (await filas('SELECT valor FROM ajustes WHERE negocio_id = ? AND clave = ?', [negocioId, CLAVES[pas]]))[0];
  const vacio: MpCfg = { modo: 'apagado', token: null, secreto: null, comision: null };
  if (!f || typeof f['valor'] !== 'string') return vacio;
  try {
    const o = JSON.parse(f['valor']) as Record<string, unknown>;
    const quitar = async (v: unknown): Promise<string | null> => { if (typeof v !== 'string' || v === '') return null; try { return await descifrar(v); } catch { return null; } };
    return { modo: MODOS_MP.includes(String(o['modo'])) ? (o['modo'] as ModoMp) : 'apagado', token: await quitar(o['token']), secreto: await quitar(o['secreto']), comision: limpiarComision(o['comision']) };
  } catch { return vacio; }
}

/** Lo que se puede mostrar en pantalla: nunca el token ni el secreto completos. */
export async function estadoPublicoMp(negocioId: number, pas: Pas = 'mercadopago') {
  const c = await leerMp(negocioId, pas);
  return { modo: c.modo, tiene_token: c.token !== null, token_fin: c.token ? c.token.slice(-4) : null, tiene_secreto: c.secreto !== null, comision: c.comision };
}

export interface CambioMp { modo: ModoMp; token?: string; secreto?: string; quitar_token?: boolean; comision?: Comision | null }

export async function guardarMp(negocioId: number, cambio: CambioMp, pas: Pas = 'mercadopago'): Promise<void> {
  if (!modosDe(pas).includes(cambio.modo)) throw fallo(`Elige el modo de ${NOMBRE_PAS[pas]}.`);
  const actual = await leerMp(negocioId, pas);
  let token = actual.token;
  let secreto = actual.secreto;
  if (cambio.quitar_token) { token = null; secreto = null; }
  if (cambio.token !== undefined && cambio.token.trim() !== '') {
    const t = cambio.token.trim();
    if (/\s/.test(t) || t.length < (pas === 'clip' ? 8 : 20) || t.length > 300) throw fallo(`Esa credencial de ${NOMBRE_PAS[pas]} no parece válida. Cópiala completa, sin espacios.`);
    if (pas === 'mercadopago' && !/^(APP_USR|TEST)-/.test(t)) throw fallo('El Access Token de Mercado Pago empieza con «APP_USR-» o «TEST-». Revisa que no sea la Public Key.');
    if (pas === 'stripe' && !/^(sk|rk)_(test|live)_[A-Za-z0-9]+$/.test(t)) throw fallo('La clave secreta de Stripe empieza con «sk_test_», «sk_live_» o «rk_» (clave restringida). Revisa que no sea la clave pública (pk_).');
    token = t;
  }
  if (cambio.secreto !== undefined && cambio.secreto.trim() !== '') {
    const s = cambio.secreto.trim();
    if (/\s/.test(s) || s.length < 8 || s.length > 200) throw fallo('Esa clave secreta del webhook no parece válida.');
    secreto = s;
  }
  if ((cambio.modo === 'prueba' || cambio.modo === 'produccion') && token === null) throw fallo(`Para usar ${cambio.modo === 'prueba' ? 'el modo de prueba' : 'producción'} pega primero tu ${pas === 'stripe' ? 'clave secreta' : pas === 'clip' ? 'API Key' : 'Access Token'}.`);
  if (pas === 'clip' && cambio.modo === 'produccion' && secreto === null) throw fallo('Para cobrar con Clip pega también tu Secret Key.');
  if (pas === 'stripe' && token !== null && cambio.modo === 'prueba' && !token.includes('_test_')) throw fallo('El modo de prueba necesita una clave de prueba (sk_test_…).');
  if (pas === 'stripe' && token !== null && cambio.modo === 'produccion' && !token.includes('_live_')) throw fallo('Producción necesita una clave real (sk_live_…).');
  const valor = JSON.stringify({ modo: cambio.modo, token: token ? await cifrar(token) : '', secreto: secreto ? await cifrar(secreto) : '', comision: cambio.comision === undefined ? actual.comision : cambio.comision });
  await ejecutar('INSERT INTO ajustes (negocio_id, clave, valor) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor)', [negocioId, CLAVES[pas], valor]);
}

// ------------------------------------------------------------------ llamadas a la API

interface Respuesta { estado: number; json: Record<string, unknown> }

function mensajeDeError(estado: number, json: Record<string, unknown>): { codigo: string; mensaje: string } {
  const errores = Array.isArray(json['errors']) ? (json['errors'] as Record<string, unknown>[]) : [];
  const e0 = errores[0] ?? {};
  const cod = String(e0['code'] ?? json['error'] ?? '');
  const det = String(e0['message'] ?? json['message'] ?? '');
  if (estado === 401 || estado === 403) return { codigo: 'mp_token', mensaje: 'Mercado Pago rechazó el Access Token (inválido, vencido o de otra cuenta). Revísalo en Ajustes de caja.' };
  if (cod === 'already_queued_order_for_terminal') return { codigo: 'terminal_ocupada', mensaje: 'Esa terminal ya tiene un cobro pendiente. Termínalo o cancélalo en la terminal y vuelve a intentar.' };
  if (/terminal/i.test(cod) && /not|no/i.test(cod)) return { codigo: 'mp_terminal', mensaje: 'Mercado Pago no encontró esa terminal en tu cuenta. Revisa el identificador y que esté en modo PDV.' };
  return { codigo: 'mp_error', mensaje: `Mercado Pago respondió con un error${cod ? ` (${cod})` : ''}${det ? `: ${det}` : ''}.`.slice(0, 240) };
}

async function llamar(token: string, metodo: 'GET' | 'POST', ruta: string, cuerpo?: unknown, idem?: string, extra: Record<string, string> = {}): Promise<Respuesta> {
  const cab: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: 'application/json', ...extra };
  if (cuerpo !== undefined) cab['Content-Type'] = 'application/json';
  if (idem) cab['X-Idempotency-Key'] = idem;
  let r: Response;
  try {
    r = await fetch(base() + ruta, { method: metodo, headers: cab, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo), signal: AbortSignal.timeout(15000) });
  } catch {
    throw new ErrorHttp(502, 'mp_red', 'No se pudo conectar con Mercado Pago. Revisa la conexión a internet e inténtalo de nuevo.');
  }
  const texto = await r.text();
  let json: Record<string, unknown> = {};
  try { const p = texto === '' ? {} : JSON.parse(texto); json = p && typeof p === 'object' ? (p as Record<string, unknown>) : {}; } catch { /* respuesta sin JSON */ }
  if (r.status >= 400) {
    const m = mensajeDeError(r.status, json);
    throw new ErrorHttp(r.status === 409 ? 409 : r.status >= 500 ? 502 : 400, m.codigo, m.mensaje);
  }
  return { estado: r.status, json };
}

const exigirToken = (c: MpCfg): string => {
  if (!c.token) throw fallo('Falta el Access Token de Mercado Pago (Ajustes de caja → Mercado Pago).');
  return c.token;
};

export interface TerminalMp { id: string; modo: string; pos_id: string | null; tienda: string | null }

/** Terminales de la cuenta (solo las que están en modo PDV sirven para cobrar desde Comandia). */
export async function listarTerminalesMp(c: MpCfg): Promise<TerminalMp[]> {
  if (c.modo === 'simulacion') return [{ id: 'SIMULADA__0001', modo: 'PDV', pos_id: null, tienda: null }, { id: 'SIMULADA__0002', modo: 'PDV', pos_id: null, tienda: null }];
  const token = exigirToken(c);
  const salida: TerminalMp[] = [];
  for (let offset = 0; offset < 200; offset += 50) {
    const r = await llamar(token, 'GET', `/terminals/v1/list?limit=50&offset=${offset}`);
    const datos = (r.json['data'] as Record<string, unknown> | undefined)?.['terminals'];
    const lista = Array.isArray(datos) ? (datos as Record<string, unknown>[]) : [];
    for (const t of lista) salida.push({ id: String(t['id']), modo: String(t['operating_mode'] ?? ''), pos_id: t['pos_id'] === undefined ? null : String(t['pos_id']), tienda: t['store_id'] === undefined ? null : String(t['store_id']) });
    if (lista.length < 50) break;
  }
  return salida;
}

export interface OrdenMp { id: string; status: string; detalle: string; ref: string | null }

function leerOrden(j: Record<string, unknown>): OrdenMp {
  const pagos = (j['transactions'] as Record<string, unknown> | undefined)?.['payments'];
  const p = Array.isArray(pagos) ? (pagos[0] as Record<string, unknown> | undefined) : undefined;
  const pm = (p?.['payment_method'] ?? {}) as Record<string, unknown>;
  // Folio de la operación: lo primero numérico que traiga el pago (autorización o referencia); si no hay, queda vacío
  const candidatos = [p?.['authorization_code'], pm['authorization_code'], p?.['reference_id'], pm['reference_id']].map((x) => String(x ?? '').replace(/\D/g, ''));
  const num = candidatos.find((x) => x.length >= 4);
  return { id: String(j['id'] ?? ''), status: String(j['status'] ?? ''), detalle: String(j['status_detail'] ?? p?.['status_detail'] ?? ''), ref: num ? num.slice(-6) : null };
}

export async function crearOrdenMp(c: MpCfg, p: { terminalId: string; total: number; referencia: string; descripcion: string; idem: string; minutos: number }): Promise<OrdenMp> {
  const r = await llamar(exigirToken(c), 'POST', '/v1/orders', {
    type: 'point',
    external_reference: p.referencia.slice(0, 64),
    expiration_time: `PT${Math.max(1, Math.min(60, p.minutos))}M`,
    description: p.descripcion.slice(0, 150),
    transactions: { payments: [{ amount: p.total.toFixed(2) }] },
    config: { point: { terminal_id: p.terminalId, print_on_terminal: 'no_ticket' } },
  }, p.idem);
  return leerOrden(r.json);
}

export async function leerOrdenMp(c: MpCfg, orderId: string): Promise<OrdenMp> {
  const r = await llamar(exigirToken(c), 'GET', `/v1/orders/${encodeURIComponent(orderId)}`);
  return leerOrden(r.json);
}

/** Cancela una orden pendiente. Si ya está en la terminal, Mercado Pago lo hace de forma asíncrona (se confirma al consultar). */
export async function cancelarOrdenMp(c: MpCfg, orderId: string, idem: string): Promise<void> {
  await llamar(exigirToken(c), 'POST', `/v1/orders/${encodeURIComponent(orderId)}/cancel`, undefined, idem, { 'x-allow-cancelable-status': 'at_terminal' });
}

/** Solo con credenciales de prueba y la terminal virtual: fuerza un estado final. */
export async function simularOrdenMp(c: MpCfg, orderId: string, status: 'processed' | 'failed'): Promise<void> {
  await llamar(exigirToken(c), 'POST', `/v1/orders/${encodeURIComponent(orderId)}/events`, { status });
}

/** Prueba rápida de la conexión: pide la lista de terminales. */
export async function probarMp(c: MpCfg): Promise<number> {
  return (await listarTerminalesMp(c)).length;
}

export type Veredicto = 'pendiente' | 'pagado' | 'rechazado' | 'cancelado' | 'expirado';

/** Estado de una orden de Mercado Pago traducido a lo que Comandia necesita saber. */
export function veredicto(status: string): Veredicto {
  switch (status) {
    case 'processed': return 'pagado';
    case 'failed': return 'rechazado';
    case 'canceled': case 'cancelled': case 'refunded': return 'cancelado';
    case 'expired': return 'expirado';
    default: return 'pendiente';   // created, at_terminal, action_required…
  }
}

/** Firma del webhook (x-signature: "ts=...,v1=..."): HMAC-SHA256 de "id:<id>;request-id:<x-request-id>;ts:<ts>;" con la clave secreta. */
export function firmaValida(secreto: string, firma: string, requestId: string, dataId: string): boolean {
  const partes = Object.fromEntries(firma.split(',').map((x) => x.trim().split('=') as [string, string]));
  const ts = partes['ts'], v1 = partes['v1'];
  if (!ts || !v1) return false;
  const esperado = createHmac('sha256', secreto).update(`id:${dataId.toLowerCase()};request-id:${requestId};ts:${ts};`).digest('hex');
  const a = Buffer.from(esperado), b = Buffer.from(v1);
  return a.length === b.length && timingSafeEqual(a, b);
}
