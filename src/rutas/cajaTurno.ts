/**
 * Turnos de caja (roles caja, admin, gerente y, si el negocio lo permite, mesero). Ver cajaTurnos.ts.
 *
 *   GET  /caja-turno → { cfg, puede_cobrar, mio, cajas, abiertos (gerente/admin), cerrados }
 *   POST /caja-turno { accion: 'abrir', fondo?, caja_id? }
 *        /caja-turno { accion: 'movimiento', tipo: 'entrada'|'salida'|'retiro', monto, motivo, turno_id? }
 *        /caja-turno { accion: 'cerrar', contado, nota?, turno_id? }   (turno_id de otra persona: solo gerente/admin)
 *
 * Conteo ciego: mientras el turno está abierto no se muestra el efectivo esperado (solo gerente/admin lo ven);
 * al cerrar se muestra el resultado con la diferencia.
 */
import { leerMp } from '../mercadoPago.js';
import type { FastifyInstance } from 'fastify';
import { puedeCobrar } from '../permisos.js';
import { cuerpoJson, exigirMetodo, requerirRol, type Usuario } from '../auth.js';
import { cajaDe, type CajaCfg } from '../cajaCfg.js';
import { abrirTurno, dinero, sumasTurno, tarjetaPorTerminal, terminalesVisibles, turnoAbierto } from '../cajaTurnos.js';
import { fallo } from '../errores.js';
import { contexto, enTransaccion, redondear, type Cx } from '../ordenes.js';

type Fila = Record<string, unknown>;
const supervisa = (u: Usuario) => u.rol === 'admin' || u.rol === 'gerente';
const TIPOS_MOV = ['entrada', 'salida', 'retiro'] as const;

async function detalle(c: Cx, cfg: CajaCfg, u: Usuario, t: Fila) {
  const id = Number(t['id']);
  const fondo = Number(t['fondo_inicial']);
  const s = await sumasTurno(c, id, fondo);
  const cerrado = t['estado'] === 'cerrado';
  const revelar = cerrado || !cfg.ciego || supervisa(u);
  const movs = (await c.filas("SELECT m.tipo, m.monto, m.motivo, DATE_FORMAT(m.creado_en, '%H:%i') AS hora, us.nombre AS quien FROM caja_movimientos m LEFT JOIN usuarios us ON us.id = m.creado_por WHERE m.turno_id = ? ORDER BY m.id", [id]))
    .map((m) => ({ tipo: String(m['tipo']), monto: Number(m['monto']), motivo: m['motivo'], hora: m['hora'], quien: m['quien'] }));
  const nom = (await c.filas('SELECT u.nombre, cc.nombre AS caja FROM usuarios u LEFT JOIN caja_cajas cc ON cc.id = ? WHERE u.id = ?', [t['caja_id'] ?? 0, t['usuario_id']]))[0];
  return {
    id, tipo: String(t['tipo']), estado: String(t['estado']), caja: nom?.['caja'] ?? null, usuario: nom?.['nombre'] ?? '', usuario_id: Number(t['usuario_id']),
    abierto_en: String(t['abierto_en']).slice(0, 16).replace('T', ' '), cerrado_en: t['cerrado_en'] ? String(t['cerrado_en']).slice(0, 16).replace('T', ' ') : null,
    fondo, por_metodo: s.por_metodo, tarjeta_por_terminal: await tarjetaPorTerminal(c, id), entradas: s.entradas, salidas: s.salidas, movimientos: movs,
    esperado: revelar ? (cerrado ? Number(t['esperado']) : s.esperado) : null,
    contado: cerrado ? Number(t['contado']) : null, diferencia: cerrado ? Number(t['diferencia']) : null, nota: t['nota'] ?? null,
  };
}

export async function rutasCajaTurno(app: FastifyInstance): Promise<void> {
  app.route({
    method: ['GET', 'POST'],
    url: '/caja-turno',
    handler: async (req) => {
      const u = await requerirRol(req, 'caja', 'admin', 'gerente', 'mesero', 'repartidor');
      const c = contexto(req);
      const cfg = await cajaDe(c.nid, c.sid);
      const cobra = await puedeCobrar(u, cfg.mesero_cobra);
      if (!cobra) throw fallo('Tu usuario no cobra en este negocio.', 403);

      if (req.method === 'GET') {
        const pub = { turnos: cfg.turnos, modo: cfg.modo, ciego: cfg.ciego, pedir_fondo: cfg.pedir_fondo, terminales: cfg.terminales, ref_tarjeta: cfg.ref_tarjeta, propina: cfg.propina, propina_pct: cfg.propina_pct, comisiones: { mercadopago: (await leerMp(c.nid, 'mercadopago')).comision, stripe: (await leerMp(c.nid, 'stripe')).comision, clip: (await leerMp(c.nid, 'clip')).comision } };
        const mioFila = cfg.turnos ? await turnoAbierto(c, cfg, u) : null;
        const terminales = await terminalesVisibles(c, cfg, u, mioFila);   // para elegir con cuál se cobra con tarjeta
        if (!cfg.turnos) return { ok: true, cfg: pub, puede_cobrar: true, mio: null, cajas: [], abiertos: [], cerrados: [], terminales };
        const cajas = cfg.modo === 'cajas'
          ? (await c.filas("SELECT cc.id, cc.nombre, (SELECT us.nombre FROM caja_turnos ct JOIN usuarios us ON us.id = ct.usuario_id WHERE ct.caja_id = cc.id AND ct.estado = 'abierto' LIMIT 1) AS ocupada FROM caja_cajas cc WHERE cc.negocio_id = ? AND cc.sucursal_id = ? AND cc.activa = 1 ORDER BY cc.orden, cc.id", [c.nid, c.sid]))
              .map((f) => ({ id: Number(f['id']), nombre: String(f['nombre']), ocupada_por: f['ocupada'] ?? null }))
          : [];
        const abiertos = supervisa(u)
          ? await Promise.all((await c.filas("SELECT * FROM caja_turnos WHERE negocio_id = ? AND sucursal_id = ? AND estado = 'abierto' ORDER BY id", [c.nid, c.sid])).map((t) => detalle(c, cfg, u, t)))
          : [];
        const cerrados = await Promise.all((await c.filas(
          `SELECT * FROM caja_turnos WHERE negocio_id = ? AND sucursal_id = ? AND estado = 'cerrado'${supervisa(u) ? '' : ' AND usuario_id = ?'} ORDER BY id DESC LIMIT 15`,
          supervisa(u) ? [c.nid, c.sid] : [c.nid, c.sid, u.id])).map((t) => detalle(c, cfg, u, t)));
        return { ok: true, cfg: pub, puede_cobrar: true, mio: mioFila ? await detalle(c, cfg, u, mioFila) : null, cajas, abiertos, cerrados, terminales };
      }

      exigirMetodo(req, 'POST');
      if (!cfg.turnos) throw fallo('Los turnos de caja no están activados en este negocio.');
      const datos = cuerpoJson(req);
      const accion = String(datos['accion'] ?? '');

      if (accion === 'abrir') {
        const fondo = datos['fondo'] === undefined || datos['fondo'] === '' ? 0 : dinero(datos['fondo'], 'fondo inicial', 1_000_000);
        const id = await enTransaccion(c, (t) => abrirTurno(t, cfg, u, fondo, Number(datos['caja_id'] ?? 0) || null));
        return { ok: true, turno_id: id };
      }

      // Turno sobre el que se actúa: el propio; con turno_id, el de otra persona (solo gerente/admin)
      const elegir = async (t: Cx): Promise<Fila> => {
        const tid = Number(datos['turno_id'] ?? 0) || 0;
        let f: Fila | null;
        if (tid > 0 && supervisa(u)) f = (await t.filas("SELECT * FROM caja_turnos WHERE id = ? AND negocio_id = ? AND sucursal_id = ? AND estado = 'abierto' FOR UPDATE", [tid, t.nid, t.sid]))[0] ?? null;
        else {
          f = await turnoAbierto(t, cfg, u);
          if (f && tid > 0 && Number(f['id']) !== tid) throw fallo('Ese turno no es tuyo.', 403);
        }
        if (!f) throw fallo('No hay un turno abierto. Ábrelo primero.', 409);
        return f;
      };

      if (accion === 'movimiento') {
        const tipo = String(datos['tipo'] ?? '');
        if (!(TIPOS_MOV as readonly string[]).includes(tipo)) throw fallo('Elige si es entrada, salida o retiro.');
        const monto = dinero(datos['monto'], 'monto', 1_000_000);
        if (monto <= 0) throw fallo('El monto debe ser mayor a cero.');
        const motivo = String(datos['motivo'] ?? '').trim().slice(0, 120);
        if (motivo.length < 2) throw fallo('Escribe el motivo (por ejemplo: pago de hielo, retiro a caja fuerte).');
        await enTransaccion(c, async (t) => {
          const turno = await elegir(t);
          await t.ejecutar('INSERT INTO caja_movimientos (negocio_id, turno_id, tipo, monto, motivo, creado_por) VALUES (?, ?, ?, ?, ?, ?)', [t.nid, turno['id'], tipo, monto.toFixed(2), motivo, u.id]);
        });
        return { ok: true };
      }

      if (accion === 'cerrar') {
        const contado = dinero(datos['contado'], 'efectivo contado', 100_000_000);
        const nota = String(datos['nota'] ?? '').trim().slice(0, 200);
        return enTransaccion(c, async (t) => {
          const turno = await elegir(t);
          const tid = Number(turno['id']);
          const s = await sumasTurno(t, tid, Number(turno['fondo_inicial']));
          const dif = redondear(contado - s.esperado);
          await t.ejecutar("UPDATE caja_turnos SET estado = 'cerrado', cerrado_en = NOW(), cerrado_por = ?, esperado = ?, contado = ?, diferencia = ?, nota = ? WHERE id = ?",
            [u.id, s.esperado.toFixed(2), contado.toFixed(2), dif.toFixed(2), nota || null, tid]);
          // Caja personal: lo contado se entrega a la caja principal (el turno general abierto de la sucursal)
          let entrega = false;
          if (turno['tipo'] === 'personal' && contado > 0) {
            const g = (await t.filas("SELECT id FROM caja_turnos WHERE negocio_id = ? AND sucursal_id = ? AND estado = 'abierto' AND tipo = 'general' ORDER BY id LIMIT 1", [t.nid, t.sid]))[0];
            if (g) {
              const quien = String((await t.filas('SELECT nombre FROM usuarios WHERE id = ?', [turno['usuario_id']]))[0]?.['nombre'] ?? '');
              await t.ejecutar("INSERT INTO caja_movimientos (negocio_id, turno_id, tipo, monto, motivo, creado_por) VALUES (?, ?, 'recepcion', ?, ?, ?)", [t.nid, g['id'], contado.toFixed(2), `Entrega de ${quien}`.slice(0, 120), u.id]);
              entrega = true;
            }
          }
          return { ok: true, resultado: { esperado: s.esperado, contado, diferencia: dif, entrega_a_caja_principal: entrega, entrega_pendiente: turno['tipo'] === 'personal' && contado > 0 && !entrega } };
        });
      }

      throw fallo('Acción desconocida.');
    },
  });
}
