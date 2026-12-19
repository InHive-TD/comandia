/**
 * Código de colores y medidas de las órdenes en Cocina (Cocina → Ajustes). Un solo JSON por empresa en `ajustes`.
 *   GET  /admin/cocina/apariencia  → lo que usa la pantalla de Cocina (cualquier persona con sesión)
 *   POST /admin/cocina/apariencia  → { cfg } o { restablecer: true }  (administrador y gerente)
 * Solo se guardan los valores que se apartan de los de fábrica; sin nada guardado, Cocina se ve como siempre.
 */
import type { FastifyInstance } from 'fastify';
import { cuerpoJson, exigirMetodo, requerirGestion, requerirRol } from '../../auth.js';
import { ejecutar } from '../../db.js';
import { ajuste } from './inventario.js';

const COLORES = ['aqui', 'llevar', 'recoger', 'domicilio', 'combo', 'modificado', 'prioridad', 'prioridad_cinta', 'urgente', 'espera_ok', 'espera_media', 'espera_larga', 'preparando', 'listo', 'agenda', 'notas', 'carril_aqui', 'carril_llevar'];
const MEDIDAS: Record<string, [number, number]> = { ancho: [220, 560], franja: [2, 16], aro: [0, 10], radio: [0, 24], separacion: [4, 32], escala: [70, 200], turno: [60, 220], cliente: [60, 220], platillo: [60, 220], tiempo: [60, 220], etiquetas: [60, 220], notas: [60, 220] };

const TEXTOS = ['aqui', 'llevar', 'recoger', 'domicilio', 'combo', 'modificado', 'prioridad_cinta', 'espera_ok', 'espera_media', 'espera_larga', 'preparando', 'listo', 'agenda', 'notas', 'carril_aqui', 'carril_llevar'];   // colores donde se puede fijar el color del texto

const ESTILOS_TIPO = ['actual', 'A', 'B', 'C', 'D'];   // cómo se marca el tipo de pedido en la orden; D es el de fábrica y no se guarda

function limpiar(entrada: unknown): { colores: Record<string, string>; texto: Record<string, string>; medidas: Record<string, number>; animaciones: boolean; estilo_tipo: string } {
  const e = (entrada && typeof entrada === 'object' ? entrada : {}) as Record<string, unknown>;
  const colores: Record<string, string> = {};
  const c = (e['colores'] && typeof e['colores'] === 'object' ? e['colores'] : {}) as Record<string, unknown>;
  for (const k of COLORES) if (typeof c[k] === 'string' && /^#[0-9a-fA-F]{6}$/.test(c[k] as string)) colores[k] = (c[k] as string).toLowerCase();
  const texto: Record<string, string> = {};
  const tx = (e['texto'] && typeof e['texto'] === 'object' ? e['texto'] : {}) as Record<string, unknown>;
  for (const k of TEXTOS) if (typeof tx[k] === 'string' && /^#[0-9a-fA-F]{6}$/.test(tx[k] as string)) texto[k] = (tx[k] as string).toLowerCase();
  const medidas: Record<string, number> = {};
  const m = (e['medidas'] && typeof e['medidas'] === 'object' ? e['medidas'] : {}) as Record<string, unknown>;
  for (const [k, [lo, hi]] of Object.entries(MEDIDAS)) { const v = Number(m[k]); if (m[k] !== undefined && m[k] !== null && m[k] !== '' && Number.isFinite(v)) medidas[k] = Math.min(hi, Math.max(lo, Math.round(v))); }
  const est = typeof e['estilo_tipo'] === 'string' && ESTILOS_TIPO.includes(e['estilo_tipo']) ? e['estilo_tipo'] : 'D';
  return { colores, texto, medidas, animaciones: e['animaciones'] !== false, estilo_tipo: est };
}

export async function rutasAdminAparienciaCocina(app: FastifyInstance): Promise<void> {
  const leer = async (nid: number) => { try { return limpiar(JSON.parse((await ajuste(nid, 'cocina_apariencia')) ?? '{}')); } catch { return limpiar({}); } };

  app.get('/admin/cocina/apariencia', async (req) => {
    await requerirRol(req);
    return { ok: true, cfg: await leer(req.negocio.id) };
  });

  app.post('/admin/cocina/apariencia', async (req) => {
    exigirMetodo(req, 'POST');
    await requerirGestion(req);
    const d = cuerpoJson(req);
    const cfg = d['restablecer'] === true ? limpiar({}) : limpiar(d['cfg']);
    await ejecutar("INSERT INTO ajustes (negocio_id, clave, valor) VALUES (?, 'cocina_apariencia', ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor)", [req.negocio.id, JSON.stringify(cfg)]);
    req.resumenBitacora = d['restablecer'] === true ? 'Restableció los colores de las órdenes de Cocina' : 'Cambió los colores y medidas de las órdenes de Cocina';
    return { ok: true, cfg };
  });
}
