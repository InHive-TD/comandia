/**
 * Libro de la carga completa: plantilla vacía, EJEMPLO de prueba (con su ZIP de fotos) y EXPORTACIÓN de lo que ya existe.
 * Los tres salen con el mismo formato que lee `cargaCompleta.ts`. Los campos obligatorios llevan «*», encabezado rojo y
 * se pintan de rojo en la fila si se dejan vacíos; el importador además dice exactamente cuál falta.
 * Para AGREGAR/QUITAR un campo: edita la lista de columnas de la hoja (aquí) y su alias en cargaCompleta.ts.
 */
import type ExcelJS from 'exceljs';
import { zipSync } from 'fflate';
import { filas } from './db.js';
import { plantillaInsumos } from './insumosExcel.js';
import { cargarSharp } from './sharpPerezoso.js';
import { CATALOGO } from './unidades.js';

export type Modo = 'vacia' | 'ejemplo' | 'exportar';
interface Col { t: string; w: number; req?: boolean; ayuda: string; lista?: string[] }
type Celda = string | number | null;

const ROJO = 'FFB3261E', MARRON = 'FF7A1F2B', GRIS = 'FF8A6D5B';
const SINO = ['Sí', 'No'];

const MENU: Col[] = [
  { t: 'Categoría', w: 18, req: true, ayuda: 'OBLIGATORIO. Sección de la carta (Tacos, Bebidas…). Si no existe, el dueño la crea al importar.' },
  { t: 'Nombre del platillo', w: 30, req: true, ayuda: 'OBLIGATORIO. Máx. 100 caracteres. Es la LLAVE: con este nombre se ligan modificadores, recetas y la foto. Si ya existe, se actualiza.' },
  { t: 'Precio', w: 10, req: true, ayuda: 'OBLIGATORIO. Número mayor que 0, sin signo $ (ej. 25 o 25.50).' },
  { t: 'Descripción', w: 40, ayuda: 'Opcional. Máx. 255 caracteres; la ve el cliente.' },
  { t: 'Porción', w: 14, ayuda: 'Opcional. Ej. «3 tacos», «250 g». Máx. 40.' },
  { t: 'Parrilla', w: 14, ayuda: 'Opcional. Estación de cocina; debe existir (ver hoja Listas).' },
  { t: 'Disponible', w: 11, ayuda: 'Opcional. Sí / No. Vacío = Sí (al actualizar, vacío conserva).', lista: SINO },
  { t: 'Foto (archivo en el ZIP)', w: 24, ayuda: 'Opcional. Nombre exacto del archivo. Si lo dejas vacío, la foto se busca por el NOMBRE del platillo (taco-de-arrachera.jpg ↔ Taco de arrachera) o por el Código.' },
  { t: 'Código', w: 10, ayuda: 'Opcional. Código corto único (letras, números, guion).' },
];
const MODIF: Col[] = [
  { t: 'Platillo', w: 26, ayuda: 'Platillo al que se liga (debe estar en Menú o ya existir). Vacío = solo define el modificador en el catálogo.' },
  { t: 'Sección', w: 18, req: true, ayuda: 'OBLIGATORIO. Grupo del modificador (Carne a elegir, Extras, Sin…). Máx. 40.' },
  { t: 'Opción', w: 20, req: true, ayuda: 'OBLIGATORIO. Nombre del modificador (Queso, Aguacate…). Máx. 60. Sección + Opción es su llave.' },
  { t: 'Precio extra', w: 11, ayuda: 'Opcional. Precio general del modificador (0 o más).' },
  { t: 'Precio en este platillo', w: 14, ayuda: 'Opcional. Precio solo en ese platillo (reemplaza al general). Requiere Platillo.' },
  { t: 'Código', w: 9, ayuda: 'Opcional. Código corto único del modificador (XQ = extra queso); se ve en la comanda.' },
  { t: 'Obligatorio', w: 11, ayuda: 'Opcional. Sí = el cliente debe elegir de esta SECCIÓN en este platillo (solo una sección obligatoria por platillo).', lista: SINO },
  { t: 'Viene marcado', w: 11, ayuda: 'Opcional. Sí = aparece ya marcado (en ese platillo; sin Platillo = en todos donde aparezca).', lista: SINO },
  { t: 'En todos los platillos', w: 12, ayuda: 'Opcional. Sí = se pone solo en cada platillo (incluidos los nuevos). Solo el dueño.', lista: SINO },
  { t: 'Activo', w: 8, ayuda: 'Opcional. Sí / No. Vacío = Sí.', lista: SINO },
  { t: 'Código de la sección', w: 12, ayuda: 'Opcional. Código de la sección (S = Sin, X = Extra).' },
  { t: 'Se lee junto al nombre', w: 13, ayuda: 'Opcional. Sí = «Sin» + «cebolla» se lee «Sin cebolla».', lista: SINO },
  { t: 'Descripción de la sección', w: 28, ayuda: 'Opcional. Texto de ayuda de la sección (máx. 200).' },
];
const PREP: Col[] = [
  { t: 'Preparación', w: 24, req: true, ayuda: 'OBLIGATORIO. Insumo marcado «Es preparación» en la hoja Insumos (salsa, marinado).' },
  { t: 'Insumo', w: 24, req: true, ayuda: 'OBLIGATORIO. Ingrediente; debe estar en la hoja Insumos o ya existir.' },
  { t: 'Cantidad', w: 11, req: true, ayuda: 'OBLIGATORIO. Cuánto entra en UNA tanda. Mayor a 0.' },
  { t: 'Unidad', w: 10, req: true, ayuda: 'OBLIGATORIO. g, kg, ml, l, pza… compatible con la del insumo.' },
  { t: 'Merma % línea', w: 12, ayuda: 'Opcional. 0 a 90.' },
];
const RECETA: Col[] = [
  { t: 'Platillo', w: 26, req: true, ayuda: 'OBLIGATORIO. Platillo de la hoja Menú o ya existente.' },
  { t: 'Modificador (vacío = receta base)', w: 22, ayuda: 'Opcional. Si lo llenas, la fila es la receta de ese modificador (lo que suma o resta).' },
  { t: 'Modo', w: 9, ayuda: 'Opcional, solo con modificador: Suma (default) o Resta.', lista: ['Suma', 'Resta'] },
  { t: 'Insumo', w: 24, req: true, ayuda: 'OBLIGATORIO. Insumo de la hoja Insumos o ya existente (no se crea solo).' },
  { t: 'Cantidad', w: 11, req: true, ayuda: 'OBLIGATORIO. Por UNA porción. Mayor a 0.' },
  { t: 'Unidad', w: 10, req: true, ayuda: 'OBLIGATORIO. g, kg, ml, l, pza…' },
  { t: 'Merma % línea', w: 12, ayuda: 'Opcional. 0 a 90.' },
];

function hoja(libro: ExcelJS.Workbook, nombre: string, cols: Col[], datos: Celda[][], opciones: { ejemplo?: boolean } = {}): ExcelJS.Worksheet {
  const h = libro.addWorksheet(nombre, { views: [{ state: 'frozen', ySplit: 1 }] });
  cols.forEach((c, i) => {
    h.getColumn(i + 1).width = c.w;
    const cel = h.getCell(1, i + 1);
    cel.value = c.req ? `${c.t} *` : c.t;
    cel.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cel.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: c.req ? ROJO : GRIS } };
    cel.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cel.note = c.ayuda;
  });
  h.getRow(1).height = 32;
  datos.forEach((fila, r) => fila.forEach((v, c) => { if (v !== null && v !== '') h.getCell(r + 2, c + 1).value = v; }));
  const filasMax = Math.max(datos.length + 200, 300);
  cols.forEach((c, i) => {
    if (c.lista) for (let r = 2; r <= filasMax; r++) h.getCell(r, i + 1).dataValidation = { type: 'list', allowBlank: true, formulae: [`"${c.lista.join(',')}"`] };
  });
  /* Obligatorio vacío en una fila que ya tiene algo → rojo */
  const letra = (n: number): string => { let s = ''; for (let x = n; x > 0; x = Math.floor((x - 1) / 26)) s = String.fromCharCode(65 + ((x - 1) % 26)) + s; return s; };
  const ultima = letra(cols.length);
  cols.forEach((c, i) => {
    if (!c.req) return;
    const L = letra(i + 1);
    h.addConditionalFormatting({
      ref: `${L}2:${L}${filasMax}`,
      rules: [{ type: 'expression', priority: i + 1, formulae: [`AND(COUNTA($A2:$${ultima}2)>0,LEN(TRIM(${L}2))=0)`], style: { fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFFFC9C4' } } } }],
    });
  });
  if (opciones.ejemplo) for (let r = 2; r <= datos.length + 1; r++) h.getRow(r).font = { color: { argb: 'FF2F4F2F' } };
  return h;
}

/* ---------------- Ejemplo de prueba ---------------- */
const EJ_MENU: Celda[][] = [
  ['Tacos', 'Taco de arrachera', 38, 'Arrachera a las brasas en tortilla de maíz, con cebolla y cilantro.', '1 taco', null, 'Sí', null, 'TAC-01'],
  ['Tacos', 'Taco de pastor', 28, 'Pastor al trompo con piña.', '1 taco', null, 'Sí', null, 'TAC-02'],
  ['Quesadillas', 'Quesadilla de queso', 55, 'Tortilla de harina con queso Oaxaca.', null, null, 'Sí', 'quesadilla-queso.jpg', null],
  ['Bebidas', 'Agua de horchata', 30, null, '500 ml', null, 'Sí', null, null],
];
const EJ_MOD: Celda[][] = [
  ['Taco de arrachera', 'Carne a elegir', 'Arrachera', 0, null, 'CA', 'Sí', 'Sí', null, 'Sí', 'C', null, 'Elige la carne del taco'],
  ['Taco de arrachera', 'Carne a elegir', 'Pastor', 0, null, 'CP', 'Sí', null, null, 'Sí', 'C', null, null],
  ['Taco de arrachera', 'Extras', 'Queso', 15, 12, 'XQ', null, null, null, 'Sí', 'X', null, null],
  ['Taco de arrachera', 'Extras', 'Aguacate', 20, null, 'XA', null, null, null, 'Sí', 'X', null, null],
  ['Taco de pastor', 'Extras', 'Queso', null, null, null, null, null, null, null, null, null, null],
  ['Taco de pastor', 'Sin', 'Cebolla', 0, null, 'SC', null, null, null, 'Sí', 'S', 'Sí', null],
  ['Quesadilla de queso', 'Extras', 'Aguacate', null, 25, null, null, null, null, null, null, null, null],
];
const EJ_INS: Celda[][] = [
  ['Tortilla de maíz', 'Abarrotes', 'pza', 'Paquete', 50, 'pza', 45, null, null, 5, null, null, null],
  ['Arrachera', 'Carnes', 'g', 'Caja', 5, 'kg', 1100, null, null, 8, null, null, null],
  ['Carne al pastor', 'Carnes', 'g', 'Charola', 2, 'kg', 380, null, null, 0, null, null, null],
  ['Cebolla', 'Verduras', 'g', null, null, null, null, null, null, 15, null, null, null],
  ['Cilantro', 'Verduras', 'g', null, null, null, null, null, null, 20, null, null, null],
  ['Queso Oaxaca', 'Lácteos', 'g', 'Bolsa', 1, 'kg', 190, null, null, 0, null, null, null],
  ['Aguacate', 'Verduras', 'g', null, null, null, null, null, null, 25, null, null, null],
  ['Tortilla de harina', 'Abarrotes', 'pza', 'Paquete', 20, 'pza', 38, null, null, 0, null, null, null],
  ['Arroz', 'Abarrotes', 'g', 'Costal', 10, 'kg', 240, null, null, 0, null, null, null],
  ['Agua', 'Abarrotes', 'ml', null, null, null, null, null, null, 0, null, null, null],
  ['Azúcar', 'Abarrotes', 'g', 'Bolsa', 2, 'kg', 48, null, null, 0, null, null, null],
  ['Base de horchata', 'Preparaciones', 'ml', null, null, null, null, null, null, 0, 'Sí', 3000, null],
];
const EJ_PREP: Celda[][] = [
  ['Base de horchata', 'Arroz', 500, 'g', null],
  ['Base de horchata', 'Agua', 2500, 'ml', null],
  ['Base de horchata', 'Azúcar', 300, 'g', null],
];
const EJ_REC: Celda[][] = [
  ['Taco de arrachera', null, null, 'Tortilla de maíz', 2, 'pza', null],
  ['Taco de arrachera', null, null, 'Arrachera', 80, 'g', null],
  ['Taco de arrachera', null, null, 'Cebolla', 10, 'g', null],
  ['Taco de arrachera', null, null, 'Cilantro', 5, 'g', null],
  ['Taco de pastor', null, null, 'Tortilla de maíz', 2, 'pza', null],
  ['Taco de pastor', null, null, 'Carne al pastor', 70, 'g', null],
  ['Taco de pastor', null, null, 'Cebolla', 10, 'g', null],
  ['Quesadilla de queso', null, null, 'Tortilla de harina', 1, 'pza', null],
  ['Quesadilla de queso', null, null, 'Queso Oaxaca', 90, 'g', null],
  ['Agua de horchata', null, null, 'Base de horchata', 500, 'ml', null],
  ['Taco de arrachera', 'Queso', 'Suma', 'Queso Oaxaca', 25, 'g', null],
  ['Taco de arrachera', 'Aguacate', 'Suma', 'Aguacate', 30, 'g', null],
  ['Taco de pastor', 'Cebolla', 'Resta', 'Cebolla', 10, 'g', null],
];

/** ZIP de fotos del ejemplo: dos fotos que casan por nombre, una por la columna Foto y una huérfana para ver el reporte. */
export async function zipEjemploFotos(): Promise<Buffer> {
  const sharp = await cargarSharp();
  const hacer = async (texto: string, color: string): Promise<Uint8Array> => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="900"><rect width="900" height="900" fill="${color}"/><text x="450" y="470" font-size="64" font-family="sans-serif" fill="#fff" text-anchor="middle">${texto}</text></svg>`;
    return new Uint8Array(await sharp(Buffer.from(svg)).jpeg({ quality: 80 }).toBuffer());
  };
  return Buffer.from(zipSync({
    'taco-de-arrachera.jpg': await hacer('Taco de arrachera', '#8a3b2b'),
    'Taco de pastor.jpg': await hacer('Taco de pastor', '#b0631f'),
    'quesadilla-queso.jpg': await hacer('Quesadilla', '#c79a2a'),
    'foto-sin-platillo.jpg': await hacer('Sin platillo', '#4b5d6b'),
  }));
}

/* ---------------- Exportación ---------------- */
async function datosExportados(nid: number, alcance: number | null): Promise<{ menu: Celda[][]; modif: Celda[][]; prep: Celda[][]; rec: Celda[][] }> {
  const filtroP = alcance === null ? '' : ' AND (p.sucursal_id IS NULL OR p.sucursal_id = ' + Number(alcance) + ')';
  const prods = await filas(
    `SELECT p.id, p.nombre, p.descripcion, p.precio, p.porcion, p.disponible, p.codigo, p.foto, c.nombre AS categoria, e.nombre AS parrilla
       FROM productos p JOIN categorias c ON c.id = p.categoria_id LEFT JOIN estaciones e ON e.id = p.estacion_id
      WHERE p.negocio_id = ?${filtroP} ORDER BY c.orden, c.id, p.orden, p.nombre`, [nid]);
  const menu: Celda[][] = prods.map((p) => [String(p['categoria']), String(p['nombre']), Number(p['precio']), (p['descripcion'] as string | null) ?? null, (p['porcion'] as string | null) ?? null, (p['parrilla'] as string | null) ?? null, Number(p['disponible']) === 1 ? 'Sí' : 'No', null, (p['codigo'] as string | null) ?? null]);
  const nombreProd = new Map(prods.map((p) => [Number(p['id']), p]));

  const filtroX = alcance === null ? '' : ' AND (x.sucursal_id IS NULL OR x.sucursal_id = ' + Number(alcance) + ')';
  const extras = await filas(
    `SELECT x.id, x.nombre, x.precio, x.activo, x.codigo, x.grupo, x.todos, x.defecto, g.codigo AS gcodigo, g.prefijo, g.descripcion AS gdesc
       FROM extras x LEFT JOIN extra_grupos g ON g.negocio_id = x.negocio_id AND g.nombre = x.grupo
      WHERE x.negocio_id = ?${filtroX} ORDER BY x.grupo, x.orden, x.id`, [nid]);
  const links = await filas('SELECT pe.producto_id, pe.extra_id, pe.precio FROM producto_extras pe JOIN productos p ON p.id = pe.producto_id WHERE p.negocio_id = ?', [nid]);
  const defP = await filas('SELECT d.extra_id, d.producto_id FROM extra_defecto_platillo d JOIN extras x ON x.id = d.extra_id WHERE x.negocio_id = ?', [nid]);
  const modif: Celda[][] = [];
  const oblig = new Map<number, string>();
  for (const p of await filas('SELECT id, grupo_obligatorio FROM productos WHERE negocio_id = ? AND opciones_obligatorias = 1', [nid])) oblig.set(Number(p['id']), String(p['grupo_obligatorio'] ?? ''));
  for (const x of extras) {
    const base = (platillo: string | null, precioP: number | null, obl: boolean, marcado: boolean): Celda[] => [
      platillo, String(x['grupo'] ?? ''), String(x['nombre']), Number(x['precio']), precioP, (x['codigo'] as string | null) ?? null, obl ? 'Sí' : null,
      marcado ? 'Sí' : (Number(x['defecto']) === 1 && platillo === null ? 'Sí' : null), Number(x['todos']) === 1 ? 'Sí' : null, Number(x['activo']) === 1 ? null : 'No',
      (x['gcodigo'] as string | null) ?? null, Number(x['prefijo']) === 1 ? 'Sí' : null, (x['gdesc'] as string | null) ?? null];
    const ls = links.filter((l) => Number(l['extra_id']) === Number(x['id']) && nombreProd.has(Number(l['producto_id'])));
    if (ls.length === 0) { modif.push(base(null, null, false, false)); continue; }
    for (const l of ls) {
      const pid = Number(l['producto_id']);
      modif.push(base(String(nombreProd.get(pid)!['nombre']), l['precio'] === null ? null : Number(l['precio']), oblig.get(pid) !== undefined && oblig.get(pid)!.split('|').includes(String(x['grupo'] ?? '')), defP.some((d) => Number(d['extra_id']) === Number(x['id']) && Number(d['producto_id']) === pid)));
    }
  }

  const prep: Celda[][] = [];
  for (const l of await filas('SELECT i.nombre AS prep, j.nombre AS insumo, l.cantidad, COALESCE(l.unidad, j.unidad) AS unidad, l.merma FROM inv_prep_lineas l JOIN inv_insumos i ON i.id = l.prep_id JOIN inv_insumos j ON j.id = l.insumo_id WHERE i.negocio_id = ? ORDER BY i.nombre, j.nombre', [nid])) {
    prep.push([String(l['prep']), String(l['insumo']), Number(l['cantidad']), String(l['unidad']), Number(l['merma']) > 0 ? Number(l['merma']) : null]);
  }
  const rec: Celda[][] = [];
  for (const l of await filas('SELECT r.producto_id, i.nombre AS insumo, r.cantidad, COALESCE(r.unidad, i.unidad) AS unidad, r.merma FROM inv_recetas r JOIN inv_insumos i ON i.id = r.insumo_id WHERE i.negocio_id = ? ORDER BY r.producto_id, i.nombre', [nid])) {
    const p = nombreProd.get(Number(l['producto_id']));
    if (p) rec.push([String(p['nombre']), null, null, String(l['insumo']), Number(l['cantidad']), String(l['unidad']), Number(l['merma']) > 0 ? Number(l['merma']) : null]);
  }
  for (const l of await filas(`SELECT x.nombre AS modif, x.grupo, r.modo, i.nombre AS insumo, r.cantidad, COALESCE(r.unidad, i.unidad) AS unidad
                                 FROM inv_receta_extras r JOIN extras x ON x.id = r.extra_id JOIN inv_insumos i ON i.id = r.insumo_id WHERE x.negocio_id = ? ORDER BY x.nombre`, [nid])) {
    const platillo = links.filter((k) => extras.find((x) => Number(x['id']) === Number(k['extra_id']))?.['nombre'] === l['modif'])[0];
    const nom = platillo ? String(nombreProd.get(Number(platillo['producto_id']))?.['nombre'] ?? '') : '';
    if (nom === '') continue;
    rec.push([nom, String(l['modif']), l['modo'] === 'resta' ? 'Resta' : 'Suma', String(l['insumo']), Number(l['cantidad']), String(l['unidad']), null]);
  }
  return { menu, modif, prep, rec };
}

/* ---------------- Libro ---------------- */
export async function generarLibro(modo: Modo, nid: number, alcance: number | null): Promise<Buffer> {
  const { default: ExcelJSLib } = await import('exceljs');
  const libro = new ExcelJSLib.Workbook();
  libro.creator = 'Comandia';
  const hi = libro.addWorksheet('Instrucciones', { views: [{ showGridLines: false }] });
  hi.getColumn(1).width = 120;
  const textos = [
    'Carga completa — un solo libro',
    modo === 'ejemplo' ? 'ESTE ES UN EJEMPLO DE PRUEBA: súbelo junto con el ZIP de fotos de ejemplo para ver la vista previa. No guarda nada hasta que confirmes.' : modo === 'exportar' ? 'Esta es tu información actual en formato de carga: edítala y vuelve a subirla (los nombres existentes se actualizan).' : 'Llena las hojas que necesites; puedes subir todo junto o una hoja a la vez (Menú → Modificadores → Insumos → Recetas).',
    '',
    'Los encabezados en ROJO con * son OBLIGATORIOS. Si dejas uno vacío en una fila con datos, la celda se pinta de rojo y, al importar, se te dice exactamente qué fila y qué campo falta.',
    'Las llaves son NOMBRES (no importan mayúsculas ni acentos): el platillo se llama igual en Menú, Modificadores y Recetas; el insumo igual en Insumos, Preparaciones y Recetas.',
    'Una referencia a un platillo, insumo o modificador que no existe NO se crea sola: es un error y se indica la fila.',
    'Fotos: ZIP aparte. Cada archivo se liga al platillo por su nombre (taco-de-arrachera.jpg ↔ «Taco de arrachera»), por la columna Foto o por el Código. Recomendado: mínimo 600 px del lado corto.',
    'Siempre verás una vista previa; nada se guarda hasta que confirmes. Pasa el cursor sobre cada encabezado para ver su ayuda.',
    'Hojas: Menú · Modificadores · Insumos · Preparaciones · Recetas · Listas (solo consulta).',
  ];
  textos.forEach((t, i) => { const c = hi.getCell(i + 1, 1); c.value = t; c.alignment = { wrapText: true, vertical: 'top' }; if (i === 0) c.font = { bold: true, size: 16, color: { argb: MARRON } }; });

  let d: Awaited<ReturnType<typeof datosExportados>> = { menu: [], modif: [], prep: [], rec: [] };
  if (modo === 'ejemplo') d = { menu: EJ_MENU, modif: EJ_MOD, prep: EJ_PREP, rec: EJ_REC };
  else if (modo === 'exportar') d = await datosExportados(nid, alcance);
  hoja(libro, 'Menú', MENU, d.menu, { ejemplo: modo === 'ejemplo' });
  hoja(libro, 'Modificadores', MODIF, d.modif, { ejemplo: modo === 'ejemplo' });

  /* Insumos: se toma la hoja del importador de insumos (mismas columnas obligatorias y validaciones) */
  const ins = new ExcelJSLib.Workbook();
  await ins.xlsx.load((await plantillaInsumos(nid, alcance, modo === 'exportar')) as unknown as ExcelJS.Buffer);
  const hIns = ins.worksheets.find((h) => h.name.toLowerCase() === 'insumos') ?? ins.worksheets[1];
  const destino = libro.addWorksheet('Insumos', { views: [{ state: 'frozen', ySplit: 1 }] });
  if (hIns) {
    const nCols = hIns.getRow(1).cellCount;
    for (let c = 1; c <= nCols; c++) {
      destino.getColumn(c).width = hIns.getColumn(c).width ?? 14;
      const o = hIns.getCell(1, c), n = destino.getCell(1, c);
      const texto = String(typeof o.value === 'object' && o.value && 'richText' in o.value ? (o.value as { richText: { text: string }[] }).richText.map((r) => r.text).join('') : o.value ?? '');
      n.value = texto; n.font = o.font; n.fill = o.fill; n.alignment = o.alignment; if (o.note) n.note = o.note;
      if (/\*/.test(texto)) { n.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ROJO } }; n.font = { bold: true, color: { argb: 'FFFFFFFF' } }; }
    }
    destino.getRow(1).height = 32;
    hIns.eachRow((row, r) => { if (r === 1) return; row.eachCell((cel, c) => { if (cel.value !== null && cel.value !== '') destino.getCell(r, c).value = cel.value; }); });
    if (modo === 'ejemplo') EJ_INS.forEach((fila, i) => {
      const cabeceras = Array.from({ length: nCols }, (_, k) => String(destino.getCell(1, k + 1).value).replace(/\s*\*$/, '').toLowerCase());
      const poner = (titulo: string, v: Celda): void => { const k = cabeceras.indexOf(titulo.toLowerCase()); if (k >= 0 && v !== null) destino.getCell(i + 2, k + 1).value = v; };
      const [nombre, categoria, unidad, pres, trae, unTrae, precio, , , merma, esPrep, rinde] = fila;
      poner('Nombre', nombre!); poner('Categoría', categoria!); poner('Unidad', unidad!); poner('Se compra en', pres!); poner('Trae', trae!); poner('Unidad de lo que trae', unTrae!);
      poner('Precio', precio!); poner('Merma de limpieza (%)', merma === 0 ? null : merma!); poner('Es preparación', esPrep!); poner('Rinde', rinde!);
    });
  }
  hoja(libro, 'Preparaciones', PREP, d.prep, { ejemplo: modo === 'ejemplo' });
  hoja(libro, 'Recetas', RECETA, d.rec, { ejemplo: modo === 'ejemplo' });

  /* Listas de consulta */
  const hl = libro.addWorksheet('Listas');
  const cats = (await filas('SELECT nombre FROM categorias WHERE negocio_id = ? ORDER BY orden, id', [nid])).map((x) => String(x['nombre']));
  const est = (await filas('SELECT nombre FROM estaciones WHERE negocio_id = ? ORDER BY id', [nid])).map((x) => String(x['nombre']));
  const uni = CATALOGO.flatMap((g) => g.items.map((i) => i[0]));
  [['Categorías', cats], ['Parrillas', est], ['Unidades', uni], ['Sí / No', SINO]].forEach(([t, ls], i) => {
    hl.getColumn(i + 1).width = 20;
    const c = hl.getCell(1, i + 1); c.value = t as string; c.font = { bold: true };
    (ls as string[]).forEach((v, r) => { hl.getCell(r + 2, i + 1).value = v; });
  });
  return Buffer.from(await libro.xlsx.writeBuffer());
}
