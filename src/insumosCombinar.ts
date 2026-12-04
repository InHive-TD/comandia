/**
 * Insumos parecidos y combinación.
 *
 *  - gruposSimilares: agrupa los insumos cuyo nombre se parece (igual sin mayúsculas/acentos/plural/orden, con erratas o uno dentro del otro).
 *  - similaresA: los parecidos a un nombre nuevo (se avisa antes de crear un duplicado).
 *  - combinarInsumos: pasa TODO lo de un insumo (existencias, lotes, historial, compras, presentaciones, recetas) a otro y lo elimina.
 *    Solo se combina lo que cuadra: mismo tipo de medida (peso con peso, líquido con líquido, pieza con pieza), ambos insumos o ambos
 *    preparaciones, y el alcance (general / sucursal) compatible. El nombre del insumo que desaparece queda como alias del principal.
 */
import { type Tx, filas, transaccion } from './db.js';
import { ErrorHttp } from './errores.js';
import { normalizar } from './importacion.js';
import { FACTOR } from './unidades.js';

const VACIAS = new Set(['de', 'del', 'la', 'el', 'los', 'las', 'en', 'al', 'para', 'y', 'con', 'un', 'una', 'por']);
const MEDIDAS = new Set(['g', 'gr', 'grs', 'kg', 'kgs', 'ml', 'l', 'lt', 'lts', 'pza', 'pzas', 'pz', 'oz', 'lb', 'lbs', 'cm', 'mg']);
const singular = (t: string): string => (/(ones|ores|anes|enes|ines|unes)$/.test(t) && t.length > 5 ? t.slice(0, -2) : t.length > 3 && t.endsWith('s') ? t.slice(0, -1) : t);
function tokens(nombre: string): string[] {
  return normalizar(nombre).replace(/[^a-z0-9ñ ]/g, ' ').split(' ').filter((t) => t && !VACIAS.has(t) && !MEDIDAS.has(t) && !/^\d+([.,]\d+)?$/.test(t)).map(singular).sort();
}
export const claveSimilar = (nombre: string): string => tokens(nombre).join(' ');

function distancia(a: string, b: string): number {
  const m = a.length, n = b.length;
  if (Math.abs(m - n) > 3) return 99;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n]!;
}
export type Nivel = 'igual' | 'parecido' | 'relacionado' | null;
export function nivelEntre(a: string, b: string): Nivel {
  const ta = tokens(a), tb = tokens(b);
  const ka = ta.join(' '), kb = tb.join(' ');
  if (!ka || !kb) return null;
  if (ka === kb) return 'igual';
  if (Math.min(ka.length, kb.length) >= 4 && distancia(ka.replace(/ /g, ''), kb.replace(/ /g, '')) <= Math.max(1, Math.floor(Math.min(ka.length, kb.length) / 6))) return 'parecido';
  const [chico, grande] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  if (chico.length && chico.join('').length >= 4 && chico.length < grande.length && chico.every((t) => grande.includes(t))) return 'relacionado';
  return null;
}

interface Fila { id: number; nombre: string; unidad: string; sucursal_id: number | null; preparacion: boolean; activo: boolean }
const familia = (u: string): string => FACTOR[u]?.[0] ?? `propia:${u}`;
/** null = se puede combinar; si no, la razón. `origen` desaparece y pasa a `destino`. */
export function razonNoCombina(o: Fila, d: Fila): string | null {
  if (o.id === d.id) return 'Es el mismo insumo.';
  if (!o.activo || !d.activo) return 'Uno de los dos está archivado.';
  if (o.preparacion !== d.preparacion) return 'Uno es una preparación y el otro un insumo: no se combinan.';
  if (familia(o.unidad) !== familia(d.unidad)) return `No coinciden en tipo de medida (${o.nombre} se controla en ${o.unidad} y ${d.nombre} en ${d.unidad}).`;
  if (d.sucursal_id !== null && d.sucursal_id !== o.sucursal_id) return `«${d.nombre}» solo existe en una sucursal: elige como principal el general o el de la misma sucursal.`;
  return null;
}

async function cargar(nid: number): Promise<(Fila & { costo: number; existencia: number; usos: number; sucursal: string | null })[]> {
  const f = await filas(
    `SELECT i.id, i.nombre, i.unidad, i.sucursal_id, i.preparacion, i.activo, i.costo, su.nombre AS sucursal,
            COALESCE((SELECT SUM(e.cantidad) FROM inv_existencias e WHERE e.insumo_id = i.id), 0) AS existencia,
            (SELECT COUNT(*) FROM inv_recetas r WHERE r.insumo_id = i.id) + (SELECT COUNT(*) FROM inv_receta_sucursal r WHERE r.insumo_id = i.id)
              + (SELECT COUNT(*) FROM inv_receta_extras r WHERE r.insumo_id = i.id) + (SELECT COUNT(*) FROM inv_prep_lineas r WHERE r.insumo_id = i.id) AS usos
       FROM inv_insumos i LEFT JOIN sucursales su ON su.id = i.sucursal_id WHERE i.negocio_id = ? AND i.activo = 1 ORDER BY i.nombre`, [nid]);
  return f.map((i) => ({ id: Number(i['id']), nombre: String(i['nombre']), unidad: String(i['unidad']), sucursal_id: i['sucursal_id'] === null ? null : Number(i['sucursal_id']), sucursal: (i['sucursal'] as string | null) ?? null, preparacion: Number(i['preparacion']) === 1, activo: true, costo: Number(i['costo']), existencia: Number(i['existencia']), usos: Number(i['usos']) }));
}

export async function gruposSimilares(nid: number, relacionados: boolean) {
  const ins = await cargar(nid);
  const padre = ins.map((_, i) => i);
  const raiz = (i: number): number => (padre[i] === i ? i : (padre[i] = raiz(padre[i]!)));
  const nivel = new Map<number, Nivel>();
  const rank: Record<string, number> = { igual: 3, parecido: 2, relacionado: 1 };
  for (let i = 0; i < ins.length; i++) {
    for (let j = i + 1; j < ins.length; j++) {
      const n = nivelEntre(ins[i]!.nombre, ins[j]!.nombre);
      if (!n || (n === 'relacionado' && !relacionados)) continue;
      padre[raiz(i)] = raiz(j);
      const r = raiz(j);
      const previo = nivel.get(r);
      if (!previo || rank[n]! > rank[previo]!) nivel.set(r, n);
    }
  }
  const por = new Map<number, number[]>();
  ins.forEach((_, i) => por.set(raiz(i), [...(por.get(raiz(i)) ?? []), i]));
  const out = [];
  for (const [r, idx] of por) {
    if (idx.length < 2) continue;
    const miembros = idx.map((i) => ins[i]!).sort((a, b) => b.usos - a.usos || b.existencia - a.existencia || a.nombre.localeCompare(b.nombre, 'es'));
    // nivel del grupo = el más fuerte entre cualquier par
    let mejor: Nivel = null;
    for (let a = 0; a < miembros.length; a++) for (let b = a + 1; b < miembros.length; b++) { const n = nivelEntre(miembros[a]!.nombre, miembros[b]!.nombre); if (n && (!mejor || rank[n]! > rank[mejor]!)) mejor = n; }
    void r;
    out.push({ nivel: mejor ?? 'relacionado', insumos: miembros.map((m) => ({ id: m.id, nombre: m.nombre, unidad: m.unidad, sucursal_id: m.sucursal_id, sucursal: m.sucursal, preparacion: m.preparacion, costo: m.costo, existencia: m.existencia, usos: m.usos })) });
  }
  return out.sort((a, b) => (rank[b.nivel]! - rank[a.nivel]!) || a.insumos[0]!.nombre.localeCompare(b.insumos[0]!.nombre, 'es'));
}

export async function similaresA(nid: number, nombre: string): Promise<{ id: number; nombre: string; unidad: string; nivel: string }[]> {
  const out: { id: number; nombre: string; unidad: string; nivel: string }[] = [];
  for (const i of await cargar(nid)) { const n = nivelEntre(nombre, i.nombre); if (n === 'igual' || n === 'parecido') out.push({ id: i.id, nombre: i.nombre, unidad: i.unidad, nivel: n }); }
  return out.slice(0, 6);
}

/** Pasa las filas de `tabla` del insumo origen al destino; si el destino ya tenía la misma fila, suma cantidades (merma: la mayor). Las demás columnas del origen se conservan al moverlas. */
async function fusionar(tx: Tx, tabla: string, llave: string[], origenId: number, destinoId: number, k: number): Promise<void> {
  const otras = llave.filter((c) => c !== 'insumo_id');
  for (const f of await tx.filas(`SELECT * FROM ${tabla} WHERE insumo_id = ?`, [origenId])) {
    const cant = Number(f['cantidad']) * k;
    const donde = [...otras.map((c) => `${c} = ?`), 'insumo_id = ?'].join(' AND ');
    const params = [...otras.map((c) => f[c]), destinoId];
    const ya = (await tx.filas(`SELECT cantidad${'merma' in f ? ', merma' : ''} FROM ${tabla} WHERE ${donde}`, params))[0];
    if (ya) {
      await tx.ejecutar(`UPDATE ${tabla} SET cantidad = cantidad + ?${'merma' in f ? ', merma = GREATEST(merma, ?)' : ''} WHERE ${donde}`, ['merma' in f ? [cant, Number(f['merma']), ...params] : [cant, ...params]].flat());
      await tx.ejecutar(`DELETE FROM ${tabla} WHERE ${[...otras.map((c) => `${c} = ?`), 'insumo_id = ?'].join(' AND ')}`, [...otras.map((c) => f[c]), origenId]);
    } else {
      await tx.ejecutar(`UPDATE ${tabla} SET insumo_id = ?, cantidad = ? WHERE ${[...otras.map((c) => `${c} = ?`), 'insumo_id = ?'].join(' AND ')}`, [destinoId, cant, ...otras.map((c) => f[c]), origenId]);
    }
  }
}

/** Pasa `origenId` a `destinoId` y elimina el origen. Todo en una transacción: o se hace completo o no se hace. */
export async function combinarInsumos(nid: number, destinoId: number, origenId: number): Promise<{ nombre: string }> {
  const todos = await cargar(nid);
  const d = todos.find((x) => x.id === destinoId), o = todos.find((x) => x.id === origenId);
  if (!d || !o) throw new ErrorHttp(404, 'validacion', 'Ese insumo no existe o está archivado.');
  const razon = razonNoCombina(o, d);
  if (razon) throw new ErrorHttp(409, 'validacion', razon);
  const k = o.unidad === d.unidad ? 1 : FACTOR[o.unidad]![1] / FACTOR[d.unidad]![1];   // cuántas unidades del principal vale una del que se absorbe
  await transaccion(async (tx: Tx) => {
    // El origen no puede quedar como ingrediente de sí mismo ni el principal usarse a sí mismo
    await tx.ejecutar('DELETE FROM inv_prep_lineas WHERE prep_id = ? AND insumo_id = ?', [destinoId, origenId]);
    await tx.ejecutar('DELETE FROM inv_prep_lineas WHERE prep_id = ?', [origenId]);
    // Existencias, consumo y recetas: si el principal ya tenía una fila equivalente, las cantidades se suman (y la merma mayor se conserva)
    await fusionar(tx, 'inv_existencias', ['insumo_id', 'sucursal_id'], origenId, destinoId, k);
    await tx.ejecutar('DELETE FROM inv_insumo_off WHERE insumo_id = ?', [origenId]);
    // Historial, compras, lotes y presentaciones se pasan tal cual (convertidos a la unidad del principal)
    await tx.ejecutar('UPDATE inv_movimientos SET insumo_id = ?, cantidad = cantidad * ?, costo = costo / ? WHERE insumo_id = ?', [destinoId, k, k, origenId]);
    await tx.ejecutar('UPDATE inv_compra_items SET insumo_id = ?, cantidad = cantidad * ?, costo = costo / ? WHERE insumo_id = ?', [destinoId, k, k, origenId]);
    await tx.ejecutar('UPDATE inv_lotes SET insumo_id = ?, cantidad = cantidad * ?, cantidad_inicial = cantidad_inicial * ?, costo = costo / ? WHERE insumo_id = ?', [destinoId, k, k, k, origenId]);
    await tx.ejecutar('UPDATE inv_presentaciones SET insumo_id = ?, factor = factor * ? WHERE insumo_id = ?', [destinoId, k, origenId]);
    await fusionar(tx, 'inv_consumo', ['item_id', 'insumo_id'], origenId, destinoId, k);
    await fusionar(tx, 'inv_recetas', ['producto_id', 'insumo_id'], origenId, destinoId, k);
    await fusionar(tx, 'inv_prep_lineas', ['prep_id', 'insumo_id'], origenId, destinoId, k);
    await fusionar(tx, 'inv_receta_sucursal', ['producto_id', 'sucursal_id', 'insumo_id'], origenId, destinoId, k);
    // Modificadores: «suma» y «resta» se compensan si el mismo modificador llevaba ambos
    for (const x of await tx.filas('SELECT extra_id, modo, cantidad FROM inv_receta_extras WHERE insumo_id = ?', [origenId])) {
      const ex = (await tx.filas('SELECT modo, cantidad FROM inv_receta_extras WHERE extra_id = ? AND insumo_id = ?', [x['extra_id'], destinoId]))[0];
      const cant = Number(x['cantidad']) * k;
      if (!ex) { await tx.ejecutar('UPDATE inv_receta_extras SET insumo_id = ?, cantidad = ? WHERE extra_id = ? AND insumo_id = ?', [destinoId, cant, x['extra_id'], origenId]); continue; }
      const neto = (ex['modo'] === 'suma' ? 1 : -1) * Number(ex['cantidad']) + (x['modo'] === 'suma' ? 1 : -1) * cant;
      if (Math.abs(neto) < 0.0005) await tx.ejecutar('DELETE FROM inv_receta_extras WHERE extra_id = ? AND insumo_id = ?', [x['extra_id'], destinoId]);
      else await tx.ejecutar('UPDATE inv_receta_extras SET modo = ?, cantidad = ? WHERE extra_id = ? AND insumo_id = ?', [neto > 0 ? 'suma' : 'resta', Math.abs(neto), x['extra_id'], destinoId]);
      await tx.ejecutar('DELETE FROM inv_receta_extras WHERE extra_id = ? AND insumo_id = ?', [x['extra_id'], origenId]);
    }
    // Datos del insumo: el principal conserva los suyos; lo que le falte se completa con lo del otro
    await tx.ejecutar(`UPDATE inv_insumos d JOIN inv_insumos o ON o.id = ? SET
        d.costo = IF(d.costo = 0, o.costo / ?, d.costo), d.minimo = IF(d.minimo = 0, o.minimo * ?, d.minimo),
        d.proveedor_id = COALESCE(d.proveedor_id, o.proveedor_id), d.categoria = COALESCE(NULLIF(d.categoria, ''), o.categoria),
        d.vida_util = COALESCE(d.vida_util, o.vida_util), d.vida_abierto = COALESCE(d.vida_abierto, o.vida_abierto),
        d.paquete = COALESCE(d.paquete, o.paquete * ?), d.pieza_gramos = COALESCE(d.pieza_gramos, o.pieza_gramos), d.sku = COALESCE(d.sku, o.sku), d.ubicacion = COALESCE(d.ubicacion, o.ubicacion), d.temp_ini = COALESCE(d.temp_ini, o.temp_ini), d.temp_fin = COALESCE(d.temp_fin, o.temp_fin)
      WHERE d.id = ?`, [origenId, k, k, k, destinoId]);
    // Alias: el nombre del que desaparece (y los suyos) apuntan al principal
    await tx.ejecutar('UPDATE inv_insumo_alias SET insumo_id = ? WHERE insumo_id = ?', [destinoId, origenId]);
    await tx.ejecutar('INSERT INTO inv_insumo_alias (negocio_id, alias_norm, alias, insumo_id) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE insumo_id = VALUES(insumo_id)', [nid, normalizar(o.nombre).slice(0, 80), o.nombre, destinoId]);
    await tx.ejecutar('DELETE FROM inv_insumos WHERE id = ? AND negocio_id = ?', [origenId, nid]);
  });
  return { nombre: d.nombre };
}
