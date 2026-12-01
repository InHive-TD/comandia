/**
 * Datos que se imprimen en el ticket de cobro (ajustes.ticket_cfg, JSON por empresa):
 * datos fiscales, mensaje final y un espacio reservado para el QR de facturación.
 */
import { filas } from './db.js';

export interface TicketCfg {
  fiscal: { activo: boolean; razon: string; rfc: string; direccion: string; telefono: string };
  mensaje: { activo: boolean; texto: string };
  qr: { activo: boolean; leyenda: string };
}

export const TICKET_DEFECTO: TicketCfg = {
  fiscal: { activo: false, razon: '', rfc: '', direccion: '', telefono: '' },
  mensaje: { activo: true, texto: '¡Gracias por tu visita!' },
  qr: { activo: false, leyenda: 'Escanea para facturar' },
};

const txt = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, max) : '');
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

export function limpiarTicketCfg(v: unknown): TicketCfg {
  const o = obj(v), f = obj(o['fiscal']), m = obj(o['mensaje']), q = obj(o['qr']);
  const rfc = txt(f['rfc'], 13).toUpperCase();
  return {
    fiscal: { activo: f['activo'] === true, razon: txt(f['razon'], 80), rfc, direccion: txt(f['direccion'], 120), telefono: txt(f['telefono'], 20) },
    mensaje: { activo: m['activo'] !== false, texto: txt(m['texto'], 120) },
    qr: { activo: q['activo'] === true, leyenda: txt(q['leyenda'], 40) },
  };
}

export async function leerTicketCfg(negocioId: number): Promise<TicketCfg> {
  const f = (await filas('SELECT valor FROM ajustes WHERE negocio_id = ? AND clave = ?', [negocioId, 'ticket_cfg']))[0];
  if (!f || typeof f['valor'] !== 'string') return TICKET_DEFECTO;
  try { return limpiarTicketCfg(JSON.parse(f['valor'])); } catch { return TICKET_DEFECTO; }
}
