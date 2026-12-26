/**
 * Reservar mesa desde el celular del cliente (QR), sin cuenta.
 *   GET  /cliente/reservas                       → { activo, cfg:{personas_max,dias_max,duracion_min} }
 *   GET  /cliente/reservas?fecha=&personas=      → { horas:['13:00',…] }
 *   POST /cliente/reservas { nombre, telefono, personas, fecha, hora, notas?, web }  → { codigo, mesa, fecha, hora }
 *   POST /cliente/reservas { accion:'cancelar', codigo, telefono }
 * Límites por conexión (solo un hash, nunca la IP) para evitar abuso.
 */
import { createHash } from 'node:crypto';
import type { FastifyRequest, FastifyInstance } from 'fastify';
import { cuerpoJson, exigirMetodo, fijarSucursalPublica } from '../auth.js';
import { ejecutar } from '../db.js';
import { ErrorHttp, fallo } from '../errores.js';
import { contexto } from '../ordenes.js';
import { cfgEfectiva, duracionDe, horasDisponibles, reservasCliente } from '../reservas.js';
import { crearReserva } from './admin/reservas.js';

const sha = (t: string): string => createHash('sha256').update(t).digest('hex');
const fechaOk = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const horaOk = (v: unknown): v is string => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
const telefonoDe = (v: unknown, obligatorio: boolean): string | null => {
  let d = String(v ?? '').replace(/\D+/g, '');
  if (d === '') { if (obligatorio) throw fallo('Escribe tu teléfono (10 dígitos) para avisarte de tu reservación.'); return null; }
  if (d.length === 12 && d.startsWith('52')) d = d.slice(2);
  if (!/^\d{10}$/.test(d)) throw fallo('El teléfono debe tener 10 dígitos (ej. 322 123 4567).');
  return d;
};

export async function rutasClienteReservas(app: FastifyInstance): Promise<void> {
  app.route({
    method: ['GET', 'POST'],
    url: '/cliente/reservas',
    handler: async (req: FastifyRequest) => {
      await fijarSucursalPublica(req);
      const c = contexto(req);
      const cfg = (await reservasCliente(c)) ? await cfgEfectiva(c, c.sid) : null;   // beta: el cliente solo reserva si el dueño lo encendió en Ajustes → Cliente
      const q = req.query as Record<string, unknown>;
      const ip = sha(`${req.ip}|reserva`).slice(0, 40);
      const intentos = async (): Promise<number> => Number((await c.filas("SELECT COUNT(*) AS n FROM intentos_login WHERE negocio_id = ? AND usuario = 'reserva' AND ip = ? AND creado_en > (NOW() - INTERVAL 10 MINUTE)", [c.nid, ip]))[0]?.['n']);
      const limite = (): ErrorHttp => new ErrorHttp(429, 'limite', 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.');

      if (req.method === 'GET') {
        if (!cfg) return { ok: true, activo: false };
        if (q['fecha'] === undefined) return { ok: true, activo: true, cfg: { personas_max: cfg.personas_max, dias_max: cfg.dias_max, duracion_min: duracionDe(cfg) } };
        const personas = Math.trunc(Number(q['personas']));
        if (!fechaOk(q['fecha']) || !(personas >= 1 && (!cfg.personas_max || personas <= cfg.personas_max))) throw fallo(cfg.personas_max ? `Elige una fecha y de 1 a ${cfg.personas_max} personas.` : 'Elige una fecha y cuántas personas son.');
        return { ok: true, activo: true, horas: await horasDisponibles(c, c.sid, cfg, q['fecha'], personas) };
      }

      exigirMetodo(req, 'POST');
      const d = cuerpoJson(req);
      if (!cfg) throw new ErrorHttp(403, 'reservas_desactivadas', 'Esta sucursal no recibe reservaciones por ahora.');
      if (String(d['web'] ?? '').trim() !== '') throw fallo('No se pudo enviar la reservación.', 400);   // campo trampa para robots
      if ((await intentos()) >= 8) throw limite();

      if (d['accion'] === 'cancelar') {
        await ejecutar("INSERT INTO intentos_login (negocio_id, ip, usuario) VALUES (?, ?, 'reserva')", [c.nid, ip]);
        const cod = String(d['codigo'] ?? '').trim().toUpperCase(), tel = telefonoDe(d['telefono'], true);
        const r = await ejecutar("UPDATE reservas SET estado = 'cancelada' WHERE negocio_id = ? AND sucursal_id = ? AND codigo = ? AND telefono = ? AND estado = 'activa' AND inicio > NOW()", [c.nid, c.sid, cod, tel]);
        if (r.affectedRows === 0) throw new ErrorHttp(404, 'no_encontrado', 'No encontramos una reservación activa con ese código y teléfono.');
        return { ok: true };
      }

      await ejecutar("INSERT INTO intentos_login (negocio_id, ip, usuario) VALUES (?, ?, 'reserva')", [c.nid, ip]);
      const nombre = [...String(d['nombre'] ?? '').trim()].slice(0, 80).join('');
      if (nombre === '') throw fallo('Escribe tu nombre.');
      const telefono = telefonoDe(d['telefono'], true);
      const personas = Math.trunc(Number(d['personas']));
      if (!(personas >= 1 && (!cfg.personas_max || personas <= cfg.personas_max))) throw fallo(`Para más de ${cfg.personas_max} personas llama a la sucursal.`);
      if (!fechaOk(d['fecha']) || !horaOk(d['hora'])) throw fallo('Elige la fecha y la hora.');
      if (!(await horasDisponibles(c, c.sid, cfg, d['fecha'], personas)).includes(d['hora'])) throw fallo('Esa hora ya no está disponible. Elige otra.', 409);
      const notas = [...String(d['notas'] ?? '').trim()].slice(0, 255).join('') || null;
      const r = await crearReserva(c, c.sid, cfg, { nombre, telefono, personas, fecha: d['fecha'], hora: d['hora'], notas, origen: 'qr' });
      return { ok: true, codigo: r.codigo, mesa: r.mesa, fecha: d['fecha'], hora: d['hora'], duracion_min: cfg.duracion_min };
    },
  });
}
