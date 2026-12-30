/* Inventario y proveedores (módulo opcional, solo aparece si la plataforma lo activó para la empresa). Se carga después de admin.js. */
const dlgInventario = $('dlg-inventario');
const inv = { datos: null, sucursal: null, sucs: [], q: '', tab: 'existencias', pagina: 'existencias', sucursales: [], trabajo: '', corrTemporal: false };
/* Cada página del grupo «Inventario» del menú muestra sus propias pestañas (si son más de una). */
const INV_PAGINAS = {
  existencias: { titulo: 'Existencias', boton: 'btn-inv-existencias', tabs: ['existencias', 'caducidad'], kpi: true },
  insumos: { titulo: 'Insumos', boton: 'btn-inv-insumos', tabs: ['insumos'], kpi: false },
  preparados: { titulo: 'Preparados', boton: 'btn-inv-preparados', tabs: ['preparados'], kpi: false },
  resurtir: { titulo: 'Resurtir', boton: 'btn-inv-resurtir', tabs: ['porcomprar', 'compras'], kpi: false },
  proveedores: { titulo: 'Proveedores', boton: 'btn-inv-proveedores', tabs: ['proveedores'], kpi: false },
  mermas: { titulo: 'Mermas', boton: 'btn-inv-mermas', tabs: ['mermas', 'movimientos'], kpi: true },
};
/* Unidades estándar con su grupo: se pueden convertir entre sí dentro del mismo grupo (g↔kg, ml↔L…). Las propias de la empresa van aparte. */
const UNIDAD_GRUPOS = [
  ['Peso', [['mg', 'mg · miligramo'], ['g', 'g · gramo'], ['kg', 'kg · kilogramo'], ['oz', 'oz · onza'], ['lb', 'lb · libra']]],
  ['Volumen', [['ml', 'ml · mililitro'], ['cl', 'cl · centilitro'], ['l', 'L · litro'], ['cdta', 'cdta · cucharadita'], ['cda', 'cda · cucharada'], ['taza', 'taza']]],
  ['Conteo', [['pza', 'pza · pieza'], ['docena', 'docena']]],
];
const UNIDAD_CORTO = { l: 'L' };
const UNIDAD_TXT = new Proxy(UNIDAD_CORTO, { get: (o, k) => (k in o ? o[k] : String(k)) });   // lo que no esté en la lista se muestra tal cual (unidades propias)
const num = (n) => Number(n).toLocaleString('es-MX', { maximumFractionDigits: 3 });

async function iniciarInventario(intento = 1) {
  try {
    const e = await pedir(API + 'admin/inventario/estado.php');
    if (e.catalogo_unidades) aplicarCatalogoUnidades(e.catalogo_unidades, e.unidades_propias || []);
    $('grupo-inventario').hidden = !e.activo;
    $('grupo-jornada').hidden = !e.activo;
    // Insumos: el gerente también entra (agrega los suyos y deshabilita los generales); las recetas siguen siendo del administrador
    $('btn-inv-mermas').hidden = !e.activo || !e.mermas_on;
    $('btn-inv-recetas').hidden = esGerente || !e.recetas_on;
    $('btn-inv-preparados').hidden = !e.recetas_on;
    $('btn-inv-ajustes').hidden = !e.activo || (esGerente && !e.recetas_on);   // el gerente entra solo a «Cocina» (quién prepara y pide resurtido)
  } catch {
    // Un fallo pasajero (por ejemplo, mientras el servidor se reinicia por una actualización) no debe esconder el menú: se reintenta solo
    if (intento < 6) setTimeout(() => iniciarInventario(intento + 1), 3000 * intento);
    else $('grupo-inventario').hidden = true;
  }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && $('grupo-inventario').hidden) iniciarInventario(); });

/** Conversión de una cantidad para un insumo concreto: por familia y, entre familias, con sus puentes (peso de una pieza y densidad). NaN si no se puede. */
function factorIns(u, i) { const e = i && i.equiv && i.equiv[u]; if (e) return e; return U_FAMILIA[u] ? [U_FAMILIA[u], U_FACTOR[u]] : null; }
function convInsumo(v, de, a, i) {
  if (de === a) return v;
  const x = factorIns(de, i), y = factorIns(a, i);
  if (!x || !y) return NaN;
  if (x[0] === y[0]) return (v * x[1]) / y[1];
  const k = { peso: 1, vol: i && i.densidad > 0 ? i.densidad : null, cont: i && i.pieza_gramos > 0 ? i.pieza_gramos : null };
  if (!k[x[0]] || !k[y[0]]) return NaN;
  return ((v * x[1] * k[x[0]]) / k[y[0]]) / y[1];
}
/** Sugerencias de densidad (g por ml), aproximadas: cambian según marca y cómo se llene la taza. */
const DENSIDADES = [['Agua', 1], ['Leche', 1.03], ['Aceite vegetal', 0.92], ['Miel', 1.42], ['Harina de trigo', 0.52], ['Azúcar', 0.83], ['Sal fina', 1.2], ['Mantequilla', 0.95]];
/** Unidades propias de la empresa: { nombre, familia: 'peso'|'vol'|'cont'|null, factor } (sin familia = no convierte). */
const MIS_UNIDADES = [];
const GRUPO_EMPAQUE = 'Empaques y porciones';
function registrarUnidadPropia(u) {
  if (!u || !u.nombre || MIS_UNIDADES.some((x) => x.nombre === u.nombre)) return;
  MIS_UNIDADES.push(u);
  if (u.familia && u.factor > 0) {
    U_FACTOR[u.nombre] = u.factor; U_FAMILIA[u.nombre] = u.familia;
    const fam = FAMILIAS.find((x) => x.id === u.familia); if (fam && !fam.unidades.includes(u.nombre)) fam.unidades.push(u.nombre);
    const idx = ['peso', 'vol', 'cont'].indexOf(u.familia); if (idx >= 0 && RC_FAMILIAS[idx] && !RC_FAMILIAS[idx].includes(u.nombre)) RC_FAMILIAS[idx].push(u.nombre);
  } else { const o = FAMILIAS.find((x) => x.id === 'otra'); if (!o.unidades.includes(u.nombre)) o.unidades.push(u.nombre); }
}
/** El catálogo estándar de unidades viene del servidor (única fuente): aquí se vuelcan las tablas que usa el panel. */
function aplicarCatalogoUnidades(cat, propias = []) {
  UNIDAD_GRUPOS.length = 0; MIS_UNIDADES.length = 0;
  for (const k of Object.keys(U_FACTOR)) delete U_FACTOR[k];
  for (const k of Object.keys(U_FAMILIA)) delete U_FAMILIA[k];
  RC_FAMILIAS.length = 0;
  for (const f of FAMILIAS) f.unidades = [];
  for (const g of cat) {
    UNIDAD_GRUPOS.push([g.grupo, g.items.map(([k, t]) => [k, t])]);
    for (const [k, t, f] of g.items) {
      const corto = t.split(' · ')[0];
      if (corto !== k) UNIDAD_CORTO[k] = corto;
      if (f !== null) { U_FACTOR[k] = f; U_FAMILIA[k] = g.id; }
    }
    const fam = FAMILIAS.find((x) => x.id === g.id);
    if (fam) fam.unidades = g.items.map((i) => i[0]);
    else if (g.id === 'empaque') FAMILIAS.find((x) => x.id === 'otra').unidades = g.items.map((i) => i[0]);
    if (g.id !== 'empaque') RC_FAMILIAS.push(g.items.map((i) => i[0]));
  }
  for (const u of propias) registrarUnidadPropia(u);
}
/** Grupos para los desplegables de unidad: el catálogo estándar + «Mis unidades». `familia` limita a una familia (peso, vol o cont). */
function gruposUnidades(familia = null) {
  const gs = [];
  for (const [g, items] of UNIDAD_GRUPOS) {
    const sel = familia ? items.filter(([k]) => U_FAMILIA[k] === familia) : items;
    if (sel.length) gs.push({ etiqueta: g, items: sel });
  }
  const mias = MIS_UNIDADES.filter((u) => !familia || u.familia === familia).map((u) => [u.nombre, u.familia ? `${u.nombre} · = ${num(u.factor)} ${U_BASE[u.familia]}` : u.nombre]);
  if (mias.length) gs.push({ etiqueta: 'Mis unidades', items: mias });
  return gs;
}
const U_BASE = { peso: 'g', vol: 'ml', cont: 'pza' };
/** Panel para crear una unidad nueva. Siempre se define con su equivalencia («1 caja = 400 g»), así convierte en todo el sistema. Devuelve el nombre o null. */
function abrirNuevaUnidad(nombreInicial = '', familia = null) {
  return new Promise((resolver) => {
    const d = document.createElement('dialog'); d.className = 'dlg-confirmar';
    const f = el('div', 'formulario');
    f.append(el('h3', '', 'Nueva unidad'));
    const nombre = el('input'); nombre.type = 'text'; nombre.maxLength = 20; nombre.value = nombreInicial || ''; nombre.placeholder = 'Ej. caja, bolsa, manojo';
    const cant = el('input'); cant.type = 'text'; cant.inputMode = 'decimal'; cant.placeholder = 'Cuánto equivale';
    const base = selectorColapsable({ grupos: () => gruposUnidades(familia).filter((g) => g.etiqueta !== 'Mis unidades' && g.etiqueta !== GRUPO_EMPAQUE), valor: familia === 'vol' ? 'ml' : familia === 'cont' ? 'pza' : 'g', buscar: false });
    const cabeza = el('div', 'sc-fila'); cabeza.append(cant, base);
    const lab = (t, n) => { const l = el('label', '', t); l.append(n); return l; };
    const ayuda = el('small', 'ef-nota', '');
    const pinta = () => { const c = Number(String(cant.value).replace(',', '.')); ayuda.textContent = nombre.value.trim() && c > 0 ? `1 ${nombre.value.trim()} = ${num(c)} ${UNIDAD_TXT[base.value]}. Así el sistema lo convierte solo en recetas, compras e inventario.` : 'Toda unidad se convierte a una unidad base (g, ml o pieza), para poder usarla en recetas, compras e inventario.'; };
    nombre.addEventListener('input', pinta); cant.addEventListener('input', pinta); base.addEventListener('change', pinta); pinta();
    const err = el('p', 'msg-error'); err.setAttribute('role', 'alert');
    const no = el('button', 'btn', 'Cancelar'); no.type = 'button'; const si = el('button', 'btn principal', 'Crear unidad'); si.type = 'button';
    const fila = el('div', 'acciones-dialogo'); fila.append(no, si);
    f.append(lab('Nombre', nombre), lab('1 unidad equivale a…', cabeza), ayuda, err, fila);
    d.append(f); document.body.append(d); d.showModal(); nombre.focus();
    const fin = (v) => { d.close(); d.remove(); resolver(v); };
    no.addEventListener('click', () => fin(null)); d.addEventListener('cancel', (e) => { e.preventDefault(); fin(null); });
    si.addEventListener('click', async () => {
      err.textContent = '';
      try {
        const r = await enviarJson(API + 'admin/inventario.php', { accion: 'unidad_crear', nombre: nombre.value, equivale_cantidad: String(cant.value).replace(',', '.'), equivale_unidad: base.value });
        registrarUnidadPropia(r.unidad); avisar('Unidad creada: ' + r.unidad.nombre); fin(r.unidad.nombre);
      } catch (e) { err.textContent = e.message; }
    });
  });
}

function invError(t) { $('inv-error').textContent = t || ''; }
async function invEnviar(cuerpo, aviso, ruta = 'admin/inventario.php') {
  invError('');
  try {
    const r = await enviarJson(API + ruta, cuerpo);
    if (aviso) avisar(aviso);
    await cargarInventario();
    return r;
  } catch (err) { invError(err.message); return null; }
}

async function cargarInventario() {
  const q = inv.sucs.length ? '?sucursal=' + inv.sucs.join(',') : (inv.sucursal ? '?sucursal=' + inv.sucursal : '');
  inv.datos = await pedir(API + 'admin/inventario.php' + q);
  pintarInventario();
}

function campo(etiqueta, nodo) { const l = el('label', '', etiqueta); l.append(nodo); return l; }
function entrada(tipo, valor, extra = {}) { const i = el('input'); i.type = tipo; i.value = valor ?? ''; Object.assign(i, extra); return i; }
/** Selector de proveedor con «＋ Nuevo proveedor…» (solo el administrador de la empresa): se crea al guardar, sin salir de la pantalla. */
function selectorProveedor(d, valor) {
  const sel = selector([['', 'Sin proveedor'], ...d.proveedores.map((p) => [p.id, p.nombre])], valor);
  const caja = el('div', 'inv-unidad'); caja.append(sel);
  if (!d.puede_editar_catalogo) { caja.resolver = async () => sel.value; Object.defineProperty(caja, 'value', { get: () => sel.value }); return caja; }
  sel.append(new Option('＋ Nuevo proveedor…', '__nuevo'));
  let previo = sel.value;
  // Al elegir «＋ Nuevo proveedor…» se abre el formulario completo del proveedor (contacto, teléfono, entrega…) y se crea ahí mismo
  sel.addEventListener('change', async () => {
    if (sel.value !== '__nuevo') { previo = sel.value; return; }
    sel.value = previo;
    const p = await abrirAlta('proveedor', {});
    if (p) { const o = new Option(p.nombre, p.id); sel.insertBefore(o, sel.querySelector('option[value="__nuevo"]')); sel.value = p.id; previo = p.id; if (d.proveedores) d.proveedores.push({ id: Number(p.id), nombre: p.nombre }); }
  });
  Object.defineProperty(caja, 'value', { get: () => sel.value });
  caja.resolver = async () => sel.value;
  return caja;
}
function selector(opciones, valor) { const s = el('select'); for (const [v, t] of opciones) s.append(new Option(t, String(v))); s.value = String(valor ?? ''); return s; }
function tabla(cabeceras, filas) {
  const t = el('table', 'tabla-inv'); const th = el('tr');
  for (const c of cabeceras) th.append(el('th', '', c));
  t.append(th);
  for (const f of filas) { const tr = el('tr'); for (const c of f) { const td = el('td'); if (c instanceof Node) td.append(c); else td.textContent = c ?? ''; tr.append(td); } t.append(tr); }
  return t;
}
function boton(texto, fn, clase = 'chico') { const b = el('button', 'btn ' + clase, texto); b.type = 'button'; b.addEventListener('click', fn); return b; }

function pintarInventario() {
  const d = inv.datos; const c = $('inv-contenido'); c.replaceChildren();
  const pg = INV_PAGINAS[inv.pagina];
  $('inv-titulo').textContent = 'Inventario · ' + pg.titulo;
  $('inv-titulo').hidden = true;   // el título ya está en la barra superior: se ahorra la línea
  if (!pg.tabs.includes(inv.tab)) inv.tab = pg.tabs[0];
  $('inv-tabs').hidden = pg.tabs.length < 2;
  for (const b of document.querySelectorAll('#inv-tabs [data-tab]')) { b.hidden = !pg.tabs.includes(b.dataset.tab); b.classList.toggle('activo', b.dataset.tab === inv.tab); }
  $('inv-catalogo-aviso').hidden = d.puede_editar_catalogo || inv.tab !== 'proveedores';
  if (inv.corrTemporal && !inv.corr) {   // terminó (o se canceló) una corrección hecha desde «Todas las sucursales»: se vuelve a la vista de todas
    inv.corrTemporal = false; aplicarAlcance();
    if (inv.sucs.length > 1) { cargarInventario().catch((x) => invError(x.message)); return; }
  }
  const varias = inv.sucs.length > 1;
  if (inv.tab !== 'existencias' || varias) inv.corr = null;
  $('inv-corregir').hidden = inv.tab !== 'existencias' || !!inv.corr;
  if ($('inv-importar-caja')) $('inv-importar-caja').hidden = inv.tab !== 'existencias' || !!inv.corr;
  pintarSelectorSucursales();
  const r = d.resumen;
  const res = el('div', 'inv-resumen');
  for (const [t, v] of [['Valor del inventario', dinero.format(r.valor_inventario)], ['Insumos por debajo del mínimo', String(r.bajo_minimo)], ['Mermas (30 días)', dinero.format(r.mermas_30d)]]) {
    const k = el('div', 'inv-kpi'); k.append(el('small', '', t), el('strong', '', v)); res.append(k);
  }
  if (pg.kpi) c.append(res);
  // Filtro por categoría de insumo (se comparte entre existencias, insumos, compras y mermas)
  let dv = d;
  if (['existencias'].includes(inv.tab) && d.categorias.length) {
    if (inv.cat && !d.categorias.includes(inv.cat) && inv.cat !== '__sin') inv.cat = '';
    const fs = selector([['', 'Todas las categorías'], ...d.categorias.map((k) => [k, k])], inv.cat || '');
    fs.addEventListener('change', () => { inv.cat = fs.value; pintarInventario(); });
    const bq = entrada('search', inv.q || '', { placeholder: 'Buscar insumo' }); bq.className = 'inv-buscar';
    bq.addEventListener('input', () => { inv.q = bq.value; const pos = bq.selectionStart; pintarInventario(); const nb = document.querySelector('#inv-contenido .inv-buscar'); if (nb) { nb.focus(); nb.setSelectionRange(pos, pos); } });
    const fb = el('div', 'inv-filtro'); fb.append(bq, fs); c.append(fb);
    if (inv.cat) dv = { ...d, insumos: d.insumos.filter((i) => (inv.cat === '__sin' ? !i.categoria : i.categoria === inv.cat)) };
  }
  if (inv.q && ['existencias'].includes(inv.tab)) { const t = inv.q.toLowerCase(); dv = { ...dv, insumos: dv.insumos.filter((i) => i.nombre.toLowerCase().includes(t)) }; }
  ({ existencias: tabExistencias, insumos: tabInsumos, porcomprar: tabPorComprar, compras: tabCompras, mermas: tabMermas, proveedores: tabProveedores, preparados: tabPreparados, movimientos: tabMovimientos, caducidad: tabCaducidad })[inv.tab](c, dv);
}

/* Equivalencias dentro de una familia (peso, volumen, conteo). Una unidad propia no convierte con nada. */
const U_FACTOR = { mg: 0.001, g: 1, kg: 1000, oz: 28.3495, lb: 453.592, ml: 1, cl: 10, l: 1000, cdta: 5, cda: 15, taza: 240, pza: 1, docena: 12 };
const U_FAMILIA = { mg: 'peso', g: 'peso', kg: 'peso', oz: 'peso', lb: 'peso', ml: 'vol', cl: 'vol', l: 'vol', cdta: 'vol', cda: 'vol', taza: 'vol', pza: 'cont', docena: 'cont' };
/** Cuántas `base` vale una unidad `x` (NaN si no se pueden convertir). */
function uConv(x, base) {
  if (x === base) return 1;
  return U_FAMILIA[x] && U_FAMILIA[x] === U_FAMILIA[base] ? U_FACTOR[x] / U_FACTOR[base] : NaN;
}
const r6 = (n) => Math.round(n * 1e6) / 1e6;

/** Lista de unidades para un <select>: estándar por grupo + las propias de la empresa (+ opcional «Otra unidad…»). */
function llenarUnidades(sel, d, { otra = false, extra = null } = {}) {
  for (const [g, lista] of UNIDAD_GRUPOS) { const og = document.createElement('optgroup'); og.label = g; for (const [v, t] of lista) og.append(new Option(t, v)); sel.append(og); }
  const propias = [...new Set([...(d.unidades_propias || []), ...MIS_UNIDADES.map((u) => u.nombre)])];
  if (extra && !d.unidades.includes(extra) && !propias.includes(extra)) propias.push(extra);
  for (let k = propias.length - 1; k >= 0; k--) if (d.unidades.includes(propias[k])) propias.splice(k, 1);   // una propia que ya es estándar no se repite
  if (propias.length) { const og = document.createElement('optgroup'); og.label = 'Mis unidades'; for (const u of propias) og.append(new Option(u, u)); sel.append(og); }
  if (otra) sel.append(new Option('＋ Otra unidad…', '__otra'));
}

/** Contenido en unidades madre de una presentación: «Trae n u» o «Trae n u (pzas) de m u2» (ej. 24 pza de 355 ml). */
function presFactor(r, base) {
  const n = Number(r.n); const m = Number(r.m);
  if (!(n > 0)) return NaN;
  if (m > 0) {
    const cuenta = n * (r.u === 'docena' ? 12 : 1);          // cuántas piezas trae
    const tam = uConv(r.u2, base);                            // cuánto vale cada pieza, en la unidad madre
    if (Number.isFinite(tam)) return cuenta * m * tam;
    if (base === 'pza' || U_FAMILIA[base] === 'cont') return cuenta;   // la unidad madre se cuenta en piezas: el tamaño es solo informativo
    return NaN;
  }
  return n * uConv(r.u, base);
}
const presTexto = (r) => (r.hijo ? `${r.hn} ${r.hijo}` : Number(r.m) > 0 ? `${r.n} ${UNIDAD_TXT[r.u]} de ${r.m} ${UNIDAD_TXT[r.u2]}` : `${r.n} ${UNIDAD_TXT[r.u]}`);

/** Selector con «＋ Agregar…» al final: al elegirlo aparece un campo para escribir el valor nuevo (se usa al guardar). */
function selectorAgregable(opciones, valor, { agregar, placeholder, max = 40, permitir = true }) {
  const sel = selector(opciones, valor);
  const caja = el('div', 'inv-unidad'); caja.append(sel);
  if (!permitir) { Object.defineProperty(caja, 'value', { get: () => sel.value }); return caja; }
  sel.append(new Option(agregar, '__nuevo'));
  const nuevo = entrada('text', '', { maxLength: max, placeholder }); nuevo.hidden = true;
  sel.addEventListener('change', () => { nuevo.hidden = sel.value !== '__nuevo'; if (!nuevo.hidden) nuevo.focus(); });
  caja.append(nuevo);
  Object.defineProperty(caja, 'value', { get: () => (sel.value === '__nuevo' ? nuevo.value.trim() : sel.value) });
  return caja;
}
const FAMILIAS = [
  { id: 'peso', txt: 'Por peso', base: 'g', unidades: ['mg', 'g', 'kg', 'oz', 'lb'] },
  { id: 'vol', txt: 'Por líquido', base: 'ml', unidades: ['ml', 'cl', 'l', 'cdta', 'cda', 'taza'] },
  { id: 'cont', txt: 'Por pieza', base: 'pza', unidades: ['pza', 'docena'] },
  { id: 'otra', txt: 'Otra medida', base: null, unidades: [] },
];
const PRES_BASE = ['Caja', 'Costal', 'Bolsa', 'Paquete', 'Lata', 'Botella', 'Bote', 'Charola', 'Garrafa', 'Cubeta', 'Unidad suelta'];

/** Presentaciones de compra (caja, costal, lata…): cuánto trae y cuánto cuesta; el costo por unidad se calcula solo. */
function editorPresentaciones(d, i, baseSel, costoInput) {
  const caja = el('div', 'ins-pres');
  const filas = el('div', 'ins-pres-filas'); caja.append(filas);
  const base = () => baseSel();
  const nombres = new Set(PRES_BASE);
  for (const x of d.insumos) for (const p of x.presentaciones || []) nombres.add(p.nombre);
  const autoCosto = () => {
    if (costoInput.dataset.manual === '1') return;
    const f = [...filas.children].find((x) => x.costoUnit > 0);
    if (f) costoInput.value = String(r6(f.costoUnit));
  };
  const nuevaFila = (p) => {
    const dat = (() => { try { return JSON.parse(p?.detalle || ''); } catch { return null; } })() || { n: p ? p.factor : '', u: base(), m: '', u2: 'g' };
    if (p && !nombres.has(p.nombre)) nombres.add(p.nombre);
    const nombre = selectorAgregable([['', 'Elige…'], ...[...nombres].map((x) => [x, x])], p?.nombre || '', { agregar: '＋ Agregar…', placeholder: 'Ej. Tarima, Charola', max: 40 });
    const n = entrada('number', dat.n, { min: 0, step: 'any', placeholder: 'Ej. 12' });
    const u = selectorColapsable({ grupos: () => gruposUnidades(), buscar: false, etiqueta: (x) => UNIDAD_TXT[x], crear: { texto: '＋ Nueva unidad…', fn: () => abrirNuevaUnidad('') } }); u.value = dat.u;
    const m = entrada('number', dat.m || '', { min: 0, step: 'any', placeholder: 'Ej. 200' });
    const u2 = selectorColapsable({ grupos: () => gruposUnidades(), buscar: false, etiqueta: (x) => UNIDAD_TXT[x], crear: { texto: '＋ Nueva unidad…', fn: () => abrirNuevaUnidad('') } }); u2.value = dat.u2 || 'g';
    const precio = entrada('number', p?.precio ?? '', { min: 0, step: '0.01', placeholder: '$' });
    const res = el('div', 'ins-res');
    const f = el('div', 'ins-pres-fila');
    // Detalles opcionales de esta presentación: quién la vende, marca, código, % aprovechable y si se arma con otras presentaciones
    const dMas = el('details', 'ins-mas');
    const prov = selectorProveedor(d, p?.proveedor_id ?? '');
    const marca = entrada('text', p?.marca ?? '', { maxLength: 60, placeholder: 'Ej. Dolores' });
    const sku = entrada('text', p?.sku ?? '', { maxLength: 40, placeholder: 'Código de barras o clave' });
    const util = entrada('number', p?.util_pct ?? '', { min: 1, max: 100, step: 'any', placeholder: 'Ej. 72' });
    const hijo = el('select'); const hn = entrada('number', dat.hn || '', { min: 0, step: 'any', placeholder: 'Cuántas' });
    const llenarHijo = () => { const v = hijo.value || dat.hijo || ''; hijo.replaceChildren(new Option('Ninguna', '')); for (const x of filas.children) { const nm = x.nombreV && x.nombreV(); if (nm && x !== f) hijo.append(new Option(nm, nm)); } hijo.value = [...hijo.options].some((o) => o.value === v) ? v : ''; };
    hijo.addEventListener('focus', llenarHijo);
    const cm = (t, nodo, tip) => { const l = el('label', 'ins-c'); const h = el('span', 'ins-cab'); h.append(t); if (tip) h.append(tipInv(tip)); l.append(h, nodo); return l; };
    const mas = el('div', 'ins-mas-grid');
    const armada = el('div', 'ins-doble'); armada.append(hn, hijo);
    mas.append(cm('Proveedor', prov, 'Quién vende esta presentación. Así puedes comparar el mismo insumo entre proveedores.'), cm('Marca', marca), cm('SKU o código de barras', sku, 'Sirve para encontrarla al registrar una compra: escribe o escanea el código.'), cm('% aprovechable', util, 'Lo que realmente usas: una lata de 250 g con 72 % escurrido rinde 180 g útiles. Se usa para comparar el costo real.'), cm('Se arma con otras presentaciones', armada, 'Para una tarima de 40 cajas: elige Caja y escribe 40. El contenido se calcula solo.'));
    dMas.append(el('summary', '', '＋ Proveedor, marca, código y más'), mas);
    if (p && (p.proveedor_id || p.marca || p.sku || p.util_pct || dat.hijo)) dMas.open = true;
    const calc = () => {
      const hijoF = hijo.value && Number(hn.value) > 0 ? (() => { const o = [...filas.children].find((x) => x !== f && x.nombreV && x.nombreV() === hijo.value); return o && o.fa > 0 ? Number(hn.value) * o.fa : NaN; })() : null;
      const fa = hijoF !== null ? hijoF : presFactor({ n: n.value, u: u.value, m: m.value, u2: u2.value }, base());
      f.fa = fa;
      n.disabled = u.disabled = m.disabled = u2.disabled = hijoF !== null;
      const pr = Number(precio.value);
      const mon = (x) => r6(x).toLocaleString('es-MX', { maximumFractionDigits: 4 });
      f.costoUnit = Number.isFinite(fa) && fa > 0 && pr > 0 ? pr / fa : 0;
      f.costoUtil = f.costoUnit > 0 && Number(util.value) > 0 ? f.costoUnit / (Number(util.value) / 100) : f.costoUnit;
      const piezas = Number(n.value) * (u.value === 'docena' ? 12 : 1);
      const porPieza = Number(m.value) > 0 && pr > 0 && piezas > 0 ? ` · $${mon(pr / piezas)} cada ${UNIDAD_TXT[u.value] === 'docena' ? 'pieza' : UNIDAD_TXT[u.value]}` : '';
      res.textContent = Number.isFinite(fa) && fa > 0 ? `= ${num(fa)} ${UNIDAD_TXT[base()]}${f.costoUnit ? `${porPieza} · $${mon(f.costoUnit)} por ${UNIDAD_TXT[base()]}${f.costoUtil !== f.costoUnit ? ` ($${mon(f.costoUtil)} por ${UNIDAD_TXT[base()]} aprovechable)` : ''}` : ''}` : (n.value ? 'No se puede convertir a la unidad del insumo: elige una unidad de su mismo tipo.' : '');
      autoCosto();
    };
    f.calc = calc; f.nombreV = () => nombre.value;
    const todas = () => { for (const x of [...filas.children, ...filas.children]) x.calc && x.calc(); pintaCmp(); };
    for (const x of [n, u, m, u2, precio, util, hn, hijo, marca, nombre]) { x.addEventListener('input', todas); x.addEventListener('change', todas); }
    baseSel.cambios.push(calc);
    const c = (t, nodo) => { const l = el('label', 'ins-c', t); l.append(nodo); return l; };
    const trae = el('div', 'ins-doble'); trae.append(n, u);
    const cadaUna = el('div', 'ins-doble'); cadaUna.append(m, u2);
    f.append(c('Se compra en', nombre), c('Trae', trae), c('De cada una (opcional)', cadaUna), c('Precio', precio), boton('✕', () => { f.remove(); todas(); }), res, dMas);
    f.leer = () => {
      const nom = nombre.value;
      if (!nom && !n.value) return null;
      const fa = presFactor({ n: n.value, u: u.value, m: m.value, u2: u2.value }, base());
      const fb = f.fa;
      const armadaOk = !hijo.value || (Number(hn.value) > 0 && Number.isFinite(fb));
      return { ok: !!nom && Number.isFinite(fb) && fb > 0 && armadaOk, nombre: nom, factor: fb, detalle: JSON.stringify({ n: Number(n.value), u: u.value, m: Number(m.value) || '', u2: u2.value, hijo: hijo.value || undefined, hn: hijo.value ? Number(hn.value) : undefined }), precio: precio.value, prov, marca: marca.value, sku: sku.value, util_pct: util.value, desc: `${nom}${marca.value ? ' ' + marca.value : ''}${prov.value ? ' · ' + ((d.proveedores.find((x) => String(x.id) === String(prov.value)) || {}).nombre || '') : ''}`, costoUnit: f.costoUnit, costoUtil: f.costoUtil };
    };
    filas.append(f); llenarHijo(); calc();
  };
  for (const p of (i?.presentaciones || [])) nuevaFila(p);
  const cmp = el('div', 'ins-cmp');
  const pintaCmp = () => {
    const v = [...filas.children].map((x) => x.leer && x.leer()).filter((x) => x && x.costoUnit > 0).sort((a, b) => a.costoUtil - b.costoUtil);
    cmp.replaceChildren(); if (v.length < 2) return;
    const u = UNIDAD_TXT[base()]; const mon = (x) => r6(x).toLocaleString('es-MX', { maximumFractionDigits: 4 });
    cmp.append(el('strong', '', 'Comparador de costo por ' + u + ': '));
    v.forEach((x, k) => { const t = el('span', 'ins-cmp-i' + (k === 0 ? ' mejor' : ''), `${x.desc} $${mon(x.costoUtil)}${k ? ' (' + (x.costoUtil / v[0].costoUtil).toFixed(1) + '× más cara)' : ' ✓ la más barata'}`); cmp.append(t); });
  };
  caja.append(cmp); pintaCmp(); baseSel.cambios.push(pintaCmp);
  caja.append(boton('＋ Presentación (otra marca, lata suelta…)', () => nuevaFila(null)));
  return { nodo: caja, leer: () => [...filas.children].map((f) => f.leer()).filter(Boolean), vacia: () => filas.children.length === 0, agregar: () => nuevaFila(null) };
}

function formInsumo(i, opts = {}) {
  const d = inv.datos;
  const cabeza = (txt, tip) => { const h = el('span', 'ins-cab'); h.append(txt, tip); return h; };
  const paso = (n, titulo, nota) => { const h = el('p', 'ins-paso'); h.append(document.createTextNode(titulo)); if (nota) h.append(el('small', 'ayuda', nota)); return h; };
  const nombre = entrada('text', i?.nombre ?? opts.nombre ?? '', { maxLength: 80, placeholder: 'Ej. Tortilla de maíz' });
  const cat = selectorAgregable(d.categorias.map((c) => [c, c]), i?.categoria || opts.categoria || 'Otros', { agregar: '＋ Agregar categoría…', placeholder: 'Ej. Carnes, Abarrotes, Lácteos', permitir: d.puede_editar_catalogo });

  /* Unidad: se guarda todo en ella (existencias, costo, recetas). Se elige por tipo de medida; el selector interno conserva toda la lógica de conversión. */
  const uniSel = el('select'); llenarUnidades(uniSel, d, { extra: i?.unidad });
  const uniNueva = entrada('text', '', { maxLength: 20, placeholder: 'Ej. manojo, rebanada, bolsa' });
  const estandar = (u) => FAMILIAS.find((x) => x.unidades.includes(u));
  const unidadIni = i?.unidad || 'g';
  if (!estandar(unidadIni)) registrarUnidadPropia({ nombre: unidadIni, familia: null, factor: null });   // unidad antigua sin conversión
  uniSel.value = unidadIni;
  const costo = entrada('number', i?.costo ?? 0, { min: 0, step: 'any' });
  costo.dataset.manual = Number(i?.costo) > 0 ? '1' : '0';
  costo.addEventListener('input', () => { costo.dataset.manual = '1'; });
  const min = entrada('number', i?.minimo ?? 0, { min: 0, step: 'any' });
  const valorUni = () => uniSel.value;
  let uniPrevia = uniSel.value;
  const baseSel = () => valorUni() || 'pza'; baseSel.cambios = [];
  const piezaG = entrada('number', i?.pieza_gramos ?? '', { min: 0, step: 'any', placeholder: 'Ej. 60' });

  const chips = el('div', 'ins-chips'); let famActual = FAMILIAS[0];
  const textoUni = (u) => UNIDAD_GRUPOS.flatMap((g) => g[1]).find((x) => x[0] === u)?.[1] ?? u;
  const famSel = selectorColapsable({
    grupos: () => opts.preparado ? [...UNIDAD_GRUPOS.map(([e, its]) => ({ etiqueta: e, items: its })), ...(MIS_UNIDADES.length ? [{ etiqueta: 'Mis unidades', items: MIS_UNIDADES.map((m) => [m.nombre, `${m.nombre} · = ${num(U_FACTOR[m.nombre])} ${U_BASE[(estandar(m.nombre) || FAMILIAS[3]).id] || ''}`])}] : [])] : (famActual.id === 'otra' ? [{ etiqueta: null, items: famActual.unidades.map((u) => [u, textoUni(u)]) }] : [{ etiqueta: null, items: famActual.unidades.map((u) => [u, MIS_UNIDADES.some((m) => m.nombre === u) ? `${u} · = ${num(U_FACTOR[u])} ${U_BASE[famActual.id]}` : textoUni(u)]) }]),
    etiqueta: (u) => textoUni(u), buscar: false,
    crear: { texto: '＋ Nueva unidad…', fn: async () => { const n = await abrirNuevaUnidad('', famActual.id === 'otra' ? null : famActual.id); if (n && ![...uniSel.options].some((o) => o.value === n)) uniSel.append(new Option(n, n)); return n; } },
  }); famSel.classList.add('ins-fam');
  const ayudaOtra = el('small', 'ef-nota', 'Las medidas de empaque (caja, lata, manojo…) solo se controlan por unidad, sin convertir. Si quieres que se conviertan, crea una «Nueva unidad» con su equivalencia en g, ml o piezas.'); ayudaOtra.hidden = true;
  const bloquePieza = el('label', 'ins-c'); bloquePieza.append(cabeza(document.createTextNode('Peso de una pieza en gramos (opcional) '), tipInv('Si lo escribes, las recetas pueden pedir este insumo en gramos aunque lo controles por pieza (por ejemplo, 80 g de jitomate).')), piezaG); bloquePieza.hidden = true;
  const sincFamilia = () => {
    const fam = estandar(uniSel.value) || FAMILIAS[3];
    for (const b of chips.children) b.classList.toggle('on', b.dataset.fam === fam.id);
    famActual = fam; famSel.value = uniSel.value;
    uniNueva.hidden = true; ayudaOtra.hidden = fam.id !== 'otra'; 
  };
  const cambiaUnidad = () => {
    const k = uConv(uniPrevia, uniSel.value);   // cuántas unidades nuevas vale una vieja
    if (Number.isFinite(k) && k !== 1) {
      if (Number(costo.value) > 0) costo.value = String(r6(Number(costo.value) / k));
      if (Number(min.value) > 0) min.value = String(r6(Number(min.value) * k));
    }
    uniPrevia = uniSel.value;
    sincFamilia(); for (const fn of baseSel.cambios) fn();
  };
  for (const fam of FAMILIAS) {
    const b = el('button', 'ins-chip', fam.txt); b.type = 'button'; b.dataset.fam = fam.id;
    b.addEventListener('click', () => {
      const actual = (estandar(uniSel.value) || FAMILIAS[3]).id;
      if (actual === fam.id) return;
      uniSel.value = fam.id === 'otra' ? 'caja' : fam.base;
      cambiaUnidad();
    });
    chips.append(b);
  }
  famSel.addEventListener('change', () => { uniSel.value = famSel.value; cambiaUnidad(); });
  uniNueva.addEventListener('input', () => { for (const fn of baseSel.cambios) fn(); });
  const prov = selectorProveedor(d, i?.proveedor_id ?? '');
  const pres = editorPresentaciones(d, i, baseSel, costo);
  const etqCosto = el('label', 'ins-c'); const costoTxt = document.createTextNode(''); etqCosto.append(cabeza(costoTxt, tipInv('Lo que cuesta UNA unidad (un gramo, un ml, una pieza). Se calcula solo con el precio de la presentación; también puedes escribirlo tú.')), costo);
  const etqMin = el('label', 'ins-c'); const minTxt = document.createTextNode(''); etqMin.append(cabeza(minTxt, tipInv('Cuando la existencia baje de esta cantidad, el insumo sale como «bajo» en Existencias y se sugiere comprarlo. Va en la unidad del insumo. 0 = sin aviso.')), min);
  const pinta = () => { const u = UNIDAD_TXT[baseSel()] || baseSel(); costoTxt.textContent = `Costo por ${u} `; minTxt.textContent = `Avísame cuando queden menos de (${u}) `; };
  baseSel.cambios.push(pinta);

  const f = el('div', 'ins-form');
  const fila1 = el('div', 'ins-fila'); const c1 = el('label', 'ins-c', 'Nombre'); c1.append(nombre); const c2 = el('label', 'ins-c'); c2.append(cabeza(document.createTextNode('Categoría '), tipInv('Si no eliges ninguna, el insumo se guarda en «Otros».')), cat); fila1.append(c1, c2);
  const fila2 = el('div', 'ins-fila ins-fila-chips'); fila2.append(chips, famSel, uniNueva);
  const fila4 = el('div', 'ins-fila'); const c4 = el('label', 'ins-c', 'Proveedor habitual'); c4.append(prov); fila4.append(c4, etqMin);
  // ¿Dónde aparece? Solo al crear: el administrador de la empresa elige general o una sucursal; el de sucursal crea solo para la suya.
  const alcance = el('select');
  alcance.append(new Option('Todas las sucursales (general)', ''));
  for (const sc of inv.sucursales) alcance.append(new Option('Solo en ' + sc.nombre, String(sc.id)));
  const etqAlcance = el('label', 'ins-c'); etqAlcance.append(cabeza(document.createTextNode('¿Dónde aparece? '), tipInv('General: lo ven todas las sucursales (cada una lo puede deshabilitar). Solo en una sucursal: existe únicamente ahí. El administrador de una sucursal solo crea insumos para la suya.')), alcance);
  const notaAlcance = el('small', 'ayuda', 'Este insumo se creará solo para tu sucursal.');
  const puedeElegirAlcance = !i && d.puede_editar_catalogo && inv.sucursales.length > 1;
  const rend = entrada('number', i?.rendimiento ?? '', { min: 0, step: 'any', placeholder: 'Cuánto rinde (en la unidad del insumo)' });
  // Preparado: nombre y categoría → ingredientes → rendimiento con su unidad (ahí mismo se elige peso, líquido o pieza) → lo demás
  const aprox = el('input'); aprox.type = 'checkbox'; aprox.checked = !!i?.rend_aprox;
  const filaRend = el('div', 'ins-rend');
  if (opts.preparado) {
    const etqA = el('label', 'ins-rend-a'); etqA.append(aprox, document.createTextNode(' Aprox. '), tipInv('Márcalo si cada tanda no sale exacta (por ejemplo, «unos 3 litros»). Se muestra como «≈» en listas y recetas; el costo por unidad se calcula con esta cantidad.'));
    filaRend.append(el('span', 'ins-rend-t', 'Una tanda rinde').appendChild(document.createTextNode('')) && el('span', 'ins-rend-t', 'Rinde'), rend, famSel, uniNueva, etqA);
  }
  f.append(
    ...(opts.preparado ? [fila1, filaRend] : [paso(1, '¿Qué es?'), fila1, paso(2, '¿Cómo lo usas en tus recetas?'), fila2, ayudaOtra]),
    ...(opts.preparado ? [] : [paso(3, '¿Cómo lo compras?', 'Cada presentación calcula sola el costo.'), pres.nodo, etqCosto]),
    ...(opts.preparado ? [] : [el('div', 'ins-sep'), fila4]), ...(puedeElegirAlcance ? [etqAlcance] : (!i && !d.puede_editar_catalogo ? [notaAlcance] : [])));
  if (!i && pres.vacia() && !opts.preparado) pres.agregar();   // un preparado no se compra: su costo sale de su receta

  // Más opciones (todo opcional)
  const vidaUtil = entrada('number', i?.vida_util ?? '', { min: 1, step: '1', placeholder: 'Días (opc.)' });
  const vidaAb = entrada('number', i?.vida_abierto ?? '', { min: 1, step: '1', placeholder: 'Días (opc.)' });
  const paquete = entrada('number', i?.paquete ?? '', { min: 0, step: 'any', placeholder: 'Ej. 400 (en la unidad del insumo)' });
  const esPrep = el('input'); esPrep.type = 'checkbox'; esPrep.checked = !!i?.preparacion || !!opts.preparado;   // desde la pestaña Preparados siempre es un preparado
  const lblRend = campo(opts.preparado ? 'Una tanda completa rinde' : 'Rinde una preparación completa', rend);
  const sincPrep = () => { lblRend.hidden = !esPrep.checked; };
  esPrep.addEventListener('change', sincPrep); sincPrep();
  const sku = entrada('text', i?.sku ?? '', { maxLength: 40, placeholder: 'Clave interna o código (opc.)' });
  const ubic = selectorAgregable([['', 'Sin ubicación'], ...(d.ubicaciones || []).map((x) => [x, x])], i?.ubicacion || '', { agregar: '＋ Agregar ubicación…', placeholder: 'Ej. Bodega, Refri 1, Congelador', permitir: true });
  const MESES = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
  const tIni = selector([['', 'Todo el año'], ...MESES.map((m, k) => [k + 1, 'Desde ' + m])], i?.temp_ini ?? '');
  const tFin = selector([['', '—'], ...MESES.map((m, k) => [k + 1, 'hasta ' + m])], i?.temp_fin ?? '');
  const tempo = el('div', 'ins-doble'); tempo.append(tIni, tFin);
  tIni.addEventListener('change', () => { tFin.hidden = tIni.value === ''; if (tIni.value === '') tFin.value = ''; }); tFin.hidden = tIni.value === '';
  const control = selector([['exacto', 'Contar y descontar con las recetas'], ['basico', 'Básico: solo se compra (sal, aceite de freír)']], i?.control || 'exacto');
  const mermaPct = entrada('number', i?.merma_pct || '', { min: 0, max: 90, step: 'any', placeholder: 'Ej. 40 (cáscara, hueso…)' });
  const det = el('details', 'inv-pres'); det.style.gridColumn = '1 / -1';
  det.append(el('summary', '', 'Más opciones: código, ubicación, temporada, caducidad y preparación'));
  const g = el('div', 'inv-form');
  const dens = entrada('number', i?.densidad ?? '', { min: 0, step: 'any', placeholder: 'Ej. 0.92' });
  const sugD = selector([['', 'Sugerencias…'], ...DENSIDADES.map(([n, v]) => [String(v), `${n} · ${v}`])], '');
  sugD.addEventListener('change', () => { if (sugD.value) { dens.value = sugD.value; sugD.value = ''; } });
  const etqDens = el('label', 'ins-c'); etqDens.append(cabeza(document.createTextNode('Densidad (g por ml) '), tipInv('Une peso con volumen para este insumo: si 1 ml pesa 0.92 g (aceite), puedes comprarlo en litros y usarlo en gramos, o al revés. Las sugerencias son aproximadas; ajústalas a tu producto. Vacío = no se convierte entre peso y volumen.')), dens, sugD);
  const equivs = []; const cajaEq = el('div', 'ins-eqs');
  const agregarEq = (u = '', c = '', en = 'g') => {
    const fila = el('div', 'ins-eq');
    const un = selectorColapsable({ grupos: () => gruposUnidades(), vacio: 'Unidad…', buscar: true, etiqueta: (x) => UNIDAD_TXT[x], crear: { texto: '＋ Nueva unidad…', fn: () => abrirNuevaUnidad('') } }); un.value = u;
    const ct = entrada('text', c, { placeholder: 'Cuánto' }); ct.inputMode = 'decimal';
    const base = selectorColapsable({ grupos: () => gruposUnidades().filter((g) => g.etiqueta !== 'Mis unidades' && g.etiqueta !== GRUPO_EMPAQUE), buscar: false, etiqueta: (x) => UNIDAD_TXT[x] }); base.value = en;
    const quita = boton('🗑', () => { fila.remove(); equivs.splice(equivs.indexOf(reg), 1); }, 'btn chico');
    fila.append(el('span', '', '1'), un, el('span', '', '='), ct, base, quita); cajaEq.append(fila);
    const reg = { un, ct, base }; equivs.push(reg);
  };
  for (const [u, [fam, fac]] of Object.entries(i?.equiv || {})) { const en = fam === 'peso' ? 'g' : fam === 'vol' ? 'ml' : 'pza'; agregarEq(u, String(Math.round((fac / 1) * 1e6) / 1e6), en); }
  const etqEq = el('div', 'ins-c'); etqEq.style.gridColumn = '1 / -1';
  etqEq.append(cabeza(document.createTextNode('Equivalencias de este insumo '), tipInv('Solo para este insumo, con prioridad sobre las de la empresa. Ej.: 1 taza = 120 g de harina, 1 caja = 24 pza, 1 lata = 140 g. Así cualquier receta o compra puede usar esa medida.')), cajaEq, boton('＋ Equivalencia', () => agregarEq(), 'btn chico'));
  const etqPrep = el('label', 'inv-check'); etqPrep.append(esPrep, document.createTextNode(' Es una preparación (salsa, marinado…) '), tipInv('Una preparación se hace con otros insumos (su receta se arma en Recetas → Preparados) y luego los platillos la usan: 30 ml de salsa descuentan la parte proporcional de sus ingredientes.'));
  const etq = (t, tip, nodo) => { const l = el('label', 'ins-c'); l.append(cabeza(document.createTextNode(t + ' '), tipInv(tip)), nodo); return l; };
  g.append(etq('SKU del insumo', 'Tu clave interna. También puedes poner códigos de barras por presentación (en «Cómo lo compras»). Se puede buscar por él en las listas.', sku), etq('Ubicación', 'Dónde se guarda: bodega, refri, congelador… El conteo físico se ordena por ubicación para recorrerlo más rápido.', ubic), (() => { const t = etq('Temporada', 'Si solo hay en ciertos meses (por ejemplo, de noviembre a febrero), se marca «fuera de temporada» el resto del año.', tempo); t.style.gridColumn = 'span 2'; return t; })(), etq('Control', 'Básico: no se descuenta con las recetas ni se cuenta; sirve para lo que solo compras (sal, aceite de freír, servilletas).', control), etq('Merma de limpieza (%)', 'Lo que pierdes al limpiarlo (cáscara, hueso). Se propone como merma al usarlo en una receta.', mermaPct));
  const envases = el('input'); envases.type = 'checkbox'; envases.checked = !!i?.envases;
  const etqEnv = el('label', 'inv-check'); etqEnv.append(envases, document.createTextNode(' Controlar envases (beta) '), tipInv('Beta. Cada envase se controla por separado: se abre con el primer uso y desde entonces cuenta su vida «una vez abierto». Con esto apagado (lo normal) solo se lleva el total y la caducidad por compra. Actívalo solo en los insumos donde de verdad importa, como atún, salsas o lácteos.'));
  const envOff = inv.datos && inv.datos.envases_estado && !inv.datos.envases_estado.activo; if (envOff) { envases.disabled = true; etqEnv.hidden = !envases.checked; etqEnv.title = 'Desactivado: el administrador de la empresa (o la plataforma) no tiene encendido el control por envase.'; }
  const sincEnv = () => { vidaAb.disabled = paquete.disabled = !envases.checked || envOff; }; envases.addEventListener('change', sincEnv); sincEnv();
  g.append(bloquePieza, etqDens, etqEq); g.append(campo('Vida útil cerrado (días)', vidaUtil), campo('Vida una vez abierto (días)', vidaAb), campo('Contenido de un envase', paquete), etqEnv, etqPrep, lblRend);
  const ayudaCad = el('small', 'ef-nota', 'Vida útil: si al comprar no capturas fecha, caduca hoy + estos días. Una vez abierto y contenido del envase solo aplican con «Controlar envases (beta)» activado.');
  g.append(ayudaCad); ayudaCad.style.gridColumn = '1 / -1';
  det.append(g); f.append(det);
  if (opts.preparado) {
    etqPrep.hidden = true; lblRend.hidden = true; filaRend.insertBefore(rend, famSel);
    // el aviso de mínimo solo tiene sentido si el preparado se lleva en existencia; va en «Más opciones», plegado
    etqMin.hidden = !i?.prod?.con_existencia; g.append(etqMin); f.etqMin = etqMin; f.filaRend = filaRend;
  }   // el rendimiento va en su propia fila, justo después de los ingredientes
  if (i && (i.vida_util || i.vida_abierto || i.paquete || i.preparacion || i.sku || i.ubicacion || i.temp_ini || i.control === 'basico' || i.merma_pct || i.envases || i.densidad || i.pieza_gramos || (i.equiv && Object.keys(i.equiv).length))) det.open = !opts.preparado;
  sincFamilia(); pinta();

  const sal = opts.alError || invError;
  const recSec = opts.preparado && typeof rcSeccion === 'function' ? rcSeccion({ tab: 'preps', id: i?.id ?? null, rend: () => Number(String(rend.value).replace(',', '.')) || 0, unidad: () => valorUni() }) : null;
  if (recSec) { fila1.after(recSec.el); const th = recSec.el.querySelector('.rc-th'); if (opts.preparado && th) { th.before(filaRend); filaRend.classList.add('en-tarjeta'); } rend.addEventListener('input', () => recSec.refrescar()); f.recSec = recSec; }
  const guardar = async () => {
    sal('');
    const errRec = recSec && recSec.valida(); if (errRec) { sal(errRec); return; }
    const lp = pres.leer();
    if (lp.some((x) => !x.ok)) { sal('Cada presentación necesita en qué se compra y cuánto trae, en una unidad que se pueda convertir a la del insumo (o quítala).'); return; }
    try {
      if (!i && nombre.value.trim()) {
        const par = (await enviarJson(API + 'admin/inventario.php', { accion: 'insumo_similares', nombre: nombre.value })).similares;
        if (par.length && !(await confirmar(`Ya tienes ${par.length === 1 ? 'un insumo parecido' : 'insumos parecidos'}: ${par.map((x) => x.nombre + ' (' + (UNIDAD_TXT[x.unidad] || x.unidad) + ')').join(', ')}. Si es el mismo, mejor no lo dupliques: usa el que ya existe y agrégale otra presentación. ¿Crear «${nombre.value.trim()}» de todos modos?`, { si: 'Crear de todos modos' }))) return;
      }
      const r = await enviarJson(API + 'admin/inventario.php', { accion: i ? 'insumo_editar' : 'insumo_crear', id: i?.id, nombre: nombre.value, categoria: cat.value, unidad: valorUni(), costo: costo.value, minimo: min.value, proveedor_id: await prov.resolver(), sucursal_id: i ? undefined : alcance.value, vida_util: vidaUtil.value, vida_abierto: vidaAb.value, paquete: paquete.value, envases: envases.checked, densidad: dens.value, equiv: equivs.filter((q) => q.un.value).map((q) => ({ unidad: q.un.value, cantidad: q.ct.value, en: q.base.value })), pieza_gramos: piezaG.value, preparacion: esPrep.checked, rendimiento: rend.value, rend_aprox: !!(opts.preparado && aprox.checked), sku: sku.value, ubicacion: ubic.value, temp_ini: tIni.value, temp_fin: tFin.value, control: control.value, merma_pct: mermaPct.value });
      const idIns = i ? i.id : r.id;
      if (lp.length || (i?.presentaciones || []).length) await enviarJson(API + 'admin/inventario.php', { accion: 'presentaciones_guardar', insumo_id: idIns, presentaciones: await Promise.all(lp.map(async (x) => ({ nombre: x.nombre, factor: x.factor, detalle: x.detalle, precio: x.precio, proveedor_id: await x.prov.resolver(), marca: x.marca, sku: x.sku, util_pct: x.util_pct }))) });
      if (recSec) await recSec.guardar(idIns);
      if (i && i.prod && typeof f.existenciaPend === 'boolean' && f.existenciaPend !== !!i.prod.con_existencia) await enviarJson(API + 'admin/produccion.php', { accion: 'existencia', insumo_id: i.prod.id, activo: f.existenciaPend });
      if (opts.alGuardar) opts.alGuardar(idIns, cat.value);
      avisar(opts.preparado ? (i ? 'Preparado actualizado' : 'Preparado agregado') : (i ? 'Insumo actualizado' : 'Insumo agregado'));
      if (!opts.sinRepintar) await cargarInventario();
    } catch (err) { sal(err.message); }
  };
  const archivar = async () => { if (await confirmar('¿Archivar ' + i.nombre + '? Conserva su historial.')) invEnviar({ accion: 'insumo_archivar', id: i.id }, 'Insumo archivado'); };
  if (opts.externo) { f.guardar = guardar; f.archivar = archivar; return f; }
  const fila = el('div', 'acciones-dialogo');
  fila.append(boton(i ? 'Guardar' : 'Agregar insumo', guardar, 'btn principal'));
  if (i) fila.append(boton('Archivar', archivar));
  f.append(fila);
  return f;
}
/** Alta completa de un insumo (el MISMO formulario de Inventario → Insumos) en una ventana, desde cualquier pantalla. Devuelve el id creado o null. */
async function abrirAltaInsumo(nombreInicial = '') {
  try {
    if (!inv.sucursales.length) inv.sucursales = (await pedir(API + 'admin/sucursales.php')).sucursales.filter((s) => s.activa);
    if (!inv.sucs.length) { const pr = inv.sucursales.find((x) => x.principal) || inv.sucursales[0]; inv.sucs = [String(pr?.id ?? '')]; inv.sucursal = inv.sucs[0]; }
    inv.datos = await pedir(API + 'admin/inventario.php?sucursal=' + inv.sucursal);
  } catch (e) { avisar(e.message, true); return null; }
  return new Promise((resolver) => {
    const dlg = el('dialog', 'dlg-ancho'); const caja = el('div', 'formulario dialogo'); dlg.append(caja);
    const err = el('p', 'msg-error'); err.setAttribute('role', 'alert');
    let nuevoId = null;
    const form = formInsumo(null, { externo: true, nombre: nombreInicial, sinRepintar: true, alError: (m) => { err.textContent = m; }, alGuardar: (id) => { nuevoId = id; } });
    const no = boton('Cancelar', () => dlg.close(), 'btn');
    const si = boton('Agregar insumo', async () => { await form.guardar(); if (nuevoId) dlg.close(); }, 'btn principal');
    const fila = el('div', 'acciones-dialogo'); fila.append(no, si);
    caja.append(el('h3', '', 'Nuevo insumo'), form, err, fila);
    dlg.addEventListener('close', () => { dlg.remove(); resolver(nuevoId); });
    document.body.append(dlg); dlg.showModal();
    setTimeout(() => { const t = form.querySelector('input[type=text]'); if (t) t.focus(); }, 0);
  });
}
/** Signo de información con texto al pasar el cursor (mismo estilo que en el resto del panel). */
function tipInv(texto) { const t = el('span', 'tip', 'i'); t.dataset.tip = texto; t.tabIndex = 0; return t; }

function tabExistencias(c, d) {
  const nomI = (i) => { const n = el('span'); n.append(i.nombre); if (i.fuera_temporada) n.append(el('small', 'inv-temp', ' · fuera de temporada')); if (i.sku) n.append(el('small', 'inv-est', ' · ' + i.sku)); return n; };
  const varias = inv.sucs.length > 1;
  const sucs = inv.sucursales.filter((x) => inv.sucs.includes(String(x.id)));
  const columnas = varias && sucs.length <= 4;   // con más sucursales solo el Total (el desglose sale al pasar el cursor)
  const fcad = (i) => (i.proxima_caducidad ? new Date(i.proxima_caducidad + 'T12:00:00').toLocaleDateString('es-MX', { day: 'numeric', month: 'short' }) : '—');
  const filas = d.insumos.map((i) => [
    nomI(i), i.ubicacion || '—',
    ...(columnas ? sucs.map((x) => { const q = (i.por_sucursal || {})[String(x.id)] ?? 0; return el('span', i.minimo && q < i.minimo ? 'inv-bajo' : '', num(q)); }) : []),
    (() => { const t = el('strong', i.bajo ? 'inv-bajo' : '', num(i.existencia) + ' ' + UNIDAD_TXT[i.unidad]); if (varias && !columnas) t.title = sucs.map((x) => x.nombre + ': ' + num((i.por_sucursal || {})[String(x.id)] ?? 0)).join(' · '); return t; })(),
    i.minimo ? num(i.minimo * (varias ? sucs.length : 1)) : '—', dinero.format(i.costo), dinero.format(Math.max(i.existencia, 0) * i.costo), fcad(i),
  ]);
  if (!inv.corr) c.append(filas.length ? tabla(['Insumo', 'Ubicación', ...(columnas ? sucs.map((x) => x.nombre) : []), varias ? 'Total' : 'Existencia', 'Mínimo', 'Costo', 'Valor', 'Caduca'], filas) : el('p', 'ayuda', d.puede_editar_catalogo ? 'Aún no hay insumos. Créalos en Inventario → Insumos.' : 'Aún no hay insumos. El administrador los crea en Inventario → Insumos.'));
  if (inv.corr) c.append(...panelCorreccion(d));
}

/** Corregir existencia: la misma tabla con «Contado» y «Diferencia» por insumo, y abajo el resumen con desglose. Solo se registran los que cambian. */
function panelCorreccion(d) {
  const co = inv.corr;
  const todos = inv.datos.insumos.filter((i) => i.control !== 'basico');
  const dif = (i) => { const v = co.vals.get(i.id); if (v === undefined || v === '' || !Number.isFinite(Number(v))) return null; const x = Math.round((Number(v) - i.existencia) * 1000) / 1000; return x === 0 ? null : x; };
  const cambios = () => todos.map((i) => ({ i, d: dif(i) })).filter((x) => x.d !== null);
  const txtDif = (i) => { const x = dif(i); const s = el('span', x === null ? 'inv-dif-0' : x > 0 ? 'inv-dif-mas' : 'inv-dif-menos'); s.textContent = x === null ? '—' : (x > 0 ? '+' : '') + num(x) + ' ' + UNIDAD_TXT[i.unidad]; return s; };

  const barra = el('div', 'inv-corr-barra');
  const aviso = el('span', 'inv-corr-aviso'); aviso.append('Escribe lo que contaste ', tipInv('Solo se registran los insumos que cambies; lo que dejes vacío no se toca. La diferencia queda en Movimientos con el motivo que elijas. Los insumos «Básico» no se cuentan.'));
  const solo = el('label', 'inv-check'); const chSolo = el('input'); chSolo.type = 'checkbox'; chSolo.checked = co.solo; solo.append(chSolo, document.createTextNode(' Solo con diferencia'));
  chSolo.addEventListener('change', () => { co.solo = chSolo.checked; pintarInventario(); });
  const igual = boton('Contar todo igual', () => { for (const i of d.insumos) if (i.control !== 'basico' && (co.vals.get(i.id) ?? '') === '') co.vals.set(i.id, String(Math.round(i.existencia * 1000) / 1000)); pintarInventario(); }, 'btn chico');
  igual.title = 'Copia la existencia actual a «Contado» en los insumos vacíos de esta lista; después solo cambias lo que no coincide';
  barra.append(aviso, igual, solo);

  const visibles = d.insumos.filter((i) => i.control !== 'basico').sort((x, y) => (x.ubicacion || '~').localeCompare(y.ubicacion || '~', 'es') || x.nombre.localeCompare(y.nombre, 'es')).filter((i) => !co.solo || dif(i) !== null);
  const celdasDif = new Map();
  const filas = visibles.map((i) => {
    const inp = entrada('number', co.vals.get(i.id) ?? '', { min: 0, step: '0.001', placeholder: num(i.existencia) }); inp.className = 'inv-contado';
    const cd = el('span'); cd.append(txtDif(i)); celdasDif.set(i.id, cd);
    inp.addEventListener('input', () => { co.vals.set(i.id, inp.value); cd.replaceChildren(txtDif(i)); invError(''); resumen(); });
    return [i.nombre, i.ubicacion || '—', num(i.existencia) + ' ' + UNIDAD_TXT[i.unidad], inp, cd];
  });
  const t = filas.length ? tabla(['Insumo', 'Ubicación', 'En sistema', 'Contado', 'Diferencia'], filas) : el('p', 'ayuda', 'Ningún insumo con diferencia todavía.');
  t.classList.add('inv-corr-tabla');

  const pie = el('div', 'inv-corr-pie');
  const desg = el('div', 'inv-corr-desglose'); desg.hidden = !co.desglose;
  const cuenta = el('strong'); const valor = el('span');
  const ver = el('button', 'enlace', co.desglose ? 'Ocultar desglose' : 'Ver desglose'); ver.type = 'button';
  ver.addEventListener('click', () => { co.desglose = !co.desglose; desg.hidden = !co.desglose; ver.textContent = co.desglose ? 'Ocultar desglose' : 'Ver desglose'; });
  const motivo = selector((d.motivos_conteo || []).map((m) => [m.id, m.nombre]), co.motivo); motivo.title = 'Si hay diferencias, ¿a qué se deben?';
  motivo.addEventListener('change', () => { co.motivo = motivo.value; });
  const resumen = () => {
    const cs = cambios(); const v = cs.reduce((a, x) => a + x.d * x.i.costo, 0);
    cuenta.textContent = cs.length + (cs.length === 1 ? ' cambio' : ' cambios');
    valor.textContent = ' · valor ' + (v > 0 ? '+' : '') + dinero.format(v); valor.className = v > 0 ? 'inv-dif-mas' : v < 0 ? 'inv-dif-menos' : '';
    desg.replaceChildren(...(cs.length ? cs.map((x) => { const f = el('div'); f.append(el('span', '', x.i.nombre)); const r = el('span'); r.append(num(x.i.existencia) + ' → ', el('b', '', num(Math.round(Number(co.vals.get(x.i.id)) * 1000) / 1000)), ' ' + UNIDAD_TXT[x.i.unidad] + ' ', txtDif(x.i)); f.append(r); return f; }) : [el('small', '', 'Todavía no cambias ningún insumo.')]));
  };
  const cancelar = boton('Cancelar', async () => { if (cambios().length && !(await confirmar('¿Descartar los conteos que escribiste?', { si: 'Descartar' }))) return; inv.corr = null; pintarInventario(); });
  const aplicar = boton('Aplicar correcciones', async () => {
    const cs = cambios();
    if (!cs.length) { invError('Cambia al menos una existencia para aplicar.'); return; }
    const r = await invEnviar({ accion: 'conteo', sucursal_id: inv.sucursal, conteos: cs.map((x) => ({ insumo_id: x.i.id, contado: co.vals.get(x.i.id), motivo: co.motivo })) });
    if (r) { inv.corr = null; pintarInventario(); avisar(r.diferencias.length ? 'Existencia corregida: ' + r.diferencias.length + (r.diferencias.length === 1 ? ' insumo' : ' insumos') + ', ' + dinero.format(r.valor_total) : 'Todo coincide, sin cambios'); }
  }, 'btn principal');
  const izq = el('div', 'inv-corr-res'); const l1 = el('div'); l1.append(cuenta, valor); izq.append(l1, ver);
  const acc = el('div', 'inv-corr-acc'); acc.append(motivo, cancelar, aplicar);
  pie.append(desg, izq, acc);
  resumen();
  return [barra, t, pie];
}

/** Catálogo de ingredientes: unidad, costo, mínimo y proveedor (solo el administrador). */
/* ===== Insumos: lista por categoría (izquierda) + editor (derecha) ===== */
const INS_FILTROS = [['todos', 'Todos'], ['costo', 'Sin costo'], ['prov', 'Sin proveedor'], ['min', 'Sin mínimo'], ['off', 'Deshabilitados']];
const INS_EMBUDO = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M2 3h12l-4.5 5.5V13l-3 1.5V8.5z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>';
/** Ventana chica para editar una categoría de insumos: cambiar su nombre o eliminarla (sus insumos pasan a «Otros»). */
function abrirEditarCategoria(nombreActual, cuantos, S) {
  const d = document.createElement('dialog'); d.className = 'dlg-confirmar dlg-cat';
  const f = el('div', 'formulario');
  f.append(el('h3', '', 'Editar categoría'));
  const nombre = entrada('text', nombreActual, { maxLength: 40 });
  const lab = el('label', '', 'Nombre'); lab.append(nombre);
  const nota = el('small', 'ef-nota', cuantos ? `Tiene ${cuantos} ${cuantos === 1 ? 'insumo' : 'insumos'}. Si la eliminas, pasan a «Otros».` : 'No tiene insumos.');
  const err = el('p', 'msg-error'); err.setAttribute('role', 'alert');
  const fin = () => { d.close(); d.remove(); };
  const no = boton('Cancelar', fin, 'btn chico');
  const del = boton('Eliminar', async () => {
    err.textContent = '';
    if (!(await confirmar(`¿Eliminar la categoría ${nombreActual}? ${cuantos ? 'Sus insumos pasan a «Otros».' : ''}`.trim(), { si: 'Eliminar', peligro: true }))) return;
    try { await enviarJson(API + 'admin/inventario.php', { accion: 'categoria_eliminar', nombre: nombreActual }); fin(); avisar('Categoría eliminada'); await cargarInventario(); }
    catch (e) { err.textContent = e.message; }
  }, 'btn chico peligro');
  const si = boton('Guardar', async () => {
    err.textContent = '';
    const nuevo = nombre.value.trim();
    if (!nuevo) { err.textContent = 'Escribe el nombre de la categoría.'; return; }
    if (nuevo === nombreActual) { fin(); return; }
    try {
      await enviarJson(API + 'admin/inventario.php', { accion: 'categoria_renombrar', actual: nombreActual, nombre: nuevo });
      S.ab[nuevo] = S.ab[nombreActual]; delete S.ab[nombreActual];
      fin(); avisar('Categoría renombrada'); await cargarInventario();
    } catch (e) { err.textContent = e.message; }
  }, 'btn principal');
  nombre.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); si.click(); } });
  const fila = el('div', 'acciones-dialogo');
  if (nombreActual !== 'Otros') fila.append(del);
  fila.append(no, si);
  f.append(lab, nota, err, fila);
  d.append(f);
  d.addEventListener('cancel', (e) => { e.preventDefault(); fin(); });
  document.body.append(d); d.showModal(); nombre.focus(); nombre.select();
}

function tabInsumos(c, d) {
  const dueno = d.puede_editar_catalogo;
  const todos = d.catalogo || d.insumos;
  const K_PREP = '__prep';
  const todasCats = [...d.categorias.filter((k) => k !== 'Otros'), 'Otros'];
  const catDe = (i) => (i.categoria && todasCats.includes(i.categoria) ? i.categoria : 'Otros');
  const insumos = todos.filter((i) => !i.preparacion);
  // Los preparados van aparte, arriba; en la lista de insumos solo quedan las categorías que tienen insumos (o que ningún preparado usa)
  const catsPrep = todasCats.filter((k) => todos.some((i) => i.preparacion && catDe(i) === k));
  const cats = todasCats.filter((k) => k === 'Otros' || insumos.some((i) => catDe(i) === k) || !catsPrep.includes(k));
  const clavesTodas = () => [K_PREP, ...catsPrep.map((k) => 'p:' + k), ...cats];
  const S = inv.ins || (inv.ins = { sel: null, nuevo: null, q: '', f: 'todos', ab: {}, nc: false });
  S.sucio = false;
  if (S.sel !== null && !todos.some((i) => i.id === S.sel)) S.sel = null;
  if (!todos.length && !S.nuevo) S.nuevo = { cat: 'Otros' };
  const pasa = (i, f) => (f === 'costo' ? !(i.costo > 0) : f === 'prov' ? !i.proveedor_id : f === 'min' ? !(i.minimo > 0) : f === 'off' ? !!i.deshabilitado : true);
  const irA = async (fn) => {
    if (S.sucio && !(await confirmar('Tienes cambios sin guardar en este insumo. ¿Descartarlos?', { si: 'Descartar', peligro: true }))) return;
    S.sucio = false; fn();
  };
  const costoTxt = (i) => '$' + Number(i.costo).toLocaleString('es-MX', { maximumFractionDigits: 4 }) + '/' + (UNIDAD_TXT[i.unidad] || i.unidad);

  /* Barra superior: Importar ▾ · ＋ Categoría · ⋯ */
  const barra = el('div', 'ins-barra');
  barra.append(menuFlotante(boton('Importar ▾', () => {}, 'chico'), () => [
    { texto: 'Descargar plantilla', href: API + 'admin/insumos-plantilla.php', titulo: 'Archivo en blanco con listas desplegables e instrucciones' },
    { texto: 'Subir Excel', fn: abrirImportarInsumos, titulo: 'Crea o actualiza insumos desde una planilla' },
    'sep',
    { texto: 'Exportar a Excel', href: API + 'admin/insumos-plantilla.php?datos=1', titulo: 'Descarga tus insumos actuales: edítalos y vuelve a subirlos para actualizarlos' },
  ]));
  if (dueno) {
    barra.append(boton('＋ Categoría', () => { S.nc = true; pintaIzq(); }, 'principal chico'));
    const bMas = boton('⋯', () => {}, 'chico'); bMas.title = 'Más acciones'; bMas.setAttribute('aria-label', 'Más acciones');
    barra.append(menuFlotante(bMas, () => [
      { texto: 'Revisar duplicados', fn: abrirDuplicados, titulo: 'Junta insumos con nombres parecidos en uno solo' },
      'sep',
      { texto: 'Costo: promedio de compras', marcado: (d.costeo || 'promedio') === 'promedio', titulo: 'El costo del insumo se mezcla con lo que ya hay en existencia (recomendado)', fn: () => invEnviar({ accion: 'costeo_guardar', costeo: 'promedio' }, 'Forma de calcular el costo actualizada') },
      { texto: 'Costo: último precio pagado', marcado: d.costeo === 'ultimo', titulo: 'Siempre el precio de la compra más reciente', fn: () => invEnviar({ accion: 'costeo_guardar', costeo: 'ultimo' }, 'Forma de calcular el costo actualizada') },
    ]));
  }

  /* Columna izquierda: buscador + ＋ Insumo + filtro, y la lista por categorías */
  const izq = el('div', 'ins-izq'); const der = el('div', 'ins-der-col'); const ed = el('div', 'ins-der');
  const busca = entrada('search', S.q, { placeholder: 'Buscar…' }); busca.className = 'ins-busca'; busca.title = 'Busca por nombre, SKU o ubicación';
  busca.addEventListener('input', () => { S.q = busca.value; pintaIzq(); });
  const bNuevo = boton('＋ Insumo', () => irA(() => { S.nuevo = { cat: 'Otros' }; S.sel = null; pintaArbol(); pintaEditor(); }), 'principal chico');
  const bFil = boton('', () => {}, 'chico ins-fbtn'); bFil.innerHTML = INS_EMBUDO; bFil.title = 'Filtrar'; bFil.setAttribute('aria-label', 'Filtrar');
  const fila = el('div', 'ins-fila-busca');
  const fxIns = invFiltroSucursal();
  fila.append(busca, bNuevo, menuFlotante(bFil, () => {
    const estados = INS_FILTROS.map(([k, t]) => ({ texto: t, marcado: S.f === k, extra: todos.filter((i) => pasa(i, k)).length, fn: () => { S.f = k; pintaIzq(); } }));
    if (!fxIns) return estados;
    return [{ cabecera: 'Sucursal' }, ...fxIns.opciones.map(([v, t]) => ({ texto: t, sangria: true, marcado: fxIns.valor() === v, fn: () => fxIns.poner(v) })), 'sep', { cabecera: 'Estado' }, ...estados.map((e) => ({ ...e, sangria: true }))];
  }));
  const sub = el('div', 'ins-sub'); const etq = el('span'); const relleno = el('span', 'ins-sp');
  const dobleFlecha = (arriba) => `<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="${arriba ? 'M4 7l4-4 4 4M4 13l4-4 4 4' : 'M4 3l4 4 4-4M4 9l4 4 4-4'}"/></svg>`;
  const bExp = el('button', 'ins-mini2'); bExp.type = 'button'; bExp.innerHTML = dobleFlecha(false); bExp.title = 'Expandir todo'; bExp.setAttribute('aria-label', 'Expandir todo');
  const bCol = el('button', 'ins-mini2'); bCol.type = 'button'; bCol.innerHTML = dobleFlecha(true); bCol.title = 'Colapsar todo'; bCol.setAttribute('aria-label', 'Colapsar todo');
  bExp.addEventListener('click', () => { for (const k of clavesTodas()) S.ab[k] = true; pintaIzq(); });
  bCol.addEventListener('click', () => { for (const k of clavesTodas()) S.ab[k] = false; pintaIzq(); });
  sub.append(etq, relleno, bExp, bCol);
  const cajaNC = el('div'); const arbol = el('div', 'ins-arbol');
  izq.append(fila, sub, cajaNC, arbol);

  function pintaIzq() {
    const filtrando = S.q.trim() !== '' || S.f !== 'todos';
    bFil.classList.toggle('act', S.f !== 'todos');
    etq.replaceChildren();
    if (fxIns) { const ts = el('button', 'ins-etq'); ts.type = 'button'; ts.style.cursor = 'default'; ts.title = 'Cambia la sucursal desde el filtro'; ts.append('Sucursal: ' + fxIns.opciones.find((x) => x[0] === fxIns.valor())[1]); etq.append(ts); }
    if (S.f !== 'todos') {
      const t = el('button', 'ins-etq'); t.type = 'button'; t.title = 'Quitar el filtro';
      t.append(INS_FILTROS.find((x) => x[0] === S.f)[1] + ' ×'); t.addEventListener('click', () => { S.f = 'todos'; pintaIzq(); });
      etq.append(t);
    }
    bExp.hidden = bCol.hidden = filtrando; bExp.disabled = clavesTodas().every((k) => S.ab[k]); bCol.disabled = !clavesTodas().some((k) => S.ab[k]);
    cajaNC.replaceChildren();
    if (S.nc) {
      const nom = entrada('text', '', { maxLength: 40, placeholder: 'Nombre de la categoría' });
      const crear = () => { const v = nom.value.trim(); if (!v) return; S.ab[v] = true; S.nc = false; invEnviar({ accion: 'categoria_crear', nombre: v }, 'Categoría agregada'); };
      nom.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); crear(); } else if (e.key === 'Escape') { S.nc = false; pintaIzq(); } });
      const nc = el('div', 'ins-nc'); nc.append(nom, boton('Crear', crear, 'principal chico'), boton('×', () => { S.nc = false; pintaIzq(); }, 'chico'));
      nc.lastChild.setAttribute('aria-label', 'Cancelar');
      cajaNC.append(nc); setTimeout(() => nom.focus(), 0);
    }
    pintaArbol();
  }

  function pintaArbol() {
    arbol.replaceChildren();
    const filtrando = S.q.trim() !== '' || S.f !== 'todos';
    const q = sinAcentos(S.q.trim());
    const coincide = (i) => pasa(i, S.f) && (!q || sinAcentos(`${i.nombre} ${i.sku || ''} ${i.ubicacion || ''}`).includes(q));
    let hay = false;
    const mini = (txt, tit, fn) => { const b = el('button', 'ins-mini', txt); b.type = 'button'; b.title = tit; b.setAttribute('aria-label', tit); b.addEventListener('click', (e) => { e.stopPropagation(); fn(); }); return b; };
    const fila = (i) => {
      const f = el('div', 'ins-it' + (S.sel === i.id && !S.nuevo ? ' on' : '') + (i.deshabilitado ? ' off' : '')); f.tabIndex = 0; f.setAttribute('role', 'button');
      const ir = () => irA(() => { S.sel = i.id; S.nuevo = null; pintaArbol(); pintaEditor(); if (window.matchMedia('(max-width:700px)').matches) ed.scrollIntoView({ behavior: 'smooth', block: 'start' }); });
      f.addEventListener('click', ir); f.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ir(); } });
      f.append(el('span', 'ins-it-n', i.nombre + (i.deshabilitado ? ' (deshabilitado)' : '')), i.costo > 0 || i.preparacion ? el('span', 'ins-it-c', i.costo > 0 ? costoTxt(i) : '') : el('span', 'ins-pill aviso', 'Sin costo'));
      return f;
    };
    const cabGrupo = (k, nombre, n, abierta, extra, clase) => {
      const g = el('div', 'ins-grp' + (clase ? ' ' + clase : '')); g.tabIndex = 0; g.setAttribute('role', 'button'); g.setAttribute('aria-expanded', String(abierta));
      const alt = () => { S.ab[k] = !S.ab[k]; pintaIzq(); };
      g.addEventListener('click', alt);
      g.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); alt(); } });
      g.append(el('span', 'ins-chev', abierta ? '▾' : '▸'), el('b', '', nombre), el('span', 'ins-pill', String(n)));
      const acc = el('span', 'ins-grp-acc'); if (extra) acc.append(...extra);
      g.append(acc); return g;
    };
    /* Preparados: sección aparte, arriba, con sus propias categorías */
    const preps = todos.filter((i) => i.preparacion && coincide(i));
    if (preps.length || (!filtrando && todos.some((i) => i.preparacion))) {
      hay = true;
      const abP = filtrando || !!S.ab[K_PREP];
      arbol.append(cabGrupo(K_PREP, 'Preparados', preps.length, abP, null, 'ins-grp-prep'));
      if (abP) {
        for (const k of catsPrep) {
          const lista = preps.filter((i) => catDe(i) === k);
          if (!lista.length) continue;
          const kk = 'p:' + k, ab = filtrando || !!S.ab[kk];
          arbol.append(cabGrupo(kk, k, lista.length, ab, null, 'ins-grp-sub'));
          if (ab) for (const i of lista) arbol.append(fila(i));
        }
      }
      if (cats.length) arbol.append(el('p', 'ins-sec-et', 'Insumos'));
    }
    for (const k of cats) {
      const lista = insumos.filter((i) => catDe(i) === k && coincide(i));
      if (filtrando && !lista.length) continue;
      hay = true;
      const abierta = filtrando || !!S.ab[k];
      const extra = [];
      if (dueno && k !== 'Otros') extra.push(mini('✎', 'Editar categoría', () => abrirEditarCategoria(k, todos.filter((i) => catDe(i) === k).length, S)));
      extra.push(mini('＋', 'Nuevo insumo en ' + k, () => irA(() => { S.ab[k] = true; S.nuevo = { cat: k }; S.sel = null; pintaArbol(); pintaEditor(); })));
      arbol.append(cabGrupo(k, k, lista.length, abierta, extra));
      if (!abierta) continue;
      for (const i of lista) arbol.append(fila(i));
      if (!lista.length) arbol.append(el('p', 'ayuda ins-vacio-cat', 'Sin insumos. Usa ＋ para crear el primero.'));
    }
    if (!hay) arbol.append(el('p', 'ayuda', filtrando ? 'Nada coincide con la búsqueda o el filtro.' : 'Aún no hay insumos. Crea el primero con «＋ Insumo» o impórtalos desde Excel.'));
  }

  /* Columna derecha: editor del insumo elegido (Descartar y Guardar arriba) */
  function pintaEditor() {
    ed.replaceChildren(); S.sucio = false;
    const i = S.nuevo ? null : todos.find((x) => x.id === S.sel);
    if (!S.nuevo && !i) { ed.append(el('p', 'ayuda ins-vacio', 'Elige un insumo de la lista para editarlo, o crea uno con «＋ Insumo».')); return; }
    const cab = el('div', 'ins-ed-cab');
    cab.append(el('strong', 'ins-ed-tit', i ? i.nombre : 'Nuevo insumo'));
    // Deshabilitar solo afecta a la sucursal que se está viendo; los generales nunca se borran desde una sucursal.
    const puedeToggle = !!i && inv.sucs.length < 2 && (i.sucursal_id === null || i.sucursal_id === Number(inv.sucursal));
    const toggle = i && puedeToggle ? { texto: i.deshabilitado ? 'Habilitar' : 'Deshabilitar', fn: () => invEnviar({ accion: 'insumo_toggle', id: i.id, sucursal_id: inv.sucursal, habilitado: i.deshabilitado }, i.deshabilitado ? 'Insumo habilitado' : 'Insumo deshabilitado') } : null;
    const menu = (items) => { const bm = boton('⋯', () => {}, 'chico'); bm.title = 'Más acciones'; bm.setAttribute('aria-label', 'Más acciones'); return menuFlotante(bm, () => items); };
    if (i && !i.propio) {
      if (toggle) cab.append(menu([toggle]));
      ed.append(cab, el('p', 'ayuda', 'Este insumo es general o de otra sucursal: solo lo edita el administrador de la empresa o su sucursal.'));
      return;
    }
    const form = formInsumo(i, { externo: true, preparado: !!(i && i.preparacion), categoria: S.nuevo ? S.nuevo.cat : undefined, alGuardar: (id, cat) => { S.sucio = false; S.sel = id; S.nuevo = null; if (cat) S.ab[cat] = true; } });
    const pend = el('span', 'ins-pend', 'Cambios sin guardar'); pend.hidden = true;
    const marcar = () => { S.sucio = true; pend.hidden = false; };
    form.addEventListener('input', marcar); form.addEventListener('change', marcar);
    cab.append(pend);
    const extras = [toggle, i ? { texto: 'Archivar', fn: form.archivar } : null].filter(Boolean);
    if (extras.length) cab.append(menu(extras));
    cab.append(boton('Descartar', () => { S.sucio = false; if (S.nuevo) { S.nuevo = null; pintaArbol(); } pintaEditor(); }, 'chico'), boton(i ? 'Guardar' : 'Agregar', () => form.guardar(), 'principal chico'));
    ed.append(cab, form);
    if (!i) setTimeout(() => { const f = form.querySelector('input[type=text]'); if (f) f.focus(); }, 0);
  }

  der.append(barra, ed);
  const raiz = el('div', 'ins-cols'); raiz.append(izq, der);
  c.append(raiz);
  pintaIzq(); pintaEditor();
}

/** Revisar duplicados: grupos de insumos con nombres parecidos y combinarlos en uno solo (solo si cuadran en tipo de medida). */
function razonNoCombina(o, d) {
  if (o.id === d.id) return 'Es el mismo insumo.';
  if (!!o.preparacion !== !!d.preparacion) return 'Uno es una preparación y el otro un insumo.';
  const fam = (u) => U_FAMILIA[u] || 'propia:' + u;
  if (fam(o.unidad) !== fam(d.unidad)) return `No coinciden en tipo de medida (${o.nombre}: ${UNIDAD_TXT[o.unidad]}; ${d.nombre}: ${UNIDAD_TXT[d.unidad]}).`;
  if (d.sucursal_id !== null && d.sucursal_id !== o.sucursal_id) return `«${d.nombre}» solo existe en una sucursal: elige como principal el general o el de la misma sucursal.`;
  return null;
}
async function abrirDuplicados() {
  const dlg = el('dialog', 'dlg-ancho'); const caja = el('div', 'formulario dialogo'); dlg.append(caja);
  const lista = el('div'); const err = el('p', 'msg-error'); err.setAttribute('role', 'alert');
  const rel = entrada('checkbox', ''); const lrel = el('label', 'inv-check'); lrel.append(rel, document.createTextNode(' Incluir nombres relacionados (uno contiene al otro) '), tipInv('Por ejemplo «Salsa roja» y «Salsa roja de la casa». Pueden ser distintos: revisa antes de combinar.'));
  const nivelTxt = { igual: 'Mismo nombre', parecido: 'Muy parecidos', relacionado: 'Relacionados' };
  const combinar = async (origen, destino) => {
    const ok = await confirmar(`¿Combinar «${origen.nombre}» en «${destino.nombre}»? Sus existencias, lotes, compras, historial, presentaciones y recetas pasan a «${destino.nombre}» (convertidas a ${UNIDAD_TXT[destino.unidad]}) y «${origen.nombre}» desaparece. «${origen.nombre}» queda como otro nombre de «${destino.nombre}» para futuras importaciones. No se puede deshacer.`, { si: 'Combinar', peligro: true });
    if (!ok) return;
    err.textContent = '';
    try { await enviarJson(API + 'admin/inventario.php', { accion: 'insumo_combinar', destino_id: destino.id, origen_id: origen.id }); avisar(`«${origen.nombre}» combinado en «${destino.nombre}»`); await cargarInventario(); await pintar(); }
    catch (e) { err.textContent = e.message; }
  };
  async function pintar() {
    lista.replaceChildren(el('p', 'ayuda', 'Buscando…'));
    let r; try { r = await pedir(API + 'admin/inventario/duplicados.php?relacionados=' + (rel.checked ? '1' : '0')); } catch (e) { err.textContent = e.message; return; }
    lista.replaceChildren();
    if (!r.grupos.length) lista.append(el('p', 'ayuda', 'No encontré insumos parecidos. Todo en orden.'));
    for (const g of r.grupos) {
      const card = el('div', 'inv-dup'); card.append(el('span', 'chip ' + (g.nivel === 'relacionado' ? '' : 'ex-res todos'), nivelTxt[g.nivel]));
      let principal = g.insumos[0];
      const filas = el('div', 'inv-dup-filas');
      const pintaFilas = () => {
        filas.replaceChildren();
        for (const m of g.insumos) {
          const f = el('div', 'inv-dup-fila');
          const rb = el('input'); rb.type = 'radio'; rb.name = 'dup' + g.insumos[0].id; rb.checked = m.id === principal.id; rb.setAttribute('aria-label', 'Dejar como principal');
          rb.addEventListener('change', () => { principal = m; pintaFilas(); });
          const info = el('span', 'inv-dup-info'); info.append(el('strong', '', m.nombre), document.createTextNode(` · ${UNIDAD_TXT[m.unidad]} · ${num(m.existencia)} en existencia · ${m.usos ? 'en ' + m.usos + ' receta(s)' : 'sin recetas'} · ${m.sucursal || 'General'}${m.preparacion ? ' · preparación' : ''}`));
          f.append(rb, info);
          if (m.id === principal.id) f.append(el('span', 'chip ex-res todos', 'Principal'));
          else {
            const razon = razonNoCombina(m, principal);
            const b = boton('Combinar en el principal', () => combinar(m, principal)); if (razon) { b.disabled = true; b.title = razon; f.append(b, el('small', 'ayuda', razon)); } else f.append(b);
          }
          filas.append(f);
        }
      };
      pintaFilas(); card.append(filas); lista.append(card);
    }
    // Combinar a mano (dos que no se detectaron)
    const man = el('details', 'inv-nuevo'); man.append(el('summary', '', 'Combinar manualmente dos insumos'));
    const todos = (inv.datos.catalogo || inv.datos.insumos).filter((x) => !x.preparacion || true);
    const opc = todos.map((x) => [x.id, `${x.nombre} (${UNIDAD_TXT[x.unidad]})`]);
    const sOr = selector(opc, ''), sDe = selector(opc, '');
    const bm = boton('Combinar', () => { const o = todos.find((x) => String(x.id) === sOr.value), dd = todos.find((x) => String(x.id) === sDe.value); if (!o || !dd) { err.textContent = 'Elige los dos insumos.'; return; } const rz = razonNoCombina(o, dd); if (rz) { err.textContent = rz; return; } combinar(o, dd); }, 'btn principal');
    const cr = el('div', 'inv-form'); const l1 = campo('Este desaparece', sOr), l2 = campo('Y pasa a este (principal)', sDe); cr.append(l1, l2, bm); man.append(cr); lista.append(man);
  }
  rel.addEventListener('change', pintar);
  const acc = el('div', 'acciones-dialogo'); acc.append(boton('Cerrar', () => { dlg.close(); dlg.remove(); }, 'btn'));
  caja.append(el('h2', '', 'Revisar insumos duplicados'),
    el('p', 'ayuda', 'Aquí están los insumos con nombres parecidos (sin importar mayúsculas, acentos, plural o erratas). Elige cuál queda como principal y combina los demás en él. Solo se combinan insumos del mismo tipo de medida: peso con peso, líquido con líquido, pieza con pieza.'),
    lrel, lista, err, acc);
  document.body.append(dlg); dlg.showModal(); await pintar();
}

/** Importar insumos desde Excel con el importador estándar (la plantilla y sus columnas las define el servidor). */
/**
 * Importar desde Excel como PANTALLA (igual que la de platillos), no como ventana: sin botón de cerrar, se sale por el menú;
 * el botón del resultado final («Ver insumos»…) regresa a la pantalla de Inventario.
 * `montar(sitio, cerrar)` arma el importador y devuelve su api.
 */
function abrirPantallaImportar(dlg, idBoton, montar) {
  const caja = dlg.querySelector('.dialogo'); caja.replaceChildren();
  const sitio = el('div');
  const salir = () => { const pag = inv.pagina || 'existencias'; abrirInventario(pag); };   // abrir Inventario cierra esta pantalla
  caja.append(sitio);
  const imp = montar(sitio, salir);
  abrirPagina(dlg, idBoton);
  return imp;
}

function abrirImportarInsumos() {
  abrirPantallaImportar($('dlg-imp-insumos'), INV_PAGINAS.insumos.boton, (sitio, cerrar) => montarImportarInsumos(sitio, cerrar));
}
function montarImportarInsumos(sitio, cerrar) {
  const plural = (n, s, p) => `${n} ${n === 1 ? s : p}`;
  const enviar = (a, confirmar) => {
    const datos = new FormData(); datos.append('planilla', a.planilla); datos.append('confirmar', confirmar ? '1' : '0');
    return pedir(API + 'admin/insumos-importar.php', { method: 'POST', body: datos });
  };
  return montarImportador(sitio, {
    titulo: 'Importar insumos desde Excel',
    subtitulo: 'Si el insumo ya existe se actualiza solo en lo que escribas; si no, se crea. Verás una vista previa antes de guardar.',
    plantillas: [
      { texto: 'Plantilla Excel', href: API + 'admin/insumos-plantilla.php', titulo: 'Archivo en blanco con listas desplegables e instrucciones' },
      { texto: 'Exportar mis insumos', href: API + 'admin/insumos-plantilla.php?datos=1', titulo: 'Descarga tus insumos actuales en Excel: edítalos y vuelve a subirlos para actualizarlos' },
    ],
    archivos: [{ clave: 'planilla', etiqueta: 'tu planilla (.xlsx)', aceptar: '.xlsx' }],
    ayuda: ['Descarga la plantilla (o exporta tus insumos), llénala o edítala y súbela.'],
    textoValidar: 'Validar planilla',
    validar: (a) => enviar(a, false),
    pintar: (v, c) => {
      c.append(impResumen([[plural(v.filas, 'fila leída', 'filas leídas'), ''], [plural(v.crear, 'insumo nuevo', 'insumos nuevos'), 'ok'], [`${v.actualizar} por actualizar`, ''], [plural(v.errores.length, 'problema', 'problemas'), v.errores.length ? 'err' : '']]));
      const notas = [];
      const nota = (t, l) => { if (l.length) notas.push(`${t}: ${l.join(', ')}.`); };
      nota('Categorías nuevas', v.categorias_nuevas); nota('Proveedores nuevos', v.proveedores_nuevos); nota('Unidades propias nuevas', v.unidades_nuevas);
      if (v.avisos.length) notas.push(...v.avisos);
      if (notas.length) c.append(impBloque('Avisos', 'aviso', notas));
      if (v.errores.length) c.append(impBloque(`${plural(v.errores.length, 'problema', 'problemas')} (esas filas se omiten)`, 'error', v.errores.slice(0, 15).map((x) => `Fila ${x.fila}: ${x.mensaje}`)));
      c.append(impTabla(['Insumo', 'Resultado', 'Presentaciones'], v.items.map((it) => { const r = el('span'); r.append(impChip(it.accion === 'crear' ? 'Nuevo' : 'Se actualiza', it.accion === 'crear' ? 'ok' : '')); return [it.nombre, r, it.presentaciones ? String(it.presentaciones) : '—']; }), 60));
      return { n: v.items.length, etiqueta: `Importar ${plural(v.items.length, 'insumo', 'insumos')}` };
    },
    importar: (a) => enviar(a, true),
    pintarFinal: (r, c) => {
      const d = r.detalle || { items: [], categorias_nuevas: [], proveedores_nuevos: [], unidades_nuevas: [] };
      const items = [
        ...d.items.map((it) => ({ nombre: it.nombre, grupo: it.accion === 'crear' ? 'Insumos nuevos' : 'Insumos actualizados', accion: it.accion, meta: `fila ${it.fila}${it.presentaciones ? ` · ${plural(it.presentaciones, 'presentación', 'presentaciones')}` : ''}` })),
        ...r.errores.map((e) => ({ nombre: `Fila ${e.fila}`, grupo: 'Filas que no se importaron', accion: 'error', errores: [e.mensaje] })),
      ];
      impResultadoFinal(c, {
        unidad: ['insumo', 'insumos'], sub: 'insumos importados',
        acciones: { crear: { etq: 'Nuevo', chip: 'ok', kpi: 'Insumos creados', leyenda: 'creados' }, actualizar: { etq: 'Actualizado', chip: 'info', kpi: 'Insumos actualizados', leyenda: 'actualizados' }, error: { etq: 'No importado', chip: 'err', kpi: 'Con error', leyenda: 'con error', malo: true } },
        items,
        tab2: { titulo: 'Creados', secciones: [{ titulo: 'Insumos creados', nombres: d.items.filter((it) => it.accion === 'crear').map((it) => it.nombre), chip: 'ok' }, { titulo: 'Categorías creadas', nombres: d.categorias_nuevas }, { titulo: 'Proveedores creados', nombres: d.proveedores_nuevos }, { titulo: 'Unidades propias creadas', nombres: d.unidades_nuevas }], vacio: 'No se creó nada nuevo: solo se actualizaron insumos existentes.' },
        csv: { nombre: 'reporte-importacion-insumos.csv', cabecera: ['Insumo', 'Resultado', 'Detalle'], fila: (it) => [it.nombre, it.accion, [it.meta, ...(it.errores || [])].filter(Boolean).join(' · ')] },
      });
      const b = el('button', 'btn', 'Ver insumos'); b.type = 'button'; b.addEventListener('click', cerrar); return { botones: [b] };
    },
    alImportar: async (r) => { await cargarInventario(); avisar(`Listo: ${r.creados} creado${r.creados === 1 ? '' : 's'}, ${r.actualizados} actualizado${r.actualizados === 1 ? '' : 's'}${r.omitidos ? ` · ${r.omitidos} fila(s) omitida(s)` : ''}`); },
  });
}

/**
 * Importar existencias desde Excel con el importador estándar. Siempre es de UNA sucursal: el dueño la elige (obligatoria) y el
 * gerente (o una empresa con una sola sucursal) la trae ya fija. «Conteo» reemplaza la existencia; «Entrada» la suma.
 */
async function abrirImportarExistencias() {
  try { if (!inv.sucursales.length) inv.sucursales = (await pedir(API + 'admin/sucursales.php')).sucursales.filter((s) => s.activa); } catch (e) { avisar(e.message, true); return; }
  abrirPantallaImportar($('dlg-imp-existencias'), INV_PAGINAS.existencias.boton, (sitio, cerrar) => montarImportarExistencias(sitio, cerrar));
}
function montarImportarExistencias(sitio, cerrar) {
  const plural = (n, s1, p) => `${n} ${n === 1 ? s1 : p}`;
  const unaSola = inv.sucursales.length < 2;
  const fija = unaSola ? inv.sucursales[0] : null;
  let sucursal = fija ? String(fija.id) : '';
  let modo = 'conteo';
  const nomSuc = () => (inv.sucursales.find((x) => String(x.id) === String(sucursal)) || {}).nombre || '';
  const signo = (n) => (n > 0 ? '+' : n < 0 ? '−' : '') + num(Math.abs(n));
  const pesos = (n) => (n > 0 ? '+' : n < 0 ? '−' : '') + dinero.format(Math.abs(n));

  // Controles extra sobre la zona de archivos: sucursal (obligatoria) y qué hacer
  const selSuc = selector([['', 'Elige la sucursal…'], ...inv.sucursales.map((s) => [s.id, s.nombre + (s.principal ? ' (principal)' : '')])], sucursal);
  const bloqueSuc = el('div', 'imp-opc-campo');
  const etqSuc = el('label', '', 'Sucursal donde se cargan '); etqSuc.append(tipInv('Las existencias son de una sola sucursal, así que cada carga va a una. Un gerente solo puede cargar la suya.'));
  if (fija) bloqueSuc.append(etqSuc, el('strong', '', fija.nombre));
  else { etqSuc.append(selSuc); bloqueSuc.append(etqSuc); }
  const bloqueModo = el('div', 'imp-opc-campo');
  const opModo = el('div', 'inv-modo');
  const radios = {};
  for (const [v, t, ayuda] of [['conteo', 'Conteo', 'La cantidad reemplaza la existencia'], ['entrada', 'Entrada', 'La cantidad se suma a la existencia']]) {
    const l = el('label', 'inv-modo-op'); const r = el('input'); r.type = 'radio'; r.name = 'inv-imp-modo'; r.value = v; r.checked = v === modo; radios[v] = r;
    const tx = el('span'); tx.append(el('b', '', t), el('small', '', ayuda)); l.append(r, tx); opModo.append(l);
  }
  bloqueModo.append(el('label', '', '¿Qué quieres hacer?'), opModo);

  const enviar = (a, confirmar) => {
    const datos = new FormData();
    datos.append('planilla', a.planilla); datos.append('confirmar', confirmar ? '1' : '0'); datos.append('sucursal', sucursal); datos.append('modo', modo);
    return pedir(API + 'admin/existencias-importar.php', { method: 'POST', body: datos });
  };
  const imp = montarImportador(sitio, {
    titulo: 'Importar existencias desde Excel',
    subtitulo: 'Descarga la plantilla con tus insumos y su existencia actual, llena la cantidad y súbela. Verás la vista previa (antes → después) antes de guardar.',
    plantillas: [{ texto: 'Plantilla con mis insumos', href: '#', titulo: 'Excel con los insumos de la sucursal y su existencia actual; solo llenas la cantidad' }],
    archivos: [{ clave: 'planilla', etiqueta: 'tu archivo (.xlsx)', aceptar: '.xlsx' }],
    opciones: [bloqueSuc, bloqueModo],
    ayuda: ['<b>Conteo</b>: lo que escribas <b>reemplaza</b> la existencia (inventario físico, apertura).', '<b>Entrada</b>: lo que escribas <b>se suma</b> (surtido o compra).', 'Una cantidad vacía no cambia ese insumo.'],
    textoValidar: 'Validar archivo',
    validar: async (a) => { if (!sucursal) throw new Error('Elige la sucursal donde se cargarán las existencias.'); return enviar(a, false); },
    pintar: (v, c) => {
      const t = v.totales;
      c.append(impResumen([[`${v.modo === 'conteo' ? 'Conteo' : 'Entrada'} en ${v.sucursal.nombre}`, 'info'], [plural(t.cambian, 'insumo cambia', 'insumos cambian'), 'ok'], [`${t.iguales} sin cambio`, ''], ...(t.omitidos ? [[plural(t.omitidos, 'omitido', 'omitidos'), 'warn']] : []), ...(t.errores ? [[plural(t.errores, 'error', 'errores'), 'err']] : []), [`Valor del cambio: ${pesos(t.valor)}`, t.valor < 0 ? 'warn' : 'info']]));
      if (v.avisos.length) c.append(impBloque('Avisos', 'aviso', v.avisos));
      if (v.errores.length) c.append(impBloque(`${plural(v.errores.length, 'error', 'errores')} por corregir (no se guarda nada hasta corregirlos)`, 'error', v.errores.slice(0, 15).map((x) => `Fila ${x.fila}: ${x.mensaje}`)));
      const omit = v.items.filter((i) => i.accion === 'omitido');
      if (omit.length) c.append(impBloque(`${plural(omit.length, 'fila omitida', 'filas omitidas')} (no se importan)`, 'aviso', omit.slice(0, 15).map((i) => `Fila ${i.fila} · ${i.insumo}: ${i.mensaje}`)));
      const orden = { cambia: 0, error: 1, omitido: 2, igual: 3 };
      const filas = [...v.items].sort((a, b) => orden[a.accion] - orden[b.accion]).map((i) => {
        const r = el('span'); r.append(i.accion === 'cambia' ? impChip('Cambia', 'ok') : i.accion === 'igual' ? impChip('Igual', '') : i.accion === 'omitido' ? impChip('Omitido', 'warn') : impChip('Error', 'err'));
        const u = i.unidad ? ' ' + (UNIDAD_TXT[i.unidad] || i.unidad) : '';
        const dif = el('span', i.diferencia > 0 ? 'inv-dif-mas' : i.diferencia < 0 ? 'inv-dif-menos' : 'inv-dif-0'); dif.textContent = i.accion === 'cambia' ? signo(i.diferencia) + u : '—';
        return [i.insumo, i.accion === 'error' || i.accion === 'omitido' && !i.unidad ? '—' : num(i.antes) + u, i.cantidad === null ? '—' : num(i.despues) + u, dif, r];
      });
      c.append(impTabla(['Insumo', 'Antes', 'Después', 'Diferencia', 'Resultado'], filas, 200));
      return { n: t.cambian, etiqueta: `Importar ${plural(t.cambian, 'cambio', 'cambios')}`, bloquea: t.errores > 0 };
    },
    importar: (a) => enviar(a, true),
    pintarFinal: (r, c) => {
      const grupo = { cambia: 'Existencias que cambiaron', igual: 'Sin cambio', omitido: 'Filas omitidas', error: 'Con error' };
      impResultadoFinal(c, {
        unidad: ['insumo', 'insumos'], sub: r.modo === 'conteo' ? `insumos contados en ${r.sucursal.nombre}` : `insumos con entrada en ${r.sucursal.nombre}`,
        acciones: { cambia: { etq: 'Actualizado', chip: 'ok', kpi: 'Existencias cambiadas', leyenda: 'cambiaron' }, igual: { etq: 'Sin cambio', chip: 'info', kpi: 'Sin cambio', leyenda: 'sin cambio' }, omitido: { etq: 'Omitido', chip: 'warn', kpi: 'Omitidos', leyenda: 'omitidos', malo: true } },
        items: r.items.filter((i) => i.accion !== 'error').map((i) => ({ nombre: i.insumo, grupo: grupo[i.accion], accion: i.accion, meta: i.accion === 'omitido' ? `fila ${i.fila}` : `${num(i.antes)} → ${num(i.despues)} ${UNIDAD_TXT[i.unidad] || i.unidad}${i.accion === 'cambia' ? ` · ${pesos(i.valor)}` : ''}`, errores: i.accion === 'omitido' ? [i.mensaje] : [] })),
        csv: { nombre: 'reporte-existencias.csv', cabecera: ['Fila', 'Insumo', 'Antes', 'Después', 'Diferencia', 'Valor', 'Resultado', 'Detalle'], fila: (it) => { const x = r.items.find((q) => q.insumo === it.nombre) || {}; return [x.fila, it.nombre, x.antes, x.despues, x.diferencia, x.valor, it.accion, x.mensaje || '']; } },
      });
      const b = el('button', 'btn', 'Ver existencias'); b.type = 'button'; b.addEventListener('click', cerrar); return { botones: [b] };
    },
    alImportar: async (r) => { await cargarInventario(); avisar(`Listo: ${plural(r.aplicados, 'insumo actualizado', 'insumos actualizados')} en ${r.sucursal.nombre}`); },
  });

  // La plantilla depende de la sucursal y del modo; si cambian tras validar, hay que validar otra vez
  const aPlantilla = sitio.querySelector('.imp-ayuda a.btn');
  const actualizar = () => {
    aPlantilla.href = sucursal ? API + `admin/existencias-plantilla.php?sucursal=${encodeURIComponent(sucursal)}&modo=${modo}` : '#';
    aPlantilla.classList.toggle('imp-sin-sucursal', !sucursal);
  };
  aPlantilla.addEventListener('click', (e) => { if (!sucursal) { e.preventDefault(); imp.error('Primero elige la sucursal para descargar su plantilla.'); } });
  selSuc.addEventListener('change', () => { sucursal = selSuc.value; imp.error(''); imp.invalidar(); actualizar(); });
  for (const r of Object.values(radios)) r.addEventListener('change', () => { if (r.checked) { modo = r.value; imp.invalidar(); actualizar(); } });
  actualizar();

  return imp;
}

/** Categorías de insumos (carnes, abarrotes…): se usan al filtrar existencias, compras, mermas y proveedores. */
/* ───────── Proveedores y compras: Por comprar · Compras · Proveedores ───────── */
const fechaCorta = (f) => new Date(f).toLocaleDateString('es-MX', { day: 'numeric', month: 'short' });
const ETQ_COMPRA = { pedida: 'Por enviar', enviada: 'Enviado', confirmada: 'Confirmado', recibida: 'Recibido', cancelada: 'Cancelado' };
const ETQ_CANAL = { whatsapp: 'WhatsApp', pdf: 'PDF', correo: 'correo', otro: 'otro medio' };
const COMPRA_ABIERTA = ['pedida', 'enviada', 'confirmada'];

/** «Por comprar»: lo que ya bajó de su mínimo, agrupado por proveedor, con cuánto pedir y cuánto costaría. */
function tabPorComprar(c, d) {
  const avisoDe = (i) => (d.avisos || []).find((a) => a.insumo_id === i.id && (!inv.sucursal || Number(a.sucursal_id) === Number(inv.sucursal)));
  const bajos = d.insumos.filter((i) => (i.bajo || avisoDe(i)) && !i.preparacion);
  // Lo que ya va en un pedido abierto (por enviar, enviado o confirmado): para no pedirlo dos veces
  const abiertos = d.compras.filter((x) => COMPRA_ABIERTA.includes(x.estado));
  const yaPedido = (i) => { let q = 0, ult = null; for (const x of abiertos) for (const l of x.items) if (l.insumo_id === i.id) { q += l.cantidad; if (!ult || x.id > ult.id) ult = x; } return q > 0 ? { q, x: ult } : null; };
  c.append(el('p', 'ayuda', 'Lo que ya bajó de su mínimo, agrupado por proveedor. Ajusta cuánto pedir, mándaselo al proveedor con «Enviar pedido» y síguelo en Pedidos hasta que llegue.'));
  if (!bajos.length) { c.append(el('p', 'ayuda ins-vacio', 'Nada por resurtir: ningún insumo está por debajo de su mínimo. El mínimo se define en cada insumo («Avísame cuando queden menos de…»).')); return; }
  const grupos = new Map();
  for (const i of bajos) { const k = i.proveedor_id ? Number(i.proveedor_id) : 0; if (!grupos.has(k)) grupos.set(k, []); grupos.get(k).push(i); }
  const orden = [...grupos.keys()].sort((a, b) => (a === 0) - (b === 0) || String(d.proveedores.find((p) => p.id === a)?.nombre).localeCompare(String(d.proveedores.find((p) => p.id === b)?.nombre)));
  for (const k of orden) {
    const prov = d.proveedores.find((p) => p.id === k) || null;
    const lista = grupos.get(k);
    const caja = el('div', 'pc-prov');
    const cab = el('div', 'pc-cab'); const tit = el('b', '', prov ? prov.nombre : 'Sin proveedor asignado');
    const dat = el('span', 'ayuda', prov ? [prov.dias_entrega ? 'entrega en ' + prov.dias_entrega + ' día(s)' : 'entrega el mismo día', prov.minimo_compra > 0 ? 'compra mínima ' + dinero.format(prov.minimo_compra) : ''].filter(Boolean).join(' · ') : 'Elige su proveedor en la columna «Proveedor» o crea el pedido sin proveedor.');
    const aviso = el('span', 'pc-aviso');
    cab.append(tit, dat, aviso);
    const acc = el('span', 'pc-acc'); acc.style.cssText = 'margin-left:auto;display:inline-flex;gap:.4rem';
    cab.append(acc); caja.append(cab);
    const th = el('div', 'pc-fila pc-th'); for (const t of ['Insumo', 'Proveedor', 'Hay', 'Mínimo', 'Pedir', 'Costo']) th.append(el('span', '', t)); caja.append(th);
    const filas = [];
    const total = el('b', '', ''); const btn = boton(prov ? 'Enviar pedido ▾' : 'Guardar pedido', () => {}, 'principal chico');
    const calcula = () => {
      let t = 0, n = 0;
      for (const f of filas) { const q = Number(f.cant.value) || 0; const m = f.on.checked ? q * (f.i.costo || 0) : 0; if (f.on.checked && q > 0) n++; t += m; f.costo.textContent = f.on.checked && q > 0 ? dinero.format(q * (f.i.costo || 0)) : '—'; }
      total.textContent = dinero.format(t);
      const falta = prov && prov.minimo_compra > 0 ? prov.minimo_compra - t : 0;
      aviso.className = 'pc-aviso ' + (falta > 0 ? 'w' : 'ok'); aviso.textContent = prov && prov.minimo_compra > 0 ? (falta > 0 ? 'Faltan ' + dinero.format(falta) + ' para el mínimo' : 'Alcanza el mínimo') : '';
      btn.disabled = n === 0;
    };
    for (const i of lista) {
      const sug = Math.max(0, r6(Math.max((i.minimo || 0) * 2 - i.existencia, i.minimo || 0)));
      const yp = yaPedido(i);
      const on = entrada('checkbox', ''); on.checked = !yp;   // lo que ya está pedido no se vuelve a marcar solo
      const cant = entrada('number', sug, { min: 0, step: 'any' }); cant.className = 'pc-cant';
      const costo = el('span', 'pc-costo');
      const f = el('div', 'pc-fila');
      const n1 = el('label', 'pc-ins'); n1.append(on, document.createTextNode(' ' + i.nombre));
      const av = avisoDe(i);
      if (yp) { const py = el('span', 'ins-pill ya-pedido', ' Ya pedido: ' + num(yp.q) + ' ' + UNIDAD_TXT[i.unidad] + ' · ' + ETQ_COMPRA[yp.x.estado].toLowerCase()); py.title = 'Está en un pedido abierto del ' + fechaCorta(yp.x.fecha) + ' (' + ETQ_COMPRA[yp.x.estado] + '). Márcalo si quieres pedir más.'; n1.append(py); }
      if (av) { const pa = el('span', 'ins-pill aviso', ' ' + (av.por ? av.por + ': ' : 'Aviso: ') + (av.nivel === 'agotado' ? 'se acabó' : 'poco') + (av.motivo ? ' · por ' + av.motivo : '')); n1.append(pa); }
      const pedir = el('span', 'pc-pedir'); pedir.append(cant, el('small', '', ' ' + UNIDAD_TXT[i.unidad]));
      const asignar = (pid) => invEnviar({ accion: 'insumos_proveedor', ids: [i.id], proveedor_id: pid }, 'Proveedor asignado a ' + i.nombre);
      const cp = el('span', 'pc-prov-sel');
      const bp = boton((prov ? prov.nombre : 'Sin proveedor') + (d.puede_editar_catalogo ? ' ▾' : ''), () => {}, 'chico' + (prov ? '' : ' pc-sin'));
      if (d.puede_editar_catalogo) {
        bp.title = prov ? 'Cambiar el proveedor de este insumo' : 'Elegir el proveedor de este insumo';
        cp.append(menuFlotante(bp, () => [
          { cabecera: 'Proveedor de ' + i.nombre },
          ...d.proveedores.map((p) => ({ texto: p.nombre, sangria: true, marcado: prov && prov.id === p.id, fn: () => { if (!prov || prov.id !== p.id) asignar(p.id); } })),
          'sep',
          { texto: '＋ Agregar proveedor…', fn: async () => { const np = await abrirAlta('proveedor', {}); if (np) asignar(np.id); } },
        ]));
      } else { cp.append(el('span', prov ? '' : 'ayuda', prov ? prov.nombre : 'Sin proveedor')); }
      f.append(n1, cp, el('span', '', num(i.existencia) + ' ' + UNIDAD_TXT[i.unidad]), el('span', '', num(i.minimo) + ' ' + UNIDAD_TXT[i.unidad]), pedir, costo);
      on.addEventListener('change', calcula); cant.addEventListener('input', calcula);
      filas.push({ i, on, cant, costo }); caja.append(f);
    }
    const lineasPedido = () => filas.filter((f) => f.on.checked && Number(f.cant.value) > 0).map((f) => ({ i: f.i, cantidad: Number(f.cant.value) }));
    const crearPedido = (canal) => {
      const items = filas.filter((f) => f.on.checked && Number(f.cant.value) > 0).map((f) => ({ insumo_id: f.i.id, cantidad: Number(f.cant.value), costo: f.i.costo || 0 }));
      if (!items.length) return;
      inv.tab = 'compras'; if (inv.comp) { inv.comp.sel = null; inv.comp.nuevo = false; }
      invEnviar({ accion: 'compra', sucursal_id: inv.sucursal, proveedor_id: k || '', recibir: false, canal: canal || '', referencia: '', items },
        canal ? 'Pedido creado y enviado por ' + ETQ_CANAL[canal] + ': síguelo en Pedidos' : 'Pedido guardado en Pedidos como «Por enviar»');
    };
    if (prov) {
      acc.append(menuFlotante(btn, () => [
        ...enviarPedidoMenu(prov, lineasPedido(), crearPedido, true),
        'sep',
        { texto: 'Solo guardar (enviar después)', titulo: 'Queda en Pedidos como «Por enviar»', fn: () => crearPedido(null) },
      ]));
    } else { btn.addEventListener('click', () => crearPedido(null)); btn.title = 'Sin proveedor no hay a quién enviarlo: queda en Pedidos como «Por enviar»'; acc.append(btn); }
    const pie = el('div', 'pc-pie'); pie.append(el('span', 'ayuda', 'Total estimado'), total);
    caja.append(pie); calcula(); c.append(caja);
  }
}

/**
 * Menú de envío de un pedido: WhatsApp, PDF, copiar el mensaje o correo, con lo que esté marcado en ese momento.
 * `hecho(canal)` se llama al mandarlo: en Por resurtir crea el pedido ya «Enviado» (`crear`), en Pedidos lo marca como enviado.
 */
function enviarPedidoMenu(prov, lineas, hecho, crear) {
  const sucNom = (inv.sucursales.find((x) => String(x.id) === String(inv.sucursal)) || {}).nombre || '';
  const empresa = ($('menu-negocio') && $('menu-negocio').textContent.trim()) || 'Mi negocio';
  const hay = lineas.length > 0;
  const fin = (canal) => { if (hecho) hecho(canal); };
  const texto = () => {
    const f = new Date(Date.now() + (prov.dias_entrega || 0) * 86400000).toLocaleDateString('es-MX', { day: 'numeric', month: 'long' });
    return `Hola${prov.contacto ? ' ' + prov.contacto : ''}, buen día. Pedido de ${empresa}${sucNom ? ' · ' + sucNom : ''}:\n` +
      lineas.map((l) => `• ${l.i.nombre} — ${num(l.cantidad)} ${UNIDAD_TXT[l.i.unidad] || l.i.unidad}`).join('\n') +
      `\n¿Me confirmas disponibilidad y hora de entrega${prov.dias_entrega ? ' (para el ' + f + ')' : ''}? Gracias.`;
  };
  const aviso = () => { avisar('Marca al menos un insumo con cantidad para enviar el pedido.', true); };
  const telefono = () => {
    const d = String(prov.telefono || '').replace(/\D/g, '');
    return d.length === 10 ? '52' + d : d;   // 10 dígitos = México
  };
  return [
    { texto: crear ? 'Crear y enviar por WhatsApp' : 'Enviar por WhatsApp', titulo: 'Abre WhatsApp con el mensaje ya escrito', fn: () => {
      if (!hay) return aviso();
      const t = telefono();
      if (!t) avisar('Este proveedor no tiene teléfono guardado: elige el contacto en WhatsApp (o agrégalo en Proveedores).', true);
      window.open(`https://wa.me/${t}?text=${encodeURIComponent(texto())}`, '_blank', 'noopener');
      fin('whatsapp');
    } },
    { texto: crear ? 'Crear y descargar PDF' : 'Descargar PDF', titulo: 'Pedido con las cantidades, para adjuntarlo donde quieras', fn: () => {
      if (!hay) return aviso();
      const a = el('a'); a.href = API + `admin/inventario/pedido-pdf.php?proveedor=${prov.id}&sucursal=${encodeURIComponent(inv.sucursal)}&items=` + lineas.map((l) => `${l.i.id}:${l.cantidad}`).join(','); a.download = '';
      document.body.append(a); a.click(); a.remove();
      fin('pdf');
    } },
    { texto: crear ? 'Crear y enviar por correo' : 'Enviar por correo', fn: () => {
      if (!hay) return aviso();
      if (!prov.correo) { avisar('Este proveedor no tiene correo guardado: agrégalo en Proveedores.', true); return; }
      fin('correo');
      location.href = `mailto:${prov.correo}?subject=${encodeURIComponent('Pedido ' + empresa + (sucNom ? ' · ' + sucNom : ''))}&body=${encodeURIComponent(texto())}`;
    } },
    { texto: crear ? 'Crear y copiar mensaje' : 'Copiar mensaje', titulo: 'Para pegarlo donde tú quieras (llamada, otra app…)', fn: async () => { if (!hay) return aviso(); try { await navigator.clipboard.writeText(texto()); avisar('Mensaje copiado'); fin('otro'); } catch { avisar('No se pudo copiar: usa WhatsApp o el PDF.', true); } } },
  ];
}

/** Formulario de una compra nueva (insumos, cantidades, presentación, costo y caducidad; flete, descuento e IVA). */
function formCompra(d) {
  const f = el('div', 'ins-form cm-form');
  const prov = selectorProveedor(d, '');
  const ref = entrada('text', '', { maxLength: 60, placeholder: 'Folio o nota del proveedor' });
  const rec = entrada('checkbox', ''); rec.checked = true;
  const th = el('div', 'inv-linea cm-th'); for (const t of ['Insumo', 'Cantidad', 'Presentación', 'Costo', 'Caduca', '']) th.append(el('span', '', t));
  const lineas = el('div', 'inv-lineas');
  const agregarLinea = () => {
    const ins = selector(d.insumos.map((i) => [i.id, i.nombre + ' (' + UNIDAD_TXT[i.unidad] + ')']), d.insumos[0]?.id);
    const cant = entrada('number', '', { min: 0, step: '0.001', placeholder: '0' });
    const cos = entrada('number', '', { min: 0, step: '0.01', placeholder: '$' });
    const pres = el('select');
    const cad = entrada('date', '', { title: 'Fecha de caducidad (opcional)' }); cad.setAttribute('aria-label', 'Fecha de caducidad');
    const sel = () => d.insumos.find((x) => String(x.id) === ins.value);
    const opciones = () => {
      const i = sel(); pres.replaceChildren(); if (!i) return [];
      const o = [{ v: 'u:' + i.unidad, t: UNIDAD_TXT[i.unidad], k: 1, costoK: 1 }];
      for (const u of Object.keys(U_FACTOR)) { const k = uConv(u, i.unidad); if (u !== i.unidad && Number.isFinite(k)) o.push({ v: 'u:' + u, t: UNIDAD_TXT[u], k, costoK: k }); }
      for (const pr of i.presentaciones || []) o.push({ v: 'p:' + pr.id, t: pr.nombre + (pr.marca ? ' ' + pr.marca : '') + ' (' + (presTexto(JSON.parse(pr.detalle || 'null') || { n: pr.factor, u: i.unidad })) + ')', k: pr.factor, costoK: pr.factor, precio: pr.precio, id: pr.id });
      for (const x of o) pres.append(new Option(x.t, x.v));
      return o;
    };
    let ops = opciones();
    const cur = () => ops.find((x) => x.v === pres.value) || ops[0];
    const poner = () => { const i = sel(); const o = cur(); if (!i || !o) return; cos.value = o.precio > 0 ? o.precio : (i.costo ? r6(i.costo * o.costoK) : ''); cos.placeholder = '$'; };
    ins.addEventListener('change', () => { ops = opciones(); poner(); });
    pres.addEventListener('change', poner);
    poner();
    const fila = el('div', 'inv-linea'); fila.append(ins, cant, pres, cos, cad, boton('✕', () => fila.remove()));
    fila._v = () => { const o = cur(); const k = o ? o.k : 1; return { insumo_id: ins.value, cantidad: cant.value === '' ? '' : r6(Number(cant.value) * k), costo: cos.value === '' ? '' : r6(Number(cos.value) / k), caduca: cad.value || '', presentacion_id: o && o.id ? o.id : '' }; };
    fila._poner = (insumoId, presId) => { ins.value = String(insumoId); ops = opciones(); if (presId) pres.value = 'p:' + presId; poner(); cant.focus(); };
    lineas.append(fila);
  };
  const flete = entrada('number', '', { min: 0, step: '0.01', placeholder: '$ 0' });
  const desc = entrada('number', '', { min: 0, step: '0.01', placeholder: '$ 0' });
  const iva = entrada('number', '', { min: 0, max: 100, step: 'any', placeholder: 'Ej. 16' });
  const cx = (t, tip, nodo) => { const l = el('label', 'ins-c'); const h = el('span', 'ins-cab'); h.append(t, tipInv(tip)); l.append(h, nodo); return l; };
  const sku = entrada('search', '', { placeholder: 'Escanea o escribe un SKU para agregar la línea' });
  sku.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return; e.preventDefault();
    const q = sku.value.trim().toLowerCase(); if (!q) return;
    let hit = null;
    for (const i of d.insumos) { for (const pr of i.presentaciones || []) if ((pr.sku || '').toLowerCase() === q) hit = { i, pr }; if (!hit && (i.sku || '').toLowerCase() === q) hit = { i, pr: null }; }
    if (!hit) { invError('No hay ningún insumo o presentación con el SKU «' + sku.value.trim() + '».'); return; }
    invError(''); agregarLinea(); lineas.lastChild._poner(hit.i.id, hit.pr && hit.pr.id); sku.value = '';
    if (hit.pr && hit.pr.proveedor_id && !prov.value) prov.querySelector('select').value = String(hit.pr.proveedor_id);
  });
  const fila1 = el('div', 'ins-fila'); const c1 = el('label', 'ins-c', 'Proveedor'); c1.append(prov); const c2 = el('label', 'ins-c', 'Folio o nota'); c2.append(ref); fila1.append(c1, c2);
  const pie = el('div', 'ins-fila'); pie.append(cx('Flete', 'Lo que pagaste por traerlo. Se reparte entre las líneas para que el costo real de cada insumo lo incluya.', flete), cx('Descuento', 'Descuento total de la compra. Baja el costo real de las líneas.', desc), cx('IVA %', 'Si los precios ya incluyen IVA acreditable, escribe el porcentaje: el costo real del insumo se calcula sin IVA.', iva));
  const ya = el('label', 'pc-ya'); ya.append(rec, document.createTextNode(' Ya llegó (sumar al inventario ahora) '), tipInv('Si lo desmarcas, la compra queda en Pedidos como «Por enviar» y la recibes después con «Recibir».'));
  f.append(fila1, sku, th, lineas, boton('＋ Insumo', () => { agregarLinea(); }, 'chico'), pie, ya);
  if (d.insumos.length) agregarLinea(); else f.append(el('p', 'ayuda', 'Primero agrega insumos en Insumos.'));
  f.guardar = async () => {
    const items = [...lineas.children].map((x) => x._v()).filter((x) => x.cantidad !== '');
    if (!items.length) { invError('Agrega cantidades a la compra.'); return; }
    let provId; try { provId = await prov.resolver(); } catch (err) { invError(err.message); return; }
    invEnviar({ accion: 'compra', sucursal_id: inv.sucursal, proveedor_id: provId, referencia: ref.value, recibir: rec.checked, flete: flete.value, descuento: desc.value, iva_pct: iva.value, items }, 'Compra registrada');
  };
  return f;
}

/** «Compras»: lista a la izquierda (pendientes, recibidas, canceladas) y el detalle o la compra nueva a la derecha. */
function tabCompras(c, d) {
  const S = inv.comp || (inv.comp = { sel: null, nuevo: false, q: '', f: 'todos', ab: { pedida: true, enviada: true, confirmada: true } }); S.sucio = false;
  const insNom = new Map(d.insumos.map((i) => [i.id, i]));
  if (S.sel !== null && !d.compras.some((x) => x.id === S.sel)) S.sel = null;
  if (S.sel === null && !S.nuevo) { const p = d.compras.find((x) => COMPRA_ABIERTA.includes(x.estado)) || d.compras[0]; if (p) S.sel = p.id; else S.nuevo = true; }
  // Periodo (por fecha de creación): semanas empiezan en lunes
  S.per = S.per || 'todo';
  const rangoPeriodo = (k) => {
    const h = new Date(); h.setHours(0, 0, 0, 0);
    const dia = (dt, n) => { const r = new Date(dt); r.setDate(r.getDate() + n); return r; };
    const lun = dia(h, -((h.getDay() + 6) % 7));
    const mes = (m) => [new Date(h.getFullYear(), m, 1), new Date(h.getFullYear(), m + 1, 1)];
    const q0 = Math.floor(h.getMonth() / 3) * 3;
    return { hoy: [h, dia(h, 1)], semana: [lun, dia(lun, 7)], semanaant: [dia(lun, -7), lun], mes: mes(h.getMonth()), mesant: mes(h.getMonth() - 1), trim: [new Date(h.getFullYear(), q0, 1), new Date(h.getFullYear(), q0 + 3, 1)] }[k] || null;
  };
  const enPeriodo = (x) => { const r = rangoPeriodo(S.per); if (!r) return true; const t = new Date(x.fecha).getTime(); return t >= r[0].getTime() && t < r[1].getTime(); };
  const filtroPeriodo = {
    titulo: 'Periodo', etiqueta: 'Periodo', def: 'todo',
    opciones: [['todo', 'Todo el tiempo'], ['hoy', 'Hoy'], ['semana', 'Esta semana'], ['semanaant', 'Semana pasada'], ['mes', 'Este mes'], ['mesant', 'Mes pasado'], ['trim', 'Este trimestre']],
    valor: () => S.per, poner: (v) => { S.per = v; lista.pintar(); },
  };
  const irA = async (fn) => { if (S.sucio && !(await confirmar('Tienes una compra sin guardar. ¿Descartarla?', { si: 'Descartar', peligro: true }))) return; S.sucio = false; fn(); };
  const lista = listaMaestra({
    S, placeholder: 'Buscar…', titBusca: 'Busca por proveedor o folio', filtroExtra: [invFiltroSucursal(), filtroPeriodo],
    grupos: () => ['pedida', 'enviada', 'confirmada', 'recibida', 'cancelada'].map((k) => ({ k, nombre: { pedida: 'Por enviar', enviada: 'Enviados', confirmada: 'Confirmados', recibida: 'Recibidos', cancelada: 'Cancelados' }[k], items: d.compras.filter((x) => x.estado === k && enPeriodo(x)) })).filter((g) => g.items.length || g.k === 'pedida'),
    busqueda: (x) => `${x.proveedor || ''} ${x.referencia || ''}`,
    fila: (x) => ({ n: fechaCorta(x.fecha) + ' · ' + (x.proveedor || 'Sin proveedor'), c: dinero.format(x.total) + (x.estado === 'confirmada' && x.llegada_estimada ? ' · llega ' + fechaCorta(x.llegada_estimada + 'T12:00') : '') }),
    sel: (x) => S.sel === x.id && !S.nuevo,
    elegir: (x) => irA(() => { S.sel = x.id; S.nuevo = false; lista.pintar(); pintaEditor(); }),
    vacio: 'Aún no hay compras. Crea la primera con «＋ Compra».', vacioGrupo: 'Nada por enviar.',
    nuevo: { texto: '＋ Compra', tit: 'Registrar una compra', fn: () => irA(() => { S.nuevo = true; S.sel = null; lista.pintar(); pintaEditor(); }) },
  });
  const ed = el('div', 'ins-der'); const der = el('div', 'ins-der-col'); der.append(el('div', 'ins-barra'), ed);
  function pintaEditor() {
    ed.replaceChildren(); S.sucio = false;
    if (S.nuevo) {
      const form = formCompra(d);
      const cab = cabEditor({ titulo: 'Nueva compra', descartar: () => irA(() => { S.nuevo = false; if (d.compras.length) S.sel = d.compras[0].id; lista.pintar(); pintaEditor(); }), guardar: () => form.guardar(), txtGuardar: 'Guardar compra' });
      const marcar = () => { S.sucio = true; cab.marcar(true); };
      form.addEventListener('input', marcar); form.addEventListener('change', marcar);
      ed.append(cab, form); return;
    }
    const x = d.compras.find((k) => k.id === S.sel);
    if (!x) { ed.append(el('p', 'ayuda ins-vacio', 'Elige una compra de la lista o crea una con «＋ Compra».')); return; }
    const abierta = COMPRA_ABIERTA.includes(x.estado);
    const cab = cabEditor({
      titulo: (x.proveedor || 'Sin proveedor') + ' · ' + fechaCorta(x.fecha),
      extra: el('span', 'cm-est cm-' + x.estado, ETQ_COMPRA[x.estado]),
      menu: abierta ? [{ texto: 'Cancelar pedido', fn: async () => { if (await confirmar('¿Cancelar este pedido? No suma nada al inventario.', { si: 'Cancelar pedido', peligro: true })) invEnviar({ accion: 'compra_cancelar', id: x.id }, 'Pedido cancelado'); } }] : null,
    });
    ed.append(cab);
    // Lo que sigue según el estado: enviar → confirmar → recibir
    const prov = x.proveedor_id ? d.proveedores.find((p) => p.id === x.proveedor_id) : null;
    const lineasDe = () => x.items.map((l) => ({ i: insNom.get(l.insumo_id) || { id: l.insumo_id, nombre: 'Insumo #' + l.insumo_id, unidad: '' }, cantidad: l.cantidad }));
    const marcarEnviado = (canal) => invEnviar({ accion: 'compra_enviar', id: x.id, canal: canal || 'otro' }, 'Pedido marcado como enviado por ' + ETQ_CANAL[canal || 'otro']);
    const recibir = (txt) => boton(txt, () => invEnviar({ accion: 'compra_recibir', id: x.id }, 'Pedido recibido: sumado al inventario'), 'principal chico');
    const acc = el('div', 'cm-acc');
    if (x.estado === 'pedida' || x.estado === 'enviada') {
      const b = boton((x.estado === 'pedida' ? 'Enviar' : 'Reenviar') + ' ▾', () => {}, (x.estado === 'pedida' ? 'principal ' : '') + 'chico');
      if (prov) acc.append(menuFlotante(b, () => enviarPedidoMenu(prov, lineasDe(), marcarEnviado, false)));
      else { b.disabled = true; b.title = 'Este pedido no tiene proveedor'; acc.append(b); }
    }
    if (x.estado === 'pedida') acc.append(boton('Ya lo envié', () => marcarEnviado('otro'), 'chico'));
    if (x.estado === 'enviada' || x.estado === 'pedida') {
      const fe = entrada('date', '', { title: 'Cuándo te dijo el proveedor que llega (opcional)' }); fe.setAttribute('aria-label', 'Fecha de llegada'); fe.className = 'cm-llegada';
      const bc = boton('Marcar confirmado', () => invEnviar({ accion: 'compra_confirmar', id: x.id, llegada_estimada: fe.value }, 'Pedido confirmado por el proveedor'), 'chico' + (x.estado === 'enviada' ? ' principal' : ''));
      acc.append(el('span', 'cm-llegada-et', 'Llega el'), fe, bc);
    }
    if (abierta) acc.append(recibir(x.estado === 'confirmada' ? 'Recibir' : 'Ya llegó'));
    if (acc.childNodes.length) ed.append(acc);
    const canalTxt = x.canal ? 'enviado por ' + ETQ_CANAL[x.canal] : '';
    const info = el('p', 'ayuda', [x.referencia ? 'Folio: ' + x.referencia : '', canalTxt, x.llegada_estimada && x.estado !== 'recibida' ? 'llega el ' + fechaCorta(x.llegada_estimada + 'T12:00') : '', x.recibida ? 'Recibido el ' + new Date(x.recibida).toLocaleDateString('es-MX') : '', x.nota || ''].filter(Boolean).join(' · ') || 'Sin folio.');
    ed.append(info);
    const sub = x.items.reduce((a, l) => a + l.cantidad * l.costo, 0);
    ed.append(tabla(['Insumo', 'Cantidad', 'Costo', 'Caduca', 'Importe'], x.items.map((l) => { const i = insNom.get(l.insumo_id); const u = i ? ' ' + UNIDAD_TXT[i.unidad] : ''; return [i ? i.nombre : 'Insumo #' + l.insumo_id, num(l.cantidad) + u, dinero.format(l.costo) + (u ? '/' + u.trim() : ''), l.caduca ? new Date(l.caduca + 'T12:00').toLocaleDateString('es-MX', { day: 'numeric', month: 'short' }) : '—', dinero.format(l.cantidad * l.costo)]; })));
    const t = el('div', 'cm-tot');
    if (x.flete || x.descuento || x.iva_pct) t.append(el('span', 'ayuda', ['Subtotal ' + dinero.format(sub), x.flete ? 'Flete ' + dinero.format(x.flete) : '', x.descuento ? 'Descuento −' + dinero.format(x.descuento) : '', x.iva_pct ? 'IVA incluido ' + x.iva_pct + ' %' : ''].filter(Boolean).join(' · ')));
    t.append(el('span', 'ayuda', 'Total'), el('b', '', dinero.format(x.total)));
    ed.append(t);
    // Bitácora: cada paso con su hora (los pedidos anteriores a este seguimiento solo traen lo que se sabe)
    const hora = (f) => new Date(f).toLocaleString('es-MX', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const TXT_EV = { creada: () => 'Creado', enviada: (e) => 'Enviado' + (e.detalle ? ' por ' + (ETQ_CANAL[e.detalle] || e.detalle) : ''), confirmada: (e) => 'Confirmado por el proveedor' + (e.detalle ? ' · llega el ' + fechaCorta(e.detalle + 'T12:00') : ''), recibida: () => 'Recibido: sumado al inventario', cancelada: () => 'Cancelado' };
    const evs = x.eventos.length ? x.eventos : [{ tipo: 'creada', fecha: x.fecha }, ...(x.recibida ? [{ tipo: 'recibida', fecha: x.recibida }] : [])];
    const bit = el('div', 'cm-bit'); bit.append(el('div', 'cm-bit-tit', 'Bitácora'));
    for (const e of evs) { const f = el('div', 'cm-bit-fila'); f.append(el('span', 'cm-bit-hora', hora(e.fecha)), el('span', '', (TXT_EV[e.tipo] || (() => e.tipo))(e))); bit.append(f); }
    if (abierta) bit.append(el('div', 'cm-bit-fila ayuda', x.estado === 'pedida' ? 'Falta enviarlo al proveedor…' : x.estado === 'enviada' ? 'Esperando confirmación del proveedor…' : 'Esperando que llegue…'));
    ed.append(bit);
  }
  const raiz = el('div', 'ins-cols'); raiz.append(lista.el, der); c.append(raiz);
  lista.pintar(); pintaEditor();
}

function tabMermas(c, d) {
  const motivos = d.motivos_merma;
  const ins = d.insumos.filter((i) => !i.deshabilitado).map((i) => ({ id: i.id, nombre: i.nombre, categoria: i.categoria || 'Otros', unidad: i.unidad, existencia: Number(i.existencia), costo: Number(i.costo) }));
  const sec = el('div', 'sec'); const cab = el('div', 'sec-cab'); const tt = el('div'); tt.append(el('div', 'sec-tit', 'Registrar merma'), el('div', 'sec-sub', 'Elige el insumo y anota cuánto se perdió y por qué.')); cab.append(tt);
  const cu = el('div', 'sec-cuerpo');
  cu.append(window.MermasUI.crear({ insumos: ins, motivos, registrar: async (x) => { const r = await invEnviar({ accion: 'merma', sucursal_id: inv.sucursal, insumo_id: x.insumo_id, cantidad: x.cantidad, motivo: x.motivo, nota: x.nota }, 'Merma registrada'); if (!r) throw new Error($('inv-error').textContent || 'No se pudo registrar.'); } }));
  sec.append(cab, cu); c.append(sec);
  const s2 = el('div', 'sec'); const c2 = el('div', 'sec-cab'); const t2 = el('div'); t2.append(el('div', 'sec-tit', 'Mermas de los últimos 30 días')); c2.append(t2);
  const b2 = el('div', 'sec-cuerpo');
  b2.append(d.resumen.mermas_por_motivo.length ? tabla(['Motivo', 'Veces', 'Valor'], d.resumen.mermas_por_motivo.map((m) => [m.nombre, String(m.veces), dinero.format(m.valor)])) : el('p', 'ayuda', 'Sin mermas registradas.'));
  s2.append(c2, b2); c.append(s2);
  const dif = el('details', 'inv-nuevo'); dif.append(el('summary', '', 'Diferencias de conteo: lo real contra el sistema (30 días)'));
  dif.addEventListener('toggle', async () => {
    if (!dif.open || dif.dataset.listo) return; dif.dataset.listo = '1';
    try {
      const r = await pedir(API + 'admin/inventario/diferencias.php?sucursal=' + inv.sucursal + '&dias=30');
      dif.append(r.diferencias.length ? tabla(['Insumo', 'Diferencia', 'Valor', 'Frente a lo vendido', 'Motivo'], r.diferencias.map((x) => [x.insumo, (x.diferencia > 0 ? '+' : '') + num(x.diferencia) + ' ' + UNIDAD_TXT[x.unidad], dinero.format(x.valor), x.pct === null ? '—' : (x.pct > 0 ? '+' : '') + x.pct + ' %', x.motivos.join(', ') || '—'])) : el('p', 'ayuda', 'Sin diferencias de conteo en este periodo.'));
      if (r.diferencias.length) dif.append(el('p', 'ayuda', 'Total: ' + dinero.format(r.valor_total) + '. Una diferencia constante frente a lo vendido suele indicar porciones más grandes que la receta.'));
    } catch (err) { dif.append(el('p', 'ayuda', err.message)); }
  });
  c.append(dif);
  if (d.puede_editar_catalogo && inv.sucursales.length > 1) {
    const t = el('details', 'inv-nuevo'); t.append(el('summary', '', 'Traspasar a otra sucursal'));
    const ti = selector(d.insumos.map((i) => [i.id, i.nombre]), d.insumos[0]?.id);
    const hacia = selector(inv.sucursales.filter((s) => String(s.id) !== String(inv.sucursal)).map((s) => [s.id, s.nombre]), '');
    const tc = entrada('number', '', { min: 0, step: '0.001' });
    t.append(campo('Insumo', ti), campo('Cantidad', tc), campo('Hacia', hacia), boton('Traspasar', () => invEnviar({ accion: 'traspaso', desde: inv.sucursal, hacia: hacia.value, insumo_id: ti.value, cantidad: tc.value }, 'Traspaso hecho'), 'btn principal'));
    c.append(t);
  }
}

function formProveedor(p) {
  const nombre = entrada('text', p?.nombre, { maxLength: 80 }); const con = entrada('text', p?.contacto, { maxLength: 80 });
  const tel = entrada('tel', p?.telefono, { maxLength: 30 }); const cor = entrada('email', p?.correo, { maxLength: 150 });
  const dias = entrada('number', p?.dias_entrega ?? 0, { min: 0, max: 60 }); const mc = entrada('number', p?.minimo_compra ?? 0, { min: 0, step: '0.01' });
  const notas = entrada('text', p?.notas, { maxLength: 255 });
  const f = el('div', 'inv-form');
  f.append(campo('Nombre', nombre), campo('Contacto', con), campo('Teléfono', tel), campo('Correo', cor), campo('Días de entrega', dias), campo('Compra mínima ($)', mc), campo('Notas', notas));
  const fila = el('div', 'acciones-dialogo');
  fila.append(boton(p ? 'Guardar' : 'Agregar proveedor', () => invEnviar({ accion: p ? 'proveedor_editar' : 'proveedor_crear', id: p?.id, nombre: nombre.value, contacto: con.value, telefono: tel.value, correo: cor.value, dias_entrega: dias.value, minimo_compra: mc.value, notas: notas.value }, 'Proveedor guardado'), 'btn principal'));
  if (p) fila.append(boton('Archivar', async () => { if (await confirmar('¿Archivar a ' + p.nombre + '?')) invEnviar({ accion: 'proveedor_archivar', id: p.id }, 'Proveedor archivado'); }));
  f.append(fila);
  return f;
}
/** «Proveedores»: lista a la izquierda; a la derecha sus datos y lo que te vende (último precio y cambio). */
function tabProveedores(c, d) {
  const dueno = d.puede_editar_catalogo;
  const S = inv.provs || (inv.provs = { sel: null, nuevo: false, q: '', f: 'todos', ab: {} }); S.sucio = false;
  if (S.sel !== null && !d.proveedores.some((p) => p.id === S.sel)) S.sel = null;
  if (S.sel === null && !S.nuevo && d.proveedores.length) S.sel = d.proveedores[0].id;
  if (!d.proveedores.length && dueno) S.nuevo = true;
  const insNom = new Map(d.insumos.map((i) => [i.id, i]));
  const irA = async (fn) => { if (S.sucio && !(await confirmar('Tienes cambios sin guardar en este proveedor. ¿Descartarlos?', { si: 'Descartar', peligro: true }))) return; S.sucio = false; fn(); };
  const nIns = (id) => d.insumos.filter((i) => Number(i.proveedor_id) === id).length;
  const lista = listaMaestra({
    S, placeholder: 'Buscar…', titBusca: 'Busca por nombre o contacto',
    grupos: () => [{ k: null, nombre: '', items: d.proveedores }],
    busqueda: (p) => `${p.nombre} ${p.contacto || ''}`,
    fila: (p) => ({ n: p.nombre, c: nIns(p.id) ? nIns(p.id) + ' insumo' + (nIns(p.id) === 1 ? '' : 's') : '' }),
    sel: (p) => S.sel === p.id && !S.nuevo,
    elegir: (p) => irA(() => { S.sel = p.id; S.nuevo = false; lista.pintar(); pintaEditor(); }),
    vacio: 'Aún no hay proveedores.',
    nuevo: dueno ? { texto: '＋ Proveedor', tit: 'Agregar un proveedor', fn: () => irA(() => { S.nuevo = true; S.sel = null; lista.pintar(); pintaEditor(); }) } : null,
  });
  const ed = el('div', 'ins-der'); const der = el('div', 'ins-der-col'); der.append(el('div', 'ins-barra'), ed);
  function pintaEditor() {
    ed.replaceChildren(); S.sucio = false;
    const p = S.nuevo ? null : d.proveedores.find((x) => x.id === S.sel);
    if (!S.nuevo && !p) { ed.append(el('p', 'ayuda ins-vacio', 'Elige un proveedor de la lista' + (dueno ? ' o agrega uno con «＋ Proveedor».' : '.'))); return; }
    if (!dueno) { ed.append(el('strong', 'ins-ed-tit', p.nombre), el('p', 'ayuda', 'Solo el administrador de la empresa edita proveedores.')); }
    const nombre = entrada('text', p?.nombre, { maxLength: 80 }); const con = entrada('text', p?.contacto, { maxLength: 80 });
    const tel = entrada('tel', p?.telefono, { maxLength: 30 }); const cor = entrada('email', p?.correo, { maxLength: 150 });
    const dias = entrada('number', p?.dias_entrega ?? 0, { min: 0, max: 60 }); const mc = entrada('number', p?.minimo_compra ?? 0, { min: 0, step: '0.01' });
    const notas = entrada('text', p?.notas, { maxLength: 255 });
    const cc = (t, nodo, tip) => { const l = el('label', 'ins-c'); if (tip) { const h = el('span', 'ins-cab'); h.append(t + ' ', tipInv(tip)); l.append(h, nodo); } else l.append(t, nodo); return l; };
    const f = el('div', 'ins-form');
    const f1 = el('div', 'ins-fila'); f1.append(cc('Nombre', nombre), cc('Contacto', con));
    const f2 = el('div', 'ins-fila'); f2.append(cc('Teléfono', tel), cc('Correo', cor));
    const f3 = el('div', 'ins-fila'); f3.append(cc('Entrega (días)', dias, 'Cuántos días tarda en llegar un pedido. 0 = el mismo día.'), cc('Compra mínima ($)', mc, 'Lo mínimo que acepta venderte por pedido. «Por comprar» te avisa si te falta para alcanzarlo. 0 = sin mínimo.'));
    f.append(f1, f2, f3, cc('Notas', notas));
    if (!dueno) { for (const e of f.querySelectorAll('input')) e.disabled = true; }
    const guardar = () => invEnviar({ accion: p ? 'proveedor_editar' : 'proveedor_crear', id: p?.id, nombre: nombre.value, contacto: con.value, telefono: tel.value, correo: cor.value, dias_entrega: dias.value, minimo_compra: mc.value, notas: notas.value }, p ? 'Proveedor guardado' : 'Proveedor agregado');
    if (dueno) {
      const cab = cabEditor({ titulo: p ? p.nombre : 'Nuevo proveedor', menu: p ? [{ texto: 'Archivar', fn: async () => { if (await confirmar('¿Archivar a ' + p.nombre + '?')) invEnviar({ accion: 'proveedor_archivar', id: p.id }, 'Proveedor archivado'); } }] : null, descartar: () => irA(() => { S.nuevo = false; lista.pintar(); pintaEditor(); }), guardar, txtGuardar: p ? 'Guardar' : 'Agregar' });
      const marcar = () => { S.sucio = true; cab.marcar(true); };
      f.addEventListener('input', marcar); f.addEventListener('change', marcar);
      ed.append(cab);
    }
    ed.append(f);
    if (p) {
      const g = (d.proveedor_gasto || []).find((x) => x.proveedor_id === p.id);
      ed.append(el('p', 'cm-sec', 'Lo que te vende'));
      const filas = (d.proveedor_precios || []).filter((x) => x.proveedor_id === p.id).map((x) => {
        const i = insNom.get(x.insumo_id); const u = i ? '/' + UNIDAD_TXT[i.unidad] : '';
        const cambio = x.anterior && x.anterior > 0 ? (x.ultimo - x.anterior) / x.anterior * 100 : null;
        const cel = el('span', cambio === null || Math.abs(cambio) < 0.05 ? '' : cambio > 0 ? 'cm-sube' : 'cm-baja', cambio === null ? '—' : Math.abs(cambio) < 0.05 ? '=' : (cambio > 0 ? '▲ ' : '▼ ') + Math.abs(cambio).toFixed(1) + ' %');
        return [i ? i.nombre : 'Insumo #' + x.insumo_id, dinero.format(x.ultimo) + u, cel, fechaCorta(x.fecha)];
      });
      ed.append(filas.length ? tabla(['Insumo', 'Último precio', 'Cambio', 'Última compra'], filas) : el('p', 'ayuda', 'Aún no le has registrado compras recibidas. Cuando lo hagas, aquí verás cuánto te cobra cada insumo y si sube o baja.'));
      if (g) ed.append(el('p', 'ayuda', `Compras recibidas: ${g.compras} · Gastado en 30 días: ${dinero.format(g.gastado_30d)}`));
    }
  }
  const raiz = el('div', 'ins-cols'); raiz.append(lista.el, der); c.append(raiz);
  lista.pintar(); pintaEditor();
}

/* Preparados (bases y salsas): misma estructura que Insumos (categorías a la izquierda, editor a la derecha). Los que llevan existencia propia se producen desde aquí y se venden descontando de lo ya preparado. */
async function tabPreparados(c, d) {
  let r;
  try { r = await pedir(API + 'admin/produccion.php?sucursal=' + inv.sucursal); } catch (err) { c.append(el('p', 'ayuda', err.message)); return; }
  const m = (n, u) => num(n) + ' ' + UNIDAD_TXT[u];
  const dueno = d.puede_editar_catalogo;
  const S = inv.prep || (inv.prep = { sel: null, nuevo: null, q: '', f: 'todos', ab: {}, cats: [] }); S.sucio = false;
  const pp = new Map(r.preparados.map((p) => [p.id, p]));
  const todos = (d.catalogo || d.insumos).filter((i) => i.preparacion).map((i) => ({ ...i, prod: pp.get(i.id) || null }));
  if (S.sel !== null && !todos.some((i) => i.id === S.sel)) S.sel = null;
  const cats = [...d.categorias.filter((k) => k !== 'Otros'), 'Otros'];
  const catDe = (i) => (i.categoria && cats.includes(i.categoria) ? i.categoria : 'Otros');
  const FILTROS = [['todos', 'Todos'], ['prod', 'Con existencia propia'], ['sinrec', 'Sin receta']];
  const irA = async (fn) => {
    if (S.sucio && !(await confirmar('Tienes cambios sin guardar en este preparado. ¿Descartarlos?', { si: 'Descartar', peligro: true }))) return;
    S.sucio = false; fn();
  };
  const nuevoEn = (cat) => irA(() => { S.nuevo = { cat }; S.sel = null; S.ab[cat] = true; lista.pintar(); pintaEditor(); });
  const lista = listaMaestra({
    S, placeholder: 'Buscar…', titBusca: 'Busca por nombre o categoría', filtroExtra: invFiltroSucursal(),
    filtros: FILTROS, pasa: (i, f) => (f === 'prod' ? !!(i.prod && i.prod.con_existencia) : f === 'sinrec' ? !(i.prod && i.prod.tiene_receta) : true),
    grupos: () => {
      const mapa = new Map();
      for (const i of todos) { const k = catDe(i); if (!mapa.has(k)) mapa.set(k, []); mapa.get(k).push(i); }
      for (const k of S.cats) if (!mapa.has(k)) mapa.set(k, []);
      return cats.filter((k) => mapa.has(k)).map((k) => ({ k, nombre: k, items: mapa.get(k), acc: [{ txt: '＋', tit: 'Nuevo preparado en esta categoría', fn: () => nuevoEn(k) }] }));
    },
    busqueda: (i) => `${i.nombre} ${catDe(i)}`,
    fila: (i) => ({ n: i.nombre, c: !(i.prod && i.prod.tiene_receta) ? el('span', 'ins-pill aviso', 'Sin receta') : (i.prod.con_existencia ? m(i.prod.existencia, i.unidad) : ''), off: !!i.deshabilitado }),
    sel: (i) => S.sel === i.id && !S.nuevo,
    elegir: (i) => irA(() => { S.sel = i.id; S.nuevo = null; lista.pintar(); pintaEditor(); }),
    vacio: 'Aún no hay preparados. Crea el primero con «＋ Preparado».', vacioGrupo: 'Sin preparados. Usa ＋ para crear el primero.',
    nuevo: dueno || !d.puede_editar_catalogo ? { texto: '＋ Preparado', tit: 'Crear un preparado (salsa, base, marinado…)', fn: () => nuevoEn('Otros') } : null,
  });
  const barra = el('div', 'ins-barra');
  if (dueno) barra.append(boton('＋ Categoría', async () => {
    const n = await rcPedirNombre('Nueva categoría de preparados (ej. Salsas, Aguas)', '');
    if (!n) return;
    S.cats.push(n); S.ab[n] = true;
    invEnviar({ accion: 'categoria_crear', nombre: n }, 'Categoría agregada');
  }, 'principal chico'));
  const ed = el('div', 'ins-der'); const der = el('div', 'ins-der-col'); der.append(barra, ed);

  function pintaEditor() {
    ed.replaceChildren(); S.sucio = false;
    const i = S.nuevo ? null : todos.find((x) => x.id === S.sel);
    if (!S.nuevo && !i) { ed.append(el('p', 'ayuda ins-vacio', 'Elige un preparado de la lista para editarlo, o crea uno con «＋ Preparado».' + (todos.length ? '' : ' Un preparado se hace con otros insumos (salsa macha, base de horchata…): aquí lo creas y su receta la armas en Recetas.'))); return; }
    if (i && !i.propio) { ed.append(el('strong', 'ins-ed-tit', i.nombre), el('p', 'ayuda', 'Este preparado es general o de otra sucursal: solo lo edita el administrador de la empresa o su sucursal.')); if (i.prod) ed.append(bloqueProduccion(i, null)); return; }
    const form = formInsumo(i, { externo: true, preparado: true, categoria: S.nuevo ? S.nuevo.cat : undefined, alGuardar: (id, cat) => { S.sucio = false; S.sel = id; S.nuevo = null; if (cat) S.ab[cat] = true; } });
    const cab = cabEditor({
      titulo: i ? i.nombre : 'Nuevo preparado',
      menu: i ? [{ texto: 'Archivar', fn: form.archivar }] : null,
      descartar: () => irA(() => { if (S.nuevo) { S.nuevo = null; lista.pintar(); } pintaEditor(); }),
      guardar: () => form.guardar(), txtGuardar: i ? 'Guardar' : 'Agregar',
    });
    const marcar = () => { S.sucio = true; cab.marcar(true); };
    form.addEventListener('input', marcar); form.addEventListener('change', marcar);
    ed.append(cab, form);
    if (i && i.prod && form.filaRend) form.filaRend.append(bloqueProduccion(i, form));
    if (!i) setTimeout(() => { const f = form.querySelector('input[type=text]'); if (f) f.focus(); }, 0);
  }
  function bloqueProduccion(i, form) {
    const p = i.prod;
    const caja = el('span', 'ins-prod-fila-i'); 
    const sw = el('label', 'switch'); const ck = document.createElement('input'); ck.type = 'checkbox'; ck.checked = p.con_existencia; ck.disabled = !r.gestion || !form;   // sin formulario (preparado ajeno) solo se ve
    sw.append(ck, el('span', 'slider'));
    ck.addEventListener('change', () => { if (form) form.existenciaPend = ck.checked; });   // se aplica con el «Guardar» del preparado; el cambio del formulario lo marca como pendiente
    const fila = el('span', 'ins-prod-fila-i'); fila.append(sw, el('span', '', 'Tenerlo en existencia'), tipInv('Apagado: cada venta de un platillo con este preparado descuenta sus ingredientes en ese momento. Encendido: lo preparas por tandas con «Producir», queda guardado en tu inventario y los platillos descuentan de ahí.'));
    caja.append(fila);
    if (p.con_existencia) {
      const info = el('span', 'ayuda', `Hay ${m(p.existencia, p.unidad)}`);
      caja.title = `Hay ${m(p.existencia, p.unidad)}. ` + 'Costo: ' + (p.costo ? dinero.format(p.costo) + ' / ' + UNIDAD_TXT[p.unidad] : '—') + (p.producido || p.comprado ? '. Costo ponderado de todo lo que entró. ' + [p.producido && 'Producido ' + dinero.format(p.producido.costo), p.comprado && 'Comprado ' + dinero.format(p.comprado.costo), p.ultima != null && 'Última tanda ' + dinero.format(p.ultima)].filter(Boolean).join(' · ') : '');
      caja.append(boton('Producir', () => dialogoProducir(r, p), 'principal chico'));
    }
    return caja;
  }

  const raiz = el('div', 'ins-cols'); raiz.append(lista.el, der);
  c.append(raiz);
  if (r.historial.length) {
    c.append(el('h3', '', 'Producido hoy'));
    c.append(tabla(['Hora', 'Preparado', 'Cantidad', 'Quién'], r.historial.map((h) => [new Date(h.creado_en).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' }), h.nombre, m(h.cantidad, h.unidad), h.quien || '—'])));
  }
  lista.pintar(); pintaEditor();
}
/** Producir una tanda: pide cuánto salió y muestra la cuenta (qué se gasta y cuánto cuesta) antes de confirmar. */
function dialogoProducir(r, p) {
  const w = $('inv-editor') || el('div', 'inv-editor'); 
  const cant = entrada('number', p.rendimiento || '', { min: 0, step: '0.001' });
  const cad = entrada('date', '', {}); const nota = entrada('text', '', { maxLength: 255, placeholder: 'Opcional' });
  const cuenta = el('div', 'inv-cuenta');
  const pintar = async () => {
    cuenta.replaceChildren();
    if (!(Number(cant.value) > 0)) return;
    try {
      const x = (await pedir(API + 'admin/produccion.php?sucursal=' + inv.sucursal + '&insumo=' + p.id + '&cantidad=' + encodeURIComponent(cant.value))).plan;
      cuenta.append(tabla(['Se gasta', 'Cantidad', 'Hay', 'Costo'], x.gastos.map((g) => [g.nombre + (g.falta ? ' ⚠' : ''), num(g.cantidad) + ' ' + UNIDAD_TXT[g.unidad], g.basico ? '—' : num(g.existencia), dinero.format(g.cantidad * g.costo)])));
      cuenta.append(el('p', 'ayuda', `Costo de la tanda ${dinero.format(x.costo_total)} · ${dinero.format(x.costo_unit)} por ${UNIDAD_TXT[x.unidad]}${x.gastos.some((g) => g.falta) ? ' · ⚠ falta existencia de algún ingrediente (se registra igual; revisa tus compras).' : ''}`));
    } catch (err) { cuenta.append(el('p', 'ayuda', err.message)); }
  };
  cant.addEventListener('input', () => { clearTimeout(cant._t); cant._t = setTimeout(pintar, 300); });
  const f = el('div', 'inv-form');
  f.append(campo('Cuánto salió (' + UNIDAD_TXT[p.unidad] + ')', cant), campo('Caduca', cad), campo('Nota', nota), cuenta,
    boton('Registrar producción', () => invEnviar({ accion: 'producir', sucursal_id: inv.sucursal, insumo_id: p.id, cantidad: cant.value, caduca: cad.value, nota: nota.value }, 'Producción registrada', 'admin/produccion.php')));
  w.replaceChildren(el('h3', '', 'Producir ' + p.nombre), f); w.hidden = false;
  if (!w.isConnected) $('inv-contenido').append(w);
  w.scrollIntoView({ behavior: 'smooth' }); pintar();
}

async function tabMovimientos(c) {
  const r = await pedir(API + 'admin/inventario/movimientos.php?sucursal=' + inv.sucursal);
  const T = { compra: 'Compra', merma: 'Merma', conteo: 'Conteo', ajuste: 'Ajuste', traspaso_entra: 'Traspaso (entra)', traspaso_sale: 'Traspaso (sale)', consumo: 'Consumo', produccion: 'Producción' };
  c.append(r.movimientos.length ? tabla(['Fecha', 'Insumo', 'Tipo', 'Cantidad', 'Detalle', 'Quién'], r.movimientos.map((m) => [new Date(m.fecha).toLocaleString('es-MX'), m.insumo, T[m.tipo] || m.tipo, (m.cantidad > 0 ? '+' : '') + num(m.cantidad) + ' ' + UNIDAD_TXT[m.unidad], m.motivo_texto || m.nota || '', m.usuario || ''])) : el('p', 'ayuda', 'Sin movimientos todavía.'));
}

/** Filtro «Sucursal» para el embudo de las listas de Inventario (una sola sucursal a la vez). null si la empresa solo tiene una. */
function invFiltroSucursal() {
  if (inv.sucursales.length < 2) return null;
  const pr = String((inv.sucursales.find((x) => x.principal) || inv.sucursales[0]).id);
  return {
    titulo: 'Sucursal', etiqueta: 'Sucursal', siempre: true, def: pr,
    opciones: inv.sucursales.map((x) => [String(x.id), x.nombre + (x.principal ? ' (principal)' : '')]),
    valor: () => String(inv.trabajo),
    poner: (v) => { inv.trabajo = String(v); aplicarAlcance(); cargarInventario().catch((x) => invError(x.message)); },
  };
}
/** Qué pantallas ven varias sucursales a la vez (columnas por sucursal): Existencias y Por caducar. El resto trabaja con UNA. */
const VISTA_MULTIPLE = ['existencias', 'caducidad'];
/** Decide qué sucursales carga la pantalla actual: todas en Existencias/Por caducar; una sola (la de trabajo) en lo que registra algo. */
function aplicarAlcance() {
  const ids = inv.sucursales.map((s) => String(s.id));
  if (!ids.includes(String(inv.trabajo))) inv.trabajo = String((inv.sucursales.find((x) => x.principal) || inv.sucursales[0])?.id ?? '');
  const multi = inv.sucursales.length > 1 && VISTA_MULTIPLE.includes(inv.tab) && !inv.corrTemporal;
  inv.sucs = multi ? ids : [String(inv.trabajo)];
  inv.sucursal = String(inv.trabajo);
}
/** Pantallas con su propio embudo (lista a la izquierda): ahí «Sucursal» va dentro del filtro. Proveedores es de toda la empresa: sin sucursal. */
const CON_EMBUDO = ['insumos', 'preparados', 'compras'];
/** «Sucursal» para las pantallas sin lista (Por resurtir, Mermas, Movimientos): un botón compacto «Sucursal: Centro ▾» a la derecha de las pestañas. */
function pintarSelectorSucursales() {
  $('inv-suc-fila').hidden = true;
  const der = document.querySelector('#inv-tabs .inv-acc-der-g'); if (!der) return;
  let caja = $('inv-suc-caja');
  if (!caja) { caja = el('span', 'inv-suc-caja'); caja.id = 'inv-suc-caja'; der.prepend(caja); }
  caja.replaceChildren();
  const fx = invFiltroSucursal();
  caja.hidden = !fx || VISTA_MULTIPLE.includes(inv.tab) || CON_EMBUDO.includes(inv.tab) || inv.tab === 'proveedores' || !!inv.corrTemporal;
  if (caja.hidden) return;
  const nombre = fx.opciones.find((x) => x[0] === fx.valor())[1];
  const b = boton('Sucursal: ' + nombre + ' ▾', () => {}, 'chico inv-suc-btn'); b.title = 'Cambiar de sucursal'; b.setAttribute('aria-label', 'Cambiar de sucursal');
  caja.append(menuFlotante(b, () => [{ cabecera: 'Sucursal' }, ...fx.opciones.map(([v, t]) => ({ texto: t, sangria: true, marcado: fx.valor() === v, fn: () => fx.poner(v) }))]));
}
/** Las pantallas que registran algo (compras, mermas, movimientos, producción) trabajan con una sola sucursal. */
const SOLO_UNA = ['porcomprar', 'compras', 'mermas', 'movimientos', 'preparados'];

async function abrirInventario(pagina = 'existencias') {
  inv.pagina = pagina;
  inv.tab = INV_PAGINAS[pagina].tabs[0];
  abrirPagina(dlgInventario, INV_PAGINAS[pagina].boton);
  invError('');
  try {
    if (!inv.sucursales.length) inv.sucursales = (await pedir(API + 'admin/sucursales.php')).sucursales.filter((s) => s.activa);
    inv.corrTemporal = false;
    aplicarAlcance();
    await cargarInventario();
  } catch (err) { invError(err.message); }
}
for (const [k, p] of Object.entries(INV_PAGINAS)) $(p.boton).addEventListener('click', () => abrirInventario(k));
$('inv-cerrar').addEventListener('click', () => dlgInventario.close());
/* «Importar ▾» y «Corregir existencia» juntos, a la derecha de las pestañas */
(() => {
  const corr = $('inv-corregir'); if (!corr || $('inv-importar-caja')) return;
  const caja = el('span', 'inv-acc-der'); caja.id = 'inv-importar-caja'; caja.hidden = true;
  caja.append(menuFlotante(boton('Importar ▾', () => {}, 'chico'), () => [
    { texto: 'Descargar plantilla', fn: () => descargarExistencias(false), titulo: 'Excel con los insumos de una sucursal, listo para llenar la cantidad' },
    { texto: 'Subir Excel', fn: abrirImportarExistencias },
    'sep',
    { texto: 'Exportar a Excel', fn: () => descargarExistencias(true), titulo: 'Descarga las existencias actuales de una sucursal para editarlas y volver a subirlas' },
  ]));
  corr.style.marginLeft = '.5rem';
  const der = el('span', 'inv-acc-der-g'); corr.before(der); der.append(caja, corr);
  der.style.cssText = 'margin-left:auto;display:inline-flex;align-items:center;gap:.5rem';
})();
function empezarCorreccion() { invError(''); inv.corr = { vals: new Map(), solo: false, desglose: false, motivo: 'conteo' }; pintarInventario(); }
$('inv-corregir').addEventListener('click', () => {
  if (inv.sucursales.length < 2) { empezarCorreccion(); return; }
  // Corregir existencia es de UNA sucursal: se pregunta en cuál (la de trabajo viene elegida) y al terminar se vuelve a ver todas
  pedirSucursal('Corregir existencia', 'Elige la sucursal en la que vas a corregir la existencia.', 'Continuar').then(async (id) => {
    if (!id) return;
    inv.trabajo = id; inv.corrTemporal = true; aplicarAlcance();
    try { await cargarInventario(); empezarCorreccion(); } catch (x) { invError(x.message); }
  });
});
/** Descargar la plantilla (o exportar las existencias actuales): siempre de UNA sucursal, así que se pregunta cuál (fija para gerente / una sola sucursal). */
async function descargarExistencias(conDatos) {
  try { if (!inv.sucursales.length) inv.sucursales = (await pedir(API + 'admin/sucursales.php')).sucursales.filter((x) => x.activa); } catch (e) { avisar(e.message, true); return; }
  const ir = (id, modo) => { const a = el('a'); a.href = API + `admin/existencias-plantilla.php?sucursal=${encodeURIComponent(id)}` + (conDatos ? '&datos=1' : `&modo=${modo}`); a.download = ''; document.body.append(a); a.click(); a.remove(); };
  if (inv.sucursales.length < 2) { ir(inv.sucursales[0]?.id ?? '', 'conteo'); return; }
  const r = await pedirSucursal(conDatos ? 'Exportar existencias' : 'Descargar plantilla', 'Las existencias son de una sola sucursal. Elige de cuál.', 'Descargar', !conDatos);
  if (r) ir(conDatos ? r : r.id, conDatos ? 'conteo' : r.modo);
}
/** Ventanita para elegir UNA sucursal (obligatoria). Devuelve su id o null si se cancela. */
function pedirSucursal(titulo, texto, si, conModo = false) {
  return new Promise((resolver) => {
    const d = el('dialog', 'dlg-confirmar'); const caja = el('div', 'formulario dialogo'); d.append(caja);
    const sel = selector([['', 'Elige la sucursal…'], ...inv.sucursales.map((s) => [s.id, s.nombre + (s.principal ? ' (principal)' : '')])], '');
    const err = el('p', 'msg-error'); err.setAttribute('role', 'alert');
    let valor = null;
    const modos = el('select'); for (const [v, t] of [['conteo', 'Conteo (la cantidad reemplaza la existencia)'], ['entrada', 'Entrada (la cantidad se suma)']]) modos.append(new Option(t, v));
    const ok = boton(si, () => { if (!sel.value) { err.textContent = 'Elige una sucursal para continuar.'; return; } valor = conModo ? { id: sel.value, modo: modos.value } : sel.value; d.close(); }, 'btn principal');
    sel.addEventListener('change', () => { err.textContent = ''; });
    const f = el('div', 'acciones-dialogo'); f.append(boton('Cancelar', () => d.close(), 'btn'), ok);
    caja.append(el('h3', '', titulo), el('p', 'ayuda', texto), campo('Sucursal', sel), ...(conModo ? [campo('Para', modos)] : []), err, f);
    d.addEventListener('close', () => { d.remove(); resolver(valor); });
    document.body.append(d); d.showModal();
  });
}
$('inv-tabs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-tab]'); if (!b) return;
  inv.tab = b.dataset.tab;
  const antes = inv.sucs.join(',');
  aplicarAlcance();
  if (inv.datos) { if (inv.sucs.join(',') !== antes) cargarInventario().catch((x) => invError(x.message)); else pintarInventario(); }
});

/* Por caducar: lotes vencidos (se dan de baja como merma con confirmación) y los que caducan pronto, con los platillos que los usan */
async function tabCaducidad(c) {
  c.append(el('p', 'ayuda', 'Por usar primero: lotes vencidos o por caducar (estén abiertos o no). El inventario gasta primero lo que caduca antes.'));
  const global = inv.sucs.length > 1;
  let r;
  try { r = await pedir(API + 'admin/inventario/urgentes.php?' + 'sucursal=' + (inv.sucs.join(',') || inv.sucursal || '')); } catch (err) { invError(err.message); return; }
  if (!r.grupos.some((g) => g.lotes.length)) { c.append(el('p', 'ayuda', `Nada vencido ni por caducar en los próximos ${r.dias_aviso} días. 👍`)); return; }
  const fmt = (f) => new Date(f + 'T12:00:00').toLocaleDateString('es-MX', { day: 'numeric', month: 'short' });
  const txtDias = (n) => (n < 0 ? `Venció hace ${-n} día${n === -1 ? '' : 's'}` : n === 0 ? 'Caduca hoy' : `En ${n} día${n === 1 ? '' : 's'}`);
  for (const g of r.grupos) {
    if (global) { if (!g.lotes.length) continue; c.append(el('h3', '', g.sucursal)); }
    const vencidos = g.lotes.filter((l) => l.dias < 0), pronto = g.lotes.filter((l) => l.dias >= 0);
    const bloque = (titulo, lotes, conBaja) => {
      if (!lotes.length) return;
      if (!global || true) c.append(el(global ? 'h4' : 'h3', '', titulo));
      const marcas = [];
      const filas = lotes.map((l) => {
        const ch = el('input'); ch.type = 'checkbox'; ch.checked = false; marcas.push([ch, l.id]);
        const f = [l.insumo + (l.abierto ? ' · abierto' : ''), num(l.cantidad) + ' ' + UNIDAD_TXT[l.unidad], fmt(l.caduca), el('span', l.dias <= 1 ? 'inv-bajo' : '', txtDias(l.dias)), dinero.format(l.valor), l.platillos.length ? 'Úsalo en: ' + l.platillos.join(', ') : '—'];
        if (conBaja && !global) f.unshift(ch);
        return f;
      });
      const baja_ = conBaja && !global;
      c.append(tabla((baja_ ? [''] : []).concat(['Insumo', 'Cantidad', 'Caduca', 'Estado', 'Valor', 'Platillos que lo usan']), filas));
      if (baja_) {
        const todo = boton('Seleccionar todo', () => { const marcar = marcas.some(([ch]) => !ch.checked); for (const [ch] of marcas) ch.checked = marcar; });
        const baja = boton('Dar de baja como merma', async () => {
          const ids = marcas.filter(([ch]) => ch.checked).map(([, id]) => id);
          if (!ids.length) { invError('Marca los lotes que ya se tiraron.'); return; }
          if (!(await confirmar(`¿Dar de baja ${ids.length} lote${ids.length === 1 ? '' : 's'} vencido${ids.length === 1 ? '' : 's'} como merma «Caducó»?`, { si: 'Dar de baja', peligro: true }))) return;
          await invEnviar({ accion: 'vencidos_confirmar', sucursal_id: inv.sucursal, lotes: ids }, 'Lotes dados de baja');
        }, 'btn peligro');
        const fila = el('div', 'acciones-dialogo'); fila.append(todo, baja); c.append(fila);
      }
    };
    bloque('Vencidos', vencidos, true);
    bloque(`Caducan en los próximos ${r.dias_aviso} días`, pronto, false);
  }
}
