/** Unidades propias de una empresa con su conversión a la unidad base (g, ml o pza). */
import { filas } from './db.js';

export interface UnidadPropia { nombre: string; familia: 'peso' | 'vol' | 'cont' | null; factor: number | null }

export async function unidadesPropiasDe(nid: number): Promise<UnidadPropia[]> {
  return (await filas('SELECT nombre, familia, factor FROM inv_unidades WHERE negocio_id = ? ORDER BY nombre', [nid])).map((u) => ({
    nombre: String(u['nombre']),
    familia: u['familia'] === 'peso' || u['familia'] === 'vol' || u['familia'] === 'cont' ? u['familia'] : null,
    factor: u['factor'] === null || u['factor'] === undefined ? null : Number(u['factor']),
  }));
}
export async function factoresPropios(nid: number): Promise<Record<string, [string, number]>> {
  const m: Record<string, [string, number]> = {};
  for (const u of await unidadesPropiasDe(nid)) if (u.familia && u.factor && u.factor > 0) m[u.nombre] = [u.familia, u.factor];
  return m;
}
