/**
 * Bitácora de actividad: quién hizo qué, dónde y cuándo. Es solo de agregar:
 *   - la base de datos rechaza UPDATE y DELETE (triggers), y
 *   - cada registro guarda el código (hash) del anterior de la misma empresa, así que cualquier alteración o hueco se detecta al verificar.
 * Un gancho global registra TODA acción que cambia datos de quien tiene sesión (por eso lo nuevo queda registrado sin tocar cada ruta).
 * Nunca se guarda el contenido de la petición (contraseñas, tokens…): solo ruta, acción, el id afectado y, si la ruta lo pone, un resumen.
 */
import { createHash } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { fila, filas, transaccion } from './db.js';

const cola = new Map<number, Promise<unknown>>();   // un registro a la vez por empresa: la cadena de códigos necesita orden

export interface Registro {
  negocio: number; usuario?: { id: number; nombre: string; rol: string } | null; sucursal?: number | null;
  metodo: string; ruta: string; accion?: string | null; entidad?: number | null; resumen?: string | null; estado?: number; ip?: string | null;
}

const codigo = (prev: string, r: Registro, cuando: string): string =>
  createHash('sha256').update(JSON.stringify([prev, r.negocio, r.usuario?.id ?? null, r.usuario?.nombre.slice(0, 80) ?? null, r.usuario?.rol ?? null, r.ip?.slice(0, 45) ?? null, r.sucursal ?? null, r.metodo, r.ruta, r.accion ?? null, r.entidad ?? null, r.resumen ?? null, r.estado ?? 200, cuando])).digest('hex');

/** Agrega un registro. Nunca lanza error: la bitácora no debe frenar el trabajo. */
export function registrar(r: Registro): Promise<void> {
  const previa = cola.get(r.negocio) ?? Promise.resolve();
  const sig = previa.then(async () => {
    try {
      await transaccion(async (tx) => {
        const u = (await tx.filas('SELECT hash FROM bitacora WHERE negocio_id = ? ORDER BY id DESC LIMIT 1 FOR UPDATE', [r.negocio]))[0];
        const prev = u ? String(u['hash']) : '0'.repeat(64);
        const cuando = (await tx.filas("SELECT DATE_FORMAT(NOW(3), '%Y-%m-%d %H:%i:%s.%f') AS t"))[0]?.['t'] as string;
        const hash = codigo(prev, r, cuando);
        await tx.ejecutar(
          'INSERT INTO bitacora (negocio_id, usuario_id, usuario_nombre, rol, sucursal_id, metodo, ruta, accion, entidad_id, resumen, estado, ip, creado_en, hash_prev, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [r.negocio, r.usuario?.id ?? null, r.usuario?.nombre.slice(0, 80) ?? null, r.usuario?.rol ?? null, r.sucursal ?? null, r.metodo.slice(0, 7), r.ruta.slice(0, 120), r.accion?.slice(0, 60) ?? null, r.entidad ?? null, r.resumen?.slice(0, 255) ?? null, r.estado ?? 200, r.ip?.slice(0, 45) ?? null, cuando, prev, hash],
        );
      });
    } catch (e) {
      console.error('[comandia] bitácora:', (e as Error).message);
    }
  });
  cola.set(r.negocio, sig);
  void sig.finally(() => { if (cola.get(r.negocio) === sig) cola.delete(r.negocio); });
  return sig as Promise<void>;
}

const LLAVES_ID = ['id', 'insumo_id', 'usuario_id', 'producto_id', 'orden_id', 'mesa_id', 'caja_id', 'compra_id'];

/** Gancho global (onResponse): registra lo que hizo el personal con sesión. Se agrega junto a `avisarAlGuardar`. */
export async function registrarActividad(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return;
  if (!req.negocio || !req.actor) return;
  if (reply.statusCode >= 400) return;
  const cuerpo = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? (req.body as Record<string, unknown>) : {};
  let entidad: number | null = null;
  for (const k of LLAVES_ID) { const n = Number(cuerpo[k]); if (Number.isInteger(n) && n > 0) { entidad = n; break; } }
  const ruta = (req.routeOptions?.url ?? req.url).split('?')[0] ?? '';
  const accion = typeof cuerpo['accion'] === 'string' ? cuerpo['accion'] : null;
  void registrar({ negocio: req.negocio.id, usuario: req.actor, sucursal: req.sucursalId || null, metodo: req.method, ruta, accion, entidad, resumen: req.resumenBitacora ?? null, estado: reply.statusCode, ip: req.ip });
}

/** Revisa la cadena de una empresa: devuelve el id del primer registro alterado (o null si todo coincide). */
export async function verificarCadena(negocio: number): Promise<{ revisados: number; roto: number | null }> {
  let prev = '0'.repeat(64);
  let desde = 0, revisados = 0;
  for (;;) {
    const lote = await filas(
      "SELECT id, usuario_id, usuario_nombre, rol, ip, sucursal_id, metodo, ruta, accion, entidad_id, resumen, estado, DATE_FORMAT(creado_en, '%Y-%m-%d %H:%i:%s.%f') AS t, hash_prev, hash FROM bitacora WHERE negocio_id = ? AND id > ? ORDER BY id LIMIT 1000",
      [negocio, desde],
    );
    if (lote.length === 0) return { revisados, roto: null };
    for (const x of lote) {
      const r: Registro = { negocio, usuario: x['usuario_id'] === null ? null : { id: Number(x['usuario_id']), nombre: String(x['usuario_nombre'] ?? ''), rol: String(x['rol'] ?? '') }, ip: x['ip'] === null ? null : String(x['ip']), sucursal: x['sucursal_id'] === null ? null : Number(x['sucursal_id']), metodo: String(x['metodo']), ruta: String(x['ruta']), accion: x['accion'] === null ? null : String(x['accion']), entidad: x['entidad_id'] === null ? null : Number(x['entidad_id']), resumen: x['resumen'] === null ? null : String(x['resumen']), estado: Number(x['estado']) };
      if (String(x['hash_prev']) !== prev || codigo(prev, r, String(x['t'])) !== String(x['hash'])) return { revisados, roto: Number(x['id']) };
      prev = String(x['hash']);
      desde = Number(x['id']);
      revisados++;
    }
  }
}

export async function ultimoRegistro(negocio: number): Promise<number> {
  return Number((await fila('SELECT COALESCE(MAX(id), 0) AS n FROM bitacora WHERE negocio_id = ?', [negocio]))?.['n'] ?? 0);
}
