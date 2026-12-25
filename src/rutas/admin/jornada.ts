/**
 * Apertura y cierre de sucursal (módulo de inventario encendido). Ver src/jornada.ts.
 *
 *   GET  /admin/jornada?sucursal=ID     → configuración, estado de hoy (apertura/cierre) e insumos con lo que toca contar
 *   GET  /admin/jornada/ajustes?sucursal=ID → configuración + todos los insumos con su marca de crítico/día (pantalla de ajustes)
 *   POST { accion: 'cfg_guardar', sucursal_id, sucursal_ids?: [ids], activo, frecuencia ('diaria'|'cada_n'|'semanal'), cada_n, dias_semana: [0-6], rotativo, criticos: [ids], dias: {id: 0-6} }  (administrador y gerente; sucursal_ids solo el administrador)
 *   POST { accion: 'apertura', sucursal_id, conteos?: [{insumo_id, contado, motivo?}], entradas?: [{insumo_id, cantidad, costo?, caduca?}] }  (permiso «jornada»)
 *   POST { accion: 'cierre', sucursal_id, conteos: [{insumo_id, contado, motivo?}], coinciden: [ids] }                                   (permiso «jornada»)
 * Quien tiene el permiso por delegación trabaja siempre en su sucursal.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { cuerpoJson, exigirMetodo, requerirGestion } from '../../auth.js';
import { fila, filas, transaccion } from '../../db.js';
import { ErrorHttp, fallo } from '../../errores.js';
import { aplicarConteos, aplicarEntradas, cfgDe, guardarCfg, hoyOperativo, insumosDeJornada, jornadaDe, MOTIVOS_CONTEO, tocaContar } from '../../jornada.js';
import { permisosDe, requerirPermiso } from '../../permisos.js';
import { entero } from '../../util.js';
import { ajuste, redondo } from './inventario.js';
import { causaActiva, contarPendientes, exigirAlCerrar } from '../../agotados.js';

export async function rutasAdminJornada(app: FastifyInstance): Promise<void> {
  const moduloActivo = async (nid: number): Promise<void> => {
    if ((await ajuste(nid, 'inventario_activo')) !== '1') throw new ErrorHttp(403, 'modulo_apagado', 'El inventario no está activado para esta empresa.');
  };
  const sucursalDe = async (req: FastifyRequest, alcance: number | null, pedida: unknown): Promise<number> => {
    const id = alcance ?? (entero(pedida) || (req.sucursalId ?? 0));
    const s = await fila('SELECT id FROM sucursales WHERE id = ? AND negocio_id = ?', [id, req.negocio.id]);
    if (!s) throw new ErrorHttp(404, 'validacion', 'Esa sucursal no existe.');
    return id;
  };

  app.get('/admin/jornada', async (req) => {
    const yo = await requerirPermiso(req, 'jornada', 'inventario_conteo', 'inventario_entradas');
    const nid = req.negocio.id;
    await moduloActivo(nid);
    const sid = await sucursalDe(req, yo.alcance, (req.query as Record<string, unknown>)['sucursal']);
    const cfg = await cfgDe(nid, sid);
    const { fecha, dia } = await hoyOperativo();
    const toca = tocaContar(cfg, fecha, dia);
    const insumos = await insumosDeJornada(nid, sid, cfg, dia, toca);
    const jornada = await jornadaDe(nid, sid, fecha);
    const gestion = yo.rol === 'admin' || yo.rol === 'gerente';
    const permisos = gestion ? ['jornada', 'inventario_conteo', 'inventario_entradas'] : await permisosDe(yo.id);
    return {
      ok: true, sucursal_id: sid, cfg, fecha, dia, toca, jornada, insumos, permisos, gestion,
      motivos: Object.entries(MOTIVOS_CONTEO).map(([id, nombre]) => ({ id, nombre })),
      por_contar: insumos.filter((i) => i.toca).length,
      agotados_pendientes: (await causaActiva(nid)) ? await contarPendientes(nid, sid) : 0, exigir_agotados: (await causaActiva(nid)) && (await exigirAlCerrar(nid)),
    };
  });

  app.get('/admin/jornada/ajustes', async (req) => {
    const yo = await requerirGestion(req);
    const nid = req.negocio.id;
    await moduloActivo(nid);
    const sid = await sucursalDe(req, yo.alcance, (req.query as Record<string, unknown>)['sucursal']);
    const cfg = await cfgDe(nid, sid);
    const { fecha, dia } = await hoyOperativo();
    // Todas las sucursales con su configuración; las que quien consulta no puede cambiar (gerente) van bloqueadas y sin detalle.
    const todas = await filas('SELECT id, nombre FROM sucursales WHERE negocio_id = ? AND activa = 1 ORDER BY orden, id', [nid]);
    const sucursales = [];
    for (const x of todas) {
      const id = Number(x['id']);
      const editable = yo.alcance === null || yo.alcance === id;
      sucursales.push({ id, nombre: String(x['nombre']), editable, cfg: editable ? await cfgDe(nid, id) : null });
    }
    return { ok: true, sucursal_id: sid, cfg, fecha, insumos: await insumosDeJornada(nid, sid, cfg, dia, false), sucursales };
  });

  app.post('/admin/jornada', async (req, reply) => {
    exigirMetodo(req, 'POST');
    const d = cuerpoJson(req);
    const accion = String(d['accion'] ?? '');
    const nid = req.negocio.id;
    await moduloActivo(nid);

    if (accion === 'cfg_guardar') {
      const yo = await requerirGestion(req);
      const sid = await sucursalDe(req, yo.alcance, d['sucursal_id']);
      // Puede aplicarse a varias sucursales a la vez; el gerente solo a la suya. Los días fijos por insumo de cada una se respetan.
      let sids = [sid];
      if (Array.isArray(d['sucursal_ids']) && yo.alcance === null) {
        sids = [];
        for (const x of d['sucursal_ids'] as unknown[]) { const id = await sucursalDe(req, null, x); if (!sids.includes(id)) sids.push(id); }
        if (!sids.length) throw fallo('Marca al menos una sucursal.');
      }
      for (const s of sids) {
        const cuerpo: Record<string, unknown> = { ...d };
        if (s !== sid) {
          const prop = await filas('SELECT insumo_id, dia FROM inv_jornada_insumo WHERE negocio_id = ? AND sucursal_id = ? AND dia IS NOT NULL', [nid, s]);
          cuerpo['dias'] = Object.fromEntries(prop.map((r) => [String(r['insumo_id']), Number(r['dia'])]));
        }
        await guardarCfg(nid, s, cuerpo);
      }
      return { ok: true, sucursales: sids.length };
    }

    if (accion !== 'apertura' && accion !== 'cierre') throw fallo('Acción no reconocida.');
    const yo = await requerirPermiso(req, 'jornada');
    const sid = await sucursalDe(req, yo.alcance, d['sucursal_id']);
    const { fecha } = await hoyOperativo();
    const conteos = Array.isArray(d['conteos']) ? (d['conteos'] as Record<string, unknown>[]).slice(0, 1000) : [];

    if (accion === 'apertura') {
      const entradas = Array.isArray(d['entradas']) ? (d['entradas'] as Record<string, unknown>[]).slice(0, 1000) : [];
      await jornadaDe(nid, sid, fecha, true);
      const r = await transaccion(async (tx) => {
        const c = await aplicarConteos(tx, nid, sid, yo.id, conteos, [], 'Apertura');
        const compra = await aplicarEntradas(tx, nid, sid, yo.id, entradas, `Apertura ${fecha}`);
        await tx.ejecutar('UPDATE inv_jornadas SET apertura_en = NOW(), apertura_por = ?, apertura_ajustes = apertura_ajustes + ? WHERE negocio_id = ? AND sucursal_id = ? AND fecha = ?', [yo.id, c.diferencias.length + (compra ? 1 : 0), nid, sid, fecha]);
        return { diferencias: c.diferencias, entradas: compra !== null };
      });
      req.resumenBitacora = `Apertura de inventario: ${r.diferencias.length} corrección(es)${r.entradas ? ' y entradas' : ''}`;
      reply.code(201);
      return { ok: true, ...r, valor_total: redondo(r.diferencias.reduce((a, x) => a + x.valor, 0), 2) };
    }

    // cierre
    const coinciden = Array.isArray(d['coinciden']) ? (d['coinciden'] as unknown[]).map((x) => entero(x)).filter((x) => x > 0).slice(0, 2000) : [];
    if (conteos.length === 0 && coinciden.length === 0) throw fallo('No hay nada contado. Captura al menos un insumo o usa «Todo coincide».');
    if ((await causaActiva(nid)) && (await exigirAlCerrar(nid))) {
      const faltan = await contarPendientes(nid, sid);
      if (faltan > 0) throw fallo(`Antes de cerrar indica qué se acabó en ${faltan} agotado${faltan === 1 ? '' : 's'} (Cocina → Agotados).`, 409);
    }
    const previa = await jornadaDe(nid, sid, fecha, true);
    if (previa?.cierre_en) throw fallo('El inventario de hoy ya se cerró. Si necesitas corregir algo, usa el conteo en Inventario → Existencias.');
    const r = await transaccion(async (tx) => {
      const c = await aplicarConteos(tx, nid, sid, yo.id, conteos, coinciden, 'Cierre');
      const valor = redondo(c.diferencias.reduce((a, x) => a + x.valor, 0), 2);
      await tx.ejecutar('UPDATE inv_jornadas SET cierre_en = NOW(), cierre_por = ?, cierre_contados = ?, cierre_difs = ?, cierre_valor = ? WHERE negocio_id = ? AND sucursal_id = ? AND fecha = ?', [yo.id, c.contados, c.diferencias.length, valor, nid, sid, fecha]);
      return { diferencias: c.diferencias, contados: c.contados, valor_total: valor };
    });
    req.resumenBitacora = `Cierre de inventario: ${r.contados} contados, ${r.diferencias.length} con diferencia ($${r.valor_total})`;
    reply.code(201);
    return { ok: true, ...r };
  });
}
