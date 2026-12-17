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
  resurtido_pedir: { nombre: 'Pedir resurtido', ayuda: 'Avisar desde Cocina qué insumos se están acabando. El aviso le llega a quien compra.' },
  agotados_indicar: { nombre: 'Gestionar agotados', ayuda: 'Ver los agotados del día desde Cocina e indicar qué insumo se acabó, para que llegue a Resurtir y a Por comprar.' },
  inventario_entradas: { nombre: 'Agregar inventario', ayuda: 'Registrar lo que llegó (entradas) a mano o por Excel.' },
};

export async function permisosDe(usuarioId: number): Promise<string[]> {
  const propios = (await filas('SELECT permiso FROM usuario_permisos WHERE usuario_id = ?', [usuarioId])).map((r) => String(r['permiso']));
  // Lo que se dio a un puesto completo (Inventario → Ajustes → Cocina) lo tiene toda persona de ese puesto
  const r = (await filas("SELECT u.rol, a.valor FROM usuarios u JOIN ajustes a ON a.negocio_id = u.negocio_id AND a.clave = 'inv_cocina_roles' WHERE u.id = ?", [usuarioId]))[0];
  if (r) {
    try {
      const m = JSON.parse(String(r['valor'])) as Record<string, string[]>;
      for (const [clave, roles] of Object.entries(m)) if (Array.isArray(roles) && roles.includes(String(r['rol'])) && !propios.includes(clave)) propios.push(clave);
    } catch { /* valor dañado: sin permisos por puesto */ }
  }
  return propios;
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
