/**
 * Recetas (inventario nivel completo; requiere inventario_activo + inventario_recetas y es solo del administrador).
 * Jerarquía: insumo (con su unidad y costo) → receta del platillo / del modificador → descuento al vender.
 *
 *   GET  /admin/recetas  → { insumos, platillos: [{ id, nombre, categoria, precio, lineas }], extras: [{ id, nombre, grupo, lineas }] }
 *   POST { accion: 'receta_platillo', producto_id, lineas: [{ insumo_id, cantidad }] }          (reemplaza la receta completa)
 *   POST { accion: 'receta_extra', extra_id, lineas: [{ insumo_id, cantidad, modo: 'suma' | 'resta' }] }
 *
 * Cada ingrediente lleva su unidad (cualquiera compatible con la del insumo) y un % opcional de merma. Un modificador «suma»
 * insumos (con queso) o «resta» (sin cebolla: lo que la receta del platillo llevaba y ya no se gasta).
 */
import type { FastifyInstance } from 'fastify';
import { cuerpoJson, exigirMetodo, requerirGestion } from '../../auth.js';
import { fila, filas, transaccion } from '../../db.js';
import { ErrorHttp, fallo } from '../../errores.js';
import { entero } from '../../util.js';
import { convertirInsumo, leerEquiv } from '../../unidades.js';
import { CFG_DEFECTO, cargarInsumos, cargarPreps, costoDeLineas, guardarCfgInv, leerCfgInv, type LineaReceta } from '../../recetario.js';
import { contexto } from '../../ordenes.js';
import { envasesEstado } from '../../insumosUrgentes.js';
import { aplicarRecetas, plantillaRecetas, vistaPrevia, type Decisiones } from '../../recetasImportar.js';

interface Linea { insumo: number; cantidad: number; unidad: string | null; merma: number; modo: 'suma' | 'resta' }

export async function rutasAdminRecetas(app: FastifyInstance): Promise<void> {
  app.route({
    method: ['GET', 'POST'],
    url: '/admin/recetas',
    handler: async (req) => {
      const yo = await requerirGestion(req);
      const nid = req.negocio.id;
      if (yo.alcance !== null) throw new ErrorHttp(403, 'sin_permiso', 'Las recetas las edita el administrador de la empresa.');
      const aj = async (clave: string) => String((await fila('SELECT valor FROM ajustes WHERE negocio_id = ? AND clave = ?', [nid, clave]))?.['valor'] ?? '');
      if ((await aj('inventario_activo')) !== '1' || (await aj('inventario_recetas')) !== '1') {
        throw new ErrorHttp(403, 'modulo_apagado', 'Las recetas no están activadas para esta empresa.');
      }
      const c = { ...contexto(req), sid: 0 };
      const aLin = (f: Record<string, unknown>) => ({ insumo_id: Number(f['insumo_id']), cantidad: Number(f['cantidad']), unidad: f['unidad'] === null || f['unidad'] === undefined ? null : String(f['unidad']), merma: Number(f['merma'] ?? 0) });

      if (req.method === 'GET') {
        const ins = await cargarInsumos(c); const prep = await cargarPreps(c);
        const insumos = await filas('SELECT id, nombre, categoria, unidad, costo, preparacion, rendimiento, pieza_gramos, densidad, equiv, merma_pct FROM inv_insumos WHERE negocio_id = ? AND activo = 1 ORDER BY nombre', [nid]);
        const prods = await filas(
          `SELECT p.id, p.nombre, p.precio, c.id AS categoria_id, c.nombre AS categoria
             FROM productos p JOIN categorias c ON c.id = p.categoria_id
            WHERE p.negocio_id = ? ORDER BY c.orden, c.id, p.orden, p.nombre`, [nid]);
        const rp = new Map<number, ReturnType<typeof aLin>[]>();
        for (const r of await filas('SELECT r.producto_id, r.insumo_id, r.cantidad, r.unidad, r.merma FROM inv_recetas r JOIN productos p ON p.id = r.producto_id WHERE p.negocio_id = ?', [nid])) {
          const k = Number(r['producto_id']); rp.set(k, [...(rp.get(k) ?? []), aLin(r)]);
        }
        const rs = new Map<number, Record<number, ReturnType<typeof aLin>[]>>();
        for (const r of await filas('SELECT r.producto_id, r.sucursal_id, r.insumo_id, r.cantidad, r.unidad, r.merma FROM inv_receta_sucursal r JOIN productos p ON p.id = r.producto_id WHERE p.negocio_id = ?', [nid])) {
          const k = Number(r['producto_id']); const m = rs.get(k) ?? {}; const sk = Number(r['sucursal_id']); m[sk] = [...(m[sk] ?? []), aLin(r)]; rs.set(k, m);
        }
        const exs = await filas('SELECT id, nombre, grupo, sucursal_id FROM extras WHERE negocio_id = ? ORDER BY orden, id', [nid]);
        const re = new Map<number, { insumo_id: number; cantidad: number; unidad: string | null; modo: string }[]>();
        for (const r of await filas('SELECT r.extra_id, r.insumo_id, r.cantidad, r.unidad, r.modo FROM inv_receta_extras r JOIN extras e ON e.id = r.extra_id WHERE e.negocio_id = ?', [nid])) {
          const k = Number(r['extra_id']);
          re.set(k, [...(re.get(k) ?? []), { insumo_id: Number(r['insumo_id']), cantidad: Number(r['cantidad']), unidad: r['unidad'] === null ? null : String(r['unidad']), modo: String(r['modo']) }]);
        }
        const aReceta = (l: ReturnType<typeof aLin>): LineaReceta => ({ insumo: l.insumo_id, cantidad: l.cantidad, unidad: l.unidad, merma: l.merma });
        const costoDe = (ls: ReturnType<typeof aLin>[]) => Math.round(costoDeLineas(ls.map(aReceta), ins, prep) * 10000) / 10000;
        const sucursales = (await filas('SELECT id, nombre FROM sucursales WHERE negocio_id = ? ORDER BY id', [nid])).map((x) => ({ id: Number(x['id']), nombre: String(x['nombre']) }));
        return {
          ok: true,
          cfg: await leerCfgInv(c),
          envases_estado: await envasesEstado(c.nid),
          sucursales,
          // listas para crear desde Recetas (platillo, preparado, modificador) sin salir de la pantalla
          categorias_menu: (await filas('SELECT id, nombre FROM categorias WHERE negocio_id = ? ORDER BY orden, id', [nid])).map((x) => ({ id: Number(x['id']), nombre: String(x['nombre']) })),
          categorias_insumo: (await filas('SELECT nombre FROM inv_categorias WHERE negocio_id = ? ORDER BY nombre', [nid])).map((x) => String(x['nombre'])),
          tipos_extra: (await filas('SELECT nombre FROM extra_grupos WHERE negocio_id = ? ORDER BY orden, nombre', [nid])).map((x) => String(x['nombre'])),
          insumos: insumos.map((i) => ({ id: Number(i['id']), nombre: i['nombre'], categoria: i['categoria'] ?? null, unidad: i['unidad'], costo: Number(i['costo']), preparacion: Number(i['preparacion']) === 1, merma_pct: Number(i['merma_pct']), rendimiento: i['rendimiento'] === null ? null : Number(i['rendimiento']), pieza_gramos: i['pieza_gramos'] === null ? null : Number(i['pieza_gramos']), densidad: i['densidad'] === null ? null : Number(i['densidad']), equiv: leerEquiv(i['equiv']), lineas: (prep.get(Number(i['id'])) ?? []).map((l) => ({ insumo_id: l.insumo, cantidad: l.cantidad, unidad: l.unidad, merma: l.merma })) })),
          platillos: prods.map((p) => { const ls = rp.get(Number(p['id'])) ?? []; const precio = Number(p['precio']); const costo = costoDe(ls); return { id: Number(p['id']), nombre: p['nombre'], precio, categoria_id: Number(p['categoria_id']), categoria: p['categoria'], lineas: ls, por_sucursal: rs.get(Number(p['id'])) ?? {}, costo, margen: ls.length && precio > 0 ? Math.round(((precio - costo) / precio) * 100) : null }; }),
          extras: exs.map((x) => ({ id: Number(x['id']), nombre: x['nombre'], grupo: x['grupo'] ?? null, sucursal_id: x['sucursal_id'] === null ? null : Number(x['sucursal_id']), lineas: re.get(Number(x['id'])) ?? [] })),
        };
      }

      exigirMetodo(req, 'POST');
      const d = cuerpoJson(req);
      const accion = String(d['accion'] ?? '');
      // Con Recetas apagado por la empresa solo se puede tocar el interruptor y sus ajustes: lo demás (editar, importar) queda detenido, pero lo guardado se conserva.
      if (accion !== 'config' && !(await leerCfgInv(c)).activo) throw new ErrorHttp(409, 'recetas_apagadas', 'Recetas está apagado. Actívalo en Ajustes para editar recetas.');
      const insumosMapa = new Map((await filas('SELECT id, unidad, preparacion, pieza_gramos, densidad, equiv FROM inv_insumos WHERE negocio_id = ? AND activo = 1', [nid])).map((i) => [Number(i['id']), { densidad: i['densidad'] === null ? null : Number(i['densidad']), equiv: leerEquiv(i['equiv']), unidad: String(i['unidad']), preparacion: Number(i['preparacion']) === 1, gramos: i['pieza_gramos'] === null ? null : Number(i['pieza_gramos']) }]));
      const leerLineas = (conModo: boolean): Linea[] => {
        const crudas = Array.isArray(d['lineas']) ? (d['lineas'] as Record<string, unknown>[]).slice(0, 80) : [];
        const porInsumo = new Map<number, Linea>();
        for (const l of crudas) {
          const insumo = entero(l['insumo_id']);
          const cantidad = Number(String(l['cantidad'] ?? '').replace(',', '.'));
          const merma = Number(String(l['merma'] ?? 0).replace(',', '.')) || 0;
          if (insumo <= 0 || !Number.isFinite(cantidad) || cantidad <= 0 || cantidad > 9_999_999) throw fallo('Cada ingrediente necesita un insumo y una cantidad mayor a 0.');
          if (merma < 0 || merma > 90) throw fallo('La merma va de 0 a 90 %.');
          const base = insumosMapa.get(insumo);
          if (!base) throw new ErrorHttp(404, 'validacion', 'Uno de los insumos ya no existe.');
          const uTxt = String(l['unidad'] ?? '').trim();
          const unidad = uTxt === '' || uTxt === base.unidad ? null : uTxt;
          if (unidad !== null && convertirInsumo(1, unidad, base.unidad, base) === null) throw fallo(`La unidad ${unidad} no es compatible con la del insumo (${base.unidad}).`);
          const modo = conModo && String(l['modo']) === 'resta' ? 'resta' : 'suma';
          const previo = porInsumo.get(insumo);
          if (previo && previo.modo === modo && previo.unidad === unidad) previo.cantidad += cantidad;
          else if (!previo) porInsumo.set(insumo, { insumo, cantidad, unidad, merma, modo });
          else throw fallo('Un mismo insumo no puede repetirse con unidades o modos distintos en la misma receta.');
        }
        return [...porInsumo.values()].map((l) => ({ ...l, cantidad: Math.round(l.cantidad * 1000) / 1000 }));
      };

      if (accion === 'receta_platillo') {
        const id = entero(d['producto_id']);
        if (!(await fila('SELECT id FROM productos WHERE id = ? AND negocio_id = ?', [id, nid]))) throw new ErrorHttp(404, 'validacion', 'Ese platillo ya no existe.');
        const sid = entero(d['sucursal_id']);
        if (sid > 0 && !(await fila('SELECT id FROM sucursales WHERE id = ? AND negocio_id = ?', [sid, nid]))) throw new ErrorHttp(404, 'validacion', 'Esa sucursal no existe.');
        const lineas = leerLineas(false);
        await transaccion(async (tx) => {
          if (sid > 0) {
            await tx.ejecutar('DELETE FROM inv_receta_sucursal WHERE producto_id = ? AND sucursal_id = ?', [id, sid]);
            for (const l of lineas) await tx.ejecutar('INSERT INTO inv_receta_sucursal (producto_id, sucursal_id, insumo_id, cantidad, unidad, merma) VALUES (?, ?, ?, ?, ?, ?)', [id, sid, l.insumo, l.cantidad, l.unidad, l.merma]);
          } else {
            await tx.ejecutar('DELETE FROM inv_recetas WHERE producto_id = ?', [id]);
            for (const l of lineas) await tx.ejecutar('INSERT INTO inv_recetas (producto_id, insumo_id, cantidad, unidad, merma) VALUES (?, ?, ?, ?, ?)', [id, l.insumo, l.cantidad, l.unidad, l.merma]);
          }
        });
        return { ok: true };
      }
      if (accion === 'receta_extra') {
        const id = entero(d['extra_id']);
        if (!(await fila('SELECT id FROM extras WHERE id = ? AND negocio_id = ?', [id, nid]))) throw new ErrorHttp(404, 'validacion', 'Ese modificador ya no existe.');
        const lineas = leerLineas(true);
        await transaccion(async (tx) => {
          await tx.ejecutar('DELETE FROM inv_receta_extras WHERE extra_id = ?', [id]);
          for (const l of lineas) await tx.ejecutar('INSERT INTO inv_receta_extras (extra_id, insumo_id, modo, cantidad, unidad) VALUES (?, ?, ?, ?, ?)', [id, l.insumo, l.modo, l.cantidad, l.unidad]);
        });
        return { ok: true };
      }
      if (accion === 'receta_prep') {
        const id = entero(d['insumo_id']);
        const base = insumosMapa.get(id);
        if (!base || !base.preparacion) throw new ErrorHttp(404, 'validacion', 'Esa preparación no existe. Márcala como «preparación» en Insumos.');
        const lineas = leerLineas(false);
        // Una preparación no puede llevarse a sí misma, ni directa ni por otra preparación (ciclo)
        const preps = await cargarPreps({ ...contexto(req), sid: 0 });
        preps.set(id, lineas.map((l) => ({ insumo: l.insumo, cantidad: l.cantidad, unidad: l.unidad, merma: l.merma })));
        const visita = (n: number, pila: Set<number>): boolean => {
          if (pila.has(n)) return true;
          pila.add(n);
          for (const l of preps.get(n) ?? []) if (visita(l.insumo, pila)) return true;
          pila.delete(n);
          return false;
        };
        if (visita(id, new Set())) throw fallo('Esa receta se llevaría a sí misma (una preparación no puede contener a otra que la contiene).');
        await transaccion(async (tx) => {
          await tx.ejecutar('DELETE FROM inv_prep_lineas WHERE prep_id = ?', [id]);
          for (const l of lineas) await tx.ejecutar('INSERT INTO inv_prep_lineas (prep_id, insumo_id, cantidad, unidad, merma) VALUES (?, ?, ?, ?, ?)', [id, l.insumo, l.cantidad, l.unidad, l.merma]);
        });
        return { ok: true };
      }
      if (accion === 'config') {
        const previa = await leerCfgInv(c);
        if (d['activo'] !== true) {   // apagar: se detiene todo lo que depende de Recetas y se CONSERVA su configuración para cuando se vuelva a encender
          await guardarCfgInv(c, { ...previa, activo: false });
          return { ok: true };
        }
        const cuando = (['apagado', 'enviar', 'listo', 'cobrar'] as const).find((x) => x === d['cuando']) ?? 'apagado';
        const obligatorias = d['obligatorias'] === true;
        const dias = Math.round(Number(d['dias_aviso']));
        if (cuando !== 'apagado' && obligatorias) {
          const sin = await filas('SELECT p.nombre FROM productos p WHERE p.negocio_id = ? AND NOT EXISTS (SELECT 1 FROM inv_recetas r WHERE r.producto_id = p.id) AND NOT EXISTS (SELECT 1 FROM inv_receta_sucursal r WHERE r.producto_id = p.id) ORDER BY p.nombre LIMIT 6', [nid]);
          if (sin.length) throw fallo(`Con recetas obligatorias todos los platillos necesitan receta. Faltan, por ejemplo: ${sin.slice(0, 5).map((x) => x['nombre']).join(', ')}${sin.length > 5 ? '…' : ''}.`, 409);
        }
        const prendiendo = cuando !== 'apagado' && (!previa.activo || previa.cuando === 'apagado' || previa.desde === null);   // al volver a encender, lo vendido mientras estuvo apagado no se descuenta después
        const desde = prendiendo ? String((await fila("SELECT DATE_FORMAT(NOW(), '%Y-%m-%d %H:%i:%s') AS n"))?.['n']) : previa.desde;
        await guardarCfgInv(c, { ...CFG_DEFECTO, activo: true, cuando, sin_stock: d['sin_stock'] === 'frenar' ? 'frenar' : 'permitir', obligatorias, dias_aviso: Number.isFinite(dias) && dias >= 1 && dias <= 60 ? dias : 3, desde });
        return { ok: true };
      }
      throw fallo('Acción no válida.');
    },
  });

  /* ---- Excel de recetas: plantilla y carga con vista previa ---- */
  const exigirDueno = async (req: Parameters<typeof requerirGestion>[0]): Promise<void> => {
    const yo = await requerirGestion(req);
    if (yo.alcance !== null) throw new ErrorHttp(403, 'sin_permiso', 'Las recetas las edita el administrador de la empresa.');
    const f = await filas("SELECT clave, valor FROM ajustes WHERE negocio_id = ? AND clave IN ('inventario_activo','inventario_recetas')", [req.negocio.id]);
    if (f.filter((x) => String(x['valor']) === '1').length !== 2) throw new ErrorHttp(403, 'modulo_apagado', 'Las recetas no están activadas para esta empresa.');
    if (!(await leerCfgInv(contexto(req))).activo) throw new ErrorHttp(409, 'recetas_apagadas', 'Recetas está apagado. Actívalo en Ajustes de Recetas.');
  };
  app.get('/admin/recetas-plantilla', async (req, reply) => {
    await exigirDueno(req);
    return reply
      .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('Content-Disposition', 'attachment; filename="plantilla-recetas.xlsx"')
      .header('Cache-Control', 'no-store')
      .send(await plantillaRecetas(req.negocio.id, (req.query as Record<string, string>)['blanco'] !== '1', Number((req.query as Record<string, string>)['sucursal']) || 0));
  });
  app.post('/admin/recetas-importar', async (req) => {
    await exigirDueno(req);
    if (!req.isMultipart()) throw fallo('Sube la planilla de Excel.');
    let planilla: Buffer | null = null, confirmar = false, decisiones: Decisiones = {};
    try {
      for await (const parte of req.parts({ limits: { fileSize: 50 * 1024 * 1024, files: 1, fields: 4 } })) {
        if (parte.type === 'file') {
          const buf = await parte.toBuffer();
          if (parte.file.truncated) throw fallo('La planilla es demasiado pesada (máximo 50 MB).');
          if (buf.length) planilla = buf;
        } else if (parte.fieldname === 'confirmar') confirmar = String(parte.value) === '1';
        else if (parte.fieldname === 'decisiones') { try { decisiones = JSON.parse(String(parte.value)) as Decisiones; } catch { decisiones = {}; } }
      }
    } catch (e) {
      if (e instanceof ErrorHttp) throw e;
      throw new ErrorHttp(413, 'validacion', 'La planilla es demasiado pesada para enviarla.');
    }
    if (!planilla) throw fallo('Elige la planilla de Excel (.xlsx).');
    if (!confirmar) return { ok: true, confirmado: false, ...(await vistaPrevia(req.negocio.id, planilla)) };
    return { ok: true, confirmado: true, ...(await aplicarRecetas(req.negocio.id, planilla, decisiones)) };
  });
}
