/**
 * Existencias por Excel: plantilla prellenada con los insumos de UNA sucursal, vista previa (antes → después) y aplicación.
 *
 *  - Modo «conteo»: la cantidad REEMPLAZA la existencia (inventario físico, apertura). Se registra como movimiento «conteo».
 *  - Modo «entrada»: la cantidad SE SUMA a la existencia (surtido, compra sin captura). Se registra como «compra» y crea su lote.
 *  - Siempre UNA sucursal: un gerente trabaja con la suya; el dueño la elige y es obligatoria.
 *  - La llave es el nombre del insumo (sin importar mayúsculas ni acentos). Cantidad vacía = no cambia. Control «básico» y los
 *    insumos deshabilitados en esa sucursal no se cuentan. Un nombre que no existe se omite y se avisa (con el parecido, si lo hay).
 *  - Con UN solo error no se guarda nada (duplicados, números inválidos, negativos); los omitidos no bloquean.
 */
import type ExcelJS from 'exceljs';
import { fila, filas, transaccion } from './db.js';
import { fallo } from './errores.js';
import { parecidoA } from './faltantes.js';
import { normalizar, textoCelda } from './importacion.js';
import { numeroDe } from './recetasImportar.js';
import { existenciaActual, lotePorCompra, mover } from './rutas/admin/inventario.js';

export type ModoExistencias = 'conteo' | 'entrada';
export const MODOS_EXISTENCIAS: ModoExistencias[] = ['conteo', 'entrada'];
const MAX_FILAS = 5000;
const redondo = (n: number, d: number): number => { const f = 10 ** d; return Math.round(n * f) / f; };

export function modoDe(v: unknown): ModoExistencias {
  const m = String(v ?? '');
  if (m !== 'conteo' && m !== 'entrada') throw fallo('Elige qué quieres hacer: Conteo (reemplaza la existencia) o Entrada (suma a la existencia).');
  return m;
}

/** Sucursal de trabajo: la del gerente, o la que el dueño eligió (obligatoria). */
export async function sucursalDeCarga(nid: number, alcance: number | null, pedida: unknown): Promise<{ id: number; nombre: string }> {
  const id = alcance ?? Math.trunc(Number(pedida)) ;
  if (!Number.isFinite(id) || id <= 0) throw fallo('Elige la sucursal donde se cargarán las existencias.');
  const s = await fila('SELECT id, nombre FROM sucursales WHERE id = ? AND negocio_id = ?', [id, nid]);
  if (!s) throw fallo('Esa sucursal no existe.');
  return { id: Number(s['id']), nombre: String(s['nombre']) };
}

/** «1,200.5» (comas de miles) y «1.5» o «1,5» (coma decimal) se leen bien; cualquier otra cosa da NaN. */
function leerCantidad(t: string): number {
  const x = t.replace(/[\s$]/g, '');
  return /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(x) ? Number(x.replace(/,/g, '')) : numeroDe(x);
}

interface InsumoFila { id: number; nombre: string; categoria: string; unidad: string; costo: number; control: string; minimo: number; actual: number; apagado: boolean }

/** Insumos que se pueden contar en esa sucursal (los generales y los propios de ella). */
async function insumosDe(nid: number, sid: number): Promise<InsumoFila[]> {
  const r = await filas(
    `SELECT i.id, i.nombre, COALESCE(i.categoria, 'Otros') AS categoria, i.unidad, i.costo, i.control, i.minimo,
            COALESCE((SELECT e.cantidad FROM inv_existencias e WHERE e.insumo_id = i.id AND e.sucursal_id = ?), 0) AS actual,
            (SELECT COUNT(*) FROM inv_insumo_off o WHERE o.insumo_id = i.id AND o.sucursal_id = ?) > 0 AS apagado
       FROM inv_insumos i
      WHERE i.negocio_id = ? AND i.activo = 1 AND (i.sucursal_id IS NULL OR i.sucursal_id = ?)
      ORDER BY (i.categoria IS NULL OR i.categoria = 'Otros'), i.categoria, i.nombre`,
    [sid, sid, nid, sid],
  );
  return r.map((x) => ({ id: Number(x['id']), nombre: String(x['nombre']), categoria: String(x['categoria']), unidad: String(x['unidad']), costo: Number(x['costo'] ?? 0), control: String(x['control'] ?? 'exacto'), minimo: Number(x['minimo'] ?? 0), actual: Number(x['actual']), apagado: Number(x['apagado']) === 1 }));
}

/* ------------------------------------------------------------------ */
/*  Plantilla                                                          */
/* ------------------------------------------------------------------ */
export async function plantillaExistencias(nid: number, alcance: number | null, sucursalPedida: unknown, modoPedido: unknown, conDatos = false): Promise<{ buffer: Buffer; nombre: string }> {
  const modo = modoDe(modoPedido);
  const suc = await sucursalDeCarga(nid, alcance, sucursalPedida);
  const insumos = (await insumosDe(nid, suc.id)).filter((i) => i.control === 'exacto' && !i.apagado);
  const { default: ExcelJSLib } = await import('exceljs');
  const libro = new ExcelJSLib.Workbook();
  libro.creator = 'Comandia';
  const ROJO = 'FFB3261E', GRIS = 'FF8A6D5B', MARRON = 'FF7A1F2B';

  const hi = libro.addWorksheet('Instrucciones', { views: [{ showGridLines: false }] });
  hi.getColumn(1).width = 110;
  const texto = [
    modo === 'conteo' ? 'CONTEO DE EXISTENCIAS' : 'ENTRADA DE EXISTENCIAS',
    `Sucursal: ${suc.nombre}`,
    '',
    modo === 'conteo'
      ? '• En la columna «Cantidad contada» escribe lo que hay en la sucursal. Esa cantidad REEMPLAZA la existencia que tiene el sistema.'
      : '• En la columna «Cantidad que entra» escribe lo que llegó. Esa cantidad SE SUMA a la existencia que tiene el sistema.',
    '• Una celda vacía significa «no cambia»: ese insumo no se toca.',
    '• No cambies el nombre del insumo (es la llave) ni los títulos de la fila 1. Puedes borrar las filas que no vayas a usar.',
    '• Las columnas «Categoría», «Unidad», «Existencia actual» y «Mínimo» son de referencia (el mínimo te ayuda a decidir; se cambia en el insumo): no se leen al importar.',
    '• La cantidad va en la unidad del insumo (la que dice la columna «Unidad»).',
    '• Los insumos de control básico y los deshabilitados en esta sucursal no aparecen.',
    '• Siempre verás una vista previa (antes → después) y no se guarda nada hasta que confirmes.',
  ];
  texto.forEach((t, i) => { const c = hi.getCell(i + 1, 1); c.value = t; c.alignment = { wrapText: true, vertical: 'top' }; if (i === 0) c.font = { bold: true, size: 16, color: { argb: MARRON } }; if (i === 1) c.font = { bold: true }; });

  const h = libro.addWorksheet('Existencias', { views: [{ state: 'frozen', ySplit: 1 }] });
  const cols: [string, number, boolean][] = [['Insumo', 34, true], ['Categoría', 18, false], ['Unidad', 10, false], ['Existencia actual', 16, false], ['Mínimo', 10, false], [modo === 'conteo' ? 'Cantidad contada' : 'Cantidad que entra', 18, true]];
  cols.forEach(([t, w, req], i) => {
    h.getColumn(i + 1).width = w;
    const c = h.getCell(1, i + 1); c.value = req ? `${t} *` : t;
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: req ? ROJO : GRIS } };
    c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  });
  h.getRow(1).height = 30;
  insumos.forEach((i, r) => {
    const f = r + 2;
    h.getCell(f, 1).value = i.nombre; h.getCell(f, 2).value = i.categoria; h.getCell(f, 3).value = i.unidad; h.getCell(f, 4).value = redondo(i.actual, 3); h.getCell(f, 5).value = redondo(i.minimo, 3);
    if (conDatos && modo === 'conteo') h.getCell(f, 6).value = redondo(i.actual, 3);   // «Exportar»: la cantidad ya viene con la existencia actual para editarla
    for (const c of [1, 2, 3, 4, 5]) h.getCell(f, c).font = { color: { argb: 'FF6F5F52' } };
    h.getCell(f, 6).numFmt = '#,##0.###';
    h.getCell(f, 6).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF8E1' } };
  });
  libro.views = [{ x: 0, y: 0, width: 20000, height: 12000, firstSheet: 0, activeTab: 1, visibility: 'visible' }];
  const limpio = normalizar(suc.nombre).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'sucursal';
  return { buffer: Buffer.from(await libro.xlsx.writeBuffer()), nombre: `${conDatos ? 'existencias' : modo === 'conteo' ? 'conteo-existencias' : 'entrada-existencias'}-${limpio}.xlsx` };
}

/* ------------------------------------------------------------------ */
/*  Lectura y vista previa                                             */
/* ------------------------------------------------------------------ */
export type AccionFila = 'cambia' | 'igual' | 'omitido' | 'error';
export interface ItemExistencias { fila: number; insumo: string; unidad: string; antes: number; cantidad: number | null; despues: number; diferencia: number; valor: number; accion: AccionFila; mensaje?: string; parecido?: string; _id?: number; _costo?: number }
export interface VistaExistencias {
  sucursal: { id: number; nombre: string }; modo: ModoExistencias;
  items: Omit<ItemExistencias, '_id' | '_costo'>[]; errores: { fila: number; mensaje: string }[]; avisos: string[];
  totales: { filas: number; cambian: number; iguales: number; omitidos: number; sin_cantidad: number; errores: number; valor: number };
}

async function analizar(nid: number, alcance: number | null, sucursalPedida: unknown, modoPedido: unknown, planilla: Buffer): Promise<{ vista: VistaExistencias; items: ItemExistencias[] }> {
  const modo = modoDe(modoPedido);
  const suc = await sucursalDeCarga(nid, alcance, sucursalPedida);
  const { default: ExcelJSLib } = await import('exceljs');
  const libro = new ExcelJSLib.Workbook();
  try { await libro.xlsx.load(planilla as unknown as ExcelJS.Buffer); } catch { throw fallo('No se pudo abrir el archivo. Verifica que sea un Excel (.xlsx).'); }
  const hoja = libro.worksheets.find((h) => normalizar(h.name) === 'existencias') ?? libro.worksheets.find((h) => normalizar(h.name) !== 'instrucciones');
  if (!hoja) throw fallo('No encontré la hoja «Existencias» en el archivo. Descarga la plantilla otra vez.');
  const hn = (t: string): string => normalizar(t.replace(/\*/g, '')).replace(/\s+/g, ' ').trim();
  let cNombre = 0, cCant = 0;
  hoja.getRow(1).eachCell((c, n) => {
    const t = hn(textoCelda(c.value));
    if (t === 'insumo' || t === 'nombre') cNombre ||= n;
    else if (t.startsWith('cantidad')) cCant ||= n;
  });
  if (!cNombre) throw fallo('Falta la columna «Insumo» en la fila 1. Descarga la plantilla otra vez.');
  if (!cCant) throw fallo(`Falta la columna «${modo === 'conteo' ? 'Cantidad contada' : 'Cantidad que entra'}» en la fila 1. Descarga la plantilla otra vez.`);

  const catalogo = await insumosDe(nid, suc.id);
  const porNombre = new Map(catalogo.map((i) => [normalizar(i.nombre), i]));
  const nombres = catalogo.map((i) => i.nombre);
  const items: ItemExistencias[] = [];
  const errores: { fila: number; mensaje: string }[] = [];
  const avisos: string[] = [];
  const vistos = new Map<string, number>();
  let leidas = 0, sinCantidad = 0;

  for (let n = 2; n <= hoja.rowCount; n++) {
    const r = hoja.getRow(n);
    const nom = textoCelda(r.getCell(cNombre).value).replace(/\s+/g, ' ').trim();
    const crudo = textoCelda(r.getCell(cCant).value).trim();
    if (nom === '' && crudo === '') continue;
    if (++leidas > MAX_FILAS) throw fallo(`El archivo tiene más de ${MAX_FILAS} filas. Divide la carga en varias.`);
    if (nom === '') { errores.push({ fila: n, mensaje: `Falta el nombre del insumo (la fila trae la cantidad «${crudo}»).` }); continue; }
    if (crudo === '') { sinCantidad++; continue; }                       // vacío = no cambia
    const clave = normalizar(nom);
    const base = { fila: n, insumo: nom, unidad: '', antes: 0, cantidad: null as number | null, despues: 0, diferencia: 0, valor: 0 };
    if (vistos.has(clave)) { errores.push({ fila: n, mensaje: `«${nom}» se repite (ya está en la fila ${vistos.get(clave)}). Cada insumo debe aparecer una sola vez.` }); items.push({ ...base, accion: 'error', mensaje: `Se repite (fila ${vistos.get(clave)})` }); continue; }
    vistos.set(clave, n);
    const cant = leerCantidad(crudo);
    const ins = porNombre.get(clave);
    if (!ins) {
      const p = parecidoA(nom, nombres, normalizar);
      items.push({ ...base, accion: 'omitido', mensaje: p ? `No existe. ¿Quisiste decir «${p}»? Corrige el nombre en el archivo.` : 'No existe en tus insumos: se omite.', parecido: p });
      continue;
    }
    base.insumo = ins.nombre; base.unidad = ins.unidad; base.antes = redondo(ins.actual, 3);
    if (ins.control !== 'exacto') { items.push({ ...base, accion: 'omitido', mensaje: 'Es de control básico: no se cuenta.' }); continue; }
    if (ins.apagado) { items.push({ ...base, accion: 'omitido', mensaje: `Está deshabilitado en ${suc.nombre}.` }); continue; }
    if (!Number.isFinite(cant)) { errores.push({ fila: n, mensaje: `«${ins.nombre}»: la cantidad «${crudo}» no es un número.` }); items.push({ ...base, accion: 'error', mensaje: `«${crudo}» no es un número` }); continue; }
    if (cant < 0) { errores.push({ fila: n, mensaje: `«${ins.nombre}»: la cantidad no puede ser negativa.` }); items.push({ ...base, accion: 'error', mensaje: 'Cantidad negativa' }); continue; }
    if (cant > 99999999) { errores.push({ fila: n, mensaje: `«${ins.nombre}»: la cantidad es demasiado grande.` }); items.push({ ...base, accion: 'error', mensaje: 'Cantidad demasiado grande' }); continue; }
    const c = redondo(cant, 3);
    const despues = modo === 'conteo' ? c : redondo(ins.actual + c, 3);
    const dif = redondo(despues - ins.actual, 3);
    items.push({ ...base, cantidad: c, despues, diferencia: dif, valor: redondo(dif * ins.costo, 2), accion: dif === 0 ? 'igual' : 'cambia', _id: ins.id, _costo: ins.costo });
  }
  if (leidas === 0) avisos.push('El archivo no trae ninguna fila con insumo.');
  else if (items.length === 0 && sinCantidad > 0) avisos.push('Ninguna fila trae cantidad: no hay nada que cambiar. Llena la columna de cantidad en los insumos que quieras actualizar.');
  const cuenta = (a: AccionFila): number => items.filter((i) => i.accion === a).length;
  const vista: VistaExistencias = {
    sucursal: suc, modo,
    items: items.map(({ _id: _a, _costo: _b, ...x }) => x),
    errores, avisos,
    totales: { filas: leidas, cambian: cuenta('cambia'), iguales: cuenta('igual'), omitidos: cuenta('omitido'), sin_cantidad: sinCantidad, errores: errores.length, valor: redondo(items.filter((i) => i.accion === 'cambia').reduce((a, i) => a + i.valor, 0), 2) },
  };
  return { vista, items };
}

export async function vistaPreviaExistencias(nid: number, alcance: number | null, sucursal: unknown, modo: unknown, planilla: Buffer): Promise<VistaExistencias> {
  return (await analizar(nid, alcance, sucursal, modo, planilla)).vista;
}

/* ------------------------------------------------------------------ */
/*  Aplicar                                                            */
/* ------------------------------------------------------------------ */
export async function aplicarExistencias(nid: number, alcance: number | null, usuario: number, sucursal: unknown, modo: unknown, planilla: Buffer): Promise<VistaExistencias & { aplicados: number }> {
  const { vista, items } = await analizar(nid, alcance, sucursal, modo, planilla);
  if (vista.errores.length > 0) throw fallo(`No se guardó nada: hay ${vista.errores.length} error(es) por corregir (revisa la vista previa).`);
  const sid = vista.sucursal.id;
  let aplicados = 0;
  await transaccion(async (tx) => {
    for (const it of items) {
      if (it.accion !== 'cambia' || it._id === undefined || it.cantidad === null) continue;
      const antes = await existenciaActual(tx, it._id, sid);           // se vuelve a leer: pudo cambiar desde la vista previa
      if (vista.modo === 'conteo') {
        const dif = redondo(it.cantidad - antes, 3);
        if (dif === 0) continue;
        await mover(tx, { nid, sid, insumo: it._id, tipo: 'conteo', cantidad: dif, costo: it._costo ?? 0, motivo: 'conteo', nota: `Importación de conteo: contado ${it.cantidad}, el sistema tenía ${antes}`, usuario });
      } else {
        await mover(tx, { nid, sid, insumo: it._id, tipo: 'compra', cantidad: it.cantidad, costo: it._costo ?? 0, nota: 'Importación de entrada', usuario });
        await lotePorCompra(tx, nid, sid, it._id, it.cantidad, it._costo ?? 0, null, null);
      }
      aplicados++;
    }
  });
  return { ...vista, aplicados };
}
