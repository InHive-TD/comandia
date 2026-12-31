/**
 * Lo que el cliente ve y puede hacer en su pantalla (QR), configurable por empresa y por sucursal (tabla `ajustes`):
 *
 *   `cliente_modalidades`  / `cliente_modalidades@<sid>`  → JSON ["aqui","llevar","recoger"]: qué botones de tipo de pedido existen
 *   `cliente_envio`        / `cliente_envio@<sid>`        → costo fijo de envío a domicilio (número; por defecto 0)
 *   `cliente_mixto`        / `cliente_mixto@<sid>`        → "1"/"0": ¿puede elegir plato por plato (uno aquí y otro para llevar)?
 *   `cliente_cuentas`                                      → JSON [{ id, tipo, nombre, numero, beneficiario, institucion, para }]: cuentas de la pestaña "Pagar";
 *                                                           `para` = "todas" (toda la empresa) o la lista de ids de sucursal donde se muestra.
 *                                                           (Antes: `cliente_pago` / `cliente_pago@<sid>` con una sola cuenta; se leen mientras no exista `cliente_cuentas`.)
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

export const TIPOS_CUENTA = ['clabe', 'tarjeta', 'cuenta'] as const;
export type TipoCuenta = (typeof TIPOS_CUENTA)[number];
/** Una cuenta para recibir transferencias: la empresa (o la sucursal) puede tener varias. */
export interface CuentaPago { id: string; tipo: TipoCuenta; nombre: string; numero: string; beneficiario: string; institucion: string; para: 'todas' | number[]; activa: boolean }
export type PagoCliente = CuentaPago[];
export const MAX_CUENTAS = 5;

export interface ConfigCliente {
  modalidades: string[];
  mixto: boolean;
  pago: PagoPublico[] | null;
  transferencia: boolean;
  mesa: ModoMesa;
  /** ¿Se le deja al cliente elegir su mesa? (interruptor de Ajustes de cliente; además la mesa no debe estar en «solo el nombre»). */
  eligeMesa: boolean;
  /** El detalle del platillo muestra los modificadores disponibles (por defecto SÍ). */
  verMods: boolean;
  envio: number;
  /** Compras desde este monto llevan el envío gratis (0 = sin envío gratis). */
  envioGratis: number;
  /** El cliente puede mandar la ubicación GPS de su celular al pedir a domicilio (por defecto NO). */
  ubicacion: boolean;
}

/** Valores guardados, tal cual, de un solo nivel (empresa o una sucursal); null = sin valor propio. */
export interface NivelCliente {
  modalidades: string[] | null;
  mixto: boolean | null;
  transferencia: boolean | null;
  mesa: ModoMesa | null;
  envio: number | null;
  envioGratis: number | null;
  ubicacion: boolean | null;
}

export type AjustesCliente = Map<string, string>;

export async function cargarAjustesCliente(negocioId: number): Promise<AjustesCliente> {
  const r = await filas("SELECT clave, valor FROM ajustes WHERE negocio_id = ? AND (clave LIKE 'cliente\\_modalidades%' OR clave LIKE 'cliente\\_mixto%' OR clave LIKE 'cliente\\_pago%' OR clave = 'cliente_cuentas' OR clave LIKE 'cliente\\_transferencia%' OR clave LIKE 'cliente\\_mesa%' OR clave = 'cliente_ver_mods' OR clave LIKE 'cliente\\_envio%' OR clave LIKE 'cliente\\_ubicacion%')", [negocioId]);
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

/** Lo que ve el cliente de cada cuenta. */
export type PagoPublico = Pick<CuentaPago, 'id' | 'tipo' | 'nombre' | 'numero' | 'beneficiario' | 'institucion'>;

function limpiarCuenta(c: Record<string, unknown>, id: string, para: CuentaPago['para']): CuentaPago | null {
  const numero = String(c['numero'] ?? '').replace(/\D+/g, '');
  if (numero === '') return null;
  const tipo = TIPOS_CUENTA.find((t) => t === c['tipo']) ?? 'clabe';
  return { id, tipo, nombre: String(c['nombre'] ?? '').trim(), numero, beneficiario: String(c['beneficiario'] ?? '').trim(), institucion: String(c['institucion'] ?? '').trim(), para, activa: c['activa'] !== false };
}

/** Todas las cuentas de la empresa (las de `cliente_cuentas`; si aún no existe, las del formato anterior). */
export function leerCuentas(a: AjustesCliente): CuentaPago[] {
  const crudo = a.get('cliente_cuentas');
  const salida: CuentaPago[] = [];
  try {
    if (crudo !== undefined) {
      const lista: unknown = JSON.parse(crudo);
      if (Array.isArray(lista)) {
        for (const c of lista as Record<string, unknown>[]) {
          const para = c['para'] === 'todas' || !Array.isArray(c['para']) ? 'todas' : (c['para'] as unknown[]).map(Number).filter((n) => Number.isFinite(n));
          const k = limpiarCuenta(c, String(c['id'] ?? ''), para);
          if (k && k.id) salida.push(k);
        }
      }
      return salida.slice(0, MAX_CUENTAS);
    }
    for (const [clave, valor] of a) {
      if (clave !== 'cliente_pago' && !clave.startsWith('cliente_pago@')) continue;
      const o = JSON.parse(valor) as Record<string, unknown>;
      const sid = clave === 'cliente_pago' ? null : Number(clave.slice('cliente_pago@'.length));
      const k = limpiarCuenta({ tipo: 'clabe', numero: o['clabe'], beneficiario: o['beneficiario'], institucion: o['institucion'] }, sid === null ? 'previa-empresa' : `previa-${sid}`, sid === null ? 'todas' : [sid]);
      if (k) salida.push(k);
    }
  } catch { /* datos dañados: sin cuentas */ }
  return salida.slice(0, MAX_CUENTAS);
}

/** Las cuentas que ve el cliente de una sucursal (null si no tiene ninguna). */
export function cuentasDeSucursal(a: AjustesCliente, sucursalId: number): PagoPublico[] | null {
  const v = leerCuentas(a).filter((c) => c.activa && (c.para === 'todas' || c.para.includes(sucursalId))).map(({ id, tipo, nombre, numero, beneficiario, institucion }) => ({ id, tipo, nombre, numero, beneficiario, institucion }));
  return v.length ? v : null;
}

/** Valores propios de un nivel: sucursal = id, empresa = null. */
export function nivelCliente(a: AjustesCliente, sucursalId: number | null): NivelCliente {
  const sufijo = sucursalId === null ? '' : `@${sucursalId}`;
  const mixto = a.get(`cliente_mixto${sufijo}`);
  return {
    modalidades: leerModalidades(a.get(`cliente_modalidades${sufijo}`)),
    mixto: mixto === undefined ? null : mixto !== '0',
    mesa: MODOS_MESA.find((m) => m === a.get(`cliente_mesa${sufijo}`)) ?? null,
    transferencia: a.get(`cliente_transferencia${sufijo}`) === undefined ? null : a.get(`cliente_transferencia${sufijo}`) !== '0',
    envio: leerEnvio(a.get(`cliente_envio${sufijo}`)),
    envioGratis: leerEnvio(a.get(`cliente_envio_gratis${sufijo}`)),
    ubicacion: a.get(`cliente_ubicacion${sufijo}`) === undefined ? null : a.get(`cliente_ubicacion${sufijo}`) === '1',
  };
}

/** Lo que de verdad ve el cliente de una sucursal. */
/** «El cliente elige su mesa»: interruptor de la empresa. Sin valor guardado, queda encendido solo si la empresa ya tenía la mesa activada (para no cambiar lo que ya funcionaba). */
export function eligeMesaDe(a: AjustesCliente): boolean {
  const v = a.get('cliente_mesa_elige');
  if (v !== undefined) return v === '1';
  for (const [k, val] of a) if ((k === 'cliente_mesa' || k.startsWith('cliente_mesa@')) && (val === 'opcional' || val === 'obligatoria')) return true;
  return false;
}

export function configEfectiva(a: AjustesCliente, sucursalId: number): ConfigCliente {
  const s = nivelCliente(a, sucursalId);
  const g = nivelCliente(a, null);
  // Lo que la empresa apaga manda: la sucursal solo puede quedarse con tipos que la empresa también tiene (lo que ella apagó se conserva aunque la empresa lo vuelva a encender)
  const tiposEmpresa = g.modalidades ?? [...TIPOS_POR_DEFECTO];
  const propios = s.modalidades?.filter((t) => tiposEmpresa.includes(t)) ?? [];
  const modalidades = propios.length > 0 ? propios : tiposEmpresa;
  // "Uno aquí y otro para llevar" necesita que existan los dos tipos
  const mixto = (g.mixto === true ? (s.mixto ?? true) : false) && modalidades.includes('aqui') && modalidades.includes('llevar');
  // Transferencia: deben permitirla la empresa Y la sucursal (por defecto NO: la empresa debe activarla; los negocios anteriores a la versión nueva ya quedan con ella activada)
  return { modalidades, mixto, pago: cuentasDeSucursal(a, sucursalId), transferencia: (g.transferencia ?? false) && (s.transferencia ?? true), mesa: s.mesa ?? g.mesa ?? 'no', eligeMesa: eligeMesaDe(a), verMods: a.get('cliente_ver_mods') !== '0', envio: s.envio ?? g.envio ?? 0, envioGratis: s.envioGratis ?? g.envioGratis ?? 0, ubicacion: g.ubicacion === true ? (s.ubicacion ?? true) : false };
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
