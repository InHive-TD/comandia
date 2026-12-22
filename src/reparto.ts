/**
 * Reparto a domicilio (opcional, apagado por defecto).
 *
 * Estados de un pedido a domicilio (sin columna nueva: se deducen):
 *   en cocina → «Listo para reparto» (estado 'lista') → «En camino» (tiene repartidor y hora de salida) → «Entregado» ('entregada').
 *
 * Quién asigna: 'toma' = el repartidor toma el pedido desde su portal · 'caja' = lo asigna Caja · 'ambos'.
 * Ajustes (por empresa, clave `reparto_cfg`): { activo, asignacion, mensaje }.
 */
import { fila } from './db.js';

export type Asignacion = 'toma' | 'caja' | 'ambos';
export interface RepartoCfg { activo: boolean; asignacion: Asignacion; mensaje: string }

export const MENSAJE_DEFECTO = 'Hola {cliente}, soy {repartidor} de {negocio}. Ya voy en camino con tu pedido {pedido}.';
export const REPARTO_DEFECTO: RepartoCfg = { activo: false, asignacion: 'toma', mensaje: MENSAJE_DEFECTO };

export function limpiarCfg(v: unknown): RepartoCfg {
  const o = v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  const asig = o['asignacion'];
  const msg = typeof o['mensaje'] === 'string' ? o['mensaje'].replace(/\s+/g, ' ').trim().slice(0, 240) : '';
  return {
    activo: o['activo'] === true,
    asignacion: asig === 'caja' || asig === 'ambos' ? asig : 'toma',
    mensaje: msg !== '' ? msg : MENSAJE_DEFECTO,
  };
}

export async function repartoCfg(negocioId: number): Promise<RepartoCfg> {
  const r = await fila("SELECT valor FROM ajustes WHERE negocio_id = ? AND clave = 'reparto_cfg'", [negocioId]);
  if (!r) return { ...REPARTO_DEFECTO };
  try { return limpiarCfg(JSON.parse(String(r['valor']))); } catch { return { ...REPARTO_DEFECTO }; }
}

/** Reemplaza {cliente} {repartidor} {negocio} {pedido} del mensaje de aviso. */
export function armarMensaje(plantilla: string, d: { cliente: string; repartidor: string; negocio: string; pedido: string }): string {
  return plantilla
    .replaceAll('{cliente}', d.cliente.split(' ')[0] ?? d.cliente)
    .replaceAll('{repartidor}', d.repartidor.split(' ')[0] ?? d.repartidor)
    .replaceAll('{negocio}', d.negocio)
    .replaceAll('{pedido}', d.pedido);
}
