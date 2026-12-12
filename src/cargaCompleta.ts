/**
 * Carga completa: UN libro de Excel (+ ZIP de fotos opcional) con las hojas Menú, Modificadores, Insumos, Preparaciones y Recetas.
 *
 *  - Se puede importar TODO de golpe o UNA sección a la vez (menu | modificadores | insumos | recetas): el motor es el mismo.
 *  - Las llaves son NOMBRES (sin importar mayúsculas, acentos ni espacios dobles):
 *      platillo = nombre · insumo = nombre · modificador = sección + opción · receta = platillo + modificador + insumo.
 *  - Primero se valida TODO en memoria (cruzando hojas y contra lo que ya existe) y se devuelve una vista previa; no se guarda nada.
 *  - Las fotos se ligan al platillo por nombre (archivo «taco-de-arrachera.jpg» ↔ «Taco de arrachera»), o por la columna Foto / el Código.
 *  - Al confirmar se guarda en orden: Menú+Modificadores (una transacción) → Insumos → Recetas. Como se validó todo antes, un fallo
 *    después del primer paso es raro; Insumos y Recetas usan los mismos motores de sus importadores individuales.
 */
import type ExcelJS from 'exceljs';
import { ejecutar, fila, filas, transaccion } from './db.js';
import { ErrorHttp, fallo } from './errores.js';
import { borrarFoto, procesarFoto } from './fotos.js';
import { leerZip, normalizar, siNo, textoCelda } from './importacion.js';
import { COLUMNAS as COLUMNAS_INSUMOS, aplicarInsumos, vistaPreviaInsumos } from './insumosExcel.js';
import { aplicarRecetas, numeroDe, unidadDe } from './recetasImportar.js';
import { CATALOGO } from './unidades.js';
import { cargarSharp } from './sharpPerezoso.js';
import { guardarExtras } from './rutas/admin/productos.js';

export type Seccion = 'todo' | 'menu' | 'modificadores' | 'insumos' | 'recetas';
export const SECCIONES: Seccion[] = ['todo', 'menu', 'modificadores', 'insumos', 'recetas'];
interface Contexto { nid: number; alcance: number | null; usuarioId: number }
export interface Aviso { hoja: string; fila: number; mensaje: string }

/* ---------------- Lectura del libro ---------------- */
const hn = (t: string): string => normalizar(t.replace(/\*/g, '').replace(/\([^)]*\)/g, '').replace('%', '')).replace(/\s+/g, ' ').trim();
const nombreClave = (t: string): string => normalizar(t);
interface Fila { fila: number; v: Record<string, string> }

const ALIAS: Record<string, Record<string, string[]>> = {
  menu: {
    categoria: ['categoria'], nombre: ['nombre del platillo', 'nombre', 'platillo'], precio: ['precio'], descripcion: ['descripcion'], porcion: ['porcion'],
    parrilla: ['parrilla', 'estacion'], disponible: ['disponible'], foto: ['foto', 'foto archivo en el zip'], codigo: ['codigo'],
  },
  modificadores: {
    platillo: ['platillo', 'producto'], grupo: ['seccion', 'grupo'], opcion: ['opcion', 'modificador', 'nombre'],
    precio: ['precio extra', 'precio general', 'precio'], precio_platillo: ['precio en este platillo', 'precio en el platillo'],
    codigo: ['codigo', 'codigo del modificador'], obligatorio: ['obligatorio', 'seccion obligatoria'], marcado: ['viene marcado', 'marcado'],
    todos: ['en todos los platillos', 'todos'], activo: ['activo'], sec_codigo: ['codigo de la seccion', 'codigo seccion'],
    prefijo: ['se lee junto al nombre', 'prefijo'], sec_desc: ['descripcion de la seccion'], seleccion: ['seleccion'],
  },
  preparaciones: { preparacion: ['preparacion'], insumo: ['insumo', 'ingrediente'], cantidad: ['cantidad'], unidad: ['unidad'], merma: ['merma', 'merma linea'] },
  recetas: { platillo: ['platillo', 'producto'], modificador: ['modificador'], modo: ['modo'], insumo: ['insumo', 'ingrediente'], cantidad: ['cantidad'], unidad: ['unidad'], merma: ['merma', 'merma linea'] },
};
const HOJAS: Record<string, string[]> = { menu: ['menu', 'productos'], modificadores: ['modificadores', 'extras'], insumos: ['insumos'], preparaciones: ['preparaciones'], recetas: ['recetas'] };

function hojaDe(libro: ExcelJS.Workbook, clave: string): ExcelJS.Worksheet | undefined {
  return libro.worksheets.find((h) => HOJAS[clave]!.includes(hn(h.name)));
}
function leerHoja(hoja: ExcelJS.Worksheet | undefined, tipo: string, avisos: Aviso[]): Fila[] {
  if (!hoja) return [];
  const mapa = ALIAS[tipo]!;
  const col = new Map<string, number>();
  hoja.getRow(1).eachCell((c, n) => {
    const t = hn(textoCelda(c.value));
    for (const [k, al] of Object.entries(mapa)) if (al.includes(t) && !col.has(k)) col.set(k, n);
  });
  const out: Fila[] = [];
  hoja.eachRow((row, n) => {
    if (n === 1) return;
    const v: Record<string, string> = {};
    let alguno = false;
    for (const [k, i] of col) { const t = textoCelda(row.getCell(i).value); v[k] = t; if (t !== '') alguno = true; }
    if (alguno) out.push({ fila: n, v });
  });
  if (out.length > 20000) avisos.push({ hoja: hoja.name, fila: 0, mensaje: 'La hoja tiene más de 20 000 filas; divide la carga.' });
  return out;
}

function dist(a: string, b: string, completa = false): number {
  if (!completa && Math.abs(a.length - b.length) > 2) return 9;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length]!;
}

/* ---------------- Modelo analizado ---------------- */
interface PlatilloN {
  fila: number; nombre: string; clave: string; categoria: string; categoriaId?: number; precio: number; descripcion: string; porcion: string;
  estacionId: number | null; disponible: '1' | '0' | ''; codigo: string; fotoTexto: string;
  idExistente?: number; fotoActual?: string | null; foto?: string; bytesFoto?: Uint8Array;
}
interface ExtraN {
  clave: string; grupo: string; nombre: string; precio: number | null; codigo: string; activo: '1' | '0' | ''; todos: '1' | '0' | ''; defecto: '1' | '0' | '';
  secCodigo: string; prefijo: '1' | '0' | ''; secDesc: string; idExistente?: number; sucursalExistente?: number | null;
}
interface VinculoN { platillo: string; extra: string; precio: number | null; obligatorio: boolean; marcado: '1' | '0' | '' }
interface RecExtraN { extra: string; insumo: string; modo: 'suma' | 'resta'; cantidad: number; unidad: string }

export interface Analisis {
  seccion: Seccion;
  errores: Aviso[]; avisos: Aviso[];
  menu: PlatilloN[]; extras: ExtraN[]; vinculos: VinculoN[]; recExtras: RecExtraN[];
  categoriasNuevas: string[];
  libroInsumos: Buffer | null; libroRecetas: Buffer | null;
  /** Insumos que las recetas usan y no existen: se crean solo con nombre y unidad base (opción «crear insumos faltantes»). */
  insumosAuto: { nombre: string; unidad: string; parecidos: string[] }[]; libroInsumosAuto: Buffer | null;
  insumosVista: Awaited<ReturnType<typeof vistaPreviaInsumos>> | null;
  recetasLineas: number; recetasPlatillos: number; preparacionesLineas: number;
  fotos: { casadas: number; huerfanas: string[]; sin_foto: string[]; repetidas: string[]; baja_calidad: string[]; no_imagen: string[]; sugeridas: { archivo: string; platillo: string; confianza: number }[] };
}

const num = (t: string): number => numeroDe(t.replace(/[$\s]/g, ''));

export async function analizar(ctx: Contexto, planilla: Buffer, zip: Buffer | null, seccion: Seccion, opciones: { crearInsumos?: boolean } = {}): Promise<Analisis> {
  const { nid, alcance } = ctx;
  const esDueno = alcance === null;
  const { default: ExcelJSLib } = await import('exceljs');
  const libro = new ExcelJSLib.Workbook();
  try { await libro.xlsx.load(planilla as unknown as ExcelJS.Buffer); } catch { throw fallo('No se pudo leer el archivo. Usa un .xlsx (Excel), idealmente la plantilla descargada.'); }

  const A: Analisis = {
    seccion, errores: [], avisos: [], menu: [], extras: [], vinculos: [], recExtras: [], categoriasNuevas: [],
    libroInsumos: null, libroRecetas: null, insumosAuto: [], libroInsumosAuto: null, insumosVista: null, recetasLineas: 0, recetasPlatillos: 0, preparacionesLineas: 0,
    fotos: { casadas: 0, huerfanas: [], sin_foto: [], repetidas: [], baja_calidad: [], no_imagen: [], sugeridas: [] },
  };
  const err = (hoja: string, f: number, mensaje: string): void => { A.errores.push({ hoja, fila: f, mensaje }); };
  const avi = (hoja: string, f: number, mensaje: string): void => { A.avisos.push({ hoja, fila: f, mensaje }); };
  const quiere = (s: Exclude<Seccion, 'todo'>): boolean => seccion === 'todo' || seccion === s;

  const hMenu = quiere('menu') ? hojaDe(libro, 'menu') : undefined;
  const hMod = quiere('modificadores') ? hojaDe(libro, 'modificadores') : undefined;
  const hIns = quiere('insumos') ? hojaDe(libro, 'insumos') : undefined;
  const hPrep = quiere('recetas') ? hojaDe(libro, 'preparaciones') : undefined;
  const hRec = quiere('recetas') ? hojaDe(libro, 'recetas') : undefined;
  if (seccion !== 'todo') {
    const f = { menu: hMenu, modificadores: hMod, insumos: hIns, recetas: hRec ?? hPrep }[seccion];
    if (!f) throw fallo(`No encontré la hoja «${{ menu: 'Menú', modificadores: 'Modificadores', insumos: 'Insumos', recetas: 'Recetas' }[seccion]}» en el libro.`);
  } else if (!hMenu && !hMod && !hIns && !hRec && !hPrep) throw fallo('No encontré ninguna hoja del libro (Menú, Modificadores, Insumos, Preparaciones, Recetas). Descarga la plantilla.');

  /* ---- Catálogos de la empresa ---- */
  const cats = new Map<string, number>();
  for (const c of await filas('SELECT id, nombre FROM categorias WHERE negocio_id = ?', [nid])) cats.set(nombreClave(String(c['nombre'])), Number(c['id']));
  const parrillas = new Map<string, number>();
  for (const e of await filas('SELECT id, nombre FROM estaciones WHERE negocio_id = ?', [nid])) parrillas.set(nombreClave(String(e['nombre'])), Number(e['id']));
  const prodsDb = await filas('SELECT id, nombre, codigo, foto, sucursal_id FROM productos WHERE negocio_id = ?', [nid]);
  const prodPorClave = new Map<string, Record<string, unknown>>();
  for (const p of prodsDb) {
    const k = nombreClave(String(p['nombre']));
    const suc = p['sucursal_id'] === null ? null : Number(p['sucursal_id']);
    if (alcance !== null && suc !== null && suc !== alcance) continue;   // de otra sucursal: no existe para este gerente
    if (!prodPorClave.has(k) || suc === alcance) prodPorClave.set(k, p);
  }
  const extrasDb = await filas('SELECT id, nombre, grupo, codigo, sucursal_id FROM extras WHERE negocio_id = ?', [nid]);
  const insDb = await filas('SELECT nombre, preparacion FROM inv_insumos WHERE negocio_id = ?', [nid]);
  const propias = new Set<string>((await filas('SELECT nombre FROM inv_unidades WHERE negocio_id = ?', [nid])).map((u) => String(u['nombre']).toLowerCase()));

  /* ---- MENÚ ---- */
  const filasMenu = leerHoja(hMenu, 'menu', A.avisos);
  const vistos = new Map<string, number>();
  const conError = new Set<string>();   // platillos con fila inválida: sus referencias no se reportan otra vez como «no existe»
  const codigos = new Map<string, number>();
  for (const f of filasMenu) {
    const g = (k: string): string => f.v[k] ?? '';
    const nombre = g('nombre').replace(/\s+/g, ' ').trim();
    const H = 'Menú';
    if (nombre === '') { err(H, f.fila, `Falta el nombre del platillo${g('categoria') || g('precio') ? ` (la fila trae categoría «${g('categoria')}» y precio «${g('precio')}»)` : ''}.`); continue; }
    if (nombre.length > 100) { err(H, f.fila, 'El nombre pasa de 100 caracteres.'); continue; }
    const clave = nombreClave(nombre);
    conError.add(clave);
    if (vistos.has(clave)) { err(H, f.fila, `«${nombre}» se repite (ya está en la fila ${vistos.get(clave)}). Cada platillo debe aparecer una sola vez.`); continue; }
    vistos.set(clave, f.fila);
    const precio = num(g('precio'));
    if (g('precio') === '') { err(H, f.fila, `«${nombre}»: falta el precio.`); continue; }
    if (!Number.isFinite(precio) || precio <= 0 || precio > 99999) { err(H, f.fila, `«${nombre}»: el precio «${g('precio')}» no es válido; escribe un número mayor que cero.`); continue; }
    const categoria = g('categoria').trim();
    if (categoria === '') { err(H, f.fila, `«${nombre}»: falta la categoría.`); continue; }
    const p: PlatilloN = {
      fila: f.fila, nombre, clave, categoria, precio: Math.round(precio * 100) / 100, descripcion: g('descripcion').trim(), porcion: g('porcion').trim(),
      estacionId: null, disponible: '', codigo: g('codigo').trim().toLocaleUpperCase('es-MX'), fotoTexto: g('foto').trim(),
    };
    if (p.descripcion.length > 255) { err(H, f.fila, `«${nombre}»: la descripción pasa de 255 caracteres.`); continue; }
    if (p.porcion.length > 40) { err(H, f.fila, `«${nombre}»: la porción pasa de 40 caracteres.`); continue; }
    if (p.codigo !== '') {
      if (!/^[A-Z0-9-]{1,20}$/.test(p.codigo)) { err(H, f.fila, `«${nombre}»: el código solo lleva letras, números y guion (máx. 20).`); continue; }
      if (codigos.has(p.codigo)) { err(H, f.fila, `El código ${p.codigo} se repite (fila ${codigos.get(p.codigo)}).`); continue; }
      codigos.set(p.codigo, f.fila);
    }
    const sd = siNo(g('disponible'));
    if (sd === 'raro') { err(H, f.fila, `«${nombre}»: «Disponible» debe ser Sí o No.`); continue; }
    p.disponible = sd ?? '';
    if (g('parrilla').trim() !== '') {
      const id = parrillas.get(nombreClave(g('parrilla')));
      if (!id) { err(H, f.fila, `«${nombre}»: la parrilla «${g('parrilla')}» no existe en tu empresa.`); continue; }
      p.estacionId = id;
    }
    const idCat = cats.get(nombreClave(categoria));
    if (idCat) p.categoriaId = idCat;
    else if (esDueno) { if (!A.categoriasNuevas.some((c) => nombreClave(c) === nombreClave(categoria))) A.categoriasNuevas.push(categoria); }
    else { err(H, f.fila, `«${nombre}»: la categoría «${categoria}» no existe. Pídele al dueño que la cree.`); continue; }
    const previo = prodPorClave.get(clave);
    if (previo) {
      p.idExistente = Number(previo['id']); p.fotoActual = (previo['foto'] as string | null) ?? null;
      if (alcance !== null && previo['sucursal_id'] === null) { err(H, f.fila, `«${nombre}» es de la carta general de la empresa; el dueño debe cambiarlo.`); continue; }
    } else {
      const parecido = [...prodPorClave.values()].map((x) => String(x['nombre'])).find((n) => nombreClave(n) !== clave && dist(nombreClave(n), clave) <= 1);
      if (parecido) avi(H, f.fila, `«${nombre}» se parece a «${parecido}», que ya existe. Si es el mismo, escríbelo igual para actualizarlo; si no, se creará uno nuevo.`);
    }
    A.menu.push(p);
  }
  const platillosConocidos = new Set<string>([...prodPorClave.keys(), ...A.menu.map((p) => p.clave), ...conError]);
  const nombreBonito = new Map<string, string>([...[...prodPorClave].map(([k, v]) => [k, String(v['nombre'])] as [string, string]), ...A.menu.map((p) => [p.clave, p.nombre] as [string, string])]);

  /* ---- MODIFICADORES ---- */
  const filasMod = leerHoja(hMod, 'modificadores', A.avisos);
  const extras = new Map<string, ExtraN>();
  const vincVistos = new Set<string>();
  const obligPorPlatillo = new Map<string, string>();
  let avisoSeleccion = false;
  const extraDb = (grupo: string, nombre: string): Record<string, unknown> | undefined => extrasDb
    .filter((x) => nombreClave(String(x['grupo'] ?? '')) === nombreClave(grupo) && nombreClave(String(x['nombre'])) === nombreClave(nombre))
    .sort((a, b) => (a['sucursal_id'] === alcance ? -1 : 0) - (b['sucursal_id'] === alcance ? -1 : 0))[0];
  for (const f of filasMod) {
    const g = (k: string): string => f.v[k] ?? '';
    const H = 'Modificadores';
    const grupo = g('grupo').replace(/\s+/g, ' ').trim(), nombre = g('opcion').replace(/\s+/g, ' ').trim(), platillo = g('platillo').replace(/\s+/g, ' ').trim();
    if (grupo === '') { err(H, f.fila, `Falta la sección${nombre ? ` de «${nombre}»` : ''} (columna «Sección»).`); continue; }
    if (nombre === '') { err(H, f.fila, `Falta la opción de la sección «${grupo}» (columna «Opción»).`); continue; }
    if (grupo.length > 40) { err(H, f.fila, `La sección «${grupo}» pasa de 40 caracteres.`); continue; }
    if (nombre.length > 60) { err(H, f.fila, `La opción «${nombre}» pasa de 60 caracteres.`); continue; }
    const precio = g('precio') === '' ? null : num(g('precio'));
    const precioP = g('precio_platillo') === '' ? null : num(g('precio_platillo'));
    for (const [v, etiqueta] of [[precio, 'precio'], [precioP, 'precio en el platillo']] as const) if (v !== null && (!Number.isFinite(v) || v < 0 || v > 99999)) { err(H, f.fila, `«${nombre}»: el ${etiqueta} debe ser un número de 0 o más.`); continue; }
    if ((precio !== null && !Number.isFinite(precio)) || (precioP !== null && !Number.isFinite(precioP))) continue;
    const flags: Record<string, '1' | '0' | ''> = {};
    let malo = false;
    for (const k of ['activo', 'todos', 'marcado', 'prefijo', 'obligatorio']) {
      const s = siNo(g(k));
      if (s === 'raro') { err(H, f.fila, `«${nombre}»: la columna «${k === 'marcado' ? 'Viene marcado' : k === 'todos' ? 'En todos los platillos' : k === 'prefijo' ? 'Se lee junto al nombre' : k.charAt(0).toUpperCase() + k.slice(1)}» debe ser Sí o No.`); malo = true; } else flags[k] = s ?? '';
    }
    if (malo) continue;
    const codigo = g('codigo').trim().toLocaleUpperCase('es-MX');
    if (codigo !== '' && !/^[A-Z0-9-]{1,20}$/.test(codigo)) { err(H, f.fila, `«${nombre}»: el código solo lleva letras, números y guion (máx. 20).`); continue; }
    if (g('seleccion') !== '' && !avisoSeleccion) { avisoSeleccion = true; avi(H, f.fila, 'La columna «Selección» es solo informativa: Comandia no distingue “una opción / varias” por sección, así que se ignora.'); }
    const clave = `${nombreClave(grupo)}|${nombreClave(nombre)}`;
    let x = extras.get(clave);
    if (!x) {
      x = { clave, grupo, nombre, precio: null, codigo: '', activo: '', todos: '', defecto: '', secCodigo: '', prefijo: '', secDesc: '' };
      const ex = extraDb(grupo, nombre);
      if (ex) { x.idExistente = Number(ex['id']); x.sucursalExistente = ex['sucursal_id'] === null ? null : Number(ex['sucursal_id']); }
      extras.set(clave, x);
    }
    const unir = <K extends keyof ExtraN>(k: K, nuevo: ExtraN[K], vacio: ExtraN[K], etiqueta: string): void => {
      if (nuevo === vacio) return;
      if (x![k] !== vacio && x![k] !== nuevo) err(H, f.fila, `«${nombre}» en «${grupo}» tiene dos valores distintos de «${etiqueta}» en filas diferentes. Deja uno solo.`);
      else x![k] = nuevo;
    };
    unir('precio', precio, null, 'Precio'); unir('codigo', codigo, '', 'Código'); unir('activo', flags['activo']!, '', 'Activo'); unir('todos', flags['todos']!, '', 'En todos los platillos');
    unir('prefijo', flags['prefijo']!, '', 'Se lee junto al nombre'); unir('secCodigo', g('sec_codigo').trim().toLocaleUpperCase('es-MX'), '', 'Código de la sección'); unir('secDesc', g('sec_desc').trim(), '', 'Descripción de la sección');
    if (platillo === '') { if (flags['marcado'] !== '') unir('defecto', flags['marcado']!, '', 'Viene marcado'); continue; }
    const pk = nombreClave(platillo);
    if (!platillosConocidos.has(pk)) { err(H, f.fila, `El platillo «${platillo}» no existe ni está en la hoja Menú.${[...platillosConocidos].map((n) => ({ n, d: dist(n, pk) })).filter((q) => q.d <= 2).map((q) => ` ¿Quisiste decir «${nombreBonito.get(q.n) ?? q.n}»?`).slice(0, 1).join('')}`); continue; }
    const vk = `${pk}|${clave}`;
    if (vincVistos.has(vk)) { err(H, f.fila, `«${nombre}» ya está ligado a «${platillo}» en otra fila.`); continue; }
    vincVistos.add(vk);
    const obl = flags['obligatorio'] === '1';
    if (obl) {
      const otro = obligPorPlatillo.get(pk);
      if (otro && otro !== nombreClave(grupo)) { err(H, f.fila, `«${platillo}» solo puede tener UNA sección obligatoria (ya marcaste «${otro}»).`); continue; }
      obligPorPlatillo.set(pk, nombreClave(grupo));
    }
    A.vinculos.push({ platillo: platillo, extra: clave, precio: precioP, obligatorio: obl, marcado: flags['marcado']! });
  }
  A.extras = [...extras.values()];
  /* Códigos de modificador: únicos en la empresa */
  const codExtra = new Map<string, string>();
  for (const x of A.extras) {
    if (x.codigo === '') continue;
    const choque = extrasDb.find((e) => String(e['codigo'] ?? '').toUpperCase() === x.codigo && Number(e['id']) !== x.idExistente);
    if (choque) err('Modificadores', 0, `El código ${x.codigo} (${x.nombre}) ya lo usa otro modificador de tu empresa.`);
    if (codExtra.has(x.codigo) && codExtra.get(x.codigo) !== x.clave) err('Modificadores', 0, `El código ${x.codigo} se repite en dos modificadores del archivo.`);
    codExtra.set(x.codigo, x.clave);
  }
  if (alcance !== null) for (const x of A.extras) {
    if (x.idExistente && x.sucursalExistente === null && (x.precio !== null || x.codigo || x.todos || x.activo)) avi('Modificadores', 0, `«${x.nombre}» es general de la empresa: solo se liga a tus platillos; sus datos no se cambian.`);
  }
  const opcionesConocidas = new Map<string, string[]>();   // nombre de opción → claves de modificador
  for (const x of A.extras) opcionesConocidas.set(nombreClave(x.nombre), [...(opcionesConocidas.get(nombreClave(x.nombre)) ?? []), x.clave]);
  for (const e of extrasDb) { const k = `${nombreClave(String(e['grupo'] ?? ''))}|${nombreClave(String(e['nombre']))}`; const n = nombreClave(String(e['nombre'])); const a = opcionesConocidas.get(n) ?? []; if (!a.includes(k)) opcionesConocidas.set(n, [...a, k]); }

  /* ---- INSUMOS (se delega al importador de insumos; aquí se arma un libro con sus encabezados) ---- */
  const nombresInsumo = new Set<string>(insDb.map((i) => nombreClave(String(i['nombre']))));
  const prepsConocidas = new Set<string>(insDb.filter((i) => Number(i['preparacion']) === 1).map((i) => nombreClave(String(i['nombre']))));
  if (hIns) {
    const porTitulo = new Map<string, string>();
    for (const c of COLUMNAS_INSUMOS) porTitulo.set(hn(c.titulo), c.titulo);
    porTitulo.set('merma', 'Merma de limpieza (%)'); porTitulo.set('precio de la presentacion', 'Precio');
    const sal = new ExcelJSLib.Workbook();
    const hs = sal.addWorksheet('Insumos');
    const colsOrigen: { n: number; destino: number }[] = [];
    let destinoN = 0;
    hIns.getRow(1).eachCell((c, n) => {
      const t = hn(textoCelda(c.value));
      const titulo = porTitulo.get(t);
      if (!titulo) { if (t !== '' && t !== 'costo por unidad' && t !== 'costo') avi('Insumos', 1, `La columna «${textoCelda(c.value).replace(/\*/g, '').trim()}» no se importa todavía y se ignora.`); return; }
      destinoN++; hs.getCell(1, destinoN).value = titulo; colsOrigen.push({ n, destino: destinoN });
    });
    let k = 1;
    const claveCol = colsOrigen.find((c) => hs.getCell(1, c.destino).value === 'Nombre');
    hIns.eachRow((row, n) => {
      if (n === 1) return;
      const vals = colsOrigen.map((c) => textoCelda(row.getCell(c.n).value));
      if (vals.every((v) => v === '')) return;
      k++;
      colsOrigen.forEach((c, i) => { if (vals[i] !== '') hs.getCell(k, c.destino).value = vals[i]!; });
      if (claveCol) {
        const nm = textoCelda(row.getCell(colsOrigen.find((c) => c.destino === claveCol.destino)!.n).value);
        if (nm !== '') {
          nombresInsumo.add(nombreClave(nm));
          const ip = colsOrigen.find((c) => hs.getCell(1, c.destino).value === 'Es preparación');
          if (ip && siNo(textoCelda(row.getCell(ip.n).value)) === '1') prepsConocidas.add(nombreClave(nm));
        }
      }
    });
    if (k > 1 && !claveCol) err('Insumos', 1, 'Falta la columna «Nombre».');
    else if (k > 1) {
      A.libroInsumos = Buffer.from(await sal.xlsx.writeBuffer());
      A.insumosVista = await vistaPreviaInsumos(nid, alcance, A.libroInsumos);
      for (const e of A.insumosVista.errores) err('Insumos', e.fila, e.mensaje);
      for (const a of A.insumosVista.avisos) avi('Insumos', 0, a);
    }
  }

  /* ---- PREPARACIONES + RECETAS ---- */
  const unidadOk = (t: string): boolean => t === '' || unidadDe(t, propias) !== null || true;   // las unidades raras (lata, caja…) las resuelve el motor de recetas contra el insumo
  void unidadOk;
  const faltantes = new Map<string, { nombre: string; unidad: string }>();
  const nombresExistentes = insDb.map((i) => String(i['nombre']));
  /** Receta que usa un insumo que no existe: con la opción activa se crea solo con nombre y unidad base; si no, es error. */
  const faltaInsumo = (hoja: string, f: number, ins: string, unidadTexto: string, continuacion: string): boolean => {
    if (!opciones.crearInsumos) { err(hoja, f, `El insumo «${ins}» no existe ni está en la hoja Insumos.${continuacion}`); return false; }
    const u = unidadDe(unidadTexto, propias);
    const grupo = u ? CATALOGO.find((g) => g.items.some((it) => it[0] === u)) : undefined;
    const base = grupo?.id === 'peso' ? 'g' : grupo?.id === 'vol' ? 'ml' : grupo?.id === 'cont' ? 'pza' : null;
    if (!base) { err(hoja, f, `El insumo «${ins}» no existe y no puedo deducir su unidad base (unidad escrita: «${unidadTexto || 'vacía'}»). Usa g, kg, ml, l o pza, o agrégalo en la hoja Insumos.`); return false; }
    const k = nombreClave(ins);
    const previo = faltantes.get(k);
    if (previo && previo.unidad !== base) { err(hoja, f, `«${ins}» aparece con unidades de tipos distintos (${previo.unidad} y ${base}); un insumo se controla en una sola.`); return false; }
    if (!previo) faltantes.set(k, { nombre: ins, unidad: base });
    nombresInsumo.add(k);
    return true;
  };
  const filasPrep = leerHoja(hPrep, 'preparaciones', A.avisos);
  const filasRec = leerHoja(hRec, 'recetas', A.avisos);
  const lineas: { hoja: string; fila: number; platillo: string; insumo: string; cantidad: number; unidad: string; merma: number }[] = [];
  const lineaVista = new Set<string>();
  const compuestoPor = new Map<string, Set<string>>();
  const leerMerma = (hoja: string, f: number, t: string, ins: string): number | null => {
    if (t === '') return 0;
    const m = num(t);
    if (!Number.isFinite(m) || m < 0 || m > 90) { err(hoja, f, `«${ins}»: la merma va de 0 a 90.`); return null; }
    return m;
  };
  for (const f of filasPrep) {
    const H = 'Preparaciones';
    const prep = (f.v['preparacion'] ?? '').replace(/\s+/g, ' ').trim(), ins = (f.v['insumo'] ?? '').replace(/\s+/g, ' ').trim();
    if (prep === '') { err(H, f.fila, `Falta la preparación${ins ? ` de «${ins}»` : ''}.`); continue; }
    if (ins === '') { err(H, f.fila, `Falta el insumo de «${prep}».`); continue; }
    if (!prepsConocidas.has(nombreClave(prep))) { err(H, f.fila, `«${prep}» no está marcada como preparación (columna «Es preparación» de la hoja Insumos).`); continue; }
    if (!nombresInsumo.has(nombreClave(ins)) && !faltaInsumo(H, f.fila, ins, f.v['unidad'] ?? '', '')) continue;
    const cant = num(f.v['cantidad'] ?? '');
    if (!Number.isFinite(cant) || cant <= 0) { err(H, f.fila, (f.v['cantidad'] ?? '') === '' ? `«${ins}»: falta la cantidad.` : `«${ins}»: la cantidad debe ser un número mayor a 0.`); continue; }
    if ((f.v['unidad'] ?? '').trim() === '') { err(H, f.fila, `«${ins}»: falta la unidad (g, ml, pza…).`); continue; }
    const m = leerMerma(H, f.fila, f.v['merma'] ?? '', ins); if (m === null) continue;
    const vk = `${nombreClave(prep)}|${nombreClave(ins)}`;
    if (lineaVista.has(vk)) { err(H, f.fila, `«${ins}» ya está en la receta de «${prep}».`); continue; }
    lineaVista.add(vk);
    compuestoPor.set(nombreClave(prep), (compuestoPor.get(nombreClave(prep)) ?? new Set()).add(nombreClave(ins)));
    lineas.push({ hoja: H, fila: f.fila, platillo: prep, insumo: ins, cantidad: cant, unidad: (f.v['unidad'] ?? '').trim(), merma: m });
    A.preparacionesLineas++;
  }
  const extraRecVista = new Map<string, { cantidad: number; unidad: string; modo: string }>();
  for (const f of filasRec) {
    const H = 'Recetas';
    const platillo = (f.v['platillo'] ?? '').replace(/\s+/g, ' ').trim(), ins = (f.v['insumo'] ?? '').replace(/\s+/g, ' ').trim(), modif = (f.v['modificador'] ?? '').replace(/\s+/g, ' ').trim();
    if (ins === '' && (f.v['cantidad'] ?? '') === '') continue;
    if (platillo === '') { err(H, f.fila, `Falta el platillo${ins ? ` de «${ins}»` : ''}.`); continue; }
    if (ins === '') { err(H, f.fila, `Falta el insumo de «${platillo}».`); continue; }
    if (!platillosConocidos.has(nombreClave(platillo)) && !prepsConocidas.has(nombreClave(platillo))) { err(H, f.fila, `El platillo «${platillo}» no existe ni está en la hoja Menú.`); continue; }
    if (!nombresInsumo.has(nombreClave(ins)) && !faltaInsumo(H, f.fila, ins, f.v['unidad'] ?? '', ' Agrégalo ahí (no se crean solos) o activa «Crear insumos que falten».')) continue;
    const cant = num(f.v['cantidad'] ?? '');
    if (!Number.isFinite(cant) || cant <= 0) { err(H, f.fila, (f.v['cantidad'] ?? '') === '' ? `«${ins}»: falta la cantidad.` : `«${ins}»: la cantidad debe ser un número mayor a 0.`); continue; }
    if ((f.v['unidad'] ?? '').trim() === '') { err(H, f.fila, `«${ins}»: falta la unidad (g, ml, pza…).`); continue; }
    const m = leerMerma(H, f.fila, f.v['merma'] ?? '', ins); if (m === null) continue;
    const unidad = (f.v['unidad'] ?? '').trim();
    if (modif === '') {
      const vk = `${nombreClave(platillo)}|${nombreClave(ins)}`;
      if (lineaVista.has(vk)) { err(H, f.fila, `«${ins}» ya está en la receta de «${platillo}».`); continue; }
      lineaVista.add(vk);
      compuestoPor.set(nombreClave(platillo), (compuestoPor.get(nombreClave(platillo)) ?? new Set()).add(nombreClave(ins)));
      lineas.push({ hoja: H, fila: f.fila, platillo, insumo: ins, cantidad: cant, unidad, merma: m });
      continue;
    }
    /* Receta de un modificador (base = vacío) */
    const claves = opcionesConocidas.get(nombreClave(modif)) ?? [];
    if (claves.length === 0) { err(H, f.fila, `El modificador «${modif}» no existe ni está en la hoja Modificadores.`); continue; }
    if (claves.length > 1) { err(H, f.fila, `«${modif}» existe en varias secciones; hoy la receta de un modificador va por su nombre, así que usa nombres distintos por sección.`); continue; }
    const modoT = normalizar(f.v['modo'] ?? '');
    if (modoT !== '' && !['suma', 'resta'].includes(modoT)) { err(H, f.fila, '«Modo» debe ser Suma o Resta.'); continue; }
    const modo = modoT === 'resta' ? 'resta' : 'suma';
    const vk = `${claves[0]}|${nombreClave(ins)}`;
    const previo = extraRecVista.get(vk);
    if (previo) { if (previo.cantidad !== cant || previo.modo !== modo) err(H, f.fila, `«${modif}» lleva «${ins}» con cantidades distintas en dos filas; la receta de un modificador es una sola.`); continue; }
    extraRecVista.set(vk, { cantidad: cant, unidad, modo });
    A.recExtras.push({ extra: claves[0]!, insumo: ins, modo, cantidad: cant, unidad });
  }
  /* Ciclos entre preparaciones */
  const visita = (k: string, pila: string[]): void => {
    if (pila.includes(k)) { err('Preparaciones', 0, `Ciclo: ${[...pila, k].join(' → ')}. Una preparación no puede contenerse a sí misma.`); return; }
    for (const h of compuestoPor.get(k) ?? []) if (prepsConocidas.has(h)) visita(h, [...pila, k]);
  };
  for (const k of compuestoPor.keys()) if (prepsConocidas.has(k)) visita(k, []);
  if (faltantes.size > 0) {
    const sal = new (await import('exceljs')).default.Workbook();
    const hs = sal.addWorksheet('Insumos');
    hs.getCell(1, 1).value = 'Nombre'; hs.getCell(1, 2).value = 'Unidad';
    let r = 2;
    for (const { nombre, unidad } of faltantes.values()) {
      hs.getCell(r, 1).value = nombre; hs.getCell(r, 2).value = unidad; r++;
      const k = nombreClave(nombre);
      const parecidos = nombresExistentes.filter((n) => { const c = nombreClave(n); return c !== k && (dist(c, k) <= 2 || (k.length > 4 && (c.includes(k) || k.includes(c)))); }).slice(0, 3);
      A.insumosAuto.push({ nombre, unidad, parecidos });
      if (parecidos.length) avi('Recetas', 0, `Se creará el insumo «${nombre}», pero ya existe algo parecido: ${parecidos.map((x) => `«${x}»`).join(', ')}. Si es el mismo, corrige el nombre en las recetas.`);
    }
    A.libroInsumosAuto = Buffer.from(await sal.xlsx.writeBuffer());
    const v = await vistaPreviaInsumos(nid, alcance, A.libroInsumosAuto);
    for (const e of v.errores) err('Insumos', e.fila, e.mensaje);
  }
  A.recetasLineas = lineas.length - A.preparacionesLineas;
  A.recetasPlatillos = new Set(lineas.filter((l) => l.hoja === 'Recetas').map((l) => nombreClave(l.platillo))).size;
  if (lineas.length > 0) {
    const sal = new ExcelJSLib.Workbook();
    const hs = sal.addWorksheet('Recetas');
    ['Platillo *', 'Insumo *', 'Cantidad *', 'Unidad', 'Merma %'].forEach((t, i) => { hs.getCell(1, i + 1).value = t; });
    lineas.forEach((l, i) => { const r = i + 2; hs.getCell(r, 1).value = l.platillo; hs.getCell(r, 2).value = l.insumo; hs.getCell(r, 3).value = l.cantidad; if (l.unidad) hs.getCell(r, 4).value = l.unidad; if (l.merma) hs.getCell(r, 5).value = l.merma; });
    A.libroRecetas = Buffer.from(await sal.xlsx.writeBuffer());
  }

  /* ---- FOTOS: casado por nombre ---- */
  if (zip && A.menu.length > 0) {
    const archivos = leerZip(zip);
    const usados = new Set<string>();
    const porNombre = new Map<string, string[]>();   // nombre normalizado del archivo (sin extensión) → archivos
    for (const k of [...archivos.keys()].sort()) {
      const base = k.replace(/\.[^.]+$/, '');
      const nk = nombreClave(base.replace(/[-_.]+/g, ' '));
      porNombre.set(nk, [...(porNombre.get(nk) ?? []), k]);
    }
    const sharp = await cargarSharp();
    for (const p of A.menu) {
      let candidatos: string[] = [];
      if (p.fotoTexto !== '') {
        const k = (p.fotoTexto.split(/[\\/]/).pop() ?? p.fotoTexto).toLowerCase();
        if (archivos.has(k)) candidatos = [k]; else { avi('Menú', p.fila, `«${p.nombre}»: no encontré el archivo «${p.fotoTexto}» en el ZIP.`); }
      }
      if (candidatos.length === 0) candidatos = porNombre.get(p.clave) ?? [];
      if (candidatos.length === 0 && p.codigo !== '') candidatos = porNombre.get(nombreClave(p.codigo)) ?? [];
      if (candidatos.length === 0) { if (!p.fotoActual) A.fotos.sin_foto.push(p.nombre); continue; }
      if (candidatos.length > 1) { A.fotos.repetidas.push(`${p.nombre}: ${candidatos.join(', ')} (se usa ${candidatos[0]})`); }
      const k = candidatos[0]!;
      const bytes = archivos.get(k)!;
      try {
        const meta = await sharp(Buffer.from(bytes)).metadata();
        if (!meta.format || !['jpeg', 'png', 'webp'].includes(meta.format)) throw new Error('formato');
        if (Math.min(meta.width ?? 0, meta.height ?? 0) < 600) A.fotos.baja_calidad.push(`${k} (${meta.width}×${meta.height}; se recomienda al menos 600 px del lado corto)`);
        p.bytesFoto = bytes; p.foto = k; usados.add(k); candidatos.forEach((c) => usados.add(c));
        A.fotos.casadas++;
      } catch { A.fotos.no_imagen.push(k); usados.add(k); }
    }
    A.fotos.huerfanas = [...archivos.keys()].filter((k) => !usados.has(k));
    /* Sugerencias por parecido para lo que no casó (nombres incompletos, con errores o con otro formato) */
    const pares: { archivo: string; p: PlatilloN; puntos: number }[] = [];
    for (const k of A.fotos.huerfanas) for (const p of A.menu.filter((x) => !x.bytesFoto && !x.foto)) pares.push({ archivo: k, p, puntos: parecidoNombre(k.replace(/\.[^.]+$/, ''), p.nombre) });
    pares.sort((a, b) => b.puntos - a.puntos);
    const archUsados = new Set<string>(), platUsados = new Set<string>();
    for (const q of pares) {
      if (q.puntos < 0.6 || archUsados.has(q.archivo) || platUsados.has(q.p.clave)) continue;
      const rivales = pares.filter((o) => o.archivo === q.archivo && o.p.clave !== q.p.clave).map((o) => o.puntos);
      if (rivales.some((r) => r > q.puntos - 0.1)) continue;   // ambiguo: no se sugiere
      archUsados.add(q.archivo); platUsados.add(q.p.clave);
      A.fotos.sugeridas.push({ archivo: q.archivo, platillo: q.p.nombre, confianza: Math.round(q.puntos * 100) });
    }
    A.fotos.huerfanas = A.fotos.huerfanas.filter((k) => !archUsados.has(k));
    A.fotos.sin_foto = A.fotos.sin_foto.filter((n) => !A.fotos.sugeridas.some((x) => x.platillo === n));
  } else if (A.menu.length > 0) {
    A.fotos.sin_foto = A.menu.filter((p) => !p.fotoActual).map((p) => p.nombre);
  }
  return A;
}

const PALABRAS_VACIAS = new Set(['de', 'del', 'la', 'el', 'los', 'las', 'con', 'y', 'al', 'a', 'en', 'img', 'foto', 'jpg', 'jpeg', 'png', 'copia']);
const fichas = (t: string): string[] => nombreClave(t.replace(/[-_.()]+/g, ' ')).replace(/[^a-z0-9ñ ]/g, ' ').split(/\s+/).filter((x) => x !== '' && !PALABRAS_VACIAS.has(x));
/** 0 a 1: qué tanto se parece el nombre de un archivo al de un platillo (tolera faltas de ortografía, orden y palabras sobrantes). */
export function parecidoNombre(archivo: string, platillo: string): number {
  const a = fichas(archivo), b = fichas(platillo);
  if (a.length === 0 || b.length === 0) return 0;
  const ta = a.join(' '), tb = b.join(' ');
  const global = 1 - dist(ta.slice(0, 60), tb.slice(0, 60), true) / Math.max(ta.length, tb.length, 1);
  let enlazadas = 0;
  for (const x of b) if (a.some((y) => y === x || (x.length > 3 && y.length > 3 && dist(x, y) <= 1))) enlazadas++;
  const palabras = enlazadas / Math.max(a.length, b.length);
  return Math.max(global > 0 ? global : 0, palabras);
}

/** Nombre de archivo canónico de un platillo: sin acentos, minúsculas y con guiones. */
export const nombreArchivoDe = (platillo: string): string => nombreClave(platillo).replace(/[^a-z0-9ñ]+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'platillo';

/** ZIP con las fotos renombradas como las espera el importador (las que casaron y las sugeridas). */
export async function zipCorregido(A: Analisis, zip: Buffer): Promise<{ zip: Buffer; cambios: { de: string; a: string }[] }> {
  const { zipSync } = await import('fflate');
  const archivos = leerZip(zip);
  const salida: Record<string, Uint8Array> = {};
  const cambios: { de: string; a: string }[] = [];
  const destino = new Map<string, string>();   // archivo original (minúsculas) → platillo
  for (const p of A.menu) if (p.foto) destino.set(p.foto, p.nombre);
  for (const s of A.fotos.sugeridas) destino.set(s.archivo, s.platillo);
  const usados = new Set<string>();
  for (const [k, bytes] of archivos) {
    const plat = destino.get(k);
    const ext = (k.match(/\.([a-z0-9]+)$/)?.[1] ?? 'jpg').replace('jpeg', 'jpg');
    let nuevo = plat ? `${nombreArchivoDe(plat)}.${ext}` : k;
    if (usados.has(nuevo)) nuevo = nuevo.replace(/(\.[^.]+)$/, `-${usados.size}$1`);
    usados.add(nuevo);
    salida[nuevo] = bytes;
    if (nuevo !== k) cambios.push({ de: k, a: nuevo });
  }
  return { zip: Buffer.from(zipSync(salida)), cambios };
}

/* ---------------- Aplicar ---------------- */
export interface ResultadoAplicar { categorias: number; platillos_nuevos: number; platillos_actualizados: number; extras_nuevos: number; extras_actualizados: number; vinculos: number; fotos: number; insumos_creados: number; insumos_actualizados: number; recetas_platillos: number; recetas_modificadores: number }

export async function aplicar(ctx: Contexto, A: Analisis): Promise<ResultadoAplicar> {
  const { nid, alcance } = ctx;
  const R: ResultadoAplicar = { categorias: 0, platillos_nuevos: 0, platillos_actualizados: 0, extras_nuevos: 0, extras_actualizados: 0, vinculos: 0, fotos: 0, insumos_creados: 0, insumos_actualizados: 0, recetas_platillos: 0, recetas_modificadores: 0 };
  const fotosNuevas: string[] = [];
  const ids = new Map<string, number>();     // platillo (clave) → id
  const idsExtra = new Map<string, number>();
  try {
    /* Fotos primero (fuera de la transacción); si algo falla se borran */
    const fotoDe = new Map<string, string>();
    for (const p of A.menu) {
      if (!p.bytesFoto) continue;
      try { const f = await procesarFoto(Buffer.from(p.bytesFoto), nid); fotosNuevas.push(f); fotoDe.set(p.clave, f); }
      catch (e) { A.avisos.push({ hoja: 'Menú', fila: p.fila, mensaje: `«${p.nombre}»: ${e instanceof ErrorHttp ? e.message : 'no se pudo guardar la foto.'}` }); }
    }
    for (const p of await filas('SELECT id, nombre, sucursal_id FROM productos WHERE negocio_id = ?', [nid])) {
      const suc = p['sucursal_id'] === null ? null : Number(p['sucursal_id']);
      if (alcance !== null && suc !== null && suc !== alcance) continue;
      const k = nombreClave(String(p['nombre']));
      if (!ids.has(k) || suc === alcance) ids.set(k, Number(p['id']));
    }
    const hayA = A.menu.length > 0 || A.extras.length > 0 || A.vinculos.length > 0;
    if (hayA) {
      const catIds = new Map<string, number>();
      for (const c of await filas('SELECT id, nombre FROM categorias WHERE negocio_id = ?', [nid])) catIds.set(nombreClave(String(c['nombre'])), Number(c['id']));
      const viejas: string[] = [];
      await transaccion(async (tx) => {
        for (const nombre of A.categoriasNuevas) {
          if (catIds.has(nombreClave(nombre))) continue;
          const sig = await fila('SELECT COALESCE(MAX(orden), 0) + 1 AS n FROM categorias WHERE negocio_id = ?', [nid]);
          const r = await tx.ejecutar('INSERT INTO categorias (negocio_id, nombre, orden) VALUES (?, ?, ?)', [nid, nombre.slice(0, 60), Number(sig?.['n'])]);
          catIds.set(nombreClave(nombre), r.insertId); R.categorias++;
        }
        /* Modificadores: secciones y opciones */
        let ordenG = Number((await fila('SELECT COALESCE(MAX(orden), 0) AS n FROM extra_grupos WHERE negocio_id = ?', [nid]))?.['n']);
        let ordenX = Number((await fila('SELECT COALESCE(MAX(orden), 0) AS n FROM extras WHERE negocio_id = ?', [nid]))?.['n']);
        const gruposHechos = new Set<string>();
        for (const x of A.extras) {
          const propio = alcance === null || x.sucursalExistente === alcance || x.idExistente === undefined;
          if (x.idExistente !== undefined && !propio) { idsExtra.set(x.clave, x.idExistente); continue; }   // general y es gerente: solo se liga
          if (!gruposHechos.has(nombreClave(x.grupo))) {
            gruposHechos.add(nombreClave(x.grupo));
            const g = await fila('SELECT id FROM extra_grupos WHERE negocio_id = ? AND nombre = ?', [nid, x.grupo]);
            if (!g) await tx.ejecutar('INSERT INTO extra_grupos (negocio_id, nombre, orden, sucursal_id) VALUES (?, ?, ?, ?)', [nid, x.grupo, ++ordenG, alcance]);
            if (x.secCodigo || x.prefijo !== '' || x.secDesc) {
              await tx.ejecutar('UPDATE extra_grupos SET codigo = COALESCE(NULLIF(?, \'\'), codigo), prefijo = COALESCE(?, prefijo), descripcion = COALESCE(NULLIF(?, \'\'), descripcion) WHERE negocio_id = ? AND nombre = ?',
                [x.secCodigo, x.prefijo === '' ? null : Number(x.prefijo), x.secDesc, nid, x.grupo]);
            }
          }
          if (x.idExistente !== undefined) {
            await tx.ejecutar(
              `UPDATE extras SET precio = COALESCE(?, precio), codigo = COALESCE(NULLIF(?, ''), codigo), activo = COALESCE(?, activo), todos = COALESCE(?, todos), defecto = COALESCE(?, defecto) WHERE id = ? AND negocio_id = ?`,
              [x.precio, x.codigo, x.activo === '' ? null : Number(x.activo), alcance === null && x.todos !== '' ? Number(x.todos) : null, x.defecto === '' ? null : Number(x.defecto), x.idExistente, nid]);
            idsExtra.set(x.clave, x.idExistente); R.extras_actualizados++;
          } else {
            const r = await tx.ejecutar(
              'INSERT INTO extras (negocio_id, sucursal_id, nombre, precio, activo, orden, codigo, grupo, todos, defecto) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
              [nid, alcance, x.nombre, x.precio ?? 0, x.activo === '0' ? 0 : 1, ++ordenX, x.codigo === '' ? null : x.codigo, x.grupo, alcance === null && x.todos === '1' ? 1 : 0, x.defecto === '1' ? 1 : 0]);
            idsExtra.set(x.clave, r.insertId); R.extras_nuevos++;
          }
        }
        /* Platillos */
        for (const p of A.menu) {
          const categoriaId = p.categoriaId ?? catIds.get(nombreClave(p.categoria));
          if (!categoriaId) throw fallo(`No se pudo crear la categoría «${p.categoria}».`);
          const nueva = fotoDe.get(p.clave) ?? null;
          if (p.idExistente) {
            await tx.ejecutar(
              `UPDATE productos SET categoria_id = ?, nombre = ?, precio = ?, descripcion = COALESCE(NULLIF(?, ''), descripcion), porcion = COALESCE(NULLIF(?, ''), porcion),
                      estacion_id = COALESCE(?, estacion_id), disponible = COALESCE(?, disponible), codigo = COALESCE(NULLIF(?, ''), codigo), foto = COALESCE(?, foto) WHERE id = ? AND negocio_id = ?`,
              [categoriaId, p.nombre, p.precio, p.descripcion, p.porcion, p.estacionId, p.disponible === '' ? null : Number(p.disponible), p.codigo, nueva, p.idExistente, nid]);
            if (nueva && p.fotoActual) viejas.push(p.fotoActual);
            ids.set(p.clave, p.idExistente); R.platillos_actualizados++;
          } else {
            const sig = await fila('SELECT COALESCE(MAX(orden), 0) + 1 AS n FROM productos WHERE negocio_id = ? AND categoria_id = ?', [nid, categoriaId]);
            const r = await tx.ejecutar(
              `INSERT INTO productos (negocio_id, sucursal_id, categoria_id, nombre, descripcion, precio, foto, disponible, codigo, porcion, estacion_id, pedir_opciones, opciones_obligatorias, grupo_obligatorio, orden)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, NULL, ?)`,
              [nid, alcance, categoriaId, p.nombre, p.descripcion === '' ? null : p.descripcion, p.precio, nueva, p.disponible === '0' ? 0 : 1, p.codigo === '' ? null : p.codigo, p.porcion === '' ? null : p.porcion, p.estacionId, Number(sig?.['n'])]);
            ids.set(p.clave, r.insertId); R.platillos_nuevos++;
            await tx.ejecutar('INSERT IGNORE INTO producto_extras (producto_id, extra_id) SELECT ?, id FROM extras WHERE negocio_id = ? AND todos = 1 AND sucursal_id IS NULL', [r.insertId, nid]);
          }
          if (nueva) R.fotos++;
        }
        /* Vínculos platillo ↔ modificador: la hoja manda para cada platillo que aparece en ella */
        const porPlatillo = new Map<string, VinculoN[]>();
        for (const v of A.vinculos) porPlatillo.set(nombreClave(v.platillo), [...(porPlatillo.get(nombreClave(v.platillo)) ?? []), v]);
        for (const [pk, vs] of porPlatillo) {
          const pid = ids.get(pk);
          if (!pid) throw fallo(`No se encontró el platillo «${vs[0]!.platillo}» al ligar sus modificadores.`);
          const lista: number[] = [];
          const precios = new Map<number, number>();
          for (const v of vs) { const eid = idsExtra.get(v.extra) ?? (await extraIdPorClave(nid, v.extra)); lista.push(eid); if (v.precio !== null) precios.set(eid, v.precio); }
          await guardarExtras(tx, pid, lista, precios);
          await tx.ejecutar('INSERT IGNORE INTO producto_extras (producto_id, extra_id) SELECT ?, id FROM extras WHERE negocio_id = ? AND todos = 1 AND sucursal_id IS NULL', [pid, nid]);
          const obl = vs.find((v) => v.obligatorio);
          const gruposObl = [...new Set(vs.filter((v) => v.obligatorio).map((v) => A.extras.find((x) => x.clave === v.extra)?.grupo).filter((g): g is string => !!g))];
          const grupoObl = obl ? (gruposObl.length ? gruposObl.join('|') : null) : null;
          await tx.ejecutar('UPDATE productos SET opciones_obligatorias = ?, grupo_obligatorio = ?, pedir_opciones = CASE WHEN ? = 1 THEN 1 ELSE pedir_opciones END WHERE id = ? AND negocio_id = ?', [obl ? 1 : 0, grupoObl, obl ? 1 : 0, pid, nid]);
          for (const v of vs) {
            const eid = idsExtra.get(v.extra) ?? (await extraIdPorClave(nid, v.extra));
            if (v.marcado === '1') await tx.ejecutar('INSERT IGNORE INTO extra_defecto_platillo (extra_id, producto_id) VALUES (?, ?)', [eid, pid]);
            else if (v.marcado === '0') await tx.ejecutar('DELETE FROM extra_defecto_platillo WHERE extra_id = ? AND producto_id = ?', [eid, pid]);
            R.vinculos++;
          }
        }
      });
      for (const f of viejas) await borrarFoto(f, nid);
    }
  } catch (e) {
    for (const f of fotosNuevas) await borrarFoto(f, nid);
    throw e;
  }

  /* Insumos */
  if (A.libroInsumos) {
    const r = await aplicarInsumos(nid, alcance, ctx.usuarioId, A.libroInsumos);
    R.insumos_creados = r.creados; R.insumos_actualizados = r.actualizados;
  }
  /* Insumos que faltaban y las recetas piden (solo nombre y unidad base) */
  if (A.libroInsumosAuto) {
    const r = await aplicarInsumos(nid, alcance, ctx.usuarioId, A.libroInsumosAuto);
    R.insumos_creados += r.creados;
  }
  /* Recetas de platillos y preparaciones */
  if (A.libroRecetas) {
    const r = await aplicarRecetas(nid, A.libroRecetas, {});
    R.recetas_platillos = r.platillos + r.preparaciones;
    for (const o of r.omitidos) A.avisos.push({ hoja: 'Recetas', fila: 0, mensaje: o });
  }
  /* Recetas de modificadores */
  if (A.recExtras.length > 0) {
    const insumos = new Map<string, { id: number; unidad: string }>();
    for (const i of await filas('SELECT id, nombre, unidad FROM inv_insumos WHERE negocio_id = ?', [nid])) insumos.set(nombreClave(String(i['nombre'])), { id: Number(i['id']), unidad: String(i['unidad']) });
    const propias = new Set<string>((await filas('SELECT nombre FROM inv_unidades WHERE negocio_id = ?', [nid])).map((u) => String(u['nombre']).toLowerCase()));
    const porExtra = new Map<string, RecExtraN[]>();
    for (const l of A.recExtras) porExtra.set(l.extra, [...(porExtra.get(l.extra) ?? []), l]);
    await transaccion(async (tx) => {
      for (const [clave, ls] of porExtra) {
        const eid = idsExtra.get(clave) ?? (await extraIdPorClave(nid, clave));
        await tx.ejecutar('DELETE FROM inv_receta_extras WHERE extra_id = ?', [eid]);
        for (const l of ls) {
          const ins = insumos.get(nombreClave(l.insumo));
          if (!ins) throw fallo(`El insumo «${l.insumo}» no existe (receta del modificador).`);
          const u = unidadDe(l.unidad, propias);
          await tx.ejecutar('INSERT INTO inv_receta_extras (extra_id, insumo_id, modo, cantidad, unidad) VALUES (?, ?, ?, ?, ?)', [eid, ins.id, l.modo, l.cantidad, u ?? ins.unidad]);
        }
        R.recetas_modificadores++;
      }
    });
  }
  return R;
}

async function extraIdPorClave(nid: number, clave: string): Promise<number> {
  const [g, n] = clave.split('|');
  for (const e of await filas('SELECT id, nombre, grupo FROM extras WHERE negocio_id = ?', [nid])) {
    if (nombreClave(String(e['grupo'] ?? '')) === g && nombreClave(String(e['nombre'])) === n) return Number(e['id']);
  }
  throw fallo('No se encontró un modificador al ligarlo.');
}
