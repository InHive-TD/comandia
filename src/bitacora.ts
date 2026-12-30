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
  area?: string | null; tipo?: string | null; detalle?: string | null;
}

const codigo = (prev: string, r: Registro, cuando: string): string => {
  const campos: unknown[] = [prev, r.negocio, r.usuario?.id ?? null, r.usuario?.nombre.slice(0, 80) ?? null, r.usuario?.rol ?? null, r.ip?.slice(0, 45) ?? null, r.sucursal ?? null, r.metodo, r.ruta, r.accion ?? null, r.entidad ?? null, r.resumen ?? null, r.estado ?? 200, cuando];
  // Los registros anteriores al detalle no lo tienen: su código se calcula igual que siempre.
  if (r.area || r.tipo || r.detalle) campos.push(r.area ?? null, r.tipo ?? null, r.detalle ?? null);
  return createHash('sha256').update(JSON.stringify(campos)).digest('hex');
};

/** Lo que una ruta puede anotar de un cambio: qué se afectó y, si editó, el antes y el después de cada campo. */
export interface DetalleBitacora {
  area?: string; tipo?: 'creo' | 'cambio' | 'elimino' | 'cancelo' | 'ajuste';
  afecta?: string[]; cambios?: [campo: string, antes: unknown, despues: unknown][];
}

/** Anota el detalle de lo que hace esta petición (frase en español + nombres afectados + antes/después). Nunca pongas contraseñas ni llaves. */
export function anotar(req: FastifyRequest, frase: string, d: DetalleBitacora = {}): void {
  req.resumenBitacora = frase;
  req.detalleBitacora = d;
}

const corto = (v: unknown, n = 60): string => (v === null || v === undefined || v === '' ? '—' : String(v)).slice(0, n);
/** Detalle compacto (JSON de máximo ~2 KB): hasta 20 nombres afectados y 15 campos con su antes y después. */
function empaquetar(d: DetalleBitacora | undefined): string | null {
  if (!d) return null;
  const afecta = (d.afecta ?? []).filter((x) => x !== '');
  const cambios = (d.cambios ?? []).filter(([, a, b]) => corto(a) !== corto(b));
  if (!afecta.length && !cambios.length) return null;
  const o: Record<string, unknown> = {};
  if (afecta.length) { o['n'] = afecta.slice(0, 20).map((x) => corto(x)); if (afecta.length > 20) o['mas'] = afecta.length - 20; }
  if (cambios.length) o['c'] = cambios.slice(0, 15).map(([c, a, b]) => [corto(c, 40), corto(a), corto(b)]);
  const t = JSON.stringify(o);
  return t.length <= 2000 ? t : JSON.stringify({ ...o, c: undefined, n: (o['n'] as string[] | undefined)?.slice(0, 10) });
}

const VERBOS: Record<string, [string, string]> = {
  crear: ['Creó', 'creo'], alta: ['Creó', 'creo'], nuevo: ['Creó', 'creo'], agregar: ['Agregó', 'creo'], invitar: ['Invitó a', 'creo'],
  editar: ['Editó', 'cambio'], guardar: ['Guardó', 'cambio'], renombrar: ['Renombró', 'cambio'], toggle: ['Activó o desactivó', 'cambio'], asignar: ['Asignó', 'cambio'], mover: ['Movió', 'cambio'], ordenar: ['Reordenó', 'cambio'],
  eliminar: ['Eliminó', 'elimino'], borrar: ['Eliminó', 'elimino'], archivar: ['Archivó', 'elimino'], quitar: ['Quitó', 'elimino'],
  cancelar: ['Canceló', 'cancelo'], recibir: ['Recibió', 'cambio'], enviar: ['Envió', 'cambio'], confirmar: ['Confirmó', 'cambio'],
};
const AREAS: [RegExp, string][] = [
  [/inventario|existencia|receta|resurtid|merma|produccion|insumo|proveedor|jornada/i, 'Inventario'],
  [/platillo|producto|categoria|modificador|combo|promo|horario|conjunto|menu|agotado/i, 'Menú'],
  [/usuario|rol|permiso|personal/i, 'Usuarios'],
  [/sucursal|plano|mesa|qr|zona/i, 'Sucursales y mesas'],
  [/caja|pago|propina|corte|terminal/i, 'Caja'],
  [/reparto|repartidor/i, 'Reparto'],
  [/cocina|parrilla/i, 'Cocina'],
  [/ajuste|apariencia|config|marca|negocio|aviso|impres|ticket|factur/i, 'Ajustes'],
];
/** Área, tipo y frase por omisión a partir de la ruta y la acción (para que TODO el sistema quede legible aunque la ruta no anote detalle). */
function clasificar(metodo: string, ruta: string, accion: string | null): { area: string; tipo: string; frase: string } {
  const base = `${ruta} ${accion ?? ''}`;
  const area = AREAS.find(([re]) => re.test(base))?.[1] ?? 'Sistema';
  const partes = (accion ?? '').split('_').filter(Boolean);
  const verboK = [...partes].reverse().find((x) => VERBOS[x]) ?? (metodo === 'DELETE' ? 'eliminar' : '');
  const [verbo, tipo] = verboK ? VERBOS[verboK]! : ['Cambió', area === 'Ajustes' ? 'ajuste' : 'cambio'];
  const objeto = partes.filter((x) => x !== verboK).join(' ') || ruta.replace(/^\/:slug\/api\//, '').replace(/^admin\//, '').replace(/[-_/]+/g, ' ').trim();
  return { area, tipo: area === 'Ajustes' && tipo === 'cambio' ? 'ajuste' : tipo, frase: `${verbo} ${objeto}`.trim() };
}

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
          'INSERT INTO bitacora (negocio_id, usuario_id, usuario_nombre, rol, sucursal_id, metodo, ruta, accion, entidad_id, resumen, estado, ip, creado_en, hash_prev, hash, area, tipo, detalle) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [r.negocio, r.usuario?.id ?? null, r.usuario?.nombre.slice(0, 80) ?? null, r.usuario?.rol ?? null, r.sucursal ?? null, r.metodo.slice(0, 7), r.ruta.slice(0, 120), r.accion?.slice(0, 60) ?? null, r.entidad ?? null, r.resumen?.slice(0, 255) ?? null, r.estado ?? 200, r.ip?.slice(0, 45) ?? null, cuando, prev, hash, r.area?.slice(0, 30) ?? null, r.tipo?.slice(0, 10) ?? null, r.detalle ?? null],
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
  const auto = clasificar(req.method, ruta, accion);
  const det = req.detalleBitacora;
  void registrar({ negocio: req.negocio.id, usuario: req.actor, sucursal: req.sucursalId || null, metodo: req.method, ruta, accion, entidad, resumen: req.resumenBitacora ?? auto.frase, estado: reply.statusCode, ip: req.ip, area: det?.area ?? auto.area, tipo: det?.tipo ?? auto.tipo, detalle: empaquetar(det) });
}

/** Revisa la cadena de una empresa: devuelve el id del primer registro alterado (o null si todo coincide). */
export async function verificarCadena(negocio: number): Promise<{ revisados: number; roto: number | null }> {
  let prev = '0'.repeat(64);
  let desde = 0, revisados = 0;
  for (;;) {
    const lote = await filas(
      "SELECT id, usuario_id, usuario_nombre, rol, ip, sucursal_id, metodo, ruta, accion, entidad_id, resumen, estado, area, tipo, detalle, DATE_FORMAT(creado_en, '%Y-%m-%d %H:%i:%s.%f') AS t, hash_prev, hash FROM bitacora WHERE negocio_id = ? AND id > ? ORDER BY id LIMIT 1000",
      [negocio, desde],
    );
    if (lote.length === 0) return { revisados, roto: null };
    for (const x of lote) {
      const r: Registro = { negocio, usuario: x['usuario_id'] === null ? null : { id: Number(x['usuario_id']), nombre: String(x['usuario_nombre'] ?? ''), rol: String(x['rol'] ?? '') }, ip: x['ip'] === null ? null : String(x['ip']), sucursal: x['sucursal_id'] === null ? null : Number(x['sucursal_id']), metodo: String(x['metodo']), ruta: String(x['ruta']), accion: x['accion'] === null ? null : String(x['accion']), entidad: x['entidad_id'] === null ? null : Number(x['entidad_id']), resumen: x['resumen'] === null ? null : String(x['resumen']), estado: Number(x['estado']), area: x['area'] === null ? null : String(x['area']), tipo: x['tipo'] === null ? null : String(x['tipo']), detalle: x['detalle'] === null ? null : String(x['detalle']) };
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
