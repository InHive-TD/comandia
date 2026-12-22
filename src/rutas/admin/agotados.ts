/**
 * Agotados desde Cocina (permiso «Gestionar agotados»; administrador y gerente siempre).
 *   GET  /admin/agotados            → platillos y combos con su estado de hoy, lo pendiente de indicar qué se acabó, el registro de hoy e insumos
 *   POST /admin/agotados { accion: 'agotar', tipo: 'producto'|'combo', id, disponible }   marcar / habilitar (igual que desde Tomar pedidos)
 *   POST /admin/agotados { accion: 'indicar', registro_id, insumos: [ids], solo_platillo }  indicar qué se acabó → llega a Resurtir y Por comprar
 */
import type { FastifyInstance } from 'fastify';
import { cuerpoJson, exigirMetodo } from '../../auth.js';
import { agotarInsumo, causaActiva, exigirAlCerrar, indicarCausa, insumosDelDia, insumosSugeridos } from '../../agotados.js';
import { CARTA_AGOTADO, cartaUnir, cartaVisible } from '../../carta.js';
import { combosVigentes } from '../../combos.js';
import { ejecutar, fila, filas } from '../../db.js';
import { ajuste } from './inventario.js';
import { ErrorHttp, fallo } from '../../errores.js';
import { anotarAgotado } from '../../agotados.js';
import { contexto } from '../../ordenes.js';
import { requerirPermiso } from '../../permisos.js';
import { entero, noVacio } from '../../util.js';

export async function rutasAdminAgotados(app: FastifyInstance): Promise<void> {
  const sucursalDe = async (req: { negocio: { id: number }; sucursalId: number }, alcance: number | null, pedida: unknown): Promise<number> => {
    const id = alcance ?? (entero(pedida) || req.sucursalId || 0);
    const s = await fila('SELECT id FROM sucursales WHERE id = ? AND negocio_id = ?', [id, req.negocio.id]);
    if (!s) throw new ErrorHttp(404, 'validacion', 'Esa sucursal no existe.');
    return id;
  };

  app.get('/admin/agotados', async (req) => {
    const yo = await requerirPermiso(req, 'agotados_indicar');
    const nid = req.negocio.id;
    const sid = await sucursalDe(req, yo.alcance, (req.query as Record<string, unknown>)['sucursal']);
    const c = { ...contexto(req), sid };
    const causa = await causaActiva(nid);
    const productos = (await filas(
      `SELECT c.nombre AS categoria, p.id, p.nombre, ${CARTA_AGOTADO} AS agotado
         FROM productos p JOIN categorias c ON c.id = p.categoria_id${cartaUnir(sid)}
        WHERE p.negocio_id = ? AND p.disponible = 1${cartaVisible(sid)}
        ORDER BY c.orden, c.id, p.orden, p.nombre`, [nid],
    )).map((f) => ({ id: Number(f['id']), nombre: String(f['nombre']), categoria: String(f['categoria']), agotado: Number(f['agotado']) === 1 }));
    const ahora = String((await filas("SELECT DATE_FORMAT(NOW(), '%Y-%m-%d %H:%i:%s') AS f"))[0]?.['f']);
    const combos = (await combosVigentes(c, sid, '', ahora)).map((k) => ({
      id: k.id, nombre: k.nombre, espacios: k.espacios.map((e) => ({ nombre: e.nombre, productos: e.opciones.map((o) => o.producto_id) })), agotado: Boolean(k.agotado), directo: Boolean(k.sucursales.find((x) => x.sucursal_id === sid)?.agotado), motivo: k.motivo ?? null,
    }));
    const hoy = await filas(
      `SELECT g.id, g.tipo, g.item_id, g.nombre, g.estado, g.causa, g.insumos, g.reactivado_en,
              DATE_FORMAT(g.fecha, '%Y-%m-%d') AS fecha, DATE_FORMAT(g.marcado_en, '%H:%i') AS marcado_hora, um.nombre AS marcado_por, ui.nombre AS indicado_por
         FROM agotados_registro g LEFT JOIN usuarios um ON um.id = g.marcado_por LEFT JOIN usuarios ui ON ui.id = g.indicado_por
        WHERE g.negocio_id = ? AND g.sucursal_id = ? AND (g.fecha = CURDATE() OR g.estado = 'pendiente') ORDER BY g.marcado_en DESC LIMIT 200`, [nid, sid],
    );
    const registro = [];
    for (const g of hoy) {
      const pendiente = String(g['estado']) === 'pendiente';
      let insumos: string[] = []; try { insumos = g['insumos'] ? (JSON.parse(String(g['insumos'])) as string[]) : []; } catch { /* sin detalle */ }
      registro.push({
        id: Number(g['id']), tipo: String(g['tipo']), item_id: Number(g['item_id']), nombre: String(g['nombre']), pendiente, fecha: g['fecha'], hora: g['marcado_hora'],
        marcado_por: g['marcado_por'] ?? null, habilitado: g['reactivado_en'] !== null, causa: g['causa'] ?? null, insumos, indicado_por: g['indicado_por'] ?? null,
        sugeridos: pendiente && causa ? await insumosSugeridos(nid, String(g['tipo']) === 'combo' ? 'combo' : 'producto', Number(g['item_id'])) : [],
      });
    }
    const insumos = causa ? (await filas(
      `SELECT i.id, i.nombre, i.categoria FROM inv_insumos i
        WHERE i.negocio_id = ? AND i.activo = 1 AND (i.sucursal_id IS NULL OR i.sucursal_id = ?)
          AND NOT EXISTS (SELECT 1 FROM inv_insumo_off o WHERE o.insumo_id = i.id AND o.sucursal_id = ?) ORDER BY i.nombre`, [nid, sid, sid],
    )).map((i) => ({ id: Number(i['id']), nombre: String(i['nombre']), categoria: i['categoria'] ?? null })) : [];
    const porInsumo = (await ajuste(nid, 'inventario_activo')) === '1';
    const insumosDia = porInsumo ? await insumosDelDia(nid, sid) : [];
    return { ok: true, sucursal_id: sid, por_insumo: porInsumo, insumos_dia: insumosDia, causa, exigir: await exigirAlCerrar(nid), productos, combos, registro, insumos, pendientes: registro.filter((r) => r.pendiente).length };
  });

  app.post('/admin/agotados', async (req) => {
    exigirMetodo(req, 'POST');
    const yo = await requerirPermiso(req, 'agotados_indicar');
    const nid = req.negocio.id;
    const d = cuerpoJson(req);
    const sid = await sucursalDe(req, yo.alcance, d['sucursal_id']);
    const accion = String(d['accion'] ?? '');

    if (accion === 'agotar') {
      const tipo = d['tipo'] === 'combo' ? 'combo' : 'producto';
      const id = entero(d['id']);
      const disponible = noVacio(d['disponible']);
      if (tipo === 'combo') {
        const k = await fila('SELECT k.nombre FROM combos k JOIN combo_sucursales s ON s.combo_id = k.id AND s.sucursal_id = ? WHERE k.id = ? AND k.negocio_id = ?', [sid, id, nid]);
        if (!k) throw new ErrorHttp(404, 'validacion', 'Ese combo ya no existe.');
        await ejecutar(`UPDATE combo_sucursales SET agotado_fecha = ${disponible ? 'NULL' : 'CURDATE()'} WHERE combo_id = ? AND sucursal_id = ?`, [id, sid]);
        await anotarAgotado(nid, sid, 'combo', id, String(k['nombre']), yo.id, !disponible);
        req.resumenBitacora = `${disponible ? 'Habilitó' : 'Marcó agotado'} el combo ${String(k['nombre'])}`;
      } else {
        const p = await fila('SELECT nombre, sucursal_id FROM productos WHERE id = ? AND negocio_id = ?', [id, nid]);
        if (!p || (p['sucursal_id'] !== null && Number(p['sucursal_id']) !== sid)) throw new ErrorHttp(404, 'validacion', 'Ese platillo ya no existe.');
        await ejecutar(
          `INSERT INTO producto_sucursal (producto_id, sucursal_id, negocio_id, agotado_fecha) VALUES (?, ?, ?, ${disponible ? 'NULL' : 'CURDATE()'}) ON DUPLICATE KEY UPDATE agotado_fecha = VALUES(agotado_fecha)`,
          [id, sid, nid],
        );
        await anotarAgotado(nid, sid, 'producto', id, String(p['nombre']), yo.id, !disponible);
        req.resumenBitacora = `${disponible ? 'Habilitó' : 'Marcó agotado'} ${String(p['nombre'])}`;
      }
      return { ok: true };
    }

    if (accion === 'agotar_insumo') {
      if ((await ajuste(nid, 'inventario_activo')) !== '1') throw new ErrorHttp(403, 'modulo_apagado', 'Esta función necesita el inventario encendido.');
      const disponible = noVacio(d['disponible']);
      const r = await agotarInsumo(nid, sid, yo.id, entero(d['id']), !disponible);
      req.resumenBitacora = disponible ? `Habilitó el insumo ${r.nombre}${r.platillos.length ? ` (volvieron: ${r.platillos.join(', ')})` : ''}` : `Agotó el insumo ${r.nombre}${r.platillos.length ? ` (se ocultaron: ${r.platillos.join(', ')})` : ''}`;
      return { ok: true, ...r };
    }

    if (accion === 'indicar') {
      if (!(await causaActiva(nid))) throw new ErrorHttp(403, 'modulo_apagado', 'Esta función no está activada.');
      const insumos = (Array.isArray(d['insumos']) ? (d['insumos'] as unknown[]) : []).map(entero);
      const r = await indicarCausa(nid, sid, yo.id, entero(d['registro_id']), insumos, noVacio(d['solo_platillo']));
      req.resumenBitacora = r.insumos.length ? `Indicó que se acabó ${r.insumos.join(', ')} (${r.nombre})` : `Indicó que solo se acabó el platillo ${r.nombre}`;
      return { ok: true, ...r };
    }
    throw fallo('Acción no reconocida.');
  });
}
