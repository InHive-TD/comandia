/**
 * Permisos adicionales por persona (delegar funciones sin crear un rol nuevo).
 * El administrador de la empresa los da en Usuarios; valen solo en las sucursales que esa persona ya tiene asignadas.
 * Administrador y gerente tienen todos los permisos de su alcance por ser quienes gestionan.
 */
import type { FastifyRequest } from 'fastify';
import { requerirRol, type Usuario } from './auth.js';
import { filas } from './db.js';
import { ErrorHttp } from './errores.js';

/** Catálogo: clave → texto para la pantalla de Usuarios. Para agregar uno basta sumarlo aquí. */
/** `roles`: si se indica, solo esos roles pueden tenerlo (por defecto cualquier rol: transversal). */
export const PERMISOS: Record<string, { nombre: string; ayuda: string; roles?: string[] }> = {
  jornada: { nombre: 'Abrir y cerrar la sucursal', ayuda: 'Confirmar la apertura y hacer el cierre de inventario del día.' },
  inventario_conteo: { nombre: 'Contar inventario', ayuda: 'Capturar el conteo físico de insumos.' },
  bitacora_ver: { nombre: 'Ver registro de actividad', ayuda: 'Ver lo que hacen las personas de su sucursal. Solo lectura: no se puede editar ni borrar.', roles: ['gerente'] },
  produccion_registrar: { nombre: 'Registrar producción', ayuda: 'Producir preparados (bases y salsas) y registrar sus mermas.' },
  inventario_entradas: { nombre: 'Agregar inventario', ayuda: 'Registrar lo que llegó (entradas) a mano o por Excel.' },
};

export async function permisosDe(usuarioId: number): Promise<string[]> {
  return (await filas('SELECT permiso FROM usuario_permisos WHERE usuario_id = ?', [usuarioId])).map((r) => String(r['permiso']));
}

/**
 * Sesión de quien tiene el permiso (o gestiona: administrador y gerente). Quien lo tiene por delegación trabaja siempre en su sucursal.
 * Devuelve el usuario con `alcance` = su sucursal (null = toda la empresa, solo administrador).
 */
export async function requerirPermiso(req: FastifyRequest, ...claves: string[]): Promise<Usuario> {
  const u = await requerirRol(req);
  if (u.rol === 'admin' || u.rol === 'gerente') return u;
  const tiene = await permisosDe(u.id);
  if (!claves.some((c) => tiene.includes(c))) throw new ErrorHttp(403, 'sin_permiso', 'No tienes permiso para hacer esto. Pídelo al administrador.');
  return { ...u, alcance: u.sucursalActiva };
}
