/**
 * Datos que se imprimen en el ticket de cobro (ajustes.ticket_cfg, JSON por empresa):
 * datos fiscales, mensaje final y un espacio reservado para el QR de facturación.
 */
import { filas } from './db.js';
import { fallo } from './errores.js';

export interface TicketCfg {
  fiscal: { activo: boolean };   // los datos salen de Facturación
  mensaje: { activo: boolean; texto: string };
  qr: { activo: boolean; leyenda: string };
}

export const TICKET_DEFECTO: TicketCfg = {
  fiscal: { activo: false },
  mensaje: { activo: true, texto: '¡Gracias por tu visita!' },
  qr: { activo: false, leyenda: 'Escanea para facturar' },
};

const txt = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, max) : '');
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

export function limpiarTicketCfg(v: unknown): TicketCfg {
  const o = obj(v), f = obj(o['fiscal']), m = obj(o['mensaje']), q = obj(o['qr']);
  return {
    fiscal: { activo: f['activo'] === true },
    mensaje: { activo: m['activo'] !== false, texto: txt(m['texto'], 120) },
    qr: { activo: q['activo'] === true, leyenda: txt(q['leyenda'], 40) },
  };
}

export async function leerTicketCfg(negocioId: number): Promise<TicketCfg> {
  const f = (await filas('SELECT valor FROM ajustes WHERE negocio_id = ? AND clave = ?', [negocioId, 'ticket_cfg']))[0];
  if (!f || typeof f['valor'] !== 'string') return TICKET_DEFECTO;
  try { return limpiarTicketCfg(JSON.parse(f['valor'])); } catch { return TICKET_DEFECTO; }
}

/** Datos de facturación de la empresa (ajustes.facturacion_cfg): los usan el ticket y, después, la facturación. */
export interface Facturacion { razon: string; rfc: string; regimen: string; cp: string; direccion: string; telefono: string; correo: string; enlace: string; activo: boolean }
export const FACTURACION_VACIA: Facturacion = { razon: '', rfc: '', regimen: '', cp: '', direccion: '', telefono: '', correo: '', enlace: '', activo: false };

export function limpiarFacturacion(v: unknown, estricto = false): Facturacion {
  const o = obj(v);
  const f: Facturacion = { razon: txt(o['razon'], 120), rfc: txt(o['rfc'], 13).toUpperCase().replace(/\s+/g, ''), regimen: txt(o['regimen'], 80), cp: txt(o['cp'], 5), direccion: txt(o['direccion'], 160), telefono: txt(o['telefono'], 20), correo: txt(o['correo'], 120), enlace: txt(o['enlace'], 300).replace(/\s+/g, ''), activo: false };
  // Facturación para clientes: apagada por defecto; quien ya tenía enlace guardado antes de existir el interruptor lo conserva encendido.
  f.activo = o['activo'] === undefined ? f.enlace !== '' : o['activo'] === true;
  if (estricto) {
    if (f.rfc !== '' && !/^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/.test(f.rfc)) throw fallo('El RFC no parece válido: son 12 caracteres (empresa) o 13 (persona), por ejemplo TAV010101AB1.');
    if (f.cp !== '' && !/^\d{5}$/.test(f.cp)) throw fallo('El código postal son 5 números.');
    if (f.enlace !== '' && !/^https?:\/\/[^\s/$.?#][^\s]*\.[^\s]{2,}$/i.test(f.enlace)) throw fallo('El enlace de facturación debe empezar con https:// (por ejemplo https://tuempresa.facturama.mx).');
    if (f.correo !== '' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.correo)) throw fallo('Ese correo no parece válido.');
  }
  return f;
}
export async function leerFacturacion(negocioId: number): Promise<Facturacion> {
  const f = (await filas('SELECT valor FROM ajustes WHERE negocio_id = ? AND clave = ?', [negocioId, 'facturacion_cfg']))[0];
  if (!f || typeof f['valor'] !== 'string') return FACTURACION_VACIA;
  try { return limpiarFacturacion(JSON.parse(f['valor'])); } catch { return FACTURACION_VACIA; }
}
