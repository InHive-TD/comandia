/**
 * Registro de actividad (solo lectura; no existe forma de editarlo ni borrarlo).
 *   GET /admin/bitacora?usuario=ID&sucursal=ID&desde=AAAA-MM-DD&hasta=AAAA-MM-DD&q=texto&antes=ID  → hasta 100 registros, del más nuevo al más viejo
 *   GET /admin/bitacora/usuarios                                                                      → personas que aparecen en el registro (para el filtro)
 *   GET /admin/bitacora/verificar                                                                     → revisa que la cadena de códigos esté íntegra (administrador de la empresa)
 * El administrador ve toda la empresa; el gerente, solo su sucursal.
 */
import type { FastifyInstance } from 'fastify';
import { requerirGestion, type Usuario } from '../../auth.js';
import { permisosDe } from '../../permisos.js';
import { filas } from '../../db.js';
import { ErrorHttp } from '../../errores.js';
import { verificarCadena } from '../../bitacora.js';
import { entero } from '../../util.js';

/** El detalle se guarda como texto JSON compacto: aquí se devuelve ya como objeto (o null si no hay o no se entiende). */
function detalleDe(v: unknown): { n?: string[]; mas?: number; c?: string[][] } | null {
  if (typeof v !== 'string' || v === '') return null;
  try { const o = JSON.parse(v) as unknown; return o && typeof o === 'object' ? (o as { n?: string[]; mas?: number; c?: string[][] }) : null; } catch { return null; }
}

export async function rutasAdminBitacora(app: FastifyInstance): Promise<void> {
  /** Administrador: siempre. Gerente: solo con el permiso delegado «Ver registro de actividad» (y solo su sucursal). */
  const quienVe = async (req: Parameters<typeof requerirGestion>[0]): Promise<Usuario> => {
    const yo = await requerirGestion(req);
    if (yo.alcance !== null && !(await permisosDe(yo.id)).includes('bitacora_ver')) throw new ErrorHttp(403, 'sin_permiso', 'No tienes permiso para ver el registro de actividad. Pídelo al administrador.');
    return yo;
  };

  app.get('/admin/bitacora', async (req) => {
    const yo = await quienVe(req);
    const q = req.query as Record<string, unknown>;
    const nid = req.negocio.id;
    const cond = ['b.negocio_id = ?']; const par: unknown[] = [nid];
    if (yo.alcance !== null) { cond.push('b.sucursal_id = ?'); par.push(yo.alcance); }
    else if (entero(q['sucursal']) > 0) { cond.push('b.sucursal_id = ?'); par.push(entero(q['sucursal'])); }
    if (entero(q['usuario']) > 0) { cond.push('b.usuario_id = ?'); par.push(entero(q['usuario'])); }
    const fecha = (v: unknown): string | null => (/^\d{4}-\d{2}-\d{2}$/.test(String(v ?? '')) ? String(v) : null);
    if (fecha(q['desde'])) { cond.push('b.creado_en >= ?'); par.push(fecha(q['desde'])); }
    if (fecha(q['hasta'])) { cond.push('b.creado_en < ? + INTERVAL 1 DAY'); par.push(fecha(q['hasta'])); }
    const area = String(q['area'] ?? '').trim().slice(0, 30);
    if (area) { cond.push('b.area = ?'); par.push(area); }
    const tipoC = String(q['tipo'] ?? '').trim().slice(0, 10);
    if (tipoC) { cond.push('b.tipo = ?'); par.push(tipoC); }
    const texto = String(q['q'] ?? '').trim().slice(0, 60);
    if (texto) { cond.push('(b.accion LIKE ? OR b.ruta LIKE ? OR b.resumen LIKE ?)'); par.push(`%${texto}%`, `%${texto}%`, `%${texto}%`); }
    if (entero(q['antes']) > 0) { cond.push('b.id < ?'); par.push(entero(q['antes'])); }
    const r = await filas(
      `SELECT b.id, b.usuario_id, b.usuario_nombre, b.rol, b.sucursal_id, s.nombre AS sucursal, b.metodo, b.ruta, b.accion, b.entidad_id, b.resumen, b.estado, b.ip, b.area, b.tipo, b.detalle, b.creado_en
         FROM bitacora b LEFT JOIN sucursales s ON s.id = b.sucursal_id WHERE ${cond.join(' AND ')} ORDER BY b.id DESC LIMIT 101`,
      par,
    );
    return { ok: true, hay_mas: r.length > 100, registros: r.slice(0, 100).map((x) => ({ id: Number(x['id']), usuario_id: x['usuario_id'] === null ? null : Number(x['usuario_id']), usuario: x['usuario_nombre'], rol: x['rol'], sucursal: x['sucursal'], metodo: x['metodo'], ruta: x['ruta'], accion: x['accion'], entidad_id: x['entidad_id'], resumen: x['resumen'], estado: Number(x['estado']), ip: x['ip'], area: x['area'] ?? null, tipo: x['tipo'] ?? null, detalle: detalleDe(x['detalle']), fecha: x['creado_en'] })) };
  });

  /** Otros registros de consulta (solo lectura): movimientos de caja, agotados y apertura/cierre. */
  app.get('/admin/registros', async (req) => {
    const yo = await quienVe(req);
    const q = req.query as Record<string, unknown>;
    const nid = req.negocio.id;
    const tipo = String(q['tipo'] ?? '');
    const fecha = (v: unknown): string | null => (/^\d{4}-\d{2}-\d{2}$/.test(String(v ?? '')) ? String(v) : null);
    const suc = yo.alcance !== null ? yo.alcance : entero(q['sucursal']);
    const filtro = (col: string, sCol: string): { sql: string; par: unknown[] } => {
      const c: string[] = []; const par: unknown[] = [];
      if (suc > 0) { c.push(`${sCol} = ?`); par.push(suc); }
      if (fecha(q['desde'])) { c.push(`${col} >= ?`); par.push(fecha(q['desde'])); }
      if (fecha(q['hasta'])) { c.push(`${col} < ? + INTERVAL 1 DAY`); par.push(fecha(q['hasta'])); }
      return { sql: c.length ? ' AND ' + c.join(' AND ') : '', par };
    };
    const TIPO_CAJA: Record<string, string> = { entrada: 'Entrada de dinero', salida: 'Salida de dinero (gasto)', retiro: 'Retiro', entrega: 'Entrega a caja general', recepcion: 'Recepción de caja', devolucion: 'Devolución al cliente' };
    const dinero = (n: number): string => '$' + n.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    type Reg = { fecha: string; titulo: string; detalle: string; quien: string | null; sucursal: string | null; signo?: number; monto?: number; det?: [string, string][] };
    const hora = (v: unknown): string => (v ? new Date(String(v)).toLocaleString('es-MX', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
    let reg: Reg[] = [];
    if (tipo === 'caja') {
      const f = filtro('m.creado_en', 't.sucursal_id');
      const r = await filas(
        `SELECT m.tipo, m.monto, m.motivo, m.creado_en, m.turno_id, t.tipo AS turno_tipo, t.abierto_en, t.fondo_inicial, t.estado AS turno_estado, ut.nombre AS turno_de, u.nombre AS quien, s.nombre AS sucursal
           FROM caja_movimientos m JOIN caja_turnos t ON t.id = m.turno_id LEFT JOIN usuarios ut ON ut.id = t.usuario_id LEFT JOIN usuarios u ON u.id = m.creado_por LEFT JOIN sucursales s ON s.id = t.sucursal_id
          WHERE m.negocio_id = ?${f.sql} ORDER BY m.id DESC LIMIT 200`, [nid, ...f.par]);
      reg = r.map((x) => ({ fecha: String(x['creado_en']), titulo: TIPO_CAJA[String(x['tipo'])] ?? String(x['tipo']), monto: Number(x['monto']), detalle: String(x['motivo'] ?? ''), quien: (x['quien'] as string | null) ?? null, sucursal: (x['sucursal'] as string | null) ?? null, signo: ['entrada', 'recepcion'].includes(String(x['tipo'])) ? 1 : -1,
        det: [['Registró', `${(x['quien'] as string | null) ?? '—'} · ${hora(x['creado_en'])}`], ['Motivo', String(x['motivo'] || 'Sin motivo')], ['Turno', `#${Number(x['turno_id'])} · ${({ general: 'caja general', personal: 'turno personal', caja: 'caja' } as Record<string, string>)[String(x['turno_tipo'])] ?? String(x['turno_tipo'])} · de ${(x['turno_de'] as string | null) ?? '—'}`], ['Turno abierto', `${hora(x['abierto_en'])} · fondo ${dinero(Number(x['fondo_inicial']))} · ${String(x['turno_estado']) === 'abierto' ? 'sigue abierto' : 'ya cerrado'}`]] as [string, string][] }));
    } else if (tipo === 'agotados') {
      const f = filtro('g.marcado_en', 'g.sucursal_id');
      const r = await filas(
        `SELECT g.nombre, g.tipo, g.causa, g.insumos, g.marcado_en, g.reactivado_en, g.indicado_en, g.estado, u.nombre AS quien, i.nombre AS indico, s.nombre AS sucursal
           FROM agotados_registro g LEFT JOIN usuarios u ON u.id = g.marcado_por LEFT JOIN usuarios i ON i.id = g.indicado_por LEFT JOIN sucursales s ON s.id = g.sucursal_id
          WHERE g.negocio_id = ?${f.sql} ORDER BY g.id DESC LIMIT 200`, [nid, ...f.par]);
      reg = r.map((x) => {
        let ins: string[] = []; try { ins = x['insumos'] ? (JSON.parse(String(x['insumos'])) as string[]) : []; } catch { /* sin detalle */ }
        const causa = x['causa'] === 'insumos' ? `Se acabó: ${ins.join(', ') || 'insumos'}${x['indico'] ? ` (lo indicó ${String(x['indico'])})` : ''}` : x['causa'] === 'solo_platillo' ? 'Solo se acabó el platillo' : x['estado'] === 'pendiente' ? 'Falta indicar qué se acabó' : 'No se indicó qué se acabó';
        return { fecha: String(x['marcado_en']), titulo: `${String(x['nombre'])}${x['tipo'] === 'combo' ? ' (combo)' : ''} agotado`, detalle: causa + (x['reactivado_en'] ? ` · habilitado ${new Date(String(x['reactivado_en'])).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' })}` : ''), quien: (x['quien'] as string | null) ?? null, sucursal: (x['sucursal'] as string | null) ?? null,
          det: [['Marcado', `${(x['quien'] as string | null) ?? '—'} · ${hora(x['marcado_en'])}`], ['Qué se acabó', x['causa'] === 'insumos' ? (ins.join(', ') || '—') : x['causa'] === 'solo_platillo' ? 'Solo el platillo' : 'Sin indicar'], ['Lo indicó', x['indico'] ? `${String(x['indico'])} · ${hora(x['indicado_en'])}` : '—'], ['Habilitado de nuevo', x['reactivado_en'] ? `${hora(x['reactivado_en'])} (${Math.max(1, Math.round((new Date(String(x['reactivado_en'])).getTime() - new Date(String(x['marcado_en'])).getTime()) / 60000))} min agotado)` : 'Sigue agotado']] as [string, string][] };
      });
    } else if (tipo === 'jornada') {
      const f = filtro('j.fecha', 'j.sucursal_id');
      const r = await filas(
        `SELECT j.apertura_en, j.apertura_ajustes, ua.nombre AS ap, j.cierre_en, j.cierre_contados, j.cierre_difs, j.cierre_valor, uc.nombre AS ci, s.nombre AS sucursal
           FROM inv_jornadas j LEFT JOIN usuarios ua ON ua.id = j.apertura_por LEFT JOIN usuarios uc ON uc.id = j.cierre_por LEFT JOIN sucursales s ON s.id = j.sucursal_id
          WHERE j.negocio_id = ?${f.sql} ORDER BY j.fecha DESC, j.id DESC LIMIT 100`, [nid, ...f.par]);
      for (const x of r) {
        if (x['cierre_en']) reg.push({ fecha: String(x['cierre_en']), titulo: 'Cierre de sucursal', detalle: `${Number(x['cierre_contados'])} insumos contados · ${Number(x['cierre_difs'])} con diferencia · ${dinero(Number(x['cierre_valor']))}`, quien: (x['ci'] as string | null) ?? null, sucursal: (x['sucursal'] as string | null) ?? null, det: [['Hora', hora(x['cierre_en'])], ['Insumos contados', String(Number(x['cierre_contados']))], ['Con diferencia', String(Number(x['cierre_difs']))], ['Valor del inventario', dinero(Number(x['cierre_valor']))]] });
        if (x['apertura_en']) reg.push({ fecha: String(x['apertura_en']), titulo: 'Apertura de sucursal', detalle: Number(x['apertura_ajustes']) ? `${Number(x['apertura_ajustes'])} ajustes al confirmar` : 'Sin ajustes', quien: (x['ap'] as string | null) ?? null, sucursal: (x['sucursal'] as string | null) ?? null, det: [['Hora', hora(x['apertura_en'])], ['Ajustes al confirmar', String(Number(x['apertura_ajustes']))]] });
      }
      reg.sort((a2, b2) => b2.fecha.localeCompare(a2.fecha));
    } else throw new ErrorHttp(400, 'validacion', 'Ese registro no existe.');
    return { ok: true, registros: reg };
  });

  /** Áreas que aparecen en el registro (para el filtro «Todas las áreas»). */
  app.get('/admin/bitacora/areas', async (req) => {
    const yo = await quienVe(req);
    const r = await filas(`SELECT DISTINCT area FROM bitacora WHERE negocio_id = ? AND area IS NOT NULL${yo.alcance === null ? '' : ' AND sucursal_id = ?'} ORDER BY area`, yo.alcance === null ? [req.negocio.id] : [req.negocio.id, yo.alcance]);
    return { ok: true, areas: r.map((x) => String(x['area'])) };
  });

  app.get('/admin/bitacora/usuarios', async (req) => {
    const yo = await quienVe(req);
    const r = await filas(
      `SELECT usuario_id AS id, MAX(usuario_nombre) AS nombre, MAX(rol) AS rol FROM bitacora WHERE negocio_id = ? AND usuario_id IS NOT NULL${yo.alcance === null ? '' : ' AND sucursal_id = ?'} GROUP BY usuario_id ORDER BY nombre`,
      yo.alcance === null ? [req.negocio.id] : [req.negocio.id, yo.alcance],
    );
    return { ok: true, usuarios: r.map((x) => ({ id: Number(x['id']), nombre: x['nombre'], rol: x['rol'] })) };
  });

  app.get('/admin/bitacora/verificar', async (req) => {
    const yo = await requerirGestion(req);
    if (yo.alcance !== null) throw new ErrorHttp(403, 'sin_permiso', 'Solo el administrador de la empresa puede verificar el registro completo.');
    const r = await verificarCadena(req.negocio.id);
    return { ok: true, ...r, integra: r.roto === null };
  });
}
