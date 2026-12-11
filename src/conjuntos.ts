/**
 * Conjuntos: listas reutilizables de platillos y categorías. Tienen una lista global y, si el dueño lo quiere,
 * una lista propia por sucursal (esa sustituye a la global en esa sucursal).
 */
import type { Cx } from './ordenes.js';

/** `modificadores`: platillo → modificadores que lo limitan (el platillo cuenta solo si el renglón lleva alguno de ellos); sin entrada = cualquier versión del platillo. */
export interface Contenido { productos: number[]; categorias: number[]; modificadores: Record<number, number[]> }
export interface Conjunto extends Contenido { id: number; nombre: string; por_sucursal: Record<number, Contenido> }

export const listaIds = (v: unknown): number[] => {
  try { const a = JSON.parse(String(v ?? '[]')); return Array.isArray(a) ? a.map(Number).filter((x) => Number.isFinite(x)) : []; } catch { return []; }
};

export const leerMods = (v: unknown): Record<number, number[]> => {
  try {
    const o = JSON.parse(String(v ?? '{}')); const r: Record<number, number[]> = {};
    if (o && typeof o === 'object' && !Array.isArray(o)) for (const [k, l] of Object.entries(o)) { const a = Array.isArray(l) ? l.map(Number).filter((x) => Number.isFinite(x) && x > 0) : []; if (a.length && Number(k) > 0) r[Number(k)] = a; }
    return r;
  } catch { return {}; }
};

export async function leerConjuntos(c: Cx, soloIds?: number[]): Promise<Conjunto[]> {
  if (soloIds && soloIds.length === 0) return [];
  const filtro = soloIds ? ` AND id IN (${soloIds.map(() => '?').join(',')})` : '';
  const fs = await c.filas(`SELECT id, nombre, productos, categorias, modificadores FROM conjuntos WHERE negocio_id = ?${filtro} ORDER BY nombre`, [c.nid, ...(soloIds ?? [])]);
  const lista: Conjunto[] = fs.map((f) => ({ id: Number(f['id']), nombre: String(f['nombre']), productos: listaIds(f['productos']), categorias: listaIds(f['categorias']), modificadores: leerMods(f['modificadores']), por_sucursal: {} }));
  if (lista.length) {
    const porId = new Map(lista.map((x) => [x.id, x]));
    for (const f of await c.filas(`SELECT conjunto_id, sucursal_id, productos, categorias, modificadores FROM conjunto_sucursales WHERE conjunto_id IN (${lista.map(() => '?').join(',')})`, lista.map((x) => x.id))) {
      const k = porId.get(Number(f['conjunto_id']));
      if (k) k.por_sucursal[Number(f['sucursal_id'])] = { productos: listaIds(f['productos']), categorias: listaIds(f['categorias']), modificadores: leerMods(f['modificadores']) };
    }
  }
  return lista;
}

/** Lo que vale el conjunto en una sucursal: su lista propia si la tiene; si no, la global. */
export const contenidoEn = (k: Conjunto, sucursal: number): Contenido => k.por_sucursal[sucursal] ?? { productos: k.productos, categorias: k.categorias, modificadores: k.modificadores };
