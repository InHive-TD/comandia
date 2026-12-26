/**
 * Reservaciones de mesa (opcional, apagado por defecto).
 *   `reservas_cfg`        (toda la empresa) {activo}: interruptor general.
 *   `reservas_cfg@<suc>`  (una sucursal)    {activo, duracion_min, antes_min, anticipacion_min, dias_max, intervalo_min, hora_ini, hora_fin, personas_max}.
 * Para que una sucursal acepte reservaciones deben estar encendidos el general Y el de la sucursal.
 * Una reservación ocupa UNA mesa de la sucursal desde `inicio` hasta `fin`; la mesa se ve bloqueada desde `antes_min` minutos antes.
 */
import type { Cx } from './ordenes.js';

export interface CfgReservas {
  activo: boolean; duracion_min: number; antes_min: number; anticipacion_min: number; dias_max: number;
  intervalo_min: number; hora_ini: string; hora_fin: string; personas_max: number;
  /** Cómo se reserva: 'zona' (personas + zona, por defecto), 'capacidad' (solo personas) o 'mesa' (el personal elige la mesa). */
  modo: 'zona' | 'capacidad' | 'mesa';
  /** 'libre' (por defecto): cualquier mesa sirve para cualquier número de personas; 'mesa': se usa la capacidad de cada mesa. */
  capacidad_modo: 'libre' | 'mesa';
}
/** Duración 0 = sin definir: la mesa se aparta solo en su horario (un bloque del intervalo). */
export const duracionDe = (cfg: CfgReservas): number => cfg.duracion_min || cfg.intervalo_min;
export const CFG_BASE: CfgReservas = { activo: false, duracion_min: 90, antes_min: 30, anticipacion_min: 60, dias_max: 30, intervalo_min: 30, hora_ini: '13:00', hora_fin: '21:00', personas_max: 0, modo: 'zona', capacidad_modo: 'libre' };

const leerJson = (v: unknown): Record<string, unknown> => { try { const o = JSON.parse(String(v ?? '{}')); return o && typeof o === 'object' ? o : {}; } catch { return {}; } };
const entre = (v: unknown, min: number, max: number, def: number): number => { const n = Math.trunc(Number(v)); return Number.isFinite(n) && n >= min && n <= max ? n : def; };
const hora = (v: unknown, def: string): string => (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v ?? '')) ? String(v) : def);

export function limpiarCfg(o: Record<string, unknown>): CfgReservas {
  return {
    activo: o['activo'] === true,
    duracion_min: Number(o['duracion_min']) === 0 ? 0 : entre(o['duracion_min'], 30, 360, CFG_BASE.duracion_min), antes_min: entre(o['antes_min'], 0, 240, CFG_BASE.antes_min),
    anticipacion_min: entre(o['anticipacion_min'], 0, 10080, CFG_BASE.anticipacion_min), dias_max: entre(o['dias_max'], 1, 365, CFG_BASE.dias_max),
    intervalo_min: [15, 30, 60].includes(Number(o['intervalo_min'])) ? Number(o['intervalo_min']) : CFG_BASE.intervalo_min,
    hora_ini: hora(o['hora_ini'], CFG_BASE.hora_ini), hora_fin: hora(o['hora_fin'], CFG_BASE.hora_fin), personas_max: Number(o['personas_max']) === 0 ? 0 : entre(o['personas_max'], 1, 60, CFG_BASE.personas_max),
    modo: o['modo'] === 'capacidad' || o['modo'] === 'mesa' ? o['modo'] : 'zona',
    capacidad_modo: o['capacidad_modo'] === 'mesa' ? 'mesa' : 'libre',
  };
}

export async function reservasGlobal(c: Cx): Promise<boolean> {
  const f = (await c.filas("SELECT valor FROM ajustes WHERE negocio_id = ? AND clave = 'reservas_cfg'", [c.nid]))[0];
  return f ? leerJson(f['valor'])['activo'] === true : false;
}
/** (Beta, apagado por defecto) ¿el cliente puede reservar desde su celular? Va aparte del interruptor general. */
export async function reservasCliente(c: Cx): Promise<boolean> {
  const f = (await c.filas("SELECT valor FROM ajustes WHERE negocio_id = ? AND clave = 'reservas_cfg'", [c.nid]))[0];
  return f ? leerJson(f['valor'])['cliente'] === true : false;
}
export async function cfgSucursal(c: Cx, sucursal: number): Promise<CfgReservas> {
  const f = (await c.filas('SELECT valor FROM ajustes WHERE negocio_id = ? AND clave = ?', [c.nid, `reservas_cfg@${sucursal}`]))[0];
  return limpiarCfg(f ? leerJson(f['valor']) : {});
}
/** Configuración que vale hoy para la sucursal, o null si las reservaciones no están disponibles ahí (general o de la sucursal apagado). */
export async function cfgEfectiva(c: Cx, sucursal: number): Promise<CfgReservas | null> {
  if (!(await reservasGlobal(c))) return null;
  const cfg = await cfgSucursal(c, sucursal);
  return cfg.activo ? cfg : null;
}

// ---- tiempos: fechas «AAAA-MM-DD HH:MM:SS» sin zona, tal como las da la base de datos
export const aMs = (t: string): number => Date.UTC(Number(t.slice(0, 4)), Number(t.slice(5, 7)) - 1, Number(t.slice(8, 10)), Number(t.slice(11, 13)) || 0, Number(t.slice(14, 16)) || 0, 0);
const dos = (n: number): string => String(n).padStart(2, '0');
export const deMs = (ms: number): string => { const d = new Date(ms); return `${d.getUTCFullYear()}-${dos(d.getUTCMonth() + 1)}-${dos(d.getUTCDate())} ${dos(d.getUTCHours())}:${dos(d.getUTCMinutes())}:00`; };
export async function ahora(c: Cx): Promise<string> { return String((await c.filas("SELECT DATE_FORMAT(NOW(), '%Y-%m-%d %H:%i:%s') AS n"))[0]?.['n']); }

export interface Hueco { mesa_id: number; capacidad: number }

/** Mesas de la sucursal con capacidad suficiente y SIN reservación que se cruce con [inicio, fin), de la más justa a la más grande. */
export async function mesasLibres(c: Cx, sucursal: number, personas: number, inicio: string, fin: string, excluirReserva = 0, zonaId = 0, libre = true): Promise<Hueco[]> {
  const mesas = await c.filas(`SELECT id, cap_personas AS capacidad FROM mesas WHERE negocio_id = ? AND sucursal_id = ? AND activa = 1${libre ? '' : ' AND (cap_personas = 0 OR cap_personas >= ?)'}${zonaId ? ' AND zona_id = ?' : ''} ORDER BY cap_personas = 0, cap_personas, orden, id`, [c.nid, sucursal, ...(libre ? [] : [personas]), ...(zonaId ? [zonaId] : [])]);
  if (!mesas.length) return [];
  const ocupadas = new Set((await c.filas(
    `SELECT DISTINCT mesa_id FROM reservas WHERE negocio_id = ? AND sucursal_id = ? AND estado IN ('activa','sentada') AND inicio < ? AND fin > ? AND id <> ?`,
    [c.nid, sucursal, fin, inicio, excluirReserva],
  )).map((f) => Number(f['mesa_id'])));
  return mesas.filter((m) => !ocupadas.has(Number(m['id']))).map((m) => ({ mesa_id: Number(m['id']), capacidad: Number(m['capacidad']) }));
}

/** Horas disponibles de un día para N personas (las que tienen al menos una mesa libre y cumplen la anticipación mínima). */
export async function horasDisponibles(c: Cx, sucursal: number, cfg: CfgReservas, fecha: string, personas: number, zonaId = 0): Promise<string[]> {
  const n = aMs(await ahora(c));
  const hoy = deMs(n).slice(0, 10);
  if (fecha < hoy || aMs(`${fecha} 00:00`) > aMs(`${hoy} 00:00`) + cfg.dias_max * 86400000) return [];
  const salida: string[] = [];
  const [hi, mi] = cfg.hora_ini.split(':').map(Number) as [number, number];
  const [hf, mf] = cfg.hora_fin.split(':').map(Number) as [number, number];
  for (let m = hi * 60 + mi; m <= hf * 60 + mf; m += cfg.intervalo_min) {
    const hhmm = `${dos(Math.floor(m / 60))}:${dos(m % 60)}`;
    const ini = aMs(`${fecha} ${hhmm}`);
    if (ini < n + cfg.anticipacion_min * 60000) continue;
    if ((await mesasLibres(c, sucursal, personas, deMs(ini), deMs(ini + duracionDe(cfg) * 60000), 0, zonaId, cfg.capacidad_modo === 'libre')).length) salida.push(hhmm);
  }
  return salida;
}

export interface Bloqueo { reserva_id: number; hora: string; nombre: string; personas: number }
/** Mesas que hoy no se deben asignar por una reservación cercana (desde `antes_min` antes de la hora hasta que termina). mesa_id → quién. */
export async function mesasBloqueadas(c: Cx, sucursal: number): Promise<Map<number, Bloqueo>> {
  const cfg = await cfgEfectiva(c, sucursal);
  const mapa = new Map<number, Bloqueo>();
  if (!cfg) return mapa;
  for (const f of await c.filas(
    `SELECT id, mesa_id, nombre, personas, DATE_FORMAT(inicio, '%H:%i') AS hora FROM reservas
      WHERE negocio_id = ? AND sucursal_id = ? AND estado = 'activa' AND NOW() >= DATE_SUB(inicio, INTERVAL ? MINUTE) AND NOW() < fin ORDER BY inicio`,
    [c.nid, sucursal, cfg.antes_min],
  )) {
    const k = Number(f['mesa_id']);
    if (!mapa.has(k)) mapa.set(k, { reserva_id: Number(f['id']), hora: String(f['hora']), nombre: String(f['nombre']), personas: Number(f['personas']) });
  }
  return mapa;
}
