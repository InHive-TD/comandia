/**
 * Tablero de cocina (roles taquero, caja, admin, mesero y gerente).
 *
 *   GET  /cocina?estacion=ID  → pedidos activos ya ordenados por prioridad para esa parrilla (estacion=0: vista general).
 *   POST /cocina { accion, ... } → acciones sobre renglones y pedidos:
 *        item (estado de un renglón) · todo_listo · mover_listas · regresar_cocina · cantidad · quitar_item · mesa ·
 *        modalidad · programar · reabrir_entregada · cancelar · cerrar · entregar · reabrir
 *
 * Prioridad: cada renglón recibe un "puntaje" = minutos que lleva esperando + un bono según el nivel configurado
 * para ese producto en esa parrilla (Normal 0 · Alta +10 · Urgente +20) + el bono de la modalidad del pedido.
 * Así lo urgente pasa adelante, pero nada se queda esperando para siempre.
 */
import { permisosDe, puedeCobrar } from '../permisos.js';
import { configClienteDe } from '../clienteConfig.js';
import { prioridadDe } from '../prioridadCfg.js';
import type { FastifyInstance } from 'fastify';
import { cuerpoJson, exigirMetodo, requerirRol } from '../auth.js';
import { leerDomicilio, type Domicilio } from '../domicilio.js';
import { fallo } from '../errores.js';
import { cajaDe } from '../cajaCfg.js';
import { MOTIVOS, anotarCancelacion, puede, revisarCancelacion } from '../control.js';
import {
  ESTADOS_ACTIVOS, actualizarEstadoOrden, activarAgendados, bonosModalidad, calcularHoraPrometida, cambiarCantidad, cancelarOrden, categoriasLote, cerrarOrden, modificadoresLote, productosLote,
  colaActiva, contexto, enTransaccion, hacerPrioritaria, leerMesa, leerModalidad, minutosPreparacion, quitarRenglon, reabrirEntregada, recalcularTotal, registrarEntrega, textoTurno,
} from '../ordenes.js';
import { entero } from '../util.js';
import { carrilesEn, cocinaHorizontalEn } from './admin/prioridades.js';
import { interfazCocina } from './cocinaExtra.js';
import { platillosUsarPrimero } from '../recetario.js';
import { diasAvisoDe, envasesEstado, inventarioEncendido, lotesUrgentes } from '../insumosUrgentes.js';
import { parrillaDeRenglon, parrillasActivas, parrillasDe, parrillasPermitidas } from './admin/parrillas.js';

const BONO_MINUTOS = [0, 10, 20]; // por nivel de prioridad
const ESTADOS_ITEM = ['pendiente', 'preparando', 'listo'];

interface ItemCocina {
  combo: string | null;   // si la pieza viene de un combo, cuál
  combo_grupo: number | null;   // unidad de combo dentro del pedido (para saber cuántos combos son)
  usar_primero?: boolean;   // su receta usa un insumo vencido o por caducar
  id: number;
  cantidad: number;
  nombre: unknown;
  codigo: unknown;
  notas: unknown;
  estado: string;
  plato: number;
  llevar: boolean;
  categoria: unknown;
  producto_id: number | null;
  estacion_id: number | null;
  nivel: number;
  extras: { nombre: unknown; codigo: unknown }[];
  mio?: boolean;
  parrilla_id?: number | null;
  parrilla?: string;
}

export async function rutasCocinaIngredientes(app: FastifyInstance): Promise<void> {
  /** «Ingredientes por usar primero» (beta): lotes vencidos o por caducar de la sucursal, sin costos. */
  app.route({
    method: ['GET'],
    url: '/cocina/ingredientes',
    handler: async (req) => {
      await requerirRol(req, 'taquero', 'caja', 'admin', 'mesero', 'gerente');
      const c = contexto(req);
      if (!(await inventarioEncendido(c.nid)) || !(await envasesEstado(c.nid)).activo) return { ok: true, activo: false, dias_aviso: 0, lotes: [] };
      const dias = await diasAvisoDe(c.nid);
      const lotes = (await lotesUrgentes(c.nid, c.sid, dias)).map(({ valor: _v, ...l }) => l);
      return { ok: true, activo: true, dias_aviso: dias, lotes };
    },
  });
}

export async function rutasCocina(app: FastifyInstance): Promise<void> {
  app.route({
    method: ['GET', 'POST'],
    url: '/cocina',
    handler: async (req) => {
      const yo = await requerirRol(req, 'taquero', 'caja', 'admin', 'mesero', 'gerente');
      const c = contexto(req);

      // ------------------------------------------------------------ GET
      if (req.method === 'GET') {
        const q = req.query as Record<string, unknown>;
        const estacionId = entero(q['estacion']);

        const estaciones = (await c.filas('SELECT id, nombre FROM estaciones WHERE negocio_id = ? ORDER BY orden, id', [c.nid])).map((e) => ({ id: Number(e['id']), nombre: e['nombre'] }));

        await activarAgendados(c);
        const prep = await minutosPreparacion(c);
        // La espera de un pedido programado cuenta desde que la cocina debía empezarlo (hora − tiempo de preparación):
        // si lo piden para dentro de 5 min y la cocina necesita 15, ya va "10 min atrasado" y sube en la fila.
        const ordenes = await c.filas(
          `SELECT id, fecha_turno, turno, nombre_cliente, estado, notas, total, pagado, origen, modalidad, mesa, mesa_zona, revision, prioritario, direccion, referencias, telefono,
                  UNIX_TIMESTAMP(COALESCE(editado_en, creado_en)) AS prio_ts,
                  DATE_FORMAT(editado_en, '%H:%i') AS editado,
                  TIMESTAMPDIFF(SECOND, LEAST(COALESCE(activada_en, creado_en), COALESCE(hora_prometida - INTERVAL ${prep} MINUTE, creado_en)), NOW()) AS espera,
                  DATE_FORMAT(creado_en, '%H:%i') AS hora,
                  UNIX_TIMESTAMP(LEAST(COALESCE(activada_en, creado_en), COALESCE(hora_prometida - INTERVAL ${prep} MINUTE, creado_en))) AS orden_ts,
                  DATE_FORMAT(hora_prometida, '%H:%i') AS para,
                  TIMESTAMPDIFF(SECOND, NOW(), hora_prometida) AS faltan,
                  TIMESTAMPDIFF(SECOND, NOW(), hora_prometida - INTERVAL ${prep} MINUTE) AS activa_en,
                  activada_en
             FROM ordenes
            WHERE negocio_id = ${c.nid} AND sucursal_id = ${c.sid} AND estado IN ('nueva','preparando','lista')
              AND creado_en >= NOW() - INTERVAL 1 DAY
            ORDER BY creado_en
            LIMIT 120`,
        );

        const itemsPorOrden = new Map<number, ItemCocina[]>();
        if (ordenes.length > 0) {
          const ids = ordenes.map((o) => Number(o['id']));
          const items = await c.filas(
            `SELECT i.id, i.orden_id, i.cantidad, i.nombre_producto, i.codigo, i.notas, i.estado, i.estacion_id, i.plato, i.llevar, i.categoria, i.producto_id, i.combo_nombre, i.combo_grupo,
                    COALESCE(pr.nivel, 0) AS nivel
               FROM orden_items i
               LEFT JOIN prioridades pr ON pr.producto_id = i.producto_id AND pr.estacion_id = ?
              WHERE i.orden_id IN (${ids.map(() => '?').join(',')})
              ORDER BY i.plato, i.id`,
            [estacionId, ...ids],
          );
          const extrasPorItem = new Map<number, { nombre: unknown; codigo: unknown }[]>();
          if (items.length > 0) {
            const iids = items.map((i) => Number(i['id']));
            const xs = await c.filas(`SELECT item_id, nombre, codigo FROM orden_item_extras WHERE item_id IN (${iids.map(() => '?').join(',')}) ORDER BY id`, iids);
            for (const x of xs) {
              const k = Number(x['item_id']);
              extrasPorItem.set(k, [...(extrasPorItem.get(k) ?? []), { nombre: x['nombre'], codigo: x['codigo'] }]);
            }
          }
          const usarPrimero = items.length ? await platillosUsarPrimero(c).catch(() => new Set<number>()) : new Set<number>();
          for (const i of items) {
            const k = Number(i['orden_id']);
            const it: ItemCocina = {
              usar_primero: i['producto_id'] !== null && usarPrimero.has(Number(i['producto_id'])),
              combo: i['combo_nombre'] === null ? null : String(i['combo_nombre']),
              combo_grupo: i['combo_grupo'] === null || i['combo_grupo'] === undefined ? null : Number(i['combo_grupo']),
              id: Number(i['id']), cantidad: Number(i['cantidad']), nombre: i['nombre_producto'], codigo: i['codigo'], notas: i['notas'], estado: String(i['estado']),
              plato: Number(i['plato']), llevar: Boolean(Number(i['llevar'])), categoria: i['categoria'], producto_id: i['producto_id'] === null ? null : Number(i['producto_id']),
              estacion_id: i['estacion_id'] === null ? null : Number(i['estacion_id']), nivel: Math.min(2, Number(i['nivel'])), extras: extrasPorItem.get(Number(i['id'])) ?? [],
            };
            itemsPorOrden.set(k, [...(itemsPorOrden.get(k) ?? []), it]);
          }
        }

        // Parrillas (si el dueño las encendió): a qué parrilla va cada renglón y cuáles ve / puede tocar quien pide la pantalla.
        const parrillasOn = await parrillasActivas(c.nid, c.sid);
        const listaParrillas = parrillasOn ? await parrillasDe(c.nid) : [];
        const permitidas = parrillasOn ? await parrillasPermitidas(c.nid, yo.id, yo.rol, c.sid) : null;   // null = sin restricción
        const ofrecidas = permitidas === null ? listaParrillas : listaParrillas.filter((p) => permitidas.includes(p.id));
        const pedidas = String(q['parrillas'] ?? '').split(',').map((v) => Number(v)).filter((v) => ofrecidas.some((p) => p.id === v));
        const seleccion = parrillasOn ? [...new Set(pedidas)] : [];
        // «Solo mis platillos» lo elige quien está en la cocina (por defecto, pedido completo).
        const soloMios = q['solo'] === '1' && seleccion.length > 0;   // «solo mis platillos» únicamente dentro de una parrilla
        const nombreParrilla = new Map(listaParrillas.map((p) => [p.id, p.nombre]));
        const bonoModalidad = await bonosModalidad(c);
        type FilaCocina = Record<string, unknown> & { id: number; prioritario: boolean; modalidad: string; prio_ts: number; orden_ts: number; faltan: number | null; items: ItemCocina[] };
        const activas: FilaCocina[] = [];
        const listas: FilaCocina[] = [];
        const programadas: FilaCocina[] = [];
        for (const o of ordenes) {
          const espera = Math.max(0, Number(o['espera']));
          const items = itemsPorOrden.get(Number(o['id'])) ?? [];

          // ¿Qué renglones son de ESTA parrilla? (los que no tienen parrilla, de cualquiera)
          let puntaje: number | null = null;
          for (const it of items) {
            if (parrillasOn) {
              it.parrilla_id = parrillaDeRenglon(listaParrillas, it.categoria, it.producto_id, String(o['modalidad']));
              if (it.parrilla_id !== null) it.parrilla = nombreParrilla.get(it.parrilla_id) ?? '';
              const enVista = seleccion.length === 0 ? true : it.parrilla_id !== null && seleccion.includes(it.parrilla_id);
              // Vista general: sin restricción todo es suyo; con restricción, solo lo de sus parrillas. En una vista de parrilla: lo de esa(s) parrilla(s).
              it.mio = seleccion.length === 0 ? true : enVista;   // la restricción vale solo con una parrilla elegida; en la vista general se toca todo
            } else {
              it.mio = estacionId === 0 || it.estacion_id === null || it.estacion_id === estacionId;
            }
            if (it.mio && it.estado !== 'listo') {
              const p = espera / 60 + (BONO_MINUTOS[it.nivel] ?? 0) + (bonoModalidad[String(o['modalidad'])] ?? 0);
              puntaje = puntaje === null ? p : Math.max(puntaje, p);
            }
          }

          // En la vista de una parrilla solo aparecen los pedidos que traen algo suyo; con «solo mis platillos» se quita lo demás.
          if (seleccion.length > 0 && !items.some((x) => x.mio)) continue;
          const itemsVista = soloMios ? items.filter((x) => x.mio) : items;
          const fila: FilaCocina = {
            id: Number(o['id']),
            turno: `${o['fecha_turno']}-${String(o['turno']).padStart(3, '0')}`,
            cliente: o['nombre_cliente'], estado: o['estado'], notas: o['notas'], hora: o['hora'], origen: o['origen'], modalidad: String(o['modalidad']), mesa: o['mesa'], mesa_zona: o['mesa_zona'],
            direccion: o['modalidad'] === 'domicilio' ? o['direccion'] : null, referencias: o['modalidad'] === 'domicilio' ? o['referencias'] : null, telefono: o['modalidad'] === 'domicilio' ? o['telefono'] : null,
            total: Number(o['total']), pagado: Boolean(Number(o['pagado'])), revision: Number(o['revision']), editado: o['editado'], para: o['para'],
            faltan: o['faltan'] === null ? null : Number(o['faltan']), orden_ts: Number(o['orden_ts']), prioritario: Number(o['prioritario']) === 1, prio_ts: Number(o['prio_ts']),
            espera, puntaje: puntaje === null ? null : Math.round(puntaje * 10) / 10, items: itemsVista,
            // Avance de TODO el pedido (aunque la vista solo muestre una parrilla): «✓ Listo» sale únicamente cuando todas terminaron
            todos_listos: items.length > 0 && items.every((x) => x.estado === 'listo'),
            avance: parrillasOn ? [...items.reduce((m, x) => {
              const k = x.parrilla_id ?? 0;
              const a = m.get(k) ?? { nombre: k === 0 ? 'Sin parrilla' : (nombreParrilla.get(k) ?? ''), listos: 0, total: 0 };
              a.total++; if (x.estado === 'listo') a.listos++;
              return m.set(k, a);
            }, new Map<number, { nombre: string; listos: number; total: number }>()).values()] : [],
          };
          if (o['estado'] === 'lista') {
            listas.push(fila);
          } else if (o['estado'] === 'nueva' && o['para'] !== null && o['activada_en'] === null) {
            fila['activa_en'] = Math.max(60, Number(o['activa_en'])); // a más tardar entra a la fila en este tiempo
            programadas.push(fila);
          } else {
            activas.push(fila);
          }
        }

        // Orden de trabajo: 1) reabiertos primero; 2) "Comer aquí" por orden de llegada (el cliente está sentado esperando);
        // 3) "Para llevar" después, también por orden de llegada.
        activas.sort((a, b) => {
          if (a.prioritario !== b.prioritario) return a.prioritario ? -1 : 1;
          if (a.prioritario) return a.prio_ts - b.prio_ts || a.id - b.id;
          if ((a.modalidad === 'aqui') !== (b.modalidad === 'aqui')) return a.modalidad === 'aqui' ? -1 : 1;
          return a.orden_ts - b.orden_ts || a.id - b.id;
        });

        // Tiempo que FALTA para cada pedido: el primero descuenta su estimado con el cronómetro; los demás, lo que falta al de adelante + su incremento.
        const pc = await prioridadDe(c.nid, c.sid);
        const cola = new Map((await colaActiva(c)).map((x) => [x.id, x]));
        for (const a of activas) {
          const q1 = cola.get(a.id);
          a['pos'] = q1?.pos ?? 0;
          a['restante'] = q1?.restante ?? null;
          a['estimado'] = q1 ? Math.max(0, Math.ceil(q1.restante / 60)) : null;
          a['urgente'] = pc.urgentes && q1 !== undefined && q1.restante <= pc.urgente_min * 60; // faltan N min o menos / atrasado: sube arriba (N y el interruptor son configurables)
        }
        // Lo urgente va hasta arriba (el más atrasado primero); el resto conserva el orden de trabajo.
        activas.sort((x, y) => {
          if (x['urgente'] !== y['urgente']) return x['urgente'] ? -1 : 1;
          return x['urgente'] ? Number(x['restante']) - Number(y['restante']) : 0;
        });

        // Cancelados hace poco (la cocina avisa para que no sigan preparándolos) y entregados sin pagar (para cobrar).
        const canceladas = (
          await c.filas(
            `SELECT id, fecha_turno, turno, nombre_cliente FROM ordenes
              WHERE negocio_id = ${c.nid} AND sucursal_id = ${c.sid} AND estado = 'cancelada' AND cancelado_en >= NOW() - INTERVAL 20 MINUTE ORDER BY cancelado_en DESC LIMIT 20`,
          )
        ).map((x) => ({ id: Number(x['id']), turno: textoTurno(String(x['fecha_turno']), x['turno'] === null ? null : Number(x['turno'])), cliente: x['nombre_cliente'] }));
        const porCobrar = (
          await c.filas(
            `SELECT id, fecha_turno, turno, nombre_cliente, total FROM ordenes
              WHERE negocio_id = ${c.nid} AND sucursal_id = ${c.sid} AND estado = 'entregada' AND pagado = 0 AND total > 0 AND fecha_turno = CURDATE() ORDER BY turno LIMIT 50`,
          )
        ).map((x) => ({ id: Number(x['id']), turno: textoTurno(String(x['fecha_turno']), x['turno'] === null ? null : Number(x['turno'])), cliente: x['nombre_cliente'], total: Number(x['total']) }));

        // Finalizados de hoy: entregados y ya cobrados (solo para consultar; reabrir pide el permiso «entregadas_reabrir»)
        const finalizadas = (
          await c.filas(
            `SELECT o.id, o.fecha_turno, o.turno, o.nombre_cliente, o.modalidad, o.mesa, o.total, DATE_FORMAT(COALESCE(t.entregado_en, o.creado_en), '%H:%i') AS hora
               FROM ordenes o LEFT JOIN tiempos_pedido t ON t.orden_id = o.id AND t.entrega_n = 1
              WHERE o.negocio_id = ${c.nid} AND o.sucursal_id = ${c.sid} AND o.estado = 'entregada' AND (o.pagado = 1 OR o.total = 0) AND o.fecha_turno = CURDATE()
              ORDER BY COALESCE(t.entregado_en, o.creado_en) DESC, o.id DESC LIMIT 100`,
          )
        ).map((x) => ({ id: Number(x['id']), turno: textoTurno(String(x['fecha_turno']), x['turno'] === null ? null : Number(x['turno'])), cliente: x['nombre_cliente'] ?? '', modalidad: String(x['modalidad']), mesa: x['mesa'] ?? null, total: Number(x['total']), hora: x['hora'] ?? '' }));
        const puedeReabrir = yo.rol === 'admin' || yo.rol === 'gerente' || (await permisosDe(yo.id)).includes('entregadas_reabrir');

        return {
          ok: true, estaciones, estacion: estacionId, canceladas, por_cobrar: porCobrar, finalizadas, puede_reabrir: puedeReabrir, puede_cobrar: await puedeCobrar(yo, (await cajaDe(c.nid, c.sid)).mesero_cobra),
          ordenes: activas, listas: listas.reverse(),
          programadas: programadas.sort((a, b) => Number(a.faltan) - Number(b.faltan)),
          min_preparacion: prep,
          lote: (await categoriasLote(c)).filter((k) => k.activa).map((k) => k.nombre),
          lote_productos: await productosLote(c),   // platillos sueltos que también van al lote
          lote_modificadores: await (async () => {   // [{ producto_id, nombre }]: platillo + modificador que lo manda al lote
            const ms = await modificadoresLote(c);
            if (!ms.length) return [];
            const ns = await c.filas(`SELECT id, nombre FROM extras WHERE negocio_id = ? AND id IN (${ms.map(() => '?').join(',')})`, [c.nid, ...ms.map((m) => m.extra_id)]);
            const nom = new Map(ns.map((n) => [Number(n['id']), String(n['nombre'])]));
            return ms.filter((m) => nom.has(m.extra_id)).map((m) => ({ producto_id: m.producto_id, nombre: nom.get(m.extra_id) }));
          })(),
          bonos: BONO_MINUTOS, bonos_modalidad: bonoModalidad,
          prioridad: { urgentes: pc.urgentes, urgente_min: pc.urgente_min, amarillo_min: pc.amarillo_min, naranja_min: pc.naranja_min },   // sección de prioridad y colores del tiempo que falta
          control: await (async () => { const cf = await cajaDe(c.nid, c.sid); return { activo: cf.control, puede_cancelar: puede(cf, yo, 'cancelar'), motivos: cf.control ? MOTIVOS : {} }; })(),   // cancelar con permiso y motivo
          interfaz: await interfazCocina(c.nid),   // interfaz por defecto de la pantalla (cada dispositivo puede elegir otra)
          horizontal: await cocinaHorizontalEn(c.nid, c.sid),   // comandas en una fila con scroll lateral
          tipos_pedido: (await configClienteDe(c.nid, c.sid)).modalidades,   // tipos de pedido que esta sucursal ofrece (el carril de un tipo apagado se oculta)
          carriles: await carrilesEn(c.nid, c.sid),            // carriles configurables (por defecto: Comer aquí / Para llevar)
          parrillas: { activo: parrillasOn, lista: ofrecidas.map((p) => ({ id: p.id, nombre: p.nombre, color: p.color, ver: p.ver, tipos: p.tipos })), seleccion, restringido: permitidas !== null },
        };
      }

      // ------------------------------------------------------------ POST
      exigirMetodo(req, 'POST');
      const datos = cuerpoJson(req);
      const accion = String(datos['accion'] ?? '');

      switch (accion) {
        case 'item': {
          const itemId = entero(datos['item_id']);
          const estado = String(datos['estado'] ?? '');
          const desde = datos['desde'] === undefined || datos['desde'] === null ? null : String(datos['desde']);
          if (!ESTADOS_ITEM.includes(estado) || (desde !== null && !ESTADOS_ITEM.includes(desde))) throw fallo('Estado no válido.');
          return enTransaccion(c, async (t) => {
            const f = (await t.filas('SELECT i.orden_id, i.categoria, i.producto_id, o.modalidad, o.estado AS orden_estado FROM orden_items i JOIN ordenes o ON o.id = i.orden_id WHERE i.id = ? AND o.negocio_id = ? FOR UPDATE', [itemId, t.nid]))[0];
            if (!f) throw fallo('Ese renglón ya no existe.', 404);
            if (!ESTADOS_ACTIVOS.includes(String(f['orden_estado']))) throw fallo('Ese pedido ya no está en cocina.', 409);
            // Con parrillas encendidas, un cocinero con parrillas asignadas solo cambia los platillos de las suyas.
            // La restricción vale solo cuando la pantalla está en una parrilla (vista general: se puede cambiar cualquier platillo).
            const permitidas = await parrillasPermitidas(t.nid, yo.id, yo.rol, c.sid);
            const vista = (Array.isArray(datos['parrillas']) ? (datos['parrillas'] as unknown[]).map(Number) : []).filter((id) => permitidas === null || permitidas.includes(id));
            if (vista.length > 0) {
              const pid = parrillaDeRenglon(await parrillasDe(t.nid), f['categoria'], f['producto_id'] === null ? null : Number(f['producto_id']), String(f['modalidad']));
              if (pid === null || !vista.includes(pid)) throw fallo('Ese platillo no es de la parrilla que estás viendo.', 403);
            }
            // Si la otra tablet ya lo cambió (desde ≠ estado actual), no se pisa: se avisa.
            const r = await t.ejecutar(`UPDATE orden_items SET estado = ? WHERE id = ?${desde !== null ? ' AND estado = ?' : ''}`, desde !== null ? [estado, itemId, desde] : [estado, itemId]);
            const ordenEstado = await actualizarEstadoOrden(t, Number(f['orden_id']));
            return { ok: true, cambio: r.changedRows > 0, orden_estado: ordenEstado };
          });
        }

        case 'todo_listo': {
          const ordenId = entero(datos['orden_id']);
          const estacionId = entero(datos['estacion_id']);
          return enTransaccion(c, async (t) => {
            const o = (await t.filas('SELECT estado FROM ordenes WHERE id = ? AND negocio_id = ? FOR UPDATE', [ordenId, t.nid]))[0];
            if (!o) throw fallo('Ese pedido ya no existe.', 404);
            if (!ESTADOS_ACTIVOS.includes(String(o['estado']))) throw fallo('Ese pedido ya no está en cocina.', 409);
            let marcados = 0;
            if (await parrillasActivas(t.nid, c.sid)) {
              // Con parrillas: se marcan los renglones de las parrillas elegidas (y solo las que este usuario puede tocar).
              const permitidas = await parrillasPermitidas(t.nid, yo.id, yo.rol, c.sid);
              const todas = await parrillasDe(t.nid);
              const pedidas = Array.isArray(datos['parrillas']) ? (datos['parrillas'] as unknown[]).map(Number) : [];
              const objetivo = new Set(pedidas.filter((id) => todas.some((p) => p.id === id) && (permitidas === null || permitidas.includes(id))));
              const rens = await t.filas("SELECT i.id, i.categoria, i.producto_id, o.modalidad FROM orden_items i JOIN ordenes o ON o.id = i.orden_id WHERE i.orden_id = ? AND i.estado <> 'listo'", [ordenId]);
              const ids = rens.filter((x) => {
                const pid = parrillaDeRenglon(todas, x['categoria'], x['producto_id'] === null ? null : Number(x['producto_id']), String(x['modalidad']));
                if (objetivo.size > 0) return pid !== null && objetivo.has(pid);
                return true;   // vista general: todo el pedido
              }).map((x) => Number(x['id']));
              if (ids.length) marcados = (await t.ejecutar(`UPDATE orden_items SET estado = 'listo' WHERE id IN (${ids.map(() => '?').join(',')})`, ids)).changedRows;
            } else {
              marcados = (await t.ejecutar(
                `UPDATE orden_items SET estado = 'listo' WHERE orden_id = ? AND estado <> 'listo' AND (? = 0 OR estacion_id = ? OR estacion_id IS NULL)`,
                [ordenId, estacionId, estacionId],
              )).changedRows;
            }
            const ordenEstado = await actualizarEstadoOrden(t, ordenId);
            return { ok: true, marcados, orden_estado: ordenEstado };
          });
        }

        case 'mover_listas': {
          // Cocina confirma que el pedido (todo listo) pasa a "listas para entregar".
          const ordenId = entero(datos['orden_id']);
          return enTransaccion(c, async (t) => {
            const o = (await t.filas('SELECT estado FROM ordenes WHERE id = ? AND negocio_id = ? FOR UPDATE', [ordenId, t.nid]))[0];
            if (!o) throw fallo('Ese pedido ya no existe.', 404);
            if (!ESTADOS_ACTIVOS.includes(String(o['estado']))) throw fallo('Ese pedido ya no está en cocina.', 409);
            const faltan = (await t.filas("SELECT COUNT(*) AS n FROM orden_items WHERE orden_id = ? AND estado <> 'listo'", [ordenId]))[0];
            if (Number(faltan?.['n']) > 0) throw fallo('Todavía faltan renglones por marcar como listos.', 409);
            await t.ejecutar("UPDATE ordenes SET estado = 'lista' WHERE id = ? AND negocio_id = ?", [ordenId, t.nid]);
            return { ok: true, orden_estado: 'lista' };
          });
        }

        case 'regresar_cocina':
          // Deshacer "Mover a listas para entregar": vuelve a cocina (con todos los renglones listos).
          await c.ejecutar("UPDATE ordenes SET estado = 'preparando' WHERE id = ? AND negocio_id = ? AND estado = 'lista'", [entero(datos['orden_id']), c.nid]);
          return { ok: true, orden_estado: 'preparando' };

        case 'cantidad':
          // Si SUBE y el renglón ya estaba preparándose/listo, lo agregado va como renglón nuevo pendiente.
          return { ok: true, ...(await cambiarCantidad(c, entero(datos['item_id']), entero(datos['cantidad']))) };

        case 'quitar_item':
          // Caso extraordinario: se acabó un producto y se quita del pedido.
          return enTransaccion(c, async (t) => {
            const cfgC = await cajaDe(t.nid, t.sid);
            const itemId = entero(datos['item_id']);
            const m = await revisarCancelacion(t, yo, cfgC, datos);   // null = control apagado
            const it = m ? (await t.filas('SELECT orden_id, nombre_producto, cantidad * (precio_unitario + extras_precio) AS linea FROM orden_items WHERE id = ?', [itemId]))[0] : undefined;
            const r = await quitarRenglon(t, itemId);
            if (m && it) await anotarCancelacion(t, yo, m, { orden_id: Number(it['orden_id']), item_id: itemId, monto: Number(it['linea']), detalle: String(it['nombre_producto']) });
            return { ok: true, ...r };
          });

        case 'mesa': {
          // Cambia (o quita) la mesa de un pedido que sigue en curso.
          const mesa = await leerMesa(c, datos['mesa_id'], datos['confirmar_reserva'] === true);
          await c.ejecutar(
            "UPDATE ordenes SET mesa_id = ?, mesa = ?, mesa_zona = ? WHERE id = ? AND negocio_id = ? AND sucursal_id = ? AND estado IN ('nueva','preparando','lista','entregada')",
            [mesa?.id ?? null, mesa?.nombre ?? null, mesa?.zona ?? null, entero(datos['orden_id']), c.nid, c.sid],
          );
          return { ok: true, mesa: mesa?.nombre ?? null };
        }

        case 'modalidad': {
          const mod = leerModalidad(datos['modalidad']);
          const oid = entero(datos['orden_id']);
          const ya = (await c.filas("SELECT modalidad, telefono FROM ordenes WHERE id = ? AND negocio_id = ? AND estado IN ('nueva','preparando','lista')", [oid, c.nid]))[0];
          if (!ya) throw fallo('Ese pedido ya no se puede editar.');
          // Seguir en el mismo tipo solo se permite para corregir los datos de un pedido a domicilio
          if (!(await configClienteDe(c.nid, c.sid)).modalidades.includes(mod) && ya['modalidad'] !== mod) throw fallo('Ese tipo de pedido no está disponible en esta sucursal.');
          let direccion: string | null = null, referencias: string | null = null, telefono: unknown = ya['telefono'];
          let dom: Domicilio | null = null;
          if (mod === 'domicilio') {
            dom = leerDomicilio(datos);
            direccion = dom.direccion;
            referencias = String(datos['referencias'] ?? '').trim() || null;
            if (referencias !== null && referencias.length > 255) throw fallo('Las referencias no pueden pasar de 255 caracteres.');
            let dig = String(datos['telefono'] ?? telefono ?? '').replace(/\D+/g, '');
            if (dig.length === 12 && dig.startsWith('52')) dig = dig.slice(2);
            if (!/^\d{10}$/.test(dig)) throw fallo('Para un pedido a domicilio escribe el teléfono del cliente (10 dígitos).');
            telefono = dig;
          }
          await c.ejecutar("UPDATE ordenes SET modalidad = ?, direccion = ?, referencias = ?, telefono = ?, dom_calle = ?, dom_numero = ?, dom_colonia = ?, dom_municipio = ?, dom_lat = ?, dom_lng = ? WHERE id = ? AND negocio_id = ? AND estado IN ('nueva','preparando','lista')", [mod, direccion, referencias, telefono, dom?.calle ?? null, dom?.numero ?? null, dom?.colonia ?? null, dom?.municipio ?? null, dom?.lat ?? null, dom?.lng ?? null, oid, c.nid]);
          await recalcularTotal(c, oid);   // suma o quita el envío (y respeta el envío gratis)
          return { ok: true, modalidad: mod };
        }

        case 'programar': {
          // Cambia (o quita) la hora a la que el cliente quiere su pedido.
          const hora = await calcularHoraPrometida(c, datos);
          await c.ejecutar("UPDATE ordenes SET hora_prometida = ?, activada_en = NULL WHERE id = ? AND negocio_id = ? AND estado IN ('nueva','preparando','lista')", [hora, entero(datos['orden_id']), c.nid]);
          return { ok: true, hora_prometida: hora };
        }

        case 'reabrir_entregada':
          // Ya se entregó y el cliente quiere agregar algo: se reabre con prioridad sobre todos.
          if (yo.rol !== 'admin' && yo.rol !== 'gerente' && !(await permisosDe(yo.id)).includes('entregadas_reabrir')) throw fallo('No tienes permiso para reabrir pedidos entregados. Pídelo al administrador.', 403);
          await reabrirEntregada(c, entero(datos['orden_id']));
          req.resumenBitacora = 'Reabrió un pedido ya entregado';
          return { ok: true, orden_estado: 'lista' };

        case 'cancelar':
          return enTransaccion(c, async (t) => {
            const m = await revisarCancelacion(t, yo, await cajaDe(t.nid, t.sid), datos);
            const oid = entero(datos['orden_id']);
            const tot = m ? Number((await t.filas('SELECT total FROM ordenes WHERE id = ? AND negocio_id = ?', [oid, t.nid]))[0]?.['total'] ?? 0) : 0;
            await cancelarOrden(t, oid);
            if (m) await anotarCancelacion(t, yo, m, { orden_id: oid, monto: tot, detalle: 'Pedido completo' });
            return { ok: true, orden_estado: 'cancelada' };
          });

        case 'cerrar':
          // La cocina olvidó marcar: se da por entregado todo el pedido.
          await cerrarOrden(c, entero(datos['orden_id']));
          return { ok: true, orden_estado: 'entregada' };

        case 'entregar': {
          // El pedido ya se le dio al cliente (solo si está "lista" en cocina).
          const ordenId = entero(datos['orden_id']);
          await enTransaccion(c, async (t) => {
            const o = (await t.filas('SELECT estado FROM ordenes WHERE id = ? AND negocio_id = ? FOR UPDATE', [ordenId, t.nid]))[0];
            if (!o) throw fallo('Ese pedido ya no existe.', 404);
            if (o['estado'] !== 'lista') throw fallo('El pedido todavía no está listo en cocina.', 409);
            await registrarEntrega(t, ordenId);
            await t.ejecutar("UPDATE ordenes SET estado = 'entregada', prioritario = 0 WHERE id = ? AND negocio_id = ?", [ordenId, t.nid]);
          });
          return { ok: true, orden_estado: 'entregada' };
        }

        case 'reabrir': {
          // Regresa TODO el pedido a "pendiente" (ej. el cliente quiere cambiar algo).
          const ordenId = entero(datos['orden_id']);
          return enTransaccion(c, async (t) => {
            const o = (await t.filas('SELECT estado FROM ordenes WHERE id = ? AND negocio_id = ? FOR UPDATE', [ordenId, t.nid]))[0];
            if (!o) throw fallo('Ese pedido ya no existe.', 404);
            if (!ESTADOS_ACTIVOS.includes(String(o['estado']))) throw fallo('Ese pedido ya no está en cocina.', 409);
            await t.ejecutar("UPDATE orden_items SET estado = 'pendiente' WHERE orden_id = ?", [ordenId]);
            if (o['estado'] === 'lista') await hacerPrioritaria(t, ordenId); // estaba lista para entregar y la regresan a cocina: prioridad
            const ordenEstado = await actualizarEstadoOrden(t, ordenId);
            return { ok: true, orden_estado: ordenEstado };
          });
        }

        default:
          throw fallo('Acción no reconocida.');
      }
    },
  });
}
