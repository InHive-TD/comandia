import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Catálogo estándar de unidades (única fuente: el panel lo recibe de aquí).
 * Cada elemento: [clave, etiqueta, factor]. El factor es el valor en la unidad base de la familia (g, ml o pza); null = no convierte (empaques y medidas sueltas).
 * Cada empresa puede agregar las suyas desde «Otra unidad…»; no convierten.
 */
export const CATALOGO: { id: 'peso' | 'vol' | 'cont' | 'empaque'; grupo: string; items: [string, string, number | null][] }[] = [
  { id: 'peso', grupo: 'Peso', items: [['mg', 'mg · miligramo', 0.001], ['g', 'g · gramo', 1], ['kg', 'kg · kilogramo', 1000], ['oz', 'oz · onza', 28.3495], ['lb', 'lb · libra', 453.592]] },
  { id: 'vol', grupo: 'Volumen', items: [
    ['ml', 'ml · mililitro', 1], ['cl', 'cl · centilitro', 10], ['dl', 'dl · decilitro', 100], ['l', 'L · litro', 1000],
    ['cdta', 'cdta · cucharadita', 5], ['cda', 'cda · cucharada', 15], ['taza', 'taza', 240],
    ['floz', 'fl oz · onza líquida', 29.5735], ['pinta', 'pinta', 473.176], ['cuarto', 'cuarto de galón', 946.353], ['galon', 'galón', 3785.41],
  ] },
  { id: 'cont', grupo: 'Conteo', items: [['pza', 'pza · pieza', 1], ['par', 'par', 2], ['docena', 'docena', 12], ['decena', 'decena', 10], ['centena', 'centena', 100], ['millar', 'millar', 1000]] },
  { id: 'empaque', grupo: 'Empaques y porciones', items: ([
    ['caja', 'caja'], ['bolsa', 'bolsa'], ['paquete', 'paquete'], ['costal', 'costal'], ['bulto', 'bulto'], ['lata', 'lata'], ['botella', 'botella'], ['frasco', 'frasco'], ['bote', 'bote'],
    ['garrafon', 'garrafón'], ['cubeta', 'cubeta'], ['tarro', 'tarro'], ['charola', 'charola'], ['bandeja', 'bandeja'], ['sobre', 'sobre'], ['rollo', 'rollo'], ['barra', 'barra'], ['tableta', 'tableta'],
    ['manojo', 'manojo'], ['atado', 'atado'], ['rama', 'rama'], ['diente', 'diente (de ajo)'], ['hoja', 'hoja'], ['rebanada', 'rebanada'], ['tira', 'tira'], ['porcion', 'porción'], ['vaso', 'vaso'], ['pizca', 'pizca'],
  ] as [string, string][]).map(([k, t]): [string, string, number | null] => [k, t, null]) },
];
/** Todas las claves del catálogo estándar. */
export const UNIDADES: string[] = CATALOGO.flatMap((g) => g.items.map((i) => i[0]));
const BASE_FACTOR: Record<string, [string, number]> = Object.fromEntries(
  CATALOGO.filter((g) => g.id !== 'empaque').flatMap((g) => g.items.map((i): [string, [string, number]] => [i[0], [g.id, i[2] as number]])),
);
/** Unidades propias de la empresa que sí convierten (caja = 400 g…), cargadas por petición en el hook de la empresa. */
export const unidadesCtx = new AsyncLocalStorage<{ map: Record<string, [string, number]> }>();
/**
 * Equivalencias dentro de una misma familia (valor en la unidad base de la familia: g, ml o pza).
 * Incluye las unidades propias con conversión de la empresa de la petición en curso; empaques y propias sin conversión no convierten.
 */
export const FACTOR: Record<string, [string, number]> = new Proxy(BASE_FACTOR, {
  get: (t, k) => (typeof k === 'string' ? (unidadesCtx.getStore()?.map[k] ?? t[k]) : undefined),
  has: (t, k) => typeof k === 'string' && (k in t || !!unidadesCtx.getStore()?.map[k]),
});
/** Unidad natural compatible (g, ml, pza) y cuántas vale una unidad madre. Las unidades propias son su propia unidad natural. */
export function estandarDe(unidad: string): [string, number] {
  const f = FACTOR[unidad];
  if (!f) return [unidad, 1];
  return [f[0] === 'peso' ? 'g' : f[0] === 'vol' ? 'ml' : 'pza', f[1]];
}
/** Pasa `cantidad` de la unidad `de` a la unidad `a`. null si son incompatibles (g con litros, o unidades propias distintas). */
export function convertir(cantidad: number, de: string, a: string): number | null {
  if (de === a) return cantidad;
  const x = FACTOR[de], y = FACTOR[a];
  if (!x || !y || x[0] !== y[0]) return null;
  return (cantidad * x[1]) / y[1];
}

/** Lo que une unos tipos de medida con otros para un insumo: peso de una pieza (g), densidad (g por ml) y equivalencias propias del insumo. */
export interface Puentes { gramos?: number | null; densidad?: number | null; equiv?: Record<string, [string, number]> | null }
export function leerEquiv(txt: unknown): Record<string, [string, number]> | null {
  if (typeof txt !== 'string' || txt === '') return null;
  try { const o = JSON.parse(txt) as Record<string, [string, number]>; const r: Record<string, [string, number]> = {}; for (const [k, v] of Object.entries(o)) if (Array.isArray(v) && ['peso', 'vol', 'cont'].includes(String(v[0])) && Number(v[1]) > 0) r[k] = [String(v[0]), Number(v[1])]; return Object.keys(r).length ? r : null; } catch { return null; }
}
/**
 * Pasa `cantidad` de `de` a `a` para un insumo concreto. Primero por la familia (g↔kg, ml↔L…); si son familias distintas usa los puentes del insumo:
 * peso de una pieza (pza↔g) y densidad (g↔ml). Las equivalencias propias del insumo (caja = 24 latas de 140 g) tienen prioridad sobre las de la empresa.
 * Acepta también solo el peso de una pieza (número) por compatibilidad.
 */
export function convertirInsumo(cantidad: number, de: string, a: string, puentes: number | null | Puentes): number | null {
  const p: Puentes = typeof puentes === 'number' || puentes === null ? { gramos: puentes } : puentes;
  if (de === a) return cantidad;
  const fa = (u: string): [string, number] | undefined => p.equiv?.[u] ?? FACTOR[u];
  const x = fa(de), y = fa(a);
  if (!x || !y) return null;
  if (x[0] === y[0]) return (cantidad * x[1]) / y[1];
  const g = p.gramos && p.gramos > 0 ? p.gramos : null, dn = p.densidad && p.densidad > 0 ? p.densidad : null;
  let base = cantidad * x[1];   // en g, ml o pza
  const pesoDe: Record<string, number | null> = { peso: 1, vol: dn, cont: g };   // cuántos g vale 1 base de cada familia
  const k1 = pesoDe[x[0]], k2 = pesoDe[y[0]];
  if (k1 === null || k1 === undefined || k2 === null || k2 === undefined) return null;
  base = (base * k1) / k2;
  return base / y[1];
}
