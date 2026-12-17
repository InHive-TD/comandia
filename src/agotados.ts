/**
 * Agotados: quien levanta órdenes (o Cocina) marca un platillo o combo como agotado HOY; Cocina indica después qué insumo se acabó
 * para que llegue a «Resurtir» y a «Por comprar». Aquí vive el registro del día, la causa y la regla de los combos.
 *   - agotados_registro: una fila por día y platillo/combo (quién lo marcó, si sigue pendiente de indicar qué se acabó, qué fue).
 *   - Con el inventario y «Cocina» encendidos, lo marcado queda «pendiente» hasta que Cocina indica la causa
 *     (y, si el interruptor «Exigir al cerrar» está encendido, no se puede cerrar la sucursal con pendientes).
 */
import { type Tx, ejecutar, fila, filas, transaccion } from './db.js';
import { fallo } from './errores.js';
import { ajuste } from './rutas/admin/inventario.js';

export type TipoAgotado = 'producto' | 'combo';

/** Inventario y «Preparar y pedir resurtido desde Cocina» encendidos: solo entonces hay que indicar qué insumo se acabó. */
export async function causaActiva(nid: number): Promise<boolean> {
  return (await ajuste(nid, 'inventario_activo')) === '1' && (await ajuste(nid, 'inv_cocina')) === '1';
}
/** ¿Se exige indicar la causa de todo lo agotado antes de cerrar la sucursal? (encendido por defecto) */
export async function exigirAlCerrar(nid: number): Promise<boolean> {
  return (await ajuste(nid, 'inv_agotados_exigir')) !== '0';
}

/** Deja constancia de que algo se marcó agotado (o se volvió a habilitar) hoy en la sucursal. */
export async function anotarAgotado(nid: number, sid: number, tipo: TipoAgotado, itemId: number, nombre: string, usuarioId: number | null, agotado: boolean): Promise<void> {
  try {
    if (agotado) {
      const estado = (await causaActiva(nid)) ? 'pendiente' : 'resuelto';
      await ejecutar(
        `INSERT INTO agotados_registro (negocio_id, sucursal_id, tipo, item_id, nombre, fecha, marcado_por, estado) VALUES (?, ?, ?, ?, ?, CURDATE(), ?, ?)
         ON DUPLICATE KEY UPDATE marcado_por = VALUES(marcado_por), marcado_en = NOW(), reactivado_en = NULL, nombre = VALUES(nombre)`,
        [nid, sid, tipo, itemId, nombre.slice(0, 100), usuarioId, estado],
      );
    } else {
      await ejecutar('UPDATE agotados_registro SET reactivado_en = NOW() WHERE sucursal_id = ? AND tipo = ? AND item_id = ? AND fecha = CURDATE()', [sid, tipo, itemId]);
    }
  } catch (e) { console.error('[comandia] registro de agotados:', e); }   // nunca impide marcar un agotado
}

/** Cuántos agotados esperan que Cocina indique qué se acabó (de cualquier día). */
export async function contarPendientes(nid: number, sid: number): Promise<number> {
  const r = await fila("SELECT COUNT(*) AS n FROM agotados_registro WHERE negocio_id = ? AND sucursal_id = ? AND estado = 'pendiente'", [nid, sid]);
  return Number(r?.['n'] ?? 0);
}

/** Insumos de la receta de un platillo (o de todos los platillos de un combo): son las sugerencias al indicar qué se acabó. */
export async function insumosSugeridos(nid: number, tipo: TipoAgotado, itemId: number): Promise<number[]> {
  const productos = tipo === 'producto' ? [itemId] : (await filas(
    `SELECT DISTINCT o.producto_id FROM combo_espacios e JOIN combo_opciones o ON o.espacio_id = e.id JOIN combos k ON k.id = e.combo_id WHERE k.id = ? AND k.negocio_id = ?`, [itemId, nid],
  )).map((r) => Number(r['producto_id']));
  if (!productos.length) return [];
  const r = await filas(`SELECT DISTINCT insumo_id FROM inv_recetas WHERE producto_id IN (${productos.map(() => '?').join(',')})`, productos);
  return r.map((x) => Number(x['insumo_id']));
}

/** Cocina indica qué se acabó: avisos «se acabó» para esos insumos (llegan a Resurtir y a «Por comprar») y el agotado deja de estar pendiente. */
export async function indicarCausa(nid: number, sid: number, usuarioId: number, registroId: number, insumos: number[], soloPlatillo: boolean): Promise<{ nombre: string; insumos: string[] }> {
  const r = await fila("SELECT id, nombre FROM agotados_registro WHERE id = ? AND negocio_id = ? AND sucursal_id = ?", [registroId, nid, sid]);
  if (!r) throw fallo('Ese agotado ya no existe.', 404);
  const ids = [...new Set(insumos.filter((x) => x > 0))].slice(0, 100);
  if (!soloPlatillo && !ids.length) throw fallo('Marca qué se acabó, o elige «Solo se acabó el platillo».');
  const nombres: string[] = [];
  await transaccion(async (tx: Tx) => {
    for (const id of soloPlatillo ? [] : ids) {
      const i = await tx.filas('SELECT id, nombre FROM inv_insumos WHERE id = ? AND negocio_id = ?', [id, nid]);
      if (!i.length) continue;
      nombres.push(String(i[0]?.['nombre']));
      const ab = (await tx.filas("SELECT id FROM inv_avisos WHERE negocio_id = ? AND sucursal_id = ? AND insumo_id = ? AND estado = 'abierto'", [nid, sid, id]))[0];
      if (ab) await tx.ejecutar("UPDATE inv_avisos SET nivel = 'agotado', usuario_id = ?, creado_en = NOW(), motivo = ? WHERE id = ?", [usuarioId, String(r['nombre']).slice(0, 120), Number(ab['id'])]);
      else await tx.ejecutar("INSERT INTO inv_avisos (negocio_id, sucursal_id, insumo_id, nivel, usuario_id, estado, motivo) VALUES (?, ?, ?, 'agotado', ?, 'abierto', ?)", [nid, sid, id, usuarioId, String(r['nombre']).slice(0, 120)]);
    }
    await tx.ejecutar(
      "UPDATE agotados_registro SET estado = 'resuelto', causa = ?, insumos = ?, indicado_por = ?, indicado_en = NOW() WHERE id = ?",
      [soloPlatillo ? 'solo_platillo' : 'insumos', soloPlatillo ? null : JSON.stringify(nombres), usuarioId, registroId],
    );
  });
  return { nombre: String(r['nombre']), insumos: nombres };
}
