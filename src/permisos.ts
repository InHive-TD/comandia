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
  produccion_registrar: { nombre: 'Registrar producción', ayuda: 'Producir preparados (bases y salsas) y registrar sus mermas.' },
  resurtido_pedir: { nombre: 'Pedir resurtido', ayuda: 'Avisar desde Cocina qué insumos se están acabando. El aviso le llega a quien compra.' },
  agotados_indicar: { nombre: 'Gestionar agotados', ayuda: 'Ver los agotados del día desde Cocina e indicar qué insumo se acabó, para que llegue a Resurtir y a Por comprar.' },
  entregadas_ver: { nombre: 'Ver pedidos entregados', ayuda: 'Ver la lista de pedidos entregados de las últimas 24 horas en la pantalla de Cocina. En Tomar pedidos, todos ven los «Finalizados» del día.', roles: ['taquero', 'caja'] },
  entregadas_reabrir: { nombre: 'Reabrir pedidos entregados', ayuda: 'Regresar a Cocina, con prioridad, un pedido ya entregado: aparece el botón «Reabrir» en «Finalizados» de Tomar pedidos. El tiempo de entrega original no cambia.' },
  mermas_registrar: { nombre: 'Registrar mermas', ayuda: 'Anotar lo que se perdió (caducó, se cayó, error de cocina…). Solo funciona si Mermas está activado en Inventario → Ajustes.' },
  reparto: { nombre: 'Repartir pedidos a domicilio', ayuda: 'Usar la pantalla de Repartidor: tomar pedidos a domicilio, llamar o avisar al cliente y marcarlos entregados. Solo en sucursales con reparto activo.' },
  caja_cobrar: { nombre: 'Cobrar en Caja', ayuda: 'Cobrar pedidos desde Tomar pedidos (Caja y Por cobrar), aunque los meseros en general no cobren en esta sucursal.', roles: ['mesero'] },
  inventario_entradas: { nombre: 'Agregar inventario', ayuda: 'Registrar lo que llegó (entradas) a mano o por Excel.' },
};

/** Por puesto, mientras el dueño no elija otra cosa en Ajustes de Tomar pedidos. */
export const ENTREGADAS_DEFECTO: Record<string, string[]> = { entregadas_ver: ['taquero'], entregadas_reabrir: ['taquero', 'caja', 'mesero'] };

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
  // Pedidos entregados: quién los ve y quién los reabre por puesto (si el dueño no ha elegido, se conserva lo de siempre)
  const u = (await filas('SELECT rol, negocio_id FROM usuarios WHERE id = ?', [usuarioId]))[0];
  if (u) {
    let m: Record<string, string[]> = ENTREGADAS_DEFECTO;
    const g = (await filas("SELECT valor FROM ajustes WHERE negocio_id = ? AND clave = 'entregadas_roles'", [u['negocio_id']]))[0];
    if (g) { try { m = { ...ENTREGADAS_DEFECTO, ...(JSON.parse(String(g['valor'])) as Record<string, string[]>) }; } catch { /* valor dañado: se usan los de fábrica */ } }
    for (const [clave, roles] of Object.entries(m)) if (Array.isArray(roles) && roles.includes(String(u['rol'])) && !propios.includes(clave)) propios.push(clave);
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

/** ¿Esta persona puede cobrar? Caja, gerente y administrador siempre; el mesero si Caja lo permite a todos los meseros o si se le dio el permiso «Cobrar en Caja». */
export async function puedeCobrar(u: { id: number; rol: string }, meseroCobra: boolean): Promise<boolean> {
  return u.rol !== 'mesero' || meseroCobra || (await permisosDe(u.id)).includes('caja_cobrar');
}
