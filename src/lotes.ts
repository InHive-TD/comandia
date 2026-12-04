/**
 * Lotes de inventario (caducidad). Cada entrada de mercancía puede crear un lote con su fecha de caducidad; al gastar
 * insumo se descuenta primero del lote que caduca antes (FEFO). La existencia total sigue siendo `inv_existencias`:
 * los lotes solo reparten esa existencia por fecha; lo que no tenga lote (inventario inicial, ajustes) se gasta al final.
 */
import type { Tx } from './db.js';

/** Crea un lote. `caduca` = 'AAAA-MM-DD' o null (sin caducidad). */
export async function nuevoLote(t: Pick<Tx, 'ejecutar'>, o: { nid: number; sid: number; insumo: number; cantidad: number; costo: number; caduca: string | null; compra?: number | null }): Promise<void> {
  if (!(o.cantidad > 0)) return;
  await t.ejecutar(
    'INSERT INTO inv_lotes (negocio_id, sucursal_id, insumo_id, cantidad_inicial, cantidad, costo, caduca, compra_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [o.nid, o.sid, o.insumo, o.cantidad, o.cantidad, o.costo, o.caduca, o.compra ?? null],
  );
}

/** Gasta `cantidad` de los lotes del insumo: primero el que caduca antes, al final los que no caducan. Lo que no alcance a cubrir los lotes se ignora. */
import { envasesEstado } from './insumosUrgentes.js';
export async function drenarLotes(t: Pick<Tx, 'ejecutar' | 'filas'>, nid: number, sid: number, insumo: number, cantidad: number): Promise<void> {
  let falta = cantidad;
  if (!(falta > 0)) return;
  const lotes = await t.filas(
    'SELECT id, cantidad, cantidad_inicial FROM inv_lotes WHERE negocio_id = ? AND sucursal_id = ? AND insumo_id = ? AND cantidad > 0 ORDER BY caduca IS NULL, caduca, id FOR UPDATE',
    [nid, sid, insumo],
  );
  const info = lotes.length ? (await t.filas('SELECT vida_abierto, envases FROM inv_insumos WHERE id = ?', [insumo]))[0] : undefined;
  const vidaAbierto = Number(info?.['envases'] ?? 0) === 1 && (await envasesEstado(nid)).activo ? Number(info?.['vida_abierto'] ?? 0) : 0;   // control por envase (beta): solo si el insumo lo tiene activo
  for (const l of lotes) {
    if (falta <= 0) break;
    const hay = Number(l['cantidad']);
    const toma = Math.min(hay, falta);
    // Primer uso de un envase cerrado: se abre y su caducidad pasa a la menor entre la del empaque y hoy + los días de vida una vez abierto
    if (vidaAbierto > 0 && Number(l['cantidad_inicial']) === hay) {
      await t.ejecutar('UPDATE inv_lotes SET abierto_en = CURDATE(), caduca = LEAST(COALESCE(caduca, CURDATE() + INTERVAL ? DAY), CURDATE() + INTERVAL ? DAY) WHERE id = ?', [vidaAbierto, vidaAbierto, l['id']]);
    }
    await t.ejecutar('UPDATE inv_lotes SET cantidad = cantidad - ? WHERE id = ?', [toma, l['id']]);
    falta -= toma;
  }
}

/** Regresa insumo a los lotes (al reponerse un pedido cancelado): primero a los que se habían gastado y caducan antes. Lo que no quepa en lotes queda solo en la existencia. */
export async function devolverLotes(t: Pick<Tx, 'ejecutar' | 'filas'>, nid: number, sid: number, insumo: number, cantidad: number): Promise<void> {
  let resta = cantidad;
  if (!(resta > 0)) return;
  const lotes = await t.filas(
    'SELECT id, cantidad, cantidad_inicial FROM inv_lotes WHERE negocio_id = ? AND sucursal_id = ? AND insumo_id = ? AND cantidad < cantidad_inicial ORDER BY caduca IS NULL, caduca, id FOR UPDATE',
    [nid, sid, insumo],
  );
  for (const l of lotes) {
    if (resta <= 0) break;
    const cabe = Number(l['cantidad_inicial']) - Number(l['cantidad']);
    const pon = Math.min(cabe, resta);
    await t.ejecutar('UPDATE inv_lotes SET cantidad = cantidad + ? WHERE id = ?', [pon, l['id']]);
    resta -= pon;
  }
}

/** 'AAAA-MM-DD' de hoy + n días (hora local del servidor). */
export function fechaMasDias(dias: number): string {
  const d = new Date();
  d.setDate(d.getDate() + dias);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
