/**
 * Terminales conectadas: una interfaz común para cada proveedor (Mercado Pago, Stripe Terminal, Clip).
 * Todos hacen lo mismo: crear el cobro en la terminal, consultarlo, cancelarlo, (en pruebas) simularlo y listar terminales.
 * El cobro siempre se confirma consultando al proveedor: los avisos (webhook) solo aceleran la consulta.
 *
 * URL base (solo para pruebas internas contra un servidor simulado): MP_API_BASE · STRIPE_API_BASE · CLIP_API_BASE.
 */
import { ErrorHttp, fallo } from './errores.js';
import { cancelarOrdenMp, crearOrdenMp, leerOrdenMp, listarTerminalesMp, simularOrdenMp, veredicto, type MpCfg, type Pas, type Veredicto } from './mercadoPago.js';

export interface DatosCobro { terminalId: string; total: number; referencia: string; descripcion: string; idem: string; minutos: number }
export interface EstadoCobro { v: Veredicto; ref: string | null; detalle: string }
export interface TerminalHallada { id: string; texto: string; ok: boolean }

const soloDigitos = (x: unknown): string | null => { const n = String(x ?? '').replace(/\D/g, ''); return n.length >= 4 ? n.slice(-6) : null; };

// ------------------------------------------------------------------ HTTP común
async function http(nombre: string, url: string, init: RequestInit): Promise<{ estado: number; json: Record<string, unknown> }> {
  let r: Response;
  try { r = await fetch(url, { ...init, signal: AbortSignal.timeout(15000) }); }
  catch { throw new ErrorHttp(502, 'pas_red', `No se pudo conectar con ${nombre}. Revisa la conexión a internet e inténtalo de nuevo.`); }
  const texto = await r.text();
  let json: Record<string, unknown> = {};
  try { const p = texto === '' ? {} : JSON.parse(texto); json = p && typeof p === 'object' ? (p as Record<string, unknown>) : {}; } catch { /* sin JSON */ }
  return { estado: r.status, json };
}

// ------------------------------------------------------------------ Stripe Terminal (integración «server-driven»: la API de Stripe, sin SDK)
const baseStripe = (): string => (process.env['STRIPE_API_BASE'] ?? 'https://api.stripe.com').replace(/\/+$/, '');

async function stripe(c: MpCfg, metodo: 'GET' | 'POST', ruta: string, form?: Record<string, string>, idem?: string): Promise<Record<string, unknown>> {
  if (!c.token) throw fallo('Falta la clave secreta de Stripe (Ajustes de caja → Proveedores de terminales → Stripe).');
  const cab: Record<string, string> = { Authorization: `Bearer ${c.token}`, Accept: 'application/json' };
  if (form) cab['Content-Type'] = 'application/x-www-form-urlencoded';
  if (idem) cab['Idempotency-Key'] = idem;
  const r = await http('Stripe', baseStripe() + ruta, { method: metodo, headers: cab, body: form ? new URLSearchParams(form).toString() : undefined });
  if (r.estado >= 400) {
    const e = (r.json['error'] ?? {}) as Record<string, unknown>;
    const cod = String(e['code'] ?? ''), msg = String(e['message'] ?? '');
    if (r.estado === 401 || r.estado === 403) throw new ErrorHttp(400, 'pas_token', 'Stripe rechazó la clave (inválida, vencida o sin permiso para Terminal). Revísala en Ajustes de caja.');
    if (cod === 'terminal_reader_busy') throw new ErrorHttp(409, 'terminal_ocupada', 'Ese lector ya tiene un cobro pendiente. Termínalo o cancélalo en el lector y vuelve a intentar.');
    if (cod === 'terminal_reader_offline') throw new ErrorHttp(409, 'terminal_apagada', 'El lector está apagado o sin internet.');
    if (cod === 'resource_missing') throw new ErrorHttp(400, 'pas_terminal', 'Stripe no encontró ese lector en tu cuenta. Revisa el ID (empieza con tmr_).');
    throw new ErrorHttp(r.estado >= 500 ? 502 : r.estado === 409 ? 409 : 400, 'pas_error', `Stripe respondió con un error${cod ? ` (${cod})` : ''}${msg ? `: ${msg}` : ''}.`.slice(0, 240));
  }
  return r.json;
}

const stripeAdaptador = {
  async crear(c: MpCfg, p: DatosCobro): Promise<string> {
    const pi = await stripe(c, 'POST', '/v1/payment_intents', {
      amount: String(Math.round(p.total * 100)), currency: 'mxn', 'payment_method_types[]': 'card_present', capture_method: 'automatic',
      description: p.descripcion.slice(0, 150), 'metadata[referencia]': p.referencia,
    }, p.idem);
    const id = String(pi['id'] ?? '');
    if (!id) throw new ErrorHttp(502, 'pas_error', 'Stripe no devolvió el cobro.');
    try { await stripe(c, 'POST', `/v1/terminal/readers/${encodeURIComponent(p.terminalId)}/process_payment_intent`, { payment_intent: id }); }
    catch (e) { try { await stripe(c, 'POST', `/v1/payment_intents/${id}/cancel`, {}); } catch { /* ya no importa */ } throw e; }
    return id;
  },
  async leer(c: MpCfg, id: string, terminalId: string): Promise<EstadoCobro> {
    const pi = await stripe(c, 'GET', `/v1/payment_intents/${encodeURIComponent(id)}?expand[]=latest_charge`);
    const st = String(pi['status'] ?? '');
    if (st === 'succeeded') {
      const ch = (pi['latest_charge'] ?? {}) as Record<string, unknown>;
      const cp = (((ch['payment_method_details'] ?? {}) as Record<string, unknown>)['card_present'] ?? {}) as Record<string, unknown>;
      const rec = (cp['receipt'] ?? {}) as Record<string, unknown>;
      return { v: 'pagado', ref: soloDigitos(rec['authorization_code']) ?? soloDigitos(cp['network_transaction_id']), detalle: '' };
    }
    if (st === 'canceled') return { v: 'cancelado', ref: null, detalle: 'Cancelado.' };
    const lector = await stripe(c, 'GET', `/v1/terminal/readers/${encodeURIComponent(terminalId)}`);
    const a = (lector['action'] ?? null) as Record<string, unknown> | null;
    const dePi = String(((a?.['process_payment_intent'] ?? {}) as Record<string, unknown>)['payment_intent'] ?? '') === id;
    if (a && dePi && a['status'] === 'failed') {
      try { await stripe(c, 'POST', `/v1/payment_intents/${encodeURIComponent(id)}/cancel`, {}); } catch { /* ya no importa */ }
      return { v: 'rechazado', ref: null, detalle: `Stripe: ${String(a['failure_message'] ?? a['failure_code'] ?? 'el cobro falló')}` };
    }
    return { v: 'pendiente', ref: null, detalle: '' };
  },
  async cancelar(c: MpCfg, id: string, _idem: string, terminalId: string): Promise<void> {
    try { await stripe(c, 'POST', `/v1/terminal/readers/${encodeURIComponent(terminalId)}/cancel_action`, {}); } catch { /* sin acción en curso */ }
    await stripe(c, 'POST', `/v1/payment_intents/${encodeURIComponent(id)}/cancel`, {});
  },
  async simular(c: MpCfg, _id: string, res: 'aprobado' | 'rechazado', terminalId: string): Promise<void> {
    await stripe(c, 'POST', `/v1/test_helpers/terminal/readers/${encodeURIComponent(terminalId)}/present_payment_method`, { 'card_present[number]': res === 'aprobado' ? '4242424242424242' : '4000000000000002', type: 'card_present' });
  },
  async terminales(c: MpCfg): Promise<TerminalHallada[]> {
    const r = await stripe(c, 'GET', '/v1/terminal/readers?limit=100');
    const lista = Array.isArray(r['data']) ? (r['data'] as Record<string, unknown>[]) : [];
    return lista.map((t) => ({ id: String(t['id']), texto: `${String(t['label'] ?? '')} · ${String(t['device_type'] ?? '')} · ${String(t['status'] ?? '')}`, ok: true }));
  },
};

// ------------------------------------------------------------------ Clip (API de PinPad: el monto va directo a la terminal)
const baseClip = (): string => (process.env['CLIP_API_BASE'] ?? 'https://api.payclip.io').replace(/\/+$/, '');

async function clip(c: MpCfg, metodo: 'GET' | 'POST' | 'DELETE', ruta: string, cuerpo?: unknown, extra: Record<string, string> = {}): Promise<Record<string, unknown>> {
  if (!c.token || !c.secreto) throw fallo('Faltan las credenciales de Clip (API Key y Secret Key, en Ajustes de caja → Proveedores de terminales → Clip).');
  const cab: Record<string, string> = { Authorization: 'Basic ' + Buffer.from(`${c.token}:${c.secreto}`).toString('base64'), Accept: 'application/json', ...extra };
  if (cuerpo !== undefined) cab['Content-Type'] = 'application/json';
  const r = await http('Clip', baseClip() + ruta, { method: metodo, headers: cab, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
  if (r.estado >= 400) {
    const cod = String(r.json['code'] ?? ''), msg = String(r.json['message'] ?? '');
    if (r.estado === 401 || r.estado === 403) throw new ErrorHttp(400, 'pas_token', 'Clip rechazó las credenciales (API Key o Secret Key incorrectas). Revísalas en Ajustes de caja.');
    if (cod === 'PINPAD_TERMINAL_TIMEOUT_EXCEPTION' || cod === 'ERR10_04') throw new ErrorHttp(409, 'terminal_apagada', 'No se pudo conectar con la terminal Clip: está apagada o sin internet, o no tiene abierta la app Clip PinPad.');
    if (cod === 'PAYMENT_REQUEST_ISSUE') throw new ErrorHttp(409, 'pas_en_terminal', 'La terminal ya tomó el cobro: cancélalo en la propia terminal.');
    throw new ErrorHttp(r.estado >= 500 ? 502 : 400, 'pas_error', `Clip respondió con un error${cod ? ` (${cod})` : ''}${msg ? `: ${msg}` : ''}.`.slice(0, 240));
  }
  return r.json;
}

const clipAdaptador = {
  async crear(c: MpCfg, p: DatosCobro): Promise<string> {
    const r = await clip(c, 'POST', '/f2f/pinpad/v1/payment', {
      amount: Number(p.total.toFixed(2)), reference: p.referencia.slice(0, 64), serial_number_pos: p.terminalId,
      preferences: { is_tip_enabled: false, is_auto_return_enabled: false, is_retry_enabled: true },
    }, { 'Pinpad-Wait-Response': 'false' });
    const id = String(r['pinpad_request_id'] ?? r['pinpadRequestId'] ?? r['id'] ?? '');
    if (!id) throw new ErrorHttp(502, 'pas_error', 'Clip no devolvió el identificador del cobro. Revisa que la terminal tenga la app Clip PinPad activa.');
    return id;
  },
  async leer(c: MpCfg, id: string): Promise<EstadoCobro> {
    const r = await clip(c, 'GET', `/f2f/pinpad/v1/payment?pinpadRequestId=${encodeURIComponent(id)}`, undefined, { 'Pinpad-Include-Detail': 'true' });
    const st = String(r['status'] ?? '').toUpperCase();
    if (st === 'APPROVED') {
      const d = (r['detail'] ?? {}) as Record<string, unknown>;
      const res = Array.isArray(d['results']) ? (d['results'] as Record<string, unknown>[]) : [];
      const psp = (((res[0]?.['private_data'] ?? {}) as Record<string, unknown>)['psp_data'] ?? {}) as Record<string, unknown>;
      return { v: 'pagado', ref: soloDigitos(psp['authorization_id']), detalle: '' };
    }
    if (st === 'REJECTED') return { v: 'rechazado', ref: null, detalle: `Clip: ${String(((r['error'] ?? {}) as Record<string, unknown>)['code'] ?? 'el cobro fue rechazado')}` };
    if (st === 'CANCELED') return { v: 'cancelado', ref: null, detalle: 'Cancelado.' };
    return { v: 'pendiente', ref: null, detalle: '' };
  },
  async cancelar(c: MpCfg, id: string): Promise<void> { await clip(c, 'DELETE', `/f2f/pinpad/v1/payment/${encodeURIComponent(id)}`); },
  async probar(c: MpCfg): Promise<string> {
    // Clip no tiene una lista de terminales ni un modo de prueba: se pregunta por un cobro inexistente; 401/403 = credenciales mal
    try { await clip(c, 'GET', '/f2f/pinpad/v1/payment?pinpadRequestId=comandia-prueba'); }
    catch (e) { if (e instanceof ErrorHttp && e.codigo === 'pas_token') throw e; if (e instanceof ErrorHttp && e.codigo === 'pas_red') throw e; }
    return 'Clip aceptó las credenciales. La terminal se valida al enviar el primer cobro (necesita la app Clip PinPad abierta).';
  },
};

// ------------------------------------------------------------------ interfaz común


export async function crearCobro(pas: Pas, c: MpCfg, p: DatosCobro): Promise<string> {
  if (pas === 'stripe') return stripeAdaptador.crear(c, p);
  if (pas === 'clip') return clipAdaptador.crear(c, p);
  return (await crearOrdenMp(c, { terminalId: p.terminalId, total: p.total, referencia: p.referencia, descripcion: p.descripcion, idem: p.idem, minutos: p.minutos })).id;
}

export async function leerCobro(pas: Pas, c: MpCfg, id: string, terminalId: string): Promise<EstadoCobro> {
  if (pas === 'stripe') return stripeAdaptador.leer(c, id, terminalId);
  if (pas === 'clip') return clipAdaptador.leer(c, id);
  const o = await leerOrdenMp(c, id);
  return { v: veredicto(o.status), ref: o.ref, detalle: o.detalle ? `Mercado Pago: ${o.detalle}` : '' };
}

export async function cancelarCobro(pas: Pas, c: MpCfg, id: string, idem: string, terminalId: string): Promise<void> {
  if (pas === 'stripe') return stripeAdaptador.cancelar(c, id, idem, terminalId);
  if (pas === 'clip') return clipAdaptador.cancelar(c, id);
  return cancelarOrdenMp(c, id, idem);
}

/** Solo con credenciales de prueba: fuerza el resultado del cobro (Mercado Pago: terminal virtual · Stripe: lector simulado). */
export async function simularCobro(pas: Pas, c: MpCfg, id: string, res: 'aprobado' | 'rechazado', terminalId: string): Promise<void> {
  if (pas === 'stripe') return stripeAdaptador.simular(c, id, res, terminalId);
  if (pas === 'clip') throw fallo('Clip no tiene modo de prueba: usa el modo simulación o cobra de verdad en la terminal.');
  return simularOrdenMp(c, id, res === 'aprobado' ? 'processed' : 'failed');
}

export async function listarTerminales(pas: Pas, c: MpCfg): Promise<TerminalHallada[]> {
  if (pas === 'stripe') return c.modo === 'simulacion' ? [{ id: 'tmr_SIMULADO', texto: 'Lector simulado', ok: true }] : stripeAdaptador.terminales(c);
  if (pas === 'clip') return [];
  return (await listarTerminalesMp(c)).map((t) => ({ id: t.id, texto: t.modo === 'PDV' ? 'modo PDV ✓' : `modo ${t.modo || '¿?'} (no sirve para cobrar desde Comandia: cámbiala a PDV)`, ok: t.modo === 'PDV' }));
}

/** Prueba las credenciales; devuelve el mensaje para mostrar. */
export async function probarProveedor(pas: Pas, c: MpCfg): Promise<string> {
  if (c.modo === 'simulacion') return 'Modo simulación: no se llama al proveedor.';
  if (pas === 'clip') return clipAdaptador.probar(c);
  const n = (await listarTerminales(pas, c)).length;
  return `Conexión correcta: ${n} ${n === 1 ? 'terminal encontrada' : 'terminales encontradas'}.`;
}
