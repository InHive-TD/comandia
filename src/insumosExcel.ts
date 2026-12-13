/**
 * Insumos por Excel: plantilla, exportación e importación con vista previa.
 *
 * TODO sale de la lista COLUMNAS (abajo): la plantilla, sus instrucciones, las listas desplegables, la exportación y la lectura al
 * importar. Para AGREGAR un campo: añade una columna aquí (y, si es una columna de inv_insumos, su `sql`). Para QUITAR uno: bórralo
 * de la lista. Las planillas que ya tengan columnas que ya no existen se importan igual (esas columnas se ignoran y se avisa).
 *
 * Una fila por insumo; las presentaciones de compra (caja, costal…) van en las columnas «Se compra en…», y un insumo con varias
 * presentaciones repite su nombre en filas siguientes. Al importar, el insumo que ya existe (mismo nombre) se ACTUALIZA solo en
 * lo que la planilla trae lleno; el que no existe se CREA. La unidad de un insumo existente no se cambia desde Excel.
 */
import type ExcelJS from 'exceljs';
import { filas, transaccion } from './db.js';
import { fallo } from './errores.js';
import { normalizar } from './importacion.js';
import { nivelEntre } from './insumosCombinar.js';
import { numeroDe, textoCelda, unidadDe } from './recetasImportar.js';
import { FACTOR, UNIDADES, estandarDe } from './unidades.js';

export const MAX_FILAS_INSUMOS = 20000;

type Tipo = 'texto' | 'num' | 'int' | 'sino';
export interface Columna {
  clave: string; titulo: string; ayuda: string; ancho: number;
  requerida?: boolean;                 // obligatoria al CREAR el insumo
  tipo: Tipo; min?: number;            // validación de lo escrito
  sql?: string;                        // columna directa de inv_insumos (se guarda y se exporta sola)
  lista?: 'unidades' | 'categorias' | 'proveedores' | 'sucursales' | 'sino';
  soloDueno?: boolean;                 // el administrador de sucursal no la ve
  pres?: boolean;                      // pertenece a la presentación de compra
}
export const COLUMNAS: Columna[] = [
  { clave: 'nombre', titulo: 'Nombre', ayuda: 'Nombre del insumo (ej. Tortilla de maíz). Si ya existe, se actualiza.', ancho: 28, requerida: true, tipo: 'texto', sql: 'nombre' },
  { clave: 'categoria', titulo: 'Categoría', ayuda: 'Carnes, Abarrotes, Lácteos… Si no existe se crea (solo el administrador de la empresa puede crear categorías nuevas).', ancho: 16, tipo: 'texto', sql: 'categoria', lista: 'categorias' },
  { clave: 'unidad', titulo: 'Unidad', ayuda: 'En qué se controla: g, kg, ml, l, pza… (o una medida propia como manojo). Elige de la lista. No se cambia en un insumo que ya existe.', ancho: 10, requerida: true, tipo: 'texto', lista: 'unidades' },
  { clave: 'costo', titulo: 'Costo por unidad', ayuda: 'Cuánto cuesta UNA unidad (un gramo, un ml, una pieza). Opcional: también se calcula con el precio de la presentación.', ancho: 14, tipo: 'num', min: 0, sql: 'costo' },
  { clave: 'minimo', titulo: 'Mínimo', ayuda: 'Existencia a partir de la cual se avisa que está bajo, en la unidad del insumo.', ancho: 10, tipo: 'num', min: 0, sql: 'minimo' },
  { clave: 'proveedor', titulo: 'Proveedor', ayuda: 'Proveedor habitual. Si no existe se crea (solo el administrador de la empresa).', ancho: 20, tipo: 'texto', lista: 'proveedores' },
  { clave: 'sucursal', titulo: 'Sucursal', ayuda: 'Vacío = insumo general (todas las sucursales). Con el nombre de una sucursal, solo existe ahí. Solo aplica al CREAR.', ancho: 18, tipo: 'texto', lista: 'sucursales', soloDueno: true },
  { clave: 'vida_util', titulo: 'Vida útil (días)', ayuda: 'Días que dura cerrado; si al comprar no capturas caducidad, se calcula con esto.', ancho: 12, tipo: 'int', min: 1, sql: 'vida_util' },
  { clave: 'vida_abierto', titulo: 'Vida abierto (días)', ayuda: 'Días que dura una vez abierto.', ancho: 12, tipo: 'int', min: 1, sql: 'vida_abierto' },
  { clave: 'paquete', titulo: 'Contenido de un envase', ayuda: 'Cuánto trae un envase, en la unidad del insumo (lata de 400 g → 400). Sirve para controlar la caducidad al abrirlo.', ancho: 14, tipo: 'num', min: 0, sql: 'paquete' },
  { clave: 'pieza_gramos', titulo: 'Peso de una pieza (g)', ayuda: 'Si lo controlas por pieza, cuántos gramos pesa una: permite usar gramos en las recetas.', ancho: 14, tipo: 'num', min: 0, sql: 'pieza_gramos' },
  { clave: 'preparacion', titulo: 'Es preparación', ayuda: 'Sí si se elabora con otros insumos (salsa, marinado); su receta se arma en Recetas → Preparaciones.', ancho: 12, tipo: 'sino', sql: 'preparacion', lista: 'sino' },
  { clave: 'rendimiento', titulo: 'Rinde', ayuda: 'Solo para preparaciones: cuánto rinde una tanda completa, en la unidad del insumo (ej. 2000 ml).', ancho: 10, tipo: 'num', min: 0, sql: 'rendimiento' },
  { clave: 'sku', titulo: 'SKU', ayuda: 'Tu clave interna o código del insumo (opcional). Sirve para buscarlo.', ancho: 14, tipo: 'texto', sql: 'sku' },
  { clave: 'ubicacion', titulo: 'Ubicación', ayuda: 'Dónde se guarda: Bodega, Refri, Congelador… Si no existe se crea.', ancho: 14, tipo: 'texto', sql: 'ubicacion' },
  { clave: 'temp_ini', titulo: 'Temporada desde (mes)', ayuda: 'Solo si no hay todo el año: mes en que empieza (1 a 12). Vacío = todo el año. Va junto con «hasta».', ancho: 12, tipo: 'int', min: 1, sql: 'temp_ini' },
  { clave: 'temp_fin', titulo: 'Temporada hasta (mes)', ayuda: 'Mes en que termina la temporada (1 a 12). Puede cruzar el año: desde 11 hasta 2.', ancho: 12, tipo: 'int', min: 1, sql: 'temp_fin' },
  { clave: 'basico', titulo: 'Control básico', ayuda: 'Sí si solo lo compras y no se descuenta con recetas ni se cuenta (sal, aceite de freír). Vacío o No = control normal.', ancho: 12, tipo: 'sino', sql: 'control', lista: 'sino' },
  { clave: 'envases', titulo: 'Controlar envases (beta)', ayuda: 'Sí para llevar cada envase por separado (se abre con el primer uso y cuenta su vida «una vez abierto»). Vacío o No = solo el total. Necesita «Contenido de un envase» y vida abierto.', ancho: 14, tipo: 'sino', sql: 'envases', lista: 'sino' },
  { clave: 'merma_pct', titulo: 'Merma de limpieza (%)', ayuda: 'Lo que pierdes al limpiarlo (cáscara, hueso). Se propone al usarlo en una receta. 0 a 90.', ancho: 12, tipo: 'num', min: 0, sql: 'merma_pct' },
  { clave: 'pres_nombre', titulo: 'Se compra en', ayuda: 'Presentación de compra: Caja, Costal, Lata… Para varias presentaciones repite el Nombre en otra fila.', ancho: 14, tipo: 'texto', pres: true },
  { clave: 'pres_trae', titulo: 'Trae', ayuda: 'Cuánto trae la presentación (ej. 12).', ancho: 8, tipo: 'num', min: 0, pres: true },
  { clave: 'pres_unidad', titulo: 'Unidad de lo que trae', ayuda: 'En qué viene lo que trae (pza, kg, g…). Vacío = la unidad del insumo.', ancho: 14, tipo: 'texto', lista: 'unidades', pres: true },
  { clave: 'pres_cada', titulo: 'De cada una', ayuda: 'Opcional: tamaño de cada pieza (ej. 200 en una caja de 12 latas de 200 g).', ancho: 10, tipo: 'num', min: 0, pres: true },
  { clave: 'pres_cada_unidad', titulo: 'Unidad de cada una', ayuda: 'Unidad del tamaño de cada pieza (g, ml…).', ancho: 12, tipo: 'texto', lista: 'unidades', pres: true },
  { clave: 'pres_precio', titulo: 'Precio', ayuda: 'Cuánto cuesta la presentación completa (ej. 360 la caja).', ancho: 10, tipo: 'num', min: 0, pres: true },
  { clave: 'pres_proveedor', titulo: 'Proveedor de la presentación', ayuda: 'Quién vende esta presentación (para comparar precios entre proveedores). Si no existe se crea (solo el administrador de la empresa).', ancho: 20, tipo: 'texto', lista: 'proveedores', pres: true },
  { clave: 'pres_marca', titulo: 'Marca', ayuda: 'Marca de esta presentación (Dolores, Tuny…).', ancho: 14, tipo: 'texto', pres: true },
  { clave: 'pres_sku', titulo: 'SKU o código de barras', ayuda: 'Código de esta presentación; sirve para encontrarla al registrar una compra.', ancho: 18, tipo: 'texto', pres: true },
  { clave: 'pres_util', titulo: '% aprovechable', ayuda: 'Lo que realmente usas de lo que trae (lata con 72 % escurrido → 72). Sirve para comparar el costo real.', ancho: 12, tipo: 'num', min: 1, pres: true },
];

const claveDe = (c: Columna): string => normalizar(c.titulo.replace(/\*/g, ''));

interface Ctx {
  nid: number; alcance: number | null;
  propias: Set<string>;
  sucursales: { id: number; nombre: string }[];
  proveedores: { id: number; nombre: string }[];
  categorias: string[];
  existentes: Map<string, { id: number; nombre: string; unidad: string; sucursal_id: number | null; activo: boolean; preparacion: boolean; rendimiento: number | null }>;
}
async function contexto(nid: number, alcance: number | null): Promise<Ctx> {
  const existentes: Ctx['existentes'] = new Map();
  for (const i of await filas('SELECT id, nombre, unidad, sucursal_id, activo, preparacion, rendimiento FROM inv_insumos WHERE negocio_id = ?', [nid])) {
    existentes.set(normalizar(String(i['nombre'])), { id: Number(i['id']), nombre: String(i['nombre']), unidad: String(i['unidad']), sucursal_id: i['sucursal_id'] === null ? null : Number(i['sucursal_id']), activo: Number(i['activo']) === 1, preparacion: Number(i['preparacion']) === 1, rendimiento: i['rendimiento'] === null ? null : Number(i['rendimiento']) });
  }
  // Nombres de insumos que se combinaron con otro: se reconocen como el principal (no se vuelve a crear el duplicado)
  for (const a of await filas('SELECT a.alias_norm, i.id, i.nombre, i.unidad, i.sucursal_id, i.activo, i.preparacion, i.rendimiento FROM inv_insumo_alias a JOIN inv_insumos i ON i.id = a.insumo_id WHERE a.negocio_id = ?', [nid])) {
    const k = String(a['alias_norm']);
    if (!existentes.has(k)) existentes.set(k, { id: Number(a['id']), nombre: String(a['nombre']), unidad: String(a['unidad']), sucursal_id: a['sucursal_id'] === null ? null : Number(a['sucursal_id']), activo: Number(a['activo']) === 1, preparacion: Number(a['preparacion']) === 1, rendimiento: a['rendimiento'] === null ? null : Number(a['rendimiento']) });
  }
  return {
    nid, alcance, existentes,
    propias: new Set((await filas('SELECT nombre FROM inv_unidades WHERE negocio_id = ?', [nid])).map((u) => String(u['nombre']))),
    sucursales: (await filas('SELECT id, nombre FROM sucursales WHERE negocio_id = ? ORDER BY id', [nid])).map((s) => ({ id: Number(s['id']), nombre: String(s['nombre']) })),
    proveedores: (await filas('SELECT id, nombre FROM inv_proveedores WHERE negocio_id = ? AND activo = 1 ORDER BY nombre', [nid])).map((p) => ({ id: Number(p['id']), nombre: String(p['nombre']) })),
    categorias: [...new Set(['Otros', ...(await filas('SELECT nombre FROM inv_categorias WHERE negocio_id = ? ORDER BY nombre', [nid])).map((c) => String(c['nombre']))])].sort((a, b) => a.localeCompare(b, 'es')),
  };
}
const visibles = (alcance: number | null): Columna[] => COLUMNAS.filter((c) => alcance === null || !c.soloDueno);

/* ---------------- Plantilla / exportación ---------------- */
export async function plantillaInsumos(nid: number, alcance: number | null, conDatos: boolean): Promise<Buffer> {
  const { default: ExcelJSLib } = await import('exceljs');
  const ctx = await contexto(nid, alcance);
  const cols = visibles(alcance);
  const libro = new ExcelJSLib.Workbook();
  libro.creator = 'Comandia';
  const color = 'FF7A1F2B';
  const hi = libro.addWorksheet('Instrucciones', { views: [{ showGridLines: false }] });
  hi.getColumn(1).width = 28; hi.getColumn(2).width = 100;
  hi.getCell(1, 1).value = 'Carga de insumos'; hi.getCell(1, 1).font = { bold: true, size: 16, color: { argb: color } };
  const intro = [
    'Una FILA por insumo. Si un insumo ya existe (mismo nombre) se ACTUALIZA solo en lo que escribas; si no existe, se CREA. Una celda vacía no borra nada.',
    'Un insumo con varias presentaciones de compra repite su Nombre en las filas siguientes (solo llena las columnas de presentación).',
    'Al subir el archivo verás una vista previa antes de guardar. Las columnas con * son obligatorias al crear.',
  ];
  intro.forEach((t, i) => { const c = hi.getCell(i + 3, 1); c.value = t; hi.mergeCells(i + 3, 1, i + 3, 2); c.alignment = { wrapText: true, vertical: 'top' }; hi.getRow(i + 3).height = 32; });
  let r = intro.length + 4;
  for (const c of cols) { hi.getCell(r, 1).value = c.titulo + (c.requerida ? ' *' : ''); hi.getCell(r, 1).font = { bold: true }; hi.getCell(r, 2).value = c.ayuda; hi.getCell(r, 2).alignment = { wrapText: true, vertical: 'top' }; r++; }

  const hh = libro.addWorksheet('Insumos');
  cols.forEach((c, i) => {
    hh.getColumn(i + 1).width = c.ancho;
    const cel = hh.getCell(1, i + 1); cel.value = c.titulo + (c.requerida ? ' *' : '');
    cel.font = { bold: true, color: { argb: 'FFFFFFFF' } }; cel.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: c.requerida ? color : c.pres ? 'FF5E7A5B' : 'FF8A6D5B' } };
    cel.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  });
  hh.getRow(1).height = 32; hh.views = [{ state: 'frozen', ySplit: 1 }];

  // Listas para los desplegables
  const hl = libro.addWorksheet('Listas');
  const unidades = [...UNIDADES, ...ctx.propias];
  const listas: Record<string, string[]> = { unidades, categorias: ctx.categorias, proveedores: ctx.proveedores.map((p) => p.nombre), sucursales: ctx.sucursales.map((s) => s.nombre), sino: ['Sí', 'No'] };
  const orden = Object.keys(listas);
  orden.forEach((k, i) => { const c = hl.getCell(1, i + 1); c.value = k[0]!.toUpperCase() + k.slice(1); c.font = { bold: true }; hl.getColumn(i + 1).width = 22; listas[k]!.forEach((v, j) => { hl.getCell(j + 2, i + 1).value = v; }); });
  const letra = (n: number): string => String.fromCharCode(65 + n);

  if (conDatos) {
    // Exporta lo que esta persona gestiona (el administrador de sucursal, solo lo de su sucursal)
    const ins = await filas(`SELECT i.*, p.nombre AS proveedor_nombre, s.nombre AS sucursal_nombre FROM inv_insumos i LEFT JOIN inv_proveedores p ON p.id = i.proveedor_id LEFT JOIN sucursales s ON s.id = i.sucursal_id WHERE i.negocio_id = ? AND i.activo = 1 ${alcance === null ? '' : 'AND i.sucursal_id = ?'} ORDER BY i.nombre`, alcance === null ? [nid] : [nid, alcance]);
    const pres = await filas('SELECT p.insumo_id, p.nombre, p.detalle, p.precio, p.factor, p.marca, p.sku, p.util_pct, pv.nombre AS proveedor_nombre FROM inv_presentaciones p LEFT JOIN inv_proveedores pv ON pv.id = p.proveedor_id WHERE p.negocio_id = ? ORDER BY p.id', [nid]);
    let fila = 2;
    const poner = (vals: Record<string, string | number | null>): void => { cols.forEach((c, i) => { const v = vals[c.clave]; hh.getCell(fila, i + 1).value = v === undefined || v === '' ? null : v; }); fila++; };
    for (const i of ins) {
      const base: Record<string, string | number | null> = { unidad: String(i['unidad']), proveedor: (i['proveedor_nombre'] as string | null) ?? null, sucursal: (i['sucursal_nombre'] as string | null) ?? null };
      for (const c of COLUMNAS) if (c.sql) { const v = i[c.sql]; base[c.clave] = c.sql === 'control' ? (v === 'basico' ? 'Sí' : 'No') : c.tipo === 'sino' ? (Number(v) === 1 ? 'Sí' : 'No') : v === null || v === undefined ? null : c.tipo === 'texto' ? String(v) : Number(v); }
      const ps = pres.filter((p) => Number(p['insumo_id']) === Number(i['id']));
      if (!ps.length) { poner(base); continue; }
      ps.forEach((p, k) => {
        let d: { n?: number; u?: string; m?: number | ''; u2?: string } | null = null; try { d = JSON.parse(String(p['detalle'] ?? '')); } catch { d = null; }
        const fp: Record<string, string | number | null> = { pres_nombre: String(p['nombre']), pres_trae: d?.n ?? Number(p['factor']), pres_unidad: d?.u ?? String(i['unidad']), pres_cada: d?.m ? Number(d.m) : null, pres_cada_unidad: d?.m ? (d.u2 ?? null) : null, pres_precio: p['precio'] === null ? null : Number(p['precio']), pres_proveedor: (p['proveedor_nombre'] as string | null) ?? null, pres_marca: (p['marca'] as string | null) ?? null, pres_sku: (p['sku'] as string | null) ?? null, pres_util: p['util_pct'] === null ? null : Number(p['util_pct']) };
        poner(k === 0 ? { ...base, ...fp } : { nombre: String(i['nombre']), ...fp });
      });
    }
  }
  // Desplegables (una vez por columna, 5,000 filas)
  cols.forEach((c, i) => {
    if (!c.lista) return;
    const k = orden.indexOf(c.lista); const n = Math.max(1, listas[c.lista]!.length);
    const formula = `Listas!$${letra(k)}$2:$${letra(k)}$${n + 1}`;
    for (let f = 2; f <= 5000; f++) hh.getCell(f, i + 1).dataValidation = { type: 'list', allowBlank: true, formulae: [formula], showErrorMessage: true, errorStyle: c.lista === 'unidades' || c.lista === 'sino' ? 'stop' : 'warning', errorTitle: c.titulo, error: c.lista === 'unidades' || c.lista === 'sino' ? 'Elige un valor de la lista.' : 'Ese valor no está en tu lista: se creará al importar (si tu usuario puede). ¿Continuar?' };
  });
  libro.views = [{ x: 0, y: 0, width: 20000, height: 12000, firstSheet: 0, activeTab: 1, visibility: 'visible' }];
  return Buffer.from(await libro.xlsx.writeBuffer());
}

/* ---------------- Lectura ---------------- */
interface Fila { fila: number; v: Record<string, string> }
async function leerFilas(planilla: Buffer, ctx: Ctx, avisos: string[]): Promise<Fila[]> {
  const { default: ExcelJSLib } = await import('exceljs');
  const libro = new ExcelJSLib.Workbook();
  try { await libro.xlsx.load(planilla as unknown as ExcelJS.Buffer); } catch { throw fallo('No se pudo leer la planilla. Usa un archivo .xlsx (Excel), idealmente la plantilla descargada.'); }
  const hoja = libro.worksheets.find((h) => normalizar(h.name) === 'insumos') ?? libro.worksheets.find((h) => !['instrucciones', 'listas'].includes(normalizar(h.name)));
  if (!hoja) throw fallo('No encontré la hoja «Insumos» en la planilla.');
  const cols = visibles(ctx.alcance);
  const porClave = new Map(cols.map((c) => [claveDe(c), c.clave]));
  const col = new Map<string, number>();
  hoja.getRow(1).eachCell((c, n) => {
    const t = normalizar(textoCelda(c.value).replace(/\*/g, ''));
    if (t === '') return;
    const k = porClave.get(t);
    if (k) col.set(k, n); else avisos.push(`La columna «${textoCelda(c.value).replace(/\*/g, '').trim()}» ya no existe y se ignoró.`);
  });
  if (!col.has('nombre')) throw fallo('Falta la columna «Nombre» en la fila 1 de la hoja «' + hoja.name + '». Descarga la plantilla otra vez.');
  if (hoja.actualRowCount > MAX_FILAS_INSUMOS + 1) throw fallo(`La planilla tiene más de ${MAX_FILAS_INSUMOS} filas. Divide la carga en varias.`);
  const out: Fila[] = [];
  hoja.eachRow((row, n) => {
    if (n === 1) return;
    const v: Record<string, string> = {};
    let alguno = false;
    for (const [k, i] of col) { const t = textoCelda(row.getCell(i).value); v[k] = t; if (t !== '') alguno = true; }
    if (alguno) out.push({ fila: n, v });
  });
  return out;
}

/* ---------------- Plan (vista previa y aplicación) ---------------- */
interface Pres { nombre: string; n: number; u: string; m: number | null; u2: string; precio: number | null; factor: number; proveedor: string | null; marca: string | null; sku: string | null; util: number | null }
interface Item {
  fila: number; accion: 'crear' | 'actualizar'; nombre: string; existente: Ctx['existentes'] extends Map<string, infer T> ? T | null : never;
  campos: Record<string, string | number | null>;      // columnas directas de inv_insumos
  unidad: string | null; proveedor: string | null; sucursal_id: number | null; presentaciones: Pres[] | null;
}
export interface Vista {
  filas: number; crear: number; actualizar: number;
  items: { fila: number; accion: 'crear' | 'actualizar'; nombre: string; presentaciones: number }[];
  proveedores_nuevos: string[]; categorias_nuevas: string[]; unidades_nuevas: string[];
  errores: { fila: number; mensaje: string }[]; avisos: string[];
}

function valorColumna(c: Columna, t: string): string | number | null {
  const s = t.trim();
  if (s === '') return null;
  if (c.tipo === 'texto') return s;
  if (c.tipo === 'sino') { const n = normalizar(s); if (['si', 's', '1', 'x', 'true', 'yes', 'y'].includes(n)) return 1; if (['no', 'n', '0', 'false'].includes(n)) return 0; throw new Error(`«${c.titulo}»: escribe Sí o No.`); }
  const n = numeroDe(s);
  if (!Number.isFinite(n)) throw new Error(`«${c.titulo}» debe ser un número.`);
  if (c.min !== undefined && n < c.min) throw new Error(`«${c.titulo}» no puede ser menor a ${c.min}.`);
  if (c.sql && (c.sql === 'vida_util' || c.sql === 'vida_abierto') && (n < 1 || n > 3650)) throw new Error(`«${c.titulo}» va de 1 a 3650 días.`);
  if ((c.sql === 'temp_ini' || c.sql === 'temp_fin') && n > 12) throw new Error(`«${c.titulo}» va de 1 a 12 (el mes).`);
  if (c.sql === 'merma_pct' && n > 90) throw new Error(`«${c.titulo}» va de 0 a 90.`);
  if (c.clave === 'pres_util' && n > 100) throw new Error(`«${c.titulo}» va de 1 a 100.`);
  return c.tipo === 'int' ? Math.round(n) : Math.round(n * 10000) / 10000;
}
const convertir = (cant: number, de: string, a: string): number => { if (de === a) return cant; const x = FACTOR[de], y = FACTOR[a]; return x && y && x[0] === y[0] ? (cant * x[1]) / y[1] : NaN; };
function factorPres(p: { n: number; u: string; m: number | null; u2: string }, base: string): number {
  if (p.m && p.m > 0) {
    const cuenta = p.n * (p.u === 'docena' ? 12 : 1);
    const tam = convertir(1, p.u2, base);
    if (Number.isFinite(tam)) return cuenta * p.m * tam;
    return FACTOR[base]?.[0] === 'cont' ? cuenta : NaN;
  }
  return convertir(p.n, p.u, base);
}

async function armarPlan(ctx: Ctx, planilla: Buffer): Promise<{ items: Item[]; vista: Vista }> {
  const avisos: string[] = [];
  const filasLeidas = await leerFilas(planilla, ctx, avisos);
  const errores: Vista['errores'] = [];
  const grupos = new Map<string, Fila[]>();
  for (const f of filasLeidas) {
    const nombre = (f.v['nombre'] ?? '').trim();
    if (!nombre) { errores.push({ fila: f.fila, mensaje: 'Falta el nombre del insumo.' }); continue; }
    const k0 = normalizar(nombre); const k = ctx.existentes.has(k0) ? normalizar(ctx.existentes.get(k0)!.nombre) : k0; grupos.set(k, [...(grupos.get(k) ?? []), f]);
  }
  const items: Item[] = [];
  const provNuevos = new Set<string>(), catNuevas = new Set<string>(), uniNuevas = new Set<string>();
  const dueno = ctx.alcance === null;
  for (const [k, fs] of grupos) {
    const f0 = fs[0]!; const nombre = f0.v['nombre']!.trim().slice(0, 80);
    const ex = ctx.existentes.get(k) ?? null;
    if (!ex) { const par = [...ctx.existentes.values()].filter((e) => e.activo && ['igual', 'parecido'].includes(String(nivelEntre(nombre, e.nombre)))).map((e) => e.nombre); if (par.length) avisos.push(`«${nombre}» se parece a ${par.slice(0, 3).map((x) => '«' + x + '»').join(', ')}: se creará como insumo aparte. Si es el mismo, escribe el nombre existente.`); }
    const fallar = (m: string, fila = f0.fila): void => { errores.push({ fila, mensaje: `${nombre}: ${m}` }); };
    const antes = errores.length;
    if (ex && !ex.activo) { fallar('está archivado; reactívalo desde la pantalla de insumos.'); continue; }
    if (ex && !dueno && ex.sucursal_id !== ctx.alcance) { fallar('es un insumo general: lo edita el administrador de la empresa.'); continue; }
    const campos: Record<string, string | number | null> = {};
    for (const c of COLUMNAS) {
      if (!c.sql || c.sql === 'nombre') continue;
      try { const val = valorColumna(c, f0.v[c.clave] ?? ''); if (val !== null) campos[c.sql] = c.sql === 'control' ? (val === 1 ? 'basico' : 'exacto') : val; } catch (e) { fallar((e as Error).message); }
    }
    if ((campos['temp_ini'] === undefined) !== (campos['temp_fin'] === undefined)) fallar('la temporada necesita mes de inicio y de fin, o déjala vacía.');
    // Unidad
    let unidad: string | null = null;
    const ut = (f0.v['unidad'] ?? '').trim();
    if (ut !== '') {
      const u = unidadDe(ut, ctx.propias);
      if (u !== null && u !== '') unidad = u;
      else if (/^[\p{L}\p{N} .\/-]{1,20}$/u.test(ut) && !UNIDADES.includes(ut.toLowerCase())) { unidad = ut; if (!ctx.propias.has(ut)) { if (!dueno && !ex) { /* el gerente también puede, se registra igual */ } uniNuevas.add(ut); } }
      else fallar(`no reconozco la unidad «${ut}».`);
    }
    if (ex && unidad && unidad !== ex.unidad) { fallar(`ya existe en ${ex.unidad}; la unidad no se cambia desde Excel (hazlo en la pantalla del insumo).`); unidad = null; }
    if (!ex && !unidad && ut === '') fallar('falta la unidad.');
    const base = ex ? ex.unidad : unidad;
    // Categoría
    let cat = typeof campos['categoria'] === 'string' ? (campos['categoria'] as string).slice(0, 40) : null;
    if (cat === null && !ex) cat = 'Otros';   // insumo nuevo sin categoría → «Otros»
    if (cat !== null) {
      campos['categoria'] = cat;
      const existe = ctx.categorias.some((x) => normalizar(x) === normalizar(cat));
      if (existe) campos['categoria'] = ctx.categorias.find((x) => normalizar(x) === normalizar(cat))!;
      else if (dueno) catNuevas.add(cat); else fallar(`la categoría «${cat}» no existe; el administrador crea las nuevas.`);
    }
    // Proveedor
    let proveedor: string | null = null;
    const pt = (f0.v['proveedor'] ?? '').trim();
    if (pt) {
      const e = ctx.proveedores.find((p) => normalizar(p.nombre) === normalizar(pt));
      if (e) proveedor = e.nombre; else if (dueno) { proveedor = pt.slice(0, 80); provNuevos.add(proveedor); } else fallar(`el proveedor «${pt}» no existe; el administrador lo crea.`);
    }
    // Alcance (solo al crear)
    let sucursal_id: number | null = dueno ? null : ctx.alcance;
    const st = dueno ? (f0.v['sucursal'] ?? '').trim() : '';
    if (st) {
      const s = ctx.sucursales.find((x) => normalizar(x.nombre) === normalizar(st));
      if (!s) fallar(`la sucursal «${st}» no existe.`);
      else if (ex) { if (ex.sucursal_id !== s.id) avisos.push(`${nombre}: ya existe con otro alcance; la sucursal no se cambia desde Excel.`); }
      else sucursal_id = s.id;
    }
    // Preparación
    const esPrep = campos['preparacion'] !== undefined ? campos['preparacion'] === 1 : ex?.preparacion ?? false;
    if (esPrep && campos['rendimiento'] === undefined && !(ex && ex.rendimiento)) fallar('es una preparación: escribe cuánto rinde.');
    if (!esPrep) delete campos['rendimiento'];
    // Presentaciones
    let presentaciones: Pres[] | null = null;
    for (const f of fs) {
      const n = (f.v['pres_nombre'] ?? '').trim(), trae = (f.v['pres_trae'] ?? '').trim(), pr = (f.v['pres_precio'] ?? '').trim();
      if (!n && !trae && !pr && !(f.v['pres_cada'] ?? '').trim()) continue;
      presentaciones ??= [];
      try {
        const tv = valorColumna(COLUMNAS.find((c) => c.clave === 'pres_trae')!, trae); const mv = valorColumna(COLUMNAS.find((c) => c.clave === 'pres_cada')!, f.v['pres_cada'] ?? '');
        const pv = valorColumna(COLUMNAS.find((c) => c.clave === 'pres_precio')!, pr);
        if (!n) throw new Error('falta en qué se compra (Caja, Costal…).');
        if (!tv || Number(tv) <= 0) throw new Error(`«${n}»: escribe cuánto trae.`);
        const ub = (f.v['pres_unidad'] ?? '').trim(), u2t = (f.v['pres_cada_unidad'] ?? '').trim();
        const u = ub ? unidadDe(ub, ctx.propias) : base; const u2 = u2t ? unidadDe(u2t, ctx.propias) : mv ? base : '';
        if (!u || u2 === null) throw new Error(`«${n}»: unidad no reconocida.`);
        if (!base) throw new Error('falta la unidad del insumo.');
        let provP: string | null = null;
        const ppt = (f.v['pres_proveedor'] ?? '').trim();
        if (ppt) { const e = ctx.proveedores.find((q) => normalizar(q.nombre) === normalizar(ppt)); if (e) provP = e.nombre; else if (dueno) { provP = ppt.slice(0, 80); provNuevos.add(provP); } else throw new Error(`el proveedor «${ppt}» no existe; el administrador lo crea.`); }
        const uv = valorColumna(COLUMNAS.find((c) => c.clave === 'pres_util')!, f.v['pres_util'] ?? '');
        const p: Pres = { nombre: n.slice(0, 40), n: Number(tv), u, m: mv === null ? null : Number(mv), u2: u2 ?? base, precio: pv === null ? null : Number(pv), factor: 0, proveedor: provP, marca: (f.v['pres_marca'] ?? '').trim().slice(0, 60) || null, sku: (f.v['pres_sku'] ?? '').trim().slice(0, 40) || null, util: uv === null ? null : Number(uv) };
        p.factor = factorPres(p, base);
        if (!Number.isFinite(p.factor) || p.factor <= 0) throw new Error(`«${n}»: sus unidades no se pueden convertir a ${base}.`);
        presentaciones.push(p);
      } catch (e) { fallar((e as Error).message, f.fila); }
    }
    if (errores.length > antes) continue;
    items.push({ fila: f0.fila, accion: ex ? 'actualizar' : 'crear', nombre: ex?.nombre ?? nombre, existente: ex, campos, unidad, proveedor, sucursal_id, presentaciones });
  }
  const vista: Vista = {
    filas: filasLeidas.length, crear: items.filter((i) => i.accion === 'crear').length, actualizar: items.filter((i) => i.accion === 'actualizar').length,
    items: items.map((i) => ({ fila: i.fila, accion: i.accion, nombre: i.nombre, presentaciones: i.presentaciones?.length ?? 0 })),
    proveedores_nuevos: [...provNuevos], categorias_nuevas: [...catNuevas], unidades_nuevas: [...uniNuevas], errores, avisos,
  };
  return { items, vista };
}

export async function vistaPreviaInsumos(nid: number, alcance: number | null, planilla: Buffer): Promise<Vista> {
  return (await armarPlan(await contexto(nid, alcance), planilla)).vista;
}

export async function aplicarInsumos(nid: number, alcance: number | null, creadoPor: number, planilla: Buffer): Promise<{ detalle: { items: Vista['items']; categorias_nuevas: string[]; proveedores_nuevos: string[]; unidades_nuevas: string[] }; creados: number; actualizados: number; omitidos: number; errores: Vista['errores'] }> {
  const ctx = await contexto(nid, alcance);
  const { items, vista } = await armarPlan(ctx, planilla);
  let creados = 0, actualizados = 0;
  await transaccion(async (tx) => {
    for (const u of vista.unidades_nuevas) await tx.ejecutar('INSERT IGNORE INTO inv_unidades (negocio_id, nombre) VALUES (?, ?)', [nid, u]);
    await tx.ejecutar('INSERT IGNORE INTO inv_categorias (negocio_id, nombre) VALUES (?, ?)', [nid, 'Otros']);
    for (const c of vista.categorias_nuevas) await tx.ejecutar('INSERT IGNORE INTO inv_categorias (negocio_id, nombre) VALUES (?, ?)', [nid, c]);
    const provId = new Map(ctx.proveedores.map((p) => [normalizar(p.nombre), p.id]));
    for (const p of vista.proveedores_nuevos) { const r = await tx.ejecutar('INSERT INTO inv_proveedores (negocio_id, nombre) VALUES (?, ?)', [nid, p]); provId.set(normalizar(p), r.insertId); }
    for (const it of items) {
      if (typeof it.campos['ubicacion'] === 'string') await tx.ejecutar('INSERT IGNORE INTO inv_ubicaciones (negocio_id, nombre) VALUES (?, ?)', [nid, String(it.campos['ubicacion']).slice(0, 40)]);
      const cols = Object.keys(it.campos); const vals = cols.map((c) => it.campos[c]!);
      const prov = it.proveedor ? provId.get(normalizar(it.proveedor)) ?? null : undefined;
      let id: number;
      if (it.accion === 'crear') {
        const unidad = it.unidad!; const [est, fe] = estandarDe(unidad);
        const nombre = it.nombre;
        const c2 = ['negocio_id', 'nombre', 'unidad', 'estandar', 'factor_estandar', 'sucursal_id', 'creado_por', ...(prov !== undefined ? ['proveedor_id'] : []), ...cols];
        const v2 = [nid, nombre, unidad, est, fe, it.sucursal_id, creadoPor, ...(prov !== undefined ? [prov] : []), ...vals];
        const r = await tx.ejecutar(`INSERT INTO inv_insumos (${c2.join(', ')}) VALUES (${c2.map(() => '?').join(', ')})`, v2);
        id = r.insertId; creados++;
      } else {
        id = it.existente!.id;
        const sets = [...cols.map((c) => `${c} = ?`), ...(prov !== undefined ? ['proveedor_id = ?'] : [])];
        if (sets.length) await tx.ejecutar(`UPDATE inv_insumos SET ${sets.join(', ')} WHERE id = ? AND negocio_id = ?`, [...vals, ...(prov !== undefined ? [prov] : []), id, nid]);
        actualizados++;
      }
      if (it.presentaciones) {
        await tx.ejecutar('DELETE FROM inv_presentaciones WHERE insumo_id = ? AND negocio_id = ?', [id, nid]);
        for (const p of it.presentaciones) await tx.ejecutar('INSERT INTO inv_presentaciones (negocio_id, insumo_id, nombre, factor, detalle, precio, proveedor_id, marca, sku, util_pct) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [nid, id, p.nombre, Math.round(p.factor * 10000) / 10000, JSON.stringify({ n: p.n, u: p.u, m: p.m ?? '', u2: p.u2 }), p.precio, p.proveedor ? provId.get(normalizar(p.proveedor)) ?? null : null, p.marca, p.sku, p.util]);
        // Si el insumo no tenía costo y la presentación trae precio, se calcula el costo por unidad (sin pisar un costo ya escrito)
        const p0 = it.presentaciones.find((p) => p.precio && p.precio > 0);
        if (p0 && it.campos['costo'] === undefined) await tx.ejecutar('UPDATE inv_insumos SET costo = ? WHERE id = ? AND negocio_id = ? AND costo = 0', [Math.round((p0.precio! / p0.factor) * 10000) / 10000, id, nid]);
      }
    }
  });
  return { detalle: { items: vista.items, categorias_nuevas: vista.categorias_nuevas, proveedores_nuevos: vista.proveedores_nuevos, unidades_nuevas: vista.unidades_nuevas }, creados, actualizados, omitidos: new Set(vista.errores.map((e) => e.fila)).size, errores: vista.errores };
}
