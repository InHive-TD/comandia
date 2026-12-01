/** Unidades estándar (peso, volumen, conteo). Cada empresa puede agregar las suyas (caja, bolsa, manojo…). */
export const UNIDADES = ['mg', 'g', 'kg', 'oz', 'lb', 'ml', 'cl', 'l', 'cdta', 'cda', 'taza', 'pza', 'docena'];
/** Equivalencias dentro de una misma familia (valor en la unidad base de la familia: g, ml o pza). Una unidad propia no convierte. */
export const FACTOR: Record<string, [string, number]> = {
  mg: ['peso', 0.001], g: ['peso', 1], kg: ['peso', 1000], oz: ['peso', 28.3495], lb: ['peso', 453.592],
  ml: ['vol', 1], cl: ['vol', 10], l: ['vol', 1000], cdta: ['vol', 5], cda: ['vol', 15], taza: ['vol', 240],
  pza: ['cont', 1], docena: ['cont', 12],
};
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
