/**
 * Carga de recetas desde Excel: UNA FILA POR INGREDIENTE.
 *
 *   Platillo | Insumo | Cantidad | Unidad | Merma % | Sucursal
 *
 * Las filas con el mismo Platillo (y la misma Sucursal) forman su receta. El platillo se empareja por nombre sin importar
 * mayúsculas ni acentos; también puede ser una «preparación» (un insumo marcado como preparación). Antes de guardar hay una
 * vista previa: lo dudoso o inexistente se resuelve con decisiones (elegir uno parecido, crear el insumo, omitir).
 */
import type ExcelJS from 'exceljs';
import { filas, transaccion } from './db.js';
import { fallo } from './errores.js';
import { normalizar } from './importacion.js';
import { UNIDADES, convertirInsumo, estandarDe, leerEquiv, type Puentes } from './unidades.js';

const ALIAS_UNIDAD: Record<string, string> = {
  g: 'g', gr: 'g', grs: 'g', gramo: 'g', gramos: 'g', kg: 'kg', kgs: 'kg', kilo: 'kg', kilos: 'kg', kilogramo: 'kg', kilogramos: 'kg',
  mg: 'mg', oz: 'oz', onza: 'oz', onzas: 'oz', lb: 'lb', lbs: 'lb', libra: 'lb', libras: 'lb',
  ml: 'ml', mililitro: 'ml', mililitros: 'ml', cl: 'cl', l: 'l', lt: 'l', lts: 'l', litro: 'l', litros: 'l',
  cdta: 'cdta', cucharadita: 'cdta', cucharaditas: 'cdta', cda: 'cda', cucharada: 'cda', cucharadas: 'cda', taza: 'taza', tazas: 'taza',
  pza: 'pza', pzas: 'pza', pz: 'pza', pieza: 'pza', piezas: 'pza', unidad: 'pza', unidades: 'pza', u: 'pza', docena: 'docena', docenas: 'docena',
  dl: 'dl', decilitro: 'dl', decilitros: 'dl', 'fl oz': 'floz', 'onza liquida': 'floz', 'onzas liquidas': 'floz', pintas: 'pinta', cuartos: 'cuarto', 'cuarto de galon': 'cuarto', galones: 'galon',
  pares: 'par', decenas: 'decena', centenas: 'centena', millares: 'millar', diente: 'diente', dientes: 'diente', 'diente de ajo': 'diente', pizcas: 'pizca', porciones: 'porcion',
};
for (const u of ['caja', 'bolsa', 'paquete', 'costal', 'bulto', 'lata', 'botella', 'frasco', 'bote', 'garrafon', 'cubeta', 'tarro', 'charola', 'bandeja', 'sobre', 'rollo', 'barra', 'tableta', 'manojo', 'atado', 'rama', 'hoja', 'rebanada', 'tira', 'vaso']) { ALIAS_UNIDAD[u] = u; ALIAS_UNIDAD[u + 's'] = u; }
/** Texto de unidad de la planilla → unidad estándar, o null si no se reconoce (se prueba con las propias de la empresa). */
export function unidadDe(t: string, propias: Set<string>): string | null {
  const n = normalizar(t).replace(/\.$/, '');
  if (n === '') return '';
  if (ALIAS_UNIDAD[n]) return ALIAS_UNIDAD[n];
  if (UNIDADES.includes(n)) return n;
  for (const u of propias) if (normalizar(u) === n) return u;
  return null;
}

export function textoCelda(v: ExcelJS.CellValue): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number') return String(v);
  if (typeof v === 'object') {
    const o = v as unknown as Record<string, unknown>;
    if (Array.isArray(o['richText'])) return (o['richText'] as { text: string }[]).map((r) => r.text).join('').trim();
    if ('result' in o && o['result'] !== undefined) return textoCelda(o['result'] as ExcelJS.CellValue);
    if (typeof o['text'] === 'string') return o['text'].trim();
  }
  return '';
}
export const numeroDe = (t: string): number => Number(t.replace(/\s/g, '').replace(',', '.'));

/** Distancia de edición (para sugerir «tomate» ante «tomates» o «jitomate»). */
function distancia(a: string, b: string): number {
  const m = a.length, n = b.length;
  if (Math.abs(m - n) > 3) return 99;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n]!;
}
function parecidos<T extends { nombre: string }>(clave: string, catalogo: T[], max = 4): T[] {
  const pts = catalogo.map((x) => {
    const k = normalizar(x.nombre);
    let p = 99;
    if (k.includes(clave) || clave.includes(k)) p = 1;
    else { const d = distancia(k, clave); if (d <= Math.max(1, Math.floor(Math.min(k.length, clave.length) / 4))) p = d + 1; }
    return { x, p };
  }).filter((q) => q.p < 99).sort((a, b) => a.p - b.p);
  return pts.slice(0, max).map((q) => q.x);
}

/* ---------------- Plantilla ---------------- */
/** precargar = true: la hoja «Recetas» sale con TODOS los platillos (y las recetas que ya tienen) lista para completar y volver a subir. */
export async function plantillaRecetas(nid: number, precargar = false, sucursalId = 0): Promise<Buffer> {
  const { default: ExcelJSLib } = await import('exceljs');
  const libro = new ExcelJSLib.Workbook();
  libro.creator = 'Comandia';
  const color = 'FF7A1F2B';
  const hi = libro.addWorksheet('Instrucciones', { views: [{ showGridLines: false }] });
  hi.getColumn(1).width = 110;
  const textos = [
    'Carga de recetas',
    'Una FILA por INGREDIENTE. Las filas con el mismo Platillo forman su receta (los ingredientes de UNA porción).',
    '',
    'Platillo*: nombre del platillo tal como está en tu carta (no importan mayúsculas ni acentos). También puede ser una preparación (ej. Salsa roja).',
    'Insumo*: nombre del insumo de tu inventario. Si no existe, la vista previa te deja crearlo.',
    'Cantidad*: cuánto gasta UNA porción (ej. 30).',
    'Unidad: elígela de la lista (g, kg, ml, l, pza, cda, cdta, taza…). Puede ser cualquiera compatible con la del insumo (30 g aunque el insumo esté en kg). Vacío = la unidad del insumo.',
    'Merma %: opcional. Si el insumo rinde 90 % al limpiarlo, escribe 10.',
    'Sucursal: opcional. Vacío = receta general; con el nombre de una sucursal, esa receta reemplaza a la general solo ahí.',
    '',
    ...(precargar ? ['Este archivo ya trae tus platillos. Los que ya tienen receta salen con sus ingredientes (edítalos); los que no, con una fila vacía: escribe Insumo y Cantidad. Para más ingredientes copia el nombre del platillo en otra fila. Las filas sin Insumo ni Cantidad se ignoran.'] : []),
    'Al subir el archivo verás una vista previa antes de guardar. Una receta que subas REEMPLAZA a la que ya tenía ese platillo.',
  ];
  textos.forEach((t, i) => { const c = hi.getCell(i + 1, 1); c.value = t; c.alignment = { wrapText: true, vertical: 'top' }; if (i === 0) c.font = { bold: true, size: 16, color: { argb: color } }; });
  const cols: [string, number][] = [['Platillo *', 30], ['Insumo *', 26], ['Cantidad *', 12], ['Unidad', 10], ['Merma %', 10], ['Sucursal', 20]];
  const encabezado = (h: ExcelJS.Worksheet): void => {
    cols.forEach(([t, w], i) => { h.getColumn(i + 1).width = w; const c = h.getCell(1, i + 1); c.value = t; c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: i < 3 ? color : 'FF8A6D5B' } }; c.alignment = { horizontal: 'center', vertical: 'middle' }; });
    h.views = [{ state: 'frozen', ySplit: 1 }];
  };
  const hr = libro.addWorksheet('Recetas'); encabezado(hr);
  if (precargar) {
    const gen = await filas('SELECT r.producto_id, i.nombre AS insumo, r.cantidad, COALESCE(r.unidad, i.unidad) AS unidad, r.merma FROM inv_recetas r JOIN inv_insumos i ON i.id = r.insumo_id WHERE i.negocio_id = ? ORDER BY i.nombre', [nid]);
    const suc = await filas('SELECT r.producto_id, r.sucursal_id, s.nombre AS sucursal, i.nombre AS insumo, r.cantidad, COALESCE(r.unidad, i.unidad) AS unidad, r.merma FROM inv_receta_sucursal r JOIN inv_insumos i ON i.id = r.insumo_id JOIN sucursales s ON s.id = r.sucursal_id WHERE i.negocio_id = ? ORDER BY s.id, i.nombre', [nid]);
    const prods = await filas('SELECT id, nombre FROM productos WHERE negocio_id = ? ORDER BY nombre', [nid]);
    const nombreSuc = sucursalId ? String((await filas('SELECT nombre FROM sucursales WHERE id = ? AND negocio_id = ?', [sucursalId, nid]))[0]?.['nombre'] ?? '') : '';
    let r = 2;
    const poner = (nombre: string, f: Record<string, unknown> | null, sucursal: string): void => {
      hr.getCell(r, 1).value = nombre;
      if (f) { hr.getCell(r, 2).value = String(f['insumo']); hr.getCell(r, 3).value = Number(f['cantidad']); hr.getCell(r, 4).value = String(f['unidad'] ?? ''); if (Number(f['merma']) > 0) hr.getCell(r, 5).value = Number(f['merma']); }
      if (sucursal) hr.getCell(r, 6).value = sucursal;
      r++;
    };
    for (const p of prods) {
      const id = Number(p['id']), nombre = String(p['nombre']);
      if (sucursalId) {   // solo una sucursal: sus recetas propias; el platillo sin receta propia sale vacío con la sucursal ya puesta
        const propias = suc.filter((x) => Number(x['producto_id']) === id && Number(x['sucursal_id']) === sucursalId);
        if (propias.length) propias.forEach((x) => poner(nombre, x, String(x['sucursal']))); else poner(nombre, null, nombreSuc);
        continue;
      }
      const g = gen.filter((x) => Number(x['producto_id']) === id);
      if (g.length) g.forEach((x) => poner(nombre, x, '')); else poner(nombre, null, '');
      suc.filter((x) => Number(x['producto_id']) === id).forEach((x) => poner(nombre, x, String(x['sucursal'])));
    }
    hr.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: 6 } };
  }
  const he = libro.addWorksheet('Ejemplo'); encabezado(he);
  const ej: (string | number)[][] = [['Taco de pastor', 'Tortilla de maíz', 3, 'pza', '', ''], ['Taco de pastor', 'Carne al pastor', 90, 'g', '', ''], ['Taco de pastor', 'Cebolla', 15, 'g', 10, ''], ['Taco de pastor', 'Salsa roja', 30, 'ml', '', ''], ['Salsa roja', 'Jitomate', 500, 'g', 10, ''], ['Salsa roja', 'Chile de árbol', 20, 'g', '', '']];
  ej.forEach((f, r) => f.forEach((v, c) => { he.getCell(r + 2, c + 1).value = v === '' ? null : v; he.getRow(r + 2).font = { italic: true, color: { argb: 'FF6F5F52' } }; }));
  const hl = libro.addWorksheet('Listas');
  ['Platillos', 'Preparaciones', 'Insumos', 'Unidad del insumo', 'Sucursales'].forEach((t, i) => { const c = hl.getCell(1, i + 1); c.value = t; c.font = { bold: true }; hl.getColumn(i + 1).width = 26; });
  (await filas('SELECT nombre FROM productos WHERE negocio_id = ? ORDER BY nombre', [nid])).forEach((p, i) => { hl.getCell(i + 2, 1).value = String(p['nombre']); });
  const insumos = await filas('SELECT nombre, unidad, preparacion FROM inv_insumos WHERE negocio_id = ? AND activo = 1 ORDER BY nombre', [nid]);
  insumos.filter((i) => Number(i['preparacion']) === 1).forEach((p, i) => { hl.getCell(i + 2, 2).value = String(p['nombre']); });
  insumos.forEach((p, i) => { hl.getCell(i + 2, 3).value = String(p['nombre']); hl.getCell(i + 2, 4).value = String(p['unidad']); });
  (await filas('SELECT nombre FROM sucursales WHERE negocio_id = ? ORDER BY id', [nid])).forEach((p, i) => { hl.getCell(i + 2, 5).value = String(p['nombre']); });
  // Unidad estándar y listas desplegables: se elige de una lista en vez de escribir (Insumo y Platillo avisan pero dejan escribir uno nuevo)
  hl.getCell(1, 6).value = 'Unidades'; hl.getCell(1, 6).font = { bold: true }; hl.getColumn(6).width = 14;
  const unidades = [...UNIDADES, ...(await filas('SELECT nombre FROM inv_unidades WHERE negocio_id = ?', [nid])).map((u) => String(u['nombre']))];
  unidades.forEach((u, i) => { hl.getCell(i + 2, 6).value = u; });
  const rango = (col: string, n: number): string => `Listas!$${col}$2:$${col}$${Math.max(2, n + 1)}`;
  const nProd = (await filas('SELECT COUNT(*) AS n FROM productos WHERE negocio_id = ?', [nid]))[0]?.['n'];
  const nSuc = (await filas('SELECT COUNT(*) AS n FROM sucursales WHERE negocio_id = ?', [nid]))[0]?.['n'];
  for (let r = 2; r <= 3000; r++) {
    hr.getCell(r, 1).dataValidation = { type: 'list', allowBlank: true, formulae: [rango('A', Number(nProd))], showErrorMessage: true, errorStyle: 'warning', errorTitle: 'Platillo', error: 'Ese nombre no está en tu carta (puede ser una preparación). ¿Continuar?' };
    hr.getCell(r, 2).dataValidation = { type: 'list', allowBlank: true, formulae: [rango('C', insumos.length)], showErrorMessage: true, errorStyle: 'warning', errorTitle: 'Insumo nuevo', error: 'Ese insumo aún no existe. Al importar podrás crearlo o ligarlo a uno existente. ¿Continuar?' };
    hr.getCell(r, 4).dataValidation = { type: 'list', allowBlank: true, formulae: [rango('F', unidades.length)], showErrorMessage: true, errorStyle: 'stop', errorTitle: 'Unidad', error: 'Elige una unidad de la lista (g, kg, ml, l, pza…).' };
    hr.getCell(r, 6).dataValidation = { type: 'list', allowBlank: true, formulae: [rango('E', Number(nSuc))], showErrorMessage: true, errorStyle: 'stop', errorTitle: 'Sucursal', error: 'Elige una sucursal de la lista o deja vacío.' };
  }
  libro.views = [{ x: 0, y: 0, width: 20000, height: 12000, firstSheet: 0, activeTab: 1, visibility: 'visible' }];
  return Buffer.from(await libro.xlsx.writeBuffer());
}

/* ---------------- Lectura y vista previa ---------------- */
interface FilaLeida { fila: number; platillo: string; insumo: string; cantidad: number; unidad: string; unidadCruda: string; merma: number; sucursal: string }
export interface Opcion { id: number; nombre: string }
export interface Decisiones { productos?: Record<string, number | string>; insumos?: Record<string, number | string> }
export interface Vista {
  filas: number;
  platillos: { clave: string; nombre: string; sucursal: string | null; ingredientes: number; estado: 'ok' | 'dudoso' | 'no_encontrado' | 'repetido'; destino: { tipo: 'platillo' | 'preparacion'; id: number; nombre: string } | null; opciones: Opcion[] }[];
  insumos: { clave: string; nombre: string; unidad: string; estado: 'ok' | 'falta'; id: number | null; opciones: Opcion[] }[];
  errores: { fila: number; mensaje: string }[];
  /** Para elegir al crear/ligar insumos nuevos: unidades válidas y todos los insumos existentes. */
  unidades: string[];
  catalogo: Opcion[];
}

async function leerFilas(planilla: Buffer, propias: Set<string>, errores: { fila: number; mensaje: string }[]): Promise<FilaLeida[]> {
  const { default: ExcelJSLib } = await import('exceljs');
  const libro = new ExcelJSLib.Workbook();
  try { await libro.xlsx.load(planilla as unknown as ExcelJS.Buffer); } catch { throw fallo('No se pudo leer la planilla. Usa un archivo .xlsx (Excel), idealmente la plantilla descargada.'); }
  const hoja = libro.worksheets.find((h) => normalizar(h.name) === 'recetas') ?? libro.worksheets.find((h) => !['instrucciones', 'listas', 'ejemplo'].includes(normalizar(h.name)));
  if (!hoja) throw fallo('No encontré la hoja “Recetas” en la planilla.');
  const col = new Map<string, number>();
  hoja.getRow(1).eachCell((c, n) => {
    const t = normalizar(textoCelda(c.value).replace(/\*/g, '').replace('%', '')).trim();
    const clave = t === 'platillo' || t === 'producto' ? 'platillo' : t === 'insumo' || t === 'ingrediente' ? 'insumo' : t === 'cantidad' ? 'cantidad' : t === 'unidad' ? 'unidad' : t === 'merma' ? 'merma' : t === 'sucursal' ? 'sucursal' : '';
    if (clave) col.set(clave, n);
  });
  for (const k of ['platillo', 'insumo', 'cantidad']) if (!col.has(k)) throw fallo(`Falta la columna “${k[0]!.toUpperCase() + k.slice(1)}” en la fila 1 de la hoja “${hoja.name}”. Descarga la plantilla otra vez.`);
  const out: FilaLeida[] = [];
  hoja.eachRow((row, n) => {
    if (n === 1) return;
    const g = (k: string): string => (col.has(k) ? textoCelda(row.getCell(col.get(k)!).value) : '');
    const platillo = g('platillo'), insumo = g('insumo'), cant = g('cantidad');
    if (insumo === '' && cant === '') return;   // platillo sin ingredientes aún (plantilla precargada) o fila vacía
    if (platillo === '' || insumo === '') { errores.push({ fila: n, mensaje: 'Falta el platillo o el insumo.' }); return; }
    const cantidad = numeroDe(cant);
    if (!Number.isFinite(cantidad) || cantidad <= 0) { errores.push({ fila: n, mensaje: `La cantidad de “${insumo}” debe ser un número mayor a 0.` }); return; }
    const u = unidadDe(g('unidad'), propias);
    // Una unidad que no es estándar puede ser una presentación del insumo (lata, caja…): se resuelve al emparejar el insumo

    const mt = g('merma') === '' ? 0 : numeroDe(g('merma'));
    if (!Number.isFinite(mt) || mt < 0 || mt > 90) { errores.push({ fila: n, mensaje: 'La merma va de 0 a 90.' }); return; }
    out.push({ fila: n, platillo, insumo, cantidad, unidad: u ?? '', unidadCruda: u === null ? g('unidad') : '', merma: mt, sucursal: g('sucursal') });
  });
  return out;
}

/** Resuelve la unidad de una fila contra el insumo: estándar compatible, o una presentación («lata» = 400 g). Devuelve cantidad y unidad ya en términos del insumo, o null si no cuadra. */
function resolverUnidad(f: { cantidad: number; unidad: string; unidadCruda: string }, ins: { id: number; unidad: string; gramos: number | null; densidad?: number | null; equiv?: Puentes['equiv'] }, pres: Map<number, Map<string, number>>): { cantidad: number; unidad: string | null } | null {
  if (f.unidadCruda) {
    const k = normalizar(f.unidadCruda).replace(/s$/, '');
    const m = pres.get(ins.id);
    const fac = m ? ([...m.entries()].find(([n]) => n === normalizar(f.unidadCruda) || n.replace(/s$/, '') === k)?.[1] ?? null) : null;
    return fac === null ? null : { cantidad: f.cantidad * fac, unidad: null };
  }
  if (f.unidad === '' || f.unidad === ins.unidad) return { cantidad: f.cantidad, unidad: null };
  return convertirInsumo(1, f.unidad, ins.unidad, ins) === null ? null : { cantidad: f.cantidad, unidad: f.unidad };
}

async function catalogos(nid: number) {
  const productos = (await filas('SELECT id, nombre FROM productos WHERE negocio_id = ?', [nid])).map((p) => ({ id: Number(p['id']), nombre: String(p['nombre']) }));
  const insumos = (await filas('SELECT id, nombre, unidad, preparacion, pieza_gramos, densidad, equiv FROM inv_insumos WHERE negocio_id = ? AND activo = 1', [nid])).map((i) => ({ id: Number(i['id']), nombre: String(i['nombre']), unidad: String(i['unidad']), preparacion: Number(i['preparacion']) === 1, gramos: i['pieza_gramos'] === null ? null : Number(i['pieza_gramos']), densidad: i['densidad'] === null ? null : Number(i['densidad']), equiv: leerEquiv(i['equiv']) }));
  const sucursales = (await filas('SELECT id, nombre FROM sucursales WHERE negocio_id = ?', [nid])).map((s) => ({ id: Number(s['id']), nombre: String(s['nombre']) }));
  const propias = new Set((await filas('SELECT nombre FROM inv_unidades WHERE negocio_id = ?', [nid])).map((u) => String(u['nombre'])));
  const pres = new Map<number, Map<string, number>>();
  for (const p of await filas('SELECT insumo_id, nombre, factor FROM inv_presentaciones WHERE negocio_id = ?', [nid])) {
    const k = Number(p['insumo_id']); const m = pres.get(k) ?? new Map<string, number>(); m.set(normalizar(String(p['nombre'])), Number(p['factor'])); pres.set(k, m);
  }
  return { productos, insumos, sucursales, propias, pres };
}

export async function vistaPrevia(nid: number, planilla: Buffer): Promise<Vista> {
  const cat = await catalogos(nid);
  const errores: Vista['errores'] = [];
  const leidas = await leerFilas(planilla, cat.propias, errores);
  const porProd = new Map<string, typeof cat.productos>();
  for (const p of cat.productos) { const k = normalizar(p.nombre); porProd.set(k, [...(porProd.get(k) ?? []), p]); }
  const porIns = new Map<string, (typeof cat.insumos)[number]>();
  for (const i of cat.insumos) porIns.set(normalizar(i.nombre), i);
  for (const a of await filas('SELECT alias_norm, insumo_id FROM inv_insumo_alias WHERE negocio_id = ?', [nid])) { const i = cat.insumos.find((x) => x.id === Number(a['insumo_id'])); if (i && !porIns.has(String(a['alias_norm']))) porIns.set(String(a['alias_norm']), i); }
  const grupos = new Map<string, Vista['platillos'][number]>();
  const insumosVistos = new Map<string, Vista['insumos'][number]>();
  for (const f of leidas) {
    const kp = normalizar(f.platillo);
    const suc = f.sucursal ? cat.sucursales.find((s) => normalizar(s.nombre) === normalizar(f.sucursal)) : null;
    if (f.sucursal && !suc) { errores.push({ fila: f.fila, mensaje: `La sucursal “${f.sucursal}” no existe.` }); continue; }
    const gk = `${kp}|${suc?.id ?? 0}`;
    if (!grupos.has(gk)) {
      const exactos = porProd.get(kp) ?? [];
      const prep = cat.insumos.find((i) => i.preparacion && normalizar(i.nombre) === kp);
      let estado: Vista['platillos'][number]['estado'] = 'no_encontrado';
      let destino: Vista['platillos'][number]['destino'] = null;
      let opciones: Opcion[] = [];
      if (exactos.length === 1) { estado = 'ok'; destino = { tipo: 'platillo', id: exactos[0]!.id, nombre: exactos[0]!.nombre }; }
      else if (exactos.length > 1) { estado = 'repetido'; opciones = exactos; }
      else if (prep) { estado = 'ok'; destino = { tipo: 'preparacion', id: prep.id, nombre: prep.nombre }; }
      else { opciones = parecidos(kp, cat.productos); if (opciones.length) estado = 'dudoso'; }
      grupos.set(gk, { clave: gk, nombre: f.platillo, sucursal: suc?.nombre ?? null, ingredientes: 0, estado, destino, opciones });
    }
    grupos.get(gk)!.ingredientes++;
    const ki = normalizar(f.insumo);
    if (!insumosVistos.has(ki)) {
      const i = porIns.get(ki);
      insumosVistos.set(ki, i ? { clave: ki, nombre: i.nombre, unidad: i.unidad, estado: 'ok', id: i.id, opciones: [] } : { clave: ki, nombre: f.insumo, unidad: f.unidad || 'pza', estado: 'falta', id: null, opciones: parecidos(ki, cat.insumos) });
    }
    const iv = insumosVistos.get(ki)!;
    if (iv.estado === 'ok') {
      const base = cat.insumos.find((x) => x.id === iv.id)!;
      if (!resolverUnidad(f, base, cat.pres)) errores.push({ fila: f.fila, mensaje: `“${f.insumo}” está en ${iv.unidad}; “${f.unidadCruda || f.unidad}” no es una unidad compatible ni una presentación suya.` });
    } else if (f.unidadCruda) errores.push({ fila: f.fila, mensaje: `No reconozco la unidad “${f.unidadCruda}”.` });
  }
  return { filas: leidas.length, platillos: [...grupos.values()], insumos: [...insumosVistos.values()], errores, unidades: [...UNIDADES, ...cat.propias], catalogo: cat.insumos.filter((i) => !i.preparacion).map((i) => ({ id: i.id, nombre: i.nombre })).sort((a, b) => a.nombre.localeCompare(b.nombre, 'es')) };
}

/* ---------------- Aplicar ---------------- */
export interface DetalleReceta { nombre: string; tipo: 'platillo' | 'preparacion'; estado: 'guardada' | 'omitida'; ingredientes: number; motivo?: string }
export async function aplicarRecetas(nid: number, planilla: Buffer, dec: Decisiones): Promise<{ platillos: number; preparaciones: number; insumos_creados: number; insumos_nuevos: string[]; detalle: DetalleReceta[]; omitidos: string[]; errores: { fila: number; mensaje: string }[] }> {
  const cat = await catalogos(nid);
  const errores: Vista['errores'] = [];
  const leidas = await leerFilas(planilla, cat.propias, errores);
  const vista = await vistaPrevia(nid, planilla);
  const omitidos: string[] = [];
  const insMapa = new Map<string, { id: number; unidad: string; gramos: number | null; densidad?: number | null; equiv?: Puentes['equiv'] }>();
  let creados = 0;
  const insumosNuevos: string[] = [];
  const detalle: DetalleReceta[] = [];
  const destinoPlatillo = new Map<string, { tipo: 'platillo' | 'preparacion'; id: number } | null>();
  for (const g of vista.platillos) {
    let d: { tipo: 'platillo' | 'preparacion'; id: number } | null = g.destino ? { tipo: g.destino.tipo, id: g.destino.id } : null;
    const elegido = dec.productos?.[g.clave];
    if (elegido !== undefined) { const id = Number(elegido); d = id > 0 && cat.productos.some((p) => p.id === id) ? { tipo: 'platillo', id } : null; }
    if (!d) omitidos.push(`${g.nombre}${g.sucursal ? ` (${g.sucursal})` : ''}: sin platillo asignado`);
    destinoPlatillo.set(g.clave, d);
  }
  const r = await transaccion(async (tx) => {
    for (const iv of vista.insumos) {
      if (iv.estado === 'ok' && iv.id !== null) { insMapa.set(iv.clave, { id: iv.id, unidad: iv.unidad, gramos: cat.insumos.find((x) => x.id === iv.id)?.gramos ?? null, densidad: cat.insumos.find((x) => x.id === iv.id)?.densidad ?? null, equiv: cat.insumos.find((x) => x.id === iv.id)?.equiv ?? null }); continue; }
      const dcs = dec.insumos?.[iv.clave];
      if (dcs === undefined || String(dcs).startsWith('crear')) {
        const elegida = typeof dcs === 'string' && dcs.startsWith('crear:') ? dcs.slice(6) : iv.unidad;   // «crear:kg» = el usuario escogió la unidad
        const u = UNIDADES.includes(elegida) || cat.propias.has(elegida) ? elegida : 'pza';
        const [est, fe] = estandarDe(u);
        const r = await tx.ejecutar('INSERT INTO inv_insumos (negocio_id, nombre, unidad, estandar, factor_estandar) VALUES (?, ?, ?, ?, ?)', [nid, iv.nombre.slice(0, 80), u, est, fe]);
        insMapa.set(iv.clave, { id: r.insertId, unidad: u, gramos: null }); creados++; insumosNuevos.push(iv.nombre);
      } else {
        const id = Number(dcs);
        const e = cat.insumos.find((i) => i.id === id);
        if (e) insMapa.set(iv.clave, { id: e.id, unidad: e.unidad, gramos: e.gramos, densidad: e.densidad, equiv: e.equiv });
      }
    }
    const grupos = new Map<string, FilaLeida[]>();
    for (const f of leidas) {
      const suc = f.sucursal ? cat.sucursales.find((s) => normalizar(s.nombre) === normalizar(f.sucursal)) : null;
      if (f.sucursal && !suc) continue;
      const gk = `${normalizar(f.platillo)}|${suc?.id ?? 0}`;
      grupos.set(gk, [...(grupos.get(gk) ?? []), f]);
    }
    let platillos = 0, preps = 0;
    for (const [gk, fs] of grupos) {
      const d = destinoPlatillo.get(gk);
      if (!d) { detalle.push({ nombre: fs[0]!.platillo, tipo: 'platillo', estado: 'omitida', ingredientes: fs.length, motivo: 'No se encontró el platillo en el sistema.' }); continue; }
      const sid = Number(gk.split('|')[1]) || 0;
      const lineas = new Map<number, { cantidad: number; unidad: string | null; merma: number }>();
      let malo = false;
      for (const f of fs) {
        const im = insMapa.get(normalizar(f.insumo));
        if (!im) { omitidos.push(`${f.platillo}: el ingrediente “${f.insumo}” se omitió`); continue; }
        const rs = resolverUnidad(f, im, cat.pres);
        if (!rs) { omitidos.push(`${f.platillo}: ${f.insumo} (“${f.unidadCruda || f.unidad}” no es compatible con ${im.unidad})`); malo = true; continue; }
        const prev = lineas.get(im.id);
        if (prev && prev.unidad === rs.unidad) prev.cantidad += rs.cantidad; else if (!prev) lineas.set(im.id, { cantidad: rs.cantidad, unidad: rs.unidad, merma: f.merma });
      }
      if (malo || lineas.size === 0) { if (!malo) omitidos.push(`${fs[0]!.platillo}: sin ingredientes válidos`); detalle.push({ nombre: fs[0]!.platillo, tipo: d.tipo, estado: 'omitida', ingredientes: fs.length, motivo: malo ? 'Un ingrediente tiene una unidad que no es compatible con la del insumo.' : 'Sin ingredientes válidos.' }); continue; }
      if (d.tipo === 'preparacion') {
        if (lineas.has(d.id)) { omitidos.push(`${fs[0]!.platillo}: una preparación no puede llevarse a sí misma`); detalle.push({ nombre: fs[0]!.platillo, tipo: 'preparacion', estado: 'omitida', ingredientes: lineas.size, motivo: 'Una preparación no puede llevarse a sí misma.' }); continue; }
        await tx.ejecutar('DELETE FROM inv_prep_lineas WHERE prep_id = ?', [d.id]);
        for (const [iid, l] of lineas) await tx.ejecutar('INSERT INTO inv_prep_lineas (prep_id, insumo_id, cantidad, unidad, merma) VALUES (?, ?, ?, ?, ?)', [d.id, iid, Math.round(l.cantidad * 1000) / 1000, l.unidad, l.merma]);
        preps++; detalle.push({ nombre: fs[0]!.platillo, tipo: 'preparacion', estado: 'guardada', ingredientes: lineas.size });
      } else if (sid > 0) {
        await tx.ejecutar('DELETE FROM inv_receta_sucursal WHERE producto_id = ? AND sucursal_id = ?', [d.id, sid]);
        for (const [iid, l] of lineas) await tx.ejecutar('INSERT INTO inv_receta_sucursal (producto_id, sucursal_id, insumo_id, cantidad, unidad, merma) VALUES (?, ?, ?, ?, ?, ?)', [d.id, sid, iid, Math.round(l.cantidad * 1000) / 1000, l.unidad, l.merma]);
        platillos++; detalle.push({ nombre: fs[0]!.platillo, tipo: 'platillo', estado: 'guardada', ingredientes: lineas.size });
      } else {
        await tx.ejecutar('DELETE FROM inv_recetas WHERE producto_id = ?', [d.id]);
        for (const [iid, l] of lineas) await tx.ejecutar('INSERT INTO inv_recetas (producto_id, insumo_id, cantidad, unidad, merma) VALUES (?, ?, ?, ?, ?)', [d.id, iid, Math.round(l.cantidad * 1000) / 1000, l.unidad, l.merma]);
        platillos++; detalle.push({ nombre: fs[0]!.platillo, tipo: 'platillo', estado: 'guardada', ingredientes: lineas.size });
      }
    }
    return { platillos, preps };
  });
  return { platillos: r.platillos, preparaciones: r.preps, insumos_creados: creados, insumos_nuevos: insumosNuevos, detalle, omitidos, errores };
}
