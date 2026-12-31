/**
 * Configuración de la caja (Admin → Ajustes de caja), por empresa y por sucursal:
 *   ajustes.caja_cfg        → JSON de la empresa (valores propios; lo que falte usa los de fábrica)
 *   ajustes.caja_cfg@<sid>  → JSON propio de una sucursal (sobrescribe a la empresa)
 * Todo llega apagado: sin `turnos` la caja funciona exactamente como antes.
 */
import { ejecutar, filas } from './db.js';

export type ModoCaja = 'compartida' | 'personal' | 'cajas';
export type RefTarjeta = 'no' | 'opcional' | 'obligatorio';
const REFS: readonly string[] = ['no', 'opcional', 'obligatorio'];

/** Comisión que se le suma al cliente al pagar con tarjeta: un monto fijo + un porcentaje del monto, redondeada al peso. */
export interface Comision { activa: boolean; fija: number; pct: number }
export function limpiarComision(v: unknown): Comision | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const fija = Number(o['fija']), pct = Number(o['pct']);
  if (!Number.isFinite(fija) || !Number.isFinite(pct) || fija < 0 || fija > 1000 || pct < 0 || pct > 30) return null;
  return { activa: o['activa'] !== false, fija: Math.round(fija * 100) / 100, pct: Math.round(pct * 100) / 100 };
}
export const calcularComision = (monto: number, c: Comision): number => (c.activa ? Math.round((monto * c.pct) / 100 + c.fija) : 0);

export interface CajaCfg {
  /** Usar turnos y corte de caja. */
  turnos: boolean;
  /** compartida: un cajón para todos · personal: quien levanta pedidos trae su propia caja y la entrega al cerrar · cajas: «Caja 1», «Caja 2»… cada una con su turno. */
  modo: ModoCaja;
  /** Conteo ciego: quien cuenta captura lo que hay antes de ver lo esperado. */
  ciego: boolean;
  /** Pedir el fondo inicial al abrir (si no, el turno compartido se abre solo con $0 al primer cobro). */
  pedir_fondo: boolean;
  /** Quienes levantan pedidos (mesero) también pueden cobrar. */
  mesero_cobra: boolean;
  /** Registrar con qué terminal de tarjeta se cobró cada pago con tarjeta. */
  terminales: boolean;
  /** Cada persona o caja solo ve las terminales que tiene asignadas (más las libres). */
  terminal_propia: boolean;
  /** Al cobrar con tarjeta, capturar los últimos dígitos de la transacción (para conciliar con el aparato): no · opcional · obligatorio. */
  ref_tarjeta: RefTarjeta;
  /** Ofrecer la propina al cobrar. */
  propina: boolean;
  /** Porcentajes rápidos de propina que se muestran al cobrar (hasta 4). */
  propina_pct: number[];
  /** Control de descuentos, cortesías y cancelaciones: apagado, todo funciona como antes. Encendido, cada acción exige permiso por rol y motivo, y queda en la bitácora. */
  control: boolean;
  /** Qué roles pueden hacer cada acción cuando el control está encendido. */
  perm: PermControl;
}

export const ROLES_CONTROL = ['admin', 'gerente', 'caja', 'mesero', 'taquero'] as const;
export interface PermControl { descuento: string[]; cortesia: string[]; cancelar: string[] }
export const PERM_DEFECTO: PermControl = { descuento: ['admin', 'gerente'], cortesia: ['admin', 'gerente'], cancelar: ['admin', 'gerente', 'caja'] };
/** El dueño siempre puede; el resto sale de la lista (solo roles conocidos). */
export function limpiarPerm(v: unknown): PermControl | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const lista = (x: unknown): string[] => [...new Set(['admin', ...(Array.isArray(x) ? x.filter((r): r is string => typeof r === 'string' && (ROLES_CONTROL as readonly string[]).includes(r)) : [])])];
  return { descuento: lista(o['descuento']), cortesia: lista(o['cortesia']), cancelar: lista(o['cancelar']) };
}

export const CAJA_DEFECTO: CajaCfg = { turnos: false, modo: 'compartida', ciego: true, pedir_fondo: false, mesero_cobra: false, terminales: false, terminal_propia: false, ref_tarjeta: 'no', propina: true, propina_pct: [5, 10, 15], control: false, perm: PERM_DEFECTO };

const MODOS: readonly string[] = ['compartida', 'personal', 'cajas'];
const BOOLS = ['turnos', 'ciego', 'pedir_fondo', 'mesero_cobra', 'terminales', 'terminal_propia', 'control'] as const;

/** Porcentajes de propina: enteros 1–100, sin repetir, máximo 4, de menor a mayor; null si no es una lista válida. */
export function limpiarPct(v: unknown): number[] | null {
  if (!Array.isArray(v)) return null;
  const r = [...new Set(v.map((x) => Math.round(Number(x))).filter((x) => Number.isFinite(x) && x >= 1 && x <= 100))].sort((a, b) => a - b).slice(0, 4);
  return r;
}

/** Limpia lo guardado: solo campos conocidos; lo demás se ignora. */
export function limpiarCaja(v: unknown): Partial<CajaCfg> {
  const r: Partial<CajaCfg> = {};
  if (!v || typeof v !== 'object') return r;
  const o = v as Record<string, unknown>;
  for (const k of BOOLS) if (typeof o[k] === 'boolean') r[k] = o[k] as boolean;
  if (typeof o['modo'] === 'string' && MODOS.includes(o['modo'])) r.modo = o['modo'] as ModoCaja;
  if (typeof o['ref_tarjeta'] === 'string' && REFS.includes(o['ref_tarjeta'])) r.ref_tarjeta = o['ref_tarjeta'] as RefTarjeta;
  if (typeof o['propina'] === 'boolean') r.propina = o['propina'];
  const pc = limpiarPct(o['propina_pct']); if (pc) r.propina_pct = pc;
  const pm = limpiarPerm(o['perm']); if (pm) r.perm = pm;
  return r;
}

/** Valida una configuración completa que manda el administrador. */
export function validarCaja(v: unknown): CajaCfg {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  if (!MODOS.includes(String(o['modo']))) throw new Error('Elige cómo se maneja el dinero: caja compartida, caja personal o cajas con nombre.');
  const cfg: CajaCfg = { ...CAJA_DEFECTO, modo: o['modo'] as ModoCaja };
  for (const k of BOOLS) cfg[k] = o[k] === true;
  if (typeof o['ref_tarjeta'] === 'string' && REFS.includes(o['ref_tarjeta'])) cfg.ref_tarjeta = o['ref_tarjeta'] as RefTarjeta;
  if (typeof o['propina'] === 'boolean') cfg.propina = o['propina'];
  const pc = limpiarPct(o['propina_pct']); if (pc) cfg.propina_pct = pc;
  const pm = limpiarPerm(o['perm']); if (pm) cfg.perm = pm;
  return cfg;
}

const leer = (v: unknown): Partial<CajaCfg> | null => {
  if (typeof v !== 'string') return null;
  try { return limpiarCaja(JSON.parse(v)); } catch { return null; }
};

export interface NivelesCaja { general: Partial<CajaCfg> | null; sucursales: Map<number, Partial<CajaCfg>> }

export async function nivelesCaja(negocioId: number): Promise<NivelesCaja> {
  const r = await filas("SELECT clave, valor FROM ajustes WHERE negocio_id = ? AND clave LIKE 'caja\\_cfg%'", [negocioId]);
  let general: Partial<CajaCfg> | null = null;
  const sucursales = new Map<number, Partial<CajaCfg>>();
  for (const f of r) {
    const clave = String(f['clave']);
    const v = leer(f['valor']);
    if (v === null) continue;
    if (clave === 'caja_cfg') general = v;
    else if (clave.startsWith('caja_cfg@')) sucursales.set(Number(clave.slice(9)), v);
  }
  return { general, sucursales };
}

export const efectivaCaja = (n: NivelesCaja, sid: number): CajaCfg =>
  ({ ...CAJA_DEFECTO, ...(n.general ?? {}), ...(n.sucursales.get(sid) ?? {}) });

/** La configuración de caja que se usa en una sucursal (propia > empresa > de fábrica). */
export async function cajaDe(negocioId: number, sucursalId: number): Promise<CajaCfg> {
  return efectivaCaja(await nivelesCaja(negocioId), sucursalId);
}


/* ---- Tope del dueño ---- */
const ACTIVADORES: readonly [keyof CajaCfg, string][] = [
  ['turnos', 'Turnos y corte de caja'], ['pedir_fondo', 'Pedir el fondo al abrir'], ['mesero_cobra', 'Los meseros cobran'], ['terminales', 'Registrar la terminal'],
  ['terminal_propia', 'Terminal propia por persona'], ['control', 'Autorizaciones'], ['propina', 'Propinas'],
];
export interface TopeCaja { turnos: boolean; pedir_fondo: boolean; mesero_cobra: boolean; terminales: boolean; terminal_propia: boolean; control: boolean; propina: boolean; ciego_libre: boolean; ref_libre: boolean; perm: PermControl }
/** Lo que un gerente puede encender en su sucursal: lo que la empresa tiene encendido o lo que el dueño ya dejó encendido ahí. */
export function topeCaja(general: CajaCfg, propio: Partial<CajaCfg>): TopeCaja {
  const t = { turnos: false, pedir_fondo: false, mesero_cobra: false, terminales: false, terminal_propia: false, control: false, propina: false, ciego_libre: general.ciego !== true || propio.ciego === false, ref_libre: general.ref_tarjeta !== 'no' || (propio.ref_tarjeta ?? 'no') !== 'no', perm: { descuento: [], cortesia: [], cancelar: [] } } as TopeCaja;
  for (const [k] of ACTIVADORES) (t as unknown as Record<string, boolean>)[k as string] = general[k] === true || propio[k] === true;
  for (const a of ['descuento', 'cortesia', 'cancelar'] as const) t.perm[a] = [...new Set([...general.perm[a], ...(propio.perm?.[a] ?? [])])];
  return t;
}
/** Nombres de lo que se quiere encender por encima del tope. */
export function excesosCaja(cfg: CajaCfg, t: TopeCaja, propio: Partial<CajaCfg>): string[] {
  const r: string[] = [];
  for (const [k, n] of ACTIVADORES) if (cfg[k] === true && (t as unknown as Record<string, boolean>)[k as string] !== true) r.push(n);
  if (cfg.ciego === false && !t.ciego_libre) r.push('Conteo ciego apagado');
  if (cfg.ref_tarjeta !== 'no' && !t.ref_libre && propio.ref_tarjeta !== cfg.ref_tarjeta) r.push('Últimos dígitos de la transacción');
  for (const a of ['descuento', 'cortesia', 'cancelar'] as const) if (cfg.perm[a].some((x) => !t.perm[a].includes(x))) { r.push('Quién autoriza descuentos, cortesías y cancelaciones'); break; }
  return r;
}
/** Una sola vez por empresa: quita de cada sucursal lo que se encendió sin estar encendido para toda la empresa. */
export async function aplicarTopeCajaUnaVez(): Promise<void> {
  const emp = await filas("SELECT DISTINCT negocio_id FROM ajustes WHERE clave LIKE 'caja\\_cfg@%' AND negocio_id NOT IN (SELECT negocio_id FROM ajustes WHERE clave = 'mig_tope_caja')");
  for (const e of emp) {
    const nid = Number(e['negocio_id']);
    const niv = await nivelesCaja(nid);
    const gen = efectivaCaja({ general: niv.general, sucursales: new Map() }, 0);
    for (const [sid, propio] of niv.sucursales) {
      const nuevo: Partial<CajaCfg> = { ...propio }; let cambio = false;
      for (const [k] of ACTIVADORES) if (nuevo[k] === true && gen[k] !== true) { (nuevo as Record<string, unknown>)[k] = false; cambio = true; }
      if (nuevo.ref_tarjeta && nuevo.ref_tarjeta !== 'no' && gen.ref_tarjeta === 'no') { nuevo.ref_tarjeta = 'no'; cambio = true; }
      if (cambio) await ejecutar('UPDATE ajustes SET valor = ? WHERE negocio_id = ? AND clave = ?', [JSON.stringify(nuevo), nid, `caja_cfg@${sid}`]);
    }
    await ejecutar("INSERT INTO ajustes (negocio_id, clave, valor) VALUES (?, 'mig_tope_caja', '1') ON DUPLICATE KEY UPDATE valor = valor", [nid]);
  }
}

/** Solo lo que una sucursal cambia respecto a la configuración de la empresa: lo demás sigue lo que decida el dueño. */
export function diffCaja(cfg: CajaCfg, base: CajaCfg): Partial<CajaCfg> {
  const r: Record<string, unknown> = {};
  for (const k of Object.keys(cfg) as (keyof CajaCfg)[]) if (JSON.stringify(cfg[k]) !== JSON.stringify(base[k])) r[k] = cfg[k];
  return r as Partial<CajaCfg>;
}
/** Una sola vez por empresa: los valores propios de cada sucursal pasan a guardar solo sus diferencias (así lo que el gerente decidió se respeta aunque el dueño cambie o apague y vuelva a encender lo general). */
export async function compactarCajaUnaVez(): Promise<void> {
  const emp = await filas("SELECT DISTINCT negocio_id FROM ajustes WHERE clave LIKE 'caja\\_cfg@%' AND negocio_id NOT IN (SELECT negocio_id FROM ajustes WHERE clave = 'mig_dif_caja')");
  for (const e of emp) {
    const nid = Number(e['negocio_id']);
    const niv = await nivelesCaja(nid);
    const gen = efectivaCaja({ general: niv.general, sucursales: new Map() }, 0);
    for (const [sid, propio] of niv.sucursales) {
      const dif = diffCaja({ ...gen, ...propio }, gen);
      if (Object.keys(dif).length === 0) await ejecutar('DELETE FROM ajustes WHERE negocio_id = ? AND clave = ?', [nid, `caja_cfg@${sid}`]);
      else await ejecutar('UPDATE ajustes SET valor = ? WHERE negocio_id = ? AND clave = ?', [JSON.stringify(dif), nid, `caja_cfg@${sid}`]);
    }
    await ejecutar("INSERT INTO ajustes (negocio_id, clave, valor) VALUES (?, 'mig_dif_caja', '1') ON DUPLICATE KEY UPDATE valor = valor", [nid]);
  }
}
