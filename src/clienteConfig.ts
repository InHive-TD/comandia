/**
 * Lo que el cliente ve y puede hacer en su pantalla (QR), configurable por empresa y por sucursal (tabla `ajustes`):
 *
 *   `cliente_modalidades`  / `cliente_modalidades@<sid>`  → JSON ["aqui","llevar","recoger"]: qué botones de tipo de pedido existen
 *   `cliente_envio`        / `cliente_envio@<sid>`        → costo fijo de envío a domicilio (número; por defecto 0)
 *   `cliente_mixto`        / `cliente_mixto@<sid>`        → "1"/"0": ¿puede elegir plato por plato (uno aquí y otro para llevar)?
 *   `cliente_pago`         / `cliente_pago@<sid>`         → JSON { clabe, beneficiario, institucion }: datos de la pestaña "Pagar"
 *   `cliente_mesa`         / `cliente_mesa@<sid>`         → "no" | "opcional" | "obligatoria": ¿pide la mesa en pedidos para comer aquí?
 *                                                           (obligatoria = el nombre pasa a ser opcional). Por defecto: no.
 *   `cliente_transferencia` / `cliente_transferencia@<sid>` → "1"/"0": ¿la empresa acepta pago por transferencia? Si el dueño la apaga
 *                                                           para toda la empresa, ninguna sucursal puede encenderla.
 *
 * La sucursal manda si tiene su propio valor; si no, el de toda la empresa; si tampoco, el valor por defecto
 * (todos los tipos, plato por plato APAGADO, mesa en el pedido APAGADA y sin datos de pago: lo nuevo es opcional y el dueño lo activa).
 */
import { filas } from './db.js';

export const TIPOS_PEDIDO = ['aqui', 'llevar', 'recoger', 'domicilio'] as const;
/** Los que tiene encendidos una sucursal sin configuración propia: «a domicilio» llega apagado y cada negocio lo activa. */
export const TIPOS_POR_DEFECTO = ['aqui', 'llevar', 'recoger'];

export const MODOS_MESA = ['no', 'opcional', 'obligatoria'] as const;
export type ModoMesa = (typeof MODOS_MESA)[number];

export interface PagoCliente { clabe: string; beneficiario: string; institucion: string }

export interface ConfigCliente {
  modalidades: string[];
  mixto: boolean;
  pago: PagoCliente | null;
  transferencia: boolean;
  mesa: ModoMesa;
  envio: number;
  /** Compras desde este monto llevan el envío gratis (0 = sin envío gratis). */
  envioGratis: number;
}

/** Valores guardados, tal cual, de un solo nivel (empresa o una sucursal); null = sin valor propio. */
export interface NivelCliente {
  modalidades: string[] | null;
  mixto: boolean | null;
  pago: PagoCliente | null;
  transferencia: boolean | null;
  mesa: ModoMesa | null;
  envio: number | null;
  envioGratis: number | null;
}

export type AjustesCliente = Map<string, string>;

export async function cargarAjustesCliente(negocioId: number): Promise<AjustesCliente> {
  const r = await filas("SELECT clave, valor FROM ajustes WHERE negocio_id = ? AND (clave LIKE 'cliente\\_modalidades%' OR clave LIKE 'cliente\\_mixto%' OR clave LIKE 'cliente\\_pago%' OR clave LIKE 'cliente\\_transferencia%' OR clave LIKE 'cliente\\_mesa%' OR clave LIKE 'cliente\\_envio%')", [negocioId]);
  return new Map(r.map((f) => [String(f['clave']), String(f['valor'] ?? '')]));
}

function leerModalidades(v: string | undefined): string[] | null {
  if (v === undefined) return null;
  try {
    const a: unknown = JSON.parse(v);
    if (!Array.isArray(a)) return null;
    const ok = TIPOS_PEDIDO.filter((t) => a.includes(t));
    return ok.length > 0 ? ok : null;
  } catch { return null; }
}

export function leerEnvio(v: string | undefined): number | null {
  if (v === undefined || v.trim() === '') return null;
  const x = Number(v);
  return Number.isFinite(x) && x >= 0 ? Math.min(9999, Math.round(x * 100) / 100) : null;
}

function leerPago(v: string | undefined): PagoCliente | null {
  if (v === undefined) return null;
  try {
    const o = JSON.parse(v) as Record<string, unknown>;
    const clabe = String(o['clabe'] ?? '').replace(/\D+/g, '');
    if (clabe === '') return null;
    return { clabe, beneficiario: String(o['beneficiario'] ?? '').trim(), institucion: String(o['institucion'] ?? '').trim() };
  } catch { return null; }
}

/** Valores propios de un nivel: sucursal = id, empresa = null. */
export function nivelCliente(a: AjustesCliente, sucursalId: number | null): NivelCliente {
  const sufijo = sucursalId === null ? '' : `@${sucursalId}`;
  const mixto = a.get(`cliente_mixto${sufijo}`);
  return {
    modalidades: leerModalidades(a.get(`cliente_modalidades${sufijo}`)),
    mixto: mixto === undefined ? null : mixto !== '0',
    pago: leerPago(a.get(`cliente_pago${sufijo}`)),
    mesa: MODOS_MESA.find((m) => m === a.get(`cliente_mesa${sufijo}`)) ?? null,
    transferencia: a.get(`cliente_transferencia${sufijo}`) === undefined ? null : a.get(`cliente_transferencia${sufijo}`) !== '0',
    envio: leerEnvio(a.get(`cliente_envio${sufijo}`)),
    envioGratis: leerEnvio(a.get(`cliente_envio_gratis${sufijo}`)),
  };
}

/** Lo que de verdad ve el cliente de una sucursal. */
export function configEfectiva(a: AjustesCliente, sucursalId: number): ConfigCliente {
  const s = nivelCliente(a, sucursalId);
  const g = nivelCliente(a, null);
  const modalidades = s.modalidades ?? g.modalidades ?? [...TIPOS_POR_DEFECTO];
  // "Uno aquí y otro para llevar" necesita que existan los dos tipos
  const mixto = (s.mixto ?? g.mixto ?? false) && modalidades.includes('aqui') && modalidades.includes('llevar');
  // Transferencia: deben permitirla la empresa Y la sucursal (por defecto NO: la empresa debe activarla; los negocios anteriores a la versión nueva ya quedan con ella activada)
  return { modalidades, mixto, pago: s.pago ?? g.pago, transferencia: (g.transferencia ?? false) && (s.transferencia ?? true), mesa: s.mesa ?? g.mesa ?? 'no', envio: s.envio ?? g.envio ?? 0, envioGratis: s.envioGratis ?? g.envioGratis ?? 0 };
}

export async function configClienteDe(negocioId: number, sucursalId: number): Promise<ConfigCliente> {
  return configEfectiva(await cargarAjustesCliente(negocioId), sucursalId);
}

/** Tipos de pedido que algún local de la empresa tiene encendidos (para ofrecer solo esos al armar reglas de cocina). */
export async function tiposActivosEmpresa(negocioId: number): Promise<string[]> {
  const a = await cargarAjustesCliente(negocioId);
  const sucs = await filas('SELECT id FROM sucursales WHERE negocio_id = ?', [negocioId]);
  const uni = new Set<string>();
  for (const s of sucs) for (const m of configEfectiva(a, Number(s['id'])).modalidades) uni.add(m);
  if (sucs.length === 0) for (const m of configEfectiva(a, 0).modalidades) uni.add(m);
  return TIPOS_PEDIDO.filter((t) => uni.has(t));
}

/** Costo de envío a domicilio de un pedido: el fijo de la sucursal, o $0 si lo comprado llega al monto de envío gratis. */
export function costoEnvioDe(cfg: { envio: number; envioGratis: number }, subtotal: number): number {
  return cfg.envioGratis > 0 && subtotal >= cfg.envioGratis ? 0 : cfg.envio;
}
