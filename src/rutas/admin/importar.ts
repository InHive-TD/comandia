/**
 * Carga masiva de platillos desde el portal (dueño y gerente).
 *
 *   GET  /admin/productos-plantilla → descarga la plantilla .xlsx (con las listas de la empresa)
 *   POST /admin/productos-importar  → multipart: planilla (.xlsx), fotos (.zip, opcional) y confirmar ("1" guarda, otro valor
 *                                      solo valida y devuelve la vista previa)
 *
 * La lógica (validar filas, ligar fotos, crear/actualizar) está en src/importacion.ts.
 */
import type { FastifyInstance } from 'fastify';
import { cuerpoJson, exigirMetodo, requerirGestion } from '../../auth.js';
import { fila } from '../../db.js';
import { ErrorHttp, fallo } from '../../errores.js';
import { aplicar, analizar, zipCorregido, SECCIONES, type Seccion } from '../../cargaCompleta.js';
import { generarLibro, zipEjemploFotos, type Modo } from '../../cargaCompletaPlantilla.js';
import { crearFaltantes } from '../../faltantes.js';
import { analizarFotos, aplicarFotos, zipFotosCorregido } from '../../fotosPlatillos.js';
import { aplicarCarga, analizarCarga, generarPlantilla, listasDeLaEmpresa, MAX_PLANILLA, MAX_ZIP } from '../../importacion.js';

export async function rutasAdminImportar(app: FastifyInstance): Promise<void> {
  /* Plantilla de Excel */
  app.get('/admin/productos-plantilla', async (req, reply) => {
    await requerirGestion(req);
    const xlsx = await generarPlantilla(await listasDeLaEmpresa(req.negocio.id));
    return reply
      .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('Content-Disposition', 'attachment; filename="plantilla-platillos.xlsx"')
      .header('Cache-Control', 'no-store')
      .send(xlsx);
  });

  /* Vista previa / importación */
  app.post('/admin/productos-importar', async (req) => {
    const yo = await requerirGestion(req);
    exigirMetodo(req, 'POST');
    if (!req.isMultipart()) throw fallo('Sube la planilla de Excel.');

    let planilla: Buffer | null = null, zip: Buffer | null = null, confirmar = false, destino = 0;
    try {
      for await (const parte of req.parts({ limits: { fileSize: MAX_ZIP, files: 2, fields: 6 } })) {
        if (parte.type === 'file') {
          const buf = await parte.toBuffer();
          if (parte.file.truncated) throw fallo(parte.fieldname === 'fotos' ? 'El ZIP pesa más de 120 MB. Divide la carga en varias.' : 'La planilla es demasiado pesada.');
          if (buf.length === 0) continue;
          if (parte.fieldname === 'planilla') planilla = buf;
          else if (parte.fieldname === 'fotos') zip = buf;
        } else if (parte.fieldname === 'confirmar') {
          confirmar = String(parte.value) === '1';
        } else if (parte.fieldname === 'sucursal') {
          destino = Math.trunc(Number(parte.value)) || 0;
        }
      }
    } catch (e) {
      if (e instanceof ErrorHttp) throw e;
      throw new ErrorHttp(413, 'validacion', 'Los archivos son demasiado pesados para enviarlos. Divide la carga en varias.');
    }
    if (!planilla) throw fallo('Elige la planilla de Excel (.xlsx).');
    if (planilla.length > MAX_PLANILLA) throw fallo('La planilla pesa más de 5 MB. ¿Seguro que no incluiste imágenes dentro del Excel? Las fotos van en el ZIP.');

    // El dueño puede cargar los platillos DIRECTO en una sucursal (quedan como propios de ella); el gerente siempre carga en la suya.
    let alcance = yo.alcance;
    if (alcance === null && destino > 0) {
      const ok = await fila('SELECT id FROM sucursales WHERE id = ? AND negocio_id = ?', [destino, req.negocio.id]);
      if (!ok) throw fallo('Esa sucursal no existe.');
      alcance = destino;
    }
    const ctx = { nid: req.negocio.id, alcance };
    const analisis = await analizarCarga(ctx, planilla, zip);
    if (!confirmar) return { ok: true, confirmado: false, ...analisis.resultado };
    return { ok: true, confirmado: true, ...(await aplicarCarga(ctx, analisis)) };
  });

  /* Crear lo que la planilla nombra y aún no existe (modificadores, parrillas…). Después la pantalla vuelve a validar. */
  app.post('/admin/faltantes-crear', async (req) => {
    const yo = await requerirGestion(req);
    exigirMetodo(req, 'POST');
    const d = cuerpoJson(req);
    let alcance = yo.alcance;
    const destino = Math.trunc(Number(d['sucursal'])) || 0;
    if (alcance === null && destino > 0) {
      if (!(await fila('SELECT id FROM sucursales WHERE id = ? AND negocio_id = ?', [destino, req.negocio.id]))) throw fallo('Esa sucursal no existe.');
      alcance = destino;
    }
    return { ok: true, ...(await crearFaltantes({ nid: req.negocio.id, alcance }, d['items'])) };
  });

  /* «Solo fotos»: un ZIP sin planilla, ligado a los platillos que ya existen (vista previa → confirmar), o el ZIP con nombres corregidos */
  const leerZipSolo = async (req: import('fastify').FastifyRequest): Promise<{ zip: Buffer; confirmar: boolean; corregir: boolean }> => {
    if (!req.isMultipart()) throw fallo('Sube el ZIP de fotos.');
    let zip: Buffer | null = null, confirmar = false, corregir = false;
    try {
      for await (const parte of req.parts({ limits: { fileSize: MAX_ZIP, files: 1, fields: 4 } })) {
        if (parte.type === 'file') {
          const buf = await parte.toBuffer();
          if (parte.file.truncated) throw fallo('El ZIP pesa más de 120 MB. Divide la carga en varias.');
          if (buf.length) zip = buf;
        } else if (parte.fieldname === 'confirmar') confirmar = String(parte.value) === '1';
        else if (parte.fieldname === 'corregir') corregir = String(parte.value) === '1';
      }
    } catch (e) { if (e instanceof ErrorHttp) throw e; throw new ErrorHttp(413, 'validacion', 'El ZIP es demasiado pesado. Divide la carga en varias.'); }
    if (!zip) throw fallo('Elige el ZIP de fotos.');
    return { zip, confirmar, corregir };
  };
  app.post('/admin/fotos-platillos', async (req, reply) => {
    const yo = await requerirGestion(req);
    exigirMetodo(req, 'POST');
    const { zip, confirmar, corregir } = await leerZipSolo(req);
    const ctx = { nid: req.negocio.id, alcance: yo.alcance };
    if (corregir) {
      const r = await zipFotosCorregido(ctx, zip);
      return reply.header('Content-Type', 'application/zip').header('Content-Disposition', 'attachment; filename="fotos_con_nombres_corregidos.zip"').header('X-Cambios', String(r.cambios)).header('Cache-Control', 'no-store').send(r.zip);
    }
    const a = await analizarFotos(ctx, zip);
    if (!confirmar) return { ok: true, ...a.resultado };
    return { ok: true, ...(await aplicarFotos(ctx, a)) };
  });

  /* ---- Carga completa (libro único): plantilla vacía, ejemplo, exportación ---- */
  app.get('/admin/carga-completa-plantilla', async (req, reply) => {
    const yo = await requerirGestion(req);
    const modo = String((req.query as Record<string, unknown>)['modo'] ?? 'vacia');
    if (!['vacia', 'ejemplo', 'exportar'].includes(modo)) throw fallo('Modo no válido.');
    const xlsx = await generarLibro(modo as Modo, req.negocio.id, yo.alcance);
    const nombre = { vacia: 'Comandia_carga_completa_plantilla', ejemplo: 'Comandia_carga_completa_EJEMPLO', exportar: 'Comandia_carga_completa_mis_datos' }[modo as Modo];
    return reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').header('Content-Disposition', `attachment; filename="${nombre}.xlsx"`).header('Cache-Control', 'no-store').send(xlsx);
  });
  app.get('/admin/carga-completa-fotos-ejemplo', async (req, reply) => {
    await requerirGestion(req);
    return reply.header('Content-Type', 'application/zip').header('Content-Disposition', 'attachment; filename="Comandia_carga_completa_fotos_EJEMPLO.zip"').header('Cache-Control', 'no-store').send(await zipEjemploFotos());
  });
  /* ZIP con las fotos renombradas como las espera el importador (casadas por nombre + sugeridas por parecido) */
  app.post('/admin/carga-completa-fotos-corregir', async (req, reply) => {
    const yo = await requerirGestion(req);
    exigirMetodo(req, 'POST');
    if (!req.isMultipart()) throw fallo('Sube el libro y el ZIP de fotos.');
    let planilla: Buffer | null = null, zip: Buffer | null = null;
    try {
      for await (const parte of req.parts({ limits: { fileSize: MAX_ZIP, files: 2, fields: 4 } })) {
        if (parte.type !== 'file') continue;
        const buf = await parte.toBuffer();
        if (parte.file.truncated) throw fallo('Un archivo es demasiado pesado.');
        if (parte.fieldname === 'planilla') planilla = buf; else if (parte.fieldname === 'fotos') zip = buf;
      }
    } catch (e) { if (e instanceof ErrorHttp) throw e; throw new ErrorHttp(413, 'validacion', 'Los archivos son demasiado pesados.'); }
    if (!planilla || !zip) throw fallo('Sube el libro (para conocer los nombres de los platillos) y el ZIP de fotos.');
    const A = await analizar({ nid: req.negocio.id, alcance: yo.alcance, usuarioId: yo.id }, planilla, zip, 'menu');
    const r = await zipCorregido(A, zip);
    return reply.header('Content-Type', 'application/zip').header('Content-Disposition', 'attachment; filename="fotos_con_nombres_corregidos.zip"').header('X-Cambios', String(r.cambios.length)).header('Cache-Control', 'no-store').send(r.zip);
  });
  app.post('/admin/carga-completa', async (req) => {
    const yo = await requerirGestion(req);
    exigirMetodo(req, 'POST');
    if (!req.isMultipart()) throw fallo('Sube el libro de Excel.');
    let planilla: Buffer | null = null, zip: Buffer | null = null, confirmar = false, seccion: Seccion = 'todo', destino = 0, crearInsumos = false;
    try {
      for await (const parte of req.parts({ limits: { fileSize: MAX_ZIP, files: 2, fields: 8 } })) {
        if (parte.type === 'file') {
          const buf = await parte.toBuffer();
          if (parte.file.truncated) throw fallo(parte.fieldname === 'fotos' ? 'El ZIP pesa más de 120 MB. Divide la carga en varias.' : 'El libro es demasiado pesado.');
          if (buf.length === 0) continue;
          if (parte.fieldname === 'planilla') planilla = buf; else if (parte.fieldname === 'fotos') zip = buf;
        } else if (parte.fieldname === 'confirmar') confirmar = String(parte.value) === '1';
        else if (parte.fieldname === 'crear_insumos') crearInsumos = String(parte.value) === '1';
        else if (parte.fieldname === 'seccion') { const v = String(parte.value) as Seccion; if (SECCIONES.includes(v)) seccion = v; }
        else if (parte.fieldname === 'sucursal') destino = Math.trunc(Number(parte.value)) || 0;
      }
    } catch (e) {
      if (e instanceof ErrorHttp) throw e;
      throw new ErrorHttp(413, 'validacion', 'Los archivos son demasiado pesados para enviarlos. Divide la carga en varias.');
    }
    if (!planilla) throw fallo('Elige el libro de Excel (.xlsx).');
    if (planilla.length > MAX_PLANILLA) throw fallo('El libro pesa más de 5 MB. ¿Seguro que no incluiste imágenes dentro del Excel? Las fotos van en el ZIP.');
    let alcance = yo.alcance;
    if (alcance === null && destino > 0) {
      const ok = await fila('SELECT id FROM sucursales WHERE id = ? AND negocio_id = ?', [destino, req.negocio.id]);
      if (!ok) throw fallo('Esa sucursal no existe.');
      alcance = destino;
    }
    const ctx = { nid: req.negocio.id, alcance, usuarioId: yo.id };
    const A = await analizar(ctx, planilla, zip, seccion, { crearInsumos });
    const resumen = {
      seccion, errores: A.errores, avisos: A.avisos, fotos: A.fotos,
      menu: A.menu.map((p) => ({ fila: p.fila, nombre: p.nombre, categoria: p.categoria, precio: p.precio, accion: p.idExistente ? 'actualizar' : 'crear', foto: p.foto ?? (p.fotoActual ? 'conserva' : 'ninguna') })),
      categorias_nuevas: A.categoriasNuevas,
      modificadores_detalle: A.extras.map((x) => ({
        seccion: x.grupo, nombre: x.nombre, accion: x.idExistente ? 'actualizar' : 'crear', precio: x.precio, codigo: x.codigo,
        platillos: A.vinculos.filter((v) => v.extra === x.clave).length, recetas: A.recExtras.filter((v) => v.extra === x.clave).length,
      })),
      modificadores: { total: A.extras.length, nuevos: A.extras.filter((x) => !x.idExistente).length, vinculos: A.vinculos.length, recetas: A.recExtras.length },
      insumos: A.insumosVista ? { crear: A.insumosVista.crear, actualizar: A.insumosVista.actualizar, categorias_nuevas: A.insumosVista.categorias_nuevas, proveedores_nuevos: A.insumosVista.proveedores_nuevos } : null,
      insumos_auto: A.insumosAuto,
      recetas: { platillos: A.recetasPlatillos, lineas: A.recetasLineas, preparaciones_lineas: A.preparacionesLineas },
    };
    if (!confirmar) return { ok: true, confirmado: false, ...resumen };
    if (A.errores.length > 0) throw fallo(`No se guardó nada: hay ${A.errores.length} error(es) por corregir (revisa la vista previa).`);
    const r = await aplicar(ctx, A);
    return { ok: true, confirmado: true, ...resumen, avisos: A.avisos, resultado: r };
  });
}
