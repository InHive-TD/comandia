/**
 * Cupones (opcional, apagado por defecto). Un código que da un descuento (porcentaje o monto fijo) al pedido.
 *   · Límite: 'uno' (un solo uso por cupón), 'max' (máximo de usos en total) o 'ilimitado'.
 *   · Vigencia (desde/hasta), compra mínima, sucursales y tipos de pedido donde vale.
 *   · Alcance: todo el pedido, o solo ciertos platillos/categorías/conjuntos (las piezas de un combo no cuentan en un alcance).
 * El descuento vive en orden_descuentos (tipo 'cupon', motivo 'cupon'), así que entra al total, a la caja y a los reportes como cualquier descuento,
 * pero se recalcula solo cuando el pedido cambia. Un pedido lleva un cupón a la vez.
 * Un uso cuenta mientras el descuento no esté anulado y el pedido no esté cancelado.
 */
import { fallo } from './errores.js';
import { contenidoEn, leerConjuntos, listaIds } from './conjuntos.js';
import { enTransaccion, recalcularTotal, redondear, montoPagado } from './ordenes.js';
import type { Cx } from './ordenes.js';

export interface Cupon {
  id: number; codigo: string; nombre: string; tipo: 'pct' | 'monto'; valor: number; minimo: number;
  limite: 'uno' | 'max' | 'ilimitado'; max_usos: number | null; desde: string | null; hasta: string | null;
  productos: number[]; categorias: number[]; conjuntos: number[]; sucursales: number[]; modalidades: string[]; activo: boolean;
}

export const normalizarCodigo = (v: unknown): string => String(v ?? '').toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 20);

export async function cuponesEncendidos(c: Cx): Promise<boolean> {
  const f = (await c.filas("SELECT valor FROM ajustes WHERE negocio_id = ? AND clave = 'cupones_cfg'", [c.nid]))[0];
  if (!f) return false;
  try { return JSON.parse(String(f['valor']))?.activo === true; } catch { return false; }
}

export function filaACupon(f: Record<string, unknown>): Cupon {
  return {
    id: Number(f['id']), codigo: String(f['codigo']), nombre: String(f['nombre']), tipo: f['tipo'] === 'monto' ? 'monto' : 'pct', valor: Number(f['valor']), minimo: Number(f['minimo']),
    limite: f['limite'] === 'uno' ? 'uno' : f['limite'] === 'max' ? 'max' : 'ilimitado', max_usos: f['max_usos'] === null ? null : Number(f['max_usos']),
    desde: f['desde'] ? String(f['desde']).slice(0, 10) : null, hasta: f['hasta'] ? String(f['hasta']).slice(0, 10) : null,
    productos: listaIds(f['productos']), categorias: listaIds(f['categorias']), conjuntos: listaIds(f['conjuntos']), sucursales: listaIds(f['sucursales']),
    modalidades: String(f['modalidades'] ?? '').split(',').map((x) => x.trim()).filter((x) => x !== ''), activo: Number(f['activo']) === 1,
  };
}

/** Veces que se ha usado: descuentos de cupón sin anular en pedidos que no están cancelados. */
export async function usosDe(c: Cx, cuponId: number): Promise<number> {
  const r = await c.filas("SELECT COUNT(*) AS n FROM orden_descuentos d JOIN ordenes o ON o.id = d.orden_id WHERE d.cupon_id = ? AND d.negocio_id = ? AND d.anulado = 0 AND o.estado <> 'cancelada'", [cuponId, c.nid]);
  return Number(r[0]?.['n'] ?? 0);
}

export async function buscarCupon(c: Cx, codigo: unknown, bloquear = false): Promise<Cupon | null> {
  const cod = normalizarCodigo(codigo);
  if (cod === '') return null;
  const f = (await c.filas(`SELECT * FROM cupones WHERE negocio_id = ? AND codigo = ?${bloquear ? ' FOR UPDATE' : ''}`, [c.nid, cod]))[0];
  return f ? filaACupon(f) : null;
}

/** Valida que el cupón se pueda usar ahora en esta sucursal y tipo de pedido. Lanza un error con un mensaje claro si no. */
export async function revisarCupon(c: Cx, cupon: Cupon | null, sucursal: number, modalidad: string): Promise<Cupon> {
  if (!(await cuponesEncendidos(c))) throw fallo('Los cupones no están disponibles por ahora.', 409);
  if (!cupon || !cupon.activo) throw fallo('Ese cupón no existe o ya no está activo.', 404);
  if (cupon.sucursales.length && !cupon.sucursales.includes(sucursal)) throw fallo('Ese cupón no vale en esta sucursal.', 409);
  if (cupon.modalidades.length && !cupon.modalidades.includes(modalidad)) throw fallo('Ese cupón no vale para este tipo de pedido.', 409);
  const hoy = String((await c.filas('SELECT CURDATE() AS f'))[0]?.['f']).slice(0, 10);
  if (cupon.desde && hoy < cupon.desde) throw fallo(`Ese cupón empieza el ${cupon.desde}.`, 409);
  if (cupon.hasta && hoy > cupon.hasta) throw fallo('Ese cupón ya venció.', 409);
  if (cupon.limite !== 'ilimitado') {
    const usos = await usosDe(c, cupon.id);
    if (cupon.limite === 'uno' && usos >= 1) throw fallo('Ese cupón ya fue utilizado.', 409);
    if (cupon.limite === 'max' && usos >= (cupon.max_usos ?? 0)) throw fallo('Ese cupón ya alcanzó su límite de usos.', 409);
  }
  return cupon;
}

/** Platillos y categorías a los que aplica (en esa sucursal, con sus conjuntos); null = todo el pedido. */
async function alcanceDe(c: Cx, cupon: Cupon, sucursal: number): Promise<{ productos: Set<number>; categorias: Set<number>; restr: Map<number, Set<number>> } | null> {
  if (!cupon.productos.length && !cupon.categorias.length && !cupon.conjuntos.length) return null;
  const productos = new Set(cupon.productos), categorias = new Set(cupon.categorias);
  const restr = new Map<number, Set<number>>();
  for (const k of await leerConjuntos(c, cupon.conjuntos)) {
    const cont = contenidoEn(k, sucursal);
    cont.productos.forEach((x) => { if (!(cont.modificadores[x] ?? []).length) productos.add(x); });   // limitado a modificadores: no entra completo
    cont.categorias.forEach((x) => categorias.add(x));
    for (const [pid, l] of Object.entries(cont.modificadores)) { const s = restr.get(Number(pid)) ?? new Set<number>(); l.forEach((e) => s.add(e)); restr.set(Number(pid), s); }
  }
  return { productos, categorias, restr };
}

export interface LineaCupon { neto: number; producto_id: number | null; categoria_id: number | null; combo: boolean; extras?: number[] }

/** Cuánto descuenta el cupón. `subtotal` = bruto menos promociones; `lineas` traen lo que cada renglón vale ya con su promoción. */
export async function montoCupon(c: Cx, cupon: Cupon, sucursal: number, subtotal: number, lineas: LineaCupon[]): Promise<number> {
  if (subtotal + 0.004 < cupon.minimo) return 0;
  const alcance = await alcanceDe(c, cupon, sucursal);
  const base = alcance === null ? subtotal
    : lineas.filter((l) => !l.combo && ((l.producto_id !== null && alcance.productos.has(l.producto_id)) || (l.categoria_id !== null && alcance.categorias.has(l.categoria_id)) || (l.producto_id !== null && [...(alcance.restr.get(l.producto_id) ?? [])].some((e) => (l.extras ?? []).includes(e))))).reduce((s, l) => s + l.neto, 0);
  if (base <= 0) return 0;
  const m = cupon.tipo === 'pct' ? (base * Math.min(100, cupon.valor)) / 100 : Math.min(cupon.valor, base);
  return Math.max(0, redondear(Math.min(m, subtotal)));
}

/** Lo que descuenta el cupón de un pedido que ya existe (lo usa descuentoVigente en cada recálculo). */
export async function montoCuponDeOrden(c: Cx, ordenId: number, cuponId: number, subtotal: number): Promise<number> {
  const f = (await c.filas('SELECT * FROM cupones WHERE id = ? AND negocio_id = ?', [cuponId, c.nid]))[0];
  const o = (await c.filas('SELECT sucursal_id FROM ordenes WHERE id = ? AND negocio_id = ?', [ordenId, c.nid]))[0];
  if (!f || !o) return 0;
  const items = await c.filas(
    `SELECT i.id, i.producto_id, i.combo_grupo, p.categoria_id, i.cantidad * (i.precio_unitario + i.extras_precio) - i.desc_promo AS neto
       FROM orden_items i LEFT JOIN productos p ON p.id = i.producto_id WHERE i.orden_id = ?`, [ordenId]);
  const extrasDe = new Map<number, number[]>();
  for (const x of await c.filas('SELECT x.item_id, x.extra_id FROM orden_item_extras x JOIN orden_items i ON i.id = x.item_id WHERE i.orden_id = ? AND x.extra_id IS NOT NULL', [ordenId])) { const k = Number(x['item_id']); extrasDe.set(k, [...(extrasDe.get(k) ?? []), Number(x['extra_id'])]); }
  return montoCupon(c, filaACupon(f), Number(o['sucursal_id']), subtotal, items.map((i) => ({
    neto: Number(i['neto']), producto_id: i['producto_id'] === null ? null : Number(i['producto_id']), categoria_id: i['categoria_id'] === null ? null : Number(i['categoria_id']), combo: i['combo_grupo'] !== null, extras: extrasDe.get(Number(i['id'])) ?? [],
  })));
}

/** Pone el cupón a un pedido. `usuarioId` = quien lo aplica (0 = el cliente desde el QR). Devuelve cuánto bajó el total. */
export async function aplicarCupon(c: Cx, ordenId: number, codigo: unknown, usuarioId: number): Promise<{ total: number; monto: number; nombre: string; codigo: string }> {
  return enTransaccion(c, async (t) => {
    const o = (await t.filas('SELECT estado, total, sucursal_id, modalidad FROM ordenes WHERE id = ? AND negocio_id = ? FOR UPDATE', [ordenId, t.nid]))[0];
    if (!o) throw fallo('Ese pedido ya no existe.', 404);
    if (o['estado'] === 'cancelada') throw fallo('Ese pedido está cancelado.', 409);
    if ((await t.filas('SELECT id FROM orden_descuentos WHERE orden_id = ? AND tipo = ? AND anulado = 0', [ordenId, 'cupon'])).length) throw fallo('Este pedido ya tiene un cupón. Quítalo primero para poner otro.', 409);
    const cupon = await revisarCupon(t, await buscarCupon(t, codigo, true), Number(o['sucursal_id']), String(o['modalidad']));
    const antes = Number(o['total']);
    const ins = await t.ejecutar(
      "INSERT INTO orden_descuentos (negocio_id, sucursal_id, orden_id, item_id, tipo, valor, monto, motivo, nota, pidio, usuario_id, cupon_id) VALUES (?,?,?,NULL,'cupon',?,0,'cupon',?,NULL,?,?)",
      [t.nid, Number(o['sucursal_id']), ordenId, cupon.valor.toFixed(2), cupon.codigo, usuarioId, cupon.id],
    );
    const total = await recalcularTotal(t, ordenId);
    const monto = redondear(antes - total);
    if (monto <= 0.004) throw fallo('Ese cupón no aplica a este pedido (revisa la compra mínima o los platillos que cubre).', 409);
    if (total + 0.004 < (await montoPagado(t, ordenId))) throw fallo('Ese pedido ya tiene pagos mayores al total con este cupón. Anula primero el pago.', 409);
    await t.ejecutar('UPDATE orden_descuentos SET monto = ? WHERE id = ?', [monto.toFixed(2), Number((ins as unknown as { insertId?: number }).insertId ?? 0)]);
    return { total, monto, nombre: cupon.nombre, codigo: cupon.codigo };
  });
}

/** Quita el cupón del pedido (el descuento queda anulado y el uso se libera). */
export async function quitarCupon(c: Cx, ordenId: number, usuarioId: number): Promise<{ total: number }> {
  return enTransaccion(c, async (t) => {
    await t.filas('SELECT id FROM ordenes WHERE id = ? AND negocio_id = ? FOR UPDATE', [ordenId, t.nid]);
    const r = await t.ejecutar("UPDATE orden_descuentos SET anulado = 1, anulado_por = ?, anulado_en = NOW() WHERE orden_id = ? AND negocio_id = ? AND tipo = 'cupon' AND anulado = 0", [usuarioId, ordenId, t.nid]);
    if (r.affectedRows === 0) throw fallo('Este pedido no tiene cupón.', 404);
    return { total: await recalcularTotal(t, ordenId) };
  });
}

/** Cupón activo de un pedido, para mostrarlo. */
export async function cuponDeOrden(c: Cx, ordenId: number): Promise<{ codigo: string; monto: number } | null> {
  const f = (await c.filas("SELECT nota, monto FROM orden_descuentos WHERE orden_id = ? AND negocio_id = ? AND tipo = 'cupon' AND anulado = 0 LIMIT 1", [ordenId, c.nid]))[0];
  return f ? { codigo: String(f['nota']), monto: Number(f['monto']) } : null;
}

/** Para un pedido que todavía no existe: valida el cupón y calcula cuánto descontaría (estimado: la promoción se reparte proporcional entre los renglones). */
export async function cotizarCupon(c: Cx, codigo: unknown, sucursal: number, modalidad: string, lineas: { productoId: number; cantidad: number; precio: number; extras?: number[] }[], ahorroPromo: number): Promise<{ codigo: string; nombre: string; monto: number }> {
  const cupon = await revisarCupon(c, await buscarCupon(c, codigo), sucursal, modalidad);
  const bruto = lineas.reduce((s, l) => s + l.cantidad * l.precio, 0);
  const subtotal = Math.max(0, bruto - ahorroPromo);
  const cats = new Map<number, number | null>();
  const idsP = [...new Set(lineas.map((l) => l.productoId))];
  if (idsP.length) for (const f of await c.filas(`SELECT id, categoria_id FROM productos WHERE negocio_id = ? AND id IN (${idsP.map(() => '?').join(',')})`, [c.nid, ...idsP])) cats.set(Number(f['id']), f['categoria_id'] === null ? null : Number(f['categoria_id']));
  const monto = await montoCupon(c, cupon, sucursal, subtotal, lineas.map((l) => {
    const g = l.cantidad * l.precio;
    return { neto: bruto > 0 ? g - (ahorroPromo * g) / bruto : g, producto_id: l.productoId, categoria_id: cats.get(l.productoId) ?? null, combo: false, extras: l.extras ?? [] };
  }));
  if (monto <= 0.004) throw fallo('Ese cupón no aplica a lo que llevas (revisa la compra mínima o los platillos que cubre).', 409);
  return { codigo: cupon.codigo, nombre: cupon.nombre, monto };
}
