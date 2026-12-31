import { rutasManifiesto } from './manifiesto.js';
import { avisarAlGuardar, rutasEventos } from '../eventos.js';
import { sincronizarTrasPeticion } from '../recetario.js';
import bcrypt from 'bcryptjs';
import type { FastifyInstance } from 'fastify';
import { contextoNegocio, csrfToken, cuerpoJson, requerirRol, resolverSucursal, sesionDeNegocio, usuarioActual, usuarioReal, verificarCsrf } from '../auth.js';
import { config } from '../config.js';
import { anotarFallo, bloqueoActual } from '../bloqueos.js';
import { ejecutar, fila, filas } from '../db.js';
import { ErrorHttp, fallo } from '../errores.js';
import { sucursalesActivas } from '../negocio.js';
import { efectivo, estadoPedidosCliente, pestanasCliente, pestanasDe } from '../pedidosClientes.js';
import { rutasAdminProductos } from './admin/productos.js';
import { rutasAdminImportar } from './admin/importar.js';
import { rutasAdminInsumosExcel } from './admin/insumosExcel.js';
import { rutasAdminExistenciasExcel } from './admin/existenciasExcel.js';
import { rutasAdminPedidoProveedor } from './admin/pedidoProveedor.js';
import { rutasCategorias } from './admin/categorias.js';
import { rutasEstaciones } from './admin/estaciones.js';
import { rutasParrillas } from './admin/parrillas.js';
import { rutasExtras } from './admin/extras.js';
import { mesasParaElegir } from '../plano.js';
import { rutasAdminMesas } from './admin/mesas.js';
import { rutasAdminQrMesas } from './admin/qrMesas.js';
import { rutasAdminInventario } from './admin/inventario.js';
import { rutasAdminJornada } from './admin/jornada.js';
import { rutasAdminProduccion } from './admin/produccion.js';
import { rutasAdminResurtido } from './admin/resurtido.js';
import { rutasAdminMermas } from './admin/mermas.js';
import { rutasAdminAgotados } from './admin/agotados.js';
import { rutasCocinaExtra } from './cocinaExtra.js';
import { rutasAdminAparienciaCocina } from './admin/apariencia-cocina.js';
import { rutasAdminBitacora } from './admin/bitacora.js';
import { registrarActividad } from '../bitacora.js';
import { rutasAdminRecetas } from './admin/recetas.js';
import { rutasSucursales } from './admin/sucursales.js';
import { rutasUsuarios } from './admin/usuarios.js';
import { rutasAcceso } from '../acceso.js';
import { rutasPrioridades } from './admin/prioridades.js';
import { rutasAdminCaja } from './admin/cajaAjustes.js';
import { rutasAdminPromociones } from './admin/promociones.js';
import { rutasAdminCombos } from './admin/combos.js';
import { rutasAdminHorarios } from './admin/horarios.js';
import { rutasAdminConjuntos } from './admin/conjuntos.js';
import { rutasAdminCupones } from './admin/cupones.js';
import { rutasAdminReservas, rutasReservasPersonal } from './admin/reservas.js';
import { rutasClienteReservas } from './clienteReservas.js';
import { rutasTiempos } from './admin/tiempos.js';
import { rutasCaja } from './caja.js';
import { rutasCajaTurno } from './cajaTurno.js';
import { rutasReparto } from './reparto.js';
import { rutasCajaMp } from './cajaMp.js';
import { rutasCocina, rutasCocinaIngredientes } from './cocina.js';
import { rutasClientePedidos } from './admin/clientePedidos.js';
import { rutasClienteConfig } from './admin/clienteConfig.js';
import { rutasAdminPlano } from './admin/plano.js';
import { cargarAjustesCliente, configEfectiva } from '../clienteConfig.js';
import { rutasMarca } from './admin/marca.js';
import { rutasReportes } from './admin/reportes.js';
import { rutasReportesExtra } from './admin/reportesExtra.js';
import { rutasVentasDescuentos } from './admin/ventasDescuentos.js';
import { rutasCliente } from './cliente.js';
import { rutasTema } from './tema.js';
import { rutasMenu } from './menu.js';
import { rutasPerfil } from './perfil.js';
import { rutasOrdenes } from './ordenes.js';
import { rutasVoz } from './voz.js';

/** Hash falso para tardar lo mismo cuando el usuario no existe (no delatar qué usuarios hay). */
const HASH_RELLENO = bcrypt.hashSync('relleno-para-igualar-tiempos', 10);
/** Minutos sin actividad después de los cuales una sesión abandonada deja de bloquear al usuario. */
const MINUTOS_SESION_ACTIVA = 15;
const esperar = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export async function rutasEmpresa(app: FastifyInstance): Promise<void> {
  app.addHook('onResponse', avisarAlGuardar);
  app.addHook('onResponse', registrarActividad);
  app.addHook('onResponse', sincronizarTrasPeticion);
  await app.register(rutasEventos);
  await app.register(rutasManifiesto);
  // Menú y administración del catálogo (cada archivo documenta sus reglas y permisos)
  for (const grupo of [rutasPerfil, rutasCocinaIngredientes, rutasMenu, rutasCategorias, rutasEstaciones, rutasParrillas, rutasExtras, rutasAdminProductos, rutasAdminImportar, rutasSucursales, rutasAdminMesas, rutasAdminQrMesas, rutasUsuarios, rutasOrdenes, rutasVoz, rutasCocina, rutasCaja, rutasCajaTurno, rutasCajaMp, rutasReparto, rutasAdminCaja, rutasAdminPromociones, rutasAdminCombos, rutasAdminHorarios, rutasAdminConjuntos, rutasAdminCupones, rutasAdminReservas, rutasReservasPersonal, rutasClienteReservas, rutasPrioridades, rutasTiempos, rutasMarca, rutasReportes, rutasReportesExtra, rutasVentasDescuentos, rutasCliente, rutasTema, rutasClientePedidos, rutasClienteConfig, rutasAdminPlano, rutasAdminInventario, rutasAdminJornada, rutasAdminProduccion, rutasAdminResurtido, rutasAdminMermas, rutasAdminAgotados, rutasCocinaExtra, rutasAdminAparienciaCocina, rutasAdminBitacora, rutasAdminInsumosExcel, rutasAdminExistenciasExcel, rutasAdminPedidoProveedor, rutasAdminRecetas, rutasAcceso]) {
    await app.register(grupo);
  }

  /** Datos públicos para la pantalla del cliente (QR): nombre y sucursales. */
  app.get('/negocio', async (req) => {
    const estado = await estadoPedidosCliente(req.negocio.id);
    const pest = await pestanasCliente(req.negocio.id);
    const ajustesCliente = await cargarAjustesCliente(req.negocio.id);
    const sucs = await sucursalesActivas(req.negocio.id);
    const mesasPor = new Map(await Promise.all(sucs.map(async (s) => [s.id, await mesasParaElegir(req.negocio.id, s.id)] as const)));
    return {
      ok: true,
      negocio: { nombre: req.negocio.nombre, slug: req.negocio.slug },
      // `pedidos`: ¿el cliente puede levantar su pedido desde el QR en esa sucursal, o solo ver el menú?
      // `ver_pedido` / `ver_pagar`: ¿se muestran las pestañas "Mi pedido" y "Pagar"?
      sucursales: sucs.map((s) => ({ id: s.id, slug: s.slug, nombre: s.nombre, direccion: s.direccion, pedidos: efectivo(estado, s.id), ver_pedido: pestanasDe(pest, s.id).verPedido, ver_pagar: pestanasDe(pest, s.id).verPagar, ver_menu: pestanasDe(pest, s.id).verMenu, ...(() => { const c = configEfectiva(ajustesCliente, s.id); return { modalidades: c.modalidades, mixto: c.mixto, pago: c.pago, transferencia: c.transferencia, mesa: c.eligeMesa ? c.mesa : 'no', ver_mods: c.verMods, envio: c.envio, envio_gratis: c.envioGratis, ubicacion: c.ubicacion, ...(() => { const m = mesasPor.get(s.id)!; return { mesas: m.mesas, zonas: m.zonas, plano: m.plano }; })() }; })() })),
    };
  });

  /** ¿Hay sesión iniciada? También entrega el código CSRF. */
  app.get('/sesion', async (req) => {
    const ses = await sesionDeNegocio(req);
    const usuario = await usuarioActual(req);
    const suc = usuario ? await resolverSucursal(req, usuario) : 0;
    const lista = await sucursalesActivas(req.negocio.id);
    const principalId = Number((await fila('SELECT id FROM sucursales WHERE negocio_id = ? AND activa = 1 AND principal = 1 ORDER BY id LIMIT 1', [req.negocio.id]))?.['id'] ?? 0);
    const real = usuario?.vista ? await usuarioReal(req) : usuario;   // quien es de verdad (aunque esté «viendo como» un gerente)
    return {
      ok: true,
      autenticado: usuario !== null,
      // Selector de sucursal del encabezado: solo el administrador general (con más de una sucursal) puede cambiar la vista
      vista: real && real.rol === 'admin' ? { puede_cambiar: lista.length > 1, actual: usuario?.vista?.sucursalId ?? 0, sucursales: lista.map((s) => ({ id: s.id, nombre: s.nombre, principal: s.id === principalId })) } : null,
      usuario: usuario ? { nombre: usuario.nombre, rol: usuario.rol, foto: ((await fila('SELECT foto FROM usuarios WHERE id = ? AND negocio_id = ?', [usuario.id, req.negocio.id]))?.['foto'] as string | null) ?? null } : null,
      negocio: { nombre: req.negocio.nombre, slug: req.negocio.slug },
      sucursal: suc || null,
      sucursales: usuario && usuario.sucursalesPermitidas === null ? lista : lista.filter((s) => s.id === suc),
      csrf: csrfToken(ses),
    };
  });

  /**
   * Inicio de sesión. Protecciones: hash bcrypt, mensaje genérico, límite de intentos
   * (5 por usuario y 20 por conexión cada 10 minutos) y nuevo identificador de sesión al entrar.
   */
  app.post('/login', async (req) => {
    const ses = await sesionDeNegocio(req);
    verificarCsrf(req, ses);
    const d = cuerpoJson(req);
    const usuario = String(d['usuario'] ?? '').trim();
    const password = String(d['password'] ?? '');
    if (!usuario || !password || [...usuario].length > 150 || password.length > 200) {
      throw new ErrorHttp(400, 'datos', 'Escribe tu usuario o correo y tu contraseña.');
    }
    const nid = req.negocio.id;
    const ip = req.ip.slice(0, 45);

    await ejecutar('DELETE FROM intentos_login WHERE creado_en < (NOW() - INTERVAL 1 DAY)');
    const porIp = await fila('SELECT COUNT(*) AS n FROM intentos_login WHERE negocio_id = ? AND ip = ? AND creado_en > (NOW() - INTERVAL 10 MINUTE)', [nid, ip]);
    if (Number(porIp?.['n']) >= 20) {
      throw new ErrorHttp(429, 'bloqueado', 'Demasiados intentos desde esta conexión. Espera 10 minutos e inténtalo de nuevo.');
    }

    const f = await fila('SELECT id, nombre, rol, password_hash, clave_pendiente, cambiar_clave, bloqueado, nivel_bloqueo, fallos_login, GREATEST(0, TIMESTAMPDIFF(SECOND, NOW(), bloqueo_hasta)) AS espera FROM usuarios WHERE negocio_id = ? AND (usuario = ? OR correo = ?) AND activo = 1', [nid, usuario, usuario]);
    const bloqueo = f ? bloqueoActual({ bloqueado: f['bloqueado'], espera: f['espera'] }) : null;
    if (bloqueo) throw bloqueo;
    if (f && Number(f['clave_pendiente']) === 1) {
      throw new ErrorHttp(403, 'clave_pendiente', 'Aún no creas tu contraseña. Abre el correo de invitación o pide al administrador que te lo reenvíe.');
    }
    // bcryptjs entiende los hashes "$2y$" que generó PHP, así que los usuarios existentes siguen entrando.
    const correcto = await bcrypt.compare(password, f ? String(f['password_hash']) : HASH_RELLENO);
    if (!f || !correcto) {
      await ejecutar('INSERT INTO intentos_login (negocio_id, ip, usuario) VALUES (?, ?, ?)', [nid, ip, usuario.slice(0, 40)]);
      await esperar(400);
      if (f) {
        const bloqueada = await anotarFallo({ id: Number(f['id']), rol: String(f['rol']), fallos_login: Number(f['fallos_login']), nivel_bloqueo: Number(f['nivel_bloqueo']) });
        if (bloqueada) throw bloqueada;
      }
      throw new ErrorHttp(401, 'credenciales', 'Usuario, correo o contraseña incorrectos.');
    }
    await ejecutar('UPDATE usuarios SET fallos_login = 0, nivel_bloqueo = 0, bloqueo_hasta = NULL WHERE id = ?', [Number(f['id'])]);
    await ejecutar('DELETE FROM intentos_login WHERE negocio_id = ? AND ip = ? AND usuario = ?', [nid, ip, usuario.slice(0, 40)]);

    // Contraseña temporal (la puso el administrador): antes de dejarla entrar debe crear la suya.
    if (Number(f['cambiar_clave']) === 1) {
      const nueva = String(d['nueva'] ?? '');
      if (nueva === '') throw new ErrorHttp(403, 'cambiar_clave', 'Por seguridad, crea tu propia contraseña para continuar.');
      if ([...nueva].length < 10) throw fallo('La nueva contraseña debe tener al menos 10 caracteres.');
      if (nueva.length > 200) throw fallo('La nueva contraseña es demasiado larga.');
      if (nueva === password) throw fallo('La nueva contraseña debe ser distinta de la temporal.');
      await ejecutar('UPDATE usuarios SET password_hash = ?, cambiar_clave = 0 WHERE id = ?', [await bcrypt.hash(nueva, 10), Number(f['id'])]);
    }

    // Un usuario solo puede estar en UN dispositivo a la vez. Se considera "abierta" otra sesión del mismo usuario
    // si tuvo actividad en los últimos MINUTOS_SESION_ACTIVA minutos (cada petición renueva su caducidad).
    // Al cerrar sesión se libera al instante; si el otro dispositivo solo se abandonó, se libera solo al pasar ese tiempo.
    const otra = await fila(
      `SELECT COUNT(*) AS n FROM sesiones
        WHERE contexto = ? AND id <> ? AND JSON_EXTRACT(datos, '$.usuario_id') = ?
          AND expira_en > DATE_ADD(NOW(), INTERVAL ? SECOND)`,
      [contextoNegocio(req).cookie, ses.id, Number(f['id']), config.sesionSegundos - MINUTOS_SESION_ACTIVA * 60],
    );
    if (Number(otra?.['n']) > 0) {
      throw new ErrorHttp(409, 'sesion_activa', 'Este usuario ya tiene una sesión abierta en otro dispositivo. Cierra esa sesión o pide al administrador que cree un usuario nuevo para este dispositivo.');
    }

    ses.regenerar();
    ses.poner('usuario_id', Number(f['id']));
    ses.poner('negocio_id', nid);
    return { ok: true, usuario: { nombre: String(f['nombre']), rol: String(f['rol']) }, csrf: csrfToken(ses) };
  });

  app.post('/logout', async (req) => {
    const ses = await sesionDeNegocio(req);
    verificarCsrf(req, ses);
    ses.destruir();
    return { ok: true };
  });

  /**
   * Sucursal con la que trabaja la persona: el dueño elige entre todas; el personal, entre las suyas (casi siempre una sola).
   * GET → { sucursales, actual } · POST { sucursal_id } → cambia de sucursal (solo entre las permitidas).
   */
  app.route({
    method: ['GET', 'POST'],
    url: '/sucursal',
    handler: async (req) => {
      const u = await requerirRol(req, 'taquero', 'caja', 'admin', 'mesero', 'gerente', 'repartidor');
      let actual = u.sucursalActiva;
      if (req.method === 'POST') {
        const id = Number(cuerpoJson(req)['sucursal_id'] ?? 0);
        if (u.sucursalesPermitidas !== null && u.sucursalesPermitidas.length < 2) throw new ErrorHttp(403, 'sin_permiso', 'Tu usuario trabaja en una sola sucursal.');
        const activas = await sucursalesActivas(req.negocio.id);
        if (!activas.some((s) => s.id === id)) throw new ErrorHttp(404, 'validacion', 'Esa sucursal no existe.');
        if (u.sucursalesPermitidas !== null && !u.sucursalesPermitidas.includes(id)) throw new ErrorHttp(403, 'sin_permiso', 'No trabajas en esa sucursal.');
        (await sesionDeNegocio(req)).poner('sucursal_id', id);
        actual = id;
      }
      const lista = (await sucursalesActivas(req.negocio.id)).map((s) => ({ id: s.id, nombre: s.nombre, direccion: s.direccion }));
      return { ok: true, sucursales: u.sucursalesPermitidas !== null ? lista.filter((s) => (u.sucursalesPermitidas as number[]).includes(s.id)) : lista, actual };
    },
  });
}

export { contextoNegocio };
