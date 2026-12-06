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

/** Como `convertir`, pero si el insumo tiene un peso por pieza (1 pza ≈ X g) también pasa entre piezas y peso. */
export function convertirInsumo(cantidad: number, de: string, a: string, gramosPieza: number | null): number | null {
  const directo = convertir(cantidad, de, a);
  if (directo !== null || !gramosPieza || gramosPieza <= 0) return directo;
  const x = FACTOR[de], y = FACTOR[a];
  if (!x || !y) return null;
  if (x[0] === 'cont' && y[0] === 'peso') return ((cantidad * x[1]) * gramosPieza) / y[1];   // piezas → peso
  if (x[0] === 'peso' && y[0] === 'cont') return ((cantidad * x[1]) / gramosPieza) / y[1];   // peso → piezas
  return null;
}
