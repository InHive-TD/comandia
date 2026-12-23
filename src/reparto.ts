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
/** `activo`: interruptor general (apagado por defecto). `sucursales`: en cuáles está encendido. */
/** Cómo se ve el portal del repartidor. */
export type InterfazReparto = 'compacta' | 'clasica' | 'parada' | 'pasos';
export const INTERFACES_REPARTO: InterfazReparto[] = ['compacta', 'clasica', 'parada', 'pasos'];
export interface RepartoCfg { activo: boolean; sucursales: number[]; asignacion: Asignacion; mensaje: string; interfaz: InterfazReparto }

export const MENSAJE_DEFECTO = 'Hola {cliente}, soy {repartidor} de {negocio}. Ya voy en camino con tu pedido {pedido}.';
export const REPARTO_DEFECTO: RepartoCfg = { activo: false, sucursales: [], asignacion: 'toma', mensaje: MENSAJE_DEFECTO, interfaz: 'compacta' };

export function limpiarCfg(v: unknown): RepartoCfg {
  const o = v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  const asig = o['asignacion'];
  const msg = typeof o['mensaje'] === 'string' ? o['mensaje'].replace(/\s+/g, ' ').trim().slice(0, 240) : '';
  const suc = Array.isArray(o['sucursales']) ? [...new Set((o['sucursales'] as unknown[]).map((x) => Math.trunc(Number(x))).filter((x) => Number.isInteger(x) && x > 0))] : [];
  return {
    activo: o['activo'] === true,
    sucursales: suc,
    asignacion: asig === 'caja' || asig === 'ambos' ? asig : 'toma',
    mensaje: msg !== '' ? msg : MENSAJE_DEFECTO,
    interfaz: INTERFACES_REPARTO.includes(o['interfaz'] as InterfazReparto) ? (o['interfaz'] as InterfazReparto) : 'compacta',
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

/** ¿El reparto está encendido en esta sucursal? */
export const repartoEn = (cfg: RepartoCfg, sucursalId: number): boolean => cfg.activo && cfg.sucursales.includes(sucursalId);

/** Condición SQL (sobre la tabla `usuarios` con alias `u`): quien reparte = rol Repartidor o permiso adicional «reparto». */
export const SQL_ES_REPARTIDOR = "(u.rol = 'repartidor' OR EXISTS (SELECT 1 FROM usuario_permisos pr WHERE pr.usuario_id = u.id AND pr.permiso = 'reparto'))";
