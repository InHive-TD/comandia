/**
 * Inventario (módulo opcional, apagado por defecto; lo enciende la plataforma por empresa: ajuste inventario_activo).
 * Nivel básico: insumos, proveedores, compras con recepción, existencias por sucursal, mermas, conteos físicos y traspasos.
 * (El nivel completo —recetas y descuento automático al vender— usa el ajuste inventario_recetas y llega después.)
 *
 *   GET  /admin/inventario/estado                         → { activo, recetas }
 *   GET  /admin/inventario?sucursal=ID                    → insumos con existencia, proveedores, compras recientes y resumen
 *   GET  /admin/inventario/movimientos?sucursal=ID&insumo=ID  → últimos movimientos (kárdex)
 *   POST { accion: 'insumo_crear' | 'insumo_editar' | 'insumo_archivar', ... }       (dueño: todos; gerente: crea los suyos y solo edita/archiva los suyos)
 *   POST { accion: 'insumo_toggle', id, sucursal_id?, habilitado }                    (habilitar/deshabilitar en una sucursal)
 *   POST { accion: 'proveedor_crear' | 'proveedor_editar' | 'proveedor_archivar', ... }   (solo el dueño)
 *   POST { accion: 'compra', sucursal_id, proveedor_id?, referencia?, nota?, recibir, items: [{ insumo_id, cantidad, costo }] }
 *   POST { accion: 'compra_enviar', id, canal } · { accion: 'compra_confirmar', id, llegada_estimada? } · { accion: 'compra_recibir' | 'compra_cancelar', id }
 *   POST { accion: 'merma', sucursal_id, insumo_id, cantidad, motivo, nota? }
 *   POST { accion: 'conteo', sucursal_id, conteos: [{ insumo_id, contado }] }
 *   POST { accion: 'traspaso', desde, hacia, insumo_id, cantidad }                   (solo el dueño)
 *
 * El gerente trabaja SIEMPRE sobre su sucursal (aunque mande otra) y solo ve el catálogo; el dueño edita el catálogo.
 * Cada cambio de existencia es un movimiento (kárdex) y se hace en una transacción: nunca queda a medias.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { cuerpoJson, exigirMetodo, requerirGestion } from '../../auth.js';
import { type Tx, ejecutar, fila, filas, transaccion } from '../../db.js';
import { ErrorHttp, fallo } from '../../errores.js';
import { anotar } from '../../bitacora.js';
import { entero, esDuplicado, largo } from '../../util.js';

import { unidadesPropiasDe } from '../../unidadesEmpresa.js';
import { leerEquiv } from '../../unidades.js';
import { CATALOGO, FACTOR, UNIDADES, estandarDe } from '../../unidades.js';
import { drenarLotes, fechaMasDias, nuevoLote } from '../../lotes.js';
import { recetasActivasDe } from '../../recetario.js';
import { combinarInsumos, gruposSimilares, similaresA } from '../../insumosCombinar.js';
import { diasAvisoDe, envasesEstado, lotesUrgentes } from '../../insumosUrgentes.js';
const MOTIVOS_MERMA: Record<string, string> = {
  caducado: 'Caducó',
  danado: 'Dañado o se cayó',
  error_cocina: 'Error de cocina',
  cortesia: 'Cortesía',
  robo: 'Faltante o robo',
  otro: 'Otro',
};

const MOTIVOS_CONTEO: Record<string, string> = {
  conteo: 'Sin motivo',
  porcion: 'Porciones distintas a la receta',
  no_registrada: 'Merma no registrada',
  error_captura: 'Error al capturar',
  robo: 'Faltante o robo',
  otro: 'Otro',
};
const CONTROLES = ['exacto', 'basico'];

/** ¿El mes actual cae dentro de la temporada (que puede cruzar el año, ej. nov–feb)? null = todo el año. */
function fueraDeTemporada(ini: number | null, fin: number | null): boolean {
  if (ini === null || fin === null) return false;
  const m = new Date().getMonth() + 1;
  return ini <= fin ? m < ini || m > fin : m < ini && m > fin;
}

/** Canal por el que se mandó un pedido a un proveedor (null = todavía no se manda). */
function canalPedido(v: unknown): string | null {
  const t = String(v ?? '').trim().toLowerCase();
  return ['whatsapp', 'pdf', 'correo', 'otro'].includes(t) ? t : null;
}

/** Costo del insumo tras recibir una compra: último precio, o promedio ponderado con lo que ya hay (todas las sucursales). Se llama ANTES de mover las existencias. */
export async function costoTrasCompra(tx: Tx, nid: number, insumo: number, cantidad: number, costo: number): Promise<number> {
  if (!(costo > 0)) return -1;
  const metodo = (await tx.filas("SELECT valor FROM ajustes WHERE negocio_id = ? AND clave = 'inv_costeo'", [nid]))[0];
  if (metodo && String(metodo['valor']) === 'ultimo') return costo;
  const f = (await tx.filas('SELECT COALESCE(SUM(GREATEST(cantidad, 0)), 0) AS n FROM inv_existencias WHERE insumo_id = ?', [insumo]))[0];
  const antes = Number(f?.['n'] ?? 0);
  const actual = Number((await tx.filas('SELECT costo FROM inv_insumos WHERE id = ?', [insumo]))[0]?.['costo'] ?? 0);
  if (antes <= 0 || !(actual > 0)) return costo;
  return redondo((antes * actual + cantidad * costo) / (antes + cantidad), 4);
}

export async function ajuste(nid: number, clave: string): Promise<string | null> {
  const f = await fila('SELECT valor FROM ajustes WHERE negocio_id = ? AND clave = ?', [nid, clave]);
  return f ? String(f['valor']) : null;
}

/** Número positivo con hasta 3 decimales (cantidades) o 4 (costos). */
export function numero(v: unknown, etiqueta: string, { min = 0, max = 99_999_999, permitirCero = true } = {}): number {
  const n = Number(String(v ?? '').replace(',', '.'));
  if (!Number.isFinite(n) || n < min || n > max || (!permitirCero && n === 0)) throw fallo(`${etiqueta}: escribe un número válido.`);
  return n;
}
export const redondo = (n: number, d: number): number => Math.round(n * 10 ** d) / 10 ** d;

export function texto(v: unknown, etiqueta: string, max: number, obligatorio = false): string | null {
  const t = String(v ?? '').trim();
  if (t === '') {
    if (obligatorio) throw fallo(`${etiqueta} es obligatorio.`);
    return null;
  }
  if (largo(t) > max) throw fallo(`${etiqueta} no puede pasar de ${max} caracteres.`);
  return t;
}

/** Equivalencias propias de un insumo: [{ unidad, cantidad, en }] → JSON {unidad:[familia, valor en g|ml|pza]} (o null). */
function equivDe(v: unknown): string | null {
  if (!Array.isArray(v)) return null;
  const r: Record<string, [string, number]> = {};
  for (const e of v.slice(0, 20) as Record<string, unknown>[]) {
    const u = String(e['unidad'] ?? '').trim(), en = FACTOR[String(e['en'] ?? '')], c = Number(String(e['cantidad'] ?? '').replace(',', '.'));
    if (!u) continue;
    if (!en) throw fallo(`Equivalencia de «${u}»: elige a qué unidad equivale.`);
    if (!(c > 0)) throw fallo(`Equivalencia de «${u}»: la cantidad debe ser mayor a 0.`);
    r[u] = [en[0], Math.round(c * en[1] * 1e6) / 1e6];
  }
  return Object.keys(r).length ? JSON.stringify(r) : null;
}

/** Suma (o resta) a la existencia y deja el movimiento en el kárdex. Dentro de una transacción. */
export async function mover(tx: Tx, o: { nid: number; sid: number; insumo: number; tipo: string; cantidad: number; costo: number; motivo?: string | null; nota?: string | null; ref?: number | null; usuario: number; sinLotes?: boolean }): Promise<void> {
  if (o.cantidad < 0 && !o.sinLotes) await drenarLotes(tx, o.nid, o.sid, o.insumo, -o.cantidad);   // lo que sale se descuenta primero del lote que caduca antes
  await tx.ejecutar(
    `INSERT INTO inv_existencias (insumo_id, sucursal_id, negocio_id, cantidad) VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE cantidad = cantidad + VALUES(cantidad)`,
    [o.insumo, o.sid, o.nid, o.cantidad],
  );
  await tx.ejecutar(
    'INSERT INTO inv_movimientos (negocio_id, sucursal_id, insumo_id, tipo, cantidad, costo, motivo, nota, ref_id, usuario_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [o.nid, o.sid, o.insumo, o.tipo, o.cantidad, o.costo, o.motivo ?? null, o.nota ?? null, o.ref ?? null, o.usuario],
  );
}

/** 'AAAA-MM-DD' válida o null si viene vacía. */
function fechaOpcional(v: unknown, etiqueta: string): string | null {
  const t = String(v ?? '').trim();
  if (t === '') return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t) || Number.isNaN(Date.parse(t))) throw fallo(`${etiqueta}: escribe una fecha válida.`);
  return t;
}
/** Crea el lote de una entrada: con la fecha capturada o, si no hay, hoy + la vida útil del insumo (si la tiene). */
export async function lotePorCompra(tx: Tx, nid: number, sid: number, insumo: number, cantidad: number, costo: number, caduca: string | null, compra: number | null): Promise<void> {
  let fecha = caduca;
  const ins = (await tx.filas('SELECT vida_util, vida_abierto, paquete, envases FROM inv_insumos WHERE id = ?', [insumo]))[0];
  if (!fecha && ins?.['vida_util'] !== null && ins?.['vida_util'] !== undefined) fecha = fechaMasDias(Number(ins['vida_util']));
  // Con envase y vida «una vez abierto» el lote se reparte envase por envase: cada uno se abre (y empieza a contar) por separado
  const paquete = Number(ins?.['paquete'] ?? 0);
  if (Number(ins?.['envases'] ?? 0) === 1 && (await envasesEstado(nid)).activo && Number(ins?.['vida_abierto'] ?? 0) > 0 && paquete > 0 && cantidad / paquete <= 300) {
    let resta = cantidad;
    while (resta > 1e-9) { const parte = Math.min(paquete, resta); await nuevoLote(tx, { nid, sid, insumo, cantidad: Math.round(parte * 1000) / 1000, costo, caduca: fecha, compra }); resta -= parte; }
    return;
  }
  await nuevoLote(tx, { nid, sid, insumo, cantidad, costo, caduca: fecha, compra });
}

export async function existenciaActual(tx: Tx, insumo: number, sid: number): Promise<number> {
  const r = await tx.filas('SELECT cantidad FROM inv_existencias WHERE insumo_id = ? AND sucursal_id = ? FOR UPDATE', [insumo, sid]);
  return r[0] ? Number(r[0]['cantidad']) : 0;
}

/** Categorías de insumos en orden alfabético; adopta las que ya estaban escritas en algún insumo. */
export const CATEGORIA_DEFECTO = 'Otros';

async function listarCategorias(nid: number): Promise<string[]> {
  await ejecutar('INSERT IGNORE INTO inv_categorias (negocio_id, nombre) VALUES (?, ?)', [nid, CATEGORIA_DEFECTO]);
  await ejecutar("UPDATE inv_insumos SET categoria = ? WHERE negocio_id = ? AND (categoria IS NULL OR categoria = '')", [CATEGORIA_DEFECTO, nid]);
  await ejecutar(
    `INSERT IGNORE INTO inv_categorias (negocio_id, nombre) SELECT DISTINCT ?, categoria FROM inv_insumos WHERE negocio_id = ? AND categoria IS NOT NULL AND categoria <> ''`,
    [nid, nid],
  );
  return (await filas('SELECT nombre FROM inv_categorias WHERE negocio_id = ? ORDER BY (nombre = ?), nombre', [nid, CATEGORIA_DEFECTO])).map((c) => String(c['nombre']));   // «Otros» siempre al final
}

export async function rutasAdminInventario(app: FastifyInstance): Promise<void> {
  /** Sesión de gestión + módulo encendido. Devuelve el usuario, la empresa y una función para validar sucursales. */
  const entrada = async (req: FastifyRequest, exigirActivo = true) => {
    const yo = await requerirGestion(req);
    const nid = req.negocio.id;
    const activo = (await ajuste(nid, 'inventario_activo')) === '1';
    const recetas = activo && (await ajuste(nid, 'inventario_recetas')) === '1';
    if (exigirActivo && !activo) throw new ErrorHttp(403, 'modulo_apagado', 'El inventario no está activado para esta empresa.');
    /** Sucursal de trabajo: la pedida (dueño) o la propia (gerente); debe existir en esta empresa. */
    const sucursal = async (pedida: unknown): Promise<number> => {
      const id = yo.alcance ?? entero(pedida);
      const s = await fila('SELECT id FROM sucursales WHERE id = ? AND negocio_id = ?', [id, nid]);
      if (!s) throw new ErrorHttp(404, 'validacion', 'Esa sucursal no existe.');
      return id;
    };
    /** Una o varias sucursales separadas por coma (solo para ver existencias y caducidad); un gerente siempre trabaja con la suya. */
    const sucursalesDe = async (pedidas: unknown): Promise<number[]> => {
      if (yo.alcance !== null) return [await sucursal(pedidas)];
      const ids = [...new Set(String(pedidas ?? '').split(',').map((x) => entero(x.trim())).filter((x) => x > 0))];
      if (ids.length === 0) return [await sucursal(pedidas)];
      if (ids.length > 50) throw fallo('Demasiadas sucursales.');
      for (const id of ids) await sucursal(id);
      return ids;
    };
    const soloDueno = (): void => {
      if (yo.alcance !== null) throw new ErrorHttp(403, 'sin_permiso', 'Solo el administrador de la empresa puede cambiar el catálogo de inventario.');
    };
    return { yo, nid, activo, recetas, sucursal, sucursalesDe, soloDueno };
  };

  app.get('/admin/inventario/estado', async (req) => {
    const { activo, recetas, nid } = await entrada(req, false);
    return { ok: true, activo, recetas, mermas_on: activo && (await ajuste(nid, 'inv_mermas')) === '1', recetas_on: recetas && (await recetasActivasDe(nid)), catalogo_unidades: CATALOGO, unidades_propias: activo ? await unidadesPropiasDe(nid) : [] };
  });

  /** Insumos que se parecen (para revisar duplicados y combinarlos). Solo el administrador de la empresa. */
  app.get('/admin/inventario/duplicados', async (req) => {
    const { nid, soloDueno } = await entrada(req);
    soloDueno();
    const rel = String((req.query as Record<string, unknown>)['relacionados'] ?? '') === '1';
    return { ok: true, grupos: await gruposSimilares(nid, rel) };
  });

  /** Lotes con caducidad: lo vencido, lo que caduca pronto (días de aviso de la empresa) y qué platillos lo usan para impulsarlos. */
  // Diferencias de conteo (lo real contra lo que decía el sistema) por insumo y motivo, y qué tanto pesan frente a lo que se vendió.
  app.get('/admin/inventario/diferencias', async (req) => {
    const { nid, sucursal } = await entrada(req);
    const q = req.query as Record<string, unknown>;
    const sid = await sucursal(q['sucursal']);
    const dias = Math.min(365, Math.max(1, Math.round(Number(q['dias'])) || 30));
    const r = await filas(
      `SELECT i.id, i.nombre, i.unidad,
              SUM(CASE WHEN m.tipo = 'conteo' THEN m.cantidad ELSE 0 END) AS dif,
              SUM(CASE WHEN m.tipo = 'conteo' THEN m.cantidad * m.costo ELSE 0 END) AS valor,
              SUM(CASE WHEN m.tipo = 'consumo' THEN -m.cantidad ELSE 0 END) AS vendido,
              GROUP_CONCAT(DISTINCT CASE WHEN m.tipo = 'conteo' THEN m.motivo END) AS motivos
         FROM inv_movimientos m JOIN inv_insumos i ON i.id = m.insumo_id
        WHERE m.negocio_id = ? AND m.sucursal_id = ? AND m.creado_en >= NOW() - INTERVAL ? DAY AND m.tipo IN ('conteo', 'consumo')
        GROUP BY i.id, i.nombre, i.unidad HAVING SUM(CASE WHEN m.tipo = 'conteo' THEN m.cantidad ELSE 0 END) <> 0 ORDER BY ABS(SUM(CASE WHEN m.tipo = 'conteo' THEN m.cantidad * m.costo ELSE 0 END)) DESC LIMIT 100`,
      [nid, sid, dias],
    );
    return {
      ok: true, dias,
      diferencias: r.map((x) => ({
        insumo_id: Number(x['id']), insumo: x['nombre'], unidad: x['unidad'], diferencia: redondo(Number(x['dif']), 3), valor: redondo(Number(x['valor']), 2), vendido: redondo(Number(x['vendido']), 3),
        pct: Number(x['vendido']) > 0 ? redondo((Number(x['dif']) / Number(x['vendido'])) * 100, 1) : null,
        motivos: String(x['motivos'] ?? '').split(',').filter(Boolean).map((m) => MOTIVOS_CONTEO[m] ?? m),
      })),
      valor_total: redondo(r.reduce((a, x) => a + Number(x['valor']), 0), 2),
    };
  });

  app.get('/admin/inventario/caducidad', async (req) => {
    const { nid, sucursal, yo } = await entrada(req);
    const q = req.query as Record<string, unknown>;
    const sid = await sucursal(q['sucursal']);
    const dias = await diasAvisoDe(nid);
    void yo;
    const lotes = await lotesUrgentes(nid, sid, dias);
    return { ok: true, dias_aviso: dias, lotes };
  });

  /** «Por usar primero»: lo vencido y lo que caduca pronto (abierto o no) de una sucursal, o de todas agrupado por sucursal (solo el administrador de la empresa). */
  app.get('/admin/inventario/urgentes', async (req) => {
    const { nid, sucursalesDe } = await entrada(req);
    const q = req.query as Record<string, unknown>;
    const dias = await diasAvisoDe(nid);
    const sids = await sucursalesDe(q['sucursal']);
    const nombres = new Map((await filas('SELECT id, nombre FROM sucursales WHERE negocio_id = ?', [nid])).map((x) => [Number(x['id']), String(x['nombre'])]));
    const grupos = [];
    for (const sid of sids) grupos.push({ sucursal_id: sid, sucursal: sids.length > 1 ? nombres.get(sid) ?? null : null, lotes: await lotesUrgentes(nid, sid, dias) });
    return { ok: true, dias_aviso: dias, grupos };
  });

  app.get('/admin/inventario/movimientos', async (req) => {
    const { nid, sucursal } = await entrada(req);
    const q = req.query as Record<string, unknown>;
    const sid = await sucursal(q['sucursal']);
    const insumo = entero(q['insumo']);
    const r = await filas(
      `SELECT m.id, m.tipo, m.cantidad, m.costo, m.motivo, m.nota, m.creado_en, i.nombre AS insumo, i.unidad, u.nombre AS usuario
         FROM inv_movimientos m
         JOIN inv_insumos i ON i.id = m.insumo_id
         LEFT JOIN usuarios u ON u.id = m.usuario_id
        WHERE m.negocio_id = ? AND m.sucursal_id = ?${insumo > 0 ? ' AND m.insumo_id = ?' : ''}
        ORDER BY m.id DESC LIMIT 100`,
      insumo > 0 ? [nid, sid, insumo] : [nid, sid],
    );
    return {
      ok: true,
      movimientos: r.map((m) => ({ id: Number(m['id']), tipo: m['tipo'], cantidad: Number(m['cantidad']), costo: Number(m['costo']), motivo: m['motivo'], motivo_texto: MOTIVOS_MERMA[String(m['motivo'])] ?? null, nota: m['nota'], fecha: m['creado_en'], insumo: m['insumo'], unidad: m['unidad'], usuario: m['usuario'] ?? null })),
    };
  });

  app.route({
    method: ['GET', 'POST'],
    url: '/admin/inventario',
    handler: async (req, reply) => {
      const { yo, nid, activo, recetas, sucursal, sucursalesDe, soloDueno } = await entrada(req, req.method === 'POST');

      if (req.method === 'GET') {
        if (!activo) return { ok: true, activo: false, recetas: false };
        const sids = await sucursalesDe((req.query as Record<string, unknown>)['sucursal']);
        const sid = sids[0]!;
        const ph = sids.map(() => '?').join(',');
        const insumos = await filas(
          `SELECT i.id, i.nombre, i.categoria, i.unidad, i.costo, i.minimo, i.proveedor_id, i.activo, i.sucursal_id, i.estandar, i.factor_estandar, i.vida_util, i.preparacion, i.rendimiento, i.rend_aprox, i.vida_abierto, i.paquete, i.pieza_gramos, i.sku, i.ubicacion, i.temp_ini, i.temp_fin, i.control, i.merma_pct, i.envases, i.densidad, i.equiv,
                  (SELECT MIN(l.caduca) FROM inv_lotes l WHERE l.insumo_id = i.id AND l.sucursal_id IN (${ph}) AND l.cantidad > 0) AS proxima,
                  su.nombre AS sucursal_nombre, COALESCE((SELECT SUM(e.cantidad) FROM inv_existencias e WHERE e.insumo_id = i.id AND e.sucursal_id IN (${ph})), 0) AS existencia,
                  (SELECT COUNT(*) FROM inv_insumo_off o WHERE o.insumo_id = i.id AND o.sucursal_id IN (${ph})) >= ${sids.length} AS deshabilitado
             FROM inv_insumos i
             LEFT JOIN sucursales su ON su.id = i.sucursal_id
            WHERE i.negocio_id = ? AND i.activo = 1${yo.alcance === null ? '' : ' AND (i.sucursal_id IS NULL OR i.sucursal_id = ?)'}
            ORDER BY i.categoria IS NULL, i.categoria, i.nombre`,
          yo.alcance === null ? [...sids, ...sids, ...sids, nid] : [...sids, ...sids, ...sids, nid, yo.alcance],
        );
        const proveedores = await filas('SELECT id, nombre, contacto, telefono, correo, dias_entrega, minimo_compra, notas FROM inv_proveedores WHERE negocio_id = ? AND activo = 1 ORDER BY nombre', [nid]);
        const compras = await filas(
          `SELECT c.id, c.estado, c.referencia, c.nota, c.total, c.creado_en, c.recibida_en, c.proveedor_id, c.flete, c.descuento, c.iva_pct, c.canal, c.enviada_en, c.confirmada_en, c.llegada_estimada, p.nombre AS proveedor
             FROM inv_compras c LEFT JOIN inv_proveedores p ON p.id = c.proveedor_id
            WHERE c.negocio_id = ? AND c.sucursal_id = ? ORDER BY c.id DESC LIMIT 400`,
          [nid, sid],
        );
        const itemsCompra = compras.length
          ? await filas(`SELECT compra_id, insumo_id, cantidad, costo, costo_real, caduca FROM inv_compra_items WHERE compra_id IN (${compras.map(() => '?').join(',')}) ORDER BY id`, compras.map((c) => Number(c['id'])))
          : [];
        const eventosCompra = compras.length
          ? await filas(`SELECT compra_id, tipo, detalle, creado_en FROM inv_compra_eventos WHERE compra_id IN (${compras.map(() => '?').join(',')}) ORDER BY id`, compras.map((c) => Number(c['id'])))
          : [];
        // Lo que cada proveedor te ha vendido: último precio, cambio frente al anterior y cuánto se le compró en 30 días
        const histPrecios = await filas(
          `SELECT c.proveedor_id, i.insumo_id, COALESCE(i.costo_real, i.costo) AS precio, c.creado_en, c.id AS compra_id, c.total
             FROM inv_compra_items i JOIN inv_compras c ON c.id = i.compra_id
            WHERE c.negocio_id = ? AND c.estado = 'recibida' AND c.proveedor_id IS NOT NULL ORDER BY c.id DESC LIMIT 3000`,
          [nid],
        );
        const precios = new Map<string, { proveedor_id: number; insumo_id: number; ultimo: number; anterior: number | null; fecha: unknown }>();
        const gasto = new Map<number, { compras: Set<number>; gastado: number }>();
        const hace30 = Date.now() - 30 * 86400000;
        const vistas = new Set<number>();
        for (const h of histPrecios) {
          const pv = Number(h['proveedor_id']); const ins = Number(h['insumo_id']); const k = pv + ':' + ins;
          const e = precios.get(k);
          if (!e) precios.set(k, { proveedor_id: pv, insumo_id: ins, ultimo: Number(h['precio']), anterior: null, fecha: h['creado_en'] });
          else if (e.anterior === null) e.anterior = Number(h['precio']);
          const g = gasto.get(pv) ?? { compras: new Set<number>(), gastado: 0 }; gasto.set(pv, g);
          g.compras.add(Number(h['compra_id']));
          if (!vistas.has(Number(h['compra_id'])) && new Date(String(h['creado_en'])).getTime() >= hace30) g.gastado += Number(h['total']);
          vistas.add(Number(h['compra_id']));
        }
        const mermas = await filas(
          `SELECT COALESCE(motivo, 'otro') AS motivo, SUM(-cantidad * costo) AS valor, COUNT(*) AS n
             FROM inv_movimientos WHERE negocio_id = ? AND sucursal_id = ? AND tipo = 'merma' AND creado_en >= (NOW() - INTERVAL 30 DAY)
            GROUP BY motivo ORDER BY valor DESC`,
          [nid, sid],
        );
        const porSuc = new Map<number, Record<string, number>>();
        if (sids.length > 1) for (const e of await filas(`SELECT insumo_id, sucursal_id, SUM(cantidad) AS c FROM inv_existencias WHERE sucursal_id IN (${ph}) GROUP BY insumo_id, sucursal_id`, sids)) porSuc.set(Number(e['insumo_id']), { ...(porSuc.get(Number(e['insumo_id'])) ?? {}), [String(e['sucursal_id'])]: Number(e['c']) });
        const pres = new Map<number, { id: number; nombre: string; factor: number; detalle: string | null; precio: number | null; proveedor_id: number | null; marca: string | null; sku: string | null; util_pct: number | null }[]>();
        for (const p of await filas('SELECT id, insumo_id, nombre, factor, detalle, precio, proveedor_id, marca, sku, util_pct FROM inv_presentaciones WHERE negocio_id = ? ORDER BY id', [nid])) {
          const k = Number(p['insumo_id']);
          pres.set(k, [...(pres.get(k) ?? []), { id: Number(p['id']), nombre: String(p['nombre']), factor: Number(p['factor']), detalle: (p['detalle'] as string | null) ?? null, precio: p['precio'] === null ? null : Number(p['precio']), proveedor_id: p['proveedor_id'] === null ? null : Number(p['proveedor_id']), marca: (p['marca'] as string | null) ?? null, sku: (p['sku'] as string | null) ?? null, util_pct: p['util_pct'] === null ? null : Number(p['util_pct']) }]);
        }
        const todos = insumos.map((i) => {
          const existencia = Number(i['existencia']);
          const minimo = Number(i['minimo']);
          const origen = i['sucursal_id'] === null ? null : Number(i['sucursal_id']);
          const ti = i['temp_ini'] === null ? null : Number(i['temp_ini']); const tf = i['temp_fin'] === null ? null : Number(i['temp_fin']);
          return { sku: (i['sku'] as string | null) ?? null, ubicacion: (i['ubicacion'] as string | null) ?? null, temp_ini: ti, temp_fin: tf, fuera_temporada: fueraDeTemporada(ti, tf), control: String(i['control']), merma_pct: Number(i['merma_pct']), envases: Number(i['envases']) === 1, densidad: i['densidad'] === null ? null : Number(i['densidad']), equiv: leerEquiv(i['equiv']), sucursal_id: origen, sucursal: (i['sucursal_nombre'] as string | null) ?? null, deshabilitado: Number(i['deshabilitado']) === 1, propio: yo.alcance === null || origen === yo.alcance, estandar: (i['estandar'] as string | null) ?? String(i['unidad']), factor_estandar: Number(i['factor_estandar']), vida_util: i['vida_util'] === null ? null : Number(i['vida_util']), vida_abierto: i['vida_abierto'] === null ? null : Number(i['vida_abierto']), paquete: i['paquete'] === null ? null : Number(i['paquete']), pieza_gramos: i['pieza_gramos'] === null ? null : Number(i['pieza_gramos']), preparacion: Number(i['preparacion']) === 1, rendimiento: i['rendimiento'] === null ? null : Number(i['rendimiento']), rend_aprox: Number(i['rend_aprox']) === 1, proxima_caducidad: i['proxima'] === null ? null : String(i['proxima']).slice(0, 10), id: Number(i['id']), presentaciones: pres.get(Number(i['id'])) ?? [], nombre: i['nombre'], categoria: i['categoria'] ?? null, unidad: i['unidad'], costo: Number(i['costo']), minimo, proveedor_id: i['proveedor_id'] === null ? null : Number(i['proveedor_id']), existencia, por_sucursal: sids.length > 1 ? porSuc.get(Number(i['id'])) ?? {} : null, bajo: minimo > 0 && existencia <= minimo * sids.length };
        });
        // Catálogo = todo lo que esta persona gestiona; lista de trabajo = lo habilitado y propio de la sucursal (generales + los de esa sucursal).
        const lista = todos.filter((i) => !i.deshabilitado && (i.sucursal_id === null || sids.includes(i.sucursal_id)));
        return {
          ok: true,
          activo: true,
          recetas,
          puede_editar_catalogo: yo.alcance === null,
          motivos_merma: Object.entries(MOTIVOS_MERMA).map(([id, nombre]) => ({ id, nombre })),
          motivos_conteo: Object.entries(MOTIVOS_CONTEO).map(([id, nombre]) => ({ id, nombre })),
          ubicaciones: (await filas('SELECT nombre FROM inv_ubicaciones WHERE negocio_id = ? ORDER BY nombre', [nid])).map((u) => String(u['nombre'])),
          costeo: (await ajuste(nid, 'inv_costeo')) === 'ultimo' ? 'ultimo' : 'promedio',
          envases_estado: await envasesEstado(nid),
          unidades: UNIDADES,
          categorias: await listarCategorias(nid),
          unidades_propias: (await filas('SELECT nombre FROM inv_unidades WHERE negocio_id = ? ORDER BY nombre', [nid])).map((u) => String(u['nombre'])),
          puede_crear_insumos: true,
          insumos: lista,
          catalogo: todos.filter((i) => i.sucursal_id === null || sids.includes(i.sucursal_id) || yo.alcance === null),
          proveedores: proveedores.map((p) => ({ id: Number(p['id']), nombre: p['nombre'], contacto: p['contacto'], telefono: p['telefono'], correo: p['correo'], dias_entrega: Number(p['dias_entrega']), minimo_compra: Number(p['minimo_compra']), notas: p['notas'] })),
          compras: compras.map((c) => ({ id: Number(c['id']), estado: c['estado'], referencia: c['referencia'], nota: c['nota'], total: Number(c['total']), fecha: c['creado_en'], recibida: c['recibida_en'], proveedor: c['proveedor'] ?? null, proveedor_id: c['proveedor_id'] === null ? null : Number(c['proveedor_id']), flete: Number(c['flete'] ?? 0), descuento: Number(c['descuento'] ?? 0), iva_pct: Number(c['iva_pct'] ?? 0), canal: c['canal'] ?? null, enviada: c['enviada_en'] ?? null, confirmada: c['confirmada_en'] ?? null, llegada_estimada: c['llegada_estimada'] === null || c['llegada_estimada'] === undefined ? null : String(c['llegada_estimada']).slice(0, 10), eventos: eventosCompra.filter((e) => Number(e['compra_id']) === Number(c['id'])).map((e) => ({ tipo: e['tipo'], detalle: e['detalle'] ?? null, fecha: e['creado_en'] })), items: itemsCompra.filter((x) => Number(x['compra_id']) === Number(c['id'])).map((x) => ({ insumo_id: Number(x['insumo_id']), cantidad: Number(x['cantidad']), costo: Number(x['costo']), costo_real: x['costo_real'] === null ? null : Number(x['costo_real']), caduca: x['caduca'] === null ? null : String(x['caduca']).slice(0, 10) })) })),
          avisos: (await filas(`SELECT a.insumo_id, a.sucursal_id, a.nivel, a.creado_en, a.motivo, u.nombre AS por FROM inv_avisos a LEFT JOIN usuarios u ON u.id = a.usuario_id WHERE a.negocio_id = ? AND a.estado = 'abierto'${yo.alcance !== null ? ' AND a.sucursal_id = ?' : ''} ORDER BY a.creado_en DESC`, yo.alcance !== null ? [nid, yo.alcance] : [nid])).map((a) => ({ insumo_id: Number(a['insumo_id']), sucursal_id: Number(a['sucursal_id']), nivel: String(a['nivel']), fecha: a['creado_en'], por: a['por'] ?? null, motivo: a['motivo'] ?? null })),
          proveedor_precios: [...precios.values()].map((e) => ({ ...e, fecha: e.fecha })),
          proveedor_gasto: [...gasto.entries()].map(([id, g]) => ({ proveedor_id: id, compras: g.compras.size, gastado_30d: redondo(g.gastado, 2) })),
          resumen: {
            valor_inventario: redondo(lista.reduce((a, i) => a + Math.max(i.existencia, 0) * i.costo, 0), 2),
            bajo_minimo: lista.filter((i) => i.bajo).length,
            mermas_30d: redondo(mermas.reduce((a, m) => a + Number(m['valor'] ?? 0), 0), 2),
            mermas_por_motivo: mermas.map((m) => ({ motivo: m['motivo'], nombre: MOTIVOS_MERMA[String(m['motivo'])] ?? String(m['motivo']), valor: redondo(Number(m['valor'] ?? 0), 2), veces: Number(m['n']) })),
          },
        };
      }

      exigirMetodo(req, 'POST');
      const d = cuerpoJson(req);
      const accion = String(d['accion'] ?? '');

      /** El insumo debe ser de esta empresa. */
      const insumoPropio = async (id: number) => {
        const i = await fila('SELECT id, nombre, unidad, costo, sucursal_id FROM inv_insumos WHERE id = ? AND negocio_id = ? AND activo = 1', [id, nid]);
        if (!i) throw new ErrorHttp(404, 'validacion', 'Ese insumo no existe.');
        return i;
      };
      /** El administrador cambia cualquiera; un gerente solo los que su sucursal agregó (los generales solo se deshabilitan). */
      const insumoMio = async (id: number) => {
        const i = await insumoPropio(id);
        if (yo.alcance !== null && Number(i['sucursal_id'] ?? 0) !== yo.alcance) throw new ErrorHttp(403, 'sin_permiso', 'Ese insumo es general: solo puedes deshabilitarlo en tu sucursal. Lo edita el administrador.');
        return i;
      };
      const proveedorOpcional = async (v: unknown): Promise<number | null> => {
        const id = entero(v);
        if (id <= 0) return null;
        const p = await fila('SELECT id FROM inv_proveedores WHERE id = ? AND negocio_id = ? AND activo = 1', [id, nid]);
        if (!p) throw new ErrorHttp(404, 'validacion', 'Ese proveedor no existe.');
        return id;
      };

      /** Alcance de un insumo NUEVO: el gerente solo crea para su sucursal; el dueño elige general (null) o una sucursal. */
      const alcanceNuevo = async (v: unknown): Promise<number | null> => {
        if (yo.alcance !== null) return yo.alcance;
        const id = entero(v);
        if (id <= 0) return null;
        if (!(await fila('SELECT id FROM sucursales WHERE id = ? AND negocio_id = ?', [id, nid]))) throw new ErrorHttp(404, 'validacion', 'Esa sucursal no existe.');
        return id;
      };

      switch (accion) {
        case 'insumo_similares': {
          // Antes de crear: ¿ya hay uno parecido? (lo usa la pantalla para avisar)
          return { ok: true, similares: await similaresA(nid, String(d['nombre'] ?? '')) };
        }
        case 'insumo_combinar': {
          soloDueno();
          const r = await combinarInsumos(nid, entero(d['destino_id']), entero(d['origen_id']));
          return { ok: true, principal: r.nombre };
        }
        /* ---------------- Catálogo de insumos ---------------- */
        case 'insumo_crear':
        case 'insumo_editar': {
          const nombre = texto(d['nombre'], 'El nombre', 80, true) as string;
          const unidad = String(d['unidad'] ?? 'pza').trim();
          if (!UNIDADES.includes(unidad)) {
            // Unidad propia: texto corto (letras, números, espacios); se registra para ofrecerla en adelante.
            const nombreU = unidad.trim();
            if (!/^[\p{L}\p{N} .\/-]{1,20}$/u.test(nombreU)) throw fallo('La unidad nueva puede llevar letras y números (máximo 20 caracteres).');
            if (UNIDADES.some((u) => u === nombreU.toLowerCase())) throw fallo('Esa unidad ya existe en la lista.');
            await ejecutar('INSERT IGNORE INTO inv_unidades (negocio_id, nombre) VALUES (?, ?)', [nid, nombreU]);
          }
          const costo = redondo(numero(d['costo'] ?? 0, 'El costo'), 4);
          const minimo = redondo(numero(d['minimo'] ?? 0, 'El mínimo'), 3);
          const categoria = texto(d['categoria'], 'La categoría', 40) || CATEGORIA_DEFECTO;
          if (categoria !== CATEGORIA_DEFECTO && yo.alcance !== null && !(await fila('SELECT 1 AS x FROM inv_categorias WHERE negocio_id = ? AND nombre = ?', [nid, categoria]))) throw fallo('Elige una de las categorías existentes; el administrador crea las nuevas.');
          await ejecutar('INSERT IGNORE INTO inv_categorias (negocio_id, nombre) VALUES (?, ?)', [nid, categoria]);
          const prov = await proveedorOpcional(d['proveedor_id']);
          const vidaTxt = String(d['vida_util'] ?? '').trim();
          const vida = vidaTxt === '' ? null : Math.round(numero(vidaTxt, 'La vida útil', { min: 1, max: 3650, permitirCero: false }));
          const opcNum = (v: unknown, et: string, ent = false): number | null => { const t = String(v ?? '').trim(); if (t === '') return null; const n = numero(t, et, { min: 0, max: ent ? 3650 : 99_999_999, permitirCero: false }); return ent ? Math.round(n) : redondo(n, 3); };
          const vidaAb = opcNum(d['vida_abierto'], 'Los días de vida una vez abierto', true);
          const paquete = opcNum(d['paquete'], 'El contenido del envase');
          const piezaG = opcNum(d['pieza_gramos'], 'El peso por pieza');
          const sku = texto(d['sku'], 'El SKU', 40);
          const ubicacion = texto(d['ubicacion'], 'La ubicación', 40);
          if (ubicacion) await ejecutar('INSERT IGNORE INTO inv_ubicaciones (negocio_id, nombre) VALUES (?, ?)', [nid, ubicacion]);
          const mes = (v: unknown): number | null => { const t = String(v ?? '').trim(); return t === '' ? null : Math.min(12, Math.max(1, Math.round(Number(t)) || 1)); };
          const tIni = mes(d['temp_ini']); const tFin = mes(d['temp_fin']);
          if ((tIni === null) !== (tFin === null)) throw fallo('La temporada necesita mes de inicio y mes de fin (o déjala vacía si es todo el año).');
          const densidad = opcNum(d['densidad'], 'La densidad');
          if (densidad !== null && densidad > 50) throw fallo('La densidad (g por ml) debe ser menor a 50.');
          const equiv = equivDe(d['equiv']);
          const envases = d['envases'] === true || d['envases'] === 1 || d['envases'] === '1' ? 1 : 0;
          const control = CONTROLES.includes(String(d['control'])) ? String(d['control']) : 'exacto';
          const mermaPct = Math.min(90, Math.max(0, redondo(Number(String(d['merma_pct'] ?? '0').trim() || 0) || 0, 2)));
          const esPrep = d['preparacion'] === true || d['preparacion'] === 1 || d['preparacion'] === '1';
          const rendTxt = String(d['rendimiento'] ?? '').trim();
          const rend = esPrep && rendTxt !== '' ? redondo(numero(rendTxt, 'El rendimiento', { permitirCero: false }), 3) : null;
          if (esPrep && rend === null) throw fallo('Escribe cuánto rinde una preparación completa (ej. 2 L de salsa).');
          try {
            if (accion === 'insumo_crear') {
              const [est, fe] = estandarDe(unidad);
              const r = await ejecutar('INSERT INTO inv_insumos (negocio_id, nombre, categoria, unidad, costo, minimo, proveedor_id, sucursal_id, creado_por, estandar, factor_estandar, vida_util, preparacion, rendimiento, vida_abierto, paquete, pieza_gramos, sku, ubicacion, temp_ini, temp_fin, control, merma_pct, envases, densidad, equiv, rend_aprox) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [nid, nombre, categoria, unidad, costo, minimo, prov, await alcanceNuevo(d['sucursal_id']), yo.id, est, fe, vida, esPrep ? 1 : 0, rend, vidaAb, paquete, piezaG, sku, ubicacion, tIni, tFin, control, mermaPct, envases, densidad, equiv, esPrep && d['rend_aprox'] ? 1 : 0]);
              reply.code(201);
              anotar(req, `Creó el insumo ${nombre}`, { area: 'Inventario', tipo: 'creo', afecta: [nombre] });
              return { ok: true, id: r.insertId };
            }
            const id = entero(d['id']);
            const previo = await insumoMio(id);
            const antes = String(previo['unidad']);
            let k = 1;   // cuántas unidades nuevas vale una unidad vieja (ej. kg → g: 1000)
            if (antes !== unidad) {
              const a = FACTOR[antes]; const b = FACTOR[unidad];
              if (!a || !b || a[0] !== b[0]) throw fallo(`No se puede pasar de ${antes} a ${unidad} porque no son del mismo tipo (peso, volumen o conteo). Crea un insumo nuevo con esa unidad.`);
              k = a[1] / b[1];
            }
            await transaccion(async (tx) => {
              await tx.ejecutar('UPDATE inv_insumos SET nombre = ?, categoria = ?, unidad = ?, costo = ?, minimo = ?, proveedor_id = ?, estandar = ?, factor_estandar = ?, vida_util = ?, preparacion = ?, rendimiento = ?, vida_abierto = ?, paquete = ?, pieza_gramos = ?, sku = ?, ubicacion = ?, temp_ini = ?, temp_fin = ?, control = ?, merma_pct = ?, envases = ?, densidad = ?, equiv = ?, rend_aprox = ? WHERE id = ? AND negocio_id = ?', [nombre, categoria, unidad, costo, minimo, prov, ...estandarDe(unidad), vida, esPrep ? 1 : 0, rend, vidaAb, paquete, piezaG, sku, ubicacion, tIni, tFin, control, mermaPct, envases, densidad, equiv, esPrep && d['rend_aprox'] ? 1 : 0, id, nid]);   // costo y mínimo llegan ya en la unidad nueva (la pantalla los convierte)
              if (k !== 1) {
                // Todo lo ya guardado de este insumo se convierte a la unidad nueva: existencias, historial, compras y recetas.
                await tx.ejecutar('UPDATE inv_existencias SET cantidad = cantidad * ? WHERE insumo_id = ?', [k, id]);
                await tx.ejecutar('UPDATE inv_movimientos SET cantidad = cantidad * ?, costo = costo / ? WHERE insumo_id = ?', [k, k, id]);
                await tx.ejecutar('UPDATE inv_compra_items SET cantidad = cantidad * ?, costo = costo / ? WHERE insumo_id = ?', [k, k, id]);
                await tx.ejecutar('UPDATE inv_recetas SET cantidad = cantidad * ? WHERE insumo_id = ? AND unidad IS NULL', [k, id]);   // las líneas con unidad propia no cambian
                await tx.ejecutar('UPDATE inv_receta_extras SET cantidad = cantidad * ? WHERE insumo_id = ? AND unidad IS NULL', [k, id]);
                await tx.ejecutar('UPDATE inv_receta_sucursal SET cantidad = cantidad * ? WHERE insumo_id = ? AND unidad IS NULL', [k, id]);
                await tx.ejecutar('UPDATE inv_prep_lineas SET cantidad = cantidad * ? WHERE insumo_id = ? AND unidad IS NULL', [k, id]);
                await tx.ejecutar('UPDATE inv_lotes SET cantidad = cantidad * ?, cantidad_inicial = cantidad_inicial * ?, costo = costo / ? WHERE insumo_id = ?', [k, k, k, id]);
                await tx.ejecutar('UPDATE inv_insumos SET rendimiento = rendimiento * ?, paquete = paquete * ? WHERE id = ?', [k, k, id]);
                await tx.ejecutar('UPDATE inv_presentaciones SET factor = factor * ? WHERE insumo_id = ?', [k, id]);
              }
            });
            const provNom = async (pid: unknown): Promise<string> => (pid === null || pid === undefined ? 'Sin proveedor' : String((await fila('SELECT nombre FROM inv_proveedores WHERE id = ? AND negocio_id = ?', [pid, nid]))?.['nombre'] ?? '—'));
            anotar(req, `Editó el insumo ${nombre}`, { area: 'Inventario', tipo: 'cambio', afecta: [nombre], cambios: [
              ['Nombre', previo['nombre'], nombre], ['Categoría', previo['categoria'], categoria], ['Unidad', antes, unidad],
              ['Costo', Number(previo['costo']), costo], ['Mínimo', Number(previo['minimo']), minimo],
              ['Proveedor', await provNom(previo['proveedor_id']), await provNom(prov)],
            ] });
            return { ok: true };
          } catch (e) {
            if (esDuplicado(e)) throw new ErrorHttp(409, 'validacion', 'Ya tienes un insumo con ese nombre.');
            throw e;
          }
        }
        case 'categoria_crear':
        case 'categoria_renombrar':
        case 'categoria_eliminar': {
          // Categorías de insumos (solo el administrador). Eliminar NO borra insumos: pasan a «Otros».
          soloDueno();
          const nombre = texto(d['nombre'], 'El nombre', 40, true) as string;
          if (accion === 'categoria_crear') {
            const r = await ejecutar('INSERT IGNORE INTO inv_categorias (negocio_id, nombre) VALUES (?, ?)', [nid, nombre]);
            if (r.affectedRows === 0) throw new ErrorHttp(409, 'validacion', `Ya existe la categoría “${nombre}”.`);
            reply.code(201);
            return { ok: true };
          }
          await listarCategorias(nid);
          const actual = String(d['actual'] ?? d['nombre'] ?? '').trim();
          if (!(await fila('SELECT 1 AS x FROM inv_categorias WHERE negocio_id = ? AND nombre = ?', [nid, actual]))) throw new ErrorHttp(404, 'validacion', 'Esa categoría ya no existe.');
          if (actual.toLowerCase() === CATEGORIA_DEFECTO.toLowerCase()) throw new ErrorHttp(409, 'validacion', `La categoría «${CATEGORIA_DEFECTO}» es la de respaldo: no se puede borrar ni renombrar.`);
          if (accion === 'categoria_eliminar') {
            await transaccion(async (tx) => {
              await tx.ejecutar('UPDATE inv_insumos SET categoria = ? WHERE negocio_id = ? AND categoria = ?', [CATEGORIA_DEFECTO, nid, actual]);
              await tx.ejecutar('DELETE FROM inv_categorias WHERE negocio_id = ? AND nombre = ?', [nid, actual]);
            });
            return { ok: true };
          }
          if (nombre.toLowerCase() !== actual.toLowerCase() && (await fila('SELECT 1 AS x FROM inv_categorias WHERE negocio_id = ? AND nombre = ?', [nid, nombre]))) throw new ErrorHttp(409, 'validacion', `Ya existe la categoría “${nombre}”.`);
          await transaccion(async (tx) => {
            await tx.ejecutar('UPDATE inv_categorias SET nombre = ? WHERE negocio_id = ? AND nombre = ?', [nombre, nid, actual]);
            await tx.ejecutar('UPDATE inv_insumos SET categoria = ? WHERE negocio_id = ? AND categoria = ?', [nombre, nid, actual]);
          });
          return { ok: true };
        }
        case 'presentaciones_guardar': {
          // Presentaciones de compra de un insumo (caja, costal…): reemplaza la lista completa. `factor` va en unidades madre.
          const id = entero(d['insumo_id']);
          await insumoMio(id);
          const crudas = Array.isArray(d['presentaciones']) ? (d['presentaciones'] as Record<string, unknown>[]).slice(0, 20) : [];
          const lista = await Promise.all(crudas.map(async (p) => ({
            nombre: texto(p['nombre'], 'El nombre de la presentación', 40, true) as string,
            factor: redondo(numero(p['factor'], 'El contenido', { min: 0, permitirCero: false }), 4),
            detalle: texto(p['detalle'], 'El detalle', 80),
            precio: String(p['precio'] ?? '').trim() === '' ? null : redondo(numero(p['precio'], 'El precio'), 2),
            proveedor: await proveedorOpcional(p['proveedor_id']),
            marca: texto(p['marca'], 'La marca', 60),
            sku: texto(p['sku'], 'El SKU', 40),
            util: String(p['util_pct'] ?? '').trim() === '' ? null : Math.min(100, redondo(numero(p['util_pct'], 'El % aprovechable', { min: 1, permitirCero: false }), 2)),
          })));
          await transaccion(async (tx) => {
            await tx.ejecutar('DELETE FROM inv_presentaciones WHERE insumo_id = ? AND negocio_id = ?', [id, nid]);
            for (const p of lista) await tx.ejecutar('INSERT INTO inv_presentaciones (negocio_id, insumo_id, nombre, factor, detalle, precio, proveedor_id, marca, sku, util_pct) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [nid, id, p.nombre, p.factor, p.detalle, p.precio, p.proveedor, p.marca, p.sku, p.util]);
          });
          return { ok: true };
        }
        case 'ubicacion_crear': {
          const nombre = texto(d['nombre'], 'La ubicación', 40, true) as string;
          await ejecutar('INSERT IGNORE INTO inv_ubicaciones (negocio_id, nombre) VALUES (?, ?)', [nid, nombre]);
          return { ok: true, nombre };
        }
        case 'unidad_crear': {
          // Unidad propia que siempre convierte: «1 caja = 400 g». Se guarda en la unidad base de su familia (g, ml o pza).
          const nombreU = String(d['nombre'] ?? '').trim();
          if (!/^[\p{L}\p{N} .\/-]{1,20}$/u.test(nombreU)) throw fallo('El nombre de la unidad puede llevar letras y números (máximo 20 caracteres).');
          if (UNIDADES.some((u) => u === nombreU.toLowerCase())) throw fallo('Esa unidad ya existe en la lista.');
          const aBase = FACTOR[String(d['equivale_unidad'] ?? '')];
          const cuanto = numero(d['equivale_cantidad'], 'La equivalencia');
          if (!aBase) throw fallo('Elige a qué unidad equivale (gramos, mililitros, piezas…).');
          if (!(cuanto > 0)) throw fallo('La equivalencia debe ser mayor a 0.');
          const factor = Math.round(cuanto * aBase[1] * 1e6) / 1e6;
          if ((await unidadesPropiasDe(nid)).some((u) => u.nombre.toLowerCase() === nombreU.toLowerCase())) throw fallo('Ya tienes una unidad con ese nombre.');
          await ejecutar('INSERT INTO inv_unidades (negocio_id, nombre, familia, factor) VALUES (?, ?, ?, ?)', [nid, nombreU, aBase[0], factor]);
          return { ok: true, unidad: { nombre: nombreU, familia: aBase[0], factor } };
        }
        case 'insumo_puentes': {
          // Solo los puentes de conversión de un insumo (peso de una pieza y densidad), sin tocar lo demás.
          const id = entero(d['id']);
          if (!(await fila('SELECT 1 AS x FROM inv_insumos WHERE id = ? AND negocio_id = ?', [id, nid]))) throw new ErrorHttp(404, 'validacion', 'Ese insumo no existe.');
          const opcNum = (v: unknown, et: string): number | null => { const t = String(v ?? '').trim(); return t === '' ? null : redondo(numero(t, et, { min: 0, max: 99_999_999, permitirCero: false }), 3); };
          const piezaG = opcNum(d['pieza_gramos'], 'El peso por pieza'), dens = opcNum(d['densidad'], 'La densidad');
          if (dens !== null && dens > 50) throw fallo('La densidad (g por ml) debe ser menor a 50.');
          await ejecutar('UPDATE inv_insumos SET pieza_gramos = COALESCE(?, pieza_gramos), densidad = COALESCE(?, densidad) WHERE id = ? AND negocio_id = ?', [piezaG, dens, id, nid]);
          return { ok: true };
        }
        case 'envases_guardar': {
          soloDueno();
          await ejecutar("INSERT INTO ajustes (negocio_id, clave, valor) VALUES (?, 'inventario_envases', ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor)", [nid, d['activo'] === true ? '1' : '0']);
          return { ok: true };
        }
        case 'costeo_guardar': {
          soloDueno();
          await ejecutar("INSERT INTO ajustes (negocio_id, clave, valor) VALUES (?, 'inv_costeo', ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor)", [nid, d['costeo'] === 'ultimo' ? 'ultimo' : 'promedio']);
          return { ok: true };
        }
        case 'insumo_toggle': {
          // Habilitar / deshabilitar un insumo en una sucursal (no borra nada).
          const sid = await sucursal(d['sucursal_id']);
          const id = entero(d['id']);
          const i = await insumoPropio(id);
          if (i['sucursal_id'] !== null && Number(i['sucursal_id']) !== sid) throw new ErrorHttp(404, 'validacion', 'Ese insumo no existe en esta sucursal.');
          if (d['habilitado']) await ejecutar('DELETE FROM inv_insumo_off WHERE insumo_id = ? AND sucursal_id = ?', [id, sid]);
          else await ejecutar('INSERT IGNORE INTO inv_insumo_off (insumo_id, sucursal_id) VALUES (?, ?)', [id, sid]);
          anotar(req, `${d['habilitado'] ? 'Habilitó' : 'Deshabilitó'} el insumo ${String(i['nombre'])} en esta sucursal`, { area: 'Inventario', tipo: 'cambio', afecta: [String(i['nombre'])] });
          return { ok: true };
        }
        case 'insumo_archivar': {
          const arch = await insumoMio(entero(d['id']));
          anotar(req, `Archivó el insumo ${String(arch['nombre'])}`, { area: 'Inventario', tipo: 'elimino', afecta: [String(arch['nombre'])] });
          // Se archiva (no se borra) para no perder el historial de movimientos.
          await ejecutar('UPDATE inv_insumos SET activo = 0, nombre = CONCAT(nombre, \' (archivado \', id, \')\') WHERE id = ? AND negocio_id = ?', [entero(d['id']), nid]);
          return { ok: true };
        }

        /* ---------------- Proveedores ---------------- */
        case 'proveedor_crear':
        case 'proveedor_editar': {
          soloDueno();
          const nombre = texto(d['nombre'], 'El nombre', 80, true) as string;
          const campos = [nombre, texto(d['contacto'], 'El contacto', 80), texto(d['telefono'], 'El teléfono', 30), texto(d['correo'], 'El correo', 150), Math.min(Math.max(entero(d['dias_entrega']), 0), 60), redondo(numero(d['minimo_compra'] ?? 0, 'El mínimo de compra'), 2), texto(d['notas'], 'Las notas', 255)];
          try {
            if (accion === 'proveedor_crear') {
              const r = await ejecutar('INSERT INTO inv_proveedores (negocio_id, nombre, contacto, telefono, correo, dias_entrega, minimo_compra, notas) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [nid, ...campos]);
              reply.code(201);
              anotar(req, `Creó el proveedor ${nombre}`, { area: 'Inventario', tipo: 'creo', afecta: [nombre] });
              return { ok: true, id: r.insertId };
            }
            const pPrev = await fila('SELECT nombre, contacto, telefono, correo, dias_entrega, minimo_compra, notas FROM inv_proveedores WHERE id = ? AND negocio_id = ?', [entero(d['id']), nid]);
            await ejecutar('UPDATE inv_proveedores SET nombre = ?, contacto = ?, telefono = ?, correo = ?, dias_entrega = ?, minimo_compra = ?, notas = ? WHERE id = ? AND negocio_id = ?', [...campos, entero(d['id']), nid]);
            if (pPrev) anotar(req, `Editó el proveedor ${nombre}`, { area: 'Inventario', tipo: 'cambio', afecta: [nombre], cambios: [
              ['Nombre', pPrev['nombre'], campos[0]], ['Contacto', pPrev['contacto'], campos[1]], ['Teléfono', pPrev['telefono'], campos[2]], ['Correo', pPrev['correo'], campos[3]],
              ['Días de entrega', Number(pPrev['dias_entrega']), campos[4]], ['Compra mínima', Number(pPrev['minimo_compra']), campos[5]], ['Notas', pPrev['notas'], campos[6]],
            ] });
            return { ok: true };
          } catch (e) {
            if (esDuplicado(e)) throw new ErrorHttp(409, 'validacion', 'Ya tienes un proveedor con ese nombre.');
            throw e;
          }
        }
        case 'insumos_proveedor': {   // asignar el proveedor habitual a varios insumos a la vez (Resurtir → «Asignar proveedor»)
          soloDueno();
          const prov = await proveedorOpcional(d['proveedor_id']);
          const ids = (Array.isArray(d['ids']) ? d['ids'] : []).map((x) => entero(x)).filter((x) => x > 0).slice(0, 500);
          if (!prov) throw fallo('Elige un proveedor.');
          if (!ids.length) throw fallo('No hay insumos para asignar.');
          const antesIns = await filas(`SELECT i.nombre, p.nombre AS proveedor FROM inv_insumos i LEFT JOIN inv_proveedores p ON p.id = i.proveedor_id WHERE i.negocio_id = ? AND i.id IN (${ids.map(() => '?').join(',')}) ORDER BY i.nombre`, [nid, ...ids]);
          await ejecutar(`UPDATE inv_insumos SET proveedor_id = ? WHERE negocio_id = ? AND id IN (${ids.map(() => '?').join(',')})`, [prov, nid, ...ids]);
          const provN = String((await fila('SELECT nombre FROM inv_proveedores WHERE id = ? AND negocio_id = ?', [prov, nid]))?.['nombre'] ?? '');
          anotar(req, `Asignó el proveedor ${provN} a ${antesIns.length} insumo${antesIns.length === 1 ? '' : 's'}`, { area: 'Inventario', tipo: 'cambio', afecta: antesIns.map((x) => String(x['nombre'])), cambios: antesIns.length === 1 ? [['Proveedor', (x => (x ?? 'Sin proveedor'))(antesIns[0]?.['proveedor'] as string | null), provN]] : [] });
          return { ok: true, actualizados: ids.length };
        }
        case 'proveedor_archivar': {
          soloDueno();
          const pArch = await fila('SELECT nombre FROM inv_proveedores WHERE id = ? AND negocio_id = ?', [entero(d['id']), nid]);
          if (pArch) anotar(req, `Archivó el proveedor ${String(pArch['nombre'])}`, { area: 'Inventario', tipo: 'elimino', afecta: [String(pArch['nombre'])] });
          await ejecutar("UPDATE inv_proveedores SET activo = 0, nombre = CONCAT(nombre, ' (archivado ', id, ')') WHERE id = ? AND negocio_id = ?", [entero(d['id']), nid]);
          await ejecutar('UPDATE inv_insumos SET proveedor_id = NULL WHERE proveedor_id = ? AND negocio_id = ?', [entero(d['id']), nid]);
          return { ok: true };
        }

        /* ---------------- Compras ---------------- */
        case 'compra': {
          const sid = await sucursal(d['sucursal_id']);
          const prov = await proveedorOpcional(d['proveedor_id']);
          const items = Array.isArray(d['items']) ? (d['items'] as Record<string, unknown>[]) : [];
          if (items.length === 0 || items.length > 200) throw fallo('Agrega al menos un insumo a la compra.');
          const lineas: { insumo: number; cantidad: number; costo: number; real: number; pres: number | null; caduca: string | null }[] = [];
          for (const it of items) {
            const id = entero(it['insumo_id']);
            await insumoPropio(id);
            lineas.push({ insumo: id, cantidad: redondo(numero(it['cantidad'], 'La cantidad', { permitirCero: false }), 3), costo: redondo(numero(it['costo'] ?? 0, 'El costo'), 4), real: 0, pres: String(it['presentacion_id'] ?? '').trim() === '' ? null : entero(it['presentacion_id']), caduca: fechaOpcional(it['caduca'], 'La fecha de caducidad') });
          }
          // Costo real por unidad: se quita el IVA acreditable incluido y se reparten flete y descuento entre las líneas según lo que pesa cada una.
          const opcMonto = (v: unknown, et: string): number => (String(v ?? '').trim() === '' ? 0 : redondo(numero(v, et), 2));
          const flete = opcMonto(d['flete'], 'El flete'); const descuento = opcMonto(d['descuento'], 'El descuento');
          const ivaPct = Math.min(100, opcMonto(d['iva_pct'], 'El IVA'));
          const sinIva = 1 / (1 + ivaPct / 100);
          const subtotal = lineas.reduce((a, l) => a + l.cantidad * l.costo, 0);
          const ajusteTotal = flete - descuento;
          for (const l of lineas) {
            const peso = subtotal > 0 ? (l.cantidad * l.costo) / subtotal : 0;
            l.real = l.costo > 0 ? redondo(Math.max(0, l.costo * sinIva + (ajusteTotal * peso) / l.cantidad), 4) : 0;
          }
          const total = redondo(subtotal + ajusteTotal, 2);
          const recibir = d['recibir'] !== false && d['recibir'] !== 0 && d['recibir'] !== '0';
          const canal = !recibir ? canalPedido(d['canal']) : null;   // si ya se manda al crearlo, nace «Enviado»
          const id = await transaccion(async (tx) => {
            const c = await tx.ejecutar('INSERT INTO inv_compras (negocio_id, sucursal_id, proveedor_id, estado, referencia, nota, total, usuario_id, recibida_en, flete, descuento, iva_pct, canal, enviada_en) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [nid, sid, prov, recibir ? 'recibida' : canal ? 'enviada' : 'pedida', texto(d['referencia'], 'La referencia', 60), texto(d['nota'], 'La nota', 255), total, yo.id, recibir ? new Date() : null, flete, descuento, ivaPct, canal, canal ? new Date() : null]);
            await tx.ejecutar('INSERT INTO inv_compra_eventos (compra_id, tipo, detalle, usuario_id) VALUES (?, ?, ?, ?)', [c.insertId, recibir ? 'recibida' : 'creada', null, yo.id]);
            if (canal) await tx.ejecutar('INSERT INTO inv_compra_eventos (compra_id, tipo, detalle, usuario_id) VALUES (?, ?, ?, ?)', [c.insertId, 'enviada', canal, yo.id]);
            for (const l of lineas) {
              await tx.ejecutar('INSERT INTO inv_compra_items (compra_id, insumo_id, cantidad, costo, caduca, presentacion_id, costo_real) VALUES (?, ?, ?, ?, ?, ?, ?)', [c.insertId, l.insumo, l.cantidad, l.costo, l.caduca, l.pres, l.real]);
              if (recibir) {
                const nuevo = await costoTrasCompra(tx, nid, l.insumo, l.cantidad, l.real);   // antes de mover: necesita lo que había
                await mover(tx, { nid, sid, insumo: l.insumo, tipo: 'compra', cantidad: l.cantidad, costo: l.real, ref: c.insertId, usuario: yo.id });
                await lotePorCompra(tx, nid, sid, l.insumo, l.cantidad, l.real, l.caduca, c.insertId);
                if (nuevo > 0) await tx.ejecutar('UPDATE inv_insumos SET costo = ? WHERE id = ? AND negocio_id = ?', [nuevo, l.insumo, nid]);
              }
            }
            return c.insertId;
          });
          if (recibir) await ejecutar(`UPDATE inv_avisos SET estado = 'atendido', cerrado_en = NOW() WHERE negocio_id = ? AND sucursal_id = ? AND estado = 'abierto' AND insumo_id IN (${lineas.map(() => '?').join(',')})`, [nid, sid, ...lineas.map((l) => l.insumo)]);
          const dinero = (n: number): string => '$' + n.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
          const nomsIns = await filas(`SELECT nombre FROM inv_insumos WHERE negocio_id = ? AND id IN (${lineas.map(() => '?').join(',')}) ORDER BY nombre`, [nid, ...lineas.map((l) => l.insumo)]);
          const nomProv = prov ? String((await fila('SELECT nombre FROM inv_proveedores WHERE id = ? AND negocio_id = ?', [prov, nid]))?.['nombre'] ?? '') : '';
          anotar(req, `${recibir ? 'Registró una compra' : 'Creó un pedido'}${nomProv ? ' a ' + nomProv : ' sin proveedor'} · ${dinero(total)}${canal ? ' (enviado por ' + canal + ')' : ''}`, { area: 'Inventario', tipo: 'creo', afecta: nomsIns.map((x) => String(x['nombre'])) });
          reply.code(201);
          return { ok: true, id };
        }
        case 'compra_recibir':
        case 'compra_cancelar':
        case 'compra_enviar':
        case 'compra_confirmar': {
          const id = entero(d['id']);
          const c = await fila('SELECT id, sucursal_id, estado FROM inv_compras WHERE id = ? AND negocio_id = ?', [id, nid]);
          if (!c || (yo.alcance !== null && Number(c['sucursal_id']) !== yo.alcance)) throw new ErrorHttp(404, 'validacion', 'Esa compra no existe.');
          if (!['pedida', 'enviada', 'confirmada'].includes(String(c['estado']))) throw new ErrorHttp(409, 'validacion', 'Ese pedido ya no está abierto.');
          const cInfo = await fila('SELECT c.total, p.nombre AS proveedor FROM inv_compras c LEFT JOIN inv_proveedores p ON p.id = c.proveedor_id WHERE c.id = ?', [id]);
          const quien = cInfo?.['proveedor'] ? String(cInfo['proveedor']) : 'sin proveedor';
          const monto = '$' + Number(cInfo?.['total'] ?? 0).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
          const insDe = (await filas('SELECT i.nombre FROM inv_compra_items ci JOIN inv_insumos i ON i.id = ci.insumo_id WHERE ci.compra_id = ? ORDER BY i.nombre', [id])).map((x) => String(x['nombre']));
          const FRASE: Record<string, string> = { compra_recibir: `Recibió el pedido de ${quien} · ${monto} (se sumó al inventario)`, compra_cancelar: `Canceló el pedido a ${quien} · ${monto}`, compra_enviar: `Marcó como enviado el pedido a ${quien} · ${monto}`, compra_confirmar: `Marcó como confirmado el pedido de ${quien} · ${monto}` };
          anotar(req, FRASE[accion] ?? 'Actualizó un pedido', { area: 'Inventario', tipo: accion === 'compra_cancelar' ? 'cancelo' : 'cambio', afecta: insDe });
          const evento = (tx: { ejecutar: typeof ejecutar }, tipo: string, detalle: string | null) => tx.ejecutar('INSERT INTO inv_compra_eventos (compra_id, tipo, detalle, usuario_id) VALUES (?, ?, ?, ?)', [id, tipo, detalle, yo.id]);
          if (accion === 'compra_cancelar') {
            await ejecutar("UPDATE inv_compras SET estado = 'cancelada' WHERE id = ?", [id]);
            await evento({ ejecutar }, 'cancelada', null);
            return { ok: true };
          }
          if (accion === 'compra_enviar') {
            // Se puede reenviar (otro canal) mientras no llegue; un pedido confirmado no vuelve a «Enviado».
            if (String(c['estado']) === 'confirmada') throw new ErrorHttp(409, 'validacion', 'Ese pedido ya está confirmado.');
            const canal = canalPedido(d['canal']) ?? 'otro';
            await ejecutar("UPDATE inv_compras SET estado = 'enviada', canal = ?, enviada_en = NOW() WHERE id = ?", [canal, id]);
            await evento({ ejecutar }, 'enviada', canal);
            return { ok: true };
          }
          if (accion === 'compra_confirmar') {
            const llegada = fechaOpcional(d['llegada_estimada'], 'La fecha de llegada');
            await ejecutar("UPDATE inv_compras SET estado = 'confirmada', confirmada_en = NOW(), llegada_estimada = ? WHERE id = ?", [llegada, id]);
            await evento({ ejecutar }, 'confirmada', llegada);
            return { ok: true };
          }
          await transaccion(async (tx) => {
            const lineas = await tx.filas('SELECT insumo_id, cantidad, COALESCE(costo_real, costo) AS costo, caduca FROM inv_compra_items WHERE compra_id = ?', [id]);
            for (const l of lineas) {
              const nuevo = await costoTrasCompra(tx, nid, Number(l['insumo_id']), Number(l['cantidad']), Number(l['costo']));
              await mover(tx, { nid, sid: Number(c['sucursal_id']), insumo: Number(l['insumo_id']), tipo: 'compra', cantidad: Number(l['cantidad']), costo: Number(l['costo']), ref: id, usuario: yo.id });
              await lotePorCompra(tx, nid, Number(c['sucursal_id']), Number(l['insumo_id']), Number(l['cantidad']), Number(l['costo']), l['caduca'] === null ? null : String(l['caduca']).slice(0, 10), id);
              if (nuevo > 0) await tx.ejecutar('UPDATE inv_insumos SET costo = ? WHERE id = ? AND negocio_id = ?', [nuevo, Number(l['insumo_id']), nid]);
            }
            await tx.ejecutar("UPDATE inv_compras SET estado = 'recibida', recibida_en = NOW() WHERE id = ?", [id]);
            await evento(tx, 'recibida', null);
            await tx.ejecutar(`UPDATE inv_avisos SET estado = 'atendido', cerrado_en = NOW() WHERE negocio_id = ? AND sucursal_id = ? AND estado = 'abierto' AND insumo_id IN (SELECT insumo_id FROM inv_compra_items WHERE compra_id = ?)`, [nid, Number(c['sucursal_id']), id]);
          });
          return { ok: true };
        }

        /* ---------------- Lotes vencidos: el administrador confirma la baja como merma ---------------- */
        case 'vencidos_confirmar': {
          const sid = await sucursal(d['sucursal_id']);
          const pedidos = Array.isArray(d['lotes']) ? (d['lotes'] as unknown[]).map(entero).filter((x) => x > 0).slice(0, 200) : [];
          if (!pedidos.length) throw fallo('Elige qué lotes vencidos dar de baja.');
          let bajas = 0;
          await transaccion(async (tx) => {
            for (const lid of pedidos) {
              const l = (await tx.filas('SELECT l.id, l.insumo_id, l.cantidad, i.costo FROM inv_lotes l JOIN inv_insumos i ON i.id = l.insumo_id WHERE l.id = ? AND l.negocio_id = ? AND l.sucursal_id = ? AND l.cantidad > 0 AND l.caduca < CURDATE() FOR UPDATE', [lid, nid, sid]))[0];
              if (!l) continue;
              const cant = Number(l['cantidad']);
              await tx.ejecutar('UPDATE inv_lotes SET cantidad = 0 WHERE id = ?', [lid]);
              await mover(tx, { nid, sid, insumo: Number(l['insumo_id']), tipo: 'merma', cantidad: -cant, costo: Number(l['costo']), motivo: 'caducado', nota: 'Lote vencido', usuario: yo.id, sinLotes: true });
              bajas++;
            }
          });
          return { ok: true, bajas };
        }

        /* ---------------- Mermas ---------------- */
        case 'merma': {
          if ((await ajuste(nid, 'inv_mermas')) !== '1') throw new ErrorHttp(403, 'modulo_apagado', 'Mermas no está activado. Se enciende en Inventario → Ajustes.');
          const sid = await sucursal(d['sucursal_id']);
          const insumo = await insumoPropio(entero(d['insumo_id']));
          const cantidad = redondo(numero(d['cantidad'], 'La cantidad', { permitirCero: false }), 3);
          const motivo = String(d['motivo'] ?? '');
          if (!Object.hasOwn(MOTIVOS_MERMA, motivo)) throw fallo('Elige el motivo de la merma.');
          await transaccion(async (tx) => {
            const hay = await existenciaActual(tx, Number(insumo['id']), sid);
            if (cantidad > hay) throw fallo(`Solo hay ${redondo(hay, 3)} ${insumo['unidad']} de ${insumo['nombre']}. Haz un conteo si la existencia no es la correcta.`);
            await mover(tx, { nid, sid, insumo: Number(insumo['id']), tipo: 'merma', cantidad: -cantidad, costo: Number(insumo['costo']), motivo, nota: texto(d['nota'], 'La nota', 255), usuario: yo.id });
          });
          req.resumenBitacora = `Registró una merma: ${cantidad} ${insumo['unidad']} de ${insumo['nombre']} (${MOTIVOS_MERMA[motivo]})`;
          reply.code(201);
          return { ok: true };
        }

        /* ---------------- Conteo físico ---------------- */
        case 'conteo': {
          const sid = await sucursal(d['sucursal_id']);
          const conteos = Array.isArray(d['conteos']) ? (d['conteos'] as Record<string, unknown>[]) : [];
          if (conteos.length === 0 || conteos.length > 500) throw fallo('No hay nada que contar.');
          const diferencias = await transaccion(async (tx) => {
            const salida: { insumo: string; unidad: string; antes: number; contado: number; diferencia: number; valor: number }[] = [];
            for (const c of conteos) {
              const insumo = await tx.filas("SELECT id, nombre, unidad, costo FROM inv_insumos WHERE id = ? AND negocio_id = ? AND activo = 1 AND control = 'exacto'", [entero(c['insumo_id']), nid]);
              if (!insumo[0]) continue;
              const motivoC = Object.hasOwn(MOTIVOS_CONTEO, String(c['motivo'] ?? '')) ? String(c['motivo']) : 'conteo';
              const contado = redondo(numero(c['contado'], 'Lo contado'), 3);
              const antes = await existenciaActual(tx, Number(insumo[0]['id']), sid);
              const dif = redondo(contado - antes, 3);
              if (dif === 0) continue;
              await mover(tx, { nid, sid, insumo: Number(insumo[0]['id']), tipo: 'conteo', cantidad: dif, costo: Number(insumo[0]['costo']), motivo: motivoC, nota: `Contado ${contado}, el sistema tenía ${antes}`, usuario: yo.id });
              salida.push({ insumo: String(insumo[0]['nombre']), unidad: String(insumo[0]['unidad']), antes, contado, diferencia: dif, valor: redondo(dif * Number(insumo[0]['costo']), 2) });
            }
            return salida;
          });
          return { ok: true, diferencias, valor_total: redondo(diferencias.reduce((a, x) => a + x.valor, 0), 2) };
        }

        /* ---------------- Traspaso entre sucursales ---------------- */
        case 'traspaso': {
          soloDueno();
          const desde = await sucursal(d['desde']);
          const hacia = await sucursal(d['hacia']);
          if (desde === hacia) throw fallo('Elige dos sucursales distintas.');
          const insumo = await insumoPropio(entero(d['insumo_id']));
          const cantidad = redondo(numero(d['cantidad'], 'La cantidad', { permitirCero: false }), 3);
          await transaccion(async (tx) => {
            const hay = await existenciaActual(tx, Number(insumo['id']), desde);
            if (cantidad > hay) throw fallo(`En la sucursal de origen solo hay ${redondo(hay, 3)} ${insumo['unidad']}.`);
            const costo = Number(insumo['costo']);
            await mover(tx, { nid, sid: desde, insumo: Number(insumo['id']), tipo: 'traspaso_sale', cantidad: -cantidad, costo, nota: `A la sucursal ${hacia}`, usuario: yo.id });
            await mover(tx, { nid, sid: hacia, insumo: Number(insumo['id']), tipo: 'traspaso_entra', cantidad, costo, nota: `De la sucursal ${desde}`, usuario: yo.id });
          });
          return { ok: true };
        }

        default:
          throw fallo('Acción no reconocida.');
      }
    },
  });
}
