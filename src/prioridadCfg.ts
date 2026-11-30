/**
 * Prioridad y tiempos de cocina, configurables por empresa y por sucursal (Admin → Ajustes de cocina → «Prioridad y tiempos»).
 *   ajustes.cocina_prioridad        → JSON de la empresa (valores propios; lo que falte usa los de fábrica)
 *   ajustes.cocina_prioridad@<sid>  → JSON propio de una sucursal (sobrescribe a la empresa)
 */
import { filas } from './db.js';

export interface PrioridadCfg {
  /** Sección «Por entregar»: sube arriba lo que ya casi vence o va atrasado. */
  urgentes: boolean;
  /** Minutos que faltan para que un pedido pase a la sección de prioridad. */
  urgente_min: number;
  /** El tiempo que falta pasa de verde a amarillo («ya casi») cuando faltan estos minutos o menos. */
  amarillo_min: number;
  /** …y de amarillo a naranja («¡entregar!») cuando faltan estos o menos. Atrasado siempre es rojo. */
  naranja_min: number;
  /** Tiempo estimado (min) según el lugar en la fila: 1.º (con 1 a 3 piezas; suma 1 por cada 3 piezas más, hasta +3), 2.º, 3.º y 4.º. */
  t1: number; t2: number; t3: number; t4: number;
  /** Desde el 5.º lugar: minutos que se suman por cada lugar más. */
  paso: number;
  /** Minutos que se suman al estimado de un pedido nuevo por cada pedido de adelante que ya va atrasado. */
  retraso: number;
}

export const PRIORIDAD_DEFECTO: PrioridadCfg = { urgentes: true, urgente_min: 5, amarillo_min: 5, naranja_min: 2, t1: 7, t2: 12, t3: 15, t4: 20, paso: 5, retraso: 2 };

const LIMITES: Record<Exclude<keyof PrioridadCfg, 'urgentes'>, [number, number]> = {
  urgente_min: [0, 60], amarillo_min: [1, 60], naranja_min: [0, 60], t1: [1, 120], t2: [1, 120], t3: [1, 120], t4: [1, 120], paso: [0, 60], retraso: [0, 30],
};

/** Limpia lo guardado: solo campos conocidos y dentro de sus límites; lo demás se ignora. */
export function limpiarPrioridad(v: unknown): Partial<PrioridadCfg> {
  const r: Partial<PrioridadCfg> = {};
  if (!v || typeof v !== 'object') return r;
  const o = v as Record<string, unknown>;
  if (typeof o['urgentes'] === 'boolean') r.urgentes = o['urgentes'];
  for (const [k, [min, max]] of Object.entries(LIMITES) as [Exclude<keyof PrioridadCfg, 'urgentes'>, [number, number]][]) {
    const x = Math.trunc(Number(o[k]));
    if (o[k] !== undefined && o[k] !== null && o[k] !== '' && Number.isFinite(x) && x >= min && x <= max) r[k] = x;
  }
  return r;
}

/** Valida una configuración completa que manda el administrador; lanza un texto de error entendible. */
export function validarPrioridad(v: unknown): PrioridadCfg {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const nombres: Record<string, string> = { urgente_min: 'Minutos para prioridad', amarillo_min: 'Color amarillo', naranja_min: 'Color naranja', t1: 'Tiempo del 1.er lugar', t2: 'Tiempo del 2.º lugar', t3: 'Tiempo del 3.er lugar', t4: 'Tiempo del 4.º lugar', paso: 'Minutos por lugar extra', retraso: 'Minutos por pedido atrasado' };
  const cfg = { ...PRIORIDAD_DEFECTO, urgentes: o['urgentes'] !== false };
  for (const [k, [min, max]] of Object.entries(LIMITES)) {
    const x = Number(o[k]);
    if (!Number.isFinite(x) || x < min || x > max) throw new Error(`${nombres[k]}: escribe un número de ${min} a ${max}.`);
    (cfg as Record<string, number | boolean>)[k] = Math.trunc(x);
  }
  if (cfg.naranja_min > cfg.amarillo_min) throw new Error('El color naranja debe empezar con menos minutos que el amarillo.');
  if (!(cfg.t1 <= cfg.t2 && cfg.t2 <= cfg.t3 && cfg.t3 <= cfg.t4)) throw new Error('Los tiempos por lugar deben ir de menor a mayor (1.º ≤ 2.º ≤ 3.º ≤ 4.º).');
  return cfg;
}

const leer = (v: unknown): Partial<PrioridadCfg> | null => {
  if (typeof v !== 'string') return null;
  try { return limpiarPrioridad(JSON.parse(v)); } catch { return null; }
};

/** Lo guardado a cada nivel (null = sin valores propios) y lo que realmente se usa en cada sucursal. */
export async function nivelesPrioridad(negocioId: number): Promise<{ general: Partial<PrioridadCfg> | null; sucursales: Map<number, Partial<PrioridadCfg>> }> {
  const r = await filas("SELECT clave, valor FROM ajustes WHERE negocio_id = ? AND clave LIKE 'cocina\\_prioridad%'", [negocioId]);
  let general: Partial<PrioridadCfg> | null = null;
  const sucursales = new Map<number, Partial<PrioridadCfg>>();
  for (const f of r) {
    const clave = String(f['clave']);
    const v = leer(f['valor']);
    if (v === null) continue;
    if (clave === 'cocina_prioridad') general = v;
    else if (clave.startsWith('cocina_prioridad@')) sucursales.set(Number(clave.slice(17)), v);
  }
  return { general, sucursales };
}

export const efectivaPrioridad = (n: { general: Partial<PrioridadCfg> | null; sucursales: Map<number, Partial<PrioridadCfg>> }, sid: number): PrioridadCfg =>
  ({ ...PRIORIDAD_DEFECTO, ...(n.general ?? {}), ...(n.sucursales.get(sid) ?? {}) });

/** La configuración que se usa en una sucursal (propia > empresa > de fábrica). */
export async function prioridadDe(negocioId: number, sucursalId: number): Promise<PrioridadCfg> {
  return efectivaPrioridad(await nivelesPrioridad(negocioId), sucursalId);
}
