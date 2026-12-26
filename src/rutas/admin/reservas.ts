/**
 * Reservaciones de mesa: configuración y agenda (dueño o gerente de la sucursal).
 *
 *   GET  /admin/reservas?sucursal=ID&fecha=AAAA-MM-DD → { global, puede_global, sucursales:[{id,nombre,activo}], sucursal, cfg, mesas:[{id,nombre,zona,capacidad}], fecha, reservas:[…] }
 *   POST { accion:'global', activo, cliente? }                                   (solo dueño)
 *        { accion:'config', sucursal_id, cfg:{activo,duracion_min,antes_min,anticipacion_min,dias_max,intervalo_min,hora_ini,hora_fin,personas_max} }
 *        { accion:'activar_suc', sucursal_id, activo }
 *        { accion:'capacidad', sucursal_id, mesas:[{id,capacidad}] }
 *        { accion:'crear', sucursal_id, nombre, telefono?, personas, fecha, hora, notas?, mesa_id? }   (personal: sin anticipación mínima)
 *        { accion:'estado', id, estado:'activa'|'cancelada'|'no_llego'|'sentada' }
 * El gerente solo trabaja sobre su sucursal.
 */
import type { FastifyInstance } from 'fastify';
import { randomBytes } from 'node:crypto';
import { cuerpoJson, exigirMetodo, requerirGestion, requerirRol } from '../../auth.js';
import { ejecutar } from '../../db.js';
import { ErrorHttp, fallo } from '../../errores.js';
import { contexto, enTransaccion } from '../../ordenes.js';
import { CFG_BASE, aMs, ahora, cfgEfectiva, cfgSucursal, deMs, duracionDe, horasDisponibles, limpiarCfg, mesasLibres, reservasCliente, reservasGlobal } from '../../reservas.js';
import type { CfgReservas } from '../../reservas.js';
import type { Cx } from '../../ordenes.js';

const ESTADOS = ['activa', 'cancelada', 'no_llego', 'sentada'];
const fechaOk = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const horaOk = (v: unknown): v is string => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
const codigo = (): string => { const L = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; const b = randomBytes(6); return [...b].map((x) => L[x % L.length]).join(''); };

/** Crea la reservación asignando la mesa libre más justa (o la pedida por el personal). `personal` salta la anticipación mínima y la cuadrícula de horas. */
export async function crearReserva(c: Cx, sucursal: number, cfg: CfgReservas, d: { nombre: string; telefono: string | null; personas: number; fecha: string; hora: string; notas: string | null; origen: 'qr' | 'personal'; zonaId?: number; mesaId?: number }): Promise<{ id: number; codigo: string; mesa: string; inicio: string }> {
  const ini = aMs(`${d.fecha} ${d.hora}`);
  const inicio = deMs(ini), fin = deMs(ini + duracionDe(cfg) * 60000);
  const n = aMs(await ahora(c));
  if (d.origen === 'qr') {
    if (ini < n + cfg.anticipacion_min * 60000) throw fallo('Esa hora ya no está disponible. Elige otra.');
    if (ini > n + cfg.dias_max * 86400000 + 86400000) throw fallo(`Solo se puede reservar con ${cfg.dias_max} días de anticipación.`);
  } else if (ini < n - 3600000) throw fallo('Esa fecha y hora ya pasaron.');
  const r = await enTransaccion(c, async (t) => {
    // Se bloquean las mesas de la sucursal mientras se decide, para que dos reservaciones simultáneas no tomen la misma
    await t.filas('SELECT id FROM mesas WHERE negocio_id = ? AND sucursal_id = ? FOR UPDATE', [c.nid, sucursal]);
    const libres = await mesasLibres({ ...c, ejecutar: t.ejecutar, filas: t.filas }, sucursal, d.personas, inicio, fin, 0, d.zonaId ?? 0, cfg.capacidad_modo === 'libre');
    const elegida = d.mesaId ? libres.find((x) => x.mesa_id === d.mesaId) : libres[0];
    if (!elegida) throw fallo(d.mesaId ? 'Esa mesa no está libre en ese horario (o no alcanza para tantas personas).' : 'Ya no hay mesa libre para ese horario. Prueba con otra hora.', 409);
    const cod = codigo();
    const ins = await t.ejecutar('INSERT INTO reservas (negocio_id, sucursal_id, mesa_id, codigo, nombre, telefono, personas, inicio, fin, notas, origen) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      [c.nid, sucursal, elegida.mesa_id, cod, d.nombre, d.telefono, d.personas, inicio, fin, d.notas, d.origen]);
    const m = (await t.filas('SELECT nombre FROM mesas WHERE id = ?', [elegida.mesa_id]))[0];
    return { id: ins.insertId, codigo: cod, mesa: String(m?.['nombre'] ?? ''), inicio };
  });
  return r;
}

export async function rutasAdminReservas(app: FastifyInstance): Promise<void> {
  app.route({
    method: ['GET', 'POST'],
    url: '/admin/reservas',
    handler: async (req) => {
      const yo = await requerirGestion(req);
      const c = contexto(req);
      const esDueno = yo.rol === 'admin';
      const todas = (await c.filas('SELECT id, nombre FROM sucursales WHERE negocio_id = ? AND activa = 1 ORDER BY orden, id', [c.nid])).map((s) => ({ id: Number(s['id']), nombre: String(s['nombre']) }));
      const visibles = yo.alcance === null ? todas : todas.filter((s) => s.id === yo.alcance);
      const sucursalDe = (pedida: unknown): number => {
        const id = yo.alcance ?? (Number(pedida) || 0);
        const s = visibles.find((x) => x.id === id) ?? visibles[0];
        if (!s) throw new ErrorHttp(404, 'validacion', 'Esa sucursal no existe.');
        return s.id;
      };

      if (req.method === 'GET') {
        const q = req.query as Record<string, unknown>;
        const sid = sucursalDe(q['sucursal']);
        const hoy = String((await c.filas('SELECT CURDATE() AS f'))[0]?.['f']);
        const fecha = fechaOk(q['fecha']) ? q['fecha'] : hoy;
        const sucursales = [];
        for (const s of visibles) sucursales.push({ ...s, activo: (await cfgSucursal(c, s.id)).activo, mesas: Number((await c.filas('SELECT COUNT(*) AS n FROM mesas WHERE negocio_id = ? AND sucursal_id = ? AND activa = 1', [c.nid, s.id]))[0]?.['n'])});
        const zonas = (await c.filas('SELECT id, nombre FROM zonas WHERE negocio_id = ? AND sucursal_id = ? ORDER BY orden, id', [c.nid, sid])).map((z) => ({ id: Number(z['id']), nombre: String(z['nombre']) }));
        const mesas = (await c.filas('SELECT m.id, m.nombre, m.cap_personas AS capacidad, z.nombre AS zona FROM mesas m LEFT JOIN zonas z ON z.id = m.zona_id WHERE m.negocio_id = ? AND m.sucursal_id = ? AND m.activa = 1 ORDER BY m.orden, m.id', [c.nid, sid]))
          .map((m) => ({ id: Number(m['id']), nombre: String(m['nombre']), zona: m['zona'] === null ? null : String(m['zona']), capacidad: Number(m['capacidad']) }));
        const reservas = (await c.filas(
          `SELECT r.id, r.codigo, r.nombre, r.telefono, r.personas, r.notas, r.estado, r.origen, r.mesa_id, m.nombre AS mesa, DATE_FORMAT(r.inicio, '%H:%i') AS hora, DATE_FORMAT(r.fin, '%H:%i') AS hasta
             FROM reservas r LEFT JOIN mesas m ON m.id = r.mesa_id WHERE r.negocio_id = ? AND r.sucursal_id = ? AND DATE(r.inicio) = ? ORDER BY r.inicio, r.id`, [c.nid, sid, fecha]))
          .map((r) => ({ id: Number(r['id']), codigo: String(r['codigo']), nombre: String(r['nombre']), telefono: r['telefono'] === null ? '' : String(r['telefono']), personas: Number(r['personas']), notas: r['notas'] === null ? '' : String(r['notas']),
            estado: String(r['estado']), origen: String(r['origen']), mesa: String(r['mesa'] ?? ''), hora: String(r['hora']), hasta: String(r['hasta']) }));
        return { ok: true, global: await reservasGlobal(c), cliente: await reservasCliente(c), puede_global: esDueno, sucursales, zonas, sucursal: sid, cfg: await cfgSucursal(c, sid), mesas, fecha, hoy, reservas };
      }

      exigirMetodo(req, 'POST');
      const d = cuerpoJson(req);
      const accion = String(d['accion'] ?? '');

      if (accion === 'global') {
        if (!esDueno) throw new ErrorHttp(403, 'sin_permiso', 'Solo el dueño puede encender o apagar las reservaciones de toda la empresa.');
        await ejecutar('INSERT INTO ajustes (negocio_id, clave, valor) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor)', [c.nid, 'reservas_cfg', JSON.stringify({ activo: d['activo'] === true, cliente: d['cliente'] === undefined ? await reservasCliente(c) : d['cliente'] === true })]);
        return { ok: true };
      }
      if (accion === 'config') {
        const sid = sucursalDe(d['sucursal_id']);
        const cfg = limpiarCfg((d['cfg'] && typeof d['cfg'] === 'object' ? d['cfg'] : {}) as Record<string, unknown>);
        if (cfg.hora_ini > cfg.hora_fin) throw fallo('La hora de la última reservación no puede ser antes de la primera.');
        await ejecutar('INSERT INTO ajustes (negocio_id, clave, valor) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor)', [c.nid, `reservas_cfg@${sid}`, JSON.stringify(cfg)]);
        return { ok: true };
      }
      if (accion === 'activar_suc') {
        const sid = sucursalDe(d['sucursal_id']);
        const cfg = { ...(await cfgSucursal(c, sid)), activo: d['activo'] === true };
        await ejecutar('INSERT INTO ajustes (negocio_id, clave, valor) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor)', [c.nid, `reservas_cfg@${sid}`, JSON.stringify(cfg)]);
        return { ok: true };
      }
      if (accion === 'capacidad') {
        const sid = sucursalDe(d['sucursal_id']);
        for (const m of Array.isArray(d['mesas']) ? d['mesas'] : []) {
          const cap = Math.trunc(Number((m as Record<string, unknown>)['capacidad']));
          if (!(cap >= 0 && cap <= 60)) throw fallo('La capacidad de una mesa debe ser de 1 a 60 personas, o 0 para sin límite.');
          await ejecutar('UPDATE mesas SET cap_personas = ? WHERE id = ? AND negocio_id = ? AND sucursal_id = ?', [cap, Math.trunc(Number((m as Record<string, unknown>)['id'])) || 0, c.nid, sid]);
        }
        return { ok: true };
      }
      if (accion === 'crear') {
        const sid = sucursalDe(d['sucursal_id']);
        const cfg = { ...CFG_BASE, ...(await cfgSucursal(c, sid)) };
        const nombre = [...String(d['nombre'] ?? '').trim()].slice(0, 80).join('');
        if (nombre === '') throw fallo('Escribe el nombre de quien reserva.');
        let tel: string | null = null;
        let dig = String(d['telefono'] ?? '').replace(/\D+/g, '');
        if (dig !== '') { if (dig.length === 12 && dig.startsWith('52')) dig = dig.slice(2); if (!/^\d{10}$/.test(dig)) throw fallo('El teléfono debe tener 10 dígitos.'); tel = dig; }
        const personas = Math.trunc(Number(d['personas']));
        if (!(personas >= 1 && personas <= 60)) throw fallo('Indica cuántas personas son.');
        if (!fechaOk(d['fecha']) || !horaOk(d['hora'])) throw fallo('Elige la fecha y la hora.');
        const notas = [...String(d['notas'] ?? '').trim()].slice(0, 255).join('') || null;
        const r = await crearReserva(c, sid, cfg, { nombre, telefono: tel, personas, fecha: d['fecha'], hora: d['hora'], notas, origen: 'personal', zonaId: Math.trunc(Number(d['zona_id'])) || undefined, mesaId: Math.trunc(Number(d['mesa_id'])) || undefined });
        return { ok: true, ...r };
      }
      if (accion === 'estado') {
        const estado = String(d['estado'] ?? '');
        if (!ESTADOS.includes(estado)) throw fallo('Estado no válido.');
        const f = (await c.filas('SELECT id, sucursal_id FROM reservas WHERE id = ? AND negocio_id = ?', [Number(d['id']) || 0, c.nid]))[0];
        if (!f || !visibles.some((s) => s.id === Number(f['sucursal_id']))) throw new ErrorHttp(404, 'validacion', 'Esa reservación no existe.');
        await ejecutar('UPDATE reservas SET estado = ? WHERE id = ?', [estado, Number(f['id'])]);
        return { ok: true };
      }
      throw fallo('Acción no válida.');
    },
  });
}

/**
 * Reservaciones para quien levanta pedidos (mesero, caja…): la agenda de SU sucursal y alta rápida.
 *   GET  /reservas?fecha=  → { activo, fecha, hoy, mesas, reservas }
 *   POST { accion:'crear', nombre, telefono?, personas, fecha, hora, notas?, mesa_id? } · { accion:'estado', id, estado }
 */
export async function rutasReservasPersonal(app: FastifyInstance): Promise<void> {
  app.route({
    method: ['GET', 'POST'],
    url: '/reservas',
    handler: async (req) => {
      await requerirRol(req, 'taquero', 'caja', 'admin', 'mesero', 'gerente');
      const c = contexto(req);
      const cfg = await cfgEfectiva(c, c.sid);
      if (req.method === 'GET') {
        if (!cfg) return { ok: true, activo: false };
        const q = req.query as Record<string, unknown>;
        const hoy = String((await c.filas('SELECT CURDATE() AS f'))[0]?.['f']);
        const fecha = fechaOk(q['fecha']) ? q['fecha'] : hoy;
        if (q['horas'] !== undefined) {
          const personas = Math.trunc(Number(q['personas']));
          if (!fechaOk(q['fecha']) || !(personas >= 1 && personas <= 60)) throw fallo('Elige la fecha y cuántas personas son.');
          const zona = Math.trunc(Number(q['zona'])) || 0;
          return { ok: true, horas: await horasDisponibles(c, c.sid, { ...cfg, anticipacion_min: 0, dias_max: 365 }, q['fecha'], personas, cfg.modo === 'zona' ? zona : 0) };
        }
        const zonas = (await c.filas('SELECT id, nombre FROM zonas WHERE negocio_id = ? AND sucursal_id = ? ORDER BY orden, id', [c.nid, c.sid])).map((z) => ({ id: Number(z['id']), nombre: String(z['nombre']) }));
        const mesas = (await c.filas('SELECT id, nombre, cap_personas AS capacidad FROM mesas WHERE negocio_id = ? AND sucursal_id = ? AND activa = 1 ORDER BY orden, id', [c.nid, c.sid])).map((m) => ({ id: Number(m['id']), nombre: String(m['nombre']), capacidad: Number(m['capacidad']) }));
        const reservas = (await c.filas(
          `SELECT r.id, r.nombre, r.telefono, r.personas, r.notas, r.estado, m.nombre AS mesa, DATE_FORMAT(r.inicio, '%H:%i') AS hora
             FROM reservas r LEFT JOIN mesas m ON m.id = r.mesa_id WHERE r.negocio_id = ? AND r.sucursal_id = ? AND DATE(r.inicio) = ? ORDER BY r.inicio, r.id`, [c.nid, c.sid, fecha]))
          .map((r) => ({ id: Number(r['id']), nombre: String(r['nombre']), telefono: r['telefono'] === null ? '' : String(r['telefono']), personas: Number(r['personas']), notas: r['notas'] === null ? '' : String(r['notas']), estado: String(r['estado']), mesa: String(r['mesa'] ?? ''), hora: String(r['hora']) }));
        return { ok: true, activo: true, fecha, hoy, modo: cfg.modo, personas_max: cfg.personas_max, duracion_min: cfg.duracion_min, zonas, mesas, reservas };
      }
      exigirMetodo(req, 'POST');
      if (!cfg) throw new ErrorHttp(403, 'reservas_desactivadas', 'Esta sucursal no recibe reservaciones.');
      const d = cuerpoJson(req);
      if (d['accion'] === 'estado') {
        const estado = String(d['estado'] ?? '');
        if (!ESTADOS.includes(estado)) throw fallo('Estado no válido.');
        const r = await ejecutar('UPDATE reservas SET estado = ? WHERE id = ? AND negocio_id = ? AND sucursal_id = ?', [estado, Number(d['id']) || 0, c.nid, c.sid]);
        if (r.affectedRows === 0) throw new ErrorHttp(404, 'validacion', 'Esa reservación no existe.');
        return { ok: true };
      }
      if (d['accion'] !== 'crear') throw fallo('Acción no válida.');
      const nombre = [...String(d['nombre'] ?? '').trim()].slice(0, 80).join('');
      if (nombre === '') throw fallo('Escribe el nombre de quien reserva.');
      let tel: string | null = null;
      let dig = String(d['telefono'] ?? '').replace(/\D+/g, '');
      if (dig !== '') { if (dig.length === 12 && dig.startsWith('52')) dig = dig.slice(2); if (!/^\d{10}$/.test(dig)) throw fallo('El teléfono debe tener 10 dígitos.'); tel = dig; }
      const personas = Math.trunc(Number(d['personas']));
      if (!(personas >= 1 && personas <= 60)) throw fallo('Indica cuántas personas son.');
      if (!fechaOk(d['fecha']) || !horaOk(d['hora'])) throw fallo('Elige la fecha y la hora.');
      const notas = [...String(d['notas'] ?? '').trim()].slice(0, 255).join('') || null;
      const r = await crearReserva(c, c.sid, cfg, { nombre, telefono: tel, personas, fecha: d['fecha'], hora: d['hora'], notas, origen: 'personal', zonaId: cfg.modo === 'zona' ? Math.trunc(Number(d['zona_id'])) || undefined : undefined, mesaId: cfg.modo === 'mesa' ? Math.trunc(Number(d['mesa_id'])) || undefined : undefined });
      return { ok: true, ...r };
    },
  });
}
