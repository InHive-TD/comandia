/**
 * Control de descuentos, cortesías y cancelaciones (opcional, apagado por defecto).
 * Encendido: cada acción exige el permiso del ROL de quien la hace (el dueño siempre puede), un motivo, y queda en la
 * bitácora con quién lo pidió (texto libre), quién lo autorizó (el usuario que lo hizo), monto y pedido.
 * Apagado: nada de esto se usa y el sistema funciona como siempre.
 */
import type { Usuario } from './auth.js';
import type { CajaCfg } from './cajaCfg.js';
import { fallo } from './errores.js';
import { enTransaccion, montoPagado, recalcularTotal, redondear, type Cx } from './ordenes.js';

export const MOTIVOS: Record<string, string> = {
  cortesia_casa: 'Cortesía de la casa',
  queja_cliente: 'Queja o mal servicio',
  error_pedido: 'Error en el pedido',
  producto_agotado: 'Producto agotado',
  cliente_se_fue: 'El cliente se fue / se arrepintió',
  promocion: 'Promoción o convenio',
  empleado: 'Consumo de empleado',
  otro: 'Otro (explicar en la nota)',
};
export const TIPOS_DESCUENTO = ['pct', 'monto', 'platillo', 'cortesia'] as const;
type Accion = 'descuento' | 'cortesia' | 'cancelar';
type Fila = Record<string, unknown>;

const texto = (v: unknown, max: number): string | null => {
  const t = [...String(v ?? '').trim()].slice(0, max).join('');
  return t === '' ? null : t;
};

/** ¿Este usuario puede hacer la acción? Con el control apagado siempre (así funcionaba antes). */
export function puede(cfg: CajaCfg, u: Usuario, accion: Accion): boolean {
  if (!cfg.control) return true;
  return u.rol === 'admin' || cfg.perm[accion].includes(u.rol);
}

function exigir(cfg: CajaCfg, u: Usuario, accion: Accion): void {
  if (!puede(cfg, u, accion)) throw fallo('Tu rol no tiene permiso para esto. Pídele a un encargado que lo autorice.', 403);
}

/** Motivo y nota ya validados (el motivo es obligatorio; «Otro» exige explicación). */
export function leerMotivo(datos: Record<string, unknown>): { motivo: string; nota: string | null; pidio: string | null } {
  const motivo = String(datos['motivo'] ?? '');
  if (!(motivo in MOTIVOS)) throw fallo('Elige el motivo.');
  const nota = texto(datos['nota'], 200);
  if (motivo === 'otro' && nota === null) throw fallo('Explica el motivo en la nota.');
  return { motivo, nota, pidio: texto(datos['pidio'], 60) };
}

async function bitacora(c: Cx, u: Usuario, f: { tipo: string; orden_id: number; item_id?: number | null; monto: number; detalle?: string | null; motivo: string; nota: string | null; pidio: string | null }): Promise<void> {
  await c.ejecutar(
    `INSERT INTO control_bitacora (negocio_id, sucursal_id, tipo, orden_id, item_id, monto, detalle, motivo, nota, pidio, usuario_id, rol) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    [c.nid, c.sid, f.tipo, f.orden_id, f.item_id ?? null, f.monto.toFixed(2), f.detalle ? [...f.detalle].slice(0, 120).join('') : null, f.motivo, f.nota, f.pidio, u.id, u.rol],
  );
}

/** Aplica un descuento o cortesía al pedido. Devuelve el total nuevo. */
export async function aplicarDescuento(c: Cx, u: Usuario, cfg: CajaCfg, datos: Record<string, unknown>): Promise<{ total: number; descuento: number }> {
  if (!cfg.control) throw fallo('El control de descuentos no está activado.', 409);
  const tipo = String(datos['tipo'] ?? '');
  if (!(TIPOS_DESCUENTO as readonly string[]).includes(tipo)) throw fallo('Elige el tipo de descuento.');
  exigir(cfg, u, tipo === 'cortesia' ? 'cortesia' : 'descuento');
  const m = leerMotivo(datos);
  const ordenId = Number(datos['orden_id'] ?? 0) || 0;
  const itemId = Number(datos['item_id'] ?? 0) || null;
  let valor = Number(datos['valor'] ?? 0);
  if (tipo === 'cortesia') valor = 100;
  else if (!Number.isFinite(valor) || valor <= 0) throw fallo('Escribe cuánto descontar.');
  if ((tipo === 'pct' || tipo === 'platillo') && valor > 100) throw fallo('El porcentaje no puede pasar de 100.');
  if (tipo === 'monto' && valor > 100000) throw fallo('Ese monto es demasiado grande.');
  if (tipo === 'platillo' && itemId === null) throw fallo('Elige el platillo.');
  valor = redondear(valor);

  return enTransaccion(c, async (t) => {
    const o = (await t.filas('SELECT estado, total, descuento FROM ordenes WHERE id = ? AND negocio_id = ? AND sucursal_id = ? FOR UPDATE', [ordenId, t.nid, t.sid]))[0];
    if (!o) throw fallo('Ese pedido ya no existe.', 404);
    if (o['estado'] === 'cancelada') throw fallo('Ese pedido está cancelado.', 409);
    let nombre = 'Todo el pedido';
    if (itemId !== null) {
      const it = (await t.filas('SELECT nombre_producto FROM orden_items WHERE id = ? AND orden_id = ?', [itemId, ordenId]))[0];
      if (!it) throw fallo('Ese platillo ya no está en el pedido.', 404);
      nombre = String(it['nombre_producto']);
    }
    const antes = Number(o['total']);
    const ins = await t.ejecutar(
      `INSERT INTO orden_descuentos (negocio_id, sucursal_id, orden_id, item_id, tipo, valor, monto, motivo, nota, pidio, usuario_id) VALUES (?,?,?,?,?,?,0,?,?,?,?)`,
      [t.nid, t.sid, ordenId, itemId, tipo, valor.toFixed(2), m.motivo, m.nota, m.pidio, u.id],
    );
    const total = await recalcularTotal(t, ordenId);
    const pagado = await montoPagado(t, ordenId);
    if (total + 0.004 < pagado) throw fallo('Ese pedido ya tiene pagos mayores al total con este descuento. Anula primero el pago.', 409);
    const monto = redondear(antes - total);
    if (monto <= 0.004) throw fallo('Ese descuento no cambia el total.', 409);
    const id = Number((ins as unknown as { insertId?: number }).insertId ?? 0);
    if (id > 0) await t.ejecutar('UPDATE orden_descuentos SET monto = ? WHERE id = ?', [monto.toFixed(2), id]);
    const et = tipo === 'cortesia' ? 'Cortesía' : tipo === 'pct' ? `${valor}%` : tipo === 'monto' ? `$${valor}` : `${valor}% a`;
    await bitacora(t, u, { tipo: tipo === 'cortesia' ? 'cortesia' : 'descuento', orden_id: ordenId, item_id: itemId, monto, detalle: `${et} · ${nombre}`, ...m });
    const d = (await t.filas('SELECT descuento FROM ordenes WHERE id = ?', [ordenId]))[0];
    return { total, descuento: Number(d?.['descuento'] ?? 0) };
  });
}

/** Quita un descuento ya aplicado (queda anulado, no se borra). */
export async function quitarDescuento(c: Cx, u: Usuario, cfg: CajaCfg, datos: Record<string, unknown>): Promise<{ total: number }> {
  if (!cfg.control) throw fallo('El control de descuentos no está activado.', 409);
  const m = leerMotivo(datos);
  const id = Number(datos['id'] ?? 0) || 0;
  return enTransaccion(c, async (t) => {
    const d = (await t.filas('SELECT * FROM orden_descuentos WHERE id = ? AND negocio_id = ? AND anulado = 0 FOR UPDATE', [id, t.nid]))[0];
    if (!d) throw fallo('Ese descuento ya no existe.', 404);
    exigir(cfg, u, String(d['tipo']) === 'cortesia' ? 'cortesia' : 'descuento');
    const ordenId = Number(d['orden_id']);
    await t.filas('SELECT id FROM ordenes WHERE id = ? FOR UPDATE', [ordenId]);
    const antes = Number((await t.filas('SELECT total FROM ordenes WHERE id = ?', [ordenId]))[0]?.['total'] ?? 0);
    await t.ejecutar('UPDATE orden_descuentos SET anulado = 1, anulado_por = ?, anulado_en = NOW() WHERE id = ?', [u.id, id]);
    const total = await recalcularTotal(t, ordenId);
    await bitacora(t, u, { tipo: 'descuento_quitado', orden_id: ordenId, item_id: d['item_id'] === null ? null : Number(d['item_id']), monto: redondear(total - antes), detalle: 'Se quitó un descuento', ...m });
    return { total };
  });
}

/** Cancelación de un pedido o de un renglón: con el control encendido exige permiso y motivo, y deja bitácora. */
export async function revisarCancelacion(c: Cx, u: Usuario, cfg: CajaCfg, datos: Record<string, unknown>): Promise<{ motivo: string; nota: string | null; pidio: string | null } | null> {
  if (!cfg.control) return null;
  exigir(cfg, u, 'cancelar');
  return leerMotivo(datos);
}

export async function anotarCancelacion(c: Cx, u: Usuario, m: { motivo: string; nota: string | null; pidio: string | null }, f: { orden_id: number; item_id?: number | null; monto: number; detalle: string }): Promise<void> {
  await bitacora(c, u, { tipo: f.item_id ? 'cancel_platillo' : 'cancel_pedido', orden_id: f.orden_id, item_id: f.item_id ?? null, monto: f.monto, detalle: f.detalle, ...m });
}

/** Reporte de la bitácora por periodo (fechas AAAA-MM-DD, ambas incluidas). `sucursal` 0 = todas las de la empresa. */
export async function reporteControl(c: Cx, desde: string, hasta: string, sucursal: number): Promise<{ filas: Fila[]; resumen: Fila[]; sucursales: Fila[] }> {
  const filtro = sucursal > 0 ? ' AND b.sucursal_id = ?' : '';
  const pars: unknown[] = sucursal > 0 ? [c.nid, desde, hasta, sucursal] : [c.nid, desde, hasta];
  const filas = await c.filas(
    `SELECT b.id, DATE_FORMAT(b.creado_en, '%Y-%m-%d %H:%i') AS cuando, b.tipo, b.orden_id, o.turno, o.fecha_turno, b.monto, b.detalle, b.motivo, b.nota, b.pidio, u.nombre AS autorizo, b.rol, s.nombre AS sucursal
       FROM control_bitacora b LEFT JOIN usuarios u ON u.id = b.usuario_id LEFT JOIN ordenes o ON o.id = b.orden_id LEFT JOIN sucursales s ON s.id = b.sucursal_id
      WHERE b.negocio_id = ? AND DATE(b.creado_en) BETWEEN ? AND ?${filtro} ORDER BY b.id DESC LIMIT 1000`,
    pars,
  );
  const resumen = await c.filas(
    `SELECT b.tipo, COUNT(*) AS veces, COALESCE(SUM(b.monto), 0) AS monto FROM control_bitacora b
      WHERE b.negocio_id = ? AND DATE(b.creado_en) BETWEEN ? AND ?${filtro} GROUP BY b.tipo`,
    pars,
  );
  const sucursales = await c.filas('SELECT id, nombre FROM sucursales WHERE negocio_id = ? ORDER BY id', [c.nid]);
  return { filas: filas.map((f) => ({ ...f, motivo_txt: String(f['motivo']) === 'cupon' ? 'Cupón' : (MOTIVOS[String(f['motivo'])] ?? f['motivo']) })), resumen, sucursales };
}
