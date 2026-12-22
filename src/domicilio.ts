/**
 * Dirección de entrega de un pedido a domicilio, por campos: calle, número, colonia y municipio (obligatorios)
 * y, si el teléfono dio su ubicación (GPS del propio celular), las coordenadas para que el mapa lleve al punto exacto.
 * `direccion` sigue guardándose como un solo texto armado con esos campos, para todo lo que ya la muestra.
 */
import { fallo } from './errores.js';

export interface Domicilio {
  direccion: string;
  calle: string;
  numero: string;
  colonia: string;
  municipio: string;
  lat: number | null;
  lng: number | null;
}

const texto = (v: unknown, max = 80): string => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

export function leerDomicilio(d: Record<string, unknown>): Domicilio {
  const calle = texto(d['calle']), numero = texto(d['numero'], 20), colonia = texto(d['colonia']), municipio = texto(d['municipio']);
  if (calle.length < 2) throw fallo('Escribe la calle de entrega.');
  if (numero === '') throw fallo('Escribe el número de la dirección (si no tiene, pon S/N).');
  if (colonia.length < 2) throw fallo('Escribe la colonia de entrega.');
  if (municipio.length < 2) throw fallo('Escribe el municipio de entrega.');
  let lat: number | null = null, lng: number | null = null;
  if (d['lat'] !== undefined && d['lat'] !== null && d['lng'] !== undefined && d['lng'] !== null) {
    const a = Number(d['lat']), b = Number(d['lng']);
    if (Number.isFinite(a) && Number.isFinite(b) && Math.abs(a) <= 90 && Math.abs(b) <= 180 && !(a === 0 && b === 0)) { lat = Math.round(a * 1e6) / 1e6; lng = Math.round(b * 1e6) / 1e6; }
  }
  return { direccion: `${calle} ${numero}, Col. ${colonia}, ${municipio}`, calle, numero, colonia, municipio, lat, lng };
}
