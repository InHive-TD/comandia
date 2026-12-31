/**
 * Panel de administración: login, productos (con foto, código, porción,
 * parrilla y extras), categorías, extras y parrillas.
 * Usa las funciones de js/comun.js (el, pedir, enviarJson, dinero, fijarCsrf).
 */

const API = '../api/';
const RUTA_FOTOS = '../uploads/';

let productos = [];
let sucursalesCarta = [];   // solo el dueño: sucursales para elegir de cuál ver/editar la carta
let filtroCarta = '';       // '' = todas · 'general' = solo la carta general · '<id>' = platillos propios de esa sucursal

/** Los platillos que se muestran según la carta elegida (el dueño ve todo o la de una sucursal; el gerente ya recibe solo lo suyo). */
function vistaProductos() {
  if (esGerente || filtroCarta === '') return productos;
  if (filtroCarta === 'general') return productos.filter((p) => p.sucursal_id === null);
  return productos.filter((p) => p.sucursal_id === Number(filtroCarta));
}
let categorias = [];
let estaciones = [];
let extras = [];
let gruposExtras = [];            // secciones de extras (Quitar, Aparte, Solo...) en el orden elegido
let gruposExtrasInfo = [];    // [{nombre, sucursal_id, propio}]: de quién es cada sección

const $ = (id) => document.getElementById(id);

/* ------------------------------------------------------------------ */
/*  Utilidades de pantalla                                             */
/* ------------------------------------------------------------------ */

function mostrar(vista) {
  for (const id of ['vista-login', 'vista-aviso', 'vista-panel']) {
    $(id).hidden = id !== vista;
  }
  $('btn-salir').hidden = vista === 'vista-login';
  document.body.classList.toggle('en-panel', vista === 'vista-panel');   // en el panel, la barra lateral reemplaza al encabezado
}

let temporizadorAviso;
function avisar(texto, esError = false) {
  const toast = $('toast');
  toast.textContent = texto;
  toast.className = 'toast' + (esError ? ' error' : '');
  toast.hidden = false;
  clearTimeout(temporizadorAviso);
  temporizadorAviso = setTimeout(() => { toast.hidden = true; }, 3500);
}

function mostrarAviso(titulo, texto) {
  $('aviso-titulo').textContent = titulo;
  $('aviso-texto').textContent = texto;
  mostrar('vista-aviso');
}

/* ------------------------------------------------------------------ */
/*  Sesión                                                             */
/* ------------------------------------------------------------------ */

async function iniciar() {
  try {
    const s = await pedir(API + 'sesion.php');
    fijarCsrf(s.csrf);
    if (s.autenticado) {
      await entrar(s.usuario);
    } else {
      mostrar('vista-login');
    }
  } catch (err) {
    mostrarAviso('No se pudo iniciar', err.message);
  }
}

let esGerente = false;   // el gerente ve solo su sucursal y no toca lo de toda la empresa

async function entrar(usuario) {
  $('quien').textContent = usuario.nombre;
  if (usuario.rol !== 'admin' && usuario.rol !== 'gerente') {
    if (irAMiPantalla(usuario.rol)) return;   // va solo a su pantalla (Cocina, Caja…)
    mostrarAviso('Sin permiso', 'Tu usuario no puede administrar el catálogo. Entra con una cuenta de administrador o de gerente.');
    return;
  }
  esGerente = usuario.rol === 'gerente';
  pintarUsuario(usuario);
  for (const id of ['btn-categorias', 'btn-parrillas', 'btn-carga-completa']) { const b = $(id); if (b) b.hidden = esGerente; }
  { const ap = $('em-apariencia'); if (ap) ap.hidden = esGerente; }   // el gerente ve los datos fiscales, pero no la apariencia de la empresa
  document.querySelector('.menu-desp[data-grupo="reparto"]').hidden = esGerente;   // el reparto se activa para toda la empresa: es del dueño
  $('btn-sucursales').firstChild.textContent = esGerente ? 'Mi sucursal' : 'Sucursales';
  document.querySelector('.menu-desp[data-grupo="sucursales"] .nav-sum').textContent = esGerente ? 'Mi sucursal y mesas' : 'Sucursales y mesas';
  $('btn-sucursales').dataset.titulo = esGerente ? 'Mi sucursal y mesas' : 'Sucursales y mesas';
  mostrar('vista-panel');
  if (typeof iniciarInventario === 'function') await iniciarInventario();
  if (typeof iniciarRecetas === 'function') iniciarRecetas();
  await cargarCatalogo();
  // Entra a la sección de la dirección (#usuarios…) si es válida y permitida; si no, al Inicio (reportes)
  const pedida = RUTAS[seccionDeLaDireccion()] && $(RUTAS[seccionDeLaDireccion()]);
  (pedida && !pedida.hidden ? pedida : $('btn-reportes')).click();
}

/** Barra lateral: usuario abajo (iniciales, nombre y rol) y, arriba a la derecha, la sucursal con la que se trabaja. */
let perfil = { nombre: '', rol: '', foto: null, iniciales: '?' };

/** Pone la foto (o las iniciales) en los tres avatares: menú lateral, barra del celular y ventana de perfil. */
function pintarAvatares() {
  for (const id of ['usuario-ini', 'usuario-ini-movil', 'perfil-avatar']) {
    const a = $(id);
    if (perfil.foto) { a.style.backgroundImage = `url("${RUTA_FOTOS + encodeURIComponent(perfil.foto)}")`; a.textContent = ''; a.classList.add('con-foto'); }
    else { a.style.backgroundImage = ''; a.textContent = perfil.iniciales; a.classList.remove('con-foto'); }
  }
  $('perfil-quitar').hidden = !perfil.foto;
}

function pintarUsuario(usuario) {
  const partes = String(usuario.nombre || '').trim().split(/\s+/).filter(Boolean);
  perfil.iniciales = ((partes[0] || '?')[0] + (partes.length > 1 ? partes[partes.length - 1][0] : '')).toUpperCase();
  perfil.nombre = String(usuario.nombre || '').trim();
  perfil.rol = usuario.rol === 'gerente' ? 'Gerente de sucursal' : 'Administrador';
  perfil.foto = usuario.foto || null;
  // Arriba el puesto (Administrador) y abajo el nombre de la persona
  $('usuario-nombre').textContent = perfil.rol;
  $('usuario-rol').textContent = perfil.nombre;
  $('usuario-rol').hidden = perfil.nombre.toLowerCase() === perfil.rol.toLowerCase();
  $('perfil-rol').textContent = perfil.rol;
  $('perfil-nombre').textContent = perfil.nombre;
  pintarAvatares();
  const chip = $('chip-sucursal');
  chip.hidden = true;
  pedir(API + 'sesion.php').then((s) => {
    if (s.usuario && s.usuario.foto !== undefined && s.usuario.foto !== perfil.foto) { perfil.foto = s.usuario.foto; pintarAvatares(); }
    if (s.negocio) $('menu-negocio').textContent = s.negocio.nombre;
    const propia = usuario.rol === 'gerente' && (s.sucursales || []).find((x) => x.id === s.sucursal);
    chip.textContent = propia ? propia.nombre : (s.sucursales && s.sucursales.length > 1 ? 'Todas las sucursales' : ((s.sucursales || [])[0] || {}).nombre || '');
    chip.hidden = !chip.textContent;
    pintarSelectorVista(chip, s.vista);
  }).catch(() => { /* la barra funciona igual sin el nombre de la sucursal */ });
}

/**
 * Selector de sucursal del encabezado (solo el administrador general con más de una sucursal): «Todas las sucursales» o ver TODO el panel
 * como el gerente de una sucursal. La elección se guarda en la pestaña y recarga la pantalla para que todo se cargue con esa vista.
 */
function pintarSelectorVista(chip, vista) {
  const aviso = $('vista-franja');
  aviso.hidden = true; chip.classList.remove('chip-sel', 'chip-vista'); chip.replaceChildren(chip.textContent);
  chip.onclick = null; chip.removeAttribute('role'); chip.removeAttribute('tabindex'); document.getElementById('vista-menu')?.remove();
  if (!vista || !vista.puede_cambiar) { if (vistaSucursal()) vistaPoner(0); return; }
  const actual = vista.sucursales.find((x) => x.id === vista.actual) || null;
  if (!actual && vistaSucursal()) vistaPoner(0);   // la sucursal elegida ya no existe o está apagada
  chip.textContent = actual ? actual.nombre : 'Todas las sucursales';
  chip.append(el('span', 'chip-flecha', '▾'));
  chip.classList.add('chip-sel'); chip.classList.toggle('chip-vista', !!actual); chip.hidden = false;
  chip.setAttribute('role', 'button'); chip.tabIndex = 0; chip.setAttribute('aria-haspopup', 'true');
  if (actual) { $('vista-txt').textContent = `Estás viendo todo el panel como gerente de ${actual.nombre}: solo ves y cambias lo de esa sucursal.`; aviso.hidden = false; }
  const elegir = (id) => { vistaPoner(id); location.reload(); };
  $('vista-volver').onclick = () => elegir(0);
  const abrir = () => {
    const previo = document.getElementById('vista-menu'); if (previo) { previo.remove(); return; }
    const m = el('div', 'vista-menu'); m.id = 'vista-menu'; m.setAttribute('role', 'menu');
    const item = (id, titulo, sub, icono) => {
      const b = el('button', 'vista-op' + (id === vista.actual ? ' on' : '')); b.type = 'button'; b.setAttribute('role', 'menuitem');
      const t = el('span', 'vista-op-t'); t.append(el('b', '', titulo), el('small', '', sub));
      b.append(el('span', 'vista-op-i', icono), t, el('span', 'vista-op-ok', id === vista.actual ? '✓' : ''));
      b.addEventListener('click', () => { if (id === vista.actual) m.remove(); else elegir(id); });
      return b;
    };
    m.append(item(0, 'Todas las sucursales', 'Vista de administrador general', '▦'), el('div', 'vista-sep'));
    for (const x of vista.sucursales) m.append(item(x.id, x.nombre + (x.principal ? ' · principal' : ''), 'Verlo como su gerente', '⌖'));
    chip.after(m); m.style.left = chip.offsetLeft + 'px'; m.style.top = (chip.offsetTop + chip.offsetHeight + 6) + 'px';
    const cerrar = (e) => { if (!m.contains(e.target) && !chip.contains(e.target)) { m.remove(); document.removeEventListener('mousedown', cerrar, true); } };
    document.addEventListener('mousedown', cerrar, true);
  };
  chip.onclick = abrir;
  chip.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); abrir(); } };
}

/* Mi perfil: cualquier usuario cambia o quita su propia foto tocando su avatar */
const dlgPerfil = $('dlg-perfil');
function abrirPerfil() { $('perfil-error').textContent = ''; menuAbierto(false); dlgPerfil.showModal(); }
$('usuario-ini').addEventListener('click', abrirPerfil);
$('perfil-cerrar').addEventListener('click', () => dlgPerfil.close());
$('perfil-cambiar').addEventListener('click', () => $('perfil-archivo').click());
async function enviarPerfil(datos) {
  $('perfil-error').textContent = '';
  try {
    const r = await pedir(API + 'perfil/foto.php', { method: 'POST', body: datos });
    perfil.foto = r.foto;
    pintarAvatares();
    avisar(r.foto ? 'Foto actualizada' : 'Foto quitada');
  } catch (err) { $('perfil-error').textContent = err.message; }
}
$('perfil-archivo').addEventListener('change', async () => {
  const archivo = $('perfil-archivo').files[0];
  $('perfil-archivo').value = '';
  if (!archivo) return;
  const datos = new FormData();
  datos.append('accion', 'subir');
  datos.append('foto', archivo);
  $('perfil-cambiar').disabled = true;
  await enviarPerfil(datos);
  $('perfil-cambiar').disabled = false;
});
$('perfil-quitar').addEventListener('click', () => { const d = new FormData(); d.append('accion', 'quitar'); enviarPerfil(d); });

$('btn-salir-menu').addEventListener('click', () => $('btn-salir').click());

/* Menú lateral como capa deslizable en celular y tablet vertical */
function menuAbierto(abrir) {
  document.body.classList.toggle('menu-abierto', abrir);
  $('btn-menu').setAttribute('aria-expanded', String(abrir));
  $('btn-menu').setAttribute('aria-label', abrir ? 'Cerrar menú' : 'Abrir menú');
}
$('btn-menu').addEventListener('click', () => menuAbierto(!document.body.classList.contains('menu-abierto')));
$('menu-velo').addEventListener('click', () => menuAbierto(false));
$('usuario-ini-movil').addEventListener('click', () => menuAbierto(true));
document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') menuAbierto(false); });
document.querySelector('.menu-lateral').addEventListener('click', (ev) => { if (ev.target.closest('.nav-ico')) menuAbierto(false); });
window.matchMedia('(min-width: 901px)').addEventListener('change', (m) => { if (m.matches) menuAbierto(false); });

$('form-login').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const msg = $('login-msg');
  const boton = ev.target.querySelector('button[type="submit"]');
  msg.textContent = '';
  boton.disabled = true;
  try {
    const r = await enviarJson(API + 'login.php', {
      usuario: $('login-usuario').value.trim(),
      password: $('login-password').value,
    });
    $('login-password').value = '';
    fijarCsrf(r.csrf);
    await entrar(r.usuario);
  } catch (err) {
    msg.textContent = err.message;
  } finally {
    boton.disabled = false;
  }
});

$('btn-salir').addEventListener('click', async () => {
  try {
    await pedir(API + 'logout.php', { method: 'POST' });
  } catch { /* si falla, igual se vuelve a pedir la sesión */ }
  productos = [];
  categorias = [];
  estaciones = [];
  extras = [];
  await iniciar();
});

/* ------------------------------------------------------------------ */
/*  Catálogo                                                           */
/* ------------------------------------------------------------------ */

async function cargarCatalogo() {
  try {
    const r = await pedir(API + 'admin/productos.php');
    productos = r.productos;
    categorias = r.categorias;
    estaciones = r.estaciones;
    extras = r.extras;
    gruposExtras = r.grupos_extras || [];
    gruposExtrasInfo = r.grupos_extras_info || [];
    if (!esGerente) {
      try { sucursalesCarta = (await pedir(API + 'admin/sucursales.php')).sucursales.filter((x) => x.activa); } catch { /* sin selector */ }
      pintarFiltroCarta();
    }
    pintarLista();
  } catch (err) {
    if (err.estado === 401) { await iniciar(); return; }
    avisar(err.message, true);
  }
}

function pintarFiltroCarta() {
  const sel = $('filtro-carta');
  $('filtro-carta-caja').hidden = esGerente || sucursalesCarta.length < 2;
  sel.replaceChildren(new Option('Todas las cartas', ''), new Option('Carta general (la de toda la empresa)', 'general'));
  for (const s of sucursalesCarta) sel.append(new Option('Platillos propios de ' + s.nombre + (s.carta_propia ? ' · carta propia' : ''), String(s.id)));
  if (![...sel.options].some((o) => o.value === filtroCarta)) filtroCarta = '';
  sel.value = filtroCarta;
}
$('filtro-carta').addEventListener('change', () => { filtroCarta = $('filtro-carta').value; pintarLista(); });

/* ===== Platillos: lista por categoría (izquierda) + editor del platillo (derecha), como Inventario → Insumos ===== */
/* Qué categorías están abiertas: se recuerda en este navegador (solo es una comodidad visual). */
const CLAVE_ABIERTAS = `cmd_cats_abiertas_${slugActual()}`;
const categoriasAbiertas = new Set((() => { try { return JSON.parse(localStorage.getItem(CLAVE_ABIERTAS) || '[]'); } catch { return []; } })());
function yaGuardoAbiertas() { try { return localStorage.getItem(CLAVE_ABIERTAS) !== null; } catch { return true; } }
function guardarAbiertas() { try { localStorage.setItem(CLAVE_ABIERTAS, JSON.stringify([...categoriasAbiertas])); } catch { /* sin almacenamiento: no pasa nada */ } }

const mp = { q: '', f: 'todos', ab: {}, sel: null, nuevo: null, editando: false, montado: false };
const PLAT_FILTROS = [['todos', 'Todos'], ['agot', 'Agotados'], ['foto', 'Sin foto'], ['mod', 'Sin modificadores']];
const platPasa = (p, f) => (f === 'agot' ? !p.disponible : f === 'foto' ? !p.foto : f === 'mod' ? !(p.extras || []).length : true);
const platEditando = () => mp.editando && !$('vista-platillos').hidden;
const platSucio = () => platEditando() && prBase !== null && productoSnap() !== prBase;
let platLista = null, platEd = null, platCab = null;

/** Las categorías con sus platillos (los de categoría desconocida van al final en «Otros»). */
function platGrupos() {
  const vista = vistaProductos();
  const grupos = categorias.map((c) => ({ k: String(c.id), nombre: c.nombre, items: vista.filter((p) => p.categoria_id === c.id), cat: c }));
  const conocidas = new Set(categorias.map((c) => c.id));
  const otros = vista.filter((p) => !conocidas.has(p.categoria_id));
  if (otros.length) grupos.push({ k: 'otros', nombre: 'Otros', items: otros });
  return grupos;
}

async function platIrA(fn) {
  if (platSucio()) {
    const r = await decidirCambios('Tienes cambios sin guardar en este platillo.');
    if (r === null) return;
    if (r === 'guardar' && !(await PAG['dlg-producto'].guardar())) return;
  }
  fn();
}

function platMontar() {
  if (mp.montado) return;
  mp.montado = true;
  for (const k of categoriasAbiertas) mp.ab[k] = true;
  const raiz = $('lista'); raiz.className = 'ins-cols plat-cols';
  platLista = listaMaestra({
    S: mp, placeholder: 'Buscar…', titBusca: 'Busca por nombre o código',
    nuevo: { texto: '＋ Platillo', tit: 'Crear un platillo nuevo', fn: () => platIrA(() => abrirFormulario()) },
    filtros: PLAT_FILTROS, pasa: platPasa,
    grupos: () => platGrupos().map((g) => ({
      ...g,
      acc: g.k === 'otros' ? [] : [
        { txt: '✎', tit: 'Editar categorías', fn: () => $('btn-categorias').click() },
        { txt: '＋', tit: 'Nuevo platillo en ' + g.nombre, fn: () => platIrA(() => { mp.ab[g.k] = true; categoriasAbiertas.add(g.k); guardarAbiertas(); abrirFormulario(null, Number(g.k)); }) },
      ],
    })),
    busqueda: (p) => `${p.nombre} ${p.codigo || ''}`,
    fila: (p) => {
      const general = esGerente && !p.propio;
      const precio = general && p.precio_sucursal != null ? p.precio_sucursal : p.precio;
      return { n: p.nombre + (p.disponible ? '' : ' (agotado)'), c: dinero.format(precio), off: !p.disponible || (general && p.oculto) };
    },
    accFila: (p) => {
      if (esGerente && !p.propio) return [];
      const mismos = vistaProductos().filter((x) => x.categoria_id === p.categoria_id);
      const idx = mismos.findIndex((x) => x.id === p.id);
      return [{ txt: '▲', tit: 'Subir platillo', apagado: idx <= 0, fn: () => moverProducto(p, -1) }, { txt: '▼', tit: 'Bajar platillo', apagado: idx === mismos.length - 1, fn: () => moverProducto(p, 1) }];
    },
    sel: (p) => mp.sel === p.id,
    elegir: (p) => platIrA(() => { if (esGerente && !p.propio) { platCerrarForm(); mp.sel = p.id; mp.nuevo = null; mp.editando = false; platLista.pintar(); platPintarEditor(); } else abrirFormulario(p); }),
    vacio: 'Aún no hay platillos. Crea el primero con «＋ Platillo» o impórtalos desde Excel.',
    vacioGrupo: 'Sin platillos. Usa ＋ para crear el primero.',
    alCambiar: () => { categoriasAbiertas.clear(); for (const [k, v] of Object.entries(mp.ab)) if (v) categoriasAbiertas.add(k); guardarAbiertas(); },
  });
  // Barra de la derecha: carta (si hay varias), Categorías, Recetas e Importar ▾; los botones de siempre siguen ocultos y estos los accionan
  const barra = el('div', 'ins-barra');
  barra.append($('filtro-carta-caja'));
  const bRec = boton('Recetas', () => $('btn-recetas').click(), 'chico'); bRec.title = $('btn-recetas').title;
  const verRec = () => { bRec.hidden = $('btn-recetas').hidden; };
  verRec(); new MutationObserver(verRec).observe($('btn-recetas'), { attributes: true, attributeFilter: ['hidden'] });
  barra.append(bRec, menuFlotante(boton('Importar ▾', () => {}, 'chico'), () => [
    { texto: 'Platillos desde Excel', fn: () => $('btn-carga').click(), titulo: $('btn-carga').title },
    { texto: 'Solo fotos (ZIP)', fn: () => $('btn-fotos').click(), titulo: $('btn-fotos').title },
    { texto: 'Excel de recetas', href: $('btn-recetas-excel').href, oculto: $('btn-recetas-excel').hidden, titulo: $('btn-recetas-excel').title },
  ]), boton('＋ Categoría', () => { $('btn-categorias').click(); setTimeout(() => $('c-nueva').focus(), 60); }, 'principal chico'));
  platEd = el('div', 'ins-der');
  const der = el('div', 'ins-der-col'); der.append(barra, platEd);
  raiz.replaceChildren(platLista.el, der);
  platPintarEditor();
}

/** Saca el formulario del platillo del editor y lo guarda (oculto) para volver a usarlo. */
function platCerrarForm() {
  if (platCab) { const sw = document.querySelector('.bp-disponible'); if (sw) $('barra-producto').append(sw); }
  dlgProducto.append(formProducto); platCab = null;
  limpiarVistaPrevia();
  mp.editando = false; prBase = null;
  if (platRec) { platRec.el.remove(); platRec = null; }
}
let platRec = null;   // sección «Receta (opcional)» incrustada al final del formulario

function platPintarEditor() {
  if (!platEd) return;
  platCerrarForm();
  platEd.replaceChildren();
  const p = mp.nuevo ? null : productos.find((x) => x.id === mp.sel);
  if (!mp.nuevo && !p) { platEd.append(el('p', 'ayuda ins-vacio', 'Elige un platillo de la lista para editarlo, o crea uno con «＋ Platillo».')); acActualizar(); return; }
  if (p && esGerente && !p.propio) {   // carta general vista por el gerente: solo oculta el platillo o le cambia el precio en su sucursal
    platEd.append(cabEditor({ titulo: p.nombre }), el('p', 'ayuda', 'Es un platillo de la carta general: aquí solo lo ocultas o le pones otro precio en tu sucursal.'), controlesSucursal(p));
    return;
  }
  mp.editando = true;
  const titulo = p ? p.nombre : 'Nuevo platillo';
  const cab = cabEditor({
    titulo: $('dlg-titulo').textContent.startsWith('Nuevo platillo ·') ? $('dlg-titulo').textContent : titulo,
    extra: document.querySelector('.bp-disponible'),
    menu: p ? [{ texto: 'Eliminar', fn: () => $('f-eliminar').click() }] : null,
    descartar: () => platIrA(() => { if (mp.nuevo) { mp.nuevo = null; mp.sel = null; platLista.pintar(); platPintarEditor(); if (window.rcRegreso) rcRegresar(null); } else abrirFormulario(productos.find((x) => x.id === mp.sel)); }),
    guardar: () => $('f-guardar').click(), txtGuardar: p ? 'Guardar' : 'Agregar',
  });
  platCab = cab;
  platEd.append(cab, formProducto);
  if (!esGerente && typeof rcSeccion === 'function') {
    platRec = rcSeccion({ tab: 'platillos', id: p ? p.id : null, precio: () => Number(String($('f-precio').value).replace(',', '.')) || 0 });
    formProducto.append(platRec.el);
    $('f-precio').addEventListener('input', () => platRec && platRec.refrescar());
  }
  acActualizar();
  if (!p) setTimeout(() => $('f-nombre').focus(), 0);
}

function pintarLista() {
  platMontar();
  // Primera vez en este navegador: se abre solo la primera categoría para no mostrar todo cerrado
  const g0 = platGrupos().filter((g) => g.items.length);
  if (!yaGuardoAbiertas() && g0.length) { categoriasAbiertas.add(g0[0].k); guardarAbiertas(); mp.ab[g0[0].k] = true; }
  if (mp.sel !== null && !mp.nuevo && !productos.some((x) => x.id === mp.sel)) { mp.sel = null; if (!mp.nuevo) platPintarEditor(); }
  platLista.pintar();
}

/** Carta general, vista del gerente: ocultar el producto o ponerle otro precio solo en su sucursal. */
function controlesSucursal(p) {
  const caja = el('div', 'ajuste-sucursal');
  const etiquetaOculto = el('label', 'casilla');
  const oculto = document.createElement('input');
  oculto.type = 'checkbox';
  oculto.checked = !!p.oculto;
  etiquetaOculto.append(oculto, el('span', '', 'Ocultar en mi sucursal'));
  const precio = document.createElement('input');
  precio.type = 'text'; precio.inputMode = 'decimal';
  precio.placeholder = 'Precio general ' + dinero.format(p.precio);
  precio.setAttribute('aria-label', 'Precio en mi sucursal');
  precio.value = p.precio_sucursal != null ? Number(p.precio_sucursal).toFixed(2) : '';
  const guardar = el('button', 'btn', 'Guardar');
  guardar.type = 'button';
  guardar.addEventListener('click', async () => {
    const datos = new FormData();
    datos.append('accion', 'ajuste_sucursal');
    datos.append('id', String(p.id));
    datos.append('oculto', oculto.checked ? '1' : '0');
    datos.append('precio', precio.value.trim());
    guardar.disabled = true;
    try {
      const r = await pedir(API + 'admin/productos.php', { method: 'POST', body: datos });
      p.oculto = r.oculto;
      p.precio_sucursal = r.precio_sucursal;
      avisar('Guardado para tu sucursal');
      pintarLista();
    } catch (err) {
      guardar.disabled = false;
      avisar(err.message, true);
    }
  });
  caja.append(etiquetaOculto, precio, guardar);
  return caja;
}


/* ------------------------------------------------------------------ */
/*  Formulario de producto                                             */
/* ------------------------------------------------------------------ */

/** Reglas de cada sección de modificadores en este platillo: máximo de opciones y si es obligatorio elegir (botón ⚙ Ajustes de la sección). */
let fObl = new Set();      // secciones donde es obligatorio elegir al menos una opción
let fLim = {};             // sección → máximo de opciones (sin entrada = sin límite)
let fOblTodas = false;     // platillo antiguo con «cualquier opción»: al pintar se marcan todas sus secciones
function cargarReglas(obligatoria, grupos, limites) {
  fObl = new Set(String(grupos || '').split('|').filter(Boolean));
  fOblTodas = !!obligatoria && fObl.size === 0;
  fLim = {};
  for (const [g, n] of Object.entries(limites || {})) if (Number(n) >= 1) fLim[g] = Number(n);
  aplicarObligatoria();
}
/** Secciones de los modificadores que el platillo tiene marcados. */
function seccionesMarcadas() {
  const marcados = new Set(leerExtrasForm().marcados);
  return [...new Set(extras.filter((x) => marcados.has(x.id)).map((x) => x.grupo || 'Otros'))];
}
/** Si alguna sección es obligatoria, las opciones se abren siempre (la casilla «Pedir las opciones» queda marcada y fija). */
function aplicarObligatoria() {
  const hay = seccionesMarcadas().some((g) => fObl.has(g));
  if (hay) $('f-pedir').checked = true;
  $('f-pedir').disabled = hay;
}
function fraseReglas(max, ob) {
  if (!max && !ob) return 'Se pueden elegir los modificadores que quieran de esta sección, o ninguno.';
  if (!max) return 'Debe elegir al menos 1 modificador de esta sección, y puede elegir los que quiera.';
  if (!ob) return `Puede elegir hasta ${max} modificador${max === 1 ? '' : 'es'} de esta sección, o ninguno.`;
  if (max === 1) return 'Debe elegir exactamente 1 modificador de esta sección.';
  return `Debe elegir de 1 a ${max} modificadores de esta sección.`;
}
function textoBotonReglas(g) {
  const max = fLim[g] || 0, ob = fObl.has(g);
  if (!max && !ob) return '⚙ Ajustes ⌄';
  return '⚙ ' + [max ? `Máx. ${max}` : '', ob ? 'obligatorio' : ''].filter(Boolean).join(' · ') + ' ⌄';
}
function cerrarReglas() { document.querySelectorAll('.reglas-panel').forEach((x) => x.remove()); }
document.addEventListener('click', (ev) => { if (!ev.target.closest('.reglas-panel') && !ev.target.closest('.reglas-btn')) cerrarReglas(); });
function abrirReglas(g, cab, boton) {
  const ya = cab.querySelector('.reglas-panel');
  cerrarReglas();
  if (ya) return;
  const panel = el('div', 'reglas-panel');
  let max = fLim[g] || 0, ob = fObl.has(g);
  const titulo = el('p', 'reglas-titulo');
  const tip = el('span', 'tip', 'i'); tip.tabIndex = 0; tip.dataset.tip = 'Solo afecta a este platillo. Se aplica al levantar el pedido.';
  titulo.append(el('strong', '', `Ajustes de «${g}»`), tip);
  const pregunta = el('p', 'reglas-preg', 'Al levantar el pedido, ¿cuántos de esta sección se pueden elegir?');
  const opSin = el('button', 'reglas-seg'); opSin.type = 'button'; opSin.append(el('b', '', 'Los que quiera'), el('small', '', 'Sin límite'));
  const opLim = el('button', 'reglas-seg'); opLim.type = 'button'; opLim.append(el('b', '', 'Limitar'), el('small', '', 'Poner un máximo'));
  const seg = el('div', 'reglas-segs'); seg.append(opSin, opLim);
  const menos = el('button', 'reglas-paso', '−'); menos.type = 'button';
  const mas = el('button', 'reglas-paso', '+'); mas.type = 'button';
  const valor = el('b', 'reglas-n', '1');
  const lineaMax = el('div', 'reglas-max'); const paso = el('span', 'reglas-pasos'); paso.append(menos, valor, mas);
  lineaMax.append(el('span', '', 'Máximo de opciones'), paso);
  const sw = document.createElement('input'); sw.type = 'checkbox';
  const fOb = el('label', 'switch reglas-sw'); fOb.append(sw, el('span', 'slider', ''));
  const tOb = el('span', 'reglas-txt'); tOb.append(el('strong', '', 'Es obligatorio elegir'), el('small', '', 'No se puede agregar el platillo sin elegir al menos una'));
  fOb.append(tOb);
  const frase = el('p', 'reglas-frase');
  const pintar = () => {
    valor.textContent = String(max || 1); sw.checked = ob;
    opSin.classList.toggle('on', !max); opLim.classList.toggle('on', !!max);
    lineaMax.hidden = !max;
    menos.disabled = max <= 1; mas.disabled = max >= 20;
    frase.textContent = 'Así se pedirá: ' + fraseReglas(max, ob);
  };
  const guardar = () => {
    if (max) fLim[g] = max; else delete fLim[g];
    if (ob) fObl.add(g); else fObl.delete(g);
    boton.textContent = textoBotonReglas(g); boton.classList.toggle('on', !!max || ob);
    aplicarObligatoria(); pintar(); acActualizar();
  };
  opSin.addEventListener('click', (ev) => { ev.preventDefault(); max = 0; guardar(); });
  opLim.addEventListener('click', (ev) => { ev.preventDefault(); max = max || 1; guardar(); });
  menos.addEventListener('click', (ev) => { ev.preventDefault(); ev.stopPropagation(); if (max > 1) { max--; guardar(); } });
  mas.addEventListener('click', (ev) => { ev.preventDefault(); ev.stopPropagation(); if (max && max < 20) { max++; guardar(); } });
  sw.addEventListener('change', () => { ob = sw.checked; guardar(); });
  panel.append(titulo, pregunta, seg, lineaMax, el('hr', 'reglas-sep'), fOb, frase);
  pintar();
  cab.append(panel);
  cab.append(panel);
}

/** Casillas con los extras (los desactivados se muestran solo si el producto los tiene). */
let fGruposOrden = null;   // orden propio de los tipos en el platillo que se edita (null = el estándar de la pestaña Modificadores)

/** Lo marcado y los precios propios que hay ahora en el formulario (para volver a pintar sin perderlos). */
function leerExtrasForm() {
  const marcados = [...$('f-extras').querySelectorAll('input[type=checkbox]:checked')].map((c) => Number(c.value));
  const precios = {};
  for (const i of $('f-extras').querySelectorAll('input.precio-extra-prod')) if (!i.hidden && i.value.trim() !== '') precios[i.dataset.extra] = i.value.trim();
  return { marcados, precios };
}

/** Tipos de modificador que muestra el formulario, en el orden que se ve. */
const tiposEnFormulario = () => [...$('f-extras').querySelectorAll('.grupo-cab .grupo-titulo')].map((t) => t.textContent);

/** Ventanita para reordenar los tipos de modificador (de un platillo o de una categoría).
 *  leer(): tipos en el orden actual · aplicar(lista | null): guarda el nuevo orden (null = volver al de más arriba). */
function dialogoOrdenTipos({ titulo, tip, textoEstandar, leer, aplicar, quitar = null, vacio = '' }) {
  const d = document.createElement('dialog');
  d.className = 'dlg-confirmar';
  const cab = el('p', 'confirmar-texto', titulo + ' ');
  const info = el('span', 'tip', 'i'); info.dataset.tip = tip; info.tabIndex = 0;
  cab.append(info);
  const lista = el('div', 'ord-tipos');
  const pintar = () => {
    lista.replaceChildren();
    const orden = leer();
    if (!orden.length && vacio) lista.append(el('p', 'ayuda', vacio));
    orden.forEach((g, i) => {
      const fila = el('div', 'ord-tipo');
      const mover = async (dir) => {
        const nuevo = [...orden]; const j = i + dir;
        [nuevo[i], nuevo[j]] = [nuevo[j], nuevo[i]];
        await aplicar(nuevo);
        pintar();
      };
      const sube = el('button', 'btn chico', '↑'); sube.type = 'button'; sube.disabled = i === 0; sube.addEventListener('click', () => mover(-1));
      const baja = el('button', 'btn chico', '↓'); baja.type = 'button'; baja.disabled = i === orden.length - 1; baja.addEventListener('click', () => mover(1));
      fila.append(el('span', 'ord-nombre', g), sube, baja);
      if (quitar) {   // quitar este tipo de todos los platillos (con confirmación)
        const q = el('button', 'btn chico peligro', 'Quitar'); q.type = 'button'; q.title = 'Quitar este tipo de todos los platillos de la categoría';
        q.addEventListener('click', async () => { if (await quitar(g)) pintar(); });
        fila.append(q);
      }
      lista.append(fila);
    });
  };
  const botones = el('div', 'confirmar-botones');
  const estandar = el('button', 'btn', textoEstandar); estandar.type = 'button';
  estandar.addEventListener('click', async () => { await aplicar(null); pintar(); });
  const listo = el('button', 'btn principal', 'Listo'); listo.type = 'button';
  listo.addEventListener('click', () => d.close());
  botones.append(estandar, listo);
  d.append(cab, lista, botones);
  d.addEventListener('close', () => d.remove());
  document.body.append(d);
  pintar();
  d.showModal();
}

/** Orden propio de la categoría elegida en el formulario (vacío = el estándar). */
const ordenDeCategoria = (id) => ((categorias.find((c) => String(c.id) === String(id)) || {}).grupos_orden || []);

/** Reordenar los tipos de modificador solo en este platillo (se guarda al guardar el platillo). */
function abrirOrdenTipos() {
  dialogoOrdenTipos({
    titulo: 'Orden de los tipos de modificador en este platillo',
    tip: 'Por defecto este platillo usa el orden de su categoría y, si la categoría no tiene, el de la pestaña Modificadores. Aquí lo cambias solo para este platillo; «Usar el de la categoría» vuelve al de siempre.',
    textoEstandar: 'Usar el de la categoría',
    leer: tiposEnFormulario,
    aplicar: (nuevo) => { const { marcados, precios } = leerExtrasForm(); fGruposOrden = nuevo; pintarExtrasProducto(marcados, precios); acActualizar(); },
  });
}
$('f-ordenar-tipos').addEventListener('click', abrirOrdenTipos);
$('f-categoria').addEventListener('change', () => { const { marcados, precios } = leerExtrasForm(); pintarExtrasProducto(marcados, precios); });

/** Ventana «Agregar modificadores»: todos los modificadores por tipo; se marca un tipo completo o solo algunos. */
function dialogoAgregarMods() {
  const { marcados, precios } = leerExtrasForm();
  const sel = new Set(marcados);
  const visibles = extras.filter((x) => x.activo || sel.has(x.id));
  const porTipo = new Map(gruposExtras.map((g) => [g, []]));
  for (const x of visibles) { const g = x.grupo && porTipo.has(x.grupo) ? x.grupo : 'Otros'; if (!porTipo.has(g)) porTipo.set(g, []); porTipo.get(g).push(x); }
  const d = document.createElement('dialog');
  d.className = 'dlg-confirmar dlg-agregar-mods';
  d.append(el('h3', '', 'Agregar modificadores al platillo'));
  const cuerpo = el('div', 'agm-lista');
  const refrescar = [];
  for (const [g, lista] of porTipo) {
    if (!lista.length) continue;
    const caja = el('div', 'agm-tipo');
    const cab = el('label', 'agm-cab');
    const tc = document.createElement('input'); tc.type = 'checkbox';
    const items = [];
    const filas = el('div', 'agm-filas');
    filas.hidden = true;   // por defecto cada tipo aparece colapsado
    const cuenta = el('small', 'agm-cuenta', '');
    const flecha = el('button', 'agm-flecha', '▸'); flecha.type = 'button'; flecha.setAttribute('aria-expanded', 'false'); flecha.title = 'Mostrar u ocultar';
    const alternar = () => { filas.hidden = !filas.hidden; flecha.textContent = filas.hidden ? '▸' : '▾'; flecha.setAttribute('aria-expanded', String(!filas.hidden)); };
    flecha.addEventListener('click', alternar);
    const nombreTipo = el('strong', '', g); nombreTipo.addEventListener('click', (ev) => { ev.preventDefault(); alternar(); });
    cab.append(tc, nombreTipo, cuenta, flecha);
    for (const x of lista) {
      const f = el('label', 'agm-fila');
      const c = document.createElement('input'); c.type = 'checkbox'; c.checked = sel.has(x.id);
      f.append(c, el('span', '', (x.codigo ? `${x.codigo} · ` : '') + x.nombre + (x.precio > 0 ? ` (+${dinero.format(x.precio)})` : '')));
      c.addEventListener('change', () => { if (c.checked) sel.add(x.id); else sel.delete(x.id); estado(); });
      items.push([x, c]); filas.append(f);
    }
    const estado = () => { const n = items.filter(([, c]) => c.checked).length; tc.checked = n === items.length; tc.indeterminate = n > 0 && n < items.length; cuenta.textContent = `${n}/${items.length}`; };
    tc.addEventListener('change', () => { for (const [x, c] of items) { c.checked = tc.checked; if (tc.checked) sel.add(x.id); else sel.delete(x.id); } estado(); });
    estado();
    caja.append(cab, filas); cuerpo.append(caja);
  }
  const fila = el('div', 'confirmar-botones');
  const cancelar = el('button', 'btn', 'Cancelar'); cancelar.type = 'button';
  const ok = el('button', 'btn principal', 'Agregar'); ok.type = 'button';
  cancelar.addEventListener('click', () => d.close());
  ok.addEventListener('click', () => {
    const conservar = Object.fromEntries(Object.entries(precios).filter(([id]) => sel.has(Number(id))));
    pintarExtrasProducto([...sel], conservar); acActualizar(); d.close();
  });
  fila.append(cancelar, ok);
  d.append(cuerpo, fila);
  d.addEventListener('close', () => d.remove());
  document.body.append(d); d.showModal();
}
$('f-agregar-mods').addEventListener('click', dialogoAgregarMods);

let fDefectos = new Set();   // modificadores que vienen marcados solo en este platillo (★)
function pintarExtrasProducto(marcados, precios = {}) {
  const caja = $('f-extras');
  caja.replaceChildren();
  const visibles = extras.filter((x) => x.activo || marcados.includes(x.id));
  $('f-agregar-mods').hidden = visibles.length === 0;
  if (visibles.length === 0) {
    $('f-ordenar-tipos').hidden = true;
    caja.append(el('p', 'vacio ayuda', 'Aún no hay modificadores. Créalos con el botón “Modificadores”.'));
    return;
  }
  let grupos = new Map(gruposExtras.map((g) => [g, []]));   // secciones en el orden que eligió el dueño
  for (const x of visibles) {
    const g = x.grupo && grupos.has(x.grupo) ? x.grupo : 'Otros';
    if (!grupos.has(g)) grupos.set(g, []);
    grupos.get(g).push(x);
  }
  const propio = fGruposOrden && fGruposOrden.length ? fGruposOrden : ordenDeCategoria($('f-categoria').value);   // el del platillo; si no tiene, el de su categoría
  if (propio.length) {   // los tipos que no estén en esa lista van después, en el orden estándar
    const resto = [...grupos.keys()].filter((g) => !propio.includes(g));
    grupos = new Map([...propio, ...resto].filter((g) => grupos.has(g)).map((g) => [g, grupos.get(g)]));
  }
  // Solo se muestran los tipos que tienen al menos un modificador activo en este platillo (los demás se agregan con «＋ Agregar modificadores»)
  const mostrados = [...grupos].filter(([, l]) => l.some((x) => marcados.includes(x.id)));
  $('f-ordenar-tipos').hidden = mostrados.length < 2;
  if (mostrados.length === 0) caja.append(el('p', 'vacio ayuda', 'Este platillo no tiene modificadores. Agrégalos con «＋ Agregar modificadores».'));
  for (const [g, lista] of mostrados) {
    // Encabezado de sección con acceso rápido: marcar / quitar toda la sección en este platillo
    const cab = el('div', 'grupo-cab');
    cab.append(el('p', 'grupo-titulo', g));
    const todos = el('button', 'btn-mini', 'Todos');
    todos.type = 'button';
    const ninguno = el('button', 'btn-mini', 'Ninguno');
    ninguno.type = 'button';
    todos.classList.add('reglas-todos');
    cab.append(todos, ninguno);
    if (fOblTodas) { fOblTodas = false; for (const [gg] of mostrados) fObl.add(gg); }   // platillo antiguo: «cualquier opción» = todas sus secciones
    const ajustes = el('button', 'btn-mini reglas-btn', textoBotonReglas(g)); ajustes.type = 'button';
    ajustes.classList.toggle('on', !!fLim[g] || fObl.has(g));
    ajustes.addEventListener('click', (ev) => { ev.preventDefault(); ev.stopPropagation(); abrirReglas(g, cab, ajustes); });
    cab.classList.add('con-reglas');
    cab.insertBefore(ajustes, todos);
    caja.append(cab);
    const filas = [];
    for (const x of lista) {
      const fila = el('label', 'casilla fila-extra-prod');
      const caja_ = document.createElement('input');
      caja_.type = 'checkbox';
      caja_.value = String(x.id);
      caja_.checked = marcados.includes(x.id);
      const texto = el('span', '', (x.codigo ? `${x.codigo} · ` : '') + x.nombre + ' ');
      texto.append(el('small', '', x.precio > 0 ? `+${dinero.format(x.precio)}` : 'sin costo'));
      // Precio propio en ESTE platillo (vacío = usa el precio general del extra)
      const precio = document.createElement('input');
      precio.type = 'number';
      precio.min = '0';
      precio.step = '0.50';
      precio.className = 'precio-extra-prod';
      precio.placeholder = `$ ${x.precio}`;
      precio.title = 'Precio de este modificador solo en este platillo (vacío = precio general)';
      precio.dataset.extra = String(x.id);
      if (precios[x.id] !== undefined) precio.value = String(precios[x.id]);
      // ★ = viene marcado al pedir este platillo (si el modificador ya viene marcado en todos, queda fijo)
      const fijo = !!x.defecto;
      const estrella = el('button', 'def-pin', '☆'); estrella.type = 'button';
      const pintaEstrella = () => { const on = fijo || fDefectos.has(x.id); estrella.textContent = on ? '★' : '☆'; estrella.classList.toggle('on', on); estrella.setAttribute('aria-pressed', String(on)); };
      estrella.title = fijo ? 'Viene marcado en todos los platillos donde aparece (se cambia en Modificadores).' : 'Viene marcado al pedir este platillo';
      estrella.disabled = fijo;
      estrella.dataset.extra = String(x.id);
      estrella.addEventListener('click', (ev) => { ev.preventDefault(); if (fDefectos.has(x.id)) fDefectos.delete(x.id); else { fDefectos.add(x.id); if (!caja_.checked) { caja_.checked = true; sync(); resumenMods(); } } pintaEstrella(); resumenMods(); acActualizar(); });   // marcarla también agrega el modificador al platillo
      pintaEstrella();
      const sync = () => { precio.hidden = !caja_.checked; estrella.classList.toggle('tenue', !caja_.checked); };
      caja_.addEventListener('change', () => { sync(); resumenMods(); });
      sync();
      fila.append(caja_, texto, estrella, precio);
      caja.append(fila);
      filas.push([caja_, sync]);
    }
    todos.addEventListener('click', () => filas.forEach(([c, sync]) => { c.checked = true; sync(); resumenMods(); }));
    ninguno.addEventListener('click', () => filas.forEach(([c, sync]) => { c.checked = false; sync(); resumenMods(); }));
  }
  resumenMods();
}
/** Línea de resumen de la sección Modificadores (visible aunque esté colapsada) */
function resumenMods() {
  const cajas = [...$('f-extras').querySelectorAll('input[type=checkbox]:checked')];
  const ids = new Set(cajas.map((c) => Number(c.value)));
  const tipos = new Set(cajas.map((c) => (extras.find((x) => x.id === Number(c.value)) || {}).grupo || 'Otros'));
  const marc = [...ids].filter((id) => { const x = extras.find((q) => q.id === id); return x && (x.defecto || fDefectos.has(id)); }).map((id) => (extras.find((q) => q.id === id) || {}).nombre);
  aplicarObligatoria();
  $('f-mods-res').textContent = ids.size ? `${ids.size} modificador${ids.size === 1 ? '' : 'es'} · ${tipos.size} tipo${tipos.size === 1 ? '' : 's'}` + (marc.length ? ' · ★ ' + marc.join(', ') : '') : 'Ninguno';
}


/* ------------------------------------------------------------------ */
/*  Secciones como páginas (en vez de ventanas)                        */
/* ------------------------------------------------------------------ */
// Cada sección del menú lateral es un <dialog class="pagina"> mostrado en el área de contenido (sin ventana flotante).
// Solo hay una abierta a la vez; al cerrarla se vuelve a la lista de productos.
const paginasPortal = [...document.querySelectorAll('dialog.pagina')];
/* Guardar de cada página de ajustes: un solo botón en la barra superior (a la derecha). Cada página se registra aquí:
   { sucio(): hay cambios sin guardar, guardar(): guarda y devuelve true si todo salió bien, bloqueado?(): impide guardar,
     extra?: { texto, fn } botón secundario (ej. Restablecer) }. Estructura para todas las páginas de ajustes nuevas. */
const PAG = {};
const regAbierto = () => { const d = paginasPortal.find((o) => o.open && PAG[o.id]); if (d) return PAG[d.id]; if (platEditando()) return PAG['dlg-producto']; if (exEditando()) return PAG['dlg-extras']; return typeof rcEditando === 'function' && rcEditando() ? PAG['dlg-recetas'] : null; };
for (const d of paginasPortal) $('panel-contenido').append(d);   // dentro del área de contenido, junto a la lista

/* Grupos desplegables del menú (Cliente / Tomar pedidos / Cocina): se recuerda cuáles están abiertos y el de la sección activa se abre solo */
const CLAVE_DESP = 'comandia_menu_desp';
const despAbiertos = (() => { try { return new Set(JSON.parse(localStorage.getItem(CLAVE_DESP) || '[]')); } catch { return new Set(); } })();
function pintarDesp(g) {
  const abierto = despAbiertos.has(g.dataset.grupo);
  g.classList.toggle('abierto', abierto);
  g.querySelector('.nav-sum').setAttribute('aria-expanded', String(abierto));
}
document.querySelectorAll('.menu-desp').forEach((g) => {
  pintarDesp(g);
  g.querySelector('.nav-sum').addEventListener('click', () => {
    const k = g.dataset.grupo;
    if (despAbiertos.has(k)) despAbiertos.delete(k); else despAbiertos.add(k);
    try { localStorage.setItem(CLAVE_DESP, JSON.stringify([...despAbiertos])); } catch { /* sin almacenamiento */ }
    pintarDesp(g);
  });
});

function marcarMenu(idBoton) {
  for (const b of document.querySelectorAll('.menu-lateral .nav-ico')) b.classList.toggle('activo', b.id === idBoton);
  document.querySelectorAll('.menu-lateral .menu-marca').forEach((m) => m.classList.toggle('activo', idBoton === 'btn-reportes'));   // Inicio ya no es una pestaña: se marca el logo
  document.querySelectorAll('.menu-desp').forEach((g) => {
    const dentro = !!idBoton && !!g.querySelector('#' + idBoton);
    g.classList.toggle('tiene-activo', dentro);
    if (dentro && !despAbiertos.has(g.dataset.grupo)) { despAbiertos.add(g.dataset.grupo); pintarDesp(g); }   // el grupo de la sección abierta se despliega solo
  });
  const activo = $(idBoton);   // el nombre de la sección seleccionada se muestra en la barra superior
  if (activo) $('titulo-seccion').textContent = activo.dataset.titulo || (activo.firstChild ? activo.firstChild.textContent : activo.textContent).trim();
}

/** Muestra una sección como página: cierra la que estuviera abierta y oculta la lista de productos. */
/* Cada sección tiene su propia dirección: /<empresa>/admin/usuarios, /extras… (Inicio es solo /<empresa>/admin/).
   Se puede recargar, guardar en favoritos y usar "atrás". Las direcciones no llevan "#". */
const RUTAS = { inicio: 'btn-reportes', platillos: 'btn-productos', categorias: 'btn-categorias', extras: 'btn-extras', 'menu-ajustes': 'btn-menu-ajustes', 'ofertas-ajustes': 'btn-ofertas-ajustes', 'sucursales-ajustes': 'btn-suc-ajustes', 'inventario-ajustes': 'btn-inv-ajustes', 'carga-masiva': 'btn-carga', 'importacion-inicial': 'btn-carga-completa', inventario: 'btn-inv-existencias', insumos: 'btn-inv-insumos', recetas: 'btn-inv-recetas', resurtir: 'btn-inv-resurtir', proveedores: 'btn-inv-proveedores', mermas: 'btn-inv-mermas', sucursales: 'btn-sucursales', usuarios: 'btn-usuarios', 'ajustes-cocina': 'btn-prioridades', 'ajustes-pedidos': 'btn-pedidos-qr', 'ajustes-pago': 'btn-pago', 'ajustes-caja': 'btn-caja-cfg', facturacion: 'btn-empresa-ajustes', 'empresa-ajustes': 'btn-empresa-ajustes', control: 'btn-control', promociones: 'btn-promos', combos: 'btn-combos', conjuntos: 'btn-conjuntos', cupones: 'btn-cupones', horarios: 'btn-horarios', 'ajustes-plano': 'btn-plano', 'ajustes-toma': 'btn-toma-pedidos', 'ajustes-reparto': 'btn-reparto-cfg', 'ajustes-carriles': 'btn-carriles', 'ajustes-parrillas': 'btn-parrillas', apariencia: 'btn-empresa-ajustes', 'apertura-cierre': 'btn-jornada', 'apertura-cierre-ajustes': 'btn-jornada-ajustes', 'registro-actividad': 'btn-bitacora', 'centro-ajustes': 'btn-centro-ajustes' };
const BASE_ADMIN = location.pathname.replace(/\/admin(\/.*)?$/, '/admin/');   // "/lavale/admin/"
const seccionDeLaDireccion = () => {
  const n = (location.pathname.startsWith(BASE_ADMIN) ? location.pathname.slice(BASE_ADMIN.length).replace(/\/+$/, '') : '') || 'inicio';
  return n === 'ajustes' ? 'ajustes-cocina' : n;   // "ajustes" era la dirección anterior de Cocina
};
let rutaActual = seccionDeLaDireccion();
function fijarRuta(idBoton) {
  const nombre = Object.keys(RUTAS).find((k) => RUTAS[k] === idBoton);
  if (!nombre || nombre === rutaActual) return;
  rutaActual = nombre;
  if (seccionDeLaDireccion() === nombre) return;   // la dirección ya es la de esta sección (carga directa o botón "atrás"): no se agrega otra entrada
  history.pushState({ seccion: nombre }, '', nombre === 'inicio' ? BASE_ADMIN : BASE_ADMIN + nombre);
}
window.addEventListener('popstate', () => {
  const nombre = seccionDeLaDireccion();
  const b = RUTAS[nombre] && $(RUTAS[nombre]);
  if (!b || b.hidden || nombre === rutaActual) return;
  b.click();
});
let volverA = 'inicio';   // a dónde regresa al cerrar una página: 'platillos' (formulario y categorías) o 'inicio' (reportes)
function abrirPagina(dlg, idBoton) {
  if (typeof centroMostrar === 'function' && centroMostrar(dlg, idBoton)) return;   // las páginas de «Ajustes» se ven dentro del Centro de ajustes
  volverA = (dlg === dlgProducto || dlg === dlgCategorias || dlg.id === 'dlg-carga') ? 'platillos' : 'inicio';
  for (const o of paginasPortal) if (o !== dlg && o.open) o.close();
  $('vista-platillos').hidden = true;
  if (!dlg.open) dlg.show();          // show() = no modal
  fijarRuta(dlg === dlgProducto ? 'btn-productos' : idBoton);
  marcarMenu(idBoton === 'btn-categorias' || idBoton === 'btn-carga' || idBoton === 'btn-fotos' ? 'btn-productos' : idBoton);   // Categorías de platillos cuelga de Platillos
  window.scrollTo({ top: 0 });
  acActualizar();
}

// Al cerrarse una página, si ya no queda ninguna abierta se regresa a Productos
for (const d of paginasPortal) d.addEventListener('close', () => {
  acActualizar();
  if (paginasPortal.some((o) => o.open)) return;
  if (volverA === 'platillos') { $('vista-platillos').hidden = false; marcarMenu('btn-productos'); fijarRuta('btn-productos'); }
  else $('btn-reportes').click();   // sin nada abierto se vuelve a Inicio (reportes)
});
// "Platillos" del menú: cierra la página abierta y muestra la lista de platillos
$('btn-productos').addEventListener('click', () => {
  volverA = 'platillos';
  const abiertas = paginasPortal.filter((o) => o.open);
  if (abiertas.length) abiertas.forEach((o) => o.close());
  else { $('vista-platillos').hidden = false; marcarMenu('btn-productos'); }
  fijarRuta('btn-productos');
  window.scrollTo({ top: 0 });
});

const dlgProducto = $('dlg-producto');
const formProducto = $('form-producto');
let urlVistaPrevia = null;

function limpiarVistaPrevia() {
  if (urlVistaPrevia) URL.revokeObjectURL(urlVistaPrevia);
  urlVistaPrevia = null;
}

let fotoGuardada = null;   // URL de la foto que ya tiene el platillo en el servidor (null = no tiene)
function ponerVistaPrevia(url) {
  const img = $('f-vista');
  if (url) { img.src = url; img.hidden = false; } else { img.removeAttribute('src'); img.hidden = true; }
  $('f-quitar-btn').hidden = !url;
}
/** «Quitar foto»: si acaba de elegir una nueva la descarta (y vuelve a la guardada); si no, marca quitar la foto actual. */
$('f-quitar-btn').addEventListener('click', () => {
  limpiarVistaPrevia();
  if ($('f-foto').files.length) {
    $('f-foto').value = '';
    ponerVistaPrevia($('f-quitar').checked ? null : fotoGuardada);
  } else {
    $('f-quitar').checked = true;
    ponerVistaPrevia(null);
  }
  acActualizar();
});

/** Abre el formulario de platillo. Con categoriaId (botón de una categoría) el platillo nuevo ya viene en esa categoría. */
function abrirFormulario(p = null, categoriaId = null) {
  formProducto.reset();
  limpiarVistaPrevia();
  $('f-error').textContent = '';
  $('f-id').value = p ? String(p.id) : '';
  const sucDestino = !p && !esGerente && /^\d+$/.test(filtroCarta) ? sucursalesCarta.find((x) => String(x.id) === filtroCarta) : null;
  $('dlg-titulo').textContent = p ? 'Editar platillo' : (sucDestino ? 'Nuevo platillo · solo en ' + sucDestino.nombre : 'Nuevo platillo');

  const select = $('f-categoria');
  select.replaceChildren(...categorias.map((c) => new Option(c.nombre, String(c.id))));
  if (categorias.length === 0) {
    $('f-error').textContent = 'Primero crea una categoría (botón “Categorías de platillos”).';
  }

  fGruposOrden = p && p.grupos_orden && p.grupos_orden.length ? [...p.grupos_orden] : null;
  fDefectos = new Set(p ? (p.extras_defecto || []) : []);
  $('f-mods-det').open = false;
  pintarExtrasProducto(p ? p.extras : extras.filter((x) => x.todos && x.activo).map((x) => x.id), p ? p.extras_precios || {} : {});   // un platillo nuevo trae marcados los que van en todos

  if (p) {
    $('f-codigo').value = p.codigo || '';
    $('f-porcion').value = p.porcion || '';
    $('f-nombre').value = p.nombre;
    select.value = String(p.categoria_id);
    $('f-precio').value = p.precio.toFixed(2);
    $('f-descripcion').value = p.descripcion || '';
    $('f-disponible').checked = p.disponible;
    $('f-pedir').checked = !!p.pedir_opciones;
    cargarReglas(!!p.opciones_obligatorias, p.grupo_obligatorio || '', p.limites_extras || {});
    fotoGuardada = p.foto ? RUTA_FOTOS + encodeURIComponent(p.foto) : null;
    ponerVistaPrevia(fotoGuardada);
  } else {
    if (categoriaId !== null) select.value = String(categoriaId);
    $('f-disponible').checked = true;
    $('f-pedir').checked = false;
    cargarReglas(false, '', {});
    fotoGuardada = null;
    ponerVistaPrevia(null);
  }
  { const ex = leerExtrasForm(); pintarExtrasProducto(ex.marcados, ex.precios); }   // ya con la categoría elegida: usa su orden de tipos

  $('f-quitar-fila').hidden = !(p && p.foto);
  $('f-eliminar').hidden = !p;
  $('f-eliminar').dataset.nombre = p ? p.nombre : '';
  prBase = productoSnap();
  mp.sel = p ? p.id : null; mp.nuevo = p ? null : { cat: categoriaId };
  if (categoriaId !== null && !p) { mp.ab[String(categoriaId)] = true; categoriasAbiertas.add(String(categoriaId)); guardarAbiertas(); }
  platPintarEditor();
  prBase = productoSnap();   // ya con el formulario dentro de la pantalla
  platLista.pintar();
}

$('btn-nuevo').addEventListener('click', () => abrirFormulario());
{
  const menuImp = $('menu-importar');
  menuImp.addEventListener('click', (ev) => { if (ev.target.closest('.menu-imp-item')) setTimeout(() => { menuImp.open = false; }, 0); });
  document.addEventListener('click', (ev) => { if (menuImp.open && !menuImp.contains(ev.target)) menuImp.open = false; });
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') menuImp.open = false; });
}
$('f-cancelar').addEventListener('click', () => { if (mp.nuevo) { mp.nuevo = null; mp.sel = null; } platLista.pintar(); platPintarEditor(); });
// Cambios sin guardar del platillo: foto de la ficha tal como se abrió contra como está ahora
let prBase = null;
const productoSnap = () => JSON.stringify([
  ['f-nombre', 'f-codigo', 'f-porcion', 'f-categoria', 'f-precio', 'f-descripcion'].map((i) => $(i).value),
  ['f-disponible', 'f-pedir', 'f-quitar'].map((i) => $(i).checked),
  [...$('f-extras').querySelectorAll('input[type=checkbox]')].map((c) => c.checked),
  [...$('f-extras').querySelectorAll('input.precio-extra-prod')].map((c) => c.value),
  fGruposOrden || [], $('f-foto').files.length, [...fDefectos].sort(), [...fObl].sort(), JSON.stringify(fLim),
  platRec && platRec.sucio() ? 'receta' : '',
]);
PAG['dlg-producto'] = {
  inline: true, avisar: (s) => { if (platCab) platCab.marcar(s); },
  sucio: () => platSucio(),
  guardar: async () => {
    $('f-guardar').click();
    for (let i = 0; i < 100; i++) { await new Promise((r) => setTimeout(r, 150)); if (!$('f-guardar').disabled && i > 2) break; }
    return !platSucio();
  },
};
$('form-producto').addEventListener('input', () => acActualizar());
$('form-producto').addEventListener('change', () => acActualizar());
$('f-disponible').addEventListener('change', () => acActualizar());
// Guardar / Eliminar viven en el encabezado del editor (derecha de la lista); el interruptor «Disponible» se mueve ahí también
new MutationObserver(() => { const g = platCab && platCab.querySelector('[data-rol=guardar]'); if (g) g.disabled = $('f-guardar').disabled; }).observe($('f-guardar'), { attributes: true, attributeFilter: ['disabled'] });

$('f-foto').addEventListener('change', () => {
  limpiarVistaPrevia();
  const archivo = $('f-foto').files[0];
  if (archivo) {
    urlVistaPrevia = URL.createObjectURL(archivo);
    ponerVistaPrevia(urlVistaPrevia);
    $('f-quitar').checked = false;
  }
});

/**
 * Reduce la foto en el propio celular/tablet antes de enviarla:
 * sube más rápido, gasta menos datos y el servidor trabaja menos.
 * (El servidor la vuelve a revisar y procesar de todos modos.)
 */
async function reducirImagen(archivo, ladoMax = 1200, calidad = 0.85) {
  if (!archivo.type.startsWith('image/')) return archivo;
  try {
    const bmp = await createImageBitmap(archivo, { imageOrientation: 'from-image' });
    const escala = Math.min(1, ladoMax / Math.max(bmp.width, bmp.height));
    const ancho = Math.max(1, Math.round(bmp.width * escala));
    const alto = Math.max(1, Math.round(bmp.height * escala));

    const lienzo = document.createElement('canvas');
    lienzo.width = ancho;
    lienzo.height = alto;
    const ctx = lienzo.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, ancho, alto);
    ctx.drawImage(bmp, 0, 0, ancho, alto);
    if (bmp.close) bmp.close();

    const blob = await new Promise((resolver) => lienzo.toBlob(resolver, 'image/jpeg', calidad));
    return blob || archivo;
  } catch {
    return archivo;   // si el navegador no puede, se manda tal cual y el servidor decide
  }
}

formProducto.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const error = $('f-error');
  const guardar = $('f-guardar');
  error.textContent = '';
  guardar.disabled = true;
  guardar.textContent = 'Guardando…';

  try {
    const id = $('f-id').value;
    const errRec = platRec && platRec.valida(); if (errRec) throw new Error(errRec);
    const datos = new FormData();
    datos.append('accion', id ? 'actualizar' : 'crear');
    if (id) datos.append('id', id);
    else if (!esGerente && /^\d+$/.test(filtroCarta)) datos.append('sucursal_id', filtroCarta);   // el dueño crea en la carta de la sucursal elegida
    datos.append('nombre', $('f-nombre').value.trim());
    datos.append('categoria_id', $('f-categoria').value);
    datos.append('precio', $('f-precio').value.trim());
    datos.append('descripcion', $('f-descripcion').value.trim());
    datos.append('disponible', $('f-disponible').checked ? '1' : '0');
    datos.append('pedir_opciones', $('f-pedir').checked ? '1' : '0');
    const secs = seccionesMarcadas();
    const oblig = secs.filter((g) => fObl.has(g));
    datos.append('opciones_obligatorias', oblig.length ? '1' : '0');
    datos.append('grupo_obligatorio', oblig.join('|'));
    const lims = Object.fromEntries(secs.filter((g) => fLim[g]).map((g) => [g, fLim[g]]));
    datos.append('limites_extras', Object.keys(lims).length ? JSON.stringify(lims) : '');
    datos.append('codigo', $('f-codigo').value.trim());
    datos.append('porcion', $('f-porcion').value.trim());
    datos.append('extras', [...$('f-extras').querySelectorAll('input[type=checkbox]:checked')].map((c) => c.value).join(','));
    // Precios propios de este platillo: solo los extras marcados que tengan un precio escrito
    const preciosExtra = {};
    for (const i of $('f-extras').querySelectorAll('input.precio-extra-prod')) {
      if (!i.hidden && i.value.trim() !== '') preciosExtra[i.dataset.extra] = i.value.trim();
    }
    datos.append('precios_extra', JSON.stringify(preciosExtra));
    datos.append('grupos_orden', JSON.stringify(fGruposOrden || []));
    datos.append('defectos_extra', JSON.stringify([...fDefectos]));
    if ($('f-quitar').checked) datos.append('quitar_foto', '1');

    const archivo = $('f-foto').files[0];
    if (archivo) {
      datos.append('foto', await reducirImagen(archivo), 'foto.jpg');
    }

    const resp = await pedir(API + 'admin/productos.php', { method: 'POST', body: datos });
    if (platRec) await platRec.guardar(Number(id || (resp && resp.id)));
    categoriasAbiertas.add($('f-categoria').value); guardarAbiertas();   // al volver a la lista, esa categoría se ve abierta con el platillo
    await cargarCatalogo();
    // Se queda dentro del platillo: se vuelve a cargar tal como quedó guardado (y un platillo nuevo pasa a ser «Editar»)
    const guardado = productos.find((x) => String(x.id) === String(id || (resp && resp.id)));
    if (guardado) { const y = window.scrollY; abrirFormulario(guardado); window.scrollTo({ top: y }); }
    avisar('Platillo guardado');
    if (!id && window.rcRegreso && resp && resp.id) rcRegresar(Number(resp.id));   // venía de Recetas: vuelve ahí con el platillo ya elegido
  } catch (err) {
    error.textContent = err.message;
  } finally {
    guardar.disabled = false;
    guardar.textContent = 'Guardar';
  }
});

$('f-eliminar').addEventListener('click', async () => {
  const id = $('f-id').value;
  const nombre = $('f-eliminar').dataset.nombre;
  if (!id || !(await confirmar(`¿Eliminar “${nombre}”? Esta acción no se puede deshacer.\n\nLas ventas anteriores no se alteran. Si solo se acabó por hoy, mejor márcalo como Agotado.`, { si: 'Eliminar', peligro: true }))) return;

  const datos = new FormData();
  datos.append('accion', 'eliminar');
  datos.append('id', id);
  try {
    await pedir(API + 'admin/productos.php', { method: 'POST', body: datos });
    mp.sel = null; mp.nuevo = null; platCerrarForm();
    await cargarCatalogo();
    platPintarEditor();
    avisar('Platillo eliminado');
  } catch (err) {
    $('f-error').textContent = err.message;
  }
});

/* ------------------------------------------------------------------ */
/*  Categorías                                                         */
/* ------------------------------------------------------------------ */

const dlgCategorias = $('dlg-categorias');

function pintarCategorias() {
  const caja = $('lista-categorias');
  caja.replaceChildren();

  if (categorias.length === 0) {
    caja.append(el('p', '', 'Todavía no hay categorías. Agrega la primera arriba (por ejemplo, Tacos).'));
    return;
  }

  categorias.forEach((c, idx) => {
    const fila = el('div', 'fila-categoria');
    const mover = el('div', 'mover');
    // ⤒ al principio · ▲ subir uno · ▼ bajar uno · ⤓ al final
    mover.append(
      botonMover('⤒', 'Mandar hasta arriba', idx === 0, () => moverCategoria(idx, -idx)),
      botonMover('▲', 'Subir categoría', idx === 0, () => moverCategoria(idx, -1)),
      botonMover('▼', 'Bajar categoría', idx === categorias.length - 1, () => moverCategoria(idx, 1)),
      botonMover('⤓', 'Mandar hasta abajo', idx === categorias.length - 1, () => moverCategoria(idx, categorias.length - 1 - idx)),
    );

    const nombre = document.createElement('input');
    nombre.type = 'text';
    nombre.maxLength = 60;
    nombre.value = c.nombre;
    nombre.setAttribute('aria-label', 'Nombre de la categoría');

    const guardar = el('button', 'btn', 'Guardar');
    guardar.type = 'button';
    guardar.addEventListener('click', () => accionCategoria({ accion: 'renombrar', id: c.id, nombre: nombre.value.trim() }, 'Categoría actualizada'));

    const borrar = el('button', 'btn peligro', 'Eliminar');
    borrar.type = 'button';
    borrar.addEventListener('click', async () => {
      if (await confirmar(`¿Eliminar la categoría de platillos “${c.nombre}”?` + (c.productos ? ` Tiene ${c.productos} platillo${c.productos === 1 ? '' : 's'}; el servidor no la borrará mientras los tenga.` : ''), { si: 'Eliminar', peligro: true })) {
        accionCategoria({ accion: 'eliminar', id: c.id }, 'Categoría eliminada');
      }
    });

    const marcadosCat = el('button', 'btn', '★ Marcados');
    marcadosCat.type = 'button';
    marcadosCat.title = 'Elegir qué modificadores vienen ya marcados al pedir los platillos de esta categoría';
    marcadosCat.addEventListener('click', () => dialogoDefectosCategoria(c));
    const tipos = el('button', 'btn', '↕ Modificadores');
    tipos.type = 'button';
    tipos.title = 'Ordenar o quitar los tipos de modificador de los platillos de esta categoría';
    tipos.addEventListener('click', () => dialogoOrdenTipos({
      titulo: `Orden de los tipos de modificador · ${c.nombre}`,
      tip: 'Solo aparecen los tipos que usan los platillos de esta categoría. El orden vale para los platillos que no tengan uno propio (se cambia al editar el platillo); «Orden estándar» usa el de la pestaña Modificadores. «Quitar» lo saca de todos los platillos de la categoría.',
      textoEstandar: 'Orden estándar',
      vacio: 'Los platillos de esta categoría todavía no tienen modificadores. Se agregan al editar cada platillo.',
      // Solo los tipos que de verdad tienen los platillos de esta categoría, en su orden
      leer: () => {
        const cat = categorias.find((x) => x.id === c.id) || c;
        const todos = [...new Set([...gruposExtras, 'Otros'])].filter((g) => (cat.grupos_presentes || []).includes(g));
        const propio = (cat.grupos_orden || []).filter((g) => todos.includes(g));
        return [...propio, ...todos.filter((g) => !propio.includes(g))];
      },
      quitar: async (g) => {
        if (!(await confirmar(`¿Seguro que quieres quitar «${g}»? Esto lo quitará de todos los platillos de la categoría «${c.nombre}» (también sus precios propios y los marcados «por defecto»). Los modificadores no se borran: podrás volver a agregarlos al editar cada platillo.`, { si: 'Quitar', peligro: true }))) return false;
        try {
          const r = await enviarJson(API + 'admin/categorias.php', { accion: 'quitar_tipo', id: c.id, grupo: g });
          await cargarCatalogo(); pintarCategorias();
          avisar(`«${g}» se quitó de ${r.platillos} platillo${r.platillos === 1 ? '' : 's'}`);
          return true;
        } catch (err) { avisar(err.message, true); return false; }
      },
      aplicar: async (nuevo) => {
        try { await enviarJson(API + 'admin/categorias.php', { accion: 'grupos_orden', id: c.id, grupos: nuevo || [] }); await cargarCatalogo(); avisar(nuevo ? 'Orden guardado para esta categoría' : 'Esta categoría usa el orden estándar'); }
        catch (err) { avisar(err.message, true); }
      },
    }));
    fila.append(mover, nombre, guardar, marcadosCat, tipos, borrar, el('span', 'cuenta', c.productos === 1 ? '1 platillo' : `${c.productos} platillos`));
    caja.append(fila);
  });
}


/** ★ Modificadores que vienen marcados en todos los platillos de una categoría (los que ya tienen ese modificador). */
function dialogoDefectosCategoria(c) {
  const deCat = productos.filter((p) => p.categoria_id === c.id);
  const info = new Map();   // extra_id → { x, total, marcados }
  for (const p of deCat) for (const id of p.extras || []) {
    const x = extras.find((q) => q.id === id); if (!x || !x.activo) continue;
    const i = info.get(id) || { x, total: 0, marcados: 0 }; i.total++;
    if (x.defecto || (p.extras_defecto || []).includes(id)) i.marcados++;
    info.set(id, i);
  }
  const d = document.createElement('dialog'); d.className = 'dlg-confirmar dlg-agregar-mods';
  d.append(el('h3', '', `Marcados por defecto · ${c.nombre}`));
  d.append(el('p', 'ayuda', 'Lo que marques viene ya seleccionado al pedir cualquier platillo de esta categoría que tenga ese modificador. Cada platillo se puede ajustar después.'));
  const cuerpo = el('div', 'agm-lista');
  if (!info.size) cuerpo.append(el('p', 'ayuda', 'Los platillos de esta categoría todavía no tienen modificadores.'));
  const porTipo = new Map();
  for (const i of info.values()) { const g = i.x.grupo || 'Otros'; porTipo.set(g, [...(porTipo.get(g) || []), i]); }
  const cajas = [];
  for (const g of [...gruposExtras, 'Otros']) {
    const lista = porTipo.get(g); if (!lista) continue;
    const caja = el('div', 'agm-tipo'); const cab = el('label', 'agm-cab');
    const tc = document.createElement('input'); tc.type = 'checkbox';
    const filas = el('div', 'agm-filas'); const cuenta = el('small', 'agm-cuenta', '');
    cab.append(tc, el('strong', '', g), cuenta);
    const items = [];
    for (const i of lista) {
      const f = el('label', 'agm-fila'); const cx = document.createElement('input'); cx.type = 'checkbox';
      cx.checked = i.marcados === i.total; cx.indeterminate = i.marcados > 0 && i.marcados < i.total;
      const fijo = !!i.x.defecto;   // marcado en todos los platillos desde Modificadores: aquí no se cambia
      if (fijo) { cx.checked = true; cx.disabled = true; f.title = 'Viene marcado en todos los platillos (se cambia en Modificadores).'; }
      f.append(cx, el('span', '', i.x.nombre + (i.marcados > 0 && i.marcados < i.total ? ` · en ${i.marcados} de ${i.total}` : '')));
      const est = () => { const n = items.filter(([, y]) => y.checked).length; tc.checked = n === items.length; tc.indeterminate = n > 0 && n < items.length; cuenta.textContent = `${n}/${items.length}`; };
      cx.addEventListener('change', () => { cx.indeterminate = false; est(); });
      items.push([i, cx]); filas.append(f); cajas.push([i, cx]);
      if (items.length === lista.length) { tc.addEventListener('change', () => { for (const [ii, y] of items) if (!ii.x.defecto) y.checked = tc.checked; est(); }); est(); }
    }
    caja.append(cab, filas); cuerpo.append(caja);
  }
  d.append(cuerpo);
  const fila = el('div', 'confirmar-botones');
  const cancelar = el('button', 'btn', 'Cancelar'); cancelar.type = 'button';
  const ok = el('button', 'btn principal', 'Aplicar'); ok.type = 'button';
  cancelar.addEventListener('click', () => d.close());
  ok.addEventListener('click', async () => {
    const cambios = cajas.filter(([i, cx]) => !i.x.defecto && !cx.indeterminate && ((cx.checked && i.marcados < i.total) || (!cx.checked && i.marcados > 0))).map(([i, cx]) => ({ extra_id: i.x.id, marcar: cx.checked }));
    if (!cambios.length) { d.close(); return; }
    try { await enviarJson(API + 'admin/categorias.php', { accion: 'defectos', id: c.id, cambios }); await cargarCatalogo(); avisar('Marcados por defecto actualizados'); d.close(); }
    catch (err) { avisar(err.message, true); }
  });
  fila.append(cancelar, ok); d.append(fila);
  d.addEventListener('close', () => d.remove());
  document.body.append(d); d.showModal();
}

function botonMover(texto, etiqueta, desactivado, alClic) {
  const b = el('button', 'btn mover-btn', texto);
  b.type = 'button';
  b.title = etiqueta;
  b.setAttribute('aria-label', etiqueta);
  b.disabled = desactivado;
  b.addEventListener('click', alClic);
  return b;
}

async function moverCategoria(idx, delta) {
  const ids = categorias.map((c) => c.id);
  const j = idx + delta;
  if (j < 0 || j >= ids.length || delta === 0) return;
  // Se saca la categoría de su lugar y se inserta en el nuevo (sirve igual para un paso que para ir al extremo)
  const [movida] = ids.splice(idx, 1);
  ids.splice(j, 0, movida);
  await accionCategoria({ accion: 'ordenar', ids }, 'Orden de categorías guardado');
}

async function moverProducto(p, delta) {
  const mismos = vistaProductos().filter((x) => x.categoria_id === p.categoria_id);
  const idx = mismos.findIndex((x) => x.id === p.id);
  const j = idx + delta;
  if (idx < 0 || j < 0 || j >= mismos.length) return;
  const ids = mismos.map((x) => x.id);
  [ids[idx], ids[j]] = [ids[j], ids[idx]];
  const datos = new FormData();
  datos.append('accion', 'ordenar');
  ids.forEach((id) => datos.append('ids[]', String(id)));
  try {
    await pedir(API + 'admin/productos.php', { method: 'POST', body: datos });
    await cargarCatalogo();
  } catch (err) { avisar(err.message, true); }
}

async function accionCategoria(cuerpo, mensajeOk) {
  $('c-error').textContent = '';
  try {
    await enviarJson(API + 'admin/categorias.php', cuerpo);
    await cargarCatalogo();
    pintarCategorias();
    avisar(mensajeOk);
  } catch (err) {
    $('c-error').textContent = err.message;
  }
}

$('btn-categorias').addEventListener('click', () => {
  $('c-error').textContent = '';
  pintarCategorias();
  abrirPagina(dlgCategorias, 'btn-categorias');
});
$('c-cerrar').addEventListener('click', () => dlgCategorias.close());
$('c-volver').addEventListener('click', () => $('btn-productos').click());

$('form-nueva-categoria').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const campo = $('c-nueva');
  await accionCategoria({ accion: 'crear', nombre: campo.value.trim() }, 'Categoría creada');
  if (!$('c-error').textContent) campo.value = '';
});

/* ------------------------------------------------------------------ */
/*  Usuarios del equipo                                                */
/* ------------------------------------------------------------------ */

const dlgUsuarios = $('dlg-usuarios');
const ROL_TEXTO = { admin: 'Administrador', gerente: 'Gerente', caja: 'Caja', mesero: 'Mesero', taquero: 'Cocina', repartidor: 'Repartidor' };
const ROLES_ORDEN = ['mesero', 'caja', 'taquero', 'repartidor', 'gerente'];

/**
 * "También trabaja en": casillas con las demás sucursales (solo las ve el dueño). La principal se elige en el selector
 * de al lado y su casilla se desactiva sola. Devuelve { caja, valor() } con las sucursales adicionales marcadas.
 */
function casillasSucursalesExtra(sucursales, selPrincipal, marcadas) {
  const caja = el('div', 'us-extra');
  const fila = el('div', 'lote-lista');
  fila.dataset.desplegable = 'También trabaja en'; fila.dataset.vacio = 'Solo su sucursal';
  const casillas = [];
  for (const s of sucursales) {
    const f = el('label', 'lote-op');
    const x = document.createElement('input');
    x.type = 'checkbox'; x.value = String(s.id); x.checked = marcadas.includes(s.id);
    casillas.push(x);
    f.append(x, el('span', '', s.nombre));
    fila.append(f);
  }
  caja.append(fila);
  const sincronizar = () => casillas.forEach((x) => { const esPrincipal = x.value === selPrincipal.value; x.disabled = esPrincipal; if (esPrincipal) x.checked = false; });
  selPrincipal.addEventListener('change', sincronizar);
  sincronizar();
  return { caja, valor: () => casillas.filter((x) => x.checked && !x.disabled).map((x) => Number(x.value)) };
}

/** Grupos de las funciones extra (lo que no esté aquí cae en «Otras funciones», así un permiso nuevo aparece solo). */
const PERM_GRUPOS = [
  ['Pedidos', ['entregadas_ver', 'entregadas_reabrir']],
  ['Cocina y producción', ['produccion_registrar', 'resurtido_pedir', 'agotados_indicar', 'mermas_registrar']],
  ['Inventario y sucursal', ['inventario_conteo', 'inventario_entradas', 'jornada']],
  ['Caja', ['caja_cobrar']],
  ['Reparto y administración', ['reparto']],
];
/** Lo que ya trae cada puesto (solo para mostrar: lo extra se marca aparte). */
const PUESTO_INCLUYE = {
  mesero: ['Tomar pedidos', 'Elegir la mesa', 'Editar sus pedidos'],
  caja: ['Levantar pedidos', 'Entregar pedidos', 'Cobrar'],
  taquero: ['Usar el tablero de cocina', 'Marcar pedidos como listos'],
  repartidor: ['Usar la pantalla de Repartidor'],
  gerente: ['Administrar su sucursal', 'Cocina', 'Tomar pedidos', 'Caja y cobros', 'Cancelar, descuentos y cortesías', 'Reparto', 'Inventario y producción', 'Abrir y cerrar sucursal', 'Registro de actividad', 'Su equipo'],
};
const PUESTO_YA_TIENE = { repartidor: ['reparto'] };

/** «Qué puede hacer»: lo que incluye el puesto (solo lectura) y las funciones extra en cascada. Devuelve { caja, refrescar, valor }. */
function casillasPermisos(catalogo, marcadas, rolActual, bloqueados = [], cobraEn = [], sucActual = () => '') {
  const caja = el('div', 'us-extra us-perm');
  const incluye = el('div', 'us-incluye');
  const extra = el('div', 'us-extra-cab');
  const sel = new Set(marcadas);
  const usados = new Set(PERM_GRUPOS.flatMap((g) => g[1]));
  const defs = PERM_GRUPOS.map(([n, ids]) => [n, catalogo.filter((x) => ids.includes(x.id))]);
  const otros = catalogo.filter((x) => !usados.has(x.id));
  if (otros.length) defs.push(['Otras funciones', otros]);
  const grupos = defs.filter((d) => d[1].length).map(([n, ps]) => ({ id: n, nombre: n, hijos: ps.map((x) => ({ id: x.id, nombre: x.nombre, marcado: sel.has(x.id), disabled: false })) }));
  const info = new Map(catalogo.map((x) => [x.id, x]));
  const a = arbolSel({ raiz: 'Todas las funciones', grupos, dato: 'perm', alCambiar: () => resumen() });
  const resumen = () => {
    const n = grupos.reduce((t, g) => t + g.hijos.filter((h) => h.marcado && !h.disabled).length, 0);
    extra.replaceChildren(el('strong', '', 'Funciones extra'), el('span', 'chip' + (n ? ' activo' : ''), n ? `${n} activa${n === 1 ? '' : 's'}` : 'Solo las de su puesto'));
  };
  caja.append(incluye, extra, a.nodo);
  // ⓘ con la explicación de cada función
  for (const cb of a.nodo.querySelectorAll('input[data-perm]')) {
    const x = info.get(cb.dataset.perm); if (!x) continue;
    const fila = cb.closest('.as-fila');
    const t = el('span', 'tip', 'i'); t.tabIndex = 0; t.dataset.tip = x.ayuda; fila.querySelector('.as-nom').after(t);
  }
  const refrescar = () => {
    const rol = rolActual();
    incluye.replaceChildren(el('strong', '', `Con su puesto de ${ROL_TEXTO[rol] || rol} ya puede`));
    const fila = el('div', 'us-incluye-chips');
    for (const t of (PUESTO_INCLUYE[rol] || [])) fila.append(el('span', 'chip activo', t));
    incluye.append(fila, el('small', 'ayuda', 'Viene incluido y cambia si cambias el puesto.'));
    for (const g of grupos) for (const h of g.hijos) {
      const x = info.get(h.id);
      const noAplica = !!(x && x.roles && !x.roles.includes(rol));
      const yaTiene = (PUESTO_YA_TIENE[rol] || []).includes(h.id);
      const tope = bloqueados.includes(h.id);
      h.disabled = noAplica || yaTiene || tope;
      h.razon = noAplica ? 'Solo para gerentes.' : yaTiene ? 'Ya viene incluida en su puesto.' : tope ? 'Lo activa el administrador de la empresa.' : '';
      if (h.disabled) h.marcado = false;
    }
    // Si el administrador activó «los meseros cobran» en esa sucursal, todo mesero ya cobra: la casilla viene marcada y no se puede quitar
    if (rol === 'mesero' && cobraEn.includes(Number(sucActual()))) for (const g of grupos) for (const h of g.hijos) if (h.id === 'caja_cobrar') { h.marcado = true; h.disabled = true; h.razon = 'El administrador activó que todos los meseros cobren.'; }
    // El gerente ya trae todas las funciones: no hay nada que delegarle
    const todo = rol === 'gerente';
    if (todo) for (const g of grupos) for (const h of g.hijos) { h.disabled = true; h.marcado = false; }
    extra.hidden = todo; a.nodo.hidden = todo;
    a.refrescar(); resumen();
    // Lo que no corresponde a este puesto no se muestra (ni la categoría si se queda vacía)
    for (const cb of a.nodo.querySelectorAll('input[data-perm]')) { const x = info.get(cb.dataset.perm); const f = cb.closest('.as-fila'); if (f) f.style.display = (x && x.roles && !x.roles.includes(rol)) ? 'none' : ''; }
    for (const gr of a.nodo.querySelectorAll('.as-grupo')) { const fs = [...gr.querySelectorAll('.as-cuerpo input[data-perm]')]; if (fs.length) gr.style.display = fs.every((c) => { const x = info.get(c.dataset.perm); return x && x.roles && !x.roles.includes(rol); }) ? 'none' : ''; }
    for (const cb of a.nodo.querySelectorAll('input[data-perm]')) { const fila = cb.closest('.as-fila'); fila.title = cb.disabled ? (grupos.flatMap((g) => g.hijos).find((h) => h.id === cb.dataset.perm) || {}).razon || '' : ''; fila.style.opacity = cb.disabled ? '.5' : ''; }
  };
  refrescar();
  return { caja, refrescar, valor: () => grupos.flatMap((g) => g.hijos).filter((h) => h.marcado && !h.disabled).map((h) => h.id) };
}
let permisosNuevo = null;
let extraNuevo = null;   // casillas del formulario "Nuevo usuario"

async function cargarUsuarios() {
  const r = await pedir(API + 'admin/usuarios.php');
  const ROLES_PERSONAL = ROLES_ORDEN.filter((v) => r.roles.includes(v)).map((v) => [v, ROL_TEXTO[v]]);
  const selRol = $('us-rol');
  const rolPrevio = selRol.value;
  selRol.replaceChildren();
  for (const [v, t] of ROLES_PERSONAL) { const o = document.createElement('option'); o.value = v; o.textContent = v === 'gerente' ? 'Gerente (administra su sucursal)' : t; selRol.append(o); }
  if (rolPrevio && r.roles.includes(rolPrevio)) selRol.value = rolPrevio;
  const sel = $('us-sucursal');
  const previa = sel.value;
  sel.replaceChildren();
  for (const s of r.sucursales) { const o = document.createElement('option'); o.value = String(s.id); o.textContent = s.nombre; sel.append(o); }
  if (previa) sel.value = previa;
  // Solo el dueño (que ve más de una sucursal) asigna sucursales adicionales.
  const hayVarias = r.sucursales.length > 1;
  const marcadasPrevias = extraNuevo ? extraNuevo.valor() : [];
  $('us-extra-caja').replaceChildren();
  $('us-extra-caja').hidden = !hayVarias;
  extraNuevo = null;
  if (hayVarias) {
    extraNuevo = casillasSucursalesExtra(r.sucursales, sel, marcadasPrevias);
    $('us-extra-caja').append(...extraNuevo.caja.childNodes);
  }
  // Permisos adicionales (solo el administrador de la empresa los da)
  const permPrevios = permisosNuevo ? permisosNuevo.valor() : [];
  $('us-permisos-caja').replaceChildren(); permisosNuevo = null;
  $('us-permisos-caja').hidden = !r.permisos_catalogo.length;
  if (r.permisos_catalogo.length) { permisosNuevo = casillasPermisos(r.permisos_catalogo, permPrevios, () => $('us-rol').value, r.permisos_bloqueados || [], r.mesero_cobra_en || [], () => $('us-sucursal').value); $('us-rol').onchange = () => permisosNuevo?.refrescar(); $('us-sucursal').onchange = () => permisosNuevo?.refrescar(); $('us-permisos-caja').append(...permisosNuevo.caja.childNodes); }
  usuariosCtx = { r, ROLES_PERSONAL, hayVarias };
  pintarUsuarios();
}

let usSel = 'todos';      // grupo elegido en la barra lateral: todos | dueno | s<id> | sin
let usRol = '';           // filtro por puesto ('' = todos)
const JERARQUIA = ['gerente', 'caja', 'mesero', 'taquero', 'repartidor'];       // orden dentro de cada sucursal
const porRol = (a, b) => (JERARQUIA.indexOf(a.rol) - JERARQUIA.indexOf(b.rol)) || a.nombre.localeCompare(b.nombre, 'es');
/** ¿A qué grupo de la barra lateral pertenece esta persona? */
const usGrupoDe = (u, r) => (u.rol === 'admin' ? 'dueno' : r.sucursales.some((s) => s.id === u.sucursal_id) ? 's' + u.sucursal_id : 'sin');

/** Barra lateral (Todos / sucursales con su número de personas), filtros por puesto y lista de personas. */
function pintarUsuarios() {
  const { r } = usuariosCtx;
  const grupos = [['todos', 'Todos', r.usuarios.length]];
  const duenos = r.usuarios.filter((u) => u.rol === 'admin').length;
  // El administrador no es una sucursal: aparece (y cuenta) en cada sucursal.
  for (const s of r.sucursales) grupos.push(['s' + s.id, '📍 ' + s.nombre, duenos + r.usuarios.filter((u) => usGrupoDe(u, r) === 's' + s.id).length]);
  const sin = r.usuarios.filter((u) => usGrupoDe(u, r) === 'sin').length;
  if (sin) grupos.push(['sin', 'Sin sucursal', sin]);
  if (!grupos.some((g) => g[0] === usSel)) usSel = 'todos';
  const lado = $('us-lado'); lado.replaceChildren();
  for (const [k, t, n] of grupos) {
    const b = el('button', 'sm-item' + (k === usSel ? ' sel' : '')); b.type = 'button';
    const tit = el('span', 'sm-tit'); tit.append(el('span', 'sm-nom', t), el('span', 'chip', String(n)));
    b.append(tit);
    b.addEventListener('click', () => { usSel = k; usVista('lista'); pintarUsuarios(); });
    lado.append(b);
  }
  const fil = $('us-filtros'); fil.replaceChildren();
  const roles = [['', 'Todos'], ...JERARQUIA.filter((v) => r.roles.includes(v)).map((v) => [v, ROL_TEXTO[v]]), ...(r.usuarios.some((u) => u.rol === 'admin') ? [['admin', ROL_TEXTO.admin]] : [])];
  if (!roles.some((x) => x[0] === usRol)) usRol = '';
  for (const [v, t] of roles) {
    const b = el('button', 'us-f' + (v === usRol ? ' on' : ''), t); b.type = 'button';
    b.addEventListener('click', () => { usRol = v; pintarUsuarios(); });
    fil.append(b);
  }
  fil.hidden = roles.length < 3;
  const q = $('us-buscar').value.trim().toLowerCase();
  const gente = r.usuarios
    .filter((u) => (usSel === 'todos' || usGrupoDe(u, r) === usSel || (u.rol === 'admin' && usSel !== 'sin')) && (!usRol || u.rol === usRol || (usRol === 'repartidor' && (u.permisos || []).includes('reparto')))
      && (!q || u.nombre.toLowerCase().includes(q) || (u.usuario || '').toLowerCase().includes(q) || (u.correo || '').toLowerCase().includes(q)))
    .sort((a, b) => (a.rol === 'admin' ? -1 : 0) - (b.rol === 'admin' ? -1 : 0) || porRol(a, b));
  const caja = $('lista-usuarios'); caja.replaceChildren();
  if (!gente.length) caja.append(el('p', 'ayuda us-vacio', usSel === 'todos' && !q && !usRol ? 'Aún no hay personas.' : 'No hay personas con ese filtro.'));
  for (const u of gente) caja.append(renglonUsuario(u, r));
}

/** Cambia lo que se ve en el panel derecho: la lista, el formulario de alta o la edición de una persona. */
function usVista(v) {
  $('us-vista-lista').hidden = v !== 'lista'; $('us-vista-form').hidden = v !== 'form'; $('us-editar').hidden = v !== 'editar';
  $('us-error').textContent = '';
}
$('us-buscar').addEventListener('input', () => { if (usuariosCtx) pintarUsuarios(); });
$('us-nueva').addEventListener('click', () => {
  usVista('form');
  const m = /^s(\d+)$/.exec(usSel);
  if (m && [...$('us-sucursal').options].some((o) => o.value === m[1])) { $('us-sucursal').value = m[1]; $('us-sucursal').dispatchEvent(new Event('change')); }
  $('us-nombre').focus();
});
$('us-atras').addEventListener('click', () => usVista('lista'));

let usuariosCtx = null;                 // datos de la última carga (para la edición)

/** Renglón compacto: nombre, usuario, rol, estado y botón Editar. */
function renglonUsuario(u, r) {
  const fila = el('div', 'us-renglon' + (u.activo ? '' : ' inactivo'));
  const quien = el('div', 'us-quien');
  quien.append(el('strong', '', u.nombre), el('span', 'ayuda', u.correo || '@' + u.usuario));
  const chips = el('div', 'us-chips');
  chips.append(el('span', 'chip rol-' + u.rol, ROL_TEXTO[u.rol]));
  if (u.rol === 'admin') chips.append(el('span', 'chip', 'Toda la empresa'));
  const nPerm = (u.permisos || []).length;
  if (nPerm && u.rol !== 'admin') { const c = el('span', 'chip activo', `+${nPerm} función${nPerm === 1 ? '' : 'es'}`); c.title = (u.permisos || []).map((id) => ((r.permisos_catalogo || []).find((x) => x.id === id) || {}).nombre || id).join(' · '); chips.append(c); }
  if (usSel === 'todos' && u.rol !== 'admin') { const sn = (r.sucursales.find((x) => x.id === u.sucursal_id) || {}).nombre; if (sn) chips.append(el('span', 'chip', sn)); }
  const extra = (u.sucursales_extra || []).map((id) => (r.sucursales.find((x) => x.id === id) || {}).nombre).filter(Boolean);
  if (extra.length) chips.append(el('span', 'chip', '+ ' + extra.join(' + ')));
  if (u.id === r.yo) chips.append(el('span', 'chip', 'Tú'));
  if (u.pendiente) chips.append(el('span', 'chip sin', '✉ Pendiente de crear contraseña'));
  if (u.bloqueado) chips.append(el('span', 'chip sin', '🔒 Bloqueado'));
  else if (u.bloqueo_temporal) chips.append(el('span', 'chip sin', '⏳ Bloqueo temporal'));
  chips.append(el('span', 'chip ' + (u.activo ? 'activo' : 'sin'), u.activo ? '● Activo' : 'Desactivado'));
  const desbloquear = (u.bloqueado || u.bloqueo_temporal) ? el('button', 'btn chico', '🔓 Desbloquear') : null;
  if (desbloquear) {
    desbloquear.type = 'button';
    desbloquear.addEventListener('click', async () => {
      try { await enviarJson(API + 'admin/usuarios.php', { accion: 'desbloquear', id: u.id }); avisar(u.nombre + ' ya puede iniciar sesión'); await cargarUsuarios(); }
      catch (err) { avisar(err.message, true); }
    });
  }
  const editar = el('button', 'btn chico', '✎ Editar');
  editar.type = 'button'; editar.title = 'Editar persona';
  editar.addEventListener('click', () => abrirEditarUsuario(u));
  const actividad = el('button', 'btn chico', '📋 Actividad');
  actividad.type = 'button'; actividad.hidden = $('btn-bitacora').hidden;
  actividad.addEventListener('click', () => verActividadDe(u));
  const acc = el('div', 'us-acc');
  acc.append(...(desbloquear ? [desbloquear] : []), actividad, editar);
  fila.append(quien, chips, acc);
  return fila;
}

/** Ventana (modal) para editar a una persona: datos, sucursales, contraseña y el interruptor "Activo". */
function abrirEditarUsuario(u) {
  const { r, ROLES_PERSONAL, hayVarias } = usuariosCtx;
  $('ue-error').textContent = '';
  $('ue-titulo').textContent = u.nombre;
  $('ue-usuario').textContent = '@' + u.usuario;
  $('ue-correo').textContent = u.correo ? `${u.correo}${u.pendiente ? ' · aún no crea su contraseña' : ''}` : 'Sin correo: entra con usuario y contraseña.';
  const pintarEstado = (activo) => { const e = $('ue-estado'); e.className = 'chip ' + (activo ? 'activo' : 'sin'); e.textContent = activo ? '● Activo' : 'Desactivado'; };
  pintarEstado(!!u.activo);
  $('ue-activo').onchange = () => pintarEstado($('ue-activo').checked);
  $('ue-reenviar').textContent = u.correo ? (u.pendiente ? '✉ Reenviar invitación' : '✉ Restablecer contraseña por correo') : '✉ Agregar correo e invitar';
  $('ue-nombre').value = u.nombre;
  const esAdmin = u.rol === 'admin';
  $('ue-fila-rol').hidden = esAdmin;
  $('ue-fila-suc').hidden = esAdmin;
  $('ue-activo-fila').hidden = esAdmin || u.id === r.yo;   // al dueño (o a uno mismo) no se le desactiva
  $('ue-activo').checked = !!u.activo;
  const rol = $('ue-rol'); rol.replaceChildren();
  for (const [v, t] of ROLES_PERSONAL) { const o = document.createElement('option'); o.value = v; o.textContent = t; rol.append(o); }
  rol.value = u.rol;
  const suc = $('ue-sucursal'); suc.replaceChildren();
  for (const x of r.sucursales) { const o = document.createElement('option'); o.value = String(x.id); o.textContent = x.nombre; suc.append(o); }
  suc.value = String(u.sucursal_id || (r.sucursales[0] && r.sucursales[0].id) || '');
  const cajaExtra = $('ue-extra'); cajaExtra.replaceChildren();
  let extraFila = null;
  cajaExtra.hidden = esAdmin || !hayVarias;
  if (!esAdmin && hayVarias) { extraFila = casillasSucursalesExtra(r.sucursales, suc, u.sucursales_extra || []); cajaExtra.append(...extraFila.caja.childNodes); }

  const cajaPerm = $('ue-permisos'); cajaPerm.replaceChildren();
  let permFila = null;
  cajaPerm.hidden = esAdmin || !r.permisos_catalogo.length;
  if (!esAdmin && r.permisos_catalogo.length) { permFila = casillasPermisos(r.permisos_catalogo, u.permisos || [], () => $('ue-rol').value, r.permisos_bloqueados || [], r.mesero_cobra_en || [], () => $('ue-sucursal').value); $('ue-rol').onchange = () => permFila?.refrescar(); suc.onchange = () => permFila?.refrescar(); cajaPerm.append(...permFila.caja.childNodes); }

  $('ue-guardar').onclick = async () => {
    const activo = esAdmin ? u.activo : $('ue-activo').checked;
    if (u.activo && !activo && !(await confirmar(`¿Desactivar a ${u.nombre}? Perderá el acceso de inmediato.`, { si: 'Desactivar', peligro: true }))) return;
    $('ue-error').textContent = '';
    try {
      await enviarJson(API + 'admin/usuarios.php', {
        accion: 'editar', id: u.id, nombre: $('ue-nombre').value.trim(), rol: esAdmin ? u.rol : rol.value,
        sucursal_id: esAdmin ? null : Number(suc.value), ...(extraFila ? { sucursales_extra: extraFila.valor() } : {}), ...(permFila ? { permisos: permFila.valor() } : {}), activo,
      });
      await cargarUsuarios();
      const nuevo = usuariosCtx && usuariosCtx.r.usuarios.find((x) => x.id === u.id);
      if (nuevo) abrirEditarUsuario(nuevo); else usVista('lista');   // se queda en la misma pantalla
      avisar('Usuario actualizado');
    } catch (err) { $('ue-error').textContent = err.message; }
  };
  $('ue-reenviar').onclick = async () => {
    $('ue-error').textContent = '';
    try {
      if (!u.correo) {
        const c = await pedirTexto(`Correo de ${u.nombre}:`, { si: 'Enviar invitación' });
        if (!c) return;
        await enviarJson(API + 'admin/usuarios.php', { accion: 'correo', id: u.id, correo: c.trim() });
        avisar('Invitación enviada');
      } else {
        const aviso = u.pendiente ? `¿Reenviar la invitación a ${u.correo}?` : `¿Restablecer la contraseña de ${u.nombre}? Su contraseña actual dejará de servir y se le enviará un enlace a ${u.correo}.`;
        if (!(await confirmar(aviso, { si: u.pendiente ? 'Reenviar' : 'Restablecer', peligro: !u.pendiente }))) return;
        await enviarJson(API + 'admin/usuarios.php', { accion: 'reenviar', id: u.id });
        avisar('Enlace enviado a ' + u.correo);
      }
      await cargarUsuarios();
      usVista('lista');
    } catch (err) { $('ue-error').textContent = err.message; }
  };
  $('ue-clave').onclick = async () => {
    const p = await pedirTexto(`Nueva contraseña para ${u.nombre} (mínimo 10 caracteres):`, { si: 'Cambiar', tipo: 'password', minimo: 10 });
    if (!p) return;
    try { await enviarJson(API + 'admin/usuarios.php', { accion: 'clave', id: u.id, password: p }); avisar('Contraseña cambiada'); }
    catch (err) { $('ue-error').textContent = err.message; }
  };
  usVista('editar');
}
$('ue-cerrar').addEventListener('click', () => usVista('lista'));

async function accionUsuario(cuerpo, mensajeOk) {
  $('us-error').textContent = '';
  try {
    await enviarJson(API + 'admin/usuarios.php', cuerpo);
    await cargarUsuarios();
    avisar(mensajeOk);
    return true;
  } catch (err) {
    $('us-error').textContent = err.message;
    return false;
  }
}

$('btn-usuarios').addEventListener('click', async () => {
  $('us-error').textContent = '';
  try { await cargarUsuarios(); } catch (err) { $('us-error').textContent = err.message; }
  usVista('lista');
  abrirPagina(dlgUsuarios, 'btn-usuarios');
});
$('us-cerrar').addEventListener('click', () => dlgUsuarios.close());
$('form-nuevo-usuario').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const correo = $('us-correo').value.trim();
  const usuarioClave = $('us-clave-det').open ? $('us-usuario').value.trim() : '';
  const passwordClave = $('us-clave-det').open ? $('us-password').value : '';
  const comun = { nombre: $('us-nombre').value.trim(), rol: $('us-rol').value, sucursal_id: Number($('us-sucursal').value), ...(extraNuevo ? { sucursales_extra: extraNuevo.valor() } : {}), ...(permisosNuevo ? { permisos: permisosNuevo.valor() } : {}) };
  const boton = $('us-enviar'); boton.disabled = true;
  const ok = correo
    ? await accionUsuario({ accion: 'invitar', correo, ...(usuarioClave || passwordClave ? { usuario: usuarioClave, password: passwordClave } : {}), ...comun }, 'Invitación enviada a ' + correo)
    : await accionUsuario({ accion: 'crear', usuario: usuarioClave, password: passwordClave, ...comun }, 'Usuario creado');
  boton.disabled = false;
  if (ok) { for (const id of ['us-nombre', 'us-correo', 'us-usuario', 'us-password']) $(id).value = ''; $('us-clave-det').open = false; $('us-clave-det').dataset.auto = ''; sincronizarCorreoUsuario(); usVista('lista'); }
});
/* Alta: el correo es el acceso principal; «Usuario y contraseña» es opcional (y viene abierto en Cocina, donde el correo es opcional). */
function sincronizarCorreoUsuario() {
  const cocina = $('us-rol').value === 'taquero';
  const det = $('us-clave-det');
  $('us-correo-op').hidden = !cocina;
  if (cocina && det.dataset.auto !== '1') { det.open = true; det.dataset.auto = '1'; }
  if (!cocina && det.dataset.auto === '1') { det.dataset.auto = ''; if (!$('us-usuario').value && !$('us-password').value) det.open = false; }
  const conCorreo = $('us-correo').value.trim() !== '';
  const conClave = det.open && ($('us-usuario').value.trim() !== '' || $('us-password').value !== '');
  $('us-correo').required = !(cocina && det.open);
  const piden = det.open && (conClave || !conCorreo);
  $('us-usuario').required = piden; $('us-password').required = piden;
  $('us-enviar').textContent = conCorreo ? (conClave ? '✉ Crear y enviar invitación' : '✉ Enviar invitación') : 'Crear usuario';
}
for (const id of ['us-correo', 'us-usuario', 'us-password']) $(id).addEventListener('input', sincronizarCorreoUsuario);
$('us-clave-det').addEventListener('toggle', sincronizarCorreoUsuario);
$('us-rol').addEventListener('change', sincronizarCorreoUsuario);
$('us-ver').addEventListener('click', () => { const p = $('us-password'); const ver = p.type === 'password'; p.type = ver ? 'text' : 'password'; $('us-ver').textContent = ver ? '🙈 Ocultar' : '👁 Ver'; });
sincronizarCorreoUsuario();

/* ------------------------------------------------------------------ */
/*  Sucursales y mesas                                                 */
/* ------------------------------------------------------------------ */

const dlgSucursales = $('dlg-sucursales');
let sfCreando = false;          // el panel derecho muestra el formulario de alta
let sucDatos = [];              // sucursales tal como las devolvió el servidor
let sucEdit = null;             // sucursal seleccionada (null = ninguna o alta)
let sucTab = 'datos';
let sucZona = null;             // zona elegida en «Mesas y zonas» (null = todas)
let sucPedidosQr = null;        // respuesta de cliente-pedidos.php
const sucMovil = () => window.matchMedia('(max-width: 700px)').matches;

async function accionSucursal(url, cuerpo, mensaje) {
  $('su-error').textContent = '';
  $('sf-error').textContent = '';
  try {
    await enviarJson(API + url, cuerpo);
    if (mensaje) avisar(mensaje);
    await cargarSucursales();
    if (sucEdit) { sucEdit = sucDatos.find((x) => x.id === sucEdit.id) || sucEdit; sfEncabezado(); await sfPintarTab(); }
    return true;
  } catch (err) {
    $('sf-error').textContent = err.message;
    return false;
  }
}

/* ---- Pestañas de la ventana ---- */
const SF_PANELES = { datos: 'sf-datos', mesas: 'sf-mesas', tipos: 'sf-tipos-p', personal: 'sf-gente-p', enlace: 'sf-enlace' };
function sfIr(tab) {
  sucTab = tab;
  for (const b of $('sf-tabs').querySelectorAll('.su-tab')) b.classList.toggle('on', b.dataset.tab === tab);
  for (const [t, id] of Object.entries(SF_PANELES)) $(id).hidden = t !== tab;
  $('sf-error').textContent = '';
  sfPintarTab().catch((err) => { $('sf-error').textContent = err.message; });
}
$('sf-tabs').addEventListener('click', (ev) => { const b = ev.target.closest('.su-tab'); if (b && !b.disabled) sfIr(b.dataset.tab); });
async function sfPintarTab() {
  if (!sucEdit) return;
  if (sucTab === 'mesas') await pintarMesas($('sf-mesas-vivo'), sucEdit);
  else if (sucTab === 'personal') await sfPersonalEdicion();
  else if (sucTab === 'enlace') pintarEnlace($('sf-enlace'), sucEdit);
}

/** Encabezado del panel: título, estado y botones de la sucursal. */
function sfEncabezado() {
  const s = sucEdit;
  $('sf-titulo').textContent = s ? s.nombre : 'Nueva sucursal';
  const chips = $('sf-chips'); chips.replaceChildren();
  if (s) { if (s.principal) chips.append(el('span', 'chip', 'Principal')); chips.append(el('span', 'chip ' + (s.activa ? 'activo' : 'sin'), s.activa ? '● Activa' : 'Desactivada')); }
  $('sf-principal-btn').hidden = !s || esGerente || s.principal || !s.activa;
  $('sf-pausa').hidden = !s || esGerente;
  if (s) { $('sf-pausa').textContent = s.activa ? 'Desactivar' : 'Reactivar'; $('sf-pausa').classList.toggle('peligro', s.activa); }
  $('sf-crear').hidden = !!s;
}

/** Muestra una sucursal (o el formulario de alta si s = null) en el panel derecho. */
function seleccionarSuc(s, tab = 'datos') {
  qrLimpiar(); sfRenombres.clear();
  sucEdit = s; sfCreando = !s; sucZona = null;
  $('sf-error').textContent = '';
  $('sm-cols').classList.add('detalle');
  for (const b of document.querySelectorAll('#lista-sucursales .sm-item')) b.classList.toggle('sel', !!s && Number(b.dataset.id) === s.id);
  $('sf-nombre').value = s ? s.nombre : ''; $('sf-direccion').value = s ? (s.direccion || '') : '';
  $('sf-telefono').value = s ? (s.telefono || '') : '';
  $('sf-nombre').disabled = $('sf-direccion').disabled = $('sf-telefono').disabled = !!s && esGerente;
  $('sf-enlace-nota').hidden = !!s; $('sf-mesas-alta').hidden = !!s; $('sf-mesas-vivo').hidden = !s;
  if (!s) { sfPrepararAlta(); const pr = sucDatos.find((x) => x.principal); $('sf-principal-nota').textContent = pr ? `Hoy la principal es «${pr.nombre}». Si lo marcas, esa deja de serlo.` : ''; $('sf-principal-fila').hidden = !pr; }
  else { $('sf-principal-fila').hidden = true; if (!esGerente) sfCargarTiposEdicion(s); }      // en una sucursal existente se usa el botón «Hacer principal» (la primera sucursal ya nace principal)
  $('sf-principal').checked = false;
  $('sf-carta').hidden = !!s;
  if (s) sfDesmontarEditor();
  document.querySelector('input[name="su-carta"][value="general"]').checked = true; sfCartaResumen();
  const info = $('sf-carta-info');
  info.hidden = !s; if (s) info.textContent = s.carta_propia ? 'Esta sucursal usa su propia carta (se edita en Platillos).' : 'Esta sucursal usa la carta general de la empresa.';
  for (const b of $('sf-tabs').querySelectorAll('.su-tab')) {
    const t = b.dataset.tab;
    b.disabled = !s && t === 'enlace';
    b.hidden = esGerente && (t === 'tipos' || t === 'personal');
    if (t === 'enlace') b.textContent = s ? 'Enlace y QR' : 'Enlace y QR 🔒';
  }
  sfEncabezado();
  sfIr(s ? tab : 'datos');
  acActualizar();
}

/** Cambia de sucursal preguntando antes si hay cambios sin guardar. */
async function irASuc(s, tab = 'datos') {
  if (sucSucio()) {
    const r = await decidirCambios(sfCreando ? 'La sucursal nueva aún no se crea. ¿Qué quieres hacer?' : `Tienes cambios sin guardar en «${sucEdit ? sucEdit.nombre : 'la sucursal'}». ¿Qué quieres hacer?`);
    if (r === null) return;
    if (r === 'guardar' && !(await guardarSuc())) return;
  }
  seleccionarSuc(s, tab);
}

/** Nombres de mesa editados y aún sin guardar (id de mesa → nombre). Se guardan con el botón «Guardar» de arriba. */
const sfRenombres = new Map();
function sucSucio() {
  if (sfRenombres.size > 0 && !sfCreando) return true;
  if (sfCreando) return !!($('sf-nombre').value.trim() || $('sf-direccion').value.trim() || $('sf-telefono').value.trim() || sfMesasTotal() > 0 || sfNuevos.length);
  if (plSucio && !plBorrador && sucEdit && pl && pl.sucursal === sucEdit.id) return true;
  if (qrSucio()) return true;
  if (!sucEdit || esGerente) return false;
  if (sfTiposListo === sucEdit.id && sfTiposCambiaron()) return true;
  return $('sf-nombre').value.trim() !== sucEdit.nombre || $('sf-direccion').value.trim() !== (sucEdit.direccion || '') || $('sf-telefono').value.trim() !== (sucEdit.telefono || '');
}
for (const id of ['sf-nombre', 'sf-direccion', 'sf-telefono', 'sf-mesas-ini']) $(id).addEventListener('input', () => acActualizar());

/** Guarda lo del panel: crea la sucursal (alta) o guarda sus datos. Devuelve true si salió bien. */
async function guardarSuc() {
  const nombre = $('sf-nombre').value.trim(), direccion = $('sf-direccion').value.trim();
  if (!nombre) { $('sf-error').textContent = 'Escribe el nombre de la sucursal.'; return false; }
  if (sfCreando) return sfCrear(nombre, direccion);
  if (!sucEdit) return true;
  if (plSucio && !plBorrador && pl && pl.sucursal === sucEdit.id && !(await guardarPlano())) return false;
  const datosCambiaron = nombre !== sucEdit.nombre || direccion !== (sucEdit.direccion || '') || $('sf-telefono').value.trim() !== (sucEdit.telefono || '');
  if (!(await sfGuardarTipos())) return false;
  if (!(await qrGuardar())) return false;
  for (const [id, nom] of [...sfRenombres]) { if (!(await accionSucursal('admin/mesas.php', { accion: 'renombrar', id, nombre: nom }))) return false; sfRenombres.delete(id); }
  const ok = datosCambiaron ? await accionSucursal('admin/sucursales.php', { accion: 'editar', id: sucEdit.id, nombre, direccion, telefono: $('sf-telefono').value.trim(), activa: sucEdit.activa }, 'Sucursal actualizada') : (avisar('Cambios guardados'), true);
  if (ok) { sucEdit = sucDatos.find((x) => x.id === sucEdit.id) || sucEdit; sfEncabezado(); acActualizar(); }
  return ok;
}
PAG['dlg-sucursales'] = { sucio: sucSucio, guardar: guardarSuc };
$('sf-crear').addEventListener('click', () => guardarSuc());
$('sm-volver').addEventListener('click', async () => {
  if (sucSucio()) { const r = await decidirCambios('Tienes cambios sin guardar. ¿Qué quieres hacer?'); if (r === null) return; if (r === 'guardar' && !(await guardarSuc())) return; }
  sucEdit = null; sfCreando = false; $('sm-cols').classList.remove('detalle'); acActualizar();
});
$('sf-principal-btn').addEventListener('click', async () => {
  if (!sucEdit) return;
  if (await accionSucursal('admin/sucursales.php', { accion: 'principal', id: sucEdit.id }, 'Sucursal principal actualizada')) sfEncabezado();
});
$('sf-pausa').addEventListener('click', async () => {
  const s = sucEdit; if (!s) return;
  if (s.activa && !(await confirmar(`¿Desactivar la sucursal “${s.nombre}”? Dejará de recibir pedidos hasta que la reactives.`, { si: 'Desactivar', peligro: true }))) return;
  await accionSucursal('admin/sucursales.php', { accion: 'editar', id: s.id, nombre: s.nombre, direccion: s.direccion || '', telefono: s.telefono || '', activa: !s.activa }, s.activa ? 'Sucursal desactivada' : 'Sucursal reactivada');
});
$('su-nueva').addEventListener('click', () => irASuc(null));

/* ---- Alta: mesas, tipos de pedido, quién la atiende, carta y creación en cadena ---- */
const TIPOS_TXT = { aqui: 'Comer aquí', llevar: 'Para llevar', recoger: 'Recoger', domicilio: 'A domicilio' };
let sfTipos = new Set(), sfTiposBase = [], sfTiposCfg = null, sfTiposCfgBase = '', sfMixtoBase = false, sfCfgAbierto = new Set();
let sfPersonal = [], sfGrupos = [], sfNuevos = [], sfRoles = [], sfCorreoListo = false;
let sfModoMesas = 'solo', sfZonas = [];

function sfCartaResumen() {
  const v = (document.querySelector('input[name="su-carta"]:checked') || {}).value || 'general';
  $('sf-carta-sum').textContent = { general: 'Usar la carta general', copiar: 'Copiar la carta general', vacia: 'Empezar de cero' }[v];
}
for (const r of document.querySelectorAll('input[name="su-carta"]')) r.addEventListener('change', sfCartaResumen);

/* ---- Mesas (solo mesas o por zonas con plano) ---- */
function sfMesasTotal() { return sfModoMesas === 'zonas' ? sfBorr.mesas.length : Math.max(0, Math.trunc(Number($('sf-mesas-ini').value) || 0)); }
function sfMesasResumen() {
  const n = sfMesasTotal();
  $('sf-mesas-sum').textContent = n === 0 ? 'Sin mesas por ahora' : sfModoMesas === 'zonas' ? `${n} mesas · ${sfBorr.zonas.length} ${sfBorr.zonas.length === 1 ? 'zona' : 'zonas'} · plano activado` : `${n} mesas · sin plano`;
}
/** Borrador del plano de una sucursal nueva: lo que se arma aquí se crea junto con «Crear sucursal». */
let sfBorr = { zonas: [], mesas: [], poli: new Map(), ancho: new Map(), alto: new Map() };
function sfBorrReset() { sfBorr = { zonas: [], mesas: [], poli: new Map(), ancho: new Map(), alto: new Map() }; }
/** Lleva el editor de zonas del Plano de mesas al panel de la sucursal nueva y lo pone en modo borrador. */
function sfMontarEditor() {
  if (plBorrador) return;
  plBorrador = true; plMarcarSucio(false);
  pl = { sucursal: 0, sucursales: [], activo: true, zonas: sfBorr.zonas, mesas: [] };
  plMesas = sfBorr.mesas; plPoli = sfBorr.poli; plAncho = sfBorr.ancho; plAlto = sfBorr.alto;
  plZona = sfBorr.zonas.length ? sfBorr.zonas[0].id : null; plSel = null; plForma = false; plPunto = null;
  $('sf-mesas-zonas').append(plPanel); plPanel.hidden = false;
  plPintarEditor();
}
/** Guarda el editor en su estacionamiento (para que no se pierda al repintar el panel). */
function sfDesmontarEditor() {
  plBorrador = false; pl = null; plMesas = []; plZona = null; plSel = null; plForma = false; plPunto = null; plPoli = new Map(); plAncho = new Map(); plAlto = new Map();
  plParkear();
  plMarcarSucio(false);
}
function sfModo(m) {
  sfModoMesas = m;
  $('sf-m-solo').classList.toggle('on', m === 'solo'); $('sf-m-zonas').classList.toggle('on', m === 'zonas');
  $('sf-mesas-solo').hidden = m !== 'solo'; $('sf-mesas-zonas').hidden = m !== 'zonas';
  if (m === 'zonas') sfMontarEditor(); else sfDesmontarEditor();
  sfMesasResumen();
}
$('sf-m-solo').addEventListener('click', () => sfModo('solo'));
$('sf-m-zonas').addEventListener('click', () => sfModo('zonas'));
$('sf-mesas-ini').addEventListener('input', sfMesasResumen);

/* ---- Tipos de pedido (cascada con sus ajustes) ---- */
function sfTiposResumen() { $('sf-tipos-sum').textContent = Object.keys(TIPOS_TXT).filter((t) => sfTipos.has(t)).map((t) => TIPOS_TXT[t]).join(', '); }
let sfRaizAbierta = false;
function sfPintarTipos() {
  const caja = $('sf-tipos'); caja.replaceChildren();
  const cfg = sfTiposCfg;
  const raizCb = document.createElement('input'); raizCb.type = 'checkbox';
  const raiz = el('div', 'su-c-fila su-c-raiz'); const rcont = el('span', 'chip', '');
  const flRaiz = el('span', 'su-c-flecha', sfRaizAbierta ? '▾' : '▸');
  raiz.append(flRaiz, raizCb, el('span', 'su-c-nom', 'Todos los tipos'), rcont); caja.append(raiz);
  const cuerpo = el('div', 'su-c-hijos'); cuerpo.hidden = !sfRaizAbierta; caja.append(cuerpo);
  raiz.style.cursor = 'pointer';   // estándar: la jerarquía mayor arranca colapsada y se despliega con un clic en la fila
  raiz.addEventListener('click', (ev) => { if (ev.target.closest('input')) return; sfRaizAbierta = !sfRaizAbierta; cuerpo.hidden = !sfRaizAbierta; flRaiz.textContent = sfRaizAbierta ? '▾' : '▸'; });
  const filas = [];
  const sync = () => { const n = sfTipos.size, tot = Object.keys(TIPOS_TXT).length; raizCb.checked = n === tot; raizCb.indeterminate = n > 0 && n < tot; rcont.textContent = n === tot ? 'Todos' : `${n} de ${tot}`; for (const f of filas) f.cb.checked = sfTipos.has(f.t); sfTiposResumen(); };
  raizCb.addEventListener('change', () => { if (raizCb.checked) for (const t of Object.keys(TIPOS_TXT)) sfTipos.add(t); else { sfTipos.clear(); sfTipos.add('aqui'); avisar('Deja al menos un tipo de pedido activo.', true); } sync(); });
  const sub = (t) => {
    const c = el('div', 'su-c-sub');
    const fila = (txt, ayuda, ctrl) => {
      const f = el('label', 'su-c-ajuste'); const l = el('span', 'su-lin-t', txt);
      const tp = el('span', 'tip', 'i'); tp.tabIndex = 0; tp.dataset.tip = ayuda; l.append(tp);
      f.append(l, ctrl); c.append(f);
    };
    if (t === 'aqui') {
      const sel = document.createElement('select');
      for (const [v, tx] of [['no', 'No pedir mesa (solo el nombre)'], ['opcional', 'Mesa opcional'], ['obligatoria', 'Mesa obligatoria']]) { const o = document.createElement('option'); o.value = v; o.textContent = tx; sel.append(o); }
      sel.value = cfg.mesa; sel.addEventListener('change', () => { cfg.mesa = sel.value; });
      fila('Mesa en el pedido', 'Solo aplica si la sucursal tiene mesas. «Obligatoria»: el cliente debe elegir su mesa y el nombre pasa a ser opcional.', sel);
    } else if (t === 'domicilio') {
      const env = document.createElement('input'); env.type = 'number'; env.min = '0'; env.max = '9999'; env.step = '0.5'; env.value = String(cfg.envio || ''); env.placeholder = '0'; env.addEventListener('input', () => { cfg.envio = Number(env.value) || 0; });
      fila('Costo de envío', 'Cargo fijo por llevar el pedido a domicilio. 0 = sin costo de envío.', env);
      const gr = document.createElement('input'); gr.type = 'number'; gr.min = '0'; gr.max = '99999'; gr.step = '1'; gr.value = String(cfg.envioGratis || ''); gr.placeholder = 'Sin envío gratis'; gr.addEventListener('input', () => { cfg.envioGratis = Number(gr.value) || 0; });
      fila('Envío gratis desde', 'Si lo que compra el cliente llega a este monto, el envío no se cobra. 0 = nunca es gratis.', gr);
      const ub = document.createElement('input'); ub.type = 'checkbox'; ub.checked = !!cfg.ubicacion; ub.addEventListener('change', () => { cfg.ubicacion = ub.checked; });
      fila('Pedir ubicación GPS al cliente', 'Muestra al cliente un botón para enviar su ubicación al pedir a domicilio.', ub);
    }
    return c;
  };
  for (const [t, txt] of Object.entries(TIPOS_TXT)) {
    const f = el('div', 'su-c-hijo');
    const fila = el('div', 'su-c-fila'); const cb = document.createElement('input'); cb.type = 'checkbox';
    const tieneSub = t === 'aqui' || t === 'domicilio';
    const flecha = el('span', 'su-c-flecha', tieneSub ? (sfCfgAbierto.has(t) ? '▾' : '▸') : '');
    const s = tieneSub ? sub(t) : null; if (s) s.hidden = !sfCfgAbierto.has(t);
    if (tieneSub) { flecha.tabIndex = 0; flecha.setAttribute('role', 'button'); const alt = () => { if (sfCfgAbierto.has(t)) sfCfgAbierto.delete(t); else sfCfgAbierto.add(t); s.hidden = !sfCfgAbierto.has(t); flecha.textContent = s.hidden ? '▸' : '▾'; }; flecha.addEventListener('click', alt); flecha.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); alt(); } }); }
    cb.addEventListener('change', () => { if (cb.checked) sfTipos.add(t); else if (sfTipos.size > 1) sfTipos.delete(t); else { cb.checked = true; avisar('Deja al menos un tipo de pedido activo.', true); } sync(); });
    fila.append(flecha, cb, el('span', 'su-c-nom', txt)); f.append(fila); if (s) f.append(s); cuerpo.append(f); filas.push({ t, cb });
  }
  sync();
}

/* ---- Quién la atiende ---- */
function sfGenteResumen() {
  const n = sfGrupos.reduce((a, g) => a + g.hijos.filter((h) => h.marcado).length, 0) + sfNuevos.length;
  $('sf-gente-sum').textContent = n === 0 ? 'Asignar después' : `${n} ${n === 1 ? 'persona' : 'personas'}`;
}
function sfPintarGente() {
  const caja = $('sf-gente'); caja.replaceChildren();
  const ROL_ORDEN = ['gerente', 'caja', 'mesero', 'taquero', 'repartidor'];
  const roles = ROL_ORDEN.filter((r) => sfRoles.includes(r));
  sfGrupos = roles.map((rol) => ({
    id: rol, nombre: ROL_TEXTO[rol] || rol,
    hijos: sfPersonal.filter((u) => u.rol === rol && u.activo).map((u) => ({ id: String(u.id), nombre: u.nombre, nota: u.sucursal ? u.sucursal : '', marcado: !!u.__marcado, u })),
  })).filter((g) => g.hijos.length);
  if (sfGrupos.length) {
    const arbol = arbolSel({ raiz: 'Personal que ya existe', grupos: sfGrupos, dato: 'sfg', porGrupoTxt: 'por puesto', alCambiar: () => { for (const g of sfGrupos) for (const h of g.hijos) h.u.__marcado = !!h.marcado; sfGenteResumen(); } });
    caja.append(arbol.nodo);
  }
  const lista = el('div', 'su-nuevos');
  for (const [i, n] of sfNuevos.entries()) {
    const c = el('span', 'chip', `${n.nombre} · ${ROL_TEXTO[n.rol] || n.rol}${n.correo ? ' · ' + n.correo : ''} `); const x = el('button', 'btn chico peligro', '✕'); x.type = 'button'; x.title = 'Quitar';
    x.addEventListener('click', () => { sfNuevos.splice(i, 1); sfPintarGente(); });
    c.append(x); lista.append(c);
  }
  if (sfNuevos.length) caja.append(lista);
  sfFormNuevo(caja, roles, async (n) => { sfNuevos.push(n); sfPintarGente(); }, sfNuevos.length === 0 && sfGrupos.length === 0);
  sfGenteResumen();
}

/** Prepara el formulario de alta: valores heredados de la empresa y personal disponible. */
async function sfPrepararAlta() {
  sfDesmontarEditor(); sfBorrReset(); sfNuevos = []; sfPersonal = []; sfRoles = []; sfCorreoListo = false; sfCfgAbierto = new Set();
  sfTiposBase = ['aqui', 'llevar', 'recoger']; sfMixtoBase = false;
  sfTiposCfg = { mesa: 'no', envio: 0, envioGratis: 0, ubicacion: false }; sfTiposCfgBase = JSON.stringify(sfTiposCfg);
  sfTipos = new Set(sfTiposBase); sfPintarTipos();
  $('sf-mesas-ini').value = ''; sfModo('solo');
  $('sf-m-zonas').hidden = !planoDisponible();   // sin el módulo de plano, solo mesas
  $('sf-gente-sum').textContent = 'Asignar después'; $('sf-gente').replaceChildren();
  $('sf-carta').open = false;
  try {
    const [cc, us] = await Promise.all([pedir(API + 'admin/cliente-config.php'), pedir(API + 'admin/usuarios.php')]);
    if (sucEdit) return;   // mientras tanto abrieron otra cosa
    const g = cc.general || {};
    sfTiposBase = g.modalidades || sfTiposBase; sfMixtoBase = !!g.mixto;
    sfTiposCfg = { mesa: g.mesa || 'no', envio: g.envio || 0, envioGratis: g.envioGratis || 0, ubicacion: !!g.ubicacion }; sfTiposCfgBase = JSON.stringify(sfTiposCfg);
    sfTipos = new Set(sfTiposBase); sfPintarTipos();
    sfPersonal = us.usuarios.filter((u) => u.rol !== 'admin'); sfRoles = us.roles; sfCorreoListo = !!us.correo_listo;
    sfPintarGente();
  } catch (err) { $('sf-error').textContent = err.message; }
}

/** Crea las zonas, las mesas y su acomodo tal como se armaron en el borrador, y activa el plano de la sucursal. */
async function sfArmarPlano(id) {
  const zs = sfBorr.zonas, ms0 = sfBorr.mesas;
  let est = null;
  for (const z of zs) est = await enviarJson(API + 'admin/plano.php', { accion: 'zona_crear', sucursal_id: id, nombre: z.nombre });
  const idZona = new Map(((est && est.zonas) || []).map((z) => [z.nombre, z.id]));
  if (ms0.length > 0) await enviarJson(API + 'admin/mesas.php', { accion: 'lote', sucursal_id: id, prefijo: 'Mesa', desde: 1, hasta: ms0.length });
  const porNombre = new Map((await pedir(API + 'admin/mesas.php?sucursal=' + id)).mesas.map((m) => [m.nombre, m.id]));
  const lista = [];
  for (const m of ms0) {
    const mid = porNombre.get('Mesa ' + m.nombre); if (!mid) continue;
    const z = zs.find((x) => x.id === m.zona_id);
    lista.push({ id: mid, zona_id: idZona.get(z.nombre), x: m.x, y: m.y, forma: m.forma, rotacion: m.forma !== 'redonda' ? (m.rotacion || 0) : 0, ancho_cm: m.ancho_cm || null, alto_cm: m.forma === 'rectangular' ? (m.alto_cm || null) : null });
  }
  const zonasCfg = zs.map((z) => ({ id: idZona.get(z.nombre), poligono: sfBorr.poli.get(z.id) || null, ancho_m: sfBorr.ancho.get(z.id) || 10, alto_m: sfBorr.alto.get(z.id) || null })).filter((z) => z.id);
  await enviarJson(API + 'admin/plano.php', { accion: 'guardar', sucursal_id: id, mesas: lista, zonas: zonasCfg });
  await enviarJson(API + 'admin/plano.php', { accion: 'activar', ambito: 'sucursal', sucursal_id: id, activo: true });
}

/** Crea la sucursal y, en cadena, sus mesas, tipos de pedido y personal. */
async function sfCrear(nombre, direccion) {
  $('sf-error').textContent = '';
  const zonasModo = sfModoMesas === 'zonas';
  const mesasN = sfMesasTotal();
  const carta = (document.querySelector('input[name="su-carta"]:checked') || {}).value || 'general';
  let id;
  try {
    const r = await enviarJson(API + 'admin/sucursales.php', { accion: 'crear', nombre, direccion, telefono: $('sf-telefono').value.trim(), carta, principal: $('sf-principal').checked });
    id = r && r.id;
  } catch (err) { $('sf-error').textContent = err.message; return false; }
  const fallos = [];
  const paso = async (txt, fn) => { try { await fn(); } catch (err) { fallos.push(`${txt}: ${err.message}`); } };
  if (id && mesasN > 0) {
    if (zonasModo) await paso('Plano y mesas', () => sfArmarPlano(id));
    else await paso('Mesas', () => enviarJson(API + 'admin/mesas.php', { accion: 'lote', sucursal_id: id, prefijo: 'Mesa', desde: 1, hasta: mesasN }));
  }
  if (id && sfTiposCambiaron()) await paso('Tipos de pedido', () => enviarJson(API + 'admin/cliente-config.php', { accion: 'tipos', ambito: 'sucursal', sucursal_id: id, modalidades: [...sfTipos], mixto: sfMixtoBase && sfTipos.has('aqui') && sfTipos.has('llevar'), mesa: sfTiposCfg.mesa, envio: sfTiposCfg.envio, envio_gratis: sfTiposCfg.envioGratis, ubicacion: sfTiposCfg.ubicacion }));
  if (id) {
    for (const n of sfNuevos) await paso(`Usuario ${n.nombre}`, () => enviarJson(API + 'admin/usuarios.php', n.correo
      ? { accion: 'invitar', nombre: n.nombre, correo: n.correo, rol: n.rol, sucursal_id: id }
      : { accion: 'crear', nombre: n.nombre, usuario: n.usuario, password: n.password, rol: n.rol, sucursal_id: id }));
    for (const g of sfGrupos) for (const h of g.hijos) if (h.marcado) {
      const u = h.u, principal = u.sucursal_id || id;
      await paso(`Asignar a ${u.nombre}`, () => enviarJson(API + 'admin/usuarios.php', { accion: 'editar', id: u.id, nombre: u.nombre, rol: u.rol, activo: u.activo, sucursal_id: principal, sucursales_extra: [...new Set([...(u.sucursales_extra || []), ...(u.sucursal_id ? [id] : [])])] }));
    }
  }
  avisar(fallos.length ? 'Sucursal creada, pero algo no se pudo completar' : 'Sucursal creada');
  await cargarSucursales();
  sfDesmontarEditor(); sfBorrReset();
  const nueva = sucDatos.find((x) => x.id === id);
  if (nueva) seleccionarSuc(nueva, mesasN > 0 || !fallos.length ? 'mesas' : 'datos'); else { sfCreando = false; seleccionarSuc(sucDatos[0] || null); }
  if (fallos.length) $('sf-error').textContent = fallos.join(' · ');
  return true;
}

/* ---- Edición de una sucursal existente: tipos de pedido (con Guardar) y personal (al momento) ---- */
let sfTiposListo = 0;   // id de la sucursal cuyos tipos de pedido están cargados para editar
function sfTiposCambiaron() { return !(sfTipos.size === sfTiposBase.length && sfTiposBase.every((t) => sfTipos.has(t)) && JSON.stringify(sfTiposCfg) === sfTiposCfgBase); }
async function sfCargarTiposEdicion(s) {
  sfTiposListo = 0; sfCfgAbierto = new Set();
  try {
    const cc = await pedir(API + 'admin/cliente-config.php');
    if (!sucEdit || sucEdit.id !== s.id) return;
    const e = (cc.sucursales.find((x) => x.id === s.id) || {}).efectivo || {};
    sfTiposBase = e.modalidades || ['aqui', 'llevar', 'recoger']; sfMixtoBase = !!e.mixto;
    sfTiposCfg = { mesa: e.mesa || 'no', envio: e.envio || 0, envioGratis: e.envioGratis || 0, ubicacion: !!e.ubicacion }; sfTiposCfgBase = JSON.stringify(sfTiposCfg);
    sfTipos = new Set(sfTiposBase); sfPintarTipos(); sfTiposListo = s.id;
  } catch (err) { $('sf-error').textContent = err.message; }
}
async function sfGuardarTipos() {
  if (!sucEdit || sfTiposListo !== sucEdit.id || !sfTiposCambiaron()) return true;
  try {
    await enviarJson(API + 'admin/cliente-config.php', { accion: 'tipos', ambito: 'sucursal', sucursal_id: sucEdit.id, modalidades: [...sfTipos], mixto: sfMixtoBase && sfTipos.has('aqui') && sfTipos.has('llevar'), mesa: sfTiposCfg.mesa, envio: sfTiposCfg.envio, envio_gratis: sfTiposCfg.envioGratis, ubicacion: sfTiposCfg.ubicacion });
    sfTiposBase = [...sfTipos]; sfTiposCfgBase = JSON.stringify(sfTiposCfg);
    return true;
  } catch (err) { $('sf-error').textContent = err.message; return false; }
}

/** Formulario «＋ Crear usuario»: en el alta solo reúne a la persona; al editar la crea al momento. */
function sfFormNuevo(caja, roles, alAgregar, abierto) {
  const form = el('div', 'su-nuevo-form'); form.hidden = !abierto;
  const campo = (et, tipo, ph, extra = {}) => { const l = el('label', '', et); const i = document.createElement('input'); i.type = tipo; i.placeholder = ph; Object.assign(i, extra); l.append(i); form.append(l); return i; };
  const nom = campo('Nombre', 'text', 'Ej. Ana Pérez', { maxLength: 80 });
  const lr = el('label', '', 'Puesto'); const rolSel = document.createElement('select');
  for (const r of roles) { const o = document.createElement('option'); o.value = r; o.textContent = r === 'gerente' ? 'Gerente (administra su sucursal)' : ROL_TEXTO[r]; rolSel.append(o); }
  rolSel.value = roles.includes('gerente') ? 'gerente' : (roles[0] || ''); lr.append(rolSel); form.append(lr);
  let correo = null, usr = null, pw = null;
  if (sfCorreoListo) { correo = campo('Correo', 'email', 'ana@correo.com', { maxLength: 150 }); form.append(el('small', 'ayuda ancho', 'Le llega un correo para que ella o él cree su contraseña.')); }
  else { usr = campo('Usuario para entrar', 'text', 'ana.perez', { maxLength: 40, autocomplete: 'off' }); pw = campo('Contraseña', 'password', 'Mínimo 8 caracteres', { autocomplete: 'new-password' }); }
  const acc = el('div', 'ancho'); const err = el('span', 'msg-error', ''); err.setAttribute('role', 'alert');
  const cancelar = el('button', 'btn chico', 'Cancelar'); cancelar.type = 'button';
  const ok = el('button', 'btn chico principal', 'Agregar persona'); ok.type = 'button';
  acc.append(err, cancelar, ok); form.append(acc);
  const abrir = el('button', 'btn chico', '＋ Crear usuario'); abrir.type = 'button'; abrir.hidden = !form.hidden;
  abrir.addEventListener('click', () => { form.hidden = false; abrir.hidden = true; nom.focus(); });
  cancelar.addEventListener('click', () => { form.hidden = true; abrir.hidden = false; err.textContent = ''; });
  ok.addEventListener('click', async () => {
    const n = nom.value.trim();
    if (!n) { err.textContent = 'Escribe el nombre.'; return; }
    let nuevo;
    if (correo) {
      const c = correo.value.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c)) { err.textContent = 'Escribe un correo válido.'; return; }
      if (sfNuevos.some((x) => x.correo === c) || sfPersonal.some((x) => x.correo === c)) { err.textContent = 'Ese correo ya está en uso.'; return; }
      nuevo = { nombre: n, correo: c, rol: rolSel.value };
    } else {
      const u = usr.value.trim().toLowerCase();
      if (!/^[a-z0-9._-]{3,40}$/.test(u)) { err.textContent = 'Usuario: 3 a 40 caracteres, letras sin acento, números, punto, guion o guion bajo.'; return; }
      if (pw.value.length < 8) { err.textContent = 'La contraseña debe tener al menos 8 caracteres.'; return; }
      if (sfNuevos.some((x) => x.usuario === u) || sfPersonal.some((x) => x.usuario === u)) { err.textContent = 'Ese usuario ya existe. Elige otro.'; return; }
      nuevo = { nombre: n, usuario: u, password: pw.value, rol: rolSel.value };
    }
    err.textContent = '';
    try { await alAgregar(nuevo); } catch (e) { err.textContent = e.message; }
  });
  caja.append(abrir, form);
}
const sfCuerpoUsuario = (n, sid) => (n.correo ? { accion: 'invitar', nombre: n.nombre, correo: n.correo, rol: n.rol, sucursal_id: sid } : { accion: 'crear', nombre: n.nombre, usuario: n.usuario, password: n.password, rol: n.rol, sucursal_id: sid });

/** Pestaña «Personal» de una sucursal existente: quién la atiende, quitar, asignar a alguien o crear un usuario. */
async function sfPersonalEdicion() {
  const s = sucEdit; if (!s || esGerente) return;
  const us = await pedir(API + 'admin/usuarios.php');
  if (!sucEdit || sucEdit.id !== s.id) return;
  sfPersonal = us.usuarios.filter((u) => u.rol !== 'admin'); sfRoles = us.roles; sfCorreoListo = !!us.correo_listo; sfNuevos = [];
  const caja = $('sf-gente'); caja.replaceChildren();
  const aqui = sfPersonal.filter((u) => u.sucursal_id === s.id || (u.sucursales_extra || []).includes(s.id));
  const otros = sfPersonal.filter((u) => !aqui.includes(u) && u.activo);
  $('sf-gente-sum').textContent = aqui.length ? `${aqui.length} ${aqui.length === 1 ? 'persona atiende' : 'personas atienden'} esta sucursal.` : 'Aún no hay personal en esta sucursal.';
  const lista = el('div', 'su-pers');
  for (const u of aqui) {
    const f = el('div', 'su-pers-fila');
    f.append(el('span', 'su-pers-nom', u.nombre), el('span', 'chip', ROL_TEXTO[u.rol] || u.rol), ...(u.activo ? [] : [el('span', 'chip sin', 'Inactivo')]), ...(u.sucursal_id === s.id && (u.sucursales_extra || []).length ? [el('span', 'chip', 'Su sucursal principal')] : []));
    const q = el('button', 'btn chico peligro', 'Quitar'); q.type = 'button'; q.title = 'Quitar de esta sucursal';
    q.addEventListener('click', async () => {
      const extras = (u.sucursales_extra || []).filter((x) => x !== s.id);
      let principal = u.sucursal_id;
      if (u.sucursal_id === s.id) { if (!extras.length) { $('sf-error').textContent = `${u.nombre} solo trabaja aquí. Cámbialo de sucursal en Usuarios para poder quitarlo.`; return; } principal = extras.shift(); }
      if (!(await confirmar(`¿Quitar a ${u.nombre} de «${s.nombre}»?`, { si: 'Quitar', peligro: true }))) return;
      $('sf-error').textContent = '';
      try { await enviarJson(API + 'admin/usuarios.php', { accion: 'editar', id: u.id, nombre: u.nombre, rol: u.rol, activo: u.activo, sucursal_id: principal, sucursales_extra: extras }); avisar('Persona quitada de la sucursal'); await cargarSucursales(); await sfPersonalEdicion(); } catch (err) { $('sf-error').textContent = err.message; }
    });
    f.append(q); lista.append(f);
  }
  if (aqui.length) caja.append(lista);
  // Asignar a alguien que ya existe
  const roles = ['gerente', 'caja', 'mesero', 'taquero', 'repartidor'].filter((r) => sfRoles.includes(r));
  const grupos = roles.map((rol) => ({ id: rol, nombre: ROL_TEXTO[rol] || rol, hijos: otros.filter((u) => u.rol === rol).map((u) => ({ id: String(u.id), nombre: u.nombre, nota: u.sucursal || '', marcado: false, u })) })).filter((g) => g.hijos.length);
  if (grupos.length) {
    caja.append(el('h4', 'su-sub-t', 'Asignar personal que ya existe'));
    const btn = el('button', 'btn chico principal', 'Asignar a esta sucursal'); btn.type = 'button'; btn.disabled = true;
    const arbol = arbolSel({ raiz: 'Personal de otras sucursales', grupos, dato: 'sfp', porGrupoTxt: 'por puesto', alCambiar: () => { const n = grupos.reduce((a, g) => a + g.hijos.filter((h) => h.marcado).length, 0); btn.disabled = n === 0; btn.textContent = n ? `Asignar a esta sucursal (${n})` : 'Asignar a esta sucursal'; } });
    caja.append(arbol.nodo, btn);
    btn.addEventListener('click', async () => {
      $('sf-error').textContent = ''; btn.disabled = true;
      try {
        for (const g of grupos) for (const h of g.hijos) if (h.marcado) { const u = h.u; await enviarJson(API + 'admin/usuarios.php', { accion: 'editar', id: u.id, nombre: u.nombre, rol: u.rol, activo: u.activo, sucursal_id: u.sucursal_id || s.id, sucursales_extra: [...new Set([...(u.sucursales_extra || []), ...(u.sucursal_id ? [s.id] : [])])] }); }
        avisar('Personal asignado'); await cargarSucursales(); await sfPersonalEdicion();
      } catch (err) { $('sf-error').textContent = err.message; await sfPersonalEdicion(); }
    });
  }
  caja.append(el('h4', 'su-sub-t', 'Crear un usuario nuevo para esta sucursal'));
  sfFormNuevo(caja, roles, async (n) => { await enviarJson(API + 'admin/usuarios.php', sfCuerpoUsuario(n, s.id)); avisar('Persona agregada'); await cargarSucursales(); await sfPersonalEdicion(); }, false);
}


/* ---- Pestaña «Mesas y zonas» ---- */
const planoDisponible = () => { const b = $('btn-plano'); return !!b && !b.hidden && !b.classList.contains('mod-off') && !b.closest('[hidden]'); };

/** Con el módulo del plano apagado solo se ve la lista de mesas, con un aviso y un atajo a donde se enciende. */
async function pintarMesas(caja, s) {
  await pintarMesasBase(caja, s);
  if (!sucEdit || sucEdit.id !== s.id || planoDisponible()) return;
  const aviso = el('div', 'aviso-plano');
  aviso.style.cssText = 'display:flex;align-items:center;gap:8px;width:100%;box-sizing:border-box;border:1px solid var(--border-strong, #ccc);border-radius:10px;padding:9px 12px;margin:0 0 10px;font-size:13px;color:var(--text-secondary, #555);background:var(--surface-1, #fafafa)';
  aviso.append(el('span', '', 'ⓘ'));
  const texto = el('span', '', 'Para acomodar tus mesas por zonas en un plano, enciende «Plano de mesas» en ');
  if (esGerente) texto.append('Centro de ajustes → Sucursales y mesas (pídeselo al administrador).');
  else {
    const a = el('a', '', 'Centro de ajustes → Sucursales y mesas'); a.href = '#'; a.style.cssText = 'color:#0F6E56;font-weight:600;text-decoration:underline;cursor:pointer';
    a.addEventListener('click', (ev) => { ev.preventDefault(); $('btn-suc-ajustes').click(); });
    texto.append(a, '.');
  }
  aviso.append(texto);
  caja.prepend(aviso);
}

async function pintarMesasBase(caja, s) {
  const [r, pl2] = await Promise.all([
    pedir(API + 'admin/mesas.php?sucursal=' + s.id),
    planoDisponible() ? pedir(API + 'admin/plano.php?sucursal=' + s.id).catch(() => null) : Promise.resolve(null),
  ]);
  if (!sucEdit || sucEdit.id !== s.id) return;
  plParkear();
  caja.replaceChildren();
  // Con el plano disponible y al menos una zona, todo se edita en el editor de zonas y plano
  if (pl2 && (pl2.zonas || []).length) {
    plBorrador = false;
    plAplicar(pl2, plSucio && !!pl && pl.sucursal === s.id);
    caja.append(plPanel); plPanel.hidden = false;
    return;
  }
  const conZonas = !!pl2 && (pl2.activo || (pl2.zonas || []).length > 0);

  // Zonas (solo con el plano disponible): filtran las mesas y se pueden agregar desde aquí
  if (pl2) {
    const fila = el('div', 'su-zonas');
    const chips = el('div', 'su-zonas-chips');
    const mk = (txt, id) => { const b = el('button', 'su-zona' + (sucZona === id ? ' on' : ''), txt); b.type = 'button'; b.addEventListener('click', () => { sucZona = id; pintarMesas(caja, s).catch((e) => { $('sf-error').textContent = e.message; }); }); return b; };
    if (conZonas) {
      chips.append(mk('Todas', null));
      for (const z of pl2.zonas) chips.append(mk(z.nombre, z.id));
      chips.append(mk('Sin zona', 0));
    }
    const nz = el('button', 'btn chico', '＋ Zona'); nz.type = 'button';
    nz.addEventListener('click', async () => {
      const nombre = await pedirTexto('Nombre de la zona (ej. Terraza, Salón, Piso 1)');
      if (!nombre || !nombre.trim()) return;
      await accionSucursal('admin/plano.php', { accion: 'zona_crear', sucursal_id: s.id, nombre: nombre.trim() }, 'Zona creada');
    });
    fila.append(chips, nz);
    caja.append(fila);
  }

  // Sin mesas todavía: tarjeta de inicio (solo mesas, o por zonas con plano)
  if (!r.mesas.length) {
    caja.replaceChildren();
    const tarjeta = el('div', 'mv-vacio');
    tarjeta.append(el('strong', 'mv-tit', 'Aún no hay mesas en esta sucursal'), el('span', 'ayuda', 'Elige cómo quieres organizarlas; después puedes cambiarlo.'));
    const ops = el('div', 'mv-ops'); tarjeta.append(ops);
    const cuerpo = el('div', 'mv-cuerpo'); tarjeta.append(cuerpo);
    const op = (id, tit, txt) => { const b = el('button', 'mv-op', ''); b.type = 'button'; b.dataset.id = id; b.append(el('b', '', tit), el('small', '', txt)); return b; };
    const bSolo = op('solo', 'Solo mesas', 'Una lista sencilla: Mesa 1, Mesa 2… El mesero elige de la lista.');
    ops.append(bSolo);
    let bZonas = null;
    if (pl2) { bZonas = op('zonas', 'Mesas por zonas (plano)', 'Dibujas Patio, Salón, Terraza… y acomodas cada mesa en su lugar.'); ops.append(bZonas); }
    const pintarCuerpo = (modo) => {
      for (const b of ops.children) b.classList.toggle('on', b.dataset.id === modo);
      cuerpo.replaceChildren();
      if (modo === 'zonas') {
        const nz = el('button', 'btn principal', '＋ Crear mi primera zona'); nz.type = 'button';
        nz.addEventListener('click', async () => {
          const nombre = await pedirTexto('Nombre de la zona (ej. Terraza, Salón, Piso 1)');
          if (!nombre || !nombre.trim()) return;
          if (await accionSucursal('admin/plano.php', { accion: 'zona_crear', sucursal_id: s.id, nombre: nombre.trim() }, 'Zona creada')) {
            // el plano nace con 2 mesas de ejemplo en la zona
            try {
              await enviarJson(API + 'admin/mesas.php', { accion: 'lote', sucursal_id: s.id, prefijo: 'Mesa', desde: 1, hasta: 2 });
              await sfPintarTab();
            } catch (err) { $('sf-error').textContent = err.message; }
          }
        });
        cuerpo.append(nz);
        return;
      }
      const lote = el('form', 'mv-fila');
      const n = document.createElement('input'); n.type = 'number'; n.min = '1'; n.max = '500'; n.value = '8'; n.required = true; n.setAttribute('aria-label', 'Cuántas mesas');
      const sub = el('small', 'ayuda', '');
      const sync = () => { const v = Math.max(1, Math.trunc(Number(n.value) || 1)); sub.textContent = v === 1 ? 'Mesa 1' : `Mesa 1 a Mesa ${v}`; };
      n.addEventListener('input', sync); sync();
      const bc = el('button', 'btn principal', 'Crear mesas'); bc.type = 'submit';
      lote.append(el('span', '', 'Crear'), n, el('span', '', 'mesas'), sub, bc);
      lote.addEventListener('submit', (ev) => { ev.preventDefault(); accionSucursal('admin/mesas.php', { accion: 'lote', sucursal_id: s.id, prefijo: 'Mesa ', desde: 1, hasta: Math.max(1, Math.trunc(Number(n.value) || 1)) }, 'Mesas creadas'); });
      const uno = el('form', 'mv-fila mv-uno');
      const nom = document.createElement('input'); nom.type = 'text'; nom.maxLength = 30; nom.placeholder = '¿Prefieres una a una? Nombre (ej. Terraza 2)'; nom.required = true;
      const b1 = el('button', 'btn', '＋ Mesa'); b1.type = 'submit';
      uno.append(nom, b1);
      uno.addEventListener('submit', (ev) => { ev.preventDefault(); accionSucursal('admin/mesas.php', { accion: 'crear', sucursal_id: s.id, nombre: nom.value.trim() }, 'Mesa agregada'); });
      cuerpo.append(lote, uno);
    };
    for (const b of ops.children) b.addEventListener('click', () => pintarCuerpo(b.dataset.id));
    pintarCuerpo('solo');
    caja.append(tarjeta);
    return;
  }

  const visibles = r.mesas.filter((m) => {
    if (!conZonas || sucZona === null) return true;
    const zid = (pl2.zonas.find((z) => z.nombre === m.zona) || {}).id || 0;
    return zid === sucZona;
  });
  const rejilla = el('div', 'mesas-rejilla mv-lista');
  for (const m of visibles) {
    const chip = el('span', 'mesa-chip' + (m.activa ? '' : ' inactiva'));
    const nombre = document.createElement('input');
    nombre.type = 'text'; nombre.value = sfRenombres.has(m.id) ? sfRenombres.get(m.id) : m.nombre; nombre.maxLength = 30; nombre.setAttribute('aria-label', 'Nombre de la mesa');
    nombre.addEventListener('input', () => {   // el nuevo nombre queda pendiente hasta pulsar «Guardar»
      const v = nombre.value.trim();
      if (v === m.nombre || v === '') sfRenombres.delete(m.id); else sfRenombres.set(m.id, v);
      acActualizar();
    });
    if (conZonas) chip.title = m.zona ? 'Zona: ' + m.zona : 'Sin ubicar en el plano';
    const act = el('button', 'btn chico', m.activa ? 'Ocultar' : 'Mostrar');
    act.type = 'button';
    act.addEventListener('click', () => accionSucursal('admin/mesas.php', { accion: 'activar', id: m.id, activa: !m.activa }));
    const del = el('button', 'btn chico peligro', '✕');
    del.type = 'button'; del.title = 'Eliminar mesa';
    del.addEventListener('click', async () => {
      if (await confirmar(`¿Eliminar la ${m.nombre}? Los pedidos anteriores conservan el nombre.`, { si: 'Eliminar', no: 'Volver', peligro: true })) {
        accionSucursal('admin/mesas.php', { accion: 'eliminar', id: m.id });
      }
    });
    chip.append(nombre, ...(conZonas && m.zona ? [el('span', 'chip', m.zona)] : []), act, del);
    rejilla.append(chip);
  }
  if (!visibles.length) rejilla.append(el('p', 'ayuda', 'No hay mesas en esta zona.'));
  caja.append(rejilla);

  // Agregar más mesas: mismo estilo que la tarjeta de inicio, plegado para no ocupar espacio
  const sig = Math.max(0, ...r.mesas.map((m) => Number((/(\d+)\s*$/.exec(m.nombre) || [])[1]) || 0)) + 1;
  const det = el('details', 'mv-agregar');
  det.append(el('summary', 'btn', '＋ Agregar mesas'));
  const cuerpo = el('div', 'mv-vacio mv-cuerpo');
  const lote = el('form', 'mv-fila');
  const n = document.createElement('input'); n.type = 'number'; n.min = '1'; n.max = '500'; n.value = '5'; n.required = true; n.setAttribute('aria-label', 'Cuántas mesas');
  const sub = el('small', 'ayuda', '');
  const sync = () => { const v = Math.max(1, Math.trunc(Number(n.value) || 1)); sub.textContent = v === 1 ? `Mesa ${sig}` : `Mesa ${sig} a Mesa ${sig + v - 1}`; };
  n.addEventListener('input', sync); sync();
  const bc = el('button', 'btn principal', 'Crear mesas'); bc.type = 'submit';
  lote.append(el('span', '', 'Agregar'), n, el('span', '', 'mesas'), sub, bc);
  lote.addEventListener('submit', (ev) => { ev.preventDefault(); accionSucursal('admin/mesas.php', { accion: 'lote', sucursal_id: s.id, prefijo: 'Mesa ', desde: sig, hasta: sig + Math.max(1, Math.trunc(Number(n.value) || 1)) - 1 }, 'Mesas creadas'); });
  const uno = el('form', 'mv-fila mv-uno');
  const nom = document.createElement('input'); nom.type = 'text'; nom.maxLength = 30; nom.placeholder = '¿Prefieres una a una? Nombre (ej. Terraza 2)'; nom.required = true;
  const b1 = el('button', 'btn', '＋ Mesa'); b1.type = 'submit';
  uno.append(nom, b1);
  uno.addEventListener('submit', (ev) => { ev.preventDefault(); accionSucursal('admin/mesas.php', { accion: 'crear', sucursal_id: s.id, nombre: nom.value.trim() }, 'Mesa agregada'); });
  cuerpo.append(lote, uno); det.append(cuerpo);
  caja.append(det);

}

/* ---- Pestaña «Enlace y QR»: dos subsecciones, «QR sucursal» y «QR mesas» ---- */
let subQrActual = 'sucursal';
/* Cambios de «Enlace y QR» sin guardar: nada se guarda solo, todo espera al botón «Guardar» de arriba. `base` = lo guardado, `pend` = lo editado. */
const qrBase = { sid: 0, cfg: null, wa: null, pedidos: null };
let qrPend = { sid: 0, cfg: null, wa: null, pedidos: null };
const qrLimpiar = () => { qrPend = { sid: 0, cfg: null, wa: null, pedidos: null }; };
const mismo = (x, y) => JSON.stringify(x) === JSON.stringify(y);
function qrSucio() {
  if (!sucEdit || qrPend.sid !== sucEdit.id || qrBase.sid !== sucEdit.id) return false;
  return (qrPend.cfg !== null && !mismo(qrPend.cfg, qrBase.cfg)) || (qrPend.wa !== null && qrBase.wa !== null && !mismo(qrPend.wa, qrBase.wa)) || (qrPend.pedidos !== null && qrPend.pedidos !== qrBase.pedidos);
}
function qrPrepararSuc(sid) { if (qrPend.sid !== sid) { qrPend = { sid, cfg: null, wa: null, pedidos: null }; } if (qrBase.sid !== sid) Object.assign(qrBase, { sid, cfg: null, wa: null, pedidos: null }); }
async function qrGuardar() {
  if (!qrSucio()) return true;
  const sid = sucEdit.id;
  try {
    if (qrPend.cfg !== null && !mismo(qrPend.cfg, qrBase.cfg)) { const x = await enviarJson(API + 'admin/qr-mesas.php', { accion: 'config', sucursal_id: sid, ...qrPend.cfg }); qrBase.cfg = x.cfg; qrPend.cfg = { ...x.cfg }; }
    if (qrPend.wa !== null && qrBase.wa !== null && !mismo(qrPend.wa, qrBase.wa)) { const x = await enviarJson(API + 'admin/qr-mesas.php', { accion: 'whatsapp', sucursal_id: sid, ...qrPend.wa }); qrBase.wa = x.wa; qrPend.wa = { ...x.wa }; }
    if (qrPend.pedidos !== null && qrPend.pedidos !== qrBase.pedidos) {
      await enviarJson(API + 'admin/cliente-pedidos.php', { accion: 'sucursal', sucursal_id: sid, activo: qrPend.pedidos });
      qrBase.pedidos = qrPend.pedidos; const f = sucPedidosQr && sucPedidosQr.sucursales.find((x) => x.id === sid); if (f) f.activo = qrPend.pedidos;
    }
  } catch (err) { $('sf-error').textContent = err.message; return false; }
  return true;
}
const pedidosQrActivo = (sid) => {
  const f = sucPedidosQr && sucPedidosQr.sucursales.find((x) => x.id === sid);
  return qrPend.sid === sid && qrPend.pedidos !== null ? qrPend.pedidos : !!(f && f.activo);
};
const enlaceDeSucursal = (s) => location.origin + location.pathname.replace(/admin(\/.*)?$/, '') + (s.slug || '') + '/';
function infoTip(texto) { const t = el('span', 'tip', 'i'); t.tabIndex = 0; t.dataset.tip = texto; return t; }

function pintarEnlace(caja, s) {
  qrPrepararSuc(s.id);
  const f0 = sucPedidosQr && sucPedidosQr.sucursales.find((x) => x.id === s.id);
  if (f0) qrBase.pedidos = !!f0.activo;
  caja.replaceChildren();
  const seg = el('div', 'ja-seg');
  const cuerpo = el('div', 'su-qr-cuerpo');
  const botones = [['sucursal', 'QR sucursal'], ['mesas', 'QR mesas']].map(([v, tx]) => { const b = el('button', '', tx); b.type = 'button'; b.dataset.v = v; return b; });
  const mostrar = (v) => {
    subQrActual = v;
    for (const b of botones) b.classList.toggle('on', b.dataset.v === v);
    cuerpo.replaceChildren();
    (v === 'mesas' ? pintarQrMesas : pintarQrSucursal)(cuerpo, s);
  };
  for (const b of botones) b.addEventListener('click', () => mostrar(b.dataset.v));
  seg.append(...botones);
  caja.append(seg, cuerpo);
  mostrar(subQrActual);
}

function pintarQrSucursal(caja, s) {
  const enlace = enlaceDeSucursal(s);
  const campo = document.createElement('input');
  campo.type = 'text'; campo.readOnly = true; campo.value = enlace; campo.setAttribute('aria-label', 'Enlace QR para menú de sucursal');
  campo.addEventListener('focus', () => campo.select());
  const copiar = el('button', 'btn chico', 'Copiar enlace'); copiar.type = 'button';
  copiar.addEventListener('click', async () => { try { await navigator.clipboard.writeText(enlace); avisar('Enlace copiado'); } catch { campo.select(); } });
  const fila = el('div', 'su-qr'); fila.append(campo, copiar);
  const izq = el('div', 'su-campo');
  const et0 = el('span', 'su-etq', 'Enlace para el menú de esta sucursal ');
  et0.append(infoTip('El cliente lo escanea con su celular y ve el menú o levanta pedidos en esta sucursal. No cambia aunque cambies el nombre, así los QR ya impresos siguen sirviendo.'));
  izq.append(et0, fila);
  const qr = qrcode(0, 'M'); qr.addData(enlace); qr.make();
  const cajaQr = el('div', 'su-qr-img');
  cajaQr.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 4, scalable: true });
  cajaQr.setAttribute('role', 'img'); cajaQr.setAttribute('aria-label', 'Código QR de ' + s.nombre);
  const bajar = el('button', 'btn chico', 'Descargar PNG'); bajar.type = 'button';
  bajar.addEventListener('click', () => descargarQr(qr, `qr-${s.slug || 'sucursal'}.png`));
  const der = el('div', 'su-campo'); der.append(cajaQr, bajar);
  const dos = el('div', 'su-qr-dos'); dos.append(izq, der);
  caja.append(dos);

  const pq = sucPedidosQr;
  const mapa = pq ? new Map(pq.sucursales.map((x) => [x.id, x.activo])) : new Map();
  if (pq && mapa.has(s.id)) {
    const bloqueado = !pq.general && !pq.puede_general;
    const sw = el('label', 'switch');
    const chk = document.createElement('input'); chk.type = 'checkbox'; chk.checked = pedidosQrActivo(s.id); chk.disabled = bloqueado;
    const texto = el('span', '', chk.checked ? 'El cliente puede levantar pedidos' : 'Solo ver el menú');
    sw.append(chk, el('span', 'slider'), texto);
    chk.addEventListener('change', () => {
      qrPend.pedidos = chk.checked;
      texto.textContent = chk.checked ? 'El cliente puede levantar pedidos' : 'Solo ver el menú';
      acActualizar();
    });
    const lp = el('div', 'su-campo');
    const et = el('span', 'su-etq', 'Pedidos desde el QR ');
    et.append(infoTip(bloqueado ? 'El dueño desactivó los pedidos de clientes en toda la empresa; aquí no se pueden activar.' : 'Activado: el cliente que escanea el QR puede levantar su pedido. Desactivado: solo ve el menú.'));
    lp.append(et, sw);
    caja.append(lp);
  }
  pintarCompartirWa(caja, s, enlace);
}

/* «Compartir por WhatsApp»: mensaje con el enlace del menú para pegar en WhatsApp (el cliente lo usa desde el WhatsApp del negocio, no desde el del mesero). */
function pintarCompartirWa(caja, s, enlace) {
  const det = el('details', 'su-wa');
  det.append(el('summary', '', 'Compartir por WhatsApp'));
  const c = el('div', 'su-wa-cuerpo'); det.append(c);
  let cargado = false;
  det.addEventListener('toggle', async () => {
    if (!det.open || cargado) return;
    cargado = true;
    let wa = { numero: '', mensaje: '¡Hola! Haz tu pedido en {negocio} aquí: {enlace}', tipos: ['domicilio', 'recoger'] };
    try { const r = await pedir(API + 'admin/qr-mesas.php?sucursal=' + s.id); if (r.wa) wa = r.wa; qrBase.wa = { ...r.wa }; } catch (err) { $('sf-error').textContent = err.message; }
    if (qrPend.wa !== null) wa = qrPend.wa;   // lo que ya estaba editando sin guardar
    const num = document.createElement('input'); num.type = 'tel'; num.maxLength = 20; num.placeholder = '322 123 4567'; num.value = wa.numero.startsWith('52') && wa.numero.length === 12 ? wa.numero.slice(2) : wa.numero;
    num.setAttribute('aria-label', 'WhatsApp del negocio');
    const msj = document.createElement('textarea'); msj.rows = 2; msj.maxLength = 300; msj.value = wa.mensaje; msj.setAttribute('aria-label', 'Mensaje');
    const nombreNegocio = () => ($('menu-negocio') && $('menu-negocio').textContent.trim()) || s.nombre;
    const tiposSel = () => [...c.querySelectorAll('.su-wa-tipos input:checked')].map((i) => i.value);
    const enlaceWa = () => enlace + '?tipos=' + tiposSel().join(',');
    const armar = () => msj.value.replaceAll('{enlace}', enlaceWa()).replaceAll('{negocio}', nombreNegocio());
    const anotar = () => { qrPend.wa = { numero: num.value.trim(), mensaje: msj.value.trim() || '¡Hola! Haz tu pedido en {negocio} aquí: {enlace}', tipos: tiposSel() }; acActualizar(); };
    num.addEventListener('input', anotar); msj.addEventListener('input', anotar);
    const l1 = el('label', 'su-campo'); const e1 = el('span', 'su-etq', 'WhatsApp del negocio '); e1.append(infoTip('El número donde recibes a tus clientes. Se usa para el enlace «Pide por WhatsApp».')); l1.append(e1, num);
    const l2 = el('label', 'su-campo'); const e2 = el('span', 'su-etq', 'Mensaje '); e2.append(infoTip('Puedes usar {enlace} (menú de esta sucursal) y {negocio} (nombre del negocio).')); l2.append(e2, msj);
    const copiarMsj = el('button', 'btn chico principal', 'Copiar mensaje'); copiarMsj.type = 'button';
    copiarMsj.addEventListener('click', async () => { try { await navigator.clipboard.writeText(armar()); avisar('Mensaje copiado'); } catch { msj.select(); } });
    const enviar = el('button', 'btn chico', 'Enviar por WhatsApp'); enviar.type = 'button';
    enviar.addEventListener('click', () => window.open('https://wa.me/?text=' + encodeURIComponent(armar()), '_blank', 'noopener'));
    const copiarPide = el('button', 'btn chico', 'Copiar enlace «Pide por WhatsApp»'); copiarPide.type = 'button';
    copiarPide.addEventListener('click', async () => {
      let n = num.value.replace(/\D+/g, ''); if (n.length === 10) n = '52' + n;
      if (n.length < 11) { $('sf-error').textContent = 'Escribe primero el WhatsApp del negocio.'; return; }
      $('sf-error').textContent = '';
      try { await navigator.clipboard.writeText('https://wa.me/' + n + '?text=' + encodeURIComponent('Hola, quiero hacer un pedido')); avisar('Enlace copiado'); } catch { /* sin portapapeles */ }
    });
    const fila = el('div', 'su-wa-botones'); fila.append(copiarMsj, enviar, infoTip('«Enviar por WhatsApp» abre el WhatsApp de ESTE dispositivo (puede ser el personal). Para el del negocio, usa «Copiar mensaje» y pégalo ahí.'), copiarPide);
    const lt = el('div', 'su-campo'); const et = el('span', 'su-etq', 'Tipos de pedido para este enlace '); et.append(infoTip('Es lo que verá quien entre por este enlace. Solo aparecen los que la sucursal tiene habilitados en «Tipos de pedido». Para comer aquí se usa el QR de mesa.'));
    const cajas = el('div', 'su-wa-tipos');
    for (const [v, tx] of [['domicilio', 'A domicilio'], ['recoger', 'Recoger'], ['llevar', 'Para llevar']]) {
      const l = el('label', 'su-wa-tipo'); const i = document.createElement('input'); i.type = 'checkbox'; i.value = v; i.checked = (wa.tipos || []).includes(v);
      i.addEventListener('change', () => { if (tiposSel().length === 0) { i.checked = true; $('sf-error').textContent = 'Deja al menos un tipo de pedido.'; return; } anotar(); });
      l.append(i, el('span', '', tx)); cajas.append(l);
    }
    lt.append(et, cajas);
    c.append(l1, lt, l2, fila);
  });
  caja.append(det);
}

/* ---- QR por mesa ---- */
function qrACanvas(qr, rotulo) {
  const n = qr.getModuleCount(), celda = 16, margen = 3 * celda, lado = n * celda + margen * 2, alto = lado + (rotulo ? 70 : 0);
  const lienzo = document.createElement('canvas');
  lienzo.width = lado; lienzo.height = alto;
  const c = lienzo.getContext('2d');
  c.fillStyle = '#ffffff'; c.fillRect(0, 0, lado, alto);
  c.fillStyle = '#000000';
  for (let f = 0; f < n; f++) for (let col = 0; col < n; col++) if (qr.isDark(f, col)) c.fillRect(margen + col * celda, margen + f * celda, celda, celda);
  if (rotulo) { c.font = 'bold 40px sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(rotulo, lado / 2, lado + 28, lado - 20); }
  return lienzo;
}
const qrDeTexto = (texto) => { const q = qrcode(0, 'M'); q.addData(texto); q.make(); return q; };
const aBlobPng = (lienzo) => new Promise((ok) => lienzo.toBlob(ok, 'image/png'));
const nombreSeguro = (t) => String(t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'mesa';

/** ZIP sin compresión (los PNG ya vienen comprimidos): sin dependencias. archivos = [{ nombre, datos: Uint8Array }] */
function crearZip(archivos) {
  const tabla = (() => { const t = new Uint32Array(256); for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[i] = c >>> 0; } return t; })();
  const crc = (b) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = tabla[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const enc = new TextEncoder(), partes = [], central = [];
  let pos = 0;
  for (const a of archivos) {
    const nom = enc.encode(a.nombre), c = crc(a.datos);
    const loc = new DataView(new ArrayBuffer(30));
    loc.setUint32(0, 0x04034b50, true); loc.setUint16(4, 20, true); loc.setUint16(6, 0x0800, true); loc.setUint16(8, 0, true);
    loc.setUint32(14, c, true); loc.setUint32(18, a.datos.length, true); loc.setUint32(22, a.datos.length, true); loc.setUint16(26, nom.length, true);
    partes.push(new Uint8Array(loc.buffer), nom, a.datos);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true); cen.setUint16(4, 20, true); cen.setUint16(6, 20, true); cen.setUint16(8, 0x0800, true);
    cen.setUint32(16, c, true); cen.setUint32(20, a.datos.length, true); cen.setUint32(24, a.datos.length, true); cen.setUint16(28, nom.length, true); cen.setUint32(42, pos, true);
    central.push(new Uint8Array(cen.buffer), nom);
    pos += 30 + nom.length + a.datos.length;
  }
  const tamCentral = central.reduce((t, x) => t + x.length, 0);
  const fin = new DataView(new ArrayBuffer(22));
  fin.setUint32(0, 0x06054b50, true); fin.setUint16(8, archivos.length, true); fin.setUint16(10, archivos.length, true); fin.setUint32(12, tamCentral, true); fin.setUint32(16, pos, true);
  return new Blob([...partes, ...central, new Uint8Array(fin.buffer)], { type: 'application/zip' });
}
function bajarBlob(blob, nombre) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = nombre;
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

async function pintarQrMesas(caja, s) {
  caja.append(el('p', 'ayuda', 'Cargando…'));
  let r;
  try { r = await pedir(API + 'admin/qr-mesas.php?sucursal=' + s.id); } catch (err) { caja.replaceChildren(el('p', 'error', err.message)); return; }
  qrBase.cfg = { ...r.cfg };
  if (!qrBase.wa) qrBase.wa = null;
  caja.replaceChildren();
  const base = enlaceDeSucursal(s);
  const cfg = qrPend.sid === s.id && qrPend.cfg ? qrPend.cfg : { ...r.cfg };   // lo editado sin guardar, si lo hay
  const pedidosOn = pedidosQrActivo(s.id);
  const anotar = () => { qrPend.cfg = { activo: cfg.activo, fija: cfg.fija, solo_aqui: cfg.solo_aqui }; acActualizar(); };
  const interruptor = (texto, valor, bloqueado, onChange) => {
    const sw = el('label', 'switch'); const chk = document.createElement('input'); chk.type = 'checkbox'; chk.checked = valor; chk.disabled = bloqueado;
    sw.append(chk, el('span', 'slider'), el('span', '', texto));
    chk.addEventListener('change', () => onChange(chk));
    return sw;
  };
  const cab = el('div', 'su-qrm-cab');
  const lleno = el('div', 'su-qrm-lleno');
  const pintarLleno = () => {
    lleno.replaceChildren();
    if (!(cfg.activo && pedidosOn)) {
      lleno.append(el('p', 'ayuda', pedidosOn ? 'Activa «QR por mesa» para generar un QR por cada mesa. Recuerda pulsar «Guardar» arriba.' : 'Primero activa «Pedidos desde el QR» en la subsección QR sucursal.'));
      return;
    }
    const opciones = el('div', 'su-qrm-ops');
    const o1 = interruptor('Mesa fija', cfg.fija, false, (chk) => { cfg.fija = chk.checked; anotar(); });
    o1.append(infoTip('El comensal no puede cambiar la mesa: la que trae el QR es la que se usa.'));
    const o2 = interruptor('Solo comer aquí', cfg.solo_aqui, false, (chk) => { cfg.solo_aqui = chk.checked; anotar(); });
    o2.append(infoTip('Desde estos QR solo se puede pedir para comer aquí (se ocultan llevar, recoger y domicilio).'));
    opciones.append(o1, o2);

    const zonaSel = document.createElement('select'); zonaSel.setAttribute('aria-label', 'Zona');
    zonaSel.append(new Option('Todas las zonas', ''));
    for (const z of r.zonas) zonaSel.append(new Option(z.nombre, String(z.id)));
    const todos = el('button', 'btn chico principal', 'Descargar todos'); todos.type = 'button';
    const barra = el('div', 'su-qrm-barra'); barra.append(zonaSel, todos);
    const rejilla = el('div', 'su-qrm-zonas');
    const pie = el('p', 'ayuda', 'Cambiar el nombre de una mesa no cambia su QR. Si regeneras un QR, el anterior deja de servir.');
    const mesasVisibles = () => r.zonas.filter((z) => zonaSel.value === '' || String(z.id) === zonaSel.value);
    const urlMesa = (m) => base + '?qm=' + encodeURIComponent(m.token);
    const bajarUno = async (m) => bajarBlob(await aBlobPng(qrACanvas(qrDeTexto(urlMesa(m)), m.nombre)), `qr-${nombreSeguro(m.nombre)}.png`);
    const pintarRejilla = () => {
      rejilla.replaceChildren();
      if (r.zonas.length === 0) { rejilla.append(el('p', 'ayuda', 'Esta sucursal aún no tiene mesas activas.')); return; }
      mesasVisibles().forEach((z, i) => {
        const d = el('details', 'su-qrm-zona'); d.open = zonaSel.value !== '' || i === 0;
        d.append(el('summary', '', `${z.nombre} (${z.mesas.length})`));
        const g = el('div', 'su-qrm-grid');
        for (const m of z.mesas) {
          const t = el('div', 'su-qrm-mesa');
          const img = el('div', 'su-qrm-img'); img.innerHTML = qrDeTexto(urlMesa(m)).createSvgTag({ cellSize: 3, margin: 2, scalable: true });
          const nom = el('span', 'su-qrm-nom', m.nombre);
          const bd = el('button', 'btn chico', '⬇'); bd.type = 'button'; bd.title = 'Descargar'; bd.setAttribute('aria-label', 'Descargar QR de ' + m.nombre);
          bd.addEventListener('click', () => bajarUno(m));
          const br = el('button', 'btn chico', '↻'); br.type = 'button'; br.title = 'Regenerar'; br.setAttribute('aria-label', 'Regenerar QR de ' + m.nombre);
          br.addEventListener('click', async () => {
            if (!confirm(`¿Regenerar el QR de ${m.nombre}? El QR impreso anterior dejará de servir. Esto se aplica de inmediato.`)) return;
            try { const x = await enviarJson(API + 'admin/qr-mesas.php', { accion: 'regenerar', mesa_id: m.id }); m.token = x.token; pintarRejilla(); avisar('QR regenerado'); } catch (err) { $('sf-error').textContent = err.message; }
          });
          const acc = el('div', 'su-qrm-acc'); acc.append(bd, br);
          t.append(img, nom, acc); g.append(t);
        }
        d.append(g); rejilla.append(d);
      });
    };
    todos.addEventListener('click', async () => {
      const lista = mesasVisibles().flatMap((z) => z.mesas.map((m) => ({ z, m })));
      if (lista.length === 0) return;
      todos.disabled = true; const txt = todos.textContent; todos.textContent = 'Preparando…';
      try {
        const usados = new Set(), archivos = [];
        for (const { z, m } of lista) {
          const blob = await aBlobPng(qrACanvas(qrDeTexto(urlMesa(m)), m.nombre));
          let nombre = `${nombreSeguro(z.nombre)}/${nombreSeguro(m.nombre)}.png`; let k = 2;
          while (usados.has(nombre)) nombre = `${nombreSeguro(z.nombre)}/${nombreSeguro(m.nombre)}-${k++}.png`;
          usados.add(nombre);
          archivos.push({ nombre, datos: new Uint8Array(await blob.arrayBuffer()) });
        }
        bajarBlob(crearZip(archivos), `qr-mesas-${s.slug || 'sucursal'}.zip`);
      } catch (err) { $('sf-error').textContent = err.message; }
      todos.disabled = false; todos.textContent = txt;
    });
    zonaSel.addEventListener('change', pintarRejilla);
    pintarRejilla();
    lleno.append(opciones, barra, rejilla, pie);
  };
  const sw = interruptor('QR por mesa', cfg.activo, !pedidosOn, (chk) => { cfg.activo = chk.checked; anotar(); pintarLleno(); });
  cab.append(sw, infoTip(pedidosOn ? 'Cada mesa tiene su propio QR: al escanearlo, el pedido ya sabe de qué mesa es. Apagado por defecto. Los cambios se aplican al pulsar «Guardar».' : 'Primero activa «Pedidos desde el QR» en la subsección QR sucursal.'));
  caja.append(cab, lleno);
  pintarLleno();
}

/** Dibuja el QR en un canvas grande (con margen blanco) y lo baja como PNG. */
function descargarQr(qr, nombreArchivo) {
  const n = qr.getModuleCount(), celda = 24, margen = 4 * celda, lado = n * celda + margen * 2;
  const lienzo = document.createElement('canvas');
  lienzo.width = lado; lienzo.height = lado;
  const c = lienzo.getContext('2d');
  c.fillStyle = '#ffffff'; c.fillRect(0, 0, lado, lado);
  c.fillStyle = '#000000';
  for (let f = 0; f < n; f++) for (let col = 0; col < n; col++) if (qr.isDark(f, col)) c.fillRect(margen + col * celda, margen + f * celda, celda, celda);
  const a = document.createElement('a');
  a.href = lienzo.toDataURL('image/png'); a.download = nombreArchivo;
  document.body.append(a); a.click(); a.remove();
}

async function cargarSucursales() {
  const [r, pq] = await Promise.all([pedir(API + 'admin/sucursales.php'), pedir(API + 'admin/cliente-pedidos.php')]);
  sucDatos = r.sucursales; sucPedidosQr = pq;
  const lista = $('lista-sucursales');
  lista.replaceChildren();
  $('su-nueva').hidden = esGerente;
  for (const s of r.sucursales) {
    const b = el('button', 'sm-item' + (s.activa ? '' : ' inactivo') + (sucEdit && sucEdit.id === s.id ? ' sel' : '')); b.type = 'button'; b.dataset.id = String(s.id);
    const tit = el('span', 'sm-tit'); tit.append(el('span', 'sm-nom', s.nombre));
    if (s.principal) tit.append(el('span', 'chip', 'Principal'));
    if (!s.activa) tit.append(el('span', 'chip sin', 'Pausada'));
    b.append(tit, el('small', 'sm-sub', `${s.mesas} mesas${s.zonas ? ' · ' + s.zonas + (s.zonas === 1 ? ' zona' : ' zonas') : ''} · ${s.usuarios} personas`));
    b.addEventListener('click', () => irASuc(s));
    lista.append(b);
  }
}

$('btn-sucursales').addEventListener('click', async () => {
  $('su-error').textContent = '';
  try { await cargarSucursales(); } catch (err) { $('su-error').textContent = err.message; }
  abrirPagina(dlgSucursales, 'btn-sucursales');
  if (sucEdit) sucEdit = sucDatos.find((x) => x.id === sucEdit.id) || null;
  if (sucEdit) { sfEncabezado(); }
  else if (!sfCreando && !sucMovil() && sucDatos.length) seleccionarSuc(sucDatos.find((x) => x.principal) || sucDatos[0]);   // en pantalla ancha, ya con una sucursal a la vista
});
$('su-cerrar').addEventListener('click', () => dlgSucursales.close());

/* ------------------------------------------------------------------ */
/*  Reportes                                                           */
/* ------------------------------------------------------------------ */

const dlgReportes = $('dlg-reportes');
const NOMBRE_METODO = { efectivo: 'Efectivo', tarjeta: 'Tarjeta', transferencia: 'Transferencia' };
const NOMBRE_MODALIDAD = { aqui: 'Comer aquí', llevar: 'Llevar', recoger: 'Recoger', domicilio: 'A domicilio' };
const isoLocal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const RP_NOMBRES = { hoy: 'Hoy', ayer: 'Ayer', '7': 'Últimos 7 días', '30': 'Últimos 30 días', mes: 'Este mes', mesant: 'Mes anterior' };
let rpPreset = '7';
const rpFecha = (iso) => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); };
const rpCorta = (d, conAnio) => d.toLocaleDateString('es-MX', { day: 'numeric', month: 'short', ...(conAnio ? { year: 'numeric' } : {}) }).replace('.', '');
function rpEtiqueta() {
  const a = rpFecha($('rp-desde').value), b = rpFecha($('rp-hasta').value);
  const mismoMes = a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear();
  const rango = a.getTime() === b.getTime() ? rpCorta(a, a.getFullYear() !== new Date().getFullYear())
    : mismoMes ? `${a.getDate()} – ${rpCorta(b, b.getFullYear() !== new Date().getFullYear())}` : `${rpCorta(a)} – ${rpCorta(b, b.getFullYear() !== new Date().getFullYear())}`;
  $('rp-periodo-t').textContent = RP_NOMBRES[rpPreset] ? `${RP_NOMBRES[rpPreset]} · ${rango}` : rango;
}
function fijarRango(r) {
  const hoy = new Date();
  let a = new Date(hoy), b = new Date(hoy);
  if (r === 'ayer') { a.setDate(a.getDate() - 1); b = new Date(a); }
  else if (r === '7') { a.setDate(a.getDate() - 6); }
  else if (r === '30') { a.setDate(a.getDate() - 29); }
  else if (r === 'mes') { a = new Date(hoy.getFullYear(), hoy.getMonth(), 1); }
  else if (r === 'mesant') { a = new Date(hoy.getFullYear(), hoy.getMonth() - 1, 1); b = new Date(hoy.getFullYear(), hoy.getMonth(), 0); }
  $('rp-desde').value = isoLocal(a);
  $('rp-hasta').value = isoLocal(b);
  rpPreset = r; rpEtiqueta();
}

/* Selector de periodo: atajos a la izquierda y calendario a la derecha (toca un día de inicio y uno de fin) */
let rpMes = null, rpInicio = null;
function rpPintarPop() {
  const lista = $('rp-pop-lista'); lista.replaceChildren();
  for (const [k, t] of [['hoy', 'Hoy'], ['ayer', 'Ayer'], ['7', 'Últimos 7 días'], ['30', 'Últimos 30 días'], ['mes', 'Este mes'], ['mesant', 'Mes anterior'], ['custom', 'Personalizado']]) {
    const b = el('button', 'rp-op' + (rpPreset === k || (k === 'custom' && !RP_NOMBRES[rpPreset]) ? ' on' : ''), t); b.type = 'button';
    b.addEventListener('click', () => {
      if (k === 'custom') { rpInicio = null; $('rp-cal-pista').textContent = 'Toca el primer día y luego el último.'; return; }
      rangoBase = null; fijarRango(k); rpCerrar(); cargarReporte();
    });
    lista.append(b);
  }
  const m = rpMes, desde = $('rp-desde').value, hasta = $('rp-hasta').value;
  { const t = m.toLocaleDateString('es-MX', { month: 'long', year: 'numeric' }).replace(' de ', ' '); $('rp-mes-t').textContent = t.charAt(0).toUpperCase() + t.slice(1); }
  const cal = $('rp-cal'); cal.replaceChildren();
  for (const d of ['L', 'M', 'M', 'J', 'V', 'S', 'D']) cal.append(el('b', '', d));
  const primero = (new Date(m.getFullYear(), m.getMonth(), 1).getDay() + 6) % 7, dias = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate(), hoyIso = isoLocal(new Date());
  for (let i = 0; i < primero; i++) cal.append(el('i', 'rp-vacio', ''));
  for (let d = 1; d <= dias; d++) {
    const iso = isoLocal(new Date(m.getFullYear(), m.getMonth(), d));
    const ini = rpInicio || desde, fin = rpInicio ? rpInicio : hasta;
    const dentro = iso >= ini && iso <= fin;
    const c = el('button', 'rp-dia' + (dentro ? ' r' : '') + (iso === ini || iso === fin ? ' e' : '') + (iso === hoyIso ? ' hoy' : ''), String(d)); c.type = 'button';
    c.addEventListener('click', () => {
      if (!rpInicio) { rpInicio = iso; $('rp-cal-pista').textContent = 'Ahora toca el último día.'; rpPintarPop(); return; }
      const a = rpInicio < iso ? rpInicio : iso, b = rpInicio < iso ? iso : rpInicio; rpInicio = null;
      $('rp-desde').value = a; $('rp-hasta').value = b; rpPreset = 'custom'; rpEtiqueta(); rangoBase = null; rpCerrar(); cargarReporte();
    });
    cal.append(c);
  }
}
function rpAbrir() { const h = rpFecha($('rp-hasta').value); rpMes = new Date(h.getFullYear(), h.getMonth(), 1); rpInicio = null; $('rp-cal-pista').textContent = ''; $('rp-pop').hidden = false; $('rp-periodo').setAttribute('aria-expanded', 'true'); rpPintarPop(); }
function rpCerrar() { $('rp-pop').hidden = true; $('rp-periodo').setAttribute('aria-expanded', 'false'); rpInicio = null; }

let tablero = null;
let rangoBase = null;          // rango elegido antes de entrar a un solo día
let cargaRep = 0;
async function cargarReporte(dia) {
  if (!tablero) tablero = Tablero.montar($('rp-contenido'), { alCargar: (d) => {
    if (d) { rangoBase = { desde: $('rp-desde').value, hasta: $('rp-hasta').value, preset: rpPreset }; $('rp-desde').value = d; $('rp-hasta').value = d; rpPreset = 'custom'; }
    else if (rangoBase) { $('rp-desde').value = rangoBase.desde; $('rp-hasta').value = rangoBase.hasta; rpPreset = rangoBase.preset; rangoBase = null; }
    rpEtiqueta();
    cargarReporte(d || null);
  } });
  $('rp-error').textContent = '';
  tablero.cargando();
  const mia = ++cargaRep;
  const q = new URLSearchParams({ desde: $('rp-desde').value, hasta: $('rp-hasta').value });
  if ($('rp-sucursal').value) q.set('sucursal', $('rp-sucursal').value);
  let r;
  try { r = await pedir(API + 'admin/reportes.php?' + q); } catch (err) { if (mia === cargaRep) $('rp-error').textContent = err.message; return; }
  if (mia !== cargaRep) return;
  const sel = $('rp-sucursal');
  if (sel.options.length !== r.sucursales.length + 1) {
    const actual = sel.value;
    sel.replaceChildren();
    const todas = document.createElement('option'); todas.value = ''; todas.textContent = 'Todas (en conjunto)'; sel.append(todas);
    for (const s of r.sucursales) { const o = document.createElement('option'); o.value = String(s.id); o.textContent = s.nombre; sel.append(o); }
    sel.value = actual;
  }
  tablero.marcarDia(dia && typeof dia === 'string' ? dia : null);
  tablero.poner(r);
}

$('btn-reportes').addEventListener('click', () => {
  if (!$('rp-desde').value) fijarRango('7');
  abrirPagina(dlgReportes, 'btn-reportes');
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  cargarReporte();
});
$('rp-cerrar').addEventListener('click', () => dlgReportes.close());
$('rp-periodo').addEventListener('click', () => { if ($('rp-pop').hidden) rpAbrir(); else rpCerrar(); });
$('rp-mes-ant').addEventListener('click', () => { rpMes = new Date(rpMes.getFullYear(), rpMes.getMonth() - 1, 1); rpPintarPop(); });
$('rp-mes-sig').addEventListener('click', () => { rpMes = new Date(rpMes.getFullYear(), rpMes.getMonth() + 1, 1); rpPintarPop(); });
document.addEventListener('click', (e) => { if (!$('rp-pop').hidden && !e.composedPath().some((n) => n.id === 'rp-pop' || n.id === 'rp-periodo')) rpCerrar(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('rp-pop').hidden) rpCerrar(); });
$('rp-sucursal').addEventListener('change', () => { rangoBase = null; cargarReporte(); });
$('rp-actualizar').addEventListener('click', () => cargarReporte(rangoBase ? $('rp-desde').value : null));

/* ------------------------------------------------------------------ */
/*  Apariencia: logo y colores                                         */
/* ------------------------------------------------------------------ */

const dlgApariencia = $('dlg-empresa-ajustes');   // Ajustes de empresa: datos fiscales, facturación para clientes y apariencia
let apDatos = null;           // { colores, defecto, nombres }
let apColores = {};
const AP_PRESETS = [
  { nombre: 'Comandia', colores: { encabezado: '#0a6b4e', acento: '#ff7a30', boton: '#0a6b4e', fondo: '#f3f7f4', texto: '#10241c' } },
  { nombre: 'Clásico', colores: { encabezado: '#601020', acento: '#f8c000', boton: '#2f7d3a', fondo: '#fff7e0', texto: '#2a1015' } },
  { nombre: 'Verde fresco', colores: { encabezado: '#1f5e3b', acento: '#f2c94c', boton: '#2f7d3a', fondo: '#f4faf1', texto: '#14231a' } },
  { nombre: 'Azul moderno', colores: { encabezado: '#12355b', acento: '#ffb703', boton: '#1d6fd1', fondo: '#f3f7fc', texto: '#101c2b' } },
  { nombre: 'Morado y rosa', colores: { encabezado: '#4a1d6b', acento: '#ff8fb1', boton: '#8e44ad', fondo: '#faf5fd', texto: '#24102f' } },
  { nombre: 'Carbón y naranja', colores: { encabezado: '#222222', acento: '#ff7a00', boton: '#d9480f', fondo: '#f6f4f1', texto: '#1c1c1c' } },
];

/* Mismas cuentas que el servidor (api/lib_marca.php) para ver la vista previa al instante */
const apRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const apLum = (h) => { const [r, g, b] = apRgb(h).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const apContraste = (a, b) => { const x = apLum(a), y = apLum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const apTextoSobre = (h) => (apContraste(h, '#ffffff') >= apContraste(h, '#1a1a1a') ? '#ffffff' : '#1a1a1a');
const apMezcla = (a, b, t) => { const x = apRgb(a), y = apRgb(b); return '#' + [0, 1, 2].map((i) => Math.round(x[i] + (y[i] - x[i]) * t).toString(16).padStart(2, '0')).join(''); };

function apAplicar(c) {
  const s = document.documentElement.style;
  s.setProperty('--color-vino', c.encabezado);
  s.setProperty('--color-amarillo', c.acento);
  s.setProperty('--color-principal', c.boton);
  s.setProperty('--color-fondo', c.fondo);
  s.setProperty('--color-oscuro', c.texto);
  s.setProperty('--color-tarjeta', apLum(c.fondo) < 0.2 ? apMezcla(c.fondo, '#ffffff', 0.08) : '#ffffff');
  s.setProperty('--color-suave', apMezcla(c.fondo, c.acento, 0.22));
  s.setProperty('--color-borde', apMezcla(c.fondo, c.texto, 0.12));
  s.setProperty('--texto-encabezado', apTextoSobre(c.encabezado));
  s.setProperty('--texto-boton', apTextoSobre(c.boton));
  s.setProperty('--color-llevar', c.llevar);
  s.setProperty('--texto-llevar', apContraste(c.llevar, '#ffffff') >= 3.2 ? '#ffffff' : '#1a1a1a');   // letras en negritas grandes: basta contraste 3.2 (así el azul de siempre conserva letras blancas)
  const malo = apContraste(c.texto, c.fondo) < 4.5;
  $('ap-aviso').textContent = malo ? '⚠ El texto casi no se lee sobre ese fondo; elige colores con más contraste.' : '';
  acActualizar();
}
const apMalo = () => !!apColores.texto && apContraste(apColores.texto, apColores.fondo) < 4.5;

function apQuitarVistaPrevia() {
  const s = document.documentElement.style;
  ['--color-vino', '--color-amarillo', '--color-principal', '--color-fondo', '--color-oscuro', '--color-tarjeta', '--color-suave', '--color-borde', '--texto-encabezado', '--texto-boton', '--color-llevar', '--texto-llevar'].forEach((p) => s.removeProperty(p));
}

function apRecargarTema() {
  apQuitarVistaPrevia();
  const link = document.querySelector('link[href*="api/tema.php"]');
  if (link) link.href = '../api/tema.php?t=' + Date.now();
}

function apRecargarLogo() {
  const url = '../api/logo.php?t=' + Date.now();
  document.querySelectorAll('img.logo, #ap-logo-img').forEach((i) => { i.src = url; });
}

function apPintar() {
  const caja = $('ap-colores');
  caja.replaceChildren();
  for (const k of Object.keys(apDatos.nombres)) {
    const fila = el('label', 'ap-color');
    const sel = document.createElement('input');
    sel.type = 'color'; sel.value = apColores[k]; sel.id = 'ap-' + k;
    sel.addEventListener('input', () => { apColores[k] = sel.value; apAplicar(apColores); });
    fila.append(sel, el('span', '', apDatos.nombres[k]));
    caja.append(fila);
  }
  const pre = $('ap-presets');
  pre.replaceChildren();
  for (const p of AP_PRESETS) {
    const b = el('button', 'ap-preset');
    b.type = 'button';
    b.title = p.nombre;
    for (const k of ['encabezado', 'acento', 'boton', 'fondo']) { const m = el('i', ''); m.style.background = p.colores[k]; b.append(m); }
    b.append(el('span', '', p.nombre));
    b.addEventListener('click', () => { apColores = { ...apColores, ...p.colores };   // los temas no cambian el color de "Para llevar"
    apPintar(); apAplicar(apColores); });
    pre.append(b);
  }
}

async function apCargar() {
  apDatos = await pedir(API + 'admin/marca.php');
  apColores = { ...apDatos.colores };
  apPintar();
  apAplicar(apColores);
  $('ap-logo-quitar').hidden = !apDatos.logo;
  acActualizar();
}

dlgApariencia.addEventListener('close', apQuitarVistaPrevia);
/** Guarda los colores (se ven al instante como vista previa). Devuelve true si salió bien; se queda en la misma página. */
async function guardarApariencia() {
  $('ap-error').textContent = '';
  try {
    const r = await enviarJson(API + 'admin/marca.php', { accion: 'colores', colores: apColores });
    apDatos.colores = { ...apColores };
    apRecargarTema();
    avisar(r.avisos && r.avisos.length ? r.avisos[0] : 'Apariencia guardada', !!(r.avisos && r.avisos.length));
    acActualizar();
    return true;
  } catch (err) { $('ap-error').textContent = err.message; return false; }
}
async function restablecerApariencia() {
  if (!(await confirmar('¿Volver a los colores originales de Comandia?', { si: 'Restablecer', no: 'Volver' }))) return;
  try { await enviarJson(API + 'admin/marca.php', { accion: 'restablecer' }); apRecargarTema(); await apCargar(); avisar('Colores restablecidos'); }
  catch (err) { $('ap-error').textContent = err.message; }
}
$('ap-logo-archivo').addEventListener('change', async (ev) => {
  const archivo = ev.target.files[0];
  ev.target.value = '';
  if (!archivo) return;
  $('ap-error').textContent = '';
  const datos = new FormData();
  datos.append('accion', 'logo');
  datos.append('logo', archivo);
  try { await pedir(API + 'admin/marca.php', { method: 'POST', body: datos }); apRecargarLogo(); $('ap-logo-quitar').hidden = false; avisar('Logo actualizado'); }
  catch (err) { $('ap-error').textContent = err.message; }
});
$('ap-logo-quitar').addEventListener('click', async () => {
  if (!(await confirmar('¿Quitar el logo de tu empresa? Se volverá a usar el logo de Comandia.', { si: 'Quitar logo', peligro: true }))) return;
  try { await enviarJson(API + 'admin/marca.php', { accion: 'quitar_logo' }); apRecargarLogo(); $('ap-logo-quitar').hidden = true; avisar('Logo quitado'); }
  catch (err) { $('ap-error').textContent = err.message; }
});

/* ------------------------------------------------------------------ */
/*  Ajustes de cocina                                                  */
/* ------------------------------------------------------------------ */

const dlgAjustes = $('dlg-prioridades');
let datosPrio = null;

/** Distribución de comandas en Cocina (apiladas / una fila con scroll lateral): interruptor general (dueño) y por sucursal. Se guarda con el botón Guardar. */
let chOrig = null;
let chEstado = new Map();
function pintarCocinaHorizontal(ch) {
  chOrig = { general: ch.general, puede_general: ch.puede_general, sucursales: ch.sucursales.map((s) => ({ id: s.id, activo: s.activo })) };
  chEstado = new Map(ch.sucursales.map((s) => [s.id, s.activo]));
  $('ch-general-fila').hidden = !ch.puede_general;
  $('ch-general').checked = ch.general;
  const lista = $('ch-lista');
  lista.replaceChildren();
  for (const s of ch.sucursales) {
    const x = el('input'); x.type = 'checkbox'; x.checked = s.activo;
    x.addEventListener('change', () => { chEstado.set(s.id, x.checked); acActualizar(); });
    const fila = el('label', 'lote-op'); fila.append(x, el('span', '', s.nombre));
    lista.append(fila);
  }
}
function chCambios() {
  if (!chOrig) return [];
  const c = [];
  if (chOrig.puede_general && $('ch-general').checked !== chOrig.general) c.push({ ambito: 'general', activo: $('ch-general').checked });
  for (const s of chOrig.sucursales) if (chEstado.get(s.id) !== s.activo) c.push({ ambito: 'sucursal', sucursal_id: s.id, activo: chEstado.get(s.id) });
  return c;
}
$('ch-general').addEventListener('change', acActualizar);

async function cargarAjustes() {
  datosPrio = await pedir(API + 'admin/prioridades.php');
  pintarCocinaHorizontal(datosPrio.cocina_horizontal);
  $('pm-prep').value = datosPrio.min_preparacion;
  ptPoblar();
  pintarLote();
  acActualizar();
}

/* "Preparar en lote": categorías colapsadas; al expandir una se ven sus platillos. Se puede elegir la categoría completa
   (incluye también los platillos que agregues después) o solo platillos concretos. Se guarda al marcar. */
const loteCats = new Set();      // categorías elegidas completas
const loteProds = new Set();     // platillos sueltos elegidos
const loteMods = new Set();      // modificadores elegidos: «idPlatillo:idModificador»
const loteAbiertas = new Set();  // categorías expandidas en pantalla

function pintarLote() {
  loteCats.clear(); loteProds.clear(); loteMods.clear();
  for (const c of datosPrio.lote) if (c.activa) loteCats.add(c.id);
  for (const id of datosPrio.lote_productos || []) loteProds.add(id);
  for (const m of datosPrio.lote_modificadores || []) loteMods.add(`${m.producto_id}:${m.extra_id}`);
  const lista = $('lote-lista');
  lista.replaceChildren();
  const grupos = datosPrio.lote.map((c) => ({ id: String(c.id), nombre: c.nombre, propio: true, marcado: loteCats.has(c.id),
    hijos: datosPrio.productos.filter((p) => p.categoria_id === c.id).map((p) => ({ id: String(p.id), nombre: p.nombre, marcado: loteProds.has(p.id) })) }));
  const arbol = arbolSel({ raiz: 'Todo el menú', grupos, dato: 'lp', porGrupoTxt: 'por categoría', alCambiar: () => {
    loteCats.clear(); loteProds.clear();
    for (const g of grupos) { if (g.marcado) loteCats.add(Number(g.id)); else for (const h of g.hijos) if (h.marcado) loteProds.add(Number(h.id)); }
    acActualizar();
  } });
  lista.append(arbol.nodo);
  // Tercer nivel: los modificadores de cada platillo (con el platillo completo ya van incluidos)
  const sincs = [];
  for (const p of datosPrio.productos) {
    if (!(p.extras || []).length) continue;
    const cb = arbol.nodo.querySelector(`input[data-lp="${p.id}"]`);
    const fila = cb?.closest('.as-fila');
    if (!fila) continue;
    const fl = fila.querySelector('.as-flecha'); fl.textContent = '▸'; fl.setAttribute('role', 'button');
    const chip = el('span', 'as-chip', '');
    fila.append(chip);
    const cuerpo = el('div', 'as-cuerpo as-mods'); cuerpo.hidden = true;
    const xs = p.extras.map((e) => {
      const x = document.createElement('input'); x.type = 'checkbox';
      const clave = `${p.id}:${e.id}`;
      x.addEventListener('change', () => { if (x.checked) loteMods.add(clave); else loteMods.delete(clave); sinc(); acActualizar(); });
      const f = el('div', 'as-fila as-h as-m'); f.append(el('span', 'as-flecha', ''), x, el('span', 'as-nom', e.nombre));
      cuerpo.append(f);
      return { x, clave };
    });
    fila.after(cuerpo);
    fila.addEventListener('click', (ev) => { if (ev.target === cb || ev.target === chip && false) return; if (ev.target.closest('input')) return; cuerpo.hidden = !cuerpo.hidden; fl.textContent = cuerpo.hidden ? '▸' : '▾'; });
    const sinc = () => {
      const completo = cb.checked;
      let n = 0;
      for (const { x, clave } of xs) { x.checked = completo || loteMods.has(clave); x.disabled = completo; if (loteMods.has(clave)) n++; }
      chip.textContent = completo || !n ? '' : `${n} modificador${n === 1 ? '' : 'es'}`;
      chip.className = 'as-chip' + (n ? ' on' : '');
    };
    sincs.push(sinc);
  }
  const todoSinc = () => setTimeout(() => sincs.forEach((f) => f()), 0);
  arbol.nodo.addEventListener('change', todoSinc); arbol.nodo.addEventListener('click', todoSinc);
  sincs.forEach((f) => f());
  loteOrig = loteSnap();
}
const loteSnap = () => JSON.stringify({ c: [...loteCats].sort(), p: [...loteProds].sort(), m: [...loteMods].sort() });
let loteOrig = '';

/* Pedidos del cliente por QR: interruptor de toda la empresa (dueño) y de cada sucursal (dueño o gerente).
   Los cambios NO se guardan al marcar: se acumulan y se aplican al tocar "Guardar configuración". */
let cpOriginal = null;   // estado guardado en el servidor: { general, puede_general, sucursales: [{id, activo}] }

/** Compara lo marcado en pantalla con lo guardado; habilita el botón solo si hay cambios. */
function cpActualizarPendiente() {
  acActualizar();
}

/* Ajustes de cliente: un solo botón «Guardar» en la barra superior para tipos de pedido y pestañas. */
let ctBase = null;       // foto de los tipos de pedido tal como se pintaron (para saber si hay cambios)
let ctAmbitoPrevio = null;
const ctSnap = () => JSON.stringify({ a: ctSeleccion().join(','), m: [...document.querySelectorAll('#ct-mods input[data-mod]')].filter((x) => x.checked).map((x) => x.dataset.mod), x: $('ct-mixto').checked, s: $('ct-mesa').value, e: $('ct-envio').value, g: $('ct-envio-gratis').value, u: $('ct-ubicacion').checked });
/** «¿Para quién?» de Tipos de pedido: árbol en cascada (toda la empresa y/o varias sucursales). */
const ctSeleccion = () => [...document.querySelectorAll('#ct-ambitos input[data-v]')].filter((x) => x.checked).map((x) => x.dataset.v);
function ctSincronizarPrincipal() {
  const sel = ctSeleccion();
  $('ct-ambito').replaceChildren(...sel.map((v) => new Option(v, v)));
  if (sel.length) $('ct-ambito').value = sel[0];
}
function ctPoblarAmbitos(previas) {
  const cont = $('ct-ambitos');
  cont.replaceChildren();
  const opciones = [];
  if (cfgCliente.puede_general) opciones.push(['general', 'Toda la empresa (valor por defecto)']);
  for (const s of cfgCliente.sucursales) opciones.push([String(s.id), s.nombre]);
  const quedan = (previas || []).filter((v) => opciones.some(([o]) => o === v));
  ambitoArbol(cont, opciones, quedan.length ? quedan : opciones.map(([o]) => o), 'v', cfgCliente.puede_general ? 'Toda la empresa y sucursales' : 'Todas las sucursales');
  ctSincronizarPrincipal();
}
const ctSucio = () => ctBase !== null && ctSnap() !== ctBase;
const acSucio = () => { const r = regAbierto(); return !!r && !!r.sucio(); };
function acActualizar() {
  const r = regAbierto();
  const barra = $('barra-accion');
  if (!barra) return;
  const prod = !!r && !!r.inline;   // páginas con su propio Guardar dentro de la pantalla (Platillos, Modificadores…)
  barra.hidden = !r || prod;
  if (prod && r.avisar) r.avisar(!!r.sucio());
  if (!r || prod) return;
  const sucio = !!r.sucio();
  $('ac-guardar').disabled = !sucio || !!(r.bloqueado && r.bloqueado());
  $('ac-pendiente').hidden = !sucio;
  const ex = $('ac-extra');
  ex.hidden = !r.extra; if (r.extra) ex.textContent = r.extra.texto;
}
/** Pregunta qué hacer con los cambios pendientes: 'guardar', 'descartar' o null (seguir editando). */
function decidirCambios(mensaje) {
  return new Promise((resolver) => {
    const d = document.createElement('dialog');
    d.className = 'dlg-confirmar';
    const p = el('p', 'confirmar-texto', mensaje);
    const fila = el('div', 'confirmar-botones');
    let r = null;
    for (const [txt, val, clase] of [['Cancelar', null, 'btn'], ['Descartar', 'descartar', 'btn peligro'], ['Guardar', 'guardar', 'btn principal']]) {
      const b = el('button', clase, txt); b.type = 'button';
      b.addEventListener('click', () => { r = val; d.close(); });
      fila.append(b);
    }
    d.append(p, fila);
    d.addEventListener('close', () => { d.remove(); resolver(r); });
    document.body.append(d);
    d.showModal();
  });
}

/** Lista de cambios (en el orden en que deben aplicarse): primero el general, luego cada sucursal. */
function cpCambios() {
  const cambios = [];
  if (cpOriginal.puede_general && $('cp-general').checked !== cpOriginal.general) {
    cambios.push({ accion: 'general', activo: $('cp-general').checked });
  }
  document.querySelectorAll('#cp-lista input').forEach((x) => {
    const id = Number(x.dataset.id);
    const antes = cpOriginal.sucursales.find((s) => s.id === id);
    if (antes && x.checked !== antes.activo) cambios.push({ accion: 'sucursal', sucursal_id: id, activo: x.checked });
  });
  // «El cliente elige su mesa»: ajuste propio de la empresa (solo el dueño)
  if (cfgCliente && cfgCliente.puede_general && cpMesaElegido !== cpMesaBase) cambios.push({ _cfg: true, accion: 'elige_mesa', activo: cpMesaElegido });
  if (cfgCliente && cfgCliente.puede_general && $('cp-mods').checked !== cpModsBase) cambios.push({ _cfg: true, accion: 'ver_mods', activo: $('cp-mods').checked });
  // Pestañas «Menú» / «Mi pedido» / «Pagar» de cada sucursal (se mandan juntas si cambió cualquiera)
  for (const s of cpOriginal.sucursales) {
    const v = (campo) => document.querySelector(`#cp-pestanas input[data-pest="${s.id}:${campo}"]`);
    const vm = v('menu'), vp = v('pedido'), vg = v('pagar');
    if (vm && vp && vg && (vm.checked !== s.ver_menu || vp.checked !== s.ver_pedido || vg.checked !== s.ver_pagar)) cambios.push({ accion: 'pestanas', sucursal_id: s.id, ver_menu: vm.checked, ver_pedido: vp.checked, ver_pagar: vg.checked });
  }
  return cambios;
}

async function cargarClientePedidos() {
  const r = await pedir(API + 'admin/cliente-pedidos.php');
  cpOriginal = { general: r.general, puede_general: r.puede_general, sucursales: r.sucursales.map((s) => ({ id: s.id, activo: s.activo, ver_pedido: s.ver_pedido, ver_pagar: s.ver_pagar, ver_menu: s.ver_menu !== false })) };
  $('cp-general').checked = r.general;
  $('cp-general').disabled = !r.puede_general;   // solo el dueño enciende o apaga los pedidos por QR de toda la empresa
  $('cp-switch-fila').title = r.puede_general ? '' : 'Solo el dueño de la empresa puede cambiar esto';
  cpMostrar();
  const lista = $('cp-lista');
  lista.replaceChildren();
  const bloqueada = !r.general && !r.puede_general;   // el gerente no puede encenderlo si la empresa lo apagó
  lista.append(arbolSel({
    dato: 'id',
    alCambiar: cpActualizarPendiente,
    grupos: [{ id: '*', nombre: 'Todas las sucursales', hijos: r.sucursales.map((s) => ({ id: String(s.id), nombre: s.nombre, marcado: s.activo, disabled: bloqueada, nota: s.activo && !s.efectivo ? 'apagado por la empresa' : '' })) }],
  }).nodo);
  // Pestañas visibles para el cliente, por sucursal
  const pest = $('cp-pestanas');
  pest.replaceChildren();
  const unaSola = r.sucursales.length === 1;
  const arbol = arbolSel({
    raiz: unaSola ? '' : 'Todas las sucursales',
    abierto: unaSola,
    dato: 'pest',
    alCambiar: cpActualizarPendiente,
    grupos: r.sucursales.map((s) => ({
      id: String(s.id), nombre: s.nombre,
      hijos: [['menu', 'Menú', true], ['pedido', 'Mi pedido', s.ver_pedido], ['pagar', 'Pagar', s.ver_pagar]].map(([campo, nombre, marcado]) => ({ id: `${s.id}:${campo}`, nombre, marcado, ...(campo === 'menu' ? { disabled: true, razon: 'El menú siempre se muestra' } : {}) })),
    })),
  });
  pest.append(arbol.nodo);
  pest.onchange = (ev) => {   // cada sucursal conserva al menos una pestaña
    const x = ev.target;
    if (!x.dataset || !x.dataset.pest) return;
    const sid = x.dataset.pest.split(':')[0];
    const cajas = [...pest.querySelectorAll(`input[data-pest^="${sid}:"]`)];
    if (!cajas.some((c) => c.checked)) { x.checked = true; avisar('Deja al menos una pestaña visible.', true); cpActualizarPendiente(); }
  };
  $('cp-nota-caja').hidden = r.general || r.puede_general;
  $('cp-nota').textContent = 'El dueño desactivó los pedidos por QR en toda la empresa. Solo él puede volver a activarlos.';
  cpActualizarPendiente();
}

/** Envía al servidor todos los cambios pendientes (tipos de pedido y pestañas) y vuelve a leer el estado real. Devuelve true si todo se guardó. */
async function guardarClientePedidos() {
  $('cp-error').textContent = '';
  $('ac-guardar').disabled = true;
  let ok = true;
  try {
    for (const { _cfg, ...cambio } of cpCambios()) await enviarJson(API + (_cfg ? 'admin/cliente-config.php' : 'admin/cliente-pedidos.php'), cambio);
    avisar('Configuración guardada');
  } catch (err) { ok = false; $('cp-error').textContent = err.message; }
  try { await cargarClientePedidos(); await cargarCfgCliente(); cpMesaPintar(); } catch { /* se queda como estaba */ }
  return ok;
}
/* El cliente elige su mesa: interruptor de la empresa. Para que se vea también hace falta «Mesa opcional» u «Mesa obligatoria» en Tomar pedido */
let cpModsBase = true;   // «El cliente ve los modificadores» tal como está guardado
let cpMesaBase = false, cpMesaElegido = false;   // guardado / lo que el usuario dejó elegido (se conserva aunque el interruptor quede bloqueado)
const cpModosMesa = () => [...new Set(cfgCliente.sucursales.map((s) => (s.efectivo && s.efectivo.mesa) || 'opcional'))];
function cpMesaPintar() {
  if (!cfgCliente) return;
  cpModsBase = cfgCliente.ver_mods !== false;
  $('cp-mods').checked = cpModsBase; $('cp-mods').disabled = !cfgCliente.puede_general;
  $('cp-mods-fila').title = cfgCliente.puede_general ? '' : 'Solo el dueño de la empresa puede cambiar esto';
  cpMesaBase = !!cfgCliente.elige_mesa; cpMesaElegido = cpMesaBase;
  cpMesaSync();
  cpMesaMostrar();
}
/** Depende de que el cliente pueda levantar su pedido: si eso está apagado, queda apagado y deshabilitado (con aviso al pasar el cursor). */
function cpMesaSync() {
  if (!cfgCliente) return;
  const pedidos = $('cp-general').checked;
  $('cp-mesa').checked = pedidos && cpMesaElegido;
  $('cp-mesa').disabled = !pedidos || !cfgCliente.puede_general;
  $('cp-mesa-fila').title = !cfgCliente.puede_general ? 'Solo el dueño de la empresa puede cambiar esto' : !pedidos ? 'Primero permite que el cliente levante su propio pedido' : '';
}
function cpMesaMostrar() {
  if (!cfgCliente) return;
  const nota = $('cp-mesa-modo');
  nota.replaceChildren();
  const soloNombre = cpModosMesa().every((m) => m === 'no');
  nota.append(soloNombre
    ? 'Para activar esta opción, elige «Mesa opcional» o «Mesa obligatoria» en Mesa en pedidos para comer aquí (Tomar pedido). '
    : 'La mesa opcional u obligatoria se elige en Mesa en pedidos para comer aquí (Tomar pedido). ');
  const ir = document.createElement('button'); ir.type = 'button'; ir.className = 'enlace-ir'; ir.textContent = 'Ir allí →';
  nota.append(ir);
}
$('cp-mods').addEventListener('change', cpActualizarPendiente);
$('cp-mesa').addEventListener('change', () => { cpMesaElegido = $('cp-mesa').checked; cpActualizarPendiente(); });
$('cp-mesa-modo').addEventListener('click', (ev) => { if (ev.target.closest('button')) caIr('btn-toma-pedidos', $('ct-mesa-seg').closest('.sec')); });
$('ct-mesa-nota').addEventListener('click', (ev) => { if (ev.target.closest('button')) caIr('btn-pedidos-qr', $('cp-mesa-sec')); });

/** Apagado: se oculta la lista de sucursales y solo queda el switch (la selección de sucursales se conserva). */
function cpMostrar() { $('cp-cuerpo').hidden = !$('cp-general').checked; }
$('cp-general').addEventListener('change', () => {
  const cajas = [...document.querySelectorAll('#cp-lista input[data-id]')];
  const grupo = document.querySelector('#cp-lista input[data-grupo]');
  if ($('cp-general').checked && cajas.length && !cajas.some((x) => x.checked) && grupo) { grupo.checked = true; grupo.dispatchEvent(new Event('change', { bubbles: true })); }   // encendido sin ninguna sucursal: se marcan todas
  cpMostrar(); cpMesaSync(); cpActualizarPendiente();
});
$('ac-guardar').addEventListener('click', guardarClientePedidos);

/* Al salir de una página de ajustes con cambios sin guardar se pregunta: Guardar / Descartar / Cancelar. */
let acSaltar = false;
$('ac-guardar').addEventListener('click', async () => { const r = regAbierto(); if (r) { $('ac-guardar').disabled = true; await r.guardar(); acActualizar(); } });
$('ac-extra').addEventListener('click', () => { const r = regAbierto(); if (r && r.extra) r.extra.fn(); });
/* Importaciones de toda la app: si hay archivos o una vista previa sin importar, antes de cambiar de sección se pregunta si se descartan */
document.addEventListener('click', async (ev) => {
  if (acSaltar || typeof importadorPendiente !== 'function') return;
  const b = ev.target.closest('.menu-lateral .nav-ico, .barra-movil button, #ct-ir-pago, .ca-nav');
  if (!b || b.classList.contains('activo')) return;
  const pend = importadorPendiente(); if (!pend) return;
  ev.preventDefault(); ev.stopImmediatePropagation();
  if (pend.api.fase() === 'importando') { avisar('Espera a que termine la importación.', true); return; }
  if (!(await confirmar('Hay información cargada sin importar. ¿Quieres descartarla y salir?', { si: 'Descartar' }))) return;
  pend.api.reiniciar();
  acSaltar = true; b.click(); acSaltar = false;
}, true);
document.addEventListener('click', async (ev) => {
  if (acSaltar || !acSucio()) return;
  const b = ev.target.closest('.menu-lateral .nav-ico, .barra-movil button, dialog.pagina [id$="-cerrar"], #bp-cerrar, #ct-ir-pago, .ca-nav');
  if (!b || b.id === 'ac-guardar' || b.id === 'ac-extra') return;
  if (b.classList.contains('activo')) return;   // el botón de la misma página
  ev.preventDefault(); ev.stopImmediatePropagation();
  const r = await decidirCambios('Tienes cambios sin guardar en esta página. ¿Qué quieres hacer?');
  if (r === null) return;
  if (r === 'guardar' && !(await regAbierto().guardar())) return;
  acSaltar = true; b.click(); acSaltar = false;
}, true);
window.addEventListener('beforeunload', (ev) => { if (acSucio()) { ev.preventDefault(); ev.returnValue = ''; } });
/** Selector «¿Para quién?»: si hay cambios, pregunta antes de repintar con otros valores. */
function protegerSelector(sel, sucio, guardar, repintar) {
  let previo = sel.value;
  const recordar = () => { previo = sel.value; };   // el valor que se veía justo antes de que el usuario lo cambiara
  sel.addEventListener('focus', recordar); sel.addEventListener('pointerdown', recordar);
  sel.addEventListener('change', async () => {
    const nuevo = sel.value;
    sel.value = previo;
    if (sucio()) {
      const r = await decidirCambios('Tienes cambios sin guardar para esta selección. ¿Qué quieres hacer?');
      if (r === null) return;
      if (r === 'guardar' && !(await guardar())) return;
    }
    sel.value = nuevo; previo = nuevo;
    repintar();
  });
}

const cocinaSucio = () => !!datosPrio && ((Number($('pm-prep').value) || 0) !== datosPrio.min_preparacion || chCambios().length > 0 || loteSnap() !== loteOrig || ptSucio());

/* ---- Prioridad y tiempos: por empresa y por sucursal (misma configuración a lo que se marque) ---- */
const PT_CAMPOS = [['urgente_min', 'pt-urgente-min'], ['amarillo_min', 'pt-amarillo-min'], ['naranja_min', 'pt-naranja-min'], ['t1', 'pt-t1'], ['t2', 'pt-t2'], ['t3', 'pt-t3'], ['t4', 'pt-t4'], ['paso', 'pt-paso'], ['retraso', 'pt-retraso']];
let ptBase = null;
const ptCajas = () => [...document.querySelectorAll('#pt-ambitos input[data-d]')];
const ptSeleccion = () => ptCajas().filter((x) => x.checked).map((x) => x.dataset.d);
function ptLeer() {
  const cfg = { urgentes: $('pt-urgentes').checked };
  for (const [k, id] of PT_CAMPOS) cfg[k] = $(id).value === '' ? NaN : Number($(id).value);
  return cfg;
}
const ptSnap = () => JSON.stringify({ s: ptSeleccion(), c: ptLeer() });
const ptSucio = () => ptBase !== null && ptSnap() !== ptBase;
function ptPonerValores(cfg) {
  $('pt-urgentes').checked = cfg.urgentes !== false;
  for (const [k, id] of PT_CAMPOS) $(id).value = cfg[k];
}
/** Los valores que se ven son los del primer destino marcado (empresa primero). */
function ptMostrarDelPrimero() {
  const pt = datosPrio.prioridad_tiempos;
  const primero = ptSeleccion()[0];
  const suc = pt.sucursales.find((x) => String(x.id) === primero);
  ptPonerValores(primero === 'general' ? pt.efectivo_general : suc ? suc.efectivo : pt.defecto);
  const propio = primero === 'general' ? pt.general : suc && suc.propio;
  $('pt-nota').hidden = !(suc && !propio);
  $('pt-nota').textContent = suc && !propio ? 'Esta sucursal usa los valores de la empresa. Al guardar, tendrá los suyos.' : '';
  ptBase = ptSnap(); ptResumen();
}
function ptResumen() {
  const c = ptLeer();
  $('pt-resumen').textContent = c.urgentes ? `Prioridad a ${c.urgente_min} min · colores ${c.amarillo_min}/${c.naranja_min} min · lugares ${c.t1}-${c.t2}-${c.t3}-${c.t4} min` : 'Apagada';
  $('pt-cuerpo').classList.toggle('ja-apagado', !c.urgentes);
}
/* Campos numéricos de Cocina con − / + (misma pieza que el selector de días de Caducidad) */
for (const id of ['pm-prep', 'pt-urgente-min', 'pt-amarillo-min', 'pt-naranja-min', 'pt-t1', 'pt-t2', 'pt-t3', 'pt-t4', 'pt-paso', 'pt-retraso']) {
  const inp = $(id); const caja = el('span', 'ia-stepper');
  const paso = (d) => () => {
    const mn = inp.min === '' ? 0 : Number(inp.min), mx = inp.max === '' ? 9999 : Number(inp.max);
    inp.value = Math.min(mx, Math.max(mn, (Number(inp.value) || 0) + d)); inp.dispatchEvent(new Event('input', { bubbles: true })); inp.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const menos = el('button', '', '−'), mas = el('button', '', '+'); menos.type = mas.type = 'button';
  menos.setAttribute('aria-label', 'Menos'); mas.setAttribute('aria-label', 'Más');
  menos.addEventListener('click', (ev) => { ev.preventDefault(); paso(-1)(); }); mas.addEventListener('click', (ev) => { ev.preventDefault(); paso(1)(); });
  inp.before(caja); caja.append(menos, inp, mas);
}
function ptPoblar() {
  const pt = datosPrio.prioridad_tiempos;
  const previas = ptSeleccion();
  const cont = $('pt-ambitos');
  cont.replaceChildren();
  const opciones = [];
  if (pt.puede_general) opciones.push(['general', 'Toda la empresa (valor por defecto)']);
  for (const s of pt.sucursales) opciones.push([String(s.id), s.nombre]);
  const quedan = previas.filter((v) => opciones.some(([o]) => o === v));
  ambitoArbol(cont, opciones, quedan.length ? quedan : [opciones[0][0]], 'd', pt.puede_general ? 'Toda la empresa y sucursales' : 'Todas las sucursales');
  ptMostrarDelPrimero();
}
$('pt-ambitos').addEventListener('change', (ev) => {
  if (ev.target.dataset.d === undefined) return;
  if (ptSeleccion().length === 0) ambitoPorDefecto('pt-ambitos', 'd');   // si quitas todo, queda «Toda la empresa» (o la primera sucursal)
  const campos = (({ s, ...r }) => JSON.stringify(r))(JSON.parse(ptSnap()));
  const base = (({ s, ...r }) => JSON.stringify(r))(JSON.parse(ptBase));
  if (campos === base) ptMostrarDelPrimero(); else acActualizar();   // con valores escritos, se aplicarán a todo lo marcado
});
for (const id of ['pt-urgentes', ...PT_CAMPOS.map(([, i]) => i)]) $(id).addEventListener('input', () => { ptResumen(); acActualizar(); });
$('pt-urgentes').addEventListener('change', () => { ptResumen(); acActualizar(); });
$('pt-fabrica').addEventListener('click', () => { ptPonerValores(datosPrio.prioridad_tiempos.defecto); ptResumen(); acActualizar(); });

/** Guarda todo lo pendiente de Ajustes de cocina (minutos de agenda, distribución y preparar en lote). Devuelve true si salió bien. */
async function guardarCocina() {
  $('pr-error').textContent = '';
  try {
    if ((Number($('pm-prep').value) || 0) !== datosPrio.min_preparacion) await enviarJson(API + 'admin/prioridades.php', { accion: 'modalidad', aqui: datosPrio.modalidad.aqui, llevar: datosPrio.modalidad.llevar, prep: Number($('pm-prep').value) || 0 });
    for (const c of chCambios()) await enviarJson(API + 'admin/prioridades.php', { accion: 'cocina_horizontal', ...c });
    if (loteSnap() !== loteOrig) {
      // Los platillos de una categoría completa ya van incluidos: solo se guardan los sueltos de las demás
      const completas = new Set(datosPrio.productos.filter((p) => loteCats.has(p.categoria_id)).map((p) => p.id));
      await enviarJson(API + 'admin/prioridades.php', { accion: 'lote', categorias: [...loteCats], productos: [...loteProds].filter((id) => !completas.has(id)),
        modificadores: [...loteMods].map((k) => { const [producto_id, extra_id] = k.split(':').map(Number); return { producto_id, extra_id }; }).filter((m) => !completas.has(m.producto_id) && !loteProds.has(m.producto_id)) });
    }
    if (ptSucio()) {
      const cfg = ptLeer();
      await enviarJson(API + 'admin/prioridades.php', { accion: 'prioridad_tiempos', destinos: ptSeleccion(), cfg });
    }
    avisar('Ajustes de cocina guardados');
    await cargarAjustes();
    return true;
  } catch (err) { $('pr-error').textContent = err.message; return false; }
}
PAG['dlg-prioridades'] = { sucio: cocinaSucio, guardar: guardarCocina };

$('btn-prioridades').addEventListener('click', async () => {
  $('pr-error').textContent = '';
  try { await cargarAjustes(); } catch (err) { avisar(err.message, true); return; }
  abrirPagina(dlgAjustes, 'btn-prioridades');
});
$('pm-prep').addEventListener('input', acActualizar);
$('pr-cerrar').addEventListener('click', () => dlgAjustes.close());

/* Ajustes de tomar pedidos: interruptor del código rápido. Lo cambian el dueño (empresa o cualquier sucursal) y el gerente
   (solo su sucursal). Se guarda con el botón Guardar de la barra. */
const dlgTomaPedidos = $('dlg-toma-pedidos');

let tpOrig = null; let tpEstado = new Map(); let tpSucursales = [];
let tmOrig = null; let tmEstado = new Map();
let pmOrig = null; let pmGrupo = null; let pmArbol = null;
let ceOrig = null; let ceEstado = new Map(); let ceSucursales = [];

/** Botón «Caja» en Tomar pedidos: interruptor general y una casilla por sucursal (mismo esquema que el código rápido). */
function pintarCajaEnPedidos(cp) {
  ceOrig = { general: cp.general, puede_general: cp.puede_general, sucursales: cp.sucursales.map((s) => ({ id: s.id, activo: s.activo })) };
  ceEstado = new Map(cp.sucursales.map((s) => [s.id, s.activo]));
  ceSucursales = cp.sucursales;
  $('ce-general-fila').hidden = !cp.puede_general;
  $('ce-general').checked = cp.general;
  $('ce-nota').hidden = cp.general || cp.puede_general;
  cePintarLista();
}
function cePintarLista() {
  const lista = $('ce-lista');
  lista.replaceChildren();
  for (const s of ceSucursales) {
    const x = el('input'); x.type = 'checkbox'; x.checked = $('ce-general').checked && ceEstado.get(s.id); x.disabled = !$('ce-general').checked;
    x.title = x.disabled ? 'Apagado para toda la empresa' : '';
    x.addEventListener('change', () => { ceEstado.set(s.id, x.checked); acActualizar(); });
    const fila = el('label', 'lote-op'); fila.append(x, el('span', '', s.nombre));
    lista.append(fila);
  }
}
function ceCambios() {
  if (!ceOrig) return [];
  const g = $('ce-general').checked; const c = [];
  if (ceOrig.puede_general && g !== ceOrig.general) c.push({ ambito: 'general', activo: g });
  if (g) for (const s of ceOrig.sucursales) if (ceEstado.get(s.id) !== s.activo) c.push({ ambito: 'sucursal', sucursal_id: s.id, activo: ceEstado.get(s.id) });
  return c;
}

/** Dibuja el interruptor general y una casilla por sucursal con el estado que manda el servidor. */
function pintarCodigoRapido(cr) {
  tpOrig = { general: cr.general, puede_general: cr.puede_general, sucursales: cr.sucursales.map((s) => ({ id: s.id, activo: s.activo })) };
  tpEstado = new Map(cr.sucursales.map((s) => [s.id, s.activo]));
  tpSucursales = cr.sucursales;
  $('tp-general-fila').hidden = !cr.puede_general;
  $('tp-general').checked = cr.general;
  $('tp-nota').hidden = cr.general || cr.puede_general;
  tpPintarLista();
}
function tpPintarLista() {
  const lista = $('tp-lista');
  lista.replaceChildren();
  for (const s of tpSucursales) {
    const x = el('input'); x.type = 'checkbox'; x.checked = $('tp-general').checked && tpEstado.get(s.id); x.disabled = !$('tp-general').checked;
    x.addEventListener('change', () => { tpEstado.set(s.id, x.checked); acActualizar(); });
    const fila = el('label', 'lote-op'); fila.append(x, el('span', '', s.nombre));
    lista.append(fila);
  }
}
function tpCambios() {
  if (!tpOrig) return [];
  const g = $('tp-general').checked; const c = [];
  if (tpOrig.puede_general && g !== tpOrig.general) c.push({ ambito: 'general', activo: g });
  if (g) for (const s of tpOrig.sucursales) if (tpEstado.get(s.id) !== s.activo) c.push({ ambito: 'sucursal', sucursal_id: s.id, activo: tpEstado.get(s.id) });
  return c;
}
function pintarPedirPorMesa(pm) {
  tmOrig = { general: pm.general, puede_general: pm.puede_general, sucursales: pm.sucursales.map((s) => ({ id: s.id, activo: s.activo })) };
  tmEstado = new Map(pm.sucursales.map((s) => [s.id, s.activo]));
  $('tm-general-fila').hidden = !pm.puede_general;
  $('tm-general').checked = pm.general;
  const lista = $('tm-lista');
  lista.replaceChildren();
  for (const s of pm.sucursales) {
    const x = el('input'); x.type = 'checkbox'; x.checked = s.activo;
    const topado = !pm.puede_general && !pm.general && !s.activo;   // el dueño no lo activó para toda la empresa
    x.disabled = topado;
    x.addEventListener('change', () => { tmEstado.set(s.id, x.checked); acActualizar(); });
    const fila = el('label', 'lote-op'); fila.append(x, el('span', '', s.nombre)); if (topado) fila.title = 'Lo activa el administrador de la empresa.';
    lista.append(fila);
  }
}
/** «Usar el plano al elegir la mesa»: cascada «Toda la empresa» → sucursales (solo si el plano de mesas está disponible). */
function pintarPlanoMesas(pm) {
  $('pm-sec').hidden = !planoDisponible() || !pm;
  if (!pm) return;
  pmOrig = { general: pm.general, puede_general: pm.puede_general, sucursales: pm.sucursales.map((x) => ({ id: x.id, activo: x.activo })) };
  pmGrupo = pm.sucursales.map((x) => { const topado = !pm.puede_general && !pm.general && !x.activo; return { id: String(x.id), nombre: x.nombre, propio: true, marcado: x.activo, hijos: [], disabled: topado, razon: topado ? 'Lo activa el administrador de la empresa.' : '' }; });
  pmArbol = arbolSel({ raiz: pm.puede_general ? 'Toda la empresa' : '', grupos: pmGrupo, abierto: pm.sucursales.length < 4, alCambiar: acActualizar });
  $('pm-arbol').replaceChildren(pmArbol.nodo);
}
function pmCambios() {
  if (!pmOrig || !pmGrupo) return [];
  const c = [];
  const todas = pmGrupo.length > 0 && pmGrupo.every((g) => g.marcado);
  if (pmOrig.puede_general && todas !== pmOrig.general) c.push({ ambito: 'general', activo: todas });
  for (const g of pmGrupo) { const o = pmOrig.sucursales.find((x) => String(x.id) === g.id); if (o && !!g.marcado !== o.activo) c.push({ ambito: 'sucursal', sucursal_id: Number(g.id), activo: !!g.marcado }); }
  return c;
}
function tmCambios() {
  if (!tmOrig) return [];
  const c = [];
  if (tmOrig.puede_general && $('tm-general').checked !== tmOrig.general) c.push({ ambito: 'general', activo: $('tm-general').checked });
  for (const s of tmOrig.sucursales) if (tmEstado.get(s.id) !== s.activo) c.push({ ambito: 'sucursal', sucursal_id: s.id, activo: tmEstado.get(s.id) });
  return c;
}
/** Guarda lo pendiente de Ajustes de Tomar pedidos (pedir por mesa y código rápido). Devuelve true si salió bien. */
async function guardarTomaPedidos() {
  $('tp-error').textContent = ''; $('ce-error').textContent = ''; $('tm-error').textContent = ''; $('ct-error').textContent = '';
  try {
    if (ctSucio()) await guardarTiposPedido();
    for (const c of tmCambios()) await enviarJson(API + 'admin/prioridades.php', { accion: 'pedir_por_mesa', ...c });
    for (const c of pmCambios()) await enviarJson(API + 'admin/prioridades.php', { accion: 'plano_mesas', ...c });
    for (const c of tpCambios()) await enviarJson(API + 'admin/prioridades.php', { accion: 'codigo_rapido', ...c });
    for (const c of ceCambios()) await enviarJson(API + 'admin/prioridades.php', { accion: 'caja_en_pedidos', ...c });
    avisar('Ajustes de Tomar pedidos guardados');
    await cargarCfgCliente();
    const ap = await pedir(API + 'admin/prioridades.php');
    pintarCodigoRapido(ap.codigo_rapido); pintarCajaEnPedidos(ap.caja_en_pedidos); pintarPedirPorMesa(ap.pedir_por_mesa); pintarPlanoMesas(ap.plano_mesas); acActualizar();
    return true;
  } catch (err) {
    $('tp-error').textContent = err.message;
    try { await cargarCfgCliente(); } catch { /* se queda como estaba */ }
    try { const ap = await pedir(API + 'admin/prioridades.php'); pintarCodigoRapido(ap.codigo_rapido); pintarCajaEnPedidos(ap.caja_en_pedidos); pintarPedirPorMesa(ap.pedir_por_mesa); pintarPlanoMesas(ap.plano_mesas); acActualizar(); } catch { /* se queda como estaba */ }
    return false;
  }
}
$('tm-general').addEventListener('change', acActualizar);
$('tp-general').addEventListener('change', () => { tpPintarLista(); acActualizar(); });
$('ce-general').addEventListener('change', () => { cePintarLista(); acActualizar(); });
PAG['dlg-toma-pedidos'] = { sucio: () => tpCambios().length > 0 || ceCambios().length > 0 || tmCambios().length > 0 || pmCambios().length > 0 || ctSucio(), guardar: guardarTomaPedidos };

$('btn-toma-pedidos').addEventListener('click', async () => {
  $('tp-error').textContent = '';
  try { const ap = await pedir(API + 'admin/prioridades.php'); pintarCodigoRapido(ap.codigo_rapido); pintarCajaEnPedidos(ap.caja_en_pedidos); pintarPedirPorMesa(ap.pedir_por_mesa); pintarPlanoMesas(ap.plano_mesas); await cargarCfgCliente(); } catch (err) { avisar(err.message, true); return; }
  abrirPagina(dlgTomaPedidos, 'btn-toma-pedidos');
});
$('tp-cerrar').addEventListener('click', () => dlgTomaPedidos.close());


/* ---- Ajustes de Repartidor (solo el dueño): en qué sucursales hay reparto, quiénes reparten, quién asigna y mensaje ---- */
const dlgReparto = $('dlg-reparto-ajustes');
let repOrig = null, repDatos = null, repSuc = new Set(), repGente = new Set();
const REP_ROL = { admin: 'Administrador', gerente: 'Gerente', caja: 'Caja', mesero: 'Mesero', taquero: 'Cocina', repartidor: 'Repartidor' };
let repRoles = new Set();
const repLeer = () => ({ activo: $('rep-activo').checked, sucursales: [...repSuc].sort((a, b) => a - b), repartidores: [...repGente].sort((a, b) => a - b), roles: [...repRoles].sort(), asignacion: $('rep-asig').value, mensaje: $('rep-msg').value.trim(), interfaz: (document.querySelector('input[name="rep-ui"]:checked') || {}).value || 'compacta' });
const repSucio = () => repOrig !== null && JSON.stringify(repLeer()) !== JSON.stringify(repOrig);
function repPintarArboles() {
  const d = repDatos;
  // Dónde: «Toda la empresa» → sucursales
  const a1 = arbolSel({
    raiz: 'Toda la empresa',
    grupos: d.sucursales.map((x) => ({ id: x.id, nombre: x.nombre, propio: true, marcado: repSuc.has(x.id), hijos: [] })),
    alCambiar: () => {},
  });
  const gr1 = a1.nodo.querySelectorAll('.as-grupo');
  d.sucursales.forEach((x, i) => {
    const cb = gr1[i].querySelector('input[data-grupo]');
    cb.addEventListener('change', () => { if (cb.checked) repSuc.add(x.id); else repSuc.delete(x.id); repAlCambiarSuc(); });
  });
  a1.nodo.querySelector('.as-raiz input').addEventListener('change', (ev) => {
    for (const x of d.sucursales) if (ev.target.checked) repSuc.add(x.id); else repSuc.delete(x.id);
    repAlCambiarSuc();
  });
  $('rep-suc').replaceChildren(d.sucursales.length ? a1.nodo : el('p', 'ayuda', 'Aún no hay sucursales.'));
  repPintarGente();
}
function repAlCambiarSuc() { $('rep-campos-sec').hidden = repSuc.size === 0; repPintarGente(); acActualizar(); }
function repVisibles() { const on = $('rep-activo').checked; $('rep-suc').hidden = !on; $('rep-resto').hidden = !on; }
function repPintarGente() {
  const d = repDatos, nomSuc = new Map(d.sucursales.map((x) => [x.id, x.nombre]));
  const porRol = new Map();
  // Solo quien puede repartir de verdad: administrador, gerentes y repartidores ya tienen acceso por su puesto, y solo cuenta el personal de las sucursales con reparto
  const disponibles = d.personal.filter((u) => !['admin', 'gerente', 'repartidor'].includes(u.rol) && u.sucursales.some((s) => repSuc.has(s)));
  for (const u of disponibles) { if (!porRol.has(u.rol)) porRol.set(u.rol, []); porRol.get(u.rol).push(u); }
  const fijos = ['caja', 'mesero', 'taquero'];
  const orden = [...fijos.filter((r) => porRol.has(r)), ...[...porRol.keys()].filter((r) => !fijos.includes(r))];
  const grupos = orden.map((r) => ({
    id: r, nombre: REP_ROL[r] || r,
    // Un puesto completo se puede marcar (queda el puesto, no solo las personas de hoy); admin, gerente y repartidor ya tienen acceso por su puesto
    propio: true, marcado: repRoles.has(r),
    hijos: porRol.get(r).map((u) => {
      return { id: u.id, nombre: u.nombre, nota: u.sucursales.map((s) => nomSuc.get(s)).filter(Boolean).join(', '), marcado: u.por_rol || repGente.has(u.id), disabled: u.por_rol,
        razon: u.por_rol ? (u.rol === 'repartidor' ? 'Su puesto es Repartidor: ya reparte.' : 'Ya tiene acceso a todas las pantallas por su puesto.') : '' };
    }),
  }));
  const a = arbolSel({
    raiz: 'Todo el personal', abierto: false, grupos,
    alCambiar: () => {
      const vistos = new Set(grupos.flatMap((g) => g.hijos).map((h) => h.id));
      const marcados = grupos.filter((g) => !(g.propio && g.marcado)).flatMap((g) => g.hijos).filter((h) => h.marcado).map((h) => h.id);
      repGente = new Set([...repGente].filter((id) => !vistos.has(id)).concat(marcados));   // quien no se ve (otra sucursal) conserva lo que tenía
      repRoles = new Set([...repRoles].filter((r) => !grupos.some((g) => g.id === r)).concat(grupos.filter((g) => g.marcado).map((g) => g.id)));
      acActualizar();
    },
  });
  $('rep-gente').replaceChildren(disponibles.length ? a.nodo : el('p', 'ayuda', repSuc.size ? 'Aún no hay personal asignado a estas sucursales. Dalo de alta o asígnalo en Usuarios.' : 'Primero elige en qué sucursales hay reparto.'));
}
function repPintar(r) {
  repDatos = r;
  repSuc = new Set(r.cfg.sucursales);
  repRoles = new Set(r.cfg.roles || []);
  repGente = new Set(r.personal.filter((u) => u.reparte && !u.por_rol && !repRoles.has(u.rol)).map((u) => u.id));
  $('rep-activo').checked = r.cfg.activo; repVisibles();
  $('rep-asig').value = r.cfg.asignacion; $('rep-msg').value = r.cfg.mensaje; repAsigPintar();
  for (const x of document.querySelectorAll('input[name="rep-ui"]')) x.checked = x.value === (r.cfg.interfaz || 'compacta');
  $('rep-campos-sec').hidden = repSuc.size === 0;
  repPintarArboles();
  repOrig = repLeer();
}
async function guardarReparto() {
  $('rep-error').textContent = '';
  try {
    await enviarJson(API + 'admin/reparto.php', repLeer());
    repPintar(await pedir(API + 'admin/reparto.php'));
    avisar('Ajustes de Repartidor guardados');
    acActualizar();
    return true;
  } catch (err) { $('rep-error').textContent = err.message; return false; }
}
PAG['dlg-reparto-ajustes'] = { sucio: repSucio, guardar: guardarReparto };
$('rep-activo').addEventListener('change', () => {
  if ($('rep-activo').checked && repSuc.size === 0 && repDatos) { for (const x of repDatos.sucursales) repSuc.add(x.id); repPintarArboles(); $('rep-campos-sec').hidden = false; }   // al encenderlo, arranca en todas las sucursales
  repVisibles(); acActualizar();
});
const repAsigPintar = () => {
  const v = $('rep-asig').value;
  for (const b of $('rep-asig-seg').querySelectorAll('button')) b.classList.toggle('on', b.dataset.v === v);
  $('rep-asig-frase').textContent = { toma: 'Cada repartidor toma de la lista el pedido que va a llevar.', caja: 'Quien está en Caja elige qué repartidor lleva cada pedido.', ambos: 'Caja puede asignar el pedido, o el repartidor lo toma él mismo.' }[v] || '';
};
$('rep-asig-seg').addEventListener('click', (ev) => { const b = ev.target.closest('button[data-v]'); if (!b) return; $('rep-asig').value = b.dataset.v; $('rep-asig').dispatchEvent(new Event('change', { bubbles: true })); });
$('rep-asig').addEventListener('change', () => { repAsigPintar(); acActualizar(); }); $('rep-ui').addEventListener('change', acActualizar); $('rep-msg').addEventListener('input', acActualizar);
$('btn-reparto-cfg').addEventListener('click', async () => {
  $('rep-error').textContent = '';
  try { repPintar(await pedir(API + 'admin/reparto.php')); } catch (err) { avisar(err.message, true); return; }
  abrirPagina(dlgReparto, 'btn-reparto-cfg');
});

/* ---- Carriles de cocina (solo el dueño): nombre, color y regla de cada carril, para toda la empresa o por sucursal ---- */
const dlgCarriles = $('dlg-carriles');
let crEstado = null;     // lo que manda el servidor (carriles de la empresa y de cada sucursal, estaciones y categorías)
let crLista = [];        // carriles que se están editando
const crAbiertos = new Set();   // ids de carriles expandidos (por defecto todos compactos)
const COLORES_CR = [['verde', '🟢 Verde'], ['naranja', '🟠 Naranja'], ['azul', '🔵 Azul'], ['morado', '🟣 Morado'], ['rojo', '🔴 Rojo'], ['gris', '⚪ Gris'], ['amarillo', '🟡 Amarillo'], ['turquesa', '🩵 Turquesa'], ['rosa', '🌸 Rosa'], ['cafe', '🟤 Café'], ['indigo', '🫐 Índigo'], ['lima', '🍏 Lima'], ['celeste', '💧 Celeste'], ['vino', '🍷 Vino']];
const TIPOS_CR = [['aqui', '🍽 Comer aquí'], ['llevar', '🥡 Llevar'], ['recoger', '🛍 Recoger'], ['domicilio', '🛵 A domicilio']];
/**
 * Fila raíz de la cascada estándar para listas de casillas ya pintadas: «Todos» (casilla con estado parcial + contador) que marca o
 * desmarca todo y colapsa/expande la lista. Sustituye al antiguo botón «Seleccionar todo». `cajas` es un arreglo o una función que lo devuelve.
 */
function filaRaizSel(contenedor, cajas, nombre = 'Todos') {
  const lista = () => (typeof cajas === 'function' ? cajas() : cajas);
  const x = document.createElement('input'); x.type = 'checkbox'; x.dataset.grupo = '1';
  const fl = el('span', 'as-flecha', '▾'); const chip = el('span', 'as-chip', '');
  const f = el('div', 'as-fila as-raiz sel-todo'); f.append(fl, x, el('span', 'as-nom', nombre), chip);
  contenedor.classList.add('con-raiz', 'raiz-cerrada'); fl.textContent = '▸';   // la jerarquía mayor arranca siempre colapsada
  const libres = () => lista().filter((c) => !c.disabled);
  const sincronizar = () => {
    const a = libres(), n = a.filter((c) => c.checked).length;
    x.checked = a.length > 0 && n === a.length; x.indeterminate = n > 0 && n < a.length;
    chip.textContent = !a.length ? '' : n === a.length ? 'Todos' : n ? `${n} de ${a.length}` : 'Ninguno'; chip.className = 'as-chip' + (n ? ' on' : '');
  };
  x.addEventListener('change', () => {
    const v = x.checked;
    for (const c of libres()) if (c.checked !== v) { c.checked = v; c.dispatchEvent(new Event('change', { bubbles: true })); }
    sincronizar();
  });
  f.addEventListener('click', (ev) => {
    if (ev.target === x) return;
    const cerrada = contenedor.classList.toggle('raiz-cerrada'); fl.textContent = cerrada ? '▸' : '▾';
  });
  contenedor.addEventListener('change', (ev) => { if (ev.target !== x) sincronizar(); });
  sincronizar();
  f._sincronizar = sincronizar;
  RAICES_SEL.add(f); f._sync = sincronizar;
  return f;
}
// Las casillas que se marcan desde el código no avisan: las raíces se re-sincronizan solas mientras están en pantalla
const RAICES_SEL = new Set();
setInterval(() => { for (const f of RAICES_SEL) { if (!f.isConnected) RAICES_SEL.delete(f); else if (f.offsetParent) f._sync(); } }, 700);
const selTodoJerarquico = (contenedor, cajas, nombre) => filaRaizSel(contenedor, cajas, nombre);
/**
 * Grupo colapsable de la cascada estándar: la fila del grupo (casilla del padre) y su bloque de hijos. Marcar el padre marca todos
 * los hijos, desmarcarlo los desmarca, y el padre queda parcial cuando solo algunos están marcados. Solo el nombre/flecha pliega.
 */
function grupoPlegable(fila, sub, hijos, alCambiar) {
  const padre = fila.querySelector('input[type="checkbox"]');
  const fl = el('span', 'as-flecha', '▾'); fila.prepend(fl); fila.classList.add('as-grupo-fila');
  const lista = () => (typeof hijos === 'function' ? hijos() : hijos);
  const sincronizar = () => {
    const h = lista().filter((x) => !x.disabled);
    padre.checked = h.length > 0 && h.every((x) => x.checked);
    padre.indeterminate = !padre.checked && h.some((x) => x.checked);
  };
  padre.addEventListener('change', () => {
    const valor = padre.checked; // se fija antes: cada change de un hijo resincroniza al padre
    for (const x of lista()) if (!x.disabled && x.checked !== valor) { x.checked = valor; x.dispatchEvent(new Event('change', { bubbles: true })); }
    padre.checked = valor; padre.indeterminate = false;
    sincronizar(); if (alCambiar) alCambiar();
  });
  sub.addEventListener('change', () => { sincronizar(); if (alCambiar) alCambiar(); });
  fila.addEventListener('click', (ev) => {
    if (ev.target.closest('input')) return;
    ev.preventDefault();
    sub.hidden = !sub.hidden; fl.textContent = sub.hidden ? '▸' : '▾';
  });
  sincronizar();
  return sincronizar;
}
/** Lista «¿Para quién?» en cascada estándar: un grupo (todas las sucursales / toda la empresa) que se expande en sus destinos. `atributo` es el data-* de cada casilla (d, v). */
/** Si «¿Para quién?» se queda sin ningún destino, vuelve al valor por defecto: «Toda la empresa» (o la primera sucursal si no hay empresa), sin avisos. */
function ambitoPorDefecto(contId, atributo) {
  const x = document.querySelector(`#${contId} input[data-${atributo}]`);
  if (!x || x.checked) return;
  if (x.dataset.grupo) x.checked = true; else x.click();
}
function ambitoArbol(cont, opciones, marcar, atributo, titulo = 'Todas las sucursales') {
  if (opciones.length && opciones[0][0] === 'general') return ambitoCascadaEmpresa(cont, opciones, marcar, atributo);
  const a = arbolSel({ grupos: [{ id: '*', nombre: titulo, hijos: opciones.map(([v, tx]) => ({ id: v, nombre: tx, marcado: marcar.includes(v) })) }], dato: atributo, abierto: false });
  cont.append(a.nodo);
  return a;
}
/**
 * «¿Para quién?» cuando hay «Toda la empresa»: esa fila es la raíz (su casilla es el destino «general») y las sucursales cuelgan de ella.
 * Marcar o desmarcar la raíz marca o desmarca todas las sucursales de golpe.
 */
function ambitoCascadaEmpresa(cont, opciones, marcar, atributo) {
  const nodo = el('div', 'as-arbol');
  const [, nombreRaiz] = opciones[0];
  const mk = (v, esRaiz) => { const x = document.createElement('input'); x.type = 'checkbox'; x.dataset[atributo] = v; if (esRaiz) { x.dataset.grupo = '1'; x.dataset.nombre = nombreRaiz; } x.checked = marcar.includes(v); return x; };
  const cbRaiz = mk('general', true);
  const fl = el('span', 'as-flecha', '▸'); const chip = el('span', 'as-chip', '');
  const raiz = el('div', 'as-fila as-raiz'); raiz.append(fl, cbRaiz, el('span', 'as-nom', nombreRaiz), chip);
  const cuerpo = el('div', 'as-cuerpo'); cuerpo.hidden = true;
  const hijos = [];
  for (const [v, tx] of opciones.slice(1)) {
    const hc = mk(v, false); hijos.push(hc);
    const f = el('div', 'as-fila as-h'); f.append(el('span', 'as-flecha', ''), hc, el('span', 'as-nom', tx));
    cuerpo.append(f);
  }
  const sync = () => {
    const todas = [cbRaiz, ...hijos], n = todas.filter((x) => x.checked).length;
    cbRaiz.indeterminate = !(cbRaiz.checked && hijos.every((x) => x.checked)) && (cbRaiz.checked || hijos.some((x) => x.checked)) && hijos.length > 0;
    const tx = n === todas.length ? 'Todos' : n ? `${n} de ${todas.length}` : 'Ninguno';
    if (chip.textContent !== tx) chip.textContent = tx;
    chip.className = 'as-chip' + (n ? ' on' : '');
  };
  // Un clic en la raíz: si todo estaba marcado, desmarca todo; si no (vacío o parcial), marca todo
  let llenoAntes = false;
  cbRaiz.addEventListener('click', () => { llenoAntes = !cbRaiz.checked && hijos.every((h) => h.checked); }, true);   // en «click» la casilla ya cambió: lo de antes es lo contrario
  cbRaiz.addEventListener('change', () => { cbRaiz.checked = !llenoAntes; for (const h of hijos) h.checked = cbRaiz.checked; sync(); });
  nodo.addEventListener('change', sync);
  raiz.addEventListener('click', (ev) => { if (ev.target === cbRaiz) return; cuerpo.hidden = !cuerpo.hidden; fl.textContent = cuerpo.hidden ? '▸' : '▾'; });
  nodo.append(raiz, cuerpo);
  cont.append(nodo);
  sync(); setInterval(() => { if (nodo.isConnected) sync(); }, 900);
  return { nodo, refrescar: sync };
}
const RAZON_OFF = 'Deshabilitado por el administrador (se activa en Ajustes de Tomar pedidos)';
/** Todos los tipos; el tercer valor es true si el administrador lo tiene apagado (se muestra deshabilitado). */
const tiposConEstado = (habilitados) => TIPOS_CR.map(([v, tx]) => [v, tx, Array.isArray(habilitados) && !habilitados.includes(v)]);
const copiaCarriles = (l) => l.map((c) => ({ ...c, tipos: [...c.tipos], estaciones: [...c.estaciones], categorias: [...c.categorias], productos: [...(c.productos || [])] }));

function crAmbito() { const v = $('cr-ambito').value; return v === 'general' ? { ambito: 'general' } : { ambito: 'sucursal', sucursal_id: Number(v) }; }

function crCargarAmbito() {
  const v = $('cr-ambito').value;
  const suc = crEstado.sucursales.find((s) => String(s.id) === v);
  $('cr-heredar-fila').hidden = v === 'general' && !crEstado.general_propio;
  if (v === 'general') {
    $('cr-heredar-fila').hidden = false;
    $('cr-heredar').checked = !crEstado.general_propio;
    $('cr-heredar').nextElementSibling.textContent = 'Usar los de siempre (Comer aquí / Para llevar)';
    crLista = copiaCarriles(crEstado.general);
  } else {
    $('cr-heredar-fila').hidden = false;
    $('cr-heredar').checked = !suc.propio;
    $('cr-heredar').nextElementSibling.textContent = 'Usar los carriles de toda la empresa';
    crLista = copiaCarriles(suc.carriles);
  }
  crPintar();
  crBase = crSnap();
  acActualizar();
}

function crPintar() {
  const editar = crEstado.puede_editar;
  const hereda = !editar || $('cr-heredar').checked;     // se edita cuando el ámbito no usa los carriles heredados
  const suc = crEstado.sucursales.find((s) => String(s.id) === $('cr-ambito').value);
  $('cr-heredado').hidden = !editar || !$('cr-heredar').checked || $('cr-ambito').value === 'general';
  $('cr-acciones').hidden = hereda;
  $('cr-heredar-fila').hidden = !editar;
  $('cr-ambito').closest('label').hidden = $('cr-ambito').options.length < 2;   // el gerente solo tiene su sucursal
  const caja = $('cr-lista');
  caja.replaceChildren();
  crLista.forEach((c, n) => {
    const t = el('article', 'cr-carril' + (hereda ? ' solo-lectura' : '')); t.dataset.k = 'cr' + c.id;
    const cab = el('div', 'cr-cab');
    const nombre = document.createElement('input');
    nombre.type = 'text'; nombre.maxLength = 40; nombre.value = c.nombre; nombre.placeholder = 'Ej. 🦐 Mariscos'; nombre.setAttribute('aria-label', 'Nombre del carril'); nombre.disabled = hereda;
    nombre.addEventListener('input', () => { c.nombre = nombre.value; });
    const color = document.createElement('select');
    color.setAttribute('aria-label', 'Color'); color.disabled = hereda;
    for (const [v, tx] of COLORES_CR) color.append(new Option(tx, v));
    color.value = c.color;
    color.addEventListener('change', () => { c.color = color.value; });
    cab.append(el('span', 'cr-num', String(n + 1)), nombre, color);
    if (suc) {   // en una sucursal: interruptor para mostrar u ocultar este carril solo ahí (queda pendiente hasta «Guardar»)
      const interr = el('label', 'cr-activo');
      const sw = document.createElement('input'); sw.type = 'checkbox'; sw.checked = !suc.apagados.includes(c.id);
      sw.addEventListener('change', () => {
        $('cr-error').textContent = '';
        const apagados = new Set(suc.apagados); if (sw.checked) apagados.delete(c.id); else apagados.add(c.id);
        if (crLista.length > 0 && crLista.every((k) => apagados.has(k.id))) { sw.checked = true; $('cr-error').textContent = 'Debe quedar al menos un carril activo.'; return; }
        suc.apagados = [...apagados];
        acActualizar();
      });
      interr.append(sw, el('span', '', 'Activo'));
      cab.append(interr);
    }
    if (!hereda) {
      const mover = (d) => { const j = n + d; if (j < 0 || j >= crLista.length) return; [crLista[n], crLista[j]] = [crLista[j], crLista[n]]; crPintar(); };
      const sube = el('button', 'btn chico', '↑'); sube.type = 'button'; sube.title = 'Subir'; sube.disabled = n === 0; sube.addEventListener('click', () => mover(-1));
      const baja = el('button', 'btn chico', '↓'); baja.type = 'button'; baja.title = 'Bajar'; baja.disabled = n === crLista.length - 1; baja.addEventListener('click', () => mover(1));
      const borra = el('button', 'btn chico peligro', '🗑'); borra.type = 'button'; borra.title = 'Quitar carril'; borra.disabled = crLista.length <= 1;
      borra.addEventListener('click', () => { crLista.splice(n, 1); crPintar(); });
      cab.append(sube, baja, borra);
    }
    t.append(cab);
    const grupo = (titulo, opciones, marcados, alCambiar, vacio) => {
      const g = el('fieldset', 'cr-grupo');
      g.dataset.vacio = 'Todos';
      g.append(el('legend', '', titulo));
      if (!opciones.length) { g.append(el('p', 'ayuda', vacio)); t.append(g); return; }
      const fila = el('div', 'lote-lista');
      for (const [v, tx, off] of opciones) {
        const x = document.createElement('input'); x.type = 'checkbox'; x.checked = marcados.includes(v); x.disabled = hereda || !!off; x.dataset.nombre = String(tx).replace(/^[^\p{L}\p{N}]+/u, '');
        x.addEventListener('change', () => alCambiar(v, x.checked));
        const l = el('label', 'lote-op'); l.append(x, el('span', '', tx)); if (off) l.title = RAZON_OFF;
        fila.append(l);
      }
      g.append(fila); t.append(g);
    };
    const poner = (lista, v, si) => { const i = lista.indexOf(v); if (si && i < 0) lista.push(v); if (!si && i >= 0) lista.splice(i, 1); };
    grupo('Tipo de pedido', tiposConEstado(crEstado && crEstado.tipos_habilitados), c.tipos, (v, si) => poner(c.tipos, v, si), '');
    grupo('Estación (parrilla) de los platillos', crEstado.estaciones.map((e) => [e.id, e.nombre]), c.estaciones, (v, si) => poner(c.estaciones, v, si), 'Aún no hay estaciones. Créalas en Ajustes · Cocina.');
    grupo('Categoría de los platillos', crEstado.categorias.map((k) => [k, k]), c.categorias, (v, si) => poner(c.categorias, v, si), 'Aún no hay categorías.');
    // Platillos en específico (además de categorías enteras): agrupados por categoría y colapsados
    if (!c.productos) c.productos = [];
    const gp = el('fieldset', 'cr-grupo');
    gp.dataset.vacio = 'Ninguno';
    gp.append(el('legend', '', 'Platillos en específico'));
    const porCat = new Map();
    for (const pr of (crEstado.productos || [])) { if (!porCat.has(pr.categoria)) porCat.set(pr.categoria, []); porCat.get(pr.categoria).push(pr); }
    if (!porCat.size) gp.append(el('p', 'ayuda', 'Aún no hay platillos.'));
    const prodBoxes = [];
    for (const [cat, lista] of porCat) {
      const det = el('details', 'cr-platillos');
      det.open = lista.some((pr) => c.productos.includes(pr.id));
      const n = lista.filter((pr) => c.productos.includes(pr.id)).length;
      const sum = el('summary', '', `${cat}${n ? ` (${n})` : ''}`);
      det.append(sum);
      const fila = el('div', 'lote-lista');
      for (const pr of lista) {
        const x = document.createElement('input'); x.type = 'checkbox'; x.checked = c.productos.includes(pr.id); x.disabled = hereda; prodBoxes.push(x);
        x.addEventListener('change', () => { poner(c.productos, pr.id, x.checked); const k = lista.filter((q) => c.productos.includes(q.id)).length; sum.textContent = `${cat}${k ? ` (${k})` : ''}`; });
        const l = el('label', 'lote-op'); l.append(x, el('span', '', pr.nombre));
        fila.append(l);
      }
      det.append(fila); gp.append(det);
    }
    t.append(gp);
    // Compactar / expandir: cada carril se pliega a su encabezado (con un resumen de su regla)
    const cuerpo = el('div', 'cr-cuerpo');
    for (const hijo of [...t.children]) if (hijo !== cab) cuerpo.append(hijo);
    const abierto = crAbiertos.has(c.id);
    cuerpo.hidden = !abierto;
    const partes = [];
    const nombresTipo = c.tipos.map((v) => (TIPOS_CR.find((x) => x[0] === v) || [v, v])[1]);
    if (nombresTipo.length) partes.push(nombresTipo.join(' + '));
    if (c.estaciones.length) partes.push(`${c.estaciones.length} parrilla${c.estaciones.length === 1 ? '' : 's'}`);
    if (c.categorias.length) partes.push(`${c.categorias.length} categoría${c.categorias.length === 1 ? '' : 's'}`);
    if (c.productos.length) partes.push(`${c.productos.length} platillo${c.productos.length === 1 ? '' : 's'}`);
    const resumen = el('p', 'cr-resumen ayuda', partes.length ? partes.join(' · ') : 'Recibe todos los pedidos');
    resumen.hidden = abierto;
    const flecha = el('button', 'btn chico cr-flecha', abierto ? '▾' : '▸'); flecha.type = 'button';
    flecha.title = 'Compactar o expandir'; flecha.setAttribute('aria-expanded', String(abierto));
    flecha.addEventListener('click', () => {
      const ab = cuerpo.hidden; cuerpo.hidden = !ab; resumen.hidden = ab;
      if (ab) crAbiertos.add(c.id); else crAbiertos.delete(c.id);
      flecha.textContent = ab ? '▾' : '▸'; flecha.setAttribute('aria-expanded', String(ab));
    });
    cab.prepend(flecha);
    t.append(resumen, cuerpo);
    caja.append(t);
  });
  acActualizar();
}

async function abrirCarriles() {
  $('cr-error').textContent = '';
  try { crEstado = (await pedir(API + 'admin/prioridades.php')).carriles; } catch (err) { avisar(err.message, true); return; }
  crFijarBaseA();
  if (!crEstado) { avisar('No se pudieron cargar los carriles.', true); return; }
  const sel = $('cr-ambito');
  sel.replaceChildren();
  if (crEstado.puede_general) sel.append(new Option('Toda la empresa', 'general'));
  for (const s of crEstado.sucursales) sel.append(new Option('Sucursal · ' + s.nombre, String(s.id)));
  crCargarAmbito();
  abrirPagina(dlgCarriles, 'btn-carriles');
}
$('btn-carriles').addEventListener('click', abrirCarriles);
protegerSelector($('cr-ambito'), () => crSucio(), () => guardarCarriles(), () => crCargarAmbito());
$('cr-heredar').addEventListener('change', () => {
  if (!$('cr-heredar').checked && $('cr-ambito').value !== 'general') {
    // Empieza con una copia de lo que usa hoy para editarla
    const suc = crEstado.sucursales.find((s) => String(s.id) === $('cr-ambito').value);
    crLista = copiaCarriles(suc.carriles);
  }
  crPintar();
});
$('cr-agregar').addEventListener('click', () => {
  if (crLista.length >= 8) { $('cr-error').textContent = 'Máximo 8 carriles.'; return; }
  const nuevo = { id: 'c' + Date.now().toString(36).slice(-6), nombre: '', color: 'azul', tipos: [], estaciones: [], categorias: [], productos: [] };
  crLista.push(nuevo); crAbiertos.add(nuevo.id);   // un carril nuevo se abre para llenarlo
  crPintar();
});
$('cr-defecto').addEventListener('click', () => { crLista = copiaCarriles(crEstado.defecto); crPintar(); });
for (const ev of ['input', 'change', 'click']) $('cr-lista').addEventListener(ev, () => setTimeout(acActualizar, 0));
let crBase = null;
const crSnap = () => JSON.stringify({ a: $('cr-ambito').value, h: $('cr-heredar').checked, l: crLista });
let crBaseA = null, crBaseApag = new Map();
const crFijarBaseA = () => { if (!crEstado) return; crBaseA = crSnapA(); crBaseApag = new Map(crEstado.sucursales.map((x) => [x.id, [...x.apagados]])); };
const crSnapA = () => JSON.stringify(crEstado.sucursales.map((x) => [x.id, [...x.apagados].sort()]));
const crSucio = () => !!crEstado && crBase !== null && ((crEstado.puede_editar && crSnap() !== crBase) || crSnapA() !== crBaseA);
/** Guarda los carriles de lo seleccionado en «¿Para quién?». Devuelve true si salió bien. */
async function guardarCarriles() {
  $('cr-error').textContent = '';
  const hereda = $('cr-heredar').checked;
  const cuerpo = { accion: 'carriles', ...crAmbito() };
  if (hereda) cuerpo.heredar = true; else cuerpo.carriles = crLista;
  const interruptores = [];   // carriles encendidos o apagados por sucursal, pendientes de guardar
  for (const x of crEstado.sucursales) { const antes = new Set(crBaseApag.get(x.id) || []); const ahora = new Set(x.apagados); for (const id of new Set([...antes, ...ahora])) if (antes.has(id) !== ahora.has(id)) interruptores.push({ sucursal_id: x.id, carril_id: id, activo: !ahora.has(id) }); }
  try {
    let r = null;
    if (crEstado.puede_editar && crSnap() !== crBase) r = await enviarJson(API + 'admin/prioridades.php', cuerpo);
    for (const i of interruptores) r = await enviarJson(API + 'admin/prioridades.php', { accion: 'carril_activo', ...i });
    if (r) { crEstado = r.carriles; crFijarBaseA(); }
    crCargarAmbito();
    avisar('Carriles guardados');
    return true;
  } catch (err) { $('cr-error').textContent = err.message; return false; }
}
PAG['dlg-carriles'] = { sucio: crSucio, guardar: guardarCarriles };
$('cr-cerrar').addEventListener('click', () => dlgCarriles.close());

/* Ajustes de pedidos por QR: su propia página */
const dlgPedidosQr = $('dlg-pedidos-qr');
PAG['dlg-caja'] = { sucio: () => false, guardar: async () => true };   // Ajustes de caja aún no tiene opciones propias: el botón queda listo para cuando las tenga
$('btn-pedidos-qr').addEventListener('click', async () => {
  $('cp-error').textContent = '';
  try { await cargarClientePedidos(); await cargarCfgCliente(); cpMesaPintar(); } catch (err) { avisar(err.message, true); return; }
  abrirPagina(dlgPedidosQr, 'btn-pedidos-qr');
});
PAG['dlg-pedidos-qr'] = { sucio: () => !!cpOriginal && cpCambios().length > 0, guardar: () => guardarClientePedidos() };

/* Tipos de pedido, plato por plato y datos de pago: por empresa (dueño) y por sucursal (dueño o gerente) */
let cfgCliente = null;   // lo que manda el servidor: { puede_general, general, sucursales: [{ id, nombre, propio, efectivo }] }
const TODOS_TIPOS = ['aqui', 'llevar', 'recoger'];   // los que vienen activos de fábrica («A domicilio» nace apagado)

async function cargarCfgCliente() {
  const r = await pedir(API + 'admin/cliente-config.php');
  const antes = { tipos: ctSeleccion(), pago: pgSeleccion() };
  cfgCliente = r;
  {
    const sel = $('pg-ambito');
    sel.replaceChildren();
    if (r.puede_general) sel.append(new Option('Toda la empresa (valor por defecto)', 'general'));
    for (const s of r.sucursales) sel.append(new Option(s.nombre, String(s.id)));
  }
  ctPoblarAmbitos(antes.tipos);
  pgPoblarAmbitos(antes.pago);
  ctPintar(); pgPintar();
}
const cfgAmbitoV = (v) => (v === 'general' ? { ambito: 'general' } : { ambito: 'sucursal', sucursal_id: Number(v) });
const cfgAmbito = (sel) => cfgAmbitoV(sel.value);

function ctPintar() {
  const v = $('ct-ambito').value;
  const suc = cfgCliente.sucursales.find((s) => String(s.id) === v);
  const mods = v === 'general' ? (cfgCliente.general.modalidades || TODOS_TIPOS) : suc.efectivo.modalidades;
  const mixto = v === 'general' ? (cfgCliente.general.mixto ?? true) : (suc.propio.mixto ?? suc.efectivo.mixto);
  document.querySelectorAll('#ct-mods input[data-mod]').forEach((x) => { x.checked = mods.includes(x.dataset.mod); });
  const env = v === 'general' ? (cfgCliente.general.envio ?? 0) : suc.efectivo.envio;
  $('ct-envio').value = env ? String(env) : '';
  const gr = v === 'general' ? (cfgCliente.general.envioGratis ?? 0) : suc.efectivo.envioGratis;
  $('ct-envio-gratis').value = gr ? String(gr) : '';
  $('ct-ubicacion').checked = v === 'general' ? !!cfgCliente.general.ubicacion : !!suc.efectivo.ubicacion;
  ctSincronizarGrupo();
  $('ct-mixto').checked = mixto && mods.includes('aqui') && mods.includes('llevar');
  $('ct-mixto').disabled = !(mods.includes('aqui') && mods.includes('llevar'));
  const heredado = suc && suc.propio.modalidades === null && suc.propio.mixto === null && suc.propio.mesa === null;
  $('ct-mesa').value = v === 'general' ? (cfgCliente.general.mesa || 'opcional') : (suc.efectivo.mesa || 'opcional');
  if (typeof ctMesaPintar === 'function') ctMesaPintar();
  $('ct-nota').hidden = !heredado;
  $('ct-nota').textContent = heredado ? 'Esta sucursal usa la configuración de la empresa. Al guardar, tendrá la suya.' : '';
  ctBase = ctSnap(); ctAmbitoPrevio = v;
  acActualizar();
}
$('ct-ambitos').addEventListener('change', (ev) => {
  if (ev.target.dataset.v === undefined) return;
  if (ctSeleccion().length === 0) ambitoPorDefecto('ct-ambitos', 'v');   // si quitas todo, queda «Toda la empresa» (o la primera sucursal)
  const sinA = (s) => (({ a, ...r }) => JSON.stringify(r))(JSON.parse(s));
  if (sinA(ctSnap()) === sinA(ctBase)) ctPintar();      // sin cambios escritos: muestra lo del primero marcado
  else { ctSincronizarPrincipal(); acActualizar(); }    // con cambios escritos: se aplicarán a todo lo marcado
  $('ct-ambito').dispatchEvent(new Event('change'));
});
for (const id of ['ct-mods', 'ct-mixto', 'ct-mesa']) $(id).addEventListener('change', acActualizar);
/* Mesa en pedidos para comer aquí: botones segmentados que manejan el select oculto (fuente de verdad) */
const ctMesaPintar = () => {
  const v = $('ct-mesa').value;
  for (const b of $('ct-mesa-seg').querySelectorAll('button')) b.classList.toggle('on', b.dataset.v === v);
  $('ct-mesa-frase').textContent = { no: 'Solo se pide el nombre del cliente.', opcional: 'La mesa es opcional: el cliente o el mesero puede elegirla.', obligatoria: 'La mesa es obligatoria y el nombre pasa a ser opcional (si no lo escriben, el pedido se llama «Mesa N»).' }[v] || '';
  const nota = $('ct-mesa-nota');
  nota.replaceChildren();
  nota.hidden = v === 'no' || !cfgCliente || cfgCliente.elige_mesa;   // solo con mesa opcional u obligatoria y mientras el cliente aún no pueda elegirla
  if (!nota.hidden) {
    nota.append('Si quieres que el cliente también elija su mesa, activa «El cliente elige su mesa» en Ajustes del cliente. ');
    const ir = document.createElement('button'); ir.type = 'button'; ir.className = 'enlace-ir'; ir.textContent = 'Ir a Cliente →';
    nota.append(ir);
  }
};
$('ct-mesa-seg').addEventListener('click', (ev) => { const b = ev.target.closest('button[data-v]'); if (!b) return; $('ct-mesa').value = b.dataset.v; $('ct-mesa').dispatchEvent(new Event('change', { bubbles: true })); });
$('ct-mesa').addEventListener('change', ctMesaPintar);
$('btn-toma-pedidos').addEventListener('click', () => setTimeout(ctMesaPintar, 300));
$('ct-ambito').addEventListener('change', () => setTimeout(ctMesaPintar, 0));
$('ct-envio').addEventListener('input', acActualizar); $('ct-envio-gratis').addEventListener('input', acActualizar); $('ct-ubicacion').addEventListener('change', acActualizar);
/* Tipos de pedido jerárquico: «Seleccionar todo» arriba y «Para llevar» como grupo de Llevar / Recoger / A domicilio */
{
  const cont = $('ct-mods');
  const cajas = () => [...cont.querySelectorAll('input[data-mod]')];
  const grupo = cont.querySelector('input[data-grupo]');
  const hijos = () => cajas().filter((x) => x.dataset.mod !== 'aqui');
  cont.insertBefore(selTodoJerarquico(cont, cajas(), 'Todos los tipos'), cont.firstChild);
  const aquiLabel = cont.querySelector('input[data-mod="aqui"]').closest('label'); // mismo sangrado que «Para llevar»
  aquiLabel.prepend(el('span', 'as-flecha', ''));
  const sincronizarPadre = grupoPlegable(grupo.closest('label'), cont.querySelector('.ct-sub'), hijos);
  window.ctSincronizarGrupo = () => {
    sincronizarPadre();
    $('ct-envio-fila').hidden = !cont.querySelector('input[data-mod="domicilio"]').checked;
  };
  cont.addEventListener('change', () => ctSincronizarGrupo());
}
$('ct-mods').addEventListener('change', (ev) => {
  const marcados = [...document.querySelectorAll('#ct-mods input[data-mod]')].filter((x) => x.checked);
  if (marcados.length === 0) { ev.target.checked = true; avisar('Deja al menos un tipo de pedido.', true); }
  const m = [...document.querySelectorAll('#ct-mods input[data-mod]')].filter((x) => x.checked).map((x) => x.dataset.mod);
  const dos = m.includes('aqui') && m.includes('llevar');
  $('ct-mixto').disabled = !dos;
  if (!dos) $('ct-mixto').checked = false;
});
/** Guarda los tipos de pedido de lo que está seleccionado en «¿Para quién?». Lanza el error si falla. */
async function guardarTiposPedido() {
  const modalidades = [...document.querySelectorAll('#ct-mods input[data-mod]')].filter((x) => x.checked).map((x) => x.dataset.mod);
  const sel = ctSeleccion();
  for (const v of sel) {
    // Con «Toda la empresa» marcada, las sucursales que usan la de la empresa no necesitan una copia propia: ya la heredan
    if (v !== 'general' && sel.includes('general')) {
      const p = (cfgCliente.sucursales.find((s) => String(s.id) === v) || {}).propio;
      if (p && p.modalidades === null && p.mixto === null && p.mesa === null && p.envio === null && p.envioGratis === null && p.ubicacion === null) continue;
    }
    await enviarJson(API + 'admin/cliente-config.php', { accion: 'tipos', ...cfgAmbitoV(v), modalidades, mixto: $('ct-mixto').checked, mesa: $('ct-mesa').value, envio: Number($('ct-envio').value) || 0, envio_gratis: Number($('ct-envio-gratis').value) || 0, ubicacion: $('ct-ubicacion').checked });
  }
}

const dlgPago = $('dlg-pago');
/** «¿Para quién?» de Datos de pago: desplegable de casillas (toda la empresa y/o varias sucursales). */
const pgCajas = () => [...document.querySelectorAll('#pg-ambitos input[data-v]')];
const pgSeleccion = () => pgCajas().filter((x) => x.checked).map((x) => x.dataset.v);
function pgPoblarAmbitos(previas) {
  const cont = $('pg-ambitos');
  cont.replaceChildren();
  const opciones = [];
  if (cfgCliente.puede_general) opciones.push(['general', 'Toda la empresa (valor por defecto)']);
  for (const s of cfgCliente.sucursales) opciones.push([String(s.id), s.nombre]);
  const quedan = (previas || []).filter((v) => opciones.some(([o]) => o === v));
  ambitoArbol(cont, opciones, quedan.length ? quedan : opciones.map(([o]) => o), 'v', cfgCliente.puede_general ? 'Toda la empresa y sucursales' : 'Todas las sucursales');
  pgSincronizarPrincipal();
}
/** El «principal» (el primero marcado) es el que se usa para mostrar los datos en el formulario. */
function pgSincronizarPrincipal() {
  const sel = pgSeleccion();
  $('pg-ambito').replaceChildren(...sel.map((v) => new Option(v, v)));
  if (sel.length) $('pg-ambito').value = sel[0];
}
function pgPintar() {
  pgSincronizarPrincipal();
  const v = $('pg-ambito').value;
  const suc = cfgCliente.sucursales.find((s) => String(s.id) === v);
  pgCuentasPintar(cfgCliente.cuentas || []);
  // ¿Se acepta transferencia? El gerente no puede encenderla si el dueño la apagó para toda la empresa
  const generalOk = cfgCliente.general.transferencia === true;
  $('pg-activo').checked = v === 'general' ? generalOk : (generalOk && suc.propio.transferencia !== false);
  $('pg-activo').disabled = v !== 'general' && !generalOk && !cfgCliente.puede_general;
  $('pg-activo-nota').hidden = !($('pg-activo').disabled || (v !== 'general' && !generalOk));
  $('pg-activo-nota').textContent = !generalOk ? 'El pago por transferencia no está activado en toda la empresa.' + (cfgCliente.puede_general ? ' Actívalo en «Toda la empresa» para poder usarlo en una sucursal.' : ' Solo el dueño puede activarlo.') : '';
  $('pg-campos').hidden = !$('pg-activo').checked;
  pgBase = pgSnap(); acActualizar();
}
$('pg-ambitos').addEventListener('change', (ev) => {
  if (ev.target.dataset.v === undefined) return;
  if (pgSeleccion().length === 0) ambitoPorDefecto('pg-ambitos', 'v');   // si quitas todo, queda «Toda la empresa» (o la primera sucursal)
  const cambiosEscritos = pgCuentasCambiaron() || $('pg-activo').checked !== JSON.parse(pgBase).t;
  if (!cambiosEscritos) pgPintar();      // sin cambios escritos: muestra el estado del primero marcado
  else { pgSincronizarPrincipal(); acActualizar(); }
});
$('pg-activo').addEventListener('change', () => { $('pg-campos').hidden = !$('pg-activo').checked; acActualizar(); });
/* Cuentas de transferencia: tarjetas plegables con nombre propio (hasta 5) */
const TIPOS_CUENTA_UI = [['clabe', 'CLABE (18 dígitos)', '18 dígitos', 18], ['tarjeta', 'Tarjeta (16 dígitos)', '16 dígitos', 16], ['cuenta', 'Número de cuenta', 'De 6 a 20 dígitos', 20]];
const MAX_CUENTAS_UI = 5;
const pgParaLeer = (c) => {
  const cajas = [...c.querySelectorAll('input[data-p]')];
  if (!cajas.length) return c._para;                                   // gerente: no puede cambiarlo
  const sucs = cajas.filter((x) => x.dataset.p !== 'general');
  if (cajas.some((x) => x.dataset.p === 'general' && x.checked) && sucs.every((x) => x.checked)) return 'todas';   // «Toda la empresa» = todas marcadas
  return sucs.filter((x) => x.checked).map((x) => Number(x.dataset.p));
};
const pgCuentasLeer = () => [...document.querySelectorAll('#pg-cuentas .cuenta')].map((c) => ({
  id: c.dataset.id || undefined, para: pgParaLeer(c), activa: c.querySelector('[data-f="activa"]').checked,
  tipo: c.querySelector('[data-f="tipo"]').value, nombre: c.querySelector('[data-f="nombre"]').value.trim(), numero: c.querySelector('[data-f="numero"]').value.replace(/\D+/g, ''),
  beneficiario: c.querySelector('[data-f="beneficiario"]').value.trim(), institucion: c.querySelector('[data-f="institucion"]').value.trim(),
}));
function pgCuentaResumen(c) {
  const t = TIPOS_CUENTA_UI.find((x) => x[0] === c.tipo) || TIPOS_CUENTA_UI[0];
  const ult = c.numero ? '•••• ' + c.numero.slice(-4) : 'sin número';
  const donde = c.para === 'todas' ? 'Toda la empresa' : Array.isArray(c.para) ? c.para.map((id) => (cfgCliente.sucursales.find((s) => s.id === id) || {}).nombre).filter(Boolean).join(', ') : '';
  return [c.activa === false ? 'No se muestra' : '', t[1].split(' (')[0], ult, c.institucion, donde].filter(Boolean).join(' · ');
}
function pgCuentaNueva(datos, abierta) {
  const d = datos || { tipo: 'clabe', nombre: '', numero: '', beneficiario: '', institucion: '', para: cfgCliente.puede_general ? 'todas' : [] };
  const c = el('div', 'cuenta'); if (d.id) c.dataset.id = d.id; c._para = d.para;
  const cab = el('div', 'cuenta-cab');
  const fl = el('span', 'as-flecha', abierta ? '▾' : '▸'); fl.setAttribute('role', 'button');
  const nombre = el('input', 'cuenta-nombre'); nombre.type = 'text'; nombre.maxLength = 40; nombre.placeholder = 'Nombre de la cuenta (ej. Ventas BBVA)'; nombre.value = d.nombre; nombre.dataset.f = 'nombre';
  const resumen = el('span', 'cuenta-resumen', '');
  const sw = el('label', 'switch cuenta-activa'); sw.title = 'Mostrar esta cuenta al cliente (apagada se conserva guardada pero no se muestra)';
  const swIn = document.createElement('input'); swIn.type = 'checkbox'; swIn.dataset.f = 'activa'; swIn.checked = d.activa !== false; swIn.setAttribute('aria-label', 'Mostrar esta cuenta al cliente');
  sw.append(swIn, el('span', 'slider'));
  sw.addEventListener('click', (ev) => ev.stopPropagation());
  const pintarActiva = () => { c.classList.toggle('cuenta-off', !swIn.checked); };
  swIn.addEventListener('change', () => { pintarActiva(); refrescar(); acActualizar(); });
  const primera = el('span', 'cuenta-primera', 'Se muestra primero');
  const quitar = el('button', 'btn chico cuenta-quitar', '🗑'); quitar.type = 'button'; quitar.title = 'Quitar esta cuenta'; quitar.setAttribute('aria-label', 'Quitar esta cuenta');
  cab.append(fl, nombre, resumen, primera, sw, quitar);
  const cuerpo = el('div', 'cuenta-cuerpo'); cuerpo.hidden = !abierta;
  const campo = (et, f, ctrl) => { const l = el('label', 'cuenta-campo'); l.append(et); ctrl.dataset.f = f; l.append(ctrl); return l; };
  const tipo = el('select'); for (const [v, tx] of TIPOS_CUENTA_UI) tipo.append(new Option(tx, v)); tipo.value = d.tipo;
  const numero = el('input'); numero.type = 'text'; numero.inputMode = 'numeric'; numero.autocomplete = 'off'; numero.value = d.numero;
  const benef = el('input'); benef.type = 'text'; benef.maxLength = 80; benef.placeholder = 'Nombre de quien recibe'; benef.value = d.beneficiario;
  const inst = el('input'); inst.type = 'text'; inst.maxLength = 80; inst.placeholder = 'Ej. BBVA, Mercado Pago W'; inst.value = d.institucion;
  const ajustar = () => { const t = TIPOS_CUENTA_UI.find((x) => x[0] === tipo.value); numero.placeholder = t[2]; numero.maxLength = t[3] + 8; };
  ajustar();
  cuerpo.append(campo('Tipo', 'tipo', tipo), campo('Número', 'numero', numero), campo('Beneficiario', 'benef-x', benef), campo('Institución', 'inst-x', inst));
  benef.dataset.f = 'beneficiario'; inst.dataset.f = 'institucion';
  if (cfgCliente.puede_general) {   // solo el dueño decide dónde se muestra cada cuenta
    const donde = el('div', 'cuenta-campo cuenta-donde');
    donde.append(el('span', '', 'Se muestra en'));
    const opciones = [['general', 'Toda la empresa'], ...cfgCliente.sucursales.map((s) => [String(s.id), s.nombre])];
    const marcadas = d.para === 'todas' ? ['general', ...cfgCliente.sucursales.map((s) => String(s.id))] : d.para.map(String);
    const caja = el('div', 'lote-lista'); donde.append(caja);
    ambitoArbol(caja, opciones, marcadas, 'p');
    cuerpo.append(donde);
  }
  const refrescar = () => { resumen.textContent = cuerpo.hidden ? pgCuentaResumen(pgCuentasLeer()[[...$('pg-cuentas').children].indexOf(c)] || d) : ''; };
  const alternar = () => { cuerpo.hidden = !cuerpo.hidden; fl.textContent = cuerpo.hidden ? '▸' : '▾'; refrescar(); };
  fl.addEventListener('click', alternar);
  cab.addEventListener('click', (ev) => { if (ev.target === cab || ev.target === resumen || ev.target === primera) alternar(); });
  tipo.addEventListener('change', () => { ajustar(); acActualizar(); });
  c.addEventListener('input', () => acActualizar());
  quitar.hidden = !cfgCliente.puede_general;
  quitar.addEventListener('click', () => { c.remove(); pgCuentasMarcar(); acActualizar(); });
  c.append(cab, cuerpo); pintarActiva(); refrescar();
  return c;
}
function pgCuentasMarcar() {
  const lista = [...document.querySelectorAll('#pg-cuentas .cuenta')];
  lista.forEach((c, i) => { c.querySelector('.cuenta-primera').hidden = i !== 0 || !c.querySelector('[data-f="activa"]').checked; c.querySelector('.cuenta-quitar').hidden = !cfgCliente.puede_general || lista.length === 1; });
  $('pg-agregar').parentElement.hidden = !cfgCliente.puede_general || lista.length >= MAX_CUENTAS_UI;
}
function pgCuentasPintar(cuentas) {
  const caja = $('pg-cuentas'); caja.replaceChildren();
  const lista = cuentas.length ? cuentas : (cfgCliente.puede_general ? [null] : []);
  lista.forEach((c, i) => caja.append(pgCuentaNueva(c, lista.length === 1 || i === 0)));
  for (const c of caja.children) { const r = c.querySelector('.cuenta-resumen'); r.textContent = c.querySelector('.cuenta-cuerpo').hidden ? pgCuentaResumen(pgCuentasLeer()[[...caja.children].indexOf(c)]) : ''; }
  pgCuentasMarcar();
}
$('pg-agregar').addEventListener('click', () => {
  if ($('pg-cuentas').children.length >= MAX_CUENTAS_UI) return;
  for (const c of $('pg-cuentas').children) { const cu = c.querySelector('.cuenta-cuerpo'); if (!cu.hidden) { cu.hidden = true; c.querySelector('.as-flecha').textContent = '▸'; c.querySelector('.cuenta-resumen').textContent = pgCuentaResumen(pgCuentasLeer()[[...$('pg-cuentas').children].indexOf(c)]); } }
  const n = pgCuentaNueva(null, true); $('pg-cuentas').append(n); pgCuentasMarcar(); n.querySelector('[data-f="nombre"]').focus(); acActualizar();
});
PAG['dlg-pago'] = { sucio: () => pgBase !== null && pgSnap() !== pgBase, guardar: guardarPago };
/** Guarda los datos de pago de lo seleccionado en «¿Para quién?». Devuelve true si salió bien. */
async function guardarPago() {
  $('pg-error').textContent = '';
  try {
    if (pgCuentasCambiaron()) {
      const cuentas = pgCuentasLeer();
      if (cfgCliente.puede_general) {
        if (!cuentas.length) throw new Error('Agrega al menos una cuenta.');
        cuentas.forEach((c, i) => { if (c.para !== 'todas' && !c.para.length) throw new Error(`${c.nombre || 'La cuenta ' + (i + 1)}: elige dónde se muestra.`); });
      }
      await enviarJson(API + 'admin/cliente-config.php', { accion: 'cuentas', cuentas });
    }
    for (const v of pgSeleccion()) {
      const ambito = cfgAmbitoV(v);
      const suc = cfgCliente.sucursales.find((s) => String(s.id) === v);
      const antes = v === 'general' ? cfgCliente.general.transferencia === true : suc.propio.transferencia !== false && cfgCliente.general.transferencia === true;
      const bloqueado = v !== 'general' && cfgCliente.general.transferencia !== true && !cfgCliente.puede_general;
      if (!bloqueado && $('pg-activo').checked !== antes) await enviarJson(API + 'admin/cliente-config.php', { accion: 'transferencia', ...ambito, activo: $('pg-activo').checked });
    }
    avisar('Pago por transferencia guardado');
    await cargarCfgCliente();
    pgPintar();
    return true;
  } catch (err) { $('pg-error').textContent = err.message; return false; }
}
let pgBase = null;
const pgSnap = () => JSON.stringify({ a: pgSeleccion().join(','), t: $('pg-activo').checked, c: pgCuentasLeer() });
const pgCuentasCambiaron = () => { try { return JSON.stringify(JSON.parse(pgSnap()).c) !== JSON.stringify(JSON.parse(pgBase).c); } catch { return true; } };
async function abrirPago() {
  $('pg-error').textContent = '';
  try { await cargarCfgCliente(); } catch (err) { avisar(err.message, true); return; }
  abrirPagina(dlgPago, 'btn-pago');
}
$('btn-pago').addEventListener('click', abrirPago);
$('ct-ir-pago').addEventListener('click', abrirPago);
$('pg-cerrar').addEventListener('click', () => dlgPago.close());
$('cp-cerrar').addEventListener('click', () => dlgPedidosQr.close());


/* ------------------------------------------------------------------ */
/*  Carga masiva de platillos (plantilla de Excel + ZIP de fotos)      */
/* ------------------------------------------------------------------ */
const dlgCarga = $('dlg-carga');
const ETIQUETA_CARGA = { crear: 'Nuevo', actualizar: 'Se actualiza', error: 'Error' };
const ETIQUETA_FOTO = { nueva: 'Foto nueva', conserva: 'Conserva la actual', ninguna: 'Sin foto', falta: 'Foto no encontrada' };
const TIPO_CARGA = { crear: 'ok', actualizar: 'gris', error: 'err' };
let cmDestino = null;   // «Cargar en» (solo administrador general con varias sucursales)

/** Vista previa (o resultado final) de la carga de platillos, dentro del importador estándar. */
function pintarCarga(r, cuerpo, imp) {
  cuerpo.append(impResumen([
    [`${r.nuevos} ${r.confirmado ? 'creados' : 'nuevos'}`, 'ok'],
    [`${r.actualizados} ${r.confirmado ? 'actualizados' : 'se actualizan'}`, ''],
    [`${r.con_error} con error${r.con_error ? (r.confirmado ? ' (no se guardaron)' : ' (se omiten)') : ''}`, r.con_error ? 'err' : ''],
  ]));
  const notas = [];
  if (r.categorias_nuevas.length) notas.push(`${r.confirmado ? 'Categorías creadas' : 'Se crearán las categorías'}: ${r.categorias_nuevas.join(', ')}.`);
  if (r.fotos_sin_usar.length) notas.push(`Fotos del ZIP que ningún platillo usa: ${r.fotos_sin_usar.slice(0, 12).join(', ')}${r.fotos_sin_usar.length > 12 ? ` y ${r.fotos_sin_usar.length - 12} más` : ''}.`);
  if (notas.length) cuerpo.append(impBloque('Avisos', 'aviso', notas));
  if (imp && !r.confirmado) impFaltantes(r, cuerpo, imp, { sucursal: () => (esGerente ? '' : cmDestino.value), alCrear: impRegistrarCreado });
  // De cada platillo con error se muestran TODOS sus problemas, pero solo de los primeros 10 (el resto solo se cuenta: se corrige y se vuelve a validar)
  const MAX_CON_ERROR = 10;
  const conError = r.filas.filter((f) => f.errores.length);
  const detallados = new Set(conError.slice(0, MAX_CON_ERROR).map((f) => f.fila));
  if (conError.length) {
    cuerpo.append(impBloque(`${conError.length} platillo${conError.length === 1 ? '' : 's'} con errores${conError.length > MAX_CON_ERROR ? ` (se muestran los primeros ${MAX_CON_ERROR})` : ''}`, 'error',
      [...conError.slice(0, MAX_CON_ERROR).map((f) => `Fila ${f.fila}${f.nombre ? ' · ' + f.nombre : ''}: ${f.errores.join(' · ')}`),
        ...(conError.length > MAX_CON_ERROR ? [`… y ${conError.length - MAX_CON_ERROR} más. Corrige estos, vuelve a validar y aparecerán los siguientes.`] : [])]));
  }
  const filas = r.filas.map((f) => {
    const msgs = [...(detallados.has(f.fila) || !f.errores.length ? f.errores.map((e) => '⛔ ' + e) : []), ...f.avisos.map((a) => '⚠ ' + a)];
    const res = el('span', ''); res.append(impChip(ETIQUETA_CARGA[f.accion], TIPO_CARGA[f.accion]));
    for (const m of msgs) res.append(el('div', 'imp-msg', m));
    return [String(f.fila), f.nombre || '(sin nombre)', f.categoria || '—', f.precio && Number.isFinite(Number(f.precio)) ? dinero.format(Number(f.precio)) : (f.precio || '—'), ETIQUETA_FOTO[f.foto] || '—', res];
  });
  cuerpo.append(impTabla(['Fila', 'Platillo', 'Categoría', 'Precio', 'Foto', 'Resultado'], filas, 200));
  const buenos = r.nuevos + r.actualizados;
  return { n: buenos, etiqueta: `Importar ${buenos} platillo${buenos === 1 ? '' : 's'}` };
}

/** Lo que se fue creando desde la importación (modificadores, tipos, parrillas…) para listarlo en «Creados». */
let impCreados = {};
const impRegistrarCreado = (tipo, nombres) => { impCreados[tipo] = [...(impCreados[tipo] || []), ...nombres]; };

/** Baja un texto como archivo CSV (se abre en Excel; con BOM para que respete los acentos). */
function descargarCsv(nombre, filas) {
  const celda = (v) => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const blob = new Blob(['\ufeff' + filas.map((f) => f.map(celda).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = el('a'); a.href = URL.createObjectURL(blob); a.download = nombre; document.body.append(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}

/**
 * Resultado de una importación de platillos YA GUARDADA (estándar «B · Desglose por categoría»):
 * a la izquierda el resumen (X de N, barra creados/actualizados/con error y categorías nuevas) y a la derecha los
 * platillos agrupados por categoría, cada uno con su etiqueta; lo que no se pudo importar dice por qué.
 */
function pintarResultadoCarga(r, cuerpo) {
  const total = r.filas.length;
  const buenos = r.nuevos + r.actualizados;
  const conError = r.con_error > 0;
  const lado = el('div', 'res-lado');
  lado.append(el('div', 'res-rotulo', 'Resumen'));
  const grande = el('div', 'res-grande' + (conError ? ' res-parcial' : ''), `${buenos} de ${total}`);
  lado.append(grande, el('div', 'res-sub', conError ? `platillos importados · ${r.con_error} con error` : 'platillos importados correctamente'));
  const barra = el('div', 'res-barra');
  for (const [n, clase] of [[r.nuevos, 'res-b-ok'], [r.actualizados, 'res-b-act'], [r.con_error, 'res-b-err']]) if (n) { const t = el('span', clase); t.style.width = (100 * n / total) + '%'; barra.append(t); }
  lado.append(barra);
  const ley = el('div', 'res-ley');
  for (const [n, t, clase] of [[r.nuevos, 'creados', 'res-b-ok'], [r.actualizados, 'actualizados', 'res-b-act'], [r.con_error, 'con error', 'res-b-err']]) { const l = el('span', 'res-l'); l.append(el('i', clase), el('b', '', String(n)), ' ' + t); ley.append(l); }
  lado.append(ley);
  if (r.categorias_nuevas.length) {
    lado.append(el('hr'), el('div', 'res-sub', 'Categorías creadas'));
    const ch = el('div', 'res-chips'); for (const c of r.categorias_nuevas) ch.append(impChip('＋ ' + c, 'info')); lado.append(ch);
  }
  const acc = el('div', 'res-acciones');
  const reporte = el('button', 'btn chico', '⬇ Descargar reporte'); reporte.type = 'button';
  reporte.addEventListener('click', () => descargarCsv('reporte-importacion-platillos.csv', [['Fila', 'Platillo', 'Categoría', 'Precio', 'Resultado', 'Detalle'], ...r.filas.map((f) => [f.fila, f.nombre, f.categoria, f.precio, ETIQUETA_FINAL[f.accion], [...f.errores, ...f.avisos].join(' · ')])]));
  acc.append(reporte);
  if (conError) {
    const bErr = el('button', 'btn chico', '⬇ Descargar filas con error'); bErr.type = 'button';
    bErr.addEventListener('click', () => descargarCsv('filas-con-error.csv', [['Fila', 'Platillo', 'Categoría', 'Precio', 'Qué corregir'], ...r.filas.filter((f) => f.accion === 'error').map((f) => [f.fila, f.nombre, f.categoria, f.precio, f.errores.join(' · ')])]));
    acc.append(bErr);
  }
  lado.append(acc);

  const grupos = new Map();
  for (const f of r.filas) { const k = f.categoria || 'Sin categoría'; if (!grupos.has(k)) grupos.set(k, []); grupos.get(k).push(f); }
  const lista = el('div', 'res-grupos');
  for (const [cat, fs] of [...grupos].sort((a, b) => (b[1].some((x) => x.accion === 'error') - a[1].some((x) => x.accion === 'error')))) {
    const g = el('div', 'res-grupo');
    const cab = el('div', 'res-gcab', cat);
    if (r.categorias_nuevas.some((c) => c.toLowerCase() === cat.toLowerCase())) { cab.append(impChip('Categoría nueva', 'info')); g.dataset.nueva = '1'; }
    cab.append(el('span', 'res-gn', `${fs.length} platillo${fs.length === 1 ? '' : 's'}`));
    g.append(cab);
    for (const f of fs) {
      const li = el('div', 'res-item'); li.dataset.accion = f.accion;
      const izq = el('span', 'res-nom'); izq.append(el('b', '', f.nombre || '(sin nombre)'), el('span', 'res-meta', ` · fila ${f.fila}${Number.isFinite(Number(f.precio)) && f.precio ? ' · ' + dinero.format(Number(f.precio)) : ''}`));
      for (const e of f.errores) izq.append(el('div', 'imp-msg res-err', '⛔ ' + e));
      for (const a of f.avisos) if (!/se creará/.test(a)) izq.append(el('div', 'imp-msg', '⚠ ' + a));   // «se creará» ya pasó: está en la pestaña Creados
      li.append(izq, impChip(ETIQUETA_FINAL[f.accion], TIPO_CARGA[f.accion]));
      g.append(li);
    }
    lista.append(g);
  }
  const caja = el('div', 'res-caja'); caja.append(lado, lista);

  /* Tarjetas-botón (platillos creados, actualizados, categorías creadas, con error): al pulsarlas filtran el desglose; otra vez, quitan el filtro */
  let filtro = '';
  const aplicar = () => {
    for (const g of lista.children) {
      let vis = 0;
      for (const it of g.querySelectorAll('.res-item')) { const ok = !filtro || (filtro === 'categorias' ? !!g.dataset.nueva : it.dataset.accion === filtro); it.hidden = !ok; if (ok) vis++; }
      g.hidden = vis === 0;
      const gn = g.querySelector('.res-gn'); if (gn) gn.textContent = `${vis} platillo${vis === 1 ? '' : 's'}`;
    }
    for (const b of kpis.children) b.classList.toggle('activo', b.dataset.filtro === filtro);
  };
  const kpis = el('div', 'res-kpis');
  for (const [n, t, f, clase] of [[r.nuevos, 'Platillos creados', 'crear', 'k-ok'], [r.actualizados, 'Platillos actualizados', 'actualizar', ''], [r.categorias_nuevas.length, 'Categorías creadas', 'categorias', 'k-info'], [r.con_error, 'Con error', 'error', n_err(r.con_error)]]) {
    const b = el('button', 'res-kpi ' + clase); b.type = 'button'; b.dataset.filtro = f; b.disabled = n === 0;
    b.append(el('strong', '', String(n)), el('span', '', t));
    b.addEventListener('click', () => { filtro = filtro === f ? '' : f; aplicar(); });
    kpis.append(b);
  }
  const desglose = el('div', 'res-desglose'); desglose.append(kpis, caja);

  /* Pestaña «Creados»: TODO lo que se creó (platillos, categorías, y lo que se dio de alta desde la importación) */
  const TITULOS = { platillo: 'Platillos creados', categoria: 'Categorías creadas', modificador: 'Modificadores creados', tipo_modificador: 'Tipos de modificador creados', parrilla: 'Parrillas creadas' };
  const creados = { platillo: r.filas.filter((f) => f.accion === 'crear').map((f) => f.nombre), categoria: r.categorias_nuevas, ...impCreados };
  const total_creados = Object.values(creados).reduce((n, l) => n + l.length, 0);
  const panelCreados = el('div', 'res-creados');
  for (const [k, titulo] of Object.entries(TITULOS)) {
    const nombres = [...new Set(creados[k] || [])];
    if (!nombres.length) continue;
    const sec = el('div', 'res-grupo'); sec.append(el('div', 'res-gcab', titulo));
    sec.lastChild.append(el('span', 'res-gn', String(nombres.length)));
    const ch = el('div', 'res-chips res-chips-pad'); for (const n of nombres) ch.append(impChip(n, k === 'platillo' ? 'ok' : 'info')); sec.append(ch);
    panelCreados.append(sec);
  }
  if (!total_creados) panelCreados.append(el('p', 'vacio ayuda', 'En esta importación no se creó nada nuevo: solo se actualizaron platillos existentes.'));
  impCreados = {};

  const tabs = el('div', 'res-tabs'); tabs.setAttribute('role', 'tablist');
  const tDes = el('button', 'res-tab activo', 'Desglose'); const tCre = el('button', 'res-tab', `Creados (${total_creados})`);
  for (const t of [tDes, tCre]) { t.type = 'button'; t.setAttribute('role', 'tab'); }
  const ver = (creadosActivo) => { desglose.hidden = creadosActivo; panelCreados.hidden = !creadosActivo; tDes.classList.toggle('activo', !creadosActivo); tCre.classList.toggle('activo', creadosActivo); tDes.setAttribute('aria-selected', String(!creadosActivo)); tCre.setAttribute('aria-selected', String(creadosActivo)); };
  tDes.addEventListener('click', () => ver(false)); tCre.addEventListener('click', () => ver(true));
  tabs.append(tDes, tCre);
  cuerpo.append(tabs, desglose, panelCreados);
  ver(false);
}
const n_err = (n) => (n ? 'k-err' : '');
const ETIQUETA_FINAL = { crear: 'Nuevo', actualizar: 'Actualizado', error: 'No importado' };

const impPlatillos = montarImportador($('imp-platillos'), {
  titulo: 'Carga masiva de platillos',
  subtitulo: 'Sube muchos platillos de una vez, con su descripción y su foto. Primero verás una vista previa; no se guarda nada hasta que confirmes.',
  plantillas: [{ texto: 'Descargar plantilla (Excel)', href: '../api/admin/productos-plantilla.php' }],
  archivos: [{ clave: 'planilla', etiqueta: 'tu planilla (.xlsx)', aceptar: '.xlsx' }, { clave: 'fotos', etiqueta: 'el ZIP de fotos', aceptar: '.zip', opcional: true }],
  ayuda: ['<b>Un platillo por fila.</b> La plantilla ya trae tus categorías, parrillas y modificadores como listas.',
    'En la columna <i>Foto</i> escribe el nombre del archivo (ej. <code>taco-arrachera.jpg</code>); si la dejas vacía pero el platillo tiene <i>Código</i>, se usa <code>CÓDIGO.jpg</code>.'],
  opciones: [(() => { const l = el('label', 'sel-destino', 'Cargar en '); cmDestino = el('select'); l.append(cmDestino); l.hidden = true; cmDestino.cajaLabel = l; cmDestino.addEventListener('change', () => impPlatillos.invalidar()); return l; })()],
  textoValidar: 'Validar planilla',
  validar: (a) => enviarCarga(a, false),
  pintar: (r, cuerpo, imp) => pintarCarga(r, cuerpo, imp),
  importar: (a) => enviarCarga(a, true),
  pintarFinal: (r, cuerpo) => { pintarResultadoCarga(r, cuerpo); const b = el('button', 'btn', 'Ver platillos'); b.type = 'button'; b.addEventListener('click', () => dlgCarga.close()); return { botones: [b] }; },
  alImportar: async (r) => { await cargarCatalogo(); avisar(`Listo: ${r.nuevos} creados, ${r.actualizados} actualizados`); },
});

/* ---- «Cargar fotos (ZIP)»: sin planilla, ligadas a los platillos que ya existen ---- */
const dlgFotos = $('dlg-fotos');
const ETIQUETA_FOTO_SOLO = { exacta: 'Encaja', parecida: 'Parecida', sin_platillo: 'No encaja', no_imagen: 'No es imagen', repetida: 'Repetida' };
const TIPO_FOTO_SOLO = { exacta: 'ok', parecida: 'info', sin_platillo: 'warn', no_imagen: 'err', repetida: 'warn' };
function pintarFotosSolo(r, cuerpo, imp) {
  const nExactas = r.filas.filter((f) => f.tipo === 'exacta').length, nParecidas = r.filas.filter((f) => f.tipo === 'parecida').length;
  cuerpo.append(impResumen([
    [`${nExactas} encajan`, 'ok'], [`${nParecidas} por parecido`, nParecidas ? 'info' : ''], [`${r.no_encajan - 0 > 0 ? r.filas.length - r.encajan : 0} no encajan`, r.filas.length - r.encajan ? 'warn' : ''],
    ...(r.confirmado ? [[`${r.aplicadas} fotos puestas`, 'ok']] : []),
  ]));
  if (nParecidas && !r.confirmado) cuerpo.append(impBloque('Revisa las que encajan «por parecido»', 'aviso', ['Se pondrán en el platillo que dice la tabla. Si alguna está mal, renombra la foto con el nombre exacto del platillo (puedes bajar el ZIP con nombres corregidos) y vuelve a validar.']));
  if (r.sin_foto.length) cuerpo.append(impBloque(`${r.sin_foto.length} platillo${r.sin_foto.length === 1 ? '' : 's'} se quedan sin foto`, 'aviso', [r.sin_foto.slice(0, 15).join(', ') + (r.sin_foto.length > 15 ? ` y ${r.sin_foto.length - 15} más` : '')]));
  const filas = r.filas.map((f) => {
    const res = el('span', ''); res.append(impChip(ETIQUETA_FOTO_SOLO[f.tipo], TIPO_FOTO_SOLO[f.tipo]));
    if (f.tipo === 'parecida') res.append(el('span', 'res-meta', ` ${f.confianza}%`));
    if (f.tenia_foto && (f.tipo === 'exacta' || f.tipo === 'parecida')) res.append(el('div', 'imp-msg', '⚠ Reemplaza la foto que ya tiene.'));
    if (f.aviso) res.append(el('div', 'imp-msg' + (f.aplicada === false ? ' res-err' : ''), (f.aplicada === false ? '⛔ ' : '⚠ ') + f.aviso));
    if (f.aplicada) res.append(el('div', 'imp-msg', '✓ Foto puesta'));
    return [f.archivo, f.platillo || '—', res];
  });
  cuerpo.append(impTabla(['Archivo', 'Platillo', 'Resultado'], filas, 300));
  const botones = [];
  if (!r.confirmado && r.filas.some((f) => f.tipo === 'parecida')) {
    const b = el('button', 'btn', 'ZIP con nombres corregidos'); b.type = 'button'; b.title = 'Descarga tu mismo ZIP con las fotos «parecidas» renombradas con el nombre exacto de su platillo, para que la próxima vez encajen solas';
    b.addEventListener('click', async () => {
      imp.error(''); b.disabled = true;
      try {
        const d = new FormData(); d.append('fotos', imp.archivos().fotos); d.append('corregir', '1');
        const resp = await fetch(API + 'admin/fotos-platillos.php', { method: 'POST', body: d, credentials: 'same-origin', headers: encabezadosPanel() });
        if (!resp.ok) throw new Error((await resp.json().catch(() => ({}))).mensaje || 'No se pudo corregir el ZIP.');
        const url = URL.createObjectURL(await resp.blob()); const x = el('a'); x.href = url; x.download = 'fotos_con_nombres_corregidos.zip'; x.click(); setTimeout(() => URL.revokeObjectURL(url), 5000);
        avisar('ZIP corregido descargado: súbelo en lugar del original');
      } catch (err) { imp.error(err.message); } finally { b.disabled = false; }
    });
    botones.push(b);
  }
  const n = r.encajan;
  return { n, etiqueta: `Importar ${n} foto${n === 1 ? '' : 's'}`, botones };
}
function pintarResultadoFotos(r, cuerpo) {
  const items = r.filas.map((f) => ({
    nombre: f.archivo, grupo: f.platillo ? 'Platillos con foto nueva' : 'Fotos que no se guardaron',
    accion: f.aplicada ? (f.tenia_foto ? 'reemplazada' : 'puesta') : f.tipo === 'exacta' || f.tipo === 'parecida' ? 'error' : 'omitida',
    meta: f.platillo ? `→ ${f.platillo}${f.tipo === 'parecida' ? ` · parecido ${f.confianza}%` : ''}` : '',
    errores: f.aplicada === false && f.aviso ? [f.aviso] : [], avisos: f.aplicada ? [] : f.aplicada === undefined && f.aviso ? [f.aviso] : [],
  }));
  impResultadoFinal(cuerpo, {
    unidad: ['foto', 'fotos'], sub: 'fotos puestas',
    acciones: {
      puesta: { etq: 'Foto puesta', chip: 'ok', kpi: 'Fotos nuevas', leyenda: 'nuevas' },
      reemplazada: { etq: 'Reemplazó la anterior', chip: 'info', kpi: 'Fotos reemplazadas', leyenda: 'reemplazadas' },
      omitida: { etq: 'No encaja', chip: 'warn', kpi: 'No encajan', leyenda: 'no encajan', malo: true },
      error: { etq: 'No se guardó', chip: 'err', kpi: 'Con error', leyenda: 'con error', malo: true },
    },
    items,
    tab2: { titulo: 'Sin foto', secciones: [{ titulo: 'Platillos que siguen sin foto', nombres: r.sin_foto, chip: 'warn' }], vacio: 'Todos tus platillos ya tienen foto.' },
    csv: { nombre: 'reporte-fotos.csv', cabecera: ['Archivo', 'Platillo', 'Resultado', 'Detalle'], fila: (i) => [i.nombre, (i.meta || '').replace(/^→ /, ''), i.accion, [...i.errores, ...i.avisos].join(' · ')] },
  });
}
const impFotos = montarImportador($('imp-fotos'), {
  titulo: 'Cargar fotos de platillos',
  subtitulo: 'Sube un ZIP con fotos y se ligan a los platillos que ya tienes. Verás cuáles encajan y cuáles no; no se guarda nada hasta que confirmes.',
  plantillas: [],
  archivos: [{ clave: 'fotos', etiqueta: 'tu ZIP de fotos', aceptar: '.zip' }],
  ayuda: ['El nombre de cada foto debe parecerse al del platillo: <code>taco-de-arrachera.jpg</code> ↔ «Taco de arrachera» (o su código). Tolera faltas, mayúsculas y palabras como «IMG».',
    'Una foto nueva <b>reemplaza</b> la que ya tenía el platillo. Las que no encajan no se guardan.'],
  textoValidar: 'Validar fotos',
  validar: (a) => enviarFotosSolo(a, false),
  pintar: (r, cuerpo, imp) => pintarFotosSolo(r, cuerpo, imp),
  importar: (a) => enviarFotosSolo(a, true),
  pintarFinal: (r, cuerpo) => { pintarResultadoFotos(r, cuerpo); const b = el('button', 'btn', 'Ver platillos'); b.type = 'button'; b.addEventListener('click', () => dlgFotos.close()); return { botones: [b] }; },
  alImportar: async (r) => { await cargarCatalogo(); avisar(`Listo: ${r.aplicadas} foto${r.aplicadas === 1 ? '' : 's'} puesta${r.aplicadas === 1 ? '' : 's'}`); },
});
async function enviarFotosSolo(a, confirmar) {
  const d = new FormData(); d.append('fotos', a.fotos); d.append('confirmar', confirmar ? '1' : '0');
  return pedir(API + 'admin/fotos-platillos.php', { method: 'POST', body: d });
}
$('btn-fotos').addEventListener('click', () => { impFotos.reiniciar(); abrirPagina(dlgFotos, 'btn-fotos'); });
$('fo-cerrar').addEventListener('click', () => dlgFotos.close());

/** Envía la planilla (y el ZIP) al servidor. confirmar = false → solo vista previa. */
async function enviarCarga(a, confirmar) {
  const datos = new FormData();
  datos.append('planilla', a.planilla);
  if (a.fotos) datos.append('fotos', a.fotos);
  datos.append('confirmar', confirmar ? '1' : '0');
  if (!esGerente && cmDestino.value) datos.append('sucursal', cmDestino.value);
  return pedir(API + 'admin/productos-importar.php', { method: 'POST', body: datos });
}

$('btn-carga').addEventListener('click', async () => {
  impCreados = {};
  impPlatillos.reiniciar();
  // El dueño elige dónde cargar: la carta general o directo en una sucursal (quedan como platillos propios de ella)
  if (!esGerente) {
    try {
      const r = await pedir(API + 'admin/sucursales.php');
      const previo = cmDestino.value;
      cmDestino.replaceChildren(new Option('Carta general de la empresa', ''));
      for (const s of r.sucursales.filter((x) => x.activa)) cmDestino.append(new Option('Solo en la sucursal: ' + s.nombre + (s.carta_propia ? ' (carta propia)' : ''), String(s.id)));
      const quiere = /^\d+$/.test(filtroCarta) ? filtroCarta : previo;   // si estás viendo la carta de una sucursal, la carga va ahí
      cmDestino.value = [...cmDestino.options].some((o) => o.value === quiere) ? quiere : '';
      cmDestino.cajaLabel.hidden = r.sucursales.length < 2;
    } catch { cmDestino.cajaLabel.hidden = true; }
  }
  abrirPagina(dlgCarga, 'btn-carga');
});
$('cm-cerrar').addEventListener('click', () => dlgCarga.close());

/* ------------------------------------------------------------------ */
/*  Extras                                                             */
/* ------------------------------------------------------------------ */

const dlgExtras = $('dlg-extras');

/**
 * "Con costo": una casilla que, al marcarla, muestra el campo del precio.
 * Sin marcar el extra es gratis (precio 0).
 */
function campoCosto(precioInicial = 0) {
  const caja = el('div', 'costo');
  const etiqueta = el('label', 'casilla');
  const marca = document.createElement('input');
  marca.type = 'checkbox';
  marca.checked = precioInicial > 0;
  etiqueta.append(marca, el('span', '', 'Con costo'));

  const campo = document.createElement('input');
  campo.type = 'text';
  campo.inputMode = 'decimal';
  campo.placeholder = '$ precio';
  campo.setAttribute('aria-label', 'Precio del modificador');
  campo.value = precioInicial > 0 ? precioInicial.toFixed(2) : '';
  campo.hidden = !marca.checked;

  marca.addEventListener('change', () => {
    campo.hidden = !marca.checked;
    if (marca.checked) campo.focus(); else campo.value = '';
  });
  caja.append(etiqueta, campo);
  return {
    caja,
    valor: () => (marca.checked ? (campo.value.trim() || '0') : '0'),
    reiniciar: () => { marca.checked = false; campo.value = ''; campo.hidden = true; },
  };
}


/**
 * Tarjetas de extras, agrupadas en secciones (por "grupo"). Cada tarjeta muestra de un vistazo:
 *   · el nombre, su código para cocina y si es gratis o cuesta (+$10);
 *   · en qué categorías está disponible (✓ todos · 3/5 algunos · ○ ninguno). Tocar una categoría lo pone (o lo quita)
 *     en TODOS los platillos de esa categoría; para elegir platillo por platillo se hace desde el producto;
 *   · "Editar" abre el formulario de esa tarjeta (nombre, código, grupo, costo, activo) con su botón Guardar.
 */

/* Buscador de modificadores: sin acentos ni mayúsculas; busca en nombre, código, tipo y «tipo + nombre» */
let exBusqueda = '';
/* Qué tipos están abiertos: se recuerda en este navegador (solo es una comodidad visual). */
const CLAVE_TIPOS = `cmd_tipos_abiertos_${slugActual()}`;
const tiposAbiertos = new Set((() => { try { return JSON.parse(localStorage.getItem(CLAVE_TIPOS) || '[]'); } catch { return []; } })());
const tiposYaGuardados = () => { try { return localStorage.getItem(CLAVE_TIPOS) !== null; } catch { return true; } };
const guardarTipos = () => { try { localStorage.setItem(CLAVE_TIPOS, JSON.stringify([...tiposAbiertos])); } catch { /* sin almacenamiento */ } };
const sinAcentos = (t) => String(t).toLowerCase().split('').map((c) => c.normalize('NFD').replace(/[\u0300-\u036f]/g, '')).join('');
/** Devuelve el texto con los caracteres que cuadran con la búsqueda marcados. */
function resaltar(texto, q = exBusqueda) {
  const t = String(texto);
  if (!q) return t;
  const i = sinAcentos(t).indexOf(q);
  if (i < 0) return t;
  const f = document.createDocumentFragment();
  const m = document.createElement('mark');
  m.textContent = t.slice(i, i + q.length);
  f.append(t.slice(0, i), m, t.slice(i + q.length));
  return f;
}
const extraCuadra = (x, q) => [x.nombre, x.codigo || '', x.grupo || '', (x.grupo || '') + ' ' + x.nombre].some((t) => sinAcentos(t).includes(q));
/* ===== Modificadores: lista por tipo (izquierda) + editor (derecha), como Inventario → Insumos ===== */
const mx = { q: '', f: 'todos', ab: {}, sel: null, nuevo: null, editando: false, montado: false };
const EX_FILTROS = [['todos', 'Todos'], ['paga', 'Con costo'], ['gratis', 'Gratis'], ['off', 'Desactivados'], ['sin', 'Sin platillos']];
const exPasa = (x, f) => (f === 'paga' ? x.precio > 0 : f === 'gratis' ? !(x.precio > 0) : f === 'off' ? (!x.activo || !!x.deshabilitado) : f === 'sin' ? !productos.some((p) => p.extras.includes(x.id)) : true);
const exEditando = () => mx.editando && dlgExtras.open && !$('ex-vista-mods').hidden;
let efBase = null, exLista = null, exEd = null, exCab = null;
const efSnap = () => JSON.stringify([$('ef-nombre').value, $('ef-codigo').value, $('ef-grupo').value, efCobroModo(), $('ef-precio').value, [...efCobroSel].sort(), efDefModo(), [...efDefSel].sort(), $('ef-modo-todos').checked, [...efSel].sort(), $('ef-activo').checked]);
const exSucio = () => exEditando() && efBase !== null && efSnap() !== efBase;

/** Los tipos (Quitar, Aparte, Solo…) en el orden elegido, con sus modificadores; los que no tienen tipo van al final en «Otros». */
function exGrupos() {
  const grupos = new Map(gruposExtras.map((g) => [g, []]));
  for (const x of extras) {
    const g = x.grupo && grupos.has(x.grupo) ? x.grupo : 'Otros';
    if (!grupos.has(g)) grupos.set(g, []);
    grupos.get(g).push(x);
  }
  if (grupos.has('Otros') && grupos.get('Otros').length === 0) grupos.delete('Otros');
  return [...grupos].map(([g, items]) => {
    const info = gruposExtrasInfo.find((i) => i.nombre === g) || { propio: true, sucursal_id: null };
    const acc = [];
    if (g !== 'Otros') {
      if (info.propio) acc.push({ txt: '✎', tit: 'Editar tipo', fn: () => abrirEditarSeccion(g, info) });
      acc.push({ txt: '＋', tit: 'Nuevo modificador en ' + g, fn: () => exIrA(() => abrirFormExtra(null, g)) });
    }
    return { k: g, nombre: g, items, acc };
  });
}

async function exIrA(fn) {
  if (exSucio()) {
    const r = await decidirCambios('Tienes cambios sin guardar en este modificador.');
    if (r === null) return;
    if (r === 'guardar' && !(await PAG['dlg-extras'].guardar())) return;
  }
  fn();
}

function exMontar() {
  if (mx.montado) return;
  mx.montado = true;
  for (const k of tiposAbiertos) mx.ab[k] = true;
  const raiz = $('lista-extras'); raiz.className = 'ins-cols plat-cols';
  exLista = listaMaestra({
    S: mx, placeholder: 'Buscar…', titBusca: 'Busca por nombre, código o tipo',
    nuevo: { texto: '＋ Modificador', tit: 'Crear un modificador nuevo', fn: () => { if (!gruposExtras.length) { avisar('Primero crea un tipo de modificador (por ejemplo «Con» o «Sin»); luego podrás agregar modificadores dentro de él.', true); abrirEditarSeccion(null, null); return; } exIrA(() => abrirFormExtra(null)); } },
    filtros: EX_FILTROS, pasa: exPasa,
    grupos: exGrupos,
    busqueda: (x) => `${x.nombre} ${x.codigo || ''} ${x.grupo || ''} ${(x.grupo || '')} ${x.nombre}`,
    fila: (x) => ({ n: x.nombre + (!x.activo ? ' (desactivado)' : x.deshabilitado ? ' (deshabilitado)' : ''), c: x.precio > 0 ? `+${dinero.format(x.precio)}` : '', off: !x.activo || !!x.deshabilitado }),
    sel: (x) => mx.sel === x.id,
    elegir: (x) => exIrA(() => { if (!x.propio) { exCerrarForm(); mx.sel = x.id; mx.nuevo = null; exLista.pintar(); exPintarEditor(); } else abrirFormExtra(x); }),
    vacio: 'Todavía no hay modificadores. Crea el primero con «＋ Modificador» (por ejemplo, Sin cebolla).',
    vacioGrupo: 'Sin modificadores. Usa ＋ para crear el primero.',
    alCambiar: () => { tiposAbiertos.clear(); for (const [k, v] of Object.entries(mx.ab)) if (v) tiposAbiertos.add(k); guardarTipos(); },
  });
  const barra = el('div', 'ins-barra');
  const bRec = boton('Recetas', () => $('btn-ex-recetas').click(), 'chico'); bRec.title = $('btn-ex-recetas').title;
  const verRec = () => { bRec.hidden = $('btn-ex-recetas').hidden; };
  verRec(); new MutationObserver(verRec).observe($('btn-ex-recetas'), { attributes: true, attributeFilter: ['hidden'] });
  barra.append(boton('Tipos', () => exIrA(() => $('ex-tab-secs').click()), 'chico'), bRec,
    menuFlotante(boton('Importar ▾', () => {}, 'chico'), () => [{ texto: 'Modificadores desde Excel', fn: () => $('btn-ex-importar').click(), titulo: $('btn-ex-importar').title }]),
    boton('＋ Tipo', () => abrirEditarSeccion(null, null), 'principal chico'));
  exEd = el('div', 'ins-der');
  const der = el('div', 'ins-der-col'); der.append(barra, exEd);
  raiz.replaceChildren(exLista.el, der);
  exPintarEditor();
}

/** Guarda (oculto) el formulario del modificador para volver a usarlo. */
function exCerrarForm() {
  dlgExtraForm.append($('form-extra')); exCab = null; mx.editando = false; efBase = null;
}

function exPintarEditor() {
  if (!exEd) return;
  exCerrarForm();
  exEd.replaceChildren();
  const x = mx.nuevo ? null : extras.find((e) => e.id === mx.sel);
  if (!mx.nuevo && !x) { exEd.append(el('p', 'ayuda ins-vacio', 'Elige un modificador de la lista para editarlo, o crea uno con «＋ Modificador».')); acActualizar(); return; }
  if (x && !x.propio) {   // modificador general visto por un gerente: solo se deshabilita en su sucursal
    const alterna = boton(x.deshabilitado ? 'Habilitar en mi sucursal' : 'Deshabilitar en mi sucursal', () => accionExtra({ accion: 'sucursal_deshabilitar', id: x.id, deshabilitar: !x.deshabilitado }, x.deshabilitado ? 'Modificador habilitado en tu sucursal' : 'Modificador deshabilitado en tu sucursal'), 'chico');
    exEd.append(cabEditor({ titulo: x.nombre, extra: alterna }), el('p', 'ayuda', 'Es un modificador general: no lo puedes editar ni quitar, solo deshabilitarlo en tu sucursal.'));
    return;
  }
  mx.editando = true;
  exCab = cabEditor({
    titulo: x ? x.nombre : 'Nuevo modificador',
    menu: x ? [{ texto: 'Eliminar', fn: async () => { if (await confirmar(`¿Eliminar el modificador “${x.nombre}”? Se quita de todos los platillos.`, { si: 'Eliminar', peligro: true })) { mx.sel = null; mx.nuevo = null; await accionExtra({ accion: 'eliminar', id: x.id }, 'Modificador eliminado'); } } }] : null,
    descartar: () => exIrA(() => { if (mx.nuevo) { mx.nuevo = null; mx.sel = null; exLista.pintar(); exPintarEditor(); if (window.rcRegreso) rcRegresar(null); } else abrirFormExtra(extras.find((e) => e.id === mx.sel)); }),
    guardar: () => $('ef-guardar').click(), txtGuardar: x ? 'Guardar' : 'Agregar',
  });
  exEd.append(exCab, $('form-extra'));
  acActualizar();
  if (!x) setTimeout(() => $('ef-nombre').focus(), 0);
}

function pintarExtras() {
  // Sugerencias de grupo (los que ya existen)
  $('lista-grupos').replaceChildren(...gruposExtras.map((g) => new Option(g)));
  pintarSeccionesExtras();
  exMontar();
  const claves = exGrupos().map((g) => g.k);
  if (!tiposYaGuardados() && claves.length) { tiposAbiertos.add(claves[0]); guardarTipos(); mx.ab[claves[0]] = true; }
  if (mx.sel !== null && !mx.nuevo && !extras.some((x) => x.id === mx.sel)) { mx.sel = null; exPintarEditor(); }
  exLista.pintar();
}

/** Resumen de solo lectura: en qué categorías aparece el extra y en cuántos platillos de cada una. */
function resumenDisponibilidad(tiene) {
  const caja = el('div', 'ex-resumen');
  const total = productos.length;
  const con = productos.filter(tiene).length;
  if (con === 0) { caja.append(el('span', 'ex-etq', 'Aún no está en ningún platillo')); return caja; }
  caja.append(el('span', 'ex-etq', 'Aparece en:'));
  if (con === total) { caja.append(el('span', 'chip ex-res todos', `Todos los platillos (${total})`)); return caja; }
  for (const c of categorias) {
    const deCat = productos.filter((p) => p.categoria_id === c.id);
    const n = deCat.filter(tiene).length;
    if (n === 0) continue;
    caja.append(el('span', 'chip ex-res' + (n === deCat.length ? ' todos' : ' algunos'), n === deCat.length ? `${c.nombre} (${n})` : `${c.nombre} ${n}/${deCat.length}`));
  }
  return caja;
}

/* Elegir en qué platillos aparece un extra: categoría completa (casilla con ➖ si va a medias) o platillo por platillo */
const dlgEP = $('dlg-extra-platillos');
let epExtra = null, epOriginal = new Set(), epMarcados = new Set(), epModo = 'aparece', epSoloIds = null;   // epModo 'cobro' = elegir dónde se cobra; epSoloIds = limitar a esos platillos

function epPintar() {
  const q = $('ep-buscar').value.trim().toLowerCase();
  const lista = $('ep-lista');
  lista.replaceChildren();
  let visibles = 0;
  for (const c of categorias) {
    const deCat = productos.filter((p) => p.categoria_id === c.id && (!epSoloIds || epSoloIds.has(p.id)));
    if (deCat.length === 0) continue;
    const mostrar = q ? deCat.filter((p) => p.nombre.toLowerCase().includes(q)) : deCat;
    if (mostrar.length === 0) continue;
    const marcados = deCat.filter((p) => epMarcados.has(p.id)).length;
    const cab = el('div', 'ep-cat');
    const cx = document.createElement('input');
    cx.type = 'checkbox'; cx.checked = marcados === deCat.length; cx.indeterminate = marcados > 0 && marcados < deCat.length;
    cx.setAttribute('aria-label', `Toda la categoría ${c.nombre}`);
    cx.addEventListener('change', () => { for (const p of deCat) { if (cx.checked) epMarcados.add(p.id); else epMarcados.delete(p.id); } epPintar(); });
    const rot = el('label', '');
    rot.append(c.nombre + ' ', el('small', '', `${marcados} de ${deCat.length}`));
    rot.prepend(cx);
    cab.append(rot);
    lista.append(cab);
    for (const p of mostrar) {
      visibles++;
      const fila = el('div', 'ep-prod');
      const x = document.createElement('input');
      x.type = 'checkbox'; x.checked = epMarcados.has(p.id); x.id = 'ep-p' + p.id;
      x.addEventListener('change', () => { if (x.checked) epMarcados.add(p.id); else epMarcados.delete(p.id); epPintar(); });
      const l = el('label', '', p.nombre); l.htmlFor = x.id;
      fila.append(x, l);
      lista.append(fila);
    }
  }
  if (visibles === 0) lista.append(el('p', 'ayuda', 'No hay platillos con ese nombre.'));
  const cambios = [...epMarcados].filter((id) => !epOriginal.has(id)).length + [...epOriginal].filter((id) => !epMarcados.has(id)).length;
  $('ep-cuenta').textContent = `${epMarcados.size} platillo${epMarcados.size === 1 ? '' : 's'} marcado${epMarcados.size === 1 ? '' : 's'}` + (cambios ? ` · ${cambios} cambio${cambios === 1 ? '' : 's'} sin guardar` : '');
  $('ep-guardar').disabled = cambios === 0;
}
function abrirExtraPlatillos(x) {
  epModo = 'aparece'; epSoloIds = null;
  epExtra = x;   // null = extra nuevo: la elección queda en el formulario y se guarda junto con el extra
  epOriginal = x ? new Set(productos.filter((p) => p.extras.includes(x.id)).map((p) => p.id)) : new Set();
  epMarcados = x ? new Set(epOriginal) : new Set(efSel);
  $('ep-titulo').textContent = x ? `¿En qué platillos aparece «${x.nombre}»?` : '¿En qué platillos aparece el modificador nuevo?';
  $('ep-buscar').value = '';
  $('ep-error').textContent = '';
  epPintar();
  dlgEP.showModal();
}
$('ep-buscar').addEventListener('input', epPintar);
$('ep-todos').addEventListener('click', () => { for (const p of productos) if (!epSoloIds || epSoloIds.has(p.id)) epMarcados.add(p.id); epPintar(); });
$('ep-ninguno').addEventListener('click', () => { epMarcados.clear(); epPintar(); });
$('ep-cancelar').addEventListener('click', () => dlgEP.close());
$('ep-x').addEventListener('click', () => dlgEP.close());
$('ep-guardar').addEventListener('click', async () => {
  $('ep-error').textContent = '';
  if (epModo === 'defecto') { efDefSel = new Set(epMarcados); epModo = 'aparece'; epSoloIds = null; if (!efExtra && !$('ef-modo-todos').checked) for (const id of efDefSel) efSel.add(id); dlgEP.close(); pintarDefecto(); efDonde(); return; }
  if (epModo === 'cobro') { efCobroSel = new Set(epMarcados); epModo = 'aparece'; epSoloIds = null; if (!efExtra && !$('ef-modo-todos').checked) for (const id of efCobroSel) efSel.add(id); dlgEP.close(); pintarCobro(); efDonde(); return; }
  if (!epExtra) { efSel = new Set(epMarcados); dlgEP.close(); efDonde(); return; }
  const agregar = [...epMarcados].filter((id) => !epOriginal.has(id));
  const quitar = [...epOriginal].filter((id) => !epMarcados.has(id));
  try {
    await enviarJson(API + 'admin/extras.php', { accion: 'asignar_platillos', id: epExtra.id, agregar, quitar });
    dlgEP.close();
    await cargarCatalogo();
    pintarExtras();
    efDonde();
    avisar('Platillos del modificador actualizados');
  } catch (err) { $('ep-error').textContent = err.message; }
});

/* ------------------------------------------------------------------ */
/*  Tipos de extras (Quitar, Aparte, Solo...) y variantes          */
/* ------------------------------------------------------------------ */

/** Panel "Tipos": subir/bajar, renombrar y quitar. Quitar un tipo NO borra sus extras (pasan a "Otros"). */
function pintarSeccionesExtras() {
  const caja = $('ex-sec-lista');
  caja.replaceChildren();
  if (gruposExtras.length === 0) { caja.append(el('p', 'ayuda', 'Todavía no hay tipos. Agrega la primera abajo.')); return; }
  if (esGerente) caja.append(el('p', 'ayuda', 'Los tipos con candado los creó el administrador de la empresa: no se pueden cambiar ni quitar, pero sus modificadores sí puedes deshabilitarlos en tu sucursal.'));
  const propias = gruposExtras.filter((g) => (gruposExtrasInfo.find((i) => i.nombre === g) || { propio: true }).propio);   // las que se pueden mover (en orden)
  gruposExtras.forEach((g) => {
    const info = gruposExtrasInfo.find((i) => i.nombre === g) || { propio: true, sucursal_id: null };
    const fila = el('div', 'ex-sec-fila');
    const n = extras.filter((x) => x.grupo === g).length;
    const nombre = el('span', 'ex-sec-nombre'); nombre.append(el('strong', '', (info.propio ? '' : '🔒 ') + g), el('small', '', ` · ${n} modificador${n === 1 ? '' : 'es'}`));
    if (info.codigo) nombre.append(el('span', 'chip', info.codigo));
    if (info.descripcion) nombre.append(el('span', 'tip', 'i')), nombre.lastChild.dataset.tip = info.descripcion, nombre.lastChild.tabIndex = 0;
    if (!esGerente && info.sucursal_id !== null) {
      const suc = sucursalesCarta.find((x) => x.id === info.sucursal_id);
      nombre.append(el('span', 'chip', 'Solo ' + (suc ? suc.nombre : 'una sucursal')));
    }
    if (!info.propio) {
      fila.append(nombre, el('span', 'ayuda', 'No fue creada por ti'));
      caja.append(fila);
      return;
    }
    const k = propias.indexOf(g);
    const botones = [['⤒', 'Mover hasta arriba', 'inicio', k === 0], ['▲', 'Subir', 'subir', k === 0], ['▼', 'Bajar', 'bajar', k === propias.length - 1], ['⤓', 'Mover hasta abajo', 'fin', k === propias.length - 1]].map(([txt, etq, dir, off]) => {
      const b = el('button', 'btn chico', txt); b.type = 'button'; b.disabled = off; b.title = etq; b.setAttribute('aria-label', etq);
      b.addEventListener('click', () => accionExtra({ accion: 'grupo_mover', nombre: g, direccion: dir }));
      return b;
    });
    const renombrar = el('button', 'btn chico', '✎ Editar'); renombrar.type = 'button';
    renombrar.addEventListener('click', () => abrirEditarSeccion(g, info));
    const quitar = el('button', 'btn chico peligro', '🗑'); quitar.type = 'button'; quitar.title = 'Quitar tipo'; quitar.setAttribute('aria-label', 'Quitar tipo');
    quitar.addEventListener('click', async () => {
      const aviso = n ? ` Sus ${n} modificador${n === 1 ? '' : 'es'} NO se borran: pasan a “Otros”.` : '';
      if (await confirmar(`¿Quitar el tipo “${g}”?${aviso}`, { si: 'Quitar tipo', peligro: true })) accionExtra({ accion: 'grupo_eliminar', nombre: g }, 'Tipo quitado');
    });
    fila.append(...botones, nombre, renombrar, quitar);
    caja.append(fila);
  });
}

/** Ventana para editar un tipo: nombre, código y "se lee junto al nombre". */
let seccionEditando = null;
function abrirEditarSeccion(nombre, info) {
  seccionEditando = nombre;
  $('se-titulo').textContent = nombre === null ? 'Nuevo tipo de modificador' : 'Editar tipo';
  $('se-nombre').value = nombre || '';
  $('se-codigo').value = (info && info.codigo) || '';
  $('se-descripcion').value = (info && info.descripcion) || '';
  $('se-error').textContent = '';
  $('dlg-seccion-editar').showModal();
  $('se-nombre').focus();
}
$('se-cancelar').addEventListener('click', () => $('dlg-seccion-editar').close());
$('form-seccion').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  try {
    const campos = { codigo: $('se-codigo').value.trim(), descripcion: $('se-descripcion').value.trim() };
    if (seccionEditando === null) await enviarJson(API + 'admin/extras.php', { accion: 'grupo_crear', nombre: $('se-nombre').value.trim(), ...campos });
    else await enviarJson(API + 'admin/extras.php', { accion: 'grupo_editar', nombre: seccionEditando, nuevo: $('se-nombre').value.trim(), ...campos });
    $('dlg-seccion-editar').close();
    await cargarCatalogo();
    pintarExtras();
    avisar(seccionEditando === null ? 'Tipo creado' : 'Tipo actualizado');
  } catch (err) { $('se-error').textContent = err.message; }
});

/** Dos páginas dentro de Modificadores: la lista de modificadores y la de sus tipos. */
function mostrarVistaExtras(tipos) {
  $('ex-vista-mods').hidden = tipos;
  $('ex-tipos').hidden = !tipos;
  for (const [id, activo] of [['ex-tab-mods', !tipos], ['ex-tab-secs', tipos]]) {
    $(id).classList.toggle('principal', activo);
    $(id).setAttribute('aria-selected', String(activo));
  }
  $('x-error').textContent = '';
}
$('ex-tab-mods').addEventListener('click', () => mostrarVistaExtras(false));
$('ex-tab-secs').addEventListener('click', () => mostrarVistaExtras(true));
$('ex-sec-nuevo-abrir').addEventListener('click', () => abrirEditarSeccion(null, null));

/** Cierra los paneles de arriba (nuevo extra, variantes, tipos) para que solo haya uno abierto a la vez. */

async function accionExtra(cuerpo, mensajeOk) {
  $('x-error').textContent = '';
  try {
    await enviarJson(API + 'admin/extras.php', cuerpo);
    await cargarCatalogo();
    pintarExtras();
    avisar(mensajeOk);
  } catch (err) {
    $('x-error').textContent = err.message;
  }
}

$('btn-extras').addEventListener('click', () => {
  $('x-error').textContent = '';
  mostrarVistaExtras(false);
  mx.sel = null; mx.nuevo = null;
  pintarExtras();
  exPintarEditor();
  abrirPagina(dlgExtras, 'btn-extras');
});
$('x-cerrar').addEventListener('click', () => dlgExtras.close());
$('btn-ex-recetas').addEventListener('click', () => $('btn-recetas').click());
$('btn-ex-importar').addEventListener('click', () => { $('menu-importar-ex').open = false; if (window.importacionInicialSeccion) window.importacionInicialSeccion('modificadores'); });
{
  const m = $('menu-importar-ex');
  document.addEventListener('click', (ev) => { if (m.open && !m.contains(ev.target)) m.open = false; });
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') m.open = false; });
}
/* ---- Ventana para crear o editar un extra ---- */
const dlgExtraForm = $('dlg-extra-form');
let efExtra = null;       // el extra que se edita (null = nuevo)
let efDefSel = new Set();      // platillos donde viene marcado de fábrica (modo «solo en algunos»)
let efDefInicial = 'no';
const efDefModo = () => ($('ef-def-todos').checked ? 'todos' : $('ef-def-algunos').checked ? 'algunos' : 'no');
function pintarDefecto() {
  const m = efDefModo();
  $('ef-def-elegir').hidden = m !== 'algunos';
  $('ef-def-resumen').replaceChildren();
  if (m === 'algunos') $('ef-def-resumen').append(el('span', 'chip ex-res' + (efDefSel.size ? ' algunos' : ''), efDefSel.size ? `Por defecto en ${efDefSel.size} platillo${efDefSel.size === 1 ? '' : 's'}` : 'Aún no eliges en qué platillos'));
}
for (const id of ['ef-def-no', 'ef-def-todos', 'ef-def-algunos']) $(id).addEventListener('change', pintarDefecto);
$('ef-def-elegir').addEventListener('click', () => {
  epModo = 'defecto'; epExtra = efExtra; epSoloIds = null;
  epOriginal = new Set(); epMarcados = new Set(efDefSel);
  $('ep-titulo').textContent = `¿En qué platillos se establece por defecto${efExtra ? ' «' + efExtra.nombre + '»' : ' el modificador'}? Ahí también aparecerá.`;
  $('ep-buscar').value = ''; $('ep-error').textContent = '';
  epPintar();
  dlgEP.showModal();
});

let efCobroSel = new Set();   // platillos donde se cobra (modo «solo en algunos»)
let efCobroInicial = 'no';    // cómo estaba el cobro al abrir (para limpiar precios propios si cambia)

function pintarOpcionesGrupo(actual) {
  const sel = $('ef-grupo');
  // Todo modificador va dentro de un tipo que ya exista (se crean en «＋ Tipo de modificador»): no hay «sin tipo» ni creación aquí.
  const vacio = new Option('Elige un tipo…', ''); vacio.disabled = true;
  sel.replaceChildren(vacio);
  const nombres = [...gruposExtras];
  if (actual && !nombres.includes(actual)) nombres.push(actual);
  for (const g of nombres) sel.append(new Option(g, g));
  sel.value = actual || '';
}

/** Bloque «Disponible en» del formulario de edición: resumen + elegir platillos + igualar precio. */
let efSel = new Set();   // platillos elegidos para un extra NUEVO (todavía no existe en el servidor)
function efDonde() {
  $('ef-elegir').hidden = $('ef-modo-todos').checked;
  if ($('ef-modo-todos').checked) { $('ef-resumen').replaceChildren(el('span', 'chip ex-res todos', 'Todos los platillos')); $('ef-igualar').hidden = true; pintarPreviaExtra(); return; }
  pintarPreviaExtra();
  $('ef-resumen').replaceChildren(resumenDisponibilidad(efExtra ? (p) => p.extras.includes(efExtra.id) : (p) => efSel.has(p.id)));
  $('ef-igualar').hidden = !efExtra || !productos.some((p) => p.extras_precios && p.extras_precios[efExtra.id] !== undefined);
  acActualizar();
}
$('ef-elegir').addEventListener('click', () => abrirExtraPlatillos(efExtra));
for (const id of ['ef-modo-todos', 'ef-modo-elegir']) $(id).addEventListener('change', efDonde);

/** Vista previa: cómo lo ve el cliente al armar el platillo (título de el tipo y el modificador debajo). */
const efCobroModo = () => ($('ef-cobro-todos').checked ? 'todos' : $('ef-cobro-algunos').checked ? 'algunos' : 'no');
const efPrecio = () => $('ef-precio').value.trim().replace(',', '.') || '0';
function pintarCobro() {
  const m = efCobroModo();
  $('ef-cobro-detalle').hidden = m === 'no';
  $('ef-cobro-elegir').hidden = m !== 'algunos';
  $('ef-cobro-resumen').replaceChildren();
  if (m === 'algunos') $('ef-cobro-resumen').append(el('span', 'chip ex-res' + (efCobroSel.size ? ' algunos' : ''), efCobroSel.size ? `Se cobra en ${efCobroSel.size} platillo${efCobroSel.size === 1 ? '' : 's'}; en los demás es gratis` : 'Aún no eliges dónde se cobra'));
  pintarPreviaExtra();
}
for (const id of ['ef-cobro-no', 'ef-cobro-todos', 'ef-cobro-algunos']) $(id).addEventListener('change', pintarCobro);
$('ef-precio').addEventListener('input', pintarPreviaExtra);
$('ef-cobro-elegir').addEventListener('click', () => {
  epModo = 'cobro'; epExtra = efExtra;
  epSoloIds = null;
  epOriginal = new Set(); epMarcados = new Set(efCobroSel);
  $('ep-titulo').textContent = `¿En qué platillos se cobra${efExtra ? ' «' + efExtra.nombre + '»' : ' el modificador'}? Ahí también aparecerá; en los demás será gratis.`;
  $('ep-buscar').value = ''; $('ep-error').textContent = '';
  epPintar();
  dlgEP.showModal();
});

function pintarPreviaExtra() {
  const sel = $('ef-grupo').value;
  const seccion = sel;
  const nombre = $('ef-nombre').value.trim();
  const caja = $('ef-previa');
  caja.replaceChildren();
  if (!nombre) { caja.append(el('span', 'ayuda', 'Escribe el nombre para ver cómo se verá.')); return; }
  const costo = efCobroModo() === 'no' ? 0 : Number(efPrecio().replace(',', '.')) || 0;
  caja.append(el('span', 'ef-prev-sec', seccion || 'Otros'));
  const info = gruposExtrasInfo.find((g) => g.nombre === seccion);
  const chip = el('span', 'ef-prev-chip', seccion ? `${seccion} ${nombre}` : nombre);
  if (costo > 0) chip.append(el('b', '', ` +${dinero.format(costo)}${efCobroModo() === 'algunos' ? ' (solo en algunos)' : ''}`));
  caja.append(chip);
  if (info && info.codigo) caja.append(el('small', 'ayuda', `Cocina verá: ${info.codigo} ${($('ef-codigo').value.trim() || nombre).toUpperCase()}`));
}
for (const id of ['ef-nombre', 'ef-grupo']) { $(id).addEventListener('input', pintarPreviaExtra); $(id).addEventListener('change', pintarPreviaExtra); }
$('ef-igualar').addEventListener('click', async () => {
  if (!efExtra) return;
  $('ef-error').textContent = '';
  try {
    await enviarJson(API + 'admin/extras.php', { accion: 'precio_general', id: efExtra.id });
    await cargarCatalogo(); pintarExtras(); efDonde();
    avisar('Precio general aplicado a todos');
  } catch (err) { $('ef-error').textContent = err.message; }
});

function abrirFormExtra(x, grupoInicial) {
  efExtra = x || null;
  $('ef-titulo').textContent = x ? 'Editar modificador' : 'Nuevo modificador';
  $('ef-nombre').value = x ? x.nombre : '';
  $('ef-codigo').value = x ? (x.codigo || '') : '';
  // Cobro: gratis · en todos donde aparece · solo en algunos platillos (precio propio en esos y gratis en el resto)
  const conPrecio = x ? productos.filter((p) => p.extras.includes(x.id) && p.extras_precios && Number(p.extras_precios[x.id]) > 0) : [];
  efCobroSel = new Set(conPrecio.map((p) => p.id));
  efCobroInicial = x && x.precio > 0 ? 'todos' : conPrecio.length ? 'algunos' : 'no';
  $('ef-cobro-no').checked = efCobroInicial === 'no';
  $('ef-cobro-todos').checked = efCobroInicial === 'todos';
  $('ef-cobro-algunos').checked = efCobroInicial === 'algunos';
  $('ef-precio').value = x && x.precio > 0 ? x.precio.toFixed(2) : conPrecio.length ? Number(conPrecio[0].extras_precios[x.id]).toFixed(2) : '';
  const conDef = x ? productos.filter((p) => p.extras.includes(x.id) && (p.extras_defecto || []).includes(x.id)) : [];
  efDefSel = new Set(conDef.map((p) => p.id));
  efDefInicial = x && x.defecto ? 'todos' : conDef.length ? 'algunos' : 'no';
  $('ef-def-no').checked = efDefInicial === 'no'; $('ef-def-todos').checked = efDefInicial === 'todos'; $('ef-def-algunos').checked = efDefInicial === 'algunos';
  pintarDefecto();
  pintarOpcionesGrupo(x ? (x.grupo || '') : (grupoInicial || ''));
  $('ef-activo-fila').hidden = !x;
  $('ef-activo').checked = x ? x.activo : true;
  $('ef-otro').hidden = !!x;
  $('ef-todos-fila').hidden = esGerente || (!!x && x.sucursal_id !== null);
  $('ef-modo-todos').checked = !!(x && x.todos) && !$('ef-todos-fila').hidden;
  $('ef-modo-elegir').checked = !$('ef-modo-todos').checked;
  $('ef-error').textContent = '';
  efSel = new Set();
  efDonde();
  pintarCobro();
  mx.sel = x ? x.id : null; mx.nuevo = x ? null : { g: grupoInicial || '' };
  if (!x && grupoInicial) { mx.ab[grupoInicial] = true; tiposAbiertos.add(grupoInicial); guardarTipos(); }
  exPintarEditor();
  efBase = efSnap();
  exLista.pintar();
}

let efGuardadoId = null;
async function guardarFormExtra() {
  $('ef-error').textContent = '';
  const nombre = $('ef-nombre').value.trim();
  if (!nombre) { $('ef-error').textContent = 'Escribe cómo se llama el modificador.'; $('ef-nombre').focus(); return false; }
  const g = $('ef-grupo').value;
  if (!g) { $('ef-error').textContent = 'Elige el tipo del modificador (si no hay ninguno, primero crea un tipo con «＋ Tipo de modificador»).'; $('ef-grupo').focus(); return false; }
  if (!efExtra && efSel.size === 0 && efCobroModo() !== 'algunos' && efDefModo() !== 'algunos' && !$('ef-modo-todos').checked) { $('ef-error').textContent = 'Elige en qué platillos va a aparecer (todos, o con «Elegir categorías o platillos…»).'; return false; }
  const modoCobro = efCobroModo();
  if (modoCobro !== 'no' && !(Number(efPrecio()) > 0)) { $('ef-error').textContent = 'Escribe el precio con el que se cobra (por ejemplo 10).'; $('ef-precio').focus(); return false; }
  if (efDefModo() === 'algunos' && efDefSel.size === 0) { $('ef-error').textContent = 'Elige en qué platillos se establece por defecto (botón «Elegir platillos…»).'; return false; }
  if (modoCobro === 'algunos' && efCobroSel.size === 0) { $('ef-error').textContent = 'Elige en qué platillos se cobra (botón «Elegir dónde se cobra…»).'; return false; }
  const cuerpo = { accion: efExtra ? 'actualizar' : 'crear', nombre, codigo: $('ef-codigo').value.trim(), grupo: g, precio: modoCobro === 'todos' ? efPrecio() : '0' };
  if (efExtra) { cuerpo.id = efExtra.id; cuerpo.activo = $('ef-activo').checked; }
  try {
    const r = await enviarJson(API + 'admin/extras.php', cuerpo);
    const idExtra = efExtra ? efExtra.id : r.id;
    efGuardadoId = idExtra;
    if (!efExtra) efSel = new Set([...efSel, ...(modoCobro === 'algunos' ? efCobroSel : []), ...(efDefModo() === 'algunos' ? efDefSel : [])]);
    if (!efExtra && efSel.size) await enviarJson(API + 'admin/extras.php', { accion: 'asignar_platillos', id: idExtra, agregar: [...efSel], quitar: [] });
    if (efExtra && (modoCobro === 'algunos' || efDefModo() === 'algunos') && !$('ef-modo-todos').checked) {   // donde se cobra o viene marcado, también aparece
      const faltan = [...new Set([...(modoCobro === 'algunos' ? efCobroSel : []), ...(efDefModo() === 'algunos' ? efDefSel : [])])].filter((id) => { const p = productos.find((x) => x.id === id); return p && !p.extras.includes(efExtra.id); });
      if (faltan.length) await enviarJson(API + 'admin/extras.php', { accion: 'asignar_platillos', id: idExtra, agregar: faltan, quitar: [] });
    }
    if (!$('ef-todos-fila').hidden && $('ef-modo-todos').checked !== !!(efExtra && efExtra.todos)) await enviarJson(API + 'admin/extras.php', { accion: 'predeterminado', id: idExtra, valor: $('ef-modo-todos').checked });
    if (efDefModo() !== 'no' || efDefInicial !== 'no') await enviarJson(API + 'admin/extras.php', { accion: 'defecto', id: idExtra, modo: efDefModo(), platillos: [...efDefSel] });
    if (modoCobro === 'algunos') await enviarJson(API + 'admin/extras.php', { accion: 'cobro_platillos', id: idExtra, precio: efPrecio(), platillos: [...efCobroSel] });
    else if (efCobroInicial === 'algunos') await enviarJson(API + 'admin/extras.php', { accion: 'precio_general', id: idExtra });   // deja de cobrar con precios propios
    await cargarCatalogo();
    pintarExtras();
    if (!efExtra && window.rcRegreso) setTimeout(() => rcRegresar(idExtra), 0);   // venía de Recetas
    avisar(efExtra ? 'Modificador actualizado' : $('ef-modo-todos').checked ? 'Modificador creado en todos los platillos' : `Modificador creado en ${efSel.size} platillo${efSel.size === 1 ? '' : 's'}`);
    return true;
  } catch (err) {
    $('ef-error').textContent = err.message;
    return false;
  }
}
$('ex-nuevo-abrir').addEventListener('click', () => {
  if (!gruposExtras.length) {   // sin tipos todavía: primero se crea uno
    avisar('Primero crea un tipo de modificador (por ejemplo «Con» o «Sin»); luego podrás agregar modificadores dentro de él.', true);
    abrirEditarSeccion(null, null);
    return;
  }
  abrirFormExtra(null);
});
/** Guarda y se queda en el modificador (uno nuevo pasa a «editar»). */
async function exGuardarYSeguir() {
  const ok = await guardarFormExtra();
  if (ok) { const g = extras.find((x) => x.id === efGuardadoId); abrirFormExtra(g || null); }
  return ok;
}
PAG['dlg-extras'] = { inline: true, sucio: exSucio, guardar: exGuardarYSeguir, avisar: (s) => { if (exCab) exCab.marcar(s); } };
$('form-extra').addEventListener('input', () => acActualizar());
$('form-extra').addEventListener('change', () => acActualizar());
$('form-extra').addEventListener('submit', async (ev) => { ev.preventDefault(); await exGuardarYSeguir(); });

iniciar();


/* Enlaces «Ver la pantalla…» (se abren en otra pestaña): cliente, cocina y pedidos */
const RAIZ_EMPRESA = BASE_ADMIN.replace(/admin\/$/, '');   // "/lavale/"
function actualizarEnlacesPagina() {
  const slugCliente = (() => {
    if (!cfgCliente || !cfgCliente.sucursales.length) return '';
    const ambito = $('pg-ambitos').offsetParent !== null ? $('pg-ambito') : $('ct-ambito');
    const suc = cfgCliente.sucursales.find((x) => String(x.id) === ambito.value) || cfgCliente.sucursales[0];
    return suc.slug || '';
  })();
  document.querySelectorAll('.ver-pagina').forEach((a) => {
    const pag = a.dataset.pagina;
    a.href = location.origin + RAIZ_EMPRESA + (pag === 'cliente' ? (slugCliente ? slugCliente + '/' : 'cliente/') : pag + '/');
  });
}
for (const id of ['ct-ambito', 'pg-ambito']) $(id).addEventListener('change', actualizarEnlacesPagina);
document.addEventListener('click', (ev) => { if (ev.target.closest && ev.target.closest('.ver-pagina')) actualizarEnlacesPagina(); }, true);

const dlgCaja = $('dlg-caja');
/* ---- Ajustes de caja: turnos y corte, modo de caja y cajas con nombre (por empresa y por sucursal) ---- */
let datosCaja = null, cjBase = null;
const cjCajasEl = () => [...document.querySelectorAll('#cj-ambitos input[data-d]')];
const cjSeleccion = () => cjCajasEl().filter((x) => x.checked).map((x) => x.dataset.d);
/* ---- Control de descuentos, cortesías y cancelaciones: qué roles autorizan cada acción (el dueño siempre puede) ---- */
const CC_ACCIONES = [['descuento', 'Dar descuentos', 'Porcentaje o monto del pedido, o sobre un platillo.'], ['cortesia', 'Dar cortesías (100 %)', 'Regalar un platillo o todo el pedido.'], ['cancelar', 'Cancelar pedidos y quitar platillos', 'Cancelar un pedido, o quitar un platillo ya levantado.']];
const CC_ROLES = [['gerente', 'Gerente'], ['caja', 'Caja'], ['mesero', 'Mesero'], ['taquero', 'Cocina']];
function ccPintar() {
  const cont = $('cc-grupos');
  if (cont.childElementCount) return;
  for (const [k, et, tip] of CC_ACCIONES) {
    const g = el('div', 'cc-grupo');
    const cab = el('div', 'cc-cab');
    const t = el('span', 'tip', 'i'); t.tabIndex = 0; t.dataset.tip = tip;
    const todo = el('button', 'btn chico', 'Seleccionar todo'); todo.type = 'button';
    todo.addEventListener('click', () => { const cs = [...g.querySelectorAll('input:not(:disabled)')]; const on = cs.some((x) => !x.checked); cs.forEach((x) => { x.checked = on; }); ccResumen(); acActualizar(); });
    cab.append(el('strong', '', et), t, todo);
    g.append(cab);
    const fila = el('div', 'cc-roles');
    const dueno = el('label', 'cc-rol'); const d = document.createElement('input'); d.type = 'checkbox'; d.checked = true; d.disabled = true; dueno.append(d, el('span', '', 'Dueño'));
    fila.append(dueno);
    for (const [r, nom] of CC_ROLES) {
      const l = el('label', 'cc-rol'); const c = document.createElement('input'); c.type = 'checkbox'; c.dataset.cc = k; c.dataset.rol = r;
      c.addEventListener('change', () => { ccResumen(); acActualizar(); });
      l.append(c, el('span', '', nom)); fila.append(l);
    }
    g.append(fila); cont.append(g);
  }
}
const ccCasillas = () => [...document.querySelectorAll('#cc-grupos input[data-cc]')];
function ccLeer() {
  const r = { descuento: [], cortesia: [], cancelar: [] };
  for (const c of ccCasillas()) if (c.checked) r[c.dataset.cc].push(c.dataset.rol);
  return r;
}
function ccPoner(perm) {
  ccPintar();
  const p = perm || { descuento: [], cortesia: [], cancelar: [] };
  for (const c of ccCasillas()) c.checked = (p[c.dataset.cc] || []).includes(c.dataset.rol);
  ccResumen();
}
function ccResumen() {
  const p = ccLeer();
  const t = (n) => (n ? `${n} rol${n === 1 ? '' : 'es'} + dueño` : 'solo dueño');
  $('cc-resumen').textContent = `Descuentos: ${t(p.descuento.length)} · Cortesías: ${t(p.cortesia.length)} · Cancelar: ${t(p.cancelar.length)}`;
}
const cjLeer = () => ({ turnos: $('cj-turnos').checked, modo: $('cj-modo').value, ciego: $('cj-ciego').checked, pedir_fondo: $('cj-fondo').checked, mesero_cobra: $('cj-mesero').checked, terminales: $('cj-terminales').checked, terminal_propia: $('cj-propia').checked, ref_tarjeta: $('cj-ref').value, propina: $('cj-propina').checked, propina_pct: $('cj-pct').value.split(/[,\s]+/).map(Number).filter((n) => n >= 1 && n <= 100), control: $('cj-control').checked, perm: ccLeer() });
/** Proveedores de terminales conectadas: lo que cambia entre uno y otro (textos y campos). */
const PROV = {
  mercadopago: { nombre: 'Mercado Pago', icono: '🌐', modos: [['apagado', 'Apagado'], ['simulacion', 'Simulación (sin Mercado Pago)'], ['prueba', 'Prueba (credenciales de prueba)'], ['produccion', 'Producción (cobros reales)']],
    modoTip: 'Apagado: sin terminales de Mercado Pago. Simulación: no llama a Mercado Pago, tú apruebas o rechazas el cobro a mano (para ensayar la pantalla). Prueba: usa tus credenciales de prueba y la terminal virtual de Mercado Pago. Producción: cobros reales.',
    tokenEt: 'Access Token', tokenTip: 'Mercado Pago Developers → Tus integraciones → tu aplicación → Credenciales de prueba (o de producción) → Access Token. Se guarda cifrado en el servidor y no se vuelve a mostrar.', tokenPh: 'Pega aquí el Access Token (empieza con APP_USR- o TEST-)',
    secretoEt: 'Clave secreta del webhook (opcional)', secretoTip: 'Con el webhook, Mercado Pago avisa a Comandia al instante cuando se paga. Sin él, la caja consulta cada pocos segundos y también funciona. En Mercado Pago: Tu aplicación → Webhooks → configura la URL de abajo con el evento «Order (Mercado Pago)» y copia la clave secreta.', secretoPh: 'Clave secreta del webhook', webhook: true,
    buscar: true, idEt: 'Identificador en Mercado Pago', idPh: 'Identificador en Mercado Pago (ej. NEWLAND_N950__…)', quitar: 'token' },
  stripe: { nombre: 'Stripe Terminal', icono: '🟣', modos: [['apagado', 'Apagado'], ['simulacion', 'Simulación (sin Stripe)'], ['prueba', 'Prueba (claves sk_test_…)'], ['produccion', 'Producción (cobros reales)']],
    modoTip: 'Apagado: sin lectores de Stripe. Simulación: no llama a Stripe, tú apruebas o rechazas el cobro a mano. Prueba: usa tu clave de prueba y un lector simulado de Stripe. Producción: cobros reales con tu lector.',
    tokenEt: 'Clave secreta de Stripe', tokenTip: 'Stripe Dashboard → Desarrolladores → Claves de API → «Clave secreta» (sk_test_… en prueba, sk_live_… en producción) o una clave restringida (rk_…) con permiso de Terminal. Se guarda cifrada y no se vuelve a mostrar.', tokenPh: 'sk_test_… / sk_live_… / rk_…',
    secretoEt: '', buscar: true, idEt: 'ID del lector en Stripe', idPh: 'ID del lector (empieza con tmr_)', quitar: 'la clave' },
  clip: { nombre: 'Clip', icono: '🟠', modos: [['apagado', 'Apagado'], ['simulacion', 'Simulación (sin Clip)'], ['produccion', 'Producción (cobros reales)']],
    modoTip: 'Apagado: sin terminales Clip conectadas. Simulación: no llama a Clip, tú apruebas o rechazas el cobro a mano. Producción: cobros reales. Clip no ofrece un modo de prueba.',
    tokenEt: 'API Key', tokenTip: 'Panel de Clip → Desarrolladores → Credenciales de API → API Key. Se guarda cifrada y no se vuelve a mostrar.', tokenPh: 'Pega aquí la API Key de Clip',
    secretoEt: 'Secret Key', secretoTip: 'La Secret Key que Clip te muestra junto a la API Key. Se guarda cifrada y no se vuelve a mostrar.', secretoPh: 'Pega aquí la Secret Key de Clip', secretoObligatorio: true,
    buscar: false, idEt: 'Número de serie de la terminal Clip', idPh: 'Número de serie de la terminal', quitar: 'las credenciales' },
};
const PAS_LISTA = Object.keys(PROV);
let datosMp = null, provHalladas = {}, provUI = {};
const mpLeer = () => {
  if (!datosMp) return null;
  const r = {};
  for (const p of PAS_LISTA) { const u = provUI[p]; r[p] = { modo: u.modo.value, token: u.token.value.trim(), secreto: u.secreto ? u.secreto.value.trim() : '', comision: u.comP.checked ? { activa: true, fija: Number(u.fija.value) || 0, pct: Number(u.pct.value) || 0 } : null }; }
  return r;
};
const cjSnap = () => JSON.stringify({ s: cjSeleccion(), c: cjLeer(), m: mpLeer(), t: window.tkLeer ? window.tkLeer() : null });
const cjSucio = () => cjBase !== null && cjSnap() !== cjBase;
function cjPonerValores(cfg) {
  $('cj-turnos').checked = !!cfg.turnos; $('cj-modo').value = cfg.modo; $('cj-ciego').checked = !!cfg.ciego;
  $('cj-fondo').checked = !!cfg.pedir_fondo; $('cj-mesero').checked = !!cfg.mesero_cobra;
  $('cj-terminales').checked = !!cfg.terminales; $('cj-propia').checked = !!cfg.terminal_propia;
  $('cj-ref').value = cfg.ref_tarjeta || 'no';
  $('cj-control').checked = !!cfg.control; ccPoner(cfg.perm);
  $('cj-propina').checked = cfg.propina !== false; $('cj-pct').value = (cfg.propina_pct || [5, 10, 15]).join(', ');
}
function cjVista() {
  $('cj-cajas-desp').hidden = $('cj-modo').value !== 'cajas';
  $('cj-fondo').disabled = $('cj-modo').value === 'cajas';
  if ($('cj-modo').value === 'cajas') $('cj-fondo').checked = true;
  // botones segmentados que reflejan los selects ocultos (fuente de verdad)
  const mv = $('cj-modo').value;
  for (const bt of $('cj-modo-seg').querySelectorAll('button')) bt.classList.toggle('on', bt.dataset.v === mv);
  $('cj-modo-frase').textContent = { compartida: 'Todos los que cobran usan un solo cajón, con un fondo y un corte para toda la sucursal.', personal: 'Cada persona que levanta pedidos tiene su propia caja, su fondo y su corte.', cajas: 'Defines cajas con nombre (Caja 1, Caja 2…) y cada quien elige la suya al abrir turno.' }[mv] || '';
  for (const bt of $('cj-ref-seg').querySelectorAll('button')) bt.classList.toggle('on', bt.dataset.v === $('cj-ref').value);
  cjTope();
}
/** Tope del dueño: el gerente solo enciende lo que la empresa tiene encendido; lo demás se ve, pero bloqueado, con aviso. */
function cjTope() {
  const suc = datosCaja && !datosCaja.puede_general ? datosCaja.sucursales.find((x) => String(x.id) === cjSeleccion()[0]) : null;
  const t = suc && suc.tope;
  const AVISO = 'Lo activa el administrador de la empresa.';
  const poner = (id, bloquear) => { const i = $(id); if (!i) return; const caja = i.closest('.switch') || i.closest('label') || i; if (bloquear) { i.disabled = true; caja.title = AVISO; caja.classList.add('bloqueado-tope'); } else if (caja.classList.contains('bloqueado-tope')) { caja.classList.remove('bloqueado-tope'); caja.removeAttribute('title'); if (id !== 'cj-fondo' || $('cj-modo').value !== 'cajas') i.disabled = false; } };
  for (const [id, k] of [['cj-turnos', 'turnos'], ['cj-fondo', 'pedir_fondo'], ['cj-mesero', 'mesero_cobra'], ['cj-terminales', 'terminales'], ['cj-propia', 'terminal_propia'], ['cj-control', 'control'], ['cj-propina', 'propina']]) poner(id, !!t && !t[k] && !$(id).checked);
  poner('cj-ciego', !!t && !t.ciego_libre && $('cj-ciego').checked);
  for (const bt of $('cj-ref-seg').querySelectorAll('button')) { const b = !!t && !t.ref_libre && bt.dataset.v !== 'no' && $('cj-ref').value === 'no'; bt.disabled = b; if (b) bt.title = AVISO; else bt.removeAttribute('title'); }
  for (const c of ccCasillas()) { const b = !!t && !c.checked && !(t.perm[c.dataset.cc] || []).includes(c.dataset.rol); c.disabled = b; const l = c.closest('label') || c; if (b) l.title = AVISO; else if (l.title === AVISO) l.removeAttribute('title'); }
}
for (const [seg, sel] of [['cj-modo-seg', 'cj-modo'], ['cj-ref-seg', 'cj-ref']]) $(seg).addEventListener('click', (ev) => { const bt = ev.target.closest('button[data-v]'); if (!bt) return; $(sel).value = bt.dataset.v; $(sel).dispatchEvent(new Event('change', { bubbles: true })); });
/** Con todas las sucursales marcadas (y siendo el dueño) se guarda para toda la empresa; con algunas, solo para esas. */
const cjTodas = () => datosCaja.puede_general && cjSeleccion().length === datosCaja.sucursales.length;
const cjDestinos = () => (cjTodas() ? ['general'] : cjSeleccion());
function cjMostrarDelPrimero() {
  const d = datosCaja;
  const primero = cjSeleccion()[0];
  const suc = d.sucursales.find((x) => String(x.id) === primero);
  cjPonerValores(cjTodas() ? d.efectivo_general : suc ? suc.efectivo : d.defecto);
  const propias = cjTodas() ? d.sucursales.filter((x) => x.propio).length : 0;
  $('cj-nota').hidden = propias === 0;
  $('cj-nota').textContent = propias ? `${propias === 1 ? 'Una sucursal tiene' : propias + ' sucursales tienen'} valores propios. Al guardar con todo seleccionado, todas quedan igual.` : '';
  cjVista(); cjBase = cjSnap(); cjResumen();
}
function cjResumen() {
  cjCajasResumen();
}
function cjCajasResumen() {
  const n = (datosCaja ? datosCaja.sucursales : []).reduce((s, x) => s + x.cajas.filter((c) => c.activa).length, 0);
  $('cj-cajas-resumen').textContent = n ? `${n} ${n === 1 ? 'caja' : 'cajas'}` : 'Sin cajas todavía';
}
function cjPintarCajas() {
  const cont = $('cj-cajas');
  cont.replaceChildren(el('p', 'ayuda', 'Las cajas son por sucursal. Quien va a cobrar elige en cuál trabaja al abrir su turno. Estos cambios se aplican al momento.'));
  for (const s of datosCaja.sucursales) {
    const bloque = el('div', 'cj-suc');
    bloque.append(el('h4', '', s.nombre + (s.turnos_abiertos ? ` · ${s.turnos_abiertos} turno(s) abierto(s)` : '')));
    for (const c of s.cajas) {
      const fila = el('div', 'cj-caja' + (c.activa ? '' : ' apagada'));
      fila.append(el('span', '', c.nombre + (c.activa ? '' : ' (desactivada)')));
      const bn = el('button', 'btn chico', '✎ Renombrar'); bn.type = 'button';
      bn.addEventListener('click', async () => {
        const n = await pedirTexto('Nuevo nombre de la caja', { si: 'Guardar', valor: c.nombre, minimo: 1 });
        if (n === null) return;
        await cjAccion({ accion: 'caja_renombrar', id: c.id, nombre: n.trim() });
      });
      const ba = el('button', 'btn chico', c.activa ? 'Desactivar' : 'Activar'); ba.type = 'button';
      ba.addEventListener('click', () => cjAccion({ accion: 'caja_activa', id: c.id, activa: !c.activa }));
      fila.append(bn, ba);
      bloque.append(fila);
    }
    const nuevo = el('div', 'cj-nueva');
    const inp = el('input'); inp.type = 'text'; inp.maxLength = 40; inp.placeholder = s.cajas.length ? `Caja ${s.cajas.length + 1}` : 'Caja 1';
    const bag = el('button', 'btn chico principal', '+ Agregar caja'); bag.type = 'button';
    bag.addEventListener('click', () => cjAccion({ accion: 'caja_crear', sucursal_id: s.id, nombre: inp.value.trim() || inp.placeholder }));
    nuevo.append(inp, bag);
    bloque.append(nuevo);
    cont.append(bloque);
  }
}
async function cjAccion(cuerpo, errEl) {
  $('cj-error').textContent = ''; if (errEl) errEl.textContent = '';
  try { const r = await enviarJson(API + 'admin/caja.php', cuerpo); datosCaja = r.caja; cjPintarCajas(); cjCajasResumen(); cjPintarProveedores(); cjPintarTerminales(); avisar('Listo'); }
  catch (err) { (errEl || $('cj-error')).textContent = err.message; if (errEl) errEl.scrollIntoView({ block: 'nearest' }); }
}
/** Terminales de tarjeta por sucursal: nombre, proveedor (opcional) y a quién se asignan (libre, una caja o una persona). Los cambios se aplican al momento. */
/** Tipo de terminal: manual (Bluetooth/celular, se capturan los dígitos) o conectada (Mercado Pago, se envía el cobro por internet). */
function cjSelTipo(actual) {
  const s = el('select'); s.title = 'Tipo de terminal';
  const m = el('option', '', '📱 Manual (Bluetooth / celular)'); m.value = 'manual';
  const c = el('option', '', '🌐 Conectada (por internet)'); c.value = 'conectada';
  const alguno = datosMp && PAS_LISTA.some((p) => datosMp.proveedores[p].modo !== 'apagado');
  if (!alguno && actual !== 'conectada') { c.disabled = true; c.title = 'Activa primero un proveedor conectado (Proveedores de terminales), guarda y vuelve aquí.'; }
  s.append(m, c); s.value = actual === 'conectada' ? 'conectada' : 'manual';
  return s;
}
/** Proveedor de una terminal conectada; los que están apagados salen deshabilitados. */
function cjSelPas(actual) {
  const s = el('select'); s.title = 'Proveedor conectado';
  for (const p of PAS_LISTA) {
    const o = el('option', '', PROV[p].icono + ' ' + PROV[p].nombre); o.value = p;
    if (datosMp && datosMp.proveedores[p].modo === 'apagado' && p !== actual) { o.disabled = true; o.title = 'Está apagado: actívalo en Proveedores de terminales.'; }
    s.append(o);
  }
  s.value = PAS_LISTA.includes(actual) ? actual : (PAS_LISTA.find((p) => datosMp && datosMp.proveedores[p].modo !== 'apagado') || 'mercadopago');
  return s;
}
/** Identificador de la terminal en su proveedor (solo para las conectadas); las halladas con «Buscar mis terminales» salen como sugerencias. */
function cjInputMp(valor) {
  const i = el('input'); i.type = 'text'; i.maxLength = 80; i.value = valor || ''; i.className = 'cj-mpid'; i.autocomplete = 'off';
  return i;
}
/** Un campo con su etiqueta arriba (para que cada dato se entienda sin adivinar). */
function cjCampo(texto, control, clase) {
  const l = el('label', 'cj-campo' + (clase ? ' ' + clase : ''));
  l.append(el('span', '', texto), control);
  return l;
}
/** Casilla «Por defecto» con su ⓘ: la terminal que viene elegida al cobrar con tarjeta. */
function cjDefecto(casilla) {
  const l = el('label', 'cj-defecto'); const tip = el('span', 'tip', 'i'); tip.tabIndex = 0;
  tip.dataset.tip = 'Al cobrar con tarjeta, esta terminal viene seleccionada de entrada (quien cobra puede cambiarla en ese momento). Solo una terminal por defecto en cada sucursal.';
  l.append(casilla, el('span', '', 'Terminal por defecto'), tip);
  return l;
}
/** Proveedores manuales (Clip, Getnet…): nombre y comisión propia opcional; se guardan al momento. */
function cjPintarProveedores() {
  const cont = $('pm-lista'); cont.replaceChildren();
  const lista = datosCaja.proveedores || [];
  $('pm-resumen').textContent = lista.length ? lista.map((p) => p.nombre).join(', ') : 'Ninguno todavía';
  const tarjeta = (p) => {
    const esNuevo = !p;
    const fila = el('div', 'cj-term' + (esNuevo ? ' nueva' : ''));
    const err = el('p', 'msg-error cj-term-error'); err.setAttribute('role', 'alert');
    const nom = el('input'); nom.type = 'text'; nom.maxLength = 30; nom.value = esNuevo ? '' : p.nombre; nom.placeholder = 'Ej. Clip';
    const sw = el('label', 'switch cj-term-sw'); const on = el('input'); on.type = 'checkbox'; on.checked = !esNuevo && !!p.comision;
    sw.append(on, el('span', 'slider'), el('span', '', 'Cobrar comisión por pagar con tarjeta'));
    const tip = el('span', 'tip', 'i'); tip.tabIndex = 0; tip.dataset.tip = 'Se le suma al cliente cuando paga con una terminal de este proveedor (cubre lo que cobra el proveedor). Apagado, no se cobra comisión.';
    sw.lastChild.append(' ', tip);
    const fija = el('input'); fija.type = 'number'; fija.min = '0'; fija.max = '1000'; fija.step = '0.01'; fija.value = p && p.comision ? p.comision.fija : 3;
    const pct = el('input'); pct.type = 'number'; pct.min = '0'; pct.max = '30'; pct.step = '0.01'; pct.value = p && p.comision ? p.comision.pct : 3.7;
    const campos = el('div', 'cj-com-campos'); campos.append(cjCampo('Monto fijo ($)', fija), cjCampo('Porcentaje (%)', pct)); campos.hidden = !on.checked;
    const com = () => (on.checked ? { activa: true, fija: Number(fija.value) || 0, pct: Number(pct.value) || 0 } : null);
    const cab = el('div', 'cj-term-cab'); cab.append(cjCampo('Proveedor', nom, 'cj-grande'));
    on.addEventListener('change', () => { campos.hidden = !on.checked; if (!esNuevo) cjAccion({ accion: 'proveedor_editar', id: p.id, nombre: nom.value.trim(), comision: com() }, err); });
    if (esNuevo) {
      const bag = el('button', 'btn chico principal', 'Agregar proveedor'); bag.type = 'button';
      bag.addEventListener('click', () => cjAccion({ accion: 'proveedor_crear', nombre: nom.value.trim(), comision: com() }, err));
      fila.append(cab, sw, campos, bag, err);
    } else {
      for (const x of [nom, fija, pct]) x.addEventListener('change', () => cjAccion({ accion: 'proveedor_editar', id: p.id, nombre: nom.value.trim(), comision: com() }, err));
      const del = el('button', 'btn chico peligro', 'Quitar'); del.type = 'button';
      del.addEventListener('click', async () => { if (await confirmar(`¿Quitar el proveedor «${p.nombre}»? Sus terminales se quedan sin proveedor.`, { si: 'Quitar', peligro: true })) cjAccion({ accion: 'proveedor_borrar', id: p.id }, err); });
      cab.append(del);
      fila.append(cab, sw, campos, err);
    }
    return fila;
  };
  for (const p of lista) cont.append(tarjeta(p));
  cont.append(tarjeta(null));
}
function cjPintarTerminales() {
  const cont = $('cj-terminales-lista');
  cont.replaceChildren(el('p', 'ayuda', 'Cada sucursal tiene sus terminales. La casilla «Terminal por defecto» marca la que viene elegida al cobrar con tarjeta (solo una). Los cambios en una terminal se guardan al momento.'));
  let total = 0;
  for (const s of datosCaja.sucursales) {
    const bloque = el('div', 'cj-suc');
    bloque.append(el('h4', '', s.nombre));
    const opcionesAsignar = (sel, actual) => {
      const o0 = el('option', '', 'Libre (cualquiera)'); o0.value = ''; sel.append(o0);
      const gc = el('optgroup'); gc.label = 'Una caja';
      for (const c of s.cajas.filter((x) => x.activa)) { const o = el('option', '', c.nombre); o.value = 'c:' + c.id; gc.append(o); }
      if (gc.children.length) sel.append(gc);
      const gu = el('optgroup'); gu.label = 'Una persona';
      for (const u of datosCaja.cobradores) { const o = el('option', '', u.nombre); o.value = 'u:' + u.id; gu.append(o); }
      sel.append(gu);
      sel.value = actual;
    };
    const cuerpo = (sel) => (sel.value.startsWith('c:') ? { caja_id: Number(sel.value.slice(2)) } : sel.value.startsWith('u:') ? { usuario_id: Number(sel.value.slice(2)) } : {});
    const tarjeta = (t) => {
      const esNueva = !t;
      const fila = el('div', 'cj-term' + (esNueva ? ' nueva' : t.activa ? '' : ' apagada'));
      const err = el('p', 'msg-error cj-term-error'); err.setAttribute('role', 'alert');
      const nom = el('input'); nom.type = 'text'; nom.maxLength = 40; nom.value = esNueva ? '' : t.nombre; nom.placeholder = esNueva ? `Terminal ${s.terminales.length + 1}` : 'Nombre';
      const prov = el('select');   // proveedor: los manuales dados de alta arriba (cada uno con su comisión)
      { const o0 = el('option', '', 'Ninguno'); o0.value = ''; prov.append(o0);
        const nombres = (datosCaja.proveedores || []).map((x) => x.nombre);
        const actual = esNueva ? '' : (t.proveedor || '');
        if (actual && !nombres.includes(actual)) nombres.push(actual);
        for (const n of nombres) { const o = el('option', '', n); o.value = n; prov.append(o); }
        prov.value = actual; }
      const asig = el('select'); opcionesAsignar(asig, esNueva ? '' : t.caja_id ? 'c:' + t.caja_id : t.usuario_id ? 'u:' + t.usuario_id : '');
      const tipo = cjSelTipo(esNueva ? 'manual' : t.tipo);
      const mpin = cjInputMp(esNueva ? '' : t.mp_terminal_id);
      const pasSel = cjSelPas(esNueva ? '' : t.pasarela);
      const pasc = cjCampo('Proveedor conectado', pasSel);
      const mpc = cjCampo('', mpin, 'cj-mpid');
      const aTexto = () => {
        const conectada = tipo.value === 'conectada';
        pasc.hidden = !conectada; mpc.hidden = !conectada;
        const pv = PROV[pasSel.value];
        mpc.firstChild.textContent = pv.idEt; mpin.placeholder = pv.idPh; mpin.setAttribute('list', 'ids-' + pasSel.value);
      };
      aTexto();
      const cabeza = el('div', 'cj-term-cab');
      if (esNueva) {
        cabeza.append(el('span', 'cj-term-tit', '＋ Nueva terminal'), cjCampo('Nombre', nom, 'cj-grande'));
        const pd = el('input'); pd.type = 'checkbox'; pd.checked = s.terminales.length === 0;
        const detalle = el('div', 'cj-term-det'); detalle.append(cjCampo('Tipo', tipo), cjCampo('Se usa en', asig), cjCampo('Proveedor', prov), pasc, mpc, cjDefecto(pd));
        tipo.addEventListener('change', aTexto); pasSel.addEventListener('change', aTexto);
        const bag = el('button', 'btn chico principal', 'Agregar terminal'); bag.type = 'button';
        bag.addEventListener('click', () => cjAccion({ accion: 'terminal_crear', sucursal_id: s.id, nombre: nom.value.trim() || nom.placeholder, proveedor: prov.value.trim(), tipo: tipo.value, pasarela: pasSel.value, predeterminada: pd.checked, mp_terminal_id: mpin.value.trim(), ...cuerpo(asig) }, err));
        const pie = el('div', 'cj-term-pie'); pie.append(bag);
        fila.append(cabeza, detalle, pie, err);
        return fila;
      }
      total += t.activa ? 1 : 0;
      const pd = el('input'); pd.type = 'checkbox'; pd.checked = !!t.predeterminada;
      const act = el('label', 'switch cj-term-sw'); const ck = el('input'); ck.type = 'checkbox'; ck.checked = t.activa;
      act.append(ck, el('span', 'slider'), el('span', '', 'Activa'));
      const guardar = () => cjAccion({ accion: 'terminal_editar', id: t.id, nombre: nom.value.trim(), proveedor: prov.value.trim(), activa: ck.checked, predeterminada: pd.checked, tipo: tipo.value, pasarela: pasSel.value, mp_terminal_id: mpin.value.trim(), ...cuerpo(asig) }, err);
      tipo.addEventListener('change', () => { aTexto(); if (tipo.value === 'conectada' && !mpin.value.trim()) { mpin.focus(); return; } guardar(); });
      pasSel.addEventListener('change', () => { aTexto(); if (tipo.value === 'conectada' && mpin.value.trim()) guardar(); });
      for (const x of [nom, prov, asig, ck, mpin, pd]) x.addEventListener('change', guardar);
      cabeza.append(cjCampo('Nombre', nom, 'cj-grande'), act);
      const detalle = el('div', 'cj-term-det'); detalle.append(cjCampo('Tipo', tipo), cjCampo('Se usa en', asig), cjCampo('Proveedor', prov), pasc, mpc, cjDefecto(pd));
      fila.append(cabeza, detalle, err);
      return fila;
    };
    for (const t of s.terminales) bloque.append(tarjeta(t));
    bloque.append(tarjeta(null));
    cont.append(bloque);
  }
  $('cj-term-resumen').textContent = total ? `${total} ${total === 1 ? 'terminal' : 'terminales'}` : 'Sin terminales todavía';
}
function cjPoblar() {
  const d = datosCaja;
  const previas = cjSeleccion();
  const cont = $('cj-ambitos');
  cont.replaceChildren();
  const opciones = d.sucursales.map((s) => [String(s.id), s.nombre]);
  // Por defecto todas las sucursales marcadas (= configuración de toda la empresa); se conserva lo que ya estaba marcado
  const quedan = previas.filter((v) => opciones.some(([o]) => o === v));
  ambitoArbol(cont, opciones, quedan.length ? quedan : opciones.map(([o]) => o), 'd');
  $('prov-desp').hidden = !datosCaja.puede_general;
  cjMostrarDelPrimero(); cjPintarCajas(); cjCajasResumen(); cjPintarProveedores(); cjPintarTerminales();
}
const MP_ESTADOS = { creado: 'enviando', en_terminal: 'en la terminal', cancelando: 'cancelando', pagado: 'pagado ✓', rechazado: 'rechazado', cancelado: 'cancelado', expirado: 'expirado', sin_registrar: '⚠ cobrado en la terminal, sin anotar' };
/** Arma una sola vez la sección de cada proveedor conectado (Mercado Pago, Stripe Terminal, Clip). */
function provConstruir() {
  const cont = $('prov-conectados');
  if (cont.dataset.listo) return;
  cont.dataset.listo = '1';
  for (const p of PAS_LISTA) {
    const pv = PROV[p], u = {};
    const det = el('details', 'desplegable'); det.hidden = true; u.det = det;
    u.resumen = el('span', 'desp-resumen ayuda');
    const sm = el('summary'); sm.append(el('span', 'desp-titulo', `${pv.icono} ${pv.nombre} (terminales conectadas)`), u.resumen);
    const cuerpo = el('div', 'desp-cuerpo');
    const tip = (t) => { const x = el('span', 'tip', 'i'); x.tabIndex = 0; x.dataset.tip = t; return x; };
    const etiqueta = (txt, tp, control) => { const l = el('label'); const et = el('span', 'prov-et'); et.append(txt); if (tp) et.append(tip(tp)); l.append(et, control); return l; };
    u.modo = el('select'); for (const [v, t] of pv.modos) { const o = el('option', '', t); o.value = v; u.modo.append(o); }
    const fm = etiqueta('Modo', pv.modoTip, u.modo);
    // comisión del proveedor
    const com = el('div', 'cj-com'); const sw = el('label', 'switch');
    u.comP = el('input'); u.comP.type = 'checkbox';
    const txt = el('span', '', 'Cobrar comisión por pagar con tarjeta '); txt.append(tip(`Se le suma al cliente cuando paga con una terminal de ${pv.nombre} (cubre lo que cobra el proveedor). Apagado, no se cobra comisión en estas terminales.`));
    sw.append(u.comP, el('span', 'slider'), txt);
    u.comCampos = el('div', 'cj-com-campos');
    u.fija = el('input'); u.fija.type = 'number'; u.fija.min = '0'; u.fija.max = '1000'; u.fija.step = '0.01'; u.fija.inputMode = 'decimal';
    u.pct = el('input'); u.pct.type = 'number'; u.pct.min = '0'; u.pct.max = '30'; u.pct.step = '0.01'; u.pct.inputMode = 'decimal';
    u.comCampos.append(cjCampo('Monto fijo ($)', u.fija), cjCampo('Porcentaje (%)', u.pct));
    com.append(sw, u.comCampos);
    // credenciales
    u.campos = el('div');
    u.token = el('input'); u.token.type = 'password'; u.token.autocomplete = 'new-password'; u.token.spellcheck = false;
    u.tokenEstado = el('p', 'ayuda');
    u.campos.append(etiqueta(pv.tokenEt, pv.tokenTip, u.token), u.tokenEstado);
    if (pv.secretoEt) { u.secreto = el('input'); u.secreto.type = 'password'; u.secreto.autocomplete = 'new-password'; u.secreto.spellcheck = false; u.campos.append(etiqueta(pv.secretoEt, pv.secretoTip, u.secreto)); }
    if (pv.webhook) { u.webhook = el('input'); u.webhook.type = 'text'; u.webhook.readOnly = true; u.campos.append(etiqueta('URL del webhook', 'Pégala en Mercado Pago Developers → tu aplicación → Webhooks.', u.webhook)); }
    const ac = el('div', 'cj-acciones');
    u.probar = el('button', 'btn chico', 'Probar conexión'); u.probar.type = 'button';
    u.buscar = el('button', 'btn chico', 'Buscar mis terminales'); u.buscar.type = 'button'; u.buscar.hidden = !pv.buscar;
    u.quitar = el('button', 'btn chico', `Quitar ${pv.quitar === 'token' ? 'el token' : pv.quitar === 'la clave' ? 'la clave' : 'las credenciales'}`); u.quitar.type = 'button';
    ac.append(u.probar, u.buscar, u.quitar);
    u.lista = el('div', 'ayuda');
    u.campos.append(ac, u.lista);
    cuerpo.append(fm, com, u.campos);
    det.append(sm, cuerpo);
    cont.append(det);
    provUI[p] = u;
    const cambio = () => { u.comCampos.hidden = !u.comP.checked; acActualizar(); };
    for (const x of [u.modo, u.token, u.secreto, u.comP, u.fija, u.pct]) if (x) x.addEventListener('input', cambio);
    const dl = document.createElement('datalist'); dl.id = 'ids-' + p; document.body.append(dl); u.dl = dl;
    u.probar.addEventListener('click', async () => {
      $('cj-error').textContent = '';
      if (cjSucio()) { avisar('Guarda primero los cambios (botón Guardar de arriba) y luego prueba la conexión.', true); return; }
      try { avisar((await enviarJson(API + 'admin/caja-mp.php', { accion: 'probar', pasarela: p })).mensaje); } catch (err) { $('cj-error').textContent = err.message; }
    });
    u.buscar.addEventListener('click', async () => {
      $('cj-error').textContent = '';
      if (cjSucio()) { avisar('Guarda primero los cambios (botón Guardar de arriba) y luego busca tus terminales.', true); return; }
      try {
        const hall = (await enviarJson(API + 'admin/caja-mp.php', { accion: 'terminales', pasarela: p })).terminales;
        provHalladas[p] = hall;
        u.lista.replaceChildren(); u.dl.replaceChildren();
        if (!hall.length) { u.lista.append(`${pv.nombre} no devolvió terminales. Revisa que estén vinculadas a tu cuenta${p === 'mercadopago' ? ' y en modo Punto de Venta (PDV)' : ''}.`); return; }
        u.lista.append(el('strong', '', 'Terminales de tu cuenta (cópialas o elígelas en el campo de identificador de cada terminal conectada):'));
        for (const t of hall) { const o = document.createElement('option'); o.value = t.id; u.dl.append(o); u.lista.append(el('div', '', `${t.id} · ${t.texto}`)); }
        cjPintarTerminales();
      } catch (err) { $('cj-error').textContent = err.message; }
    });
    u.quitar.addEventListener('click', async () => {
      if (!(await confirmar(`¿Quitar ${pv.quitar === 'token' ? 'el token' : 'las credenciales'} de ${pv.nombre}? Las terminales de ${pv.nombre} dejarán de cobrar hasta que pegues nuevas.`))) return;
      try { await enviarJson(API + 'admin/caja-mp.php', { accion: 'guardar', pasarela: p, modo: 'apagado', quitar_token: true }); avisar('Credenciales quitadas'); await cargarCaja(); } catch (err) { $('cj-error').textContent = err.message; }
    });
  }
  const rec = el('div'); rec.id = 'mp-recientes'; cont.append(rec);
}
function mpPintar() {
  provConstruir();
  const d = datosMp;
  if (!d) { for (const p of PAS_LISTA) provUI[p].det.hidden = true; return; }
  const nombres = { apagado: 'Apagado', simulacion: 'Simulación', prueba: 'Prueba', produccion: 'Producción' };
  const editar = d.puede_editar;
  for (const p of PAS_LISTA) {
    const pv = PROV[p], u = provUI[p], e = d.proveedores[p];
    u.det.hidden = false;
    u.modo.value = e.modo; u.token.value = ''; if (u.secreto) u.secreto.value = '';
    if (u.webhook) u.webhook.value = d.webhook;
    const mc = e.comision;
    u.comP.checked = !!mc; u.fija.value = mc ? mc.fija : 3; u.pct.value = mc ? mc.pct : 3.7; u.comCampos.hidden = !mc;
    u.comP.disabled = !editar; u.modo.disabled = !editar; u.campos.hidden = !editar;
    u.tokenEstado.textContent = e.tiene_token ? `${pv.tokenEt} guardada (termina en …${e.token_fin}). Para cambiarla, pega otra.` : `Todavía no hay ${pv.tokenEt} guardada.`;
    u.quitar.hidden = !e.tiene_token;
    u.token.placeholder = e.tiene_token ? 'Guardada: pega otra solo si quieres cambiarla' : pv.tokenPh;
    if (u.secreto) u.secreto.placeholder = e.tiene_secreto ? 'Guardada: pega otra solo si quieres cambiarla' : pv.secretoPh;
    u.resumen.textContent = nombres[e.modo] + (e.tiene_token ? ' · credenciales guardadas' : '');
  }
  const r = $('mp-recientes'); r.replaceChildren();
  if (d.recientes.length) {
    r.append(el('h4', '', 'Últimos cobros por terminal conectada'));
    const tb = el('table', 'tabla-inv'); const th = el('thead'); const trh = el('tr');
    for (const x of ['Cuándo', 'Pedido', 'Terminal', 'Quién', 'Total', 'Estado']) trh.append(el('th', '', x));
    th.append(trh); tb.append(th); const body = el('tbody');
    for (const x of d.recientes) {
      const f = el('tr'); f.append(el('td', '', x.cuando), el('td', '', '#' + x.orden_id), el('td', '', x.terminal), el('td', '', x.quien), el('td', 'n', dinero.format(x.total)), el('td', '', MP_ESTADOS[x.estado] || x.estado));
      if (x.detalle) f.title = x.detalle;
      if (x.estado === 'sin_registrar') f.className = 'alerta';
      body.append(f);
    }
    tb.append(body); r.append(tb);
  }
}
async function mpCargar() {
  try { const r = await pedir(API + 'admin/caja-mp.php'); datosMp = { proveedores: r.proveedores, webhook: r.webhook, puede_editar: r.puede_editar, recientes: r.mp.recientes }; } catch { datosMp = null; }
  mpPintar();
}
async function cargarCaja() { datosCaja = (await pedir(API + 'admin/caja.php')).caja; await mpCargar(); if (window.tkCargar) await window.tkCargar(); cjPoblar(); }
async function guardarCaja() {
  $('cj-error').textContent = '';
  try {
    const m = mpLeer(), m0 = cjBase ? JSON.parse(cjBase).m : null;
    if (m && datosMp.puede_editar) {
      for (const p of PAS_LISTA) {
        if (JSON.stringify(m[p]) === JSON.stringify(m0 ? m0[p] : null)) continue;
        await enviarJson(API + 'admin/caja-mp.php', { accion: 'guardar', pasarela: p, modo: m[p].modo, token: m[p].token, secreto: m[p].secreto, comision: m[p].comision });
      }
    }
    const tk = window.tkLeer ? window.tkLeer() : null, tk0 = cjBase ? JSON.parse(cjBase).t : null;
    if (tk && window.tkPuedeEditar() && JSON.stringify(tk) !== JSON.stringify(tk0)) await enviarJson(API + 'admin/ticket-cfg.php', { ticket: tk });
    await enviarJson(API + 'admin/caja.php', { accion: 'caja_cfg', destinos: cjDestinos(), cfg: cjLeer(), todas: cjTodas() });
    avisar('Ajustes de caja guardados');
    await cargarCaja();
    return true;
  } catch (err) { $('cj-error').textContent = err.message; return false; }
}
PAG['dlg-caja'] = { sucio: cjSucio, guardar: guardarCaja };
$('cj-ambitos').addEventListener('change', (ev) => {
  if (ev.target.dataset.d === undefined) return;
  if (cjSeleccion().length === 0) ambitoPorDefecto('cj-ambitos', 'd');   // si quitas todo, queda «Toda la empresa» (o la primera sucursal)
  const sin = (j) => { const o = JSON.parse(j); return JSON.stringify(o.c); };
  if (sin(cjSnap()) === sin(cjBase)) cjMostrarDelPrimero(); else acActualizar();
});
for (const id of ['cj-pct']) $(id).addEventListener('input', () => acActualizar());
for (const id of ['cj-turnos', 'cj-modo', 'cj-ciego', 'cj-fondo', 'cj-mesero', 'cj-terminales', 'cj-propia', 'cj-ref', 'cj-propina', 'cj-control']) $(id).addEventListener('change', () => { cjVista(); acActualizar(); });
$('cj-control').addEventListener('change', () => { if (window.tkPintar) window.tkPintar(); });
$('cj-fabrica').addEventListener('click', () => { cjPonerValores(datosCaja.defecto); cjVista(); acActualizar(); });
$('cj-quitar').addEventListener('click', async () => {
  $('cj-error').textContent = '';
  try {
    await enviarJson(API + 'admin/caja.php', { accion: 'caja_cfg_quitar', destinos: cjDestinos(), todas: cjTodas() });
    avisar('Listo: se quitaron los valores propios (se usan los de la empresa o los de fábrica)');
    await cargarCaja();
  } catch (err) { $('cj-error').textContent = err.message; }
});
$('btn-caja-cfg').addEventListener('click', async () => {
  $('cj-error').textContent = '';
  try { await cargarCaja(); } catch (err) { avisar(err.message, true); return; }
  abrirPagina(dlgCaja, 'btn-caja-cfg'); actualizarEnlacesPagina();
});
$('caja-cerrar').addEventListener('click', () => dlgCaja.close());


/* ------------------------------------------------------------------ */
/*  Plano de mesas: zonas por sucursal y mesas arrastrables            */
/* ------------------------------------------------------------------ */
const plPanel = $('pl-p-zonas');   // el editor vive en el estacionamiento #pl-parking y se monta en «Mesas y zonas» de la sucursal
let pl = null;                 // estado del servidor: { sucursal, sucursales, activo, activo_propio, general_activo, puede_general, zonas, mesas }
let plMesas = [];              // copia local editable de las mesas (zona_id, x, y, forma)
let plZona = null;             // id de la zona que se está viendo
let plSel = null;              // id de la mesa seleccionada
let plSucio = false;           // ¿hay posiciones sin guardar?
let plPoli = new Map();        // forma de cada zona (id → [[x,y],…] o null = rectángulo), con lo que aún no se guarda
let plAncho = new Map();       // ancho real (m) de cada zona, con lo que aún no se guarda
let plAlto = new Map();        // alto real (m) de cada zona
let plBorrador = false;        // true = el editor trabaja sobre una sucursal que aún no se crea (todo local)
let plForma = false;           // ¿se está dibujando la forma de la zona?
let plPunto = null;            // punto del contorno elegido
function plParkear() { $('pl-parking').append(plPanel); }

function plMarcarSucio(v = true) { plSucio = v; acActualizar(); }

/** Lee el estado del servidor; con `conservar` se mantienen los cambios locales de las mesas que siguen existiendo. */
async function plCargar(sid, conservar = false) {
  const r = await pedir(API + 'admin/plano.php' + (sid ? '?sucursal=' + sid : ''));
  plAplicar(r, conservar);
}
function plAplicar(r, conservar) {
  const locales = new Map(plMesas.map((m) => [m.id, m]));
  const mismaSucursal = pl && pl.sucursal === r.sucursal;
  const previas = plPoli; const previasAncho = plAncho; const previasAlto = plAlto;
  pl = r;
  plPoli = new Map(r.zonas.map((z) => [z.id, conservar && mismaSucursal && plSucio && previas.has(z.id) ? previas.get(z.id) : z.poligono]));
  plAncho = new Map(r.zonas.map((z) => [z.id, conservar && mismaSucursal && plSucio && previasAncho.has(z.id) ? previasAncho.get(z.id) : z.ancho_m]));
  plAlto = new Map(r.zonas.map((z) => [z.id, conservar && mismaSucursal && plSucio && previasAlto.has(z.id) ? previasAlto.get(z.id) : z.alto_m]));
  plMesas = r.mesas.map((m) => {
    const l = conservar && mismaSucursal ? locales.get(m.id) : null;
    // lo que el usuario movió y aún no guardó se conserva, salvo que su zona ya no exista
    return l && plSucio && (l.zona_id === null || r.zonas.some((z) => z.id === l.zona_id)) ? { ...m, zona_id: l.zona_id, x: l.x, y: l.y, forma: l.forma, ancho_cm: l.ancho_cm, alto_cm: l.alto_cm, rotacion: l.rotacion || 0, capacidad: l.capacidad || 0 } : { ...m };
  });
  if (!conservar || !mismaSucursal) plMarcarSucio(false);
  if (!r.zonas.some((z) => z.id === plZona)) plZona = r.zonas.length ? r.zonas[0].id : null;
  if (!plMesas.some((m) => m.id === plSel)) plSel = null;
  plPintar();
}

function plPintar() { plPintarEditor(); }

/** Editor de zonas y plano (en «Mesas y zonas» de la sucursal; como borrador al crearla). */
function plPintarEditor() {
  // Pestañas de zonas
  const tabs = $('pl-zonas');
  tabs.replaceChildren();
  for (const z of pl.zonas) {
    const b = el('button', 'btn', z.nombre);
    b.type = 'button'; b.setAttribute('aria-pressed', String(z.id === plZona));
    b.addEventListener('click', () => { plZona = z.id; plSel = null; plForma = false; plPunto = null; plPintar(); });
    tabs.append(b);
  }
  const vacioBorr = plBorrador && pl.zonas.length === 0;
  const nueva = el('button', vacioBorr ? 'btn principal' : 'btn', vacioBorr ? '＋ Crear mi primera zona' : '＋ Zona'); nueva.type = 'button';
  nueva.addEventListener('click', plNuevaZona);
  tabs.append(nueva);
  if (vacioBorr) tabs.prepend(el('p', 'ayuda ancho', 'Aún no hay zonas. Una zona es un área de tu local: Terraza, Salón, Piso 1…'));
  $('pl-zona-acc').hidden = plZona === null;
  $('pl-lienzo').hidden = vacioBorr; $('pl-sin').hidden = plBorrador || plZona === null; $('pl-quitar').hidden = plBorrador;
  $('pl-ocultar').hidden = $('pl-eliminar').hidden = plBorrador;
  $('pl-zona-n-fila').hidden = $('pl-zona-n-sep').hidden = plZona === null;
  if (plZona !== null) $('pl-n').textContent = String(plMesas.filter((m) => m.zona_id === plZona).length);

  // Lienzo
  const lienzo = $('pl-lienzo');
  pintarLienzoZona(lienzo, { poligono: plZona === null ? null : plPoli.get(plZona), ancho_m: plZona === null ? null : plAncho.get(plZona), alto_m: plZona === null ? null : plAlto.get(plZona) });
  lienzo.style.width = ''; $('pl-cols2').style.removeProperty('--pl-w');
  if (plZona !== null) {
    const ax = plAncho.get(plZona) || 10, al = plAlto.get(plZona) || Math.round(ax * 6.25) / 10;
    lienzo.style.width = '100%'; $('pl-cols2').style.setProperty('--pl-w', `${(70 * ax / al).toFixed(1)}vh`);
    lienzo.append(el('span', 'plano-medida mx', `← ${ax} m →`), el('span', 'plano-medida my', `← ${al} m →`));
  }
  $('pl-forma-barra').hidden = !(plForma && plZona !== null);
  $('pl-forma-btn').hidden = plForma;
  if (plZona === null) {
    lienzo.append(el('div', 'plano-vacio', 'Crea tu primera zona con «＋ Zona» (por ejemplo: Piso 1, Patio o Comedor principal).'));
  } else {
    const aqui = plMesas.filter((m) => m.zona_id === plZona);
    if (aqui.length === 0 && !plForma) lienzo.append(el('div', 'plano-vacio', 'Esta zona está vacía. Usa «＋» junto a Mesas para agregar la primera, o arrastra aquí una mesa suelta.'));
    for (const m of aqui) lienzo.append(plToken(m));
    if (plForma) plPuntos(lienzo);
  }
  plPintarLados();

  // Edición de la mesa seleccionada
  const m = plMesas.find((x) => x.id === plSel);
  $('pl-edicion').hidden = plZona === null; $('pl-edicion-campos').hidden = !m; $('pl-edicion-vacio').hidden = !!m;
  if (m) {
    $('pl-sel-nombre').value = m.nombre; $('pl-sel-nombre').readOnly = plBorrador;
    $('pl-girar').hidden = m.forma === 'redonda'; $('pl-giro').textContent = (m.rotacion || 0) + '°';
    $('pl-ocultar').textContent = m.activa ? 'Ocultar' : 'Mostrar';
    document.querySelectorAll('#pl-edicion [data-forma]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.forma === m.forma)));
    const [w, h] = medidasMesa(m);
    $('pl-ancho-et').textContent = m.forma === 'redonda' ? 'Diám.' : m.forma === 'cuadrada' ? 'Lado' : 'Ancho';
    $('pl-ancho').value = String(w);
    $('pl-alto-fila').hidden = m.forma !== 'rectangular';
    $('pl-alto').value = String(h);
    plCapPintar(m);
  }
  $('pl-zona-ancho').value = plZona === null ? '' : String(plAncho.get(plZona) || 10);
  $('pl-zona-alto').value = plZona === null ? '' : String(plAlto.get(plZona) || Math.round((plAncho.get(plZona) || 10) * 6.25) / 10);

  // Bandeja «Sin ubicar»: fichas que se arrastran al plano (o se tocan para colocarlas solas)
  const sin = $('pl-sin');
  sin.replaceChildren();
  const libres = plMesas.filter((x) => x.zona_id === null);
  sin.classList.toggle('vacia', libres.length === 0);
  sin.append(el('b', '', 'Sin ubicar'));
  if (libres.length === 0) sin.append(el('small', 'ayuda', 'Aquí quedan las mesas que saques del plano: arrástralas aquí para quitarlas.'));
  else sin.append(el('small', 'ayuda pl-band-ayuda', 'Arrástralas al plano, o tócalas para ponerlas solas.'));
  for (const x of libres) sin.append(plFicha(x));
}

/** Pone una mesa suelta dentro de la zona abierta (en x, y % del plano; si no se dan, en la siguiente posición libre). */
function plColocar(x, px, py) {
  if (plZona === null) return;
  const n = plMesas.filter((y) => y.zona_id === plZona).length;
  x.zona_id = plZona;
  x.x = px === undefined ? Math.min(94, 12 + (n % 5) * 17) : Math.min(97, Math.max(3, px));
  x.y = py === undefined ? Math.min(90, 20 + Math.floor(n / 5) * 24) : Math.min(95, Math.max(5, py));
  plSel = x.id; plMarcarSucio(); plPintar();
}
/** Ficha de una mesa suelta: arrastrable hacia el plano. */
function plFicha(x) {
  const b = el('button', 'pl-ficha' + (x.activa ? '' : ' inactiva'));
  b.type = 'button'; b.append(el('i', '', '⋮⋮'), document.createTextNode(x.nombre + (x.activa ? '' : ' (oculta)')));
  let ini = null, fant = null;
  const dentro = (r, ev) => ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom;
  b.addEventListener('pointerdown', (ev) => { ev.preventDefault(); b.setPointerCapture(ev.pointerId); ini = { x: ev.clientX, y: ev.clientY, movido: false }; });
  b.addEventListener('pointermove', (ev) => {
    if (!ini) return;
    if (!ini.movido && Math.hypot(ev.clientX - ini.x, ev.clientY - ini.y) < 5) return;
    if (!ini.movido) { ini.movido = true; fant = el('div', 'pl-fantasma', x.nombre); document.body.append(fant); $('pl-lienzo').classList.add('recibe'); }
    fant.style.left = ev.clientX + 'px'; fant.style.top = ev.clientY + 'px';
    $('pl-lienzo').classList.toggle('sobre', dentro($('pl-lienzo').getBoundingClientRect(), ev));
  });
  const fin = (ev, cancelar) => {
    if (!ini) return;
    const { movido } = ini; ini = null;
    if (fant) { fant.remove(); fant = null; }
    $('pl-lienzo').classList.remove('recibe', 'sobre');
    if (cancelar) return;
    if (plZona === null) { avisar('Primero crea una zona.', true); return; }
    if (!movido) { plColocar(x); return; }
    const r = $('pl-lienzo').getBoundingClientRect();
    if (dentro(r, ev)) plColocar(x, ((ev.clientX - r.left) / r.width) * 100, ((ev.clientY - r.top) / r.height) * 100);
  };
  b.addEventListener('pointerup', (ev) => fin(ev, false));
  b.addEventListener('pointercancel', (ev) => fin(ev, true));
  return b;
}

/** Mesa arrastrable. Un toque sin mover la selecciona; arrastrar la reubica (con el dedo o el mouse). */
function plToken(m) {
  const b = el('button', 'plano-mesa editable ' + m.forma + (m.id === plSel ? ' sel' : '') + (m.activa ? '' : ' inactiva'), m.nombre);
  b.type = 'button';
  b.style.left = m.x + '%'; b.style.top = m.y + '%'; aplicarTamanoMesa(b, m, plAncho.get(plZona), plAlto.get(plZona));
  if (plForma) { b.classList.add('fija'); return b; }
  let inicio = null;
  b.addEventListener('pointerdown', (ev) => {
    ev.preventDefault();
    b.setPointerCapture(ev.pointerId);
    inicio = { x: ev.clientX, y: ev.clientY, movido: false };
  });
  b.addEventListener('pointermove', (ev) => {
    if (!inicio) return;
    if (!inicio.movido && Math.hypot(ev.clientX - inicio.x, ev.clientY - inicio.y) < 5) return;
    inicio.movido = true;
    const r = $('pl-lienzo').getBoundingClientRect();
    m.x = Math.min(97, Math.max(3, ((ev.clientX - r.left) / r.width) * 100));
    m.y = Math.min(95, Math.max(5, ((ev.clientY - r.top) / r.height) * 100));
    b.style.left = m.x + '%'; b.style.top = m.y + '%';
  });
  const soltar = (ev) => {
    if (!inicio) return;
    const movido = inicio.movido;
    inicio = null;
    const bd = plBorrador ? null : $('pl-sin').getBoundingClientRect();
    if (movido && bd && ev.clientX >= bd.left && ev.clientX <= bd.right && ev.clientY >= bd.top && ev.clientY <= bd.bottom) {
      m.zona_id = null; m.x = null; m.y = null; plSel = null; plMarcarSucio(); plPintar(); return;   // soltada sobre la bandeja = se quita del plano
    }
    if (movido) plMarcarSucio();
    plSel = m.id;
    plPintar();
  };
  b.addEventListener('pointerup', soltar);
  b.addEventListener('pointercancel', () => { inicio = null; });
  return b;
}

/* ---- Borrador (sucursal que aún no se crea): zonas y mesas viven solo aquí hasta «Crear sucursal» ---- */
let plTmp = 0;
const plRenumerar = () => { let n = 0; for (const z of pl.zonas) for (const m of plMesas.filter((x) => x.zona_id === z.id)) m.nombre = String(++n); };
function plPonerMesas(zid, n) {
  const aqui = plMesas.filter((m) => m.zona_id === zid);
  for (let k = aqui.length; k < n; k++) plMesas.push({ id: -(++plTmp), nombre: '', zona_id: zid, x: Math.min(94, 12 + (k % 5) * 17), y: Math.min(90, 20 + Math.floor(k / 5) * 24), forma: 'cuadrada', ancho_cm: null, alto_cm: null, rotacion: 0, capacidad: 0, activa: true });
  for (let k = aqui.length; k > n; k--) { const i = plMesas.lastIndexOf(aqui[k - 1]); plMesas.splice(i, 1); }
  plRenumerar();
  if (plSel !== null && !plMesas.some((m) => m.id === plSel)) plSel = null;
}
/** Crea una mesa en el servidor («Mesa N» siguiente) y, si se pide, la deja puesta en la zona. */
async function plCrearMesa(zid) {
  $('pl-error').textContent = '';
  const n = Math.max(0, ...plMesas.map((m) => Number((/(\d+)\s*$/.exec(m.nombre) || [])[1]) || 0)) + 1;
  try {
    const r = await enviarJson(API + 'admin/mesas.php', { accion: 'crear', sucursal_id: pl.sucursal, nombre: 'Mesa ' + n });
    await plCargar(pl.sucursal, true);
    const m = zid === null ? null : plMesas.find((x) => x.id === r.id);
    if (m) {
      const k = plMesas.filter((y) => y.zona_id === zid).length;
      m.zona_id = zid; m.x = Math.min(94, 12 + (k % 5) * 17); m.y = Math.min(90, 20 + Math.floor(k / 5) * 24);
      plSel = m.id; plMarcarSucio(); plPintar();
    }
    cargarSucursales().catch(() => {});
  } catch (err) { $('pl-error').textContent = err.message; }
}
/** Elimina una mesa en el servidor (con confirmación) y vuelve a leer el plano. */
async function plEliminarMesa(m) {
  if (!(await confirmar(`¿Eliminar la ${m.nombre}? Los pedidos anteriores conservan el nombre.`, { si: 'Eliminar', no: 'Volver', peligro: true }))) return;
  $('pl-error').textContent = '';
  try {
    await enviarJson(API + 'admin/mesas.php', { accion: 'eliminar', id: m.id });
    if (plSel === m.id) plSel = null;
    await plCargar(pl.sucursal, true);
    cargarSucursales().catch(() => {});
  } catch (err) { $('pl-error').textContent = err.message; }
}
$('pl-n-mas').addEventListener('click', () => {
  if (plZona === null) return;
  if (!plBorrador) { plCrearMesa(plZona); return; }
  plPonerMesas(plZona, Math.min(100, plMesas.filter((m) => m.zona_id === plZona).length + 1)); plMarcarSucio(); plPintar(); sfMesasResumen();
});
$('pl-n-menos').addEventListener('click', () => {
  if (plZona === null) return;
  const aqui = plMesas.filter((m) => m.zona_id === plZona);
  if (!aqui.length) return;
  if (!plBorrador) { plEliminarMesa(aqui[aqui.length - 1]); return; }
  plPonerMesas(plZona, Math.max(0, aqui.length - 1)); plMarcarSucio(); plPintar(); sfMesasResumen();
});
$('pl-girar').addEventListener('click', () => {
  const m = plMesas.find((x) => x.id === plSel);
  if (m && m.forma !== 'redonda') { m.rotacion = ((m.rotacion || 0) + 15) % (m.forma === 'cuadrada' ? 90 : 180); plMarcarSucio(); plPintar(); }
});
$('pl-ocultar').addEventListener('click', async () => {
  const m = plMesas.find((x) => x.id === plSel);
  if (!m || plBorrador) return;
  $('pl-error').textContent = '';
  try { await enviarJson(API + 'admin/mesas.php', { accion: 'activar', id: m.id, activa: !m.activa }); await plCargar(pl.sucursal, true); }
  catch (err) { $('pl-error').textContent = err.message; }
});
$('pl-eliminar').addEventListener('click', () => { const m = plMesas.find((x) => x.id === plSel); if (m && !plBorrador) plEliminarMesa(m); });
$('pl-sel-nombre').addEventListener('change', async () => {
  const m = plMesas.find((x) => x.id === plSel);
  if (!m || plBorrador) return;
  const v = $('pl-sel-nombre').value.trim();
  if (!v || v === m.nombre) { $('pl-sel-nombre').value = m.nombre; return; }
  $('pl-error').textContent = '';
  try { await enviarJson(API + 'admin/mesas.php', { accion: 'renombrar', id: m.id, nombre: v }); m.nombre = v; plPintar(); }
  catch (err) { $('pl-error').textContent = err.message; $('pl-sel-nombre').value = m.nombre; }
});

async function plNuevaZona() {
  const nombre = await pedirTexto('Nombre de la nueva zona (ej. Piso 1, Patio, Comedor principal):', { si: 'Crear zona' });
  if (!nombre || !nombre.trim()) return;
  if (plBorrador) {
    if (pl.zonas.some((z) => z.nombre.toLowerCase() === nombre.trim().toLowerCase())) { $('pl-error').textContent = 'Ya hay una zona con ese nombre.'; return; }
    const z = { id: -(++plTmp), nombre: nombre.trim(), poligono: null, ancho_m: 10, alto_m: 6.3 };
    pl.zonas.push(z); plPoli.set(z.id, null); plAncho.set(z.id, 10); plAlto.set(z.id, 6.3);
    plZona = z.id; plSel = null; plPonerMesas(z.id, 2); plMarcarSucio(); plPintar(); sfMesasResumen();
    return;
  }
  try {
    const r = await enviarJson(API + 'admin/plano.php', { accion: 'zona_crear', sucursal_id: pl.sucursal, nombre: nombre.trim() });
    plZona = r.zonas[r.zonas.length - 1].id;
    plAplicar(r, true);
  } catch (err) { $('pl-error').textContent = err.message; }
}
$('pl-zona-renombrar').addEventListener('click', async () => {
  const z = pl.zonas.find((x) => x.id === plZona);
  const nombre = z && await pedirTexto(`Nuevo nombre para la zona «${z.nombre}»:`, { si: 'Guardar', valor: z.nombre });
  if (!nombre || !nombre.trim() || nombre.trim() === z.nombre) return;
  if (plBorrador) { z.nombre = nombre.trim(); plPintar(); return; }
  try { plAplicar(await enviarJson(API + 'admin/plano.php', { accion: 'zona_renombrar', id: plZona, nombre: nombre.trim() }), true); }
  catch (err) { $('pl-error').textContent = err.message; }
});
$('pl-zona-eliminar').addEventListener('click', async () => {
  const z = pl.zonas.find((x) => x.id === plZona);
  if (!z) return;
  const n = plMesas.filter((m) => m.zona_id === z.id).length;
  if (plBorrador) {
    if (!(await confirmar(`¿Quitar la zona «${z.nombre}»${n ? ` y sus ${n} mesa${n === 1 ? '' : 's'}` : ''}?`, { si: 'Quitar zona', peligro: true }))) return;
    pl.zonas.splice(pl.zonas.indexOf(z), 1); plMesas = plMesas.filter((m) => m.zona_id !== z.id); sfBorr.mesas = plMesas;
    plZona = pl.zonas.length ? pl.zonas[0].id : null; plSel = null; plForma = false; plRenumerar(); plMarcarSucio(); plPintar(); sfMesasResumen();
    return;
  }
  if (!(await confirmar(`¿Quitar la zona «${z.nombre}»?${n ? ` Sus ${n} mesa${n === 1 ? '' : 's'} NO se borran: quedan «sin ubicar».` : ''}`, { si: 'Quitar zona', peligro: true }))) return;
  try { plAplicar(await enviarJson(API + 'admin/plano.php', { accion: 'zona_eliminar', id: z.id }), true); }
  catch (err) { $('pl-error').textContent = err.message; }
});
document.querySelectorAll('#pl-edicion [data-forma]').forEach((b) => b.addEventListener('click', () => {
  const m = plMesas.find((x) => x.id === plSel);
  if (m) { m.forma = b.dataset.forma; if (m.forma === 'redonda') m.rotacion = 0; if (m.forma === 'rectangular' && !m.alto_cm) m.alto_cm = 80; plMarcarSucio(); plPintar(); }
}));
/** Capacidad de la mesa elegida: «Sin límite» (0) o de 1 a 60 personas. */
function plCapPintar(m) {
  const libre = !m.capacidad;
  $('pl-cap-libre').checked = libre; $('pl-cap-txt').textContent = libre ? 'Sin límite' : 'Límite de personas';
  $('pl-cap-fila').hidden = libre; if (!libre) $('pl-cap').value = String(m.capacidad);
}
$('pl-cap-libre').addEventListener('change', () => {
  const m = plMesas.find((x) => x.id === plSel); if (!m) return;
  m.capacidad = $('pl-cap-libre').checked ? 0 : 4; plMarcarSucio(); plCapPintar(m);
});
$('pl-cap').addEventListener('change', () => {
  const m = plMesas.find((x) => x.id === plSel); if (!m) return;
  m.capacidad = Math.min(60, Math.max(1, Math.round(Number($('pl-cap').value)) || 1)); plMarcarSucio(); plCapPintar(m);
});
for (const [id, soloZona] of [['pl-cap-todas', false], ['pl-cap-zona', true]]) $(id).addEventListener('click', () => {
  const m = plMesas.find((x) => x.id === plSel); if (!m) return;
  for (const x of plMesas) if (!soloZona || x.zona_id === m.zona_id) x.capacidad = m.capacidad || 0;
  plMarcarSucio(); avisar(soloZona ? 'Capacidad aplicada a las mesas de la zona. Pulsa Guardar.' : 'Capacidad aplicada a todas las mesas. Pulsa Guardar.');
});
const plMedida = (v) => Math.min(800, Math.max(30, Math.round(Number(v)) || 80));
$('pl-ancho').addEventListener('change', () => {
  const m = plMesas.find((x) => x.id === plSel);
  if (!m) return;
  m.ancho_cm = plMedida($('pl-ancho').value);
  plMarcarSucio(); plPintar();
});
$('pl-alto').addEventListener('change', () => {
  const m = plMesas.find((x) => x.id === plSel);
  if (!m) return;
  m.alto_cm = plMedida($('pl-alto').value);
  plMarcarSucio(); plPintar();
});
const plMetros = (v, def) => Math.min(100, Math.max(2, Math.round((Number(v) || def) * 10) / 10));
$('pl-zona-ancho').addEventListener('change', () => {
  if (plZona === null) return;
  plAncho.set(plZona, plMetros($('pl-zona-ancho').value, 10));
  plMarcarSucio(); plRepintar();
});
$('pl-zona-alto').addEventListener('change', () => {
  if (plZona === null) return;
  plAlto.set(plZona, plMetros($('pl-zona-alto').value, 6.3));
  plMarcarSucio(); plRepintar();
});
/** Mesa más grande o más chica: ±10 cm en cada lado. */
for (const [id, paso] of [['pl-mas', 10], ['pl-menos', -10]]) $(id).addEventListener('click', () => {
  const m = plMesas.find((x) => x.id === plSel);
  if (!m) return;
  const [w, h] = medidasMesa(m);
  m.ancho_cm = plMedida(w + paso); if (m.forma === 'rectangular') m.alto_cm = plMedida(h + paso);
  plMarcarSucio(); plRepintar();
});
/** Repinta el editor (completo en «Plano de mesas»; solo el editor en el borrador de una sucursal nueva). */
function plRepintar() { plPintar(); }
$('pl-quitar').addEventListener('click', () => {
  const m = plMesas.find((x) => x.id === plSel);
  if (m) { m.zona_id = null; m.x = null; m.y = null; plSel = null; plMarcarSucio(); plPintar(); }
});
/** Guarda el plano de la sucursal (mesas y zonas). Devuelve true si salió bien. */
async function guardarPlano() {
  $('pl-error').textContent = '';
  try {
    const r = await enviarJson(API + 'admin/plano.php', { accion: 'guardar', sucursal_id: pl.sucursal, mesas: plMesas.map((m) => ({ id: m.id, zona_id: m.zona_id, x: m.x, y: m.y, forma: m.forma, rotacion: m.forma !== 'redonda' ? (m.rotacion || 0) : 0, ancho_cm: m.ancho_cm || null, alto_cm: m.forma === 'rectangular' ? (m.alto_cm || null) : null, capacidad: m.capacidad || 0 })), zonas: pl.zonas.map((z) => ({ id: z.id, poligono: plPoli.get(z.id) || null, ancho_m: plAncho.get(z.id) || 10, alto_m: plAlto.get(z.id) || null })) });
    plMarcarSucio(false);
    plAplicar(r, false);
    avisar('Plano guardado');
    cargarSucursales().catch(() => {});
    return true;
  } catch (err) { $('pl-error').textContent = err.message; return false; }
}
/* Forma irregular de la zona: puntos del contorno que se arrastran; un ＋ entre dos puntos agrega otro */
const PL_RECT = () => [[4, 6], [96, 6], [96, 94], [4, 94]];
/** Medidas de cada lado de la zona (m) según su ancho y alto reales; con 4 puntos se llaman Arriba/Derecha/Abajo/Izquierda. */
function plLados(poli, ax, al) {
  const n = poli.length;
  const cx = poli.reduce((a, p) => a + p[0], 0) / n, cy = poli.reduce((a, p) => a + p[1], 0) / n;
  const lados = poli.map((p, i) => {
    const q = poli[(i + 1) % n];
    const dx = (q[0] - p[0]) * ax / 100, dy = (q[1] - p[1]) * al / 100;
    const mx = (p[0] + q[0]) / 2, my = (p[1] + q[1]) / 2;
    const nombre = Math.abs(dx) >= Math.abs(dy) ? (my < cy ? 'Arriba' : 'Abajo') : (mx < cx ? 'Izquierda' : 'Derecha');
    return { nombre, m: Math.round(Math.hypot(dx, dy) * 10) / 10, mx, my };
  });
  const nombres = lados.map((l) => l.nombre);
  if (n !== 4 || new Set(nombres).size !== 4) lados.forEach((l, i) => { l.nombre = 'Lado ' + (i + 1); });
  let area = 0;
  poli.forEach((p, i) => { const q = poli[(i + 1) % n]; area += (p[0] * ax / 100) * (q[1] * al / 100) - (q[0] * ax / 100) * (p[1] * al / 100); });
  return { lados, area: Math.round(Math.abs(area) / 2) };
}
/** Etiquetas sobre cada lado del plano y tabla de medidas (se recalcula al mover los puntos). */
function plPintarLados() {
  const lienzo = $('pl-lienzo'), caja = $('pl-lados');
  lienzo.querySelectorAll('.plano-medida.lado').forEach((x) => x.remove());
  const poli = plZona === null ? null : plPoli.get(plZona);
  caja.hidden = !poli;
  if (!poli) return;
  const ax = plAncho.get(plZona) || 10, al = plAlto.get(plZona) || Math.round(ax * 6.25) / 10;
  const { lados, area } = plLados(poli, ax, al);
  caja.replaceChildren(el('strong', '', 'Medidas de la zona'));
  for (const l of lados) {
    const t = el('span', 'plano-medida lado', `${l.nombre} ${l.m} m`);
    t.style.left = Math.min(86, Math.max(14, l.mx)) + '%'; t.style.top = Math.min(92, Math.max(8, l.my)) + '%';
    lienzo.append(t);
    const f = el('div', ''); f.append(el('span', '', l.nombre), el('span', '', l.m + ' m')); caja.append(f);
  }
  const fa = el('div', 'pl-area'); fa.append(el('span', '', 'Área aprox.'), el('span', '', '≈ ' + area + ' m²')); caja.append(fa);
}
function plPuntos(lienzo) {
  const poli = plPoli.get(plZona);
  const svgPol = lienzo.querySelector('polygon');
  const redibujarPoligono = () => svgPol && svgPol.setAttribute('points', poli.map((p) => p.join(',')).join(' '));
  poli.forEach((p, i) => {
    const q = poli[(i + 1) % poli.length];
    const medio = el('button', 'plano-medio', '＋');
    medio.type = 'button'; medio.title = 'Agregar un punto aquí';
    medio.style.left = (p[0] + q[0]) / 2 + '%'; medio.style.top = (p[1] + q[1]) / 2 + '%';
    medio.addEventListener('click', () => { poli.splice(i + 1, 0, [Math.round((p[0] + q[0]) * 50) / 100, Math.round((p[1] + q[1]) * 50) / 100]); plPunto = i + 1; plMarcarSucio(); plPintar(); });
    lienzo.append(medio);
  });
  poli.forEach((p, i) => {
    const b = el('button', 'plano-punto' + (i === plPunto ? ' sel' : ''));
    b.type = 'button'; b.setAttribute('aria-label', 'Punto ' + (i + 1));
    b.style.left = p[0] + '%'; b.style.top = p[1] + '%';
    let ini = null;
    b.addEventListener('pointerdown', (ev) => { ev.preventDefault(); b.setPointerCapture(ev.pointerId); ini = { x: ev.clientX, y: ev.clientY, movido: false }; });
    b.addEventListener('pointermove', (ev) => {
      if (!ini) return;
      if (!ini.movido && Math.hypot(ev.clientX - ini.x, ev.clientY - ini.y) < 4) return;
      ini.movido = true;
      const r = lienzo.getBoundingClientRect();
      p[0] = Math.round(Math.min(100, Math.max(0, ((ev.clientX - r.left) / r.width) * 100)) * 100) / 100;
      p[1] = Math.round(Math.min(100, Math.max(0, ((ev.clientY - r.top) / r.height) * 100)) * 100) / 100;
      b.style.left = p[0] + '%'; b.style.top = p[1] + '%';
      redibujarPoligono(); plPintarLados();
    });
    b.addEventListener('pointerup', () => { if (!ini) return; const movido = ini.movido; ini = null; plPunto = i; if (movido) plMarcarSucio(); plPintar(); });
    b.addEventListener('pointercancel', () => { ini = null; });
    lienzo.append(b);
  });
  $('pl-punto-quitar').disabled = plPunto === null || poli.length <= 3;
}
let plFormaAntes = null;   // forma de la zona (y si había cambios) al empezar a darle forma; «Cancelar» vuelve a eso
$('pl-forma-cancelar').addEventListener('click', () => {
  if (plFormaAntes && plFormaAntes.zona === plZona) { plPoli.set(plZona, plFormaAntes.poli); plMarcarSucio(plFormaAntes.sucio); }
  plFormaAntes = null; plForma = false; plPunto = null; plPintar();
});
$('pl-forma-btn').addEventListener('click', () => {
  if (plZona === null) return;
  plFormaAntes = { zona: plZona, poli: plPoli.get(plZona) ? JSON.parse(JSON.stringify(plPoli.get(plZona))) : null, sucio: plSucio };
  if (!plPoli.get(plZona)) { plPoli.set(plZona, PL_RECT()); plMarcarSucio(); }
  plForma = true; plPunto = null; plSel = null; plPintar();
});
$('pl-forma-ok').addEventListener('click', () => { plFormaAntes = null; plForma = false; plPunto = null; plPintar(); avisar('Forma aplicada. Pulsa «Guardar» para conservarla.'); });
$('pl-forma-rect').addEventListener('click', () => { plPoli.set(plZona, null); plForma = false; plPunto = null; plMarcarSucio(); plPintar(); });
$('pl-punto-quitar').addEventListener('click', () => {
  const poli = plPoli.get(plZona);
  if (!poli || plPunto === null || poli.length <= 3) return;
  poli.splice(plPunto, 1); plPunto = null; plMarcarSucio(); plPintar();
});

// El logo lleva a Inicio de ESTA misma sucursal y empresa; ya no saca del portal
document.querySelectorAll('.marca-logo').forEach((a) => a.addEventListener('click', (ev) => { ev.preventDefault(); $('btn-reportes').click(); }));
{
  // El nombre del negocio también lleva a Inicio (la pestaña «Inicio» del menú se quitó: el logo y el nombre la reemplazan)
  const nom = $('menu-negocio');
  if (nom) {
    nom.setAttribute('role', 'link'); nom.tabIndex = 0; nom.title = 'Ir a Inicio: tu resumen y los reportes del negocio';
    nom.addEventListener('click', () => $('btn-reportes').click());
    nom.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); $('btn-reportes').click(); } });
  }
  document.querySelectorAll('.menu-marca .marca-logo').forEach((a) => { a.title = 'Ir a Inicio: tu resumen y los reportes del negocio'; });
}

/* ---- Parrillas de cocina (solo el dueño): puestos con sus reglas y los cocineros que los atienden ---- */
const dlgParrillas = $('dlg-parrillas');
let paEstado = null;           // lo que manda el servidor
let paLista = [];              // parrillas que se están editando
let paBase = null;
const paAbiertas = new Set();  // parrillas expandidas (por defecto todas compactas)
const paSucSel = () => [...document.querySelectorAll('#pa-sucs input[data-sid]')].filter((x) => x.checked).map((x) => Number(x.dataset.sid));
const paSnap = () => JSON.stringify({ a: $('pa-activo').checked, l: paLista, s: paSucSel() });
const paSucio = () => !!paEstado && paBase !== null && paSnap() !== paBase;

function paPintar() {
  const caja = $('pa-lista');
  caja.replaceChildren();
  if (!paLista.length) caja.append(el('p', 'vacio ayuda', 'Aún no hay parrillas. Agrega la primera con «＋ Agregar parrilla».'));
  paLista.forEach((c, n) => {
    const t = el('article', 'cr-carril'); t.dataset.k = c._k;
    const cab = el('div', 'cr-cab');
    const nombre = document.createElement('input');
    nombre.type = 'text'; nombre.maxLength = 40; nombre.value = c.nombre; nombre.placeholder = 'Ej. Parrilla 1'; nombre.setAttribute('aria-label', 'Nombre de la parrilla');
    nombre.addEventListener('input', () => { c.nombre = nombre.value; });
    const color = document.createElement('select'); color.setAttribute('aria-label', 'Color');
    for (const [v, tx] of COLORES_CR) color.append(new Option(tx, v));
    color.value = c.color; color.addEventListener('change', () => { c.color = color.value; });
    const mover = (d) => { const j = n + d; if (j < 0 || j >= paLista.length) return; [paLista[n], paLista[j]] = [paLista[j], paLista[n]]; paPintar(); };
    const sube = el('button', 'btn chico', '↑'); sube.type = 'button'; sube.title = 'Subir'; sube.disabled = n === 0; sube.addEventListener('click', () => mover(-1));
    const baja = el('button', 'btn chico', '↓'); baja.type = 'button'; baja.title = 'Bajar'; baja.disabled = n === paLista.length - 1; baja.addEventListener('click', () => mover(1));
    const borra = el('button', 'btn chico peligro', '🗑'); borra.type = 'button'; borra.title = 'Quitar parrilla';
    borra.addEventListener('click', async () => {
      if (!(await confirmar(`¿Quitar la parrilla “${c.nombre || 'sin nombre'}”? Se aplica al guardar.`, { si: 'Quitar', peligro: true }))) return;
      paLista.splice(n, 1); paPintar(); acActualizar();
    });
    const act = el('label', 'switch cr-activa'); act.title = c.activa ? 'Activa: recibe platillos' : 'Desactivada: se conserva guardada, pero no recibe platillos ni aparece en Cocina';
    const ak = document.createElement('input'); ak.type = 'checkbox'; ak.checked = c.activa; ak.setAttribute('aria-label', 'Parrilla activa');
    ak.addEventListener('change', () => { c.activa = ak.checked; t.classList.toggle('cr-off', !c.activa); act.title = c.activa ? 'Activa: recibe platillos' : 'Desactivada: se conserva guardada, pero no recibe platillos ni aparece en Cocina'; acActualizar(); });
    act.append(ak, el('span', 'slider'));
    t.classList.toggle('cr-off', !c.activa);
    cab.append(el('span', 'cr-num', String(n + 1)), nombre, color, act, sube, baja, borra);
    t.append(cab);

    const poner = (lista, v, si) => { const i = lista.indexOf(v); if (si && i < 0) lista.push(v); if (!si && i >= 0) lista.splice(i, 1); };
    const grupo = (titulo, opciones, marcados, alCambiar, vacio) => {
      const g = el('fieldset', 'cr-grupo');
      g.append(el('legend', '', titulo));
      if (!opciones.length) { g.append(el('p', 'ayuda', vacio)); return g; }
      const fila = el('div', 'lote-lista');
      for (const [v, tx] of opciones) {
        const x = document.createElement('input'); x.type = 'checkbox'; x.checked = marcados.includes(v);
        x.addEventListener('change', () => alCambiar(v, x.checked));
        const l = el('label', 'lote-op'); l.append(x, el('span', '', tx));
        fila.append(l);
      }
      g.append(fila); return g;
    };
    const cuerpo = el('div', 'cr-cuerpo');
    /** Tarjeta de sección (título, subtítulo y, debajo del divisor, la cascada de selección). */
    const tarjeta = (titulo, sub, nodo) => {
      const b = el('div', 'cr-bloque'); const h = el('h4', 'cr-bt', titulo);
      const t = el('span', 'tip', 'i'); t.tabIndex = 0; t.dataset.tip = sub; h.append(t);
      b.append(h, nodo); cuerpo.append(b);
    };
    // Tipo de pedido: todos marcados = «todos los tipos» (lista vacía); lo apagado por el administrador se ve deshabilitado.
    const tiposE = tiposConEstado(paEstado.tipos_habilitados);
    const todosT = c.tipos.length === 0;
    const gT = { id: '*', nombre: 'Todos los tipos de pedido', hijos: tiposE.map(([v, tx, off]) => ({ id: v, nombre: tx.replace(/^[^\p{L}\p{N}]+/u, ''), marcado: !off && (todosT || c.tipos.includes(v)), disabled: !!off, razon: RAZON_OFF })) };
    const aT = arbolSel({ grupos: [gT], alCambiar: () => {
      const libres = gT.hijos.filter((h) => !h.disabled);
      if (!libres.some((h) => h.marcado)) { for (const h of libres) h.marcado = true; aT.refrescar(); }
      c.tipos = libres.every((h) => h.marcado) ? [] : libres.filter((h) => h.marcado).map((h) => h.id);
      acActualizar();
    } });
    tarjeta('Tipo de pedido', 'Para qué pedidos prepara. Con todos marcados, recibe cualquiera.', aT.nodo);

    // Qué prepara: categorías (toda la categoría) con sus platillos. Sin marcar nada = todo el menú.
    const porCat = new Map();
    for (const k of paEstado.categorias) porCat.set(k, []);
    for (const pr of paEstado.productos) { if (!porCat.has(pr.categoria)) porCat.set(pr.categoria, []); porCat.get(pr.categoria).push(pr); }
    if (!porCat.size) tarjeta('Qué prepara', 'Aún no hay categorías ni platillos.', el('span'));
    else {
      const gP = [...porCat].map(([cat, lista]) => ({ id: cat, nombre: cat, propio: true, marcado: c.categorias.includes(cat), hijos: lista.map((pr) => ({ id: String(pr.id), nombre: pr.nombre, marcado: c.productos.includes(pr.id) })) }));
      const aP = arbolSel({ raiz: 'Todo el menú', grupos: gP, porGrupoTxt: 'por categoría', alCambiar: () => {
        c.categorias = gP.filter((g) => g.marcado).map((g) => g.nombre);
        c.productos = gP.filter((g) => !g.marcado).flatMap((g) => g.hijos.filter((h) => h.marcado).map((h) => Number(h.id)));
        acActualizar();
      } });
      tarjeta('Qué prepara', 'Categorías y platillos de esta parrilla. Sin marcar nada, recibe todo el menú.', aP.nodo);
    }

    // Quién la atiende: personal de cocina
    if (!paEstado.usuarios.length) tarjeta('Quién la atiende', 'Elige a quién le aparece esta parrilla.', el('p', 'ayuda', 'Aún no hay usuarios de cocina. Créalos en Usuarios.'));
    else {
      const gU = { id: 'cocina', nombre: 'Cocina', hijos: paEstado.usuarios.map((u) => ({ id: String(u.id), nombre: u.nombre, marcado: c.usuarios.includes(u.id) })) };
      const aU = arbolSel({ raiz: 'Todos los roles', grupos: [gU], alCambiar: () => { c.usuarios = gU.hijos.filter((h) => h.marcado).map((h) => Number(h.id)); acActualizar(); } });
      tarjeta('Quién la atiende', 'Quien tenga marcada esta parrilla puede cambiar a su vista. Sin marcar, nadie.', aU.nodo);
    }

    const abierto = paAbiertas.has(c._k);
    cuerpo.hidden = !abierto;
    const textoResumen = () => {
      const partes = [];
      if (c.tipos.length) partes.push(c.tipos.map((v) => (TIPOS_CR.find((x) => x[0] === v) || [v, v])[1]).join(' + '));
      if (c.categorias.length) partes.push(`${c.categorias.length} categoría${c.categorias.length === 1 ? '' : 's'}`);
      if (c.productos.length) partes.push(`${c.productos.length} platillo${c.productos.length === 1 ? '' : 's'}`);
      if (c.usuarios.length) partes.push(`${c.usuarios.length} cocinero${c.usuarios.length === 1 ? '' : 's'}`);
      return partes.length ? partes.join(' · ') : 'Sin reglas todavía';
    };
    const resumen = el('p', 'cr-resumen ayuda', textoResumen());
    resumen.hidden = abierto;
    const flecha = el('button', 'btn chico cr-flecha', abierto ? '▾' : '▸'); flecha.type = 'button'; flecha.title = 'Compactar o expandir';
    flecha.addEventListener('click', () => {
      const ab = cuerpo.hidden; cuerpo.hidden = !ab; resumen.hidden = ab; resumen.textContent = textoResumen();
      if (ab) paAbiertas.add(c._k); else paAbiertas.delete(c._k);
      flecha.textContent = ab ? '▾' : '▸';
    });
    cab.prepend(flecha);
    t.append(resumen, cuerpo);
    caja.append(t);
  });
  acActualizar();
}

function paCargar(r) {
  paEstado = r;
  $('pa-activo').checked = r.activo; $('pa-apagado').hidden = !!r.activo;
  paLista = r.parrillas.map((x) => ({ id: x.id, _k: 'p' + x.id, nombre: x.nombre, activa: x.activa !== false, ver: x.ver || 'completo', color: x.color, tipos: [...x.tipos], categorias: [...x.categorias], productos: [...x.productos], usuarios: [...x.usuarios] }));
  paPintarSucursales();
  paPintar();
  paBase = paSnap();
  acActualizar();
}
/** Desplegable «Sucursales donde se usan las parrillas» (con «Seleccionar todo»); solo si la empresa tiene 2 o más. */
function paPintarSucursales() {
  const cont = $('pa-sucs');
  const sucs = paEstado.sucursales || [];
  $('pa-sucs-sec').hidden = sucs.length < 2 || !$('pa-activo').checked;
  cont.replaceChildren();
  if (sucs.length < 2) return;
  const activas = paEstado.sucursales_activas;
  const ar = arbolSel({ raiz: 'Toda la empresa', grupos: [{ id: '*', nombre: 'Sucursales', hijos: sucs.map((s) => ({ id: String(s.id), nombre: s.nombre, marcado: activas === null || activas.includes(s.id) })) }], dato: 'sid', abierto: false, alCambiar: () => acActualizar() });
  cont.append(ar.nodo);
}
$('pa-sucs').addEventListener('change', (ev) => {
  if (ev.target.dataset.sid !== undefined && paSucSel().length === 0) { ev.target.checked = true; avisar('Deja al menos una sucursal.', true); }
  acActualizar();
});

$('btn-parrillas').addEventListener('click', async () => {
  $('pa-error').textContent = '';
  let r;
  try { r = await pedir(API + 'admin/parrillas.php'); } catch (err) { avisar(err.message, true); return; }
  paCargar(r);
  abrirPagina(dlgParrillas, 'btn-parrillas');
});
$('pa-agregar').addEventListener('click', () => {
  if (paLista.length >= 12) { $('pa-error').textContent = 'Máximo 12 parrillas.'; return; }
  const k = 'n' + Date.now().toString(36);
  paLista.push({ id: null, _k: k, nombre: `Parrilla ${paLista.length + 1}`, activa: true, ver: 'completo', color: 'azul', tipos: [], categorias: [], productos: [], usuarios: [] });
  paAbiertas.add(k);   // una parrilla nueva se abre para llenarla
  paPintar();
});
$('pa-activo').addEventListener('change', () => { $('pa-sucs-sec').hidden = !$('pa-activo').checked || (paEstado.sucursales || []).length < 2; acActualizar(); });
$('pa-lista').addEventListener('input', () => setTimeout(acActualizar, 0));
$('pa-lista').addEventListener('change', () => setTimeout(acActualizar, 0));

/** Guarda las parrillas. Devuelve true si salió bien. */
async function guardarParrillas() {
  $('pa-error').textContent = '';
  try {
    const r = await enviarJson(API + 'admin/parrillas.php', { accion: 'guardar', activo: $('pa-activo').checked, sucursales: (paEstado.sucursales || []).length < 2 ? undefined : paSucSel(), parrillas: paLista.map(({ _k, ...x }) => x) });
    paCargar(r);
    avisar('Parrillas guardadas');
    return true;
  } catch (err) { $('pa-error').textContent = err.message; avisar(err.message, true); return false; }
}
PAG['dlg-parrillas'] = { sucio: paSucio, guardar: guardarParrillas };


/* ------------------------------------------------------------------ */
/*  Regla general: toda lista de casillas lleva «Seleccionar todo»      */
/* ------------------------------------------------------------------ */
(function () {
  const cajas = (grupo) => [...grupo.children].filter((l) => l.classList.contains('lote-op') && !l.classList.contains('sel-todo')).map((l) => l.querySelector('input[type="checkbox"]')).filter(Boolean);
  const sincronizar = (grupo, x) => {
    const libres = cajas(grupo).filter((c) => !c.disabled);
    x.checked = libres.length > 0 && libres.every((c) => c.checked);
    x.indeterminate = !x.checked && libres.some((c) => c.checked);
  };
  function procesar() {
    const grupos = new Set();
    document.querySelectorAll('label.lote-op').forEach((l) => { if (l.parentElement && l.querySelector('input[type="checkbox"]')) grupos.add(l.parentElement); });
    for (const g of grupos) {
      if (g.dataset.sinSeltodo || g.querySelector(':scope > .sel-todo')) continue;
      // Solo listas de selección (no formularios con varios interruptores sueltos)
      if (!g.classList.contains('lote-lista') && !g.classList.contains('cr-grupo') && !g.dataset.raiz) continue;
      if (cajas(g).length < 2) continue;
      const l = filaRaizSel(g, () => cajas(g), g.dataset.raiz || 'Todos');
      g.prepend(l);
    }
  }
  let pendiente = false;
  new MutationObserver(() => { if (pendiente) return; pendiente = true; requestAnimationFrame(() => { pendiente = false; procesar(); }); }).observe(document.body, { childList: true, subtree: true });
  procesar();
})();


/* ------------------------------------------------------------------ */
/*  Regla general: toda sección con casillas para elegir es un desplegable */
/*  (compacto, con un resumen de lo elegido en el encabezado)           */
/* ------------------------------------------------------------------ */
(function () {
  const abiertos = new Set();   // secciones que el usuario dejó abiertas (se recuerdan aunque la lista se repinte)
  const nombreDe = (cb) => {
    if (cb.dataset.nombre) return cb.dataset.nombre;
    const l = cb.closest('label');
    if (l) return l.textContent.trim();
    const sm = cb.closest('summary');
    return sm ? (sm.querySelector('span') || sm).textContent.trim() : '';
  };
  function resumenDe(cuerpo, vacio) {
    const todas = [...cuerpo.querySelectorAll('input[type="checkbox"]')].filter((c) => !c.closest('.sel-todo') && (c.dataset.grupo === undefined || (c.dataset.nombre && c.closest('.as-raiz'))));
    const raizAmb = todas.find((c) => c.dataset.grupo !== undefined);   // «Toda la empresa» como destino: si está completa, basta su nombre
    if (raizAmb && raizAmb.checked && !raizAmb.indeterminate) return raizAmb.dataset.nombre;
    const marcadas = todas.filter((c) => c.checked).filter((c) => {
      const d = c.closest('details.cr-platillos');   // si la categoría completa está marcada, sus platillos no se cuentan aparte
      const cat = d && d.querySelector(':scope > summary > input[type="checkbox"]');
      return !(cat && cat !== c && cat.checked);
    });
    if (!marcadas.length) return vacio;
    const nombres = marcadas.map(nombreDe).filter(Boolean);
    return nombres.length <= 3 ? nombres.join(', ') : `${nombres.length} seleccionados`;
  }
  function convertir(origen) {
    const esFs = origen.tagName === 'FIELDSET';
    const leg = esFs ? origen.querySelector(':scope > legend') : null;
    const titulo = (leg ? leg.textContent : origen.dataset.desplegable || '').trim();
    const art = origen.closest('[data-k]');
    const clave = (art ? art.dataset.k : origen.id || '') + '|' + titulo;
    const vacio = origen.dataset.vacio || 'Ninguno';
    const d = document.createElement('details');
    d.className = 'desplegable'; d.dataset.d = '1';
    const sm = document.createElement('summary');
    const t = el('span', 'desp-titulo', titulo);
    const r = el('span', 'desp-resumen ayuda', '');
    const ayudaTip = origen.dataset.tip;
    if (ayudaTip) { const i = el('span', 'tip', 'i'); i.tabIndex = 0; i.dataset.tip = ayudaTip; sm.append(t, i, r); } else sm.append(t, r);
    let cuerpo;
    if (esFs) {
      cuerpo = el('div', 'desp-cuerpo');
      for (const h of [...origen.children]) if (h !== leg) cuerpo.append(h);
      origen.replaceWith(d);
    } else {
      cuerpo = origen; delete cuerpo.dataset.desplegable;
      origen.replaceWith(d);
    }
    cuerpo.dataset.d = '1';
    d.append(sm, cuerpo);
    d.open = abiertos.has(clave);
    d.addEventListener('toggle', () => { if (d.open) abiertos.add(clave); else abiertos.delete(clave); });
    const act = () => { r.textContent = resumenDe(cuerpo, vacio); };
    d.addEventListener('change', act); d._act = act;
    new MutationObserver(act).observe(cuerpo, { childList: true, subtree: true });
    act();
  }
  function procesar() {
    document.querySelectorAll('fieldset.cr-grupo:not([data-d]), [data-desplegable]:not([data-d])').forEach(convertir);
  }
  let pendiente = false;
  new MutationObserver(() => { if (pendiente) return; pendiente = true; requestAnimationFrame(() => { pendiente = false; procesar(); }); }).observe(document.body, { childList: true, subtree: true });
  procesar();
  // Casillas marcadas desde el código (al cargar o cambiar de empresa/sucursal) no avisan: se refresca el resumen cada poco
  setInterval(() => { document.querySelectorAll('details.desplegable').forEach((d) => { if (d._act && d.offsetParent !== null) d._act(); }); }, 700);
})();



/* ------------------------------------------------------------------ */
/*  Detalles de facturación: datos fiscales de la empresa              */
/* ------------------------------------------------------------------ */
const FA_CAMPOS = ['razon', 'rfc', 'cp', 'regimen', 'direccion', 'telefono', 'correo', 'enlace'];
let faBase = null, faPuede = true;
const faLeer = () => ({ ...Object.fromEntries(FA_CAMPOS.map((k) => [k, $('fa-' + k).value.trim()])), activo: $('fa-activo').checked });
const faSnap = () => JSON.stringify(faLeer());
function faQr() {
  const url = $('fa-enlace').value.trim(), fila = $('fa-qr-fila');
  const ok = /^https?:\/\/\S+\.\S{2,}$/i.test(url) && $('fa-activo').checked;
  fila.hidden = !ok;
  if (!ok) return;
  try { const q = qrcode(0, 'M'); q.addData(url); q.make(); $('fa-qr').innerHTML = q.createSvgTag({ cellSize: 4, margin: 2, scalable: true }); } catch { fila.hidden = true; }
}
/** Apagada, la facturación para clientes deja el enlace visible pero deshabilitado. */
function faInterruptor() { $('fa-enlace').disabled = !faPuede || !$('fa-activo').checked; faQr(); }
async function faCargar() {
  const r = await pedir(API + 'admin/facturacion-cfg.php');
  faPuede = r.puede_editar;
  for (const k of FA_CAMPOS) { $('fa-' + k).value = r.facturacion[k] || ''; $('fa-' + k).disabled = !faPuede; }
  $('fa-activo').checked = !!r.facturacion.activo; $('fa-activo').disabled = !faPuede;
  $('fa-aviso').hidden = faPuede; $('fa-aviso').textContent = 'Solo el dueño puede cambiar estos datos.';
  faBase = faSnap(); faInterruptor();
}
async function guardarFactura() {
  $('fa-error').textContent = '';
  if (!faPuede) return true;
  try { await enviarJson(API + 'admin/facturacion-cfg.php', { facturacion: faLeer() }); await faCargar(); return true; }
  catch (err) { $('fa-error').textContent = err.message; return false; }
}
const faSucio = () => faBase !== null && faPuede && faSnap() !== faBase;
const apSucio = () => !esGerente && !!apDatos && JSON.stringify(apColores) !== JSON.stringify(apDatos.colores);
/** Un solo «Guardar» para toda la página de Ajustes de empresa: guarda lo que haya cambiado en cada tarjeta. */
async function guardarEmpresa() {
  let ok = true;
  if (faSucio()) ok = (await guardarFactura()) && ok;
  if (apSucio()) ok = (await guardarApariencia()) && ok;
  if (ok) avisar('Ajustes de empresa guardados');
  acActualizar();
  return ok;
}
PAG['dlg-empresa-ajustes'] = { sucio: () => faSucio() || apSucio(), bloqueado: () => !esGerente && apMalo(), guardar: guardarEmpresa, extra: { texto: 'Restablecer colores', fn: restablecerApariencia } };
for (const k of FA_CAMPOS) $('fa-' + k).addEventListener('input', () => { if (k === 'rfc') $('fa-rfc').value = $('fa-rfc').value.toUpperCase(); if (k === 'enlace') faQr(); $('fa-error').textContent = ''; acActualizar(); });
$('fa-activo').addEventListener('change', () => { faInterruptor(); $('fa-error').textContent = ''; acActualizar(); });
$('btn-empresa-ajustes').addEventListener('click', async () => {
  $('fa-error').textContent = ''; $('ap-error').textContent = '';
  try { await faCargar(); if (!esGerente) await apCargar(); } catch (err) { avisar(err.message, true); return; }
  abrirPagina(dlgApariencia, 'btn-empresa-ajustes');
});
$('em-cerrar').addEventListener('click', () => dlgApariencia.close());


/* ------------------------------------------------------------------ */
/*  Reporte de descuentos, cortesías y cancelaciones (bitácora)        */
/* ------------------------------------------------------------------ */
const dlgControl = $('dlg-control');
const CC_TIPOS = { descuento: 'Descuento', cortesia: 'Cortesía', descuento_quitado: 'Descuento quitado', cancel_pedido: 'Pedido cancelado', cancel_platillo: 'Platillo quitado' };
function ccRango(r) {
  const hoy = new Date(); let a = new Date(hoy), b = new Date(hoy);
  if (r === 'ayer') { a.setDate(a.getDate() - 1); b = new Date(a); }
  else if (r === '7') a.setDate(a.getDate() - 6);
  else if (r === '30') a.setDate(a.getDate() - 29);
  else if (r === 'mes') a = new Date(hoy.getFullYear(), hoy.getMonth(), 1);
  $('ctr-desde').value = isoLocal(a); $('ctr-hasta').value = isoLocal(b);
}
let ccCarga = 0;
async function ccCargar() {
  $('ctr-error').textContent = '';
  const mia = ++ccCarga;
  const q = new URLSearchParams({ desde: $('ctr-desde').value, hasta: $('ctr-hasta').value, sucursal: $('ctr-sucursal').value || '0' });
  let r;
  try { r = await pedir(API + 'admin/control-reporte.php?' + q); } catch (err) { $('ctr-error').textContent = err.message; return; }
  if (mia !== ccCarga) return;
  $('ctr-suc-fila').hidden = !r.puede_elegir;
  const sel = $('ctr-sucursal');
  if (sel.options.length !== r.sucursales.length + 1) {
    sel.replaceChildren(new Option('Todas', '0'), ...r.sucursales.map((s) => new Option(s.nombre, String(s.id))));
  }
  sel.value = String(r.sucursal || 0);
  const res = $('ctr-resumen'); res.replaceChildren();
  if (!r.activo) res.append(el('p', 'ayuda', 'El control está apagado: no se están registrando descuentos ni cancelaciones nuevas.'));
  for (const k of Object.keys(CC_TIPOS)) {
    const x = r.resumen.find((y) => y.tipo === k); if (!x) continue;
    const t = el('div', 'ctr-tile');
    t.append(el('span', 'ayuda', CC_TIPOS[k]), el('strong', '', `${x.veces} · ${dinero.format(Number(x.monto))}`));
    res.append(t);
  }
  const cont = $('ctr-tabla'); cont.replaceChildren();
  if (!r.filas.length) { cont.append(el('p', 'vacio', 'No hay movimientos en este periodo.')); return; }
  const tb = el('table', 'ctr'); const cab = el('tr');
  for (const h of ['Fecha', 'Tipo', 'Pedido', 'Detalle', 'Monto', 'Motivo', 'Lo pidió', 'Lo autorizó', ...(r.sucursales.length > 1 && !r.sucursal ? ['Sucursal'] : [])]) cab.append(el('th', '', h));
  tb.append(cab);
  for (const f of r.filas) {
    const tr = el('tr');
    const motivo = f.motivo_txt + (f.nota ? ' — ' + f.nota : '');
    const cel = [f.cuando, CC_TIPOS[f.tipo] || f.tipo, '#' + String(f.turno ?? f.orden_id).slice(-3), f.detalle || '', dinero.format(Number(f.monto)), motivo, f.pidio || '—', `${f.autorizo || '—'} (${ROL_TEXTO[f.rol] || f.rol})`, ...(r.sucursales.length > 1 && !r.sucursal ? [f.sucursal || ''] : [])];
    for (const c of cel) tr.append(el('td', '', c));
    tb.append(tr);
  }
  const caja = el('div', 'ctr-scroll'); caja.append(tb); cont.append(caja);
}
$('btn-control').addEventListener('click', () => {
  if (!$('ctr-desde').value) ccRango('7');
  abrirPagina(dlgControl, 'btn-control');
  ccCargar();
});
$('ctr-cerrar').addEventListener('click', () => dlgControl.close());
document.querySelectorAll('[data-cc-rango]').forEach((b) => b.addEventListener('click', () => { ccRango(b.dataset.ccRango); ccCargar(); }));
['ctr-desde', 'ctr-hasta', 'ctr-sucursal'].forEach((id) => $(id).addEventListener('change', ccCargar));


/* ------------------------------------------------------------------ */
/*  Promociones automáticas (2x1, 3x2, % en ciertos platillos)         */
/* ------------------------------------------------------------------ */
const dlgPromos = $('dlg-promos');
const PROMO_DIAS = [[1, 'Lun'], [2, 'Mar'], [3, 'Mié'], [4, 'Jue'], [5, 'Vie'], [6, 'Sáb'], [0, 'Dom']];
const PROMO_MODS = [['aqui', 'Comer aquí'], ['llevar', 'Para llevar'], ['recoger', 'Recoger'], ['domicilio', 'A domicilio']];
let promoDatos = null, promoTarjetas = [], promoBorrados = [], promoBase = null;
const promoPendSuc = new Map();   // el gerente enciende o pausa una promoción en su sucursal: queda pendiente hasta «Guardar»

/** Desplegable de casillas con «Seleccionar todo» y resumen. `vacio` es lo que significa no marcar nada ('Todas', 'Elige…'). */
/**
 * Lista «padre e hijos»: una casilla general («Todas las sucursales») que se expande y muestra sus opciones con casilla.
 * hijos = [{ valor, nombre, marcado, extra?: Node[] }]. Devuelve { el, checks:[{valor,input}], resumen() }.
 * La casilla general marca o desmarca todo y queda a medias si solo hay algunas.
 */
function listaPadre(titulo, hijos, cambio, opts = {}) {
  const d = el('details', 'desplegable lista-padre');
  const sm = el('summary'); const padre = document.createElement('input'); padre.type = 'checkbox'; padre.className = 'lp-padre';
  const tt = el('span', 'desp-titulo', titulo); const rs = el('span', 'desp-resumen ayuda');
  padre.addEventListener('click', (ev) => ev.stopPropagation());   // marcar no abre ni cierra la lista
  sm.append(padre, tt, rs); d.append(sm);
  const cuerpo = el('div', 'desp-cuerpo lp-hijos');
  const checks = hijos.map((h) => {
    const f = el('label', 'cb-fila lp-fila'); const i = document.createElement('input'); i.type = 'checkbox'; i.checked = !!h.marcado;
    f.append(i, el('span', 'lp-nombre', h.nombre), ...(h.extra || [])); cuerpo.append(f);
    return { valor: h.valor, input: i };
  });
  d.append(cuerpo);
  const resumen = () => {
    const n = checks.filter((x) => x.input.checked).length;
    padre.checked = checks.length > 0 && n === checks.length; padre.indeterminate = n > 0 && n < checks.length;
    rs.textContent = (opts.resumen ? opts.resumen(n, checks) : null) ?? (n === 0 ? (opts.vacio || 'Ninguno') : n === checks.length ? `${n} de ${n}` : n === 1 ? checks.find((x) => x.input.checked).input.parentNode.querySelector('.lp-nombre').textContent : `${n} de ${checks.length}`);
  };
  padre.addEventListener('change', () => { for (const x of checks) x.input.checked = padre.checked; resumen(); cambio(); });
  cuerpo.addEventListener('change', () => { resumen(); cambio(); });
  cuerpo.addEventListener('input', () => { resumen(); });
  resumen();
  return { el: d, checks, resumen, padre };
}

/** Sucursales que vienen marcadas al crear algo nuevo: si solo hay una, esa; si hay varias, la principal. */
function sucursalesPorDefecto(lista) {
  if (lista.length === 1) return [lista[0].id];
  const p = lista.find((s) => s.principal);
  return p ? [p.id] : [];
}

function promoLista(titulo, opciones, marcadas, vacio, cambio) {
  // «Todas / Todos» sin nada marcado significa «sin restricción»: se muestra todo marcado y, si queda todo marcado, se guarda vacío
  const vacioEsTodo = /^Tod[oa]s$/.test(vacio);
  const todas = vacioEsTodo && marcadas.length === 0;
  const etiqueta = vacioEsTodo ? (titulo === 'Sucursales' ? 'Todas las sucursales' : titulo === 'Tipos de pedido' ? 'Todos los tipos de pedido' : titulo) : titulo;
  const lp = listaPadre(etiqueta, opciones.map(([v, nom]) => ({ valor: v, nombre: nom, marcado: todas || marcadas.includes(v) })), cambio, {
    vacio, resumen: (n, cs) => (n === cs.length && vacioEsTodo ? (titulo === 'Tipos de pedido' ? 'todos' : 'todas') : n === 0 && vacioEsTodo ? 'ninguna marcada = sin restricción' : null),
  });
  if (!opciones.length) lp.el.querySelector('.desp-cuerpo').append(el('p', 'ayuda', vacio));
  const conv = (x) => (opciones.length && typeof opciones[0][0] === 'number' ? Number(x) : x);
  return { el: lp.el, leer: () => {
    const sel = lp.checks.filter((x) => x.input.checked).map((x) => conv(x.valor));
    return vacioEsTodo && sel.length === lp.checks.length ? [] : sel;
  } };
}

const PROMO_TIPOS = [
  ['nxm', 'Llevas N, pagas M (2x1, 3x2…)'], ['pct', 'Porcentaje de descuento'], ['fijo', 'Precio fijo por pieza'], ['paquete', 'Paquete por precio (3 por $40)'],
  ['pesos', 'Descuento en pesos por pieza'], ['nesima', 'N-ésima pieza con descuento'], ['monto', 'Descuento por monto del pedido'], ['regalo', 'Producto de regalo por monto'],
];
const PROMO_TIPO_CORTO = { nxm: 'Llevas N, pagas M', pct: '% de descuento', fijo: 'Precio fijo', paquete: 'Paquete', pesos: '$ de descuento', nesima: 'N-ésima pieza', monto: 'Por monto', regalo: 'Regalo' };

function promoTarjeta(p) {
  const cambio = () => { resumen(); acActualizar(); };
  // Editor de la derecha (d) y su entrada en la lista lateral (item)
  const d = el('div', 'promo-editor');
  const item = el('button', 'promo-item'); item.type = 'button'; const tt = el('span', 'promo-item-nombre'); const rs = el('span', 'promo-item-sub'); item.append(tt, rs);
  const cuerpo = el('div', 'promo-cuerpo');
  const tip = (txt) => { const i = el('span', 'tip', 'i'); i.tabIndex = 0; i.dataset.tip = txt; return i; };
  const campo = (txt, nodo, ayuda) => { const l = el('label', 'promo-campo'); const t = el('span', 'fa-et', txt); if (ayuda) t.append(tip(ayuda)); l.append(t, nodo); return l; };
  const nombre = document.createElement('input'); nombre.type = 'text'; nombre.maxLength = 60; nombre.value = p.nombre || ''; nombre.placeholder = 'Ej. 2x1 en tacos';
  const tipo = document.createElement('select'); for (const [v, t] of PROMO_TIPOS) { const o = el('option', '', t); o.value = v; tipo.append(o); } tipo.value = p.tipo || 'nxm';
  const num = (v, min, max, step = '1') => { const i = document.createElement('input'); i.type = 'number'; i.min = min; i.max = max; i.step = step; i.value = v; i.inputMode = 'decimal'; return i; };
  const n = num(p.n ?? 2, 2, 9), m = num(p.m ?? 1, 1, 8), pct = num(p.pct || '', 1, 100, '0.01');
  const valor = num(p.valor || '', 0.01, 100000, '0.01'), minimo = num(p.minimo || '', 0.01, 1000000, '0.01');
  const selOpc = (pares, v) => { const s = document.createElement('select'); for (const [a, b] of pares) { const o = el('option', '', b); o.value = a; s.append(o); } s.value = v; return s; };
  const modoN = selOpc([['solo', 'Solo la pieza N de cada grupo'], ['enadelante', 'De la pieza N en adelante']], p.modo === 'enadelante' ? 'enadelante' : 'solo');
  const modoM = selOpc([['pct', 'Porcentaje (%)'], ['pesos', 'Pesos ($)']], p.modo === 'pesos' ? 'pesos' : 'pct');
  // Cada campo se muestra solo en los tipos donde sirve; su etiqueta cambia según el tipo
  const fN = campo('', n), fM = campo('Pagas (M)', m, 'Cuántas paga. En 2x1 es 1; en 3x2 es 2. Salen gratis las más baratas.'), fP = campo('Porcentaje (%)', pct);
  const fV = campo('', valor), fMin = campo('Monto mínimo del pedido ($)', minimo), fMN = campo('Aplica a', modoN, 'Solo la pieza N de cada grupo (la 3.ª, la 6.ª…) o de la pieza N en adelante.'), fMM = campo('Descuento en', modoM);
  const eti = (f, txt, ayuda) => { const t = f.querySelector('.fa-et'); t.textContent = txt; if (ayuda) t.append(tip(ayuda)); };
  const regla = el('div', 'promo-regla'); regla.append(fN, fM, fMin, fMM, fP, fV, fMN);
  const verCampos = () => {
    const t = tipo.value, mm = modoM.value;
    fN.hidden = !['nxm', 'paquete', 'nesima'].includes(t); fM.hidden = t !== 'nxm';
    fMM.hidden = t !== 'monto'; fP.hidden = !(t === 'pct' || t === 'nesima' || (t === 'monto' && mm === 'pct'));
    fV.hidden = !(['fijo', 'pesos', 'paquete'].includes(t) || (t === 'monto' && mm === 'pesos')); fMin.hidden = !(t === 'monto' || t === 'regalo'); fMN.hidden = t !== 'nesima';
    if (t === 'nxm') eti(fN, 'Llevas (N)', 'Cuántas piezas lleva el cliente. En 2x1 es 2; en 3x2 es 3.');
    if (t === 'paquete') eti(fN, 'Piezas del paquete', 'Cuántas piezas entran en el paquete. Se arman grupos con las más caras primero.');
    if (t === 'nesima') eti(fN, 'Pieza con descuento', 'Si pones 3, la tercera pieza lleva el descuento (ej. el tercer taco al 25 %).');
    if (t === 'fijo') eti(fV, 'Precio por pieza ($)', 'Cada pieza elegida cuesta esto (con sus extras incluidos). Si hay otra promoción de precio fijo, gana la que más le ahorre al cliente: así haces «$14 diario y $10 los lunes».');
    if (t === 'pesos') eti(fV, 'Descuento por pieza ($)', 'Pesos que se descuentan a cada pieza elegida.');
    if (t === 'paquete') eti(fV, 'Precio del paquete ($)', 'Lo que paga el cliente por cada grupo completo de piezas.');
    if (t === 'monto') eti(fV, 'Descuento ($)', 'Pesos que se descuentan al pedido cuando llega al monto mínimo.');
    if (t === 'monto') eti(fMin, 'Monto mínimo del pedido ($)', 'Se cuenta lo que entra en la promoción; si no eliges nada en «Qué entra», cuenta todo el pedido.');
    if (t === 'regalo') eti(fMin, 'Monto mínimo del pedido ($)', 'Con este monto en el resto del pedido, la pieza más barata de «Qué entra» sale gratis. El cliente o el mesero la agrega al pedido.');
  };
  // «Qué entra»: el mismo árbol de los conjuntos (categoría completa o platillos sueltos, con modificadores específicos; los marcados por defecto quedan fijos)
  const arbol = cnArbol(promoDatos.categorias, promoDatos.productos, p.categorias || [], p.productos || [], p.modificadores || {}, cambio);
  // Conjuntos: un desplegable con «Seleccionar todo» (colapsado, con resumen)
  const conjOps = (promoDatos.conjuntos || []).map((x) => [x.id, x.nombre]);
  const conj = promoLista('Conjuntos', conjOps, p.conjuntos || [], conjOps.length ? 'Ninguno' : 'Aún no hay conjuntos (menú Conjuntos)', cambio);
  // Días: botones Lun–Dom (sin ninguno marcado = todos los días; por eso al abrir una promoción de todos los días se ven los siete encendidos)
  const diasSel = new Set((p.dias || []).length ? p.dias : PROMO_DIAS.map(([v]) => v));
  const dias = el('div', 'promo-dias'); const diaBtns = [];
  const pintaDias = () => { for (const [v, b] of diaBtns) { b.classList.toggle('on', diasSel.has(v)); b.setAttribute('aria-pressed', diasSel.has(v) ? 'true' : 'false'); } todosD.classList.toggle('on', diasSel.size === 7); };
  for (const [v, nom] of PROMO_DIAS) { const b = el('button', 'promo-dia', nom); b.type = 'button'; b.addEventListener('click', () => { if (diasSel.has(v)) diasSel.delete(v); else diasSel.add(v); pintaDias(); cambio(); }); diaBtns.push([v, b]); dias.append(b); }
  const todosD = el('button', 'promo-dia', 'Todos'); todosD.type = 'button';
  todosD.addEventListener('click', () => { if (diasSel.size === 7) diasSel.clear(); else for (const [v] of PROMO_DIAS) diasSel.add(v); pintaDias(); cambio(); });
  dias.append(todosD);
  dias.leer = () => (diasSel.size === 7 ? [] : PROMO_DIAS.map(([v]) => v).filter((v) => diasSel.has(v)));
  dias.el = dias;
  const textoDias = () => { const l = dias.leer(); return !l.length ? 'todos los días' : l.length <= 3 ? PROMO_DIAS.filter(([v]) => l.includes(v)).map(([, n]) => n).join(', ') : l.length + ' días'; };
  const ini = document.createElement('input'); ini.type = 'time'; ini.value = p.hora_ini || ''; const fin = document.createElement('input'); fin.type = 'time'; fin.value = p.hora_fin || '';
  const horario = el('div', 'cj-com-campos'); horario.append(campo('Desde', ini, 'Déjalo vacío (las dos horas) para que valga todo el día. Si la hora final es menor, cruza la medianoche.'), campo('Hasta', fin));
  const sucs = promoLista('Sucursales', promoDatos.sucursales.map((s) => [s.id, s.nombre]), p.id ? (p.sucursales || []) : sucursalesPorDefecto(promoDatos.sucursales), 'Todas', cambio);
  const mods = promoLista('Tipos de pedido', PROMO_MODS, p.modalidades || [], 'Todos', cambio);
  const prio = num(p.prioridad || 0, -100, 100);
  // Ajustes por sucursal: pausarla ahí o cambiar su valor (vacío = el general). El gerente solo pausa/reactiva la suya, al momento.
  const dueno = promoDatos.alcance === null || promoDatos.alcance === undefined;
  const sucsVer = promoDatos.sucursales.filter((s) => dueno || s.id === promoDatos.alcance);
  const ajSuc = [];
  const dsuc = el('details', 'desplegable'); const smS = el('summary'); const rsS = el('span', 'desp-resumen ayuda');
  const tS = el('span', 'desp-titulo', 'Ajustes por sucursal'); tS.append(tip('Cada sucursal puede pausar esta promoción o tener su propio valor. Lo que dejes vacío usa el valor general.'));
  smS.append(tS, rsS); dsuc.append(smS);
  const cuS = el('div', 'desp-cuerpo');
  for (const s of sucsVer) {
    const a = (p.por_sucursal || {})[s.id] || {};
    const fila = el('div', 'cb-fila cb-suc' + (dueno ? '' : ' ps-gerente'));
    const on = document.createElement('input'); on.type = 'checkbox'; on.checked = a.activa !== false;
    const sw = el('label', 'switch'); sw.append(on, el('span', 'slider'), el('span', '', s.nombre + ' · activa'));
    const vN = num(a.n ?? '', 2, 9), vM = num(a.m ?? '', 1, 8), vP = num(a.pct ?? '', 1, 100, '0.01'), vV = num(a.valor ?? '', 0.01, 100000, '0.01');
    vN.placeholder = 'N'; vM.placeholder = 'M'; vP.placeholder = '% propio'; vV.placeholder = '$ propio';
    vN.title = 'Piezas en esta sucursal (vacío = el general)'; vM.title = 'Pagas M en esta sucursal (vacío = el general)'; vP.title = 'Porcentaje en esta sucursal (vacío = el general)'; vV.title = 'Monto en pesos en esta sucursal (vacío = el general)';
    const valores = el('span', 'cb-activa'); valores.append(vN, vM, vP, vV);
    fila.append(sw); if (dueno) fila.append(valores); cuS.append(fila);
    ajSuc.push({ id: s.id, on, vN, vM, vP, vV });
    if (!dueno) {
      const original = on.checked;
      on.addEventListener('change', () => {
        if (!p.id) return;
        const k = p.id + ':' + s.id;
        if (on.checked === original) promoPendSuc.delete(k); else promoPendSuc.set(k, { promo_id: p.id, sucursal_id: s.id, activa: on.checked });
        acActualizar();
      });
    }
  }
  dsuc.append(cuS);
  const verValores = () => {
    const t = tipo.value, mm = modoM.value;
    for (const x of ajSuc) {
      x.vN.hidden = !['nxm', 'paquete', 'nesima'].includes(t); x.vM.hidden = t !== 'nxm';
      x.vP.hidden = !(t === 'pct' || t === 'nesima' || (t === 'monto' && mm === 'pct'));
      x.vV.hidden = !(['fijo', 'pesos', 'paquete'].includes(t) || (t === 'monto' && mm === 'pesos'));
    }
    const pausadas = ajSuc.filter((x) => !x.on.checked).length; rsS.textContent = pausadas ? `${pausadas} pausada${pausadas > 1 ? 's' : ''}` : 'Igual en todas';
  };
  for (const x of ajSuc) for (const q of [x.on, x.vN, x.vM, x.vP, x.vV]) { q.addEventListener('input', () => { verValores(); cambio(); }); q.addEventListener('change', () => { verValores(); cambio(); }); }
  const activa = document.createElement('input'); activa.type = 'checkbox'; activa.checked = p.activa !== false;
  const sw = el('label', 'switch'); sw.append(activa, el('span', 'slider'), el('span', '', 'Promoción activa'));
  const exclusiva = document.createElement('input'); exclusiva.type = 'checkbox'; exclusiva.checked = !!p.exclusiva;
  const swEx = el('label', 'switch'); const txEx = el('span', '', 'Exclusiva '); txEx.append(tip('Una promoción exclusiva nunca se combina con otras en el mismo pedido: se aplica ella sola o las demás, lo que más le ahorre al cliente.')); swEx.append(exclusiva, el('span', 'slider'), txEx);
  const borrar = el('button', 'btn peligro chico', 'Eliminar promoción'); borrar.type = 'button';
  const blq = (titulo, ...hijos) => { const c = el('div', 'promo-blq'); c.append(el('p', 'promo-sec', titulo), ...hijos); return c; };
  const par = (...hijos) => { const g = el('div', 'promo-par'); g.append(...hijos); return g; };
  // «Qué entra»: dos desplegables colapsados, Conjuntos y Categorías y platillos (el árbol: categoría → platillo → modificadores)
  const quienD = el('details', 'desplegable promo-entra'); const qs = el('summary'); const qt = el('span', 'desp-titulo', 'Categorías y platillos'); const qr = el('span', 'desp-resumen ayuda');
  qs.append(qt, qr); quienD.append(qs);
  const qc = el('div', 'desp-cuerpo'); qc.append(arbol.el); quienD.append(qc);
  const resEntra = () => {
    const v = arbol.leer(), nc = v.categorias.length, np = v.productos.length;
    const partes = [nc ? `${nc} categoría${nc === 1 ? '' : 's'}` : '', np ? `${np} platillo${np === 1 ? '' : 's'}` : ''].filter(Boolean);
    qr.textContent = partes.length ? partes.join(' · ') : 'Ninguno';
  };
  const pie = el('div', 'promo-pie'); pie.append(borrar, el('span', 'promo-sp'), swEx, campo('Prioridad', prio, 'Si dos promociones aplican a lo mismo gana la que más le ahorra al cliente; con el mismo ahorro, la de mayor prioridad.'), sw);
  cuerpo.append(blq('Regla', par(campo('Nombre', nombre, 'Es el nombre que verán el cliente, la caja y el ticket.'), campo('Tipo', tipo)), regla), blq('Qué entra', par(conj.el, quienD)), blq('Cuándo', dias, horario), blq('Dónde', par(sucs.el, mods.el), dsuc), pie);
  d.append(cuerpo);
  const resumen = () => {
    const t = tipo.value; const v = (x) => x.value || 0;
    tt.textContent = nombre.value.trim() || 'Nueva promoción';
    rs.textContent = `${PROMO_TIPO_CORTO[t] || ''} · ${textoDias()}${ini.value && fin.value ? ` ${ini.value}–${fin.value}` : ''}${activa.checked ? '' : ' · en pausa'}`;
    verCampos(); verValores(); resEntra();
    item.classList.toggle('promo-pausa', !activa.checked);
  };
  for (const x of [nombre, tipo, n, m, pct, valor, minimo, modoN, modoM, ini, fin, prio, activa, exclusiva]) { x.addEventListener('input', cambio); x.addEventListener('change', cambio); }
  const t = {
    id: p.id || null, el: d, item,
    leer: () => ({ id: t.id, nombre: nombre.value.trim(), tipo: tipo.value, n: Number(n.value), m: Number(m.value), pct: Number(pct.value), valor: Number(valor.value), minimo: Number(minimo.value), modo: tipo.value === 'nesima' ? modoN.value : modoM.value,
      ...arbol.leer(), conjuntos: conj.leer(), dias: dias.leer(), hora_ini: ini.value, hora_fin: fin.value, sucursales: sucs.leer(), modalidades: mods.leer(), prioridad: Number(prio.value) || 0, activa: activa.checked, exclusiva: exclusiva.checked,
      por_sucursal: dueno ? Object.fromEntries(ajSuc.map((x) => [x.id, { activa: x.on.checked ? null : false, n: x.vN.value === '' ? null : Number(x.vN.value), m: x.vM.value === '' ? null : Number(x.vM.value), pct: x.vP.value === '' ? null : Number(x.vP.value), valor: x.vV.value === '' ? null : Number(x.vV.value) }])) : undefined }),
  };
  borrar.addEventListener('click', async () => {
    if (!(await confirmar(`¿Eliminar la promoción «${nombre.value.trim() || 'sin nombre'}»? Los pedidos ya hechos conservan su descuento.`, { si: 'Eliminar', peligro: true }))) return;
    if (t.id) promoBorrados.push(t.id);
    promoTarjetas = promoTarjetas.filter((x) => x !== t); d.remove(); item.remove(); promoSelec(promoTarjetas[0] || null); acActualizar();
  });
  item.addEventListener('click', () => promoSelec(t));
  pintaDias(); resumen();
  return t;
}
const promoSnap = () => JSON.stringify({ a: $('promo-activo').checked, p: promoTarjetas.map((t) => t.leer()), b: promoBorrados });
const promoSucio = () => promoPendSuc.size > 0 || (promoBase !== null && promoSnap() !== promoBase);
const promoBtnNueva = $('promo-nueva');
let promoUI = null, promoActual = null;
function promoSelec(t) {
  promoActual = t;
  for (const x of promoTarjetas) { x.el.hidden = x !== t; x.item.classList.toggle('sel', x === t); }
}
function promoPintar() {
  const previo = promoActual ? promoActual.id : null;
  const cont = $('promo-lista'); cont.replaceChildren(); promoTarjetas = []; promoBorrados = []; promoActual = null; cont.className = 'promo-maestro';
  $('promo-activo').checked = promoDatos.activo;
  // Barra lateral (＋ Nueva y la lista de promociones) y, a la derecha, el editor de la elegida
  const lat = el('div', 'promo-lateral'), lista = el('div', 'promo-items'), panel = el('div', 'promo-panel');
  lat.append(promoBtnNueva, lista); cont.append(lat, panel); promoUI = { lista, panel };
  for (const p of promoDatos.promos) { const t = promoTarjeta(p); promoTarjetas.push(t); lista.append(t.item); panel.append(t.el); }
  if (!promoDatos.promos.length) panel.append(el('p', 'ayuda', 'Todavía no hay promociones. Crea la primera con «＋ Nueva promoción».'));
  promoSelec(promoTarjetas.find((x) => previo && x.id === previo) || promoTarjetas[0] || null);
  const edita = promoDatos.puede_editar;
  for (const x of dlgPromos.querySelectorAll('input, select, button.peligro, button.promo-dia, #promo-nueva')) if (x.id !== 'promo-cerrar') x.disabled = !edita;
  for (const x of dlgPromos.querySelectorAll('.ps-gerente input')) x.disabled = false;
  promoBase = promoSnap(); promoPendSuc.clear();
}
async function promoCargar() { promoDatos = await pedir(API + 'admin/promociones.php'); promoPintar(); }
async function promoGuardar() {
  $('promo-error').textContent = '';
  try {
    const base = JSON.parse(promoBase);
    for (const id of promoBorrados) await enviarJson(API + 'admin/promociones.php', { accion: 'borrar', id });
    for (const t of promoTarjetas) {
      const x = t.leer(), antes = base.p.find((b) => b.id === t.id);
      if (t.id && antes && JSON.stringify(antes) === JSON.stringify(x)) continue;
      const r = await enviarJson(API + 'admin/promociones.php', { accion: 'guardar', ...x });
      if (!x.activa || (antes && antes.activa !== x.activa)) await enviarJson(API + 'admin/promociones.php', { accion: 'pausar', id: r.id, activa: x.activa });
    }
    if ($('promo-activo').checked !== base.a) await enviarJson(API + 'admin/promociones.php', { accion: 'activo', activo: $('promo-activo').checked });
    for (const x of [...promoPendSuc.values()]) await enviarJson(API + 'admin/promociones.php', { accion: 'sucursal', ...x });
    avisar('Promociones guardadas');
    await promoCargar();
    return true;
  } catch (err) { $('promo-error').textContent = err.message; return false; }
}
PAG['dlg-promos'] = { sucio: promoSucio, guardar: promoGuardar };
$('promo-activo').addEventListener('change', () => acActualizar());
promoBtnNueva.addEventListener('click', () => {
  const t = promoTarjeta({ nombre: '', tipo: 'nxm', n: 2, m: 1 }); promoTarjetas.push(t);
  if (promoUI.panel.querySelector(':scope > p.ayuda')) promoUI.panel.replaceChildren();
  promoUI.lista.append(t.item); promoUI.panel.append(t.el); promoSelec(t);
  t.el.querySelector('input[type=text]').focus(); acActualizar();
});
$('btn-promos').addEventListener('click', async () => {
  $('promo-error').textContent = '';
  try { await promoCargar(); } catch (err) { avisar(err.message, true); return; }
  abrirPagina(dlgPromos, 'btn-promos');
});
$('promo-cerrar').addEventListener('click', () => dlgPromos.close());


/* ------------------------------------------------------------------ */
/*  Combos (precio fijo con espacios a elegir; precio por sucursal)     */
/* ------------------------------------------------------------------ */
const dlgCombos = $('dlg-combos');
let comboDatos = null, comboTarjetas = [], comboBorrados = [], comboBase = null;
const comboPendSuc = new Map();   // pausar o reactivar un combo en la sucursal propia: queda pendiente hasta «Guardar»

/** Espacio de un combo: nombre y piezas, y de dónde se elige (categorías y platillos en árbol, o conjuntos). El cargo extra por platillo es opcional. */
function comboEspacio(e, cambio, quitar) {
  const caja = el('div', 'cb-espacio');
  const nombre = document.createElement('input'); nombre.type = 'text'; nombre.maxLength = 40; nombre.value = e.nombre || ''; nombre.placeholder = 'Ej. Tacos, Bebida';
  const cant = document.createElement('input'); cant.type = 'number'; cant.min = '1'; cant.max = '9'; cant.step = '1'; cant.value = e.cantidad || 1;
  const quita = el('button', 'btn peligro chico', 'Quitar'); quita.type = 'button';
  const tip = (txt) => { const i = el('span', 'tip', 'i'); i.tabIndex = 0; i.dataset.tip = txt; return i; };
  const campo = (txt, nodo, ayuda) => { const l = el('label', 'promo-campo'); const t = el('span', 'fa-et', txt); if (ayuda) t.append(tip(ayuda)); l.append(t, nodo); return l; };
  cant.className = 'cb-cant'; cant.setAttribute('aria-label', 'Piezas'); nombre.setAttribute('aria-label', 'Nombre del espacio');
  const cab = el('div', 'cb-espacio-cab2'); cab.append(cant, el('span', 'cb-por', '×'), nombre, tip('Piezas × nombre del espacio, por ejemplo 3 × Tacos. Es lo que verá quien arma el combo. Con un solo platillo a elegir, ese platillo va fijo.'), quita);

  // Categorías y platillos: el mismo árbol de Conjuntos y Promociones; dentro de cada platillo se eligen los modificadores que el cliente podrá escoger
  const prods = comboDatos.productos;
  const extras = new Map((e.opciones || []).filter((o) => o.extra).map((o) => [o.producto_id, o.extra]));
  const modsIni = {}; for (const o of e.opciones || []) if ((o.extras || []).length) modsIni[o.producto_id] = o.extras;
  const arbol = cnArbol(comboDatos.categorias, prods, [], (e.opciones || []).map((o) => o.producto_id), modsIni, () => { pintaExtras(); cambio(); }, { soloDefectos: true });
  const elegidos = () => { const v = arbol.leer(); const ids = new Set(v.productos); for (const c of v.categorias) for (const p of prods) if (p.categoria_id === c) ids.add(p.id); return prods.filter((p) => ids.has(p.id)); };
  const quienD = el('details', 'desplegable promo-entra'); const qs = el('summary'); const qr = el('span', 'desp-resumen ayuda');
  const tq0 = el('span', 'desp-titulo', 'Se puede elegir'); tq0.append(tip('Categorías y platillos que entran en este espacio; dentro de cada platillo eliges qué modificadores se permiten.')); qs.append(tq0, qr); quienD.append(qs);
  const qc = el('div', 'desp-cuerpo'); qc.append(arbol.el); quienD.append(qc);
  const conjOps = (comboDatos.conjuntos || []).map((x) => [x.id, x.nombre]);
  const conj = promoLista('Conjuntos', conjOps, e.conjuntos || [], conjOps.length ? 'Ninguno' : 'Aún no hay conjuntos (menú Conjuntos)', cambio);
  conj.el.querySelector('.desp-titulo').append(tip('Se suman los platillos del conjunto (con la lista que tenga en cada sucursal). Útil para que «Tacos» o «Bebidas» se actualicen solos en todos los combos.'));

  // Cargo extra por platillo (opcional): solo aparecen los platillos elegidos
  const dx = el('details', 'desplegable'); const sx = el('summary'); const rx = el('span', 'desp-resumen ayuda');
  const tx = el('span', 'desp-titulo', 'Cargo extra por platillo'); tx.append(tip('Opcional. Si pones un cargo, se suma al precio del combo cuando el cliente elige ese platillo (ej. el filete +$15).')); sx.append(tx, rx); dx.append(sx);
  const cx = el('div', 'desp-cuerpo'); dx.append(cx);
  function pintaExtras() {
    for (const i of cx.querySelectorAll('input')) { const id = Number(i.dataset.id); if (i.value === '') extras.delete(id); else extras.set(id, Number(i.value) || 0); }
    cx.replaceChildren();
    const el_ = elegidos();
    if (!el_.length) cx.append(el('p', 'ayuda', 'Elige platillos arriba para poder ponerles un cargo extra.'));
    for (const p of el_) {
      const f = el('label', 'cb-fila cb-extra'); const i = document.createElement('input'); i.type = 'number'; i.min = '0'; i.step = '0.01'; i.inputMode = 'decimal'; i.placeholder = '+ $0'; i.dataset.id = String(p.id); i.value = extras.get(p.id) || '';
      i.addEventListener('input', () => { resumenX(); cambio(); });
      f.append(el('span', '', `${p.nombre} · ${dinero.format(p.precio)}`), i); cx.append(f);
    }
    resumenX(); resumenQ();
  }
  const resumenX = () => { const n = [...cx.querySelectorAll('input')].filter((i) => Number(i.value) > 0).length; rx.textContent = n ? `${n} con cargo` : 'Ninguno'; };
  const resumenQ = () => { const v = arbol.leer(), nc = v.categorias.length, np = v.productos.length; qr.textContent = [nc ? `${nc} categoría${nc === 1 ? '' : 's'}` : '', np ? `${np} platillo${np === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ') || 'Ninguno'; };
  pintaExtras();
  const mas = el('details', 'desplegable'); const ms = el('summary'); const mr = el('span', 'desp-resumen ayuda');
  ms.append(el('span', 'desp-titulo', 'Más opciones'), mr); mas.append(ms);
  const mc = el('div', 'desp-cuerpo'); mc.append(conj.el, dx); mas.append(mc);
  const resumenMas = () => { const nc = conj.leer().length, nx = [...cx.querySelectorAll('input')].filter((i) => Number(i.value) > 0).length; mr.textContent = [nc ? `${nc} conjunto${nc === 1 ? '' : 's'}` : '', nx ? `${nx} con cargo extra` : ''].filter(Boolean).join(' · ') || 'Conjuntos y cargo extra'; };
  mas.addEventListener('input', resumenMas); mas.addEventListener('change', resumenMas); resumenMas();
  caja.append(cab, quienD, mas);
  for (const x of [nombre, cant]) { x.addEventListener('input', cambio); x.addEventListener('change', cambio); }
  quita.addEventListener('click', () => { caja.remove(); quitar(t); cambio(); });
  const t = { el: caja, leer: () => {
    for (const i of cx.querySelectorAll('input')) { const id = Number(i.dataset.id); if (i.value === '') extras.delete(id); else extras.set(id, Number(i.value) || 0); }
    return { nombre: nombre.value.trim(), cantidad: Number(cant.value) || 1, opciones: elegidos().map((p) => ({ producto_id: p.id, extra: extras.get(p.id) || 0, extras: arbol.leer().modificadores[p.id] || [] })), conjuntos: conj.leer() };
  } };
  return t;
}

function comboTarjeta(k) {
  const cambio = () => { resumen(); acActualizar(); };
  const edita = comboDatos.puede_editar;
  // Editor de la derecha (d) y su entrada en la lista lateral (item)
  const d = el('div', 'promo-editor');
  const item = el('button', 'promo-item'); item.type = 'button'; const tt = el('span', 'promo-item-nombre'); const rs = el('span', 'promo-item-sub'); item.append(tt, rs);
  const cuerpo = el('div', 'promo-cuerpo');
  const tip = (txt) => { const i = el('span', 'tip', 'i'); i.tabIndex = 0; i.dataset.tip = txt; return i; };
  const campo = (txt, nodo, ayuda) => { const l = el('label', 'promo-campo'); const t = el('span', 'fa-et', txt); if (ayuda) t.append(tip(ayuda)); l.append(t, nodo); return l; };
  const nombre = document.createElement('input'); nombre.type = 'text'; nombre.maxLength = 60; nombre.value = k.nombre || ''; nombre.placeholder = 'Ej. Combo 3 tacos + refresco';
  const desc = document.createElement('input'); desc.type = 'text'; desc.maxLength = 200; desc.value = k.descripcion || ''; desc.placeholder = 'Opcional';
  const precio = document.createElement('input'); precio.type = 'number'; precio.min = '0'; precio.step = '0.01'; precio.inputMode = 'decimal'; precio.value = k.precio ?? '';
  const espCont = el('div'); let espacios = [];
  const quitarEsp = (t) => { espacios = espacios.filter((x) => x !== t); };
  const agregarEsp = (e) => { const t = comboEspacio(e, cambio, quitarEsp); espacios.push(t); espCont.append(t.el); return t; };
  (k.espacios && k.espacios.length ? k.espacios : [{ nombre: '', cantidad: 1, opciones: [] }]).forEach(agregarEsp);
  const masEsp = el('button', 'btn chico', '＋ Agregar espacio'); masEsp.type = 'button';
  masEsp.addEventListener('click', () => { if (espacios.length >= 8) { avisar('Máximo 8 espacios por combo', true); return; } agregarEsp({ nombre: '', cantidad: 1, opciones: [] }); cambio(); });

  // Días: botones Lun–Dom (sin ninguno marcado = todos los días)
  const diasSel = new Set((k.dias || []).length ? k.dias : PROMO_DIAS.map(([v]) => v));
  const dias = el('div', 'promo-dias'); const diaBtns = [];
  const pintaDias = () => { for (const [v, b] of diaBtns) { b.classList.toggle('on', diasSel.has(v)); b.setAttribute('aria-pressed', diasSel.has(v) ? 'true' : 'false'); } todosD.classList.toggle('on', diasSel.size === 7); };
  for (const [v, nom] of PROMO_DIAS) { const b = el('button', 'promo-dia', nom); b.type = 'button'; b.addEventListener('click', () => { if (diasSel.has(v)) diasSel.delete(v); else diasSel.add(v); pintaDias(); cambio(); }); diaBtns.push([v, b]); dias.append(b); }
  const todosD = el('button', 'promo-dia', 'Todos'); todosD.type = 'button';
  todosD.addEventListener('click', () => { if (diasSel.size === 7) diasSel.clear(); else for (const [v] of PROMO_DIAS) diasSel.add(v); pintaDias(); cambio(); });
  dias.append(todosD);
  const leerDias = () => (diasSel.size === 7 ? [] : PROMO_DIAS.map(([v]) => v).filter((v) => diasSel.has(v)));
  const textoDias = () => { const l = leerDias(); return !l.length ? 'todos los días' : l.length <= 3 ? PROMO_DIAS.filter(([v]) => l.includes(v)).map(([, n]) => n).join(', ') : l.length + ' días'; };
  const ini = document.createElement('input'); ini.type = 'time'; ini.value = k.hora_ini || ''; const fin = document.createElement('input'); fin.type = 'time'; fin.value = k.hora_fin || '';
  const horario = el('div', 'cb-horas'); horario.append(el('span', '', 'Desde'), ini, el('span', '', 'hasta'), fin, tip('Déjalo vacío (las dos horas) para que valga todo el día. Si la hora final es menor, cruza la medianoche.'));
  const dC = el('details', 'desplegable'); const sC = el('summary'); const rC = el('span', 'desp-resumen ayuda'); sC.append(el('span', 'desp-titulo', 'Siempre'), rC); dC.append(sC);
  const cC = el('div', 'desp-cuerpo'); cC.append(dias, horario); dC.append(cC);
  const textoCuando = () => { const h = ini.value && fin.value ? `de ${ini.value} a ${fin.value}` : 'todo el día'; const dd = textoDias(); const sd = sC.querySelector('.desp-titulo'); sd.textContent = dd === 'todos los días' && h === 'todo el día' ? 'Siempre' : 'Con horario'; rC.textContent = `${dd} · ${h}`; };
  const mods = promoLista('Tipos de pedido', PROMO_MODS, k.modalidades || [], 'Todos', cambio);

  // Sucursales: casilla general que se expande; cada una con precio propio (vacío = precio base) e interruptor Activo
  const defectoS = k.id ? [] : sucursalesPorDefecto(comboDatos.sucursales);
  const variasS = comboDatos.sucursales.length > 1;
  const filasS = comboDatos.sucursales.map((su) => {
    const a = (k.sucursales || []).find((x) => x.sucursal_id === su.id);
    const pr = document.createElement('input'); pr.type = 'number'; pr.min = '0'; pr.step = '0.01'; pr.inputMode = 'decimal'; pr.placeholder = 'Precio base'; pr.title = 'Precio en esta sucursal; vacío = precio base'; pr.className = 'cb-precio-suc';
    if (a && a.precio !== null && a.precio !== undefined) pr.value = a.precio;
    const ac = document.createElement('input'); ac.type = 'checkbox'; ac.checked = a ? a.activo : true;
    const lac = el('span', 'cb-activa'); lac.append(ac, el('span', '', 'Activo'));
    pr.addEventListener('input', cambio);
    return { s: su, a, pr, ac, lac };
  });
  const lpS = listaPadre('Todas las sucursales', filasS.map((f) => ({ valor: f.s.id, nombre: f.s.nombre + (variasS && f.s.principal ? ' (principal)' : ''), marcado: k.id ? !!f.a : defectoS.includes(f.s.id), extra: [f.pr, f.lac] })), cambio, {
    resumen: (n, cs) => (n === 0 ? 'sin asignar: no se vende en ninguna' : n === cs.length ? 'todas' : n === 1 ? filasS.find((f, ix) => cs[ix].input.checked).s.nombre : `${n} de ${cs.length}`),
  });
  lpS.el.querySelector('.desp-titulo').append(tip('Marca dónde se vende. El precio de cada sucursal es opcional: vacío usa el precio base. «Activo» pausa el combo solo en esa sucursal.'));
  filasS.forEach((f, ix) => {
    f.i = lpS.checks[ix].input; f.i.parentNode.classList.add('cb-suc');
    if (!edita) { f.i.disabled = true; f.pr.disabled = true; f.ac.disabled = !f.a; }
    const originalAc = f.ac.checked;
    f.ac.addEventListener('change', () => {   // pausar o reactivar el combo en la sucursal: queda pendiente hasta «Guardar»
      if (edita) return;
      const clave = k.id + ':' + f.s.id;
      if (f.ac.checked === originalAc) comboPendSuc.delete(clave); else comboPendSuc.set(clave, { id: k.id, sucursal_id: f.s.id, activo: f.ac.checked });
      acActualizar();
    });
  });
  const ds = lpS.el;

  const activo = document.createElement('input'); activo.type = 'checkbox'; activo.checked = k.activo !== false;
  const sw = el('label', 'switch'); sw.append(activo, el('span', 'slider'), el('span', '', 'Combo activo'));
  // Foto del combo: se sube al guardar (igual que la de un platillo)
  let fotoArchivo = null, fotoQuitar = false, fotoActual = k.foto || null, fotoUrl = null;
  const fotoCaja = el('div', 'cb-foto');
  const fotoVista = el('button', 'cb-foto-vista'); fotoVista.type = 'button'; fotoVista.title = 'Agregar o cambiar la foto del combo';
  const fotoIn = document.createElement('input'); fotoIn.type = 'file'; fotoIn.accept = 'image/jpeg,image/png,image/webp'; fotoIn.hidden = true;
  const fotoQuitarB = el('button', 'cb-foto-quitar', 'Quitar foto'); fotoQuitarB.type = 'button';
  const pintaFoto = () => {
    fotoVista.replaceChildren();
    const src = fotoArchivo ? fotoUrl : fotoQuitar || !fotoActual ? null : RUTA_FOTOS + fotoActual;
    fotoVista.classList.toggle('vacia', !src);
    if (src) { const im = document.createElement('img'); im.src = src; im.alt = ''; fotoVista.append(im, el('span', 'cb-foto-cambiar', 'Cambiar')); }
    else { const ic = el('span', 'cb-foto-ico'); ic.innerHTML = '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 8h2l1.4-2h7.2L17 8h2a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13" r="3.2"/></svg>'; fotoVista.append(ic, el('span', '', 'Agregar foto')); }
    fotoQuitarB.hidden = !src;
  };
  fotoVista.addEventListener('click', () => fotoIn.click());
  fotoIn.addEventListener('change', () => {
    const f = fotoIn.files[0]; if (!f) return;
    if (f.size > 8 * 1024 * 1024) { avisar('La foto pesa más de 8 MB', true); fotoIn.value = ''; return; }
    if (fotoUrl) URL.revokeObjectURL(fotoUrl);
    fotoArchivo = f; fotoUrl = URL.createObjectURL(f); fotoQuitar = false; pintaFoto(); cambio();
  });
  fotoQuitarB.addEventListener('click', () => { fotoArchivo = null; fotoIn.value = ''; fotoQuitar = true; pintaFoto(); cambio(); });
  fotoCaja.append(fotoVista, fotoQuitarB, fotoIn);
  // Aplicar solo cuando piden los platillos sueltos (apagado por defecto)
  const auto = document.createElement('input'); auto.type = 'checkbox'; auto.checked = !!k.auto;
  const swAuto = el('label', 'switch'); const txtAuto = el('span', '', 'También aplicar cuando pidan los platillos sueltos'); txtAuto.append(tip('Además de armarlo desde Combos, si en un pedido agregan por separado todas las piezas del combo (platillos y modificadores permitidos), se cobra al precio del combo, siempre que así le salga más barato al cliente. En el desglose aparece como «Combo …».'));
  swAuto.append(auto, el('span', 'slider'), txtAuto);
  // Estado: dónde se vende ahora y, si no, por qué
  const estado = el('p', 'cb-estado');
  if (k.estado) {
    if (k.estado.vende.length) { estado.classList.add('ok'); estado.textContent = `Se vende ahora en: ${k.estado.vende.join(', ')}.${k.estado.nota ? ' ' + k.estado.nota : ''}`; }
    else { estado.classList.add('no'); estado.textContent = `No se vende ahora: ${k.estado.motivos.join('; ')}.`; }
  } else { estado.classList.add('no'); estado.textContent = 'Combo nuevo: se venderá en las sucursales marcadas cuando lo guardes.'; }
  const borrar = el('button', 'btn peligro chico', 'Eliminar combo'); borrar.type = 'button';
  const blq = (titulo, ...hijos) => { const c = el('div', 'promo-blq'); c.append(el('p', 'promo-sec', titulo), ...hijos); return c; };
  const par = (...hijos) => { const g = el('div', 'promo-par'); g.append(...hijos); return g; };
  const pie = el('div', 'promo-pie'); pie.append(borrar, el('span', 'promo-sp'), sw);
  const datosBox = el('div', 'cb-datos'); const datosDer = el('div', 'cb-datos-der');
  datosDer.append(campo('Nombre', nombre, 'Es el nombre que verán el cliente, la caja y el ticket.'), campo('Precio base ($)', precio, 'Precio del combo en las sucursales que no tengan precio propio.'), campo('Descripción', desc));
  datosBox.append(fotoCaja, datosDer);
  const piezasTxt = el('p', 'ayuda cb-piezas');
  cuerpo.append(estado, blq('Datos', datosBox, swAuto), blq('Qué incluye', espCont, masEsp, piezasTxt), blq('Cuándo', dC), blq('Dónde', par(ds, mods.el)), pie);
  d.append(cuerpo);
  const resumen = () => {
    tt.textContent = nombre.value.trim() || 'Nuevo combo'; textoCuando();
    const np = espacios.reduce((a, e) => a + (e.leer().cantidad || 0), 0); piezasTxt.textContent = `${np} pieza${np === 1 ? '' : 's'} por ${precio.value ? dinero.format(Number(precio.value)) : 'un precio por definir'}`;
    const n = filasS.filter((x) => x.i.checked).length;
    rs.textContent = `${precio.value ? dinero.format(Number(precio.value)) : 'Sin precio'} · ${n ? n + (n === 1 ? ' sucursal' : ' sucursales') : 'sin sucursales'}${activo.checked ? '' : ' · en pausa'}`;
    item.classList.toggle('promo-pausa', !activo.checked);
  };
  for (const x of [nombre, desc, precio, ini, fin, activo, auto]) { x.addEventListener('input', cambio); x.addEventListener('change', cambio); }
  const t = {
    id: k.id || null, el: d, item,
    foto: () => ({ archivo: fotoArchivo, quitar: fotoQuitar }),
    leer: () => ({ id: t.id, auto: auto.checked, _foto: fotoArchivo ? 'nueva:' + fotoArchivo.name + fotoArchivo.size : fotoQuitar ? 'quitar' : '', nombre: nombre.value.trim(), descripcion: desc.value.trim(), precio: Number(precio.value), espacios: espacios.map((e) => e.leer()), dias: leerDias(), hora_ini: ini.value, hora_fin: fin.value, modalidades: mods.leer(),
      sucursales: filasS.filter((x) => x.i.checked).map((x) => ({ sucursal_id: x.s.id, precio: x.pr.value === '' ? null : Number(x.pr.value), activo: x.ac.checked })), activo: activo.checked }),
  };
  borrar.addEventListener('click', async () => {
    if (!(await confirmar(`¿Eliminar el combo «${nombre.value.trim() || 'sin nombre'}»? Los pedidos ya hechos lo conservan.`, { si: 'Eliminar', peligro: true }))) return;
    if (t.id) comboBorrados.push(t.id);
    comboTarjetas = comboTarjetas.filter((x) => x !== t); d.remove(); item.remove(); comboSelec(comboTarjetas[0] || null); acActualizar();
  });
  item.addEventListener('click', () => comboSelec(t));
  if (!edita) for (const x of cuerpo.querySelectorAll('input, select, button')) if (!x.closest('.cb-suc') && !x.closest('.promo-dias') ) x.disabled = true;
  if (!edita) for (const x of cuerpo.querySelectorAll('.promo-dia')) x.disabled = true;
  pintaDias(); pintaFoto(); resumen();
  return t;
}
const comboSnap = () => JSON.stringify({ a: $('cb-activo').checked, p: comboTarjetas.map((t) => t.leer()), b: comboBorrados });
const comboSucio = () => comboPendSuc.size > 0 || (comboBase !== null && comboDatos && comboDatos.puede_editar && comboSnap() !== comboBase);
const comboBtnNueva = $('cb-nuevo');
let comboUI = null, comboActual = null;
function comboSelec(t) {
  comboActual = t;
  for (const x of comboTarjetas) { x.el.hidden = x !== t; x.item.classList.toggle('sel', x === t); }
}
function comboPintar() {
  const previo = comboActual ? comboActual.id : null;
  const cont = $('cb-lista'); cont.replaceChildren(); comboTarjetas = []; comboBorrados = []; comboActual = null; cont.className = 'promo-maestro';
  $('cb-activo').checked = comboDatos.activo;
  // Barra lateral (＋ Nuevo combo y la lista) y, a la derecha, el editor del elegido
  const lat = el('div', 'promo-lateral'), lista = el('div', 'promo-items'), panel = el('div', 'promo-panel');
  const pb = promoBuscador(comboBtnNueva, () => comboTarjetas);
  lat.append(pb.fila, lista); cont.append(lat, panel); comboUI = { lista, panel, pb };
  for (const k of comboDatos.combos) { const t = comboTarjeta(k); comboTarjetas.push(t); lista.append(t.item); panel.append(t.el); }
  if (!comboDatos.combos.length) panel.append(el('p', 'ayuda', comboDatos.puede_editar ? 'Todavía no hay combos. Crea el primero con «＋ Combo».' : 'Todavía no hay combos asignados a tu sucursal.'));
  comboSelec(comboTarjetas.find((x) => previo && x.id === previo) || comboTarjetas[0] || null);
  comboUI.pb.aplicar();
  const edita = comboDatos.puede_editar;
  $('cb-activo').disabled = !edita; comboBtnNueva.disabled = !edita;
  $('cb-activo').closest('label').hidden = true;   // el interruptor vive en Ofertas → Ajustes
  comboBase = comboSnap(); comboPendSuc.clear();
}
async function comboCargar() { comboDatos = await pedir(API + 'admin/combos.php'); comboPintar(); }
async function comboGuardar() {
  $('cb-error').textContent = '';
  try {
    const base = JSON.parse(comboBase);
    for (const id of comboBorrados) await enviarJson(API + 'admin/combos.php', { accion: 'borrar', id });
    for (const t of comboTarjetas) {
      const x = t.leer(), antes = base.p.find((b) => b.id === t.id);
      if (t.id && antes && JSON.stringify(antes) === JSON.stringify(x)) continue;
      const r = await enviarJson(API + 'admin/combos.php', { accion: 'guardar', ...x });
      if (!x.activo || (antes && antes.activo !== x.activo)) await enviarJson(API + 'admin/combos.php', { accion: 'pausar', id: r.id, activo: x.activo });
      const fo = t.foto();
      if (fo.archivo || fo.quitar) {
        const fd = new FormData(); fd.append('id', String(r.id));
        if (fo.archivo) fd.append('foto', fo.archivo); else fd.append('accion', 'quitar');
        await pedir(API + 'admin/combos-foto.php', { method: 'POST', body: fd });
      }
    }
    if ($('cb-activo').checked !== base.a) await enviarJson(API + 'admin/combos.php', { accion: 'activo', activo: $('cb-activo').checked });
    for (const x of [...comboPendSuc.values()]) await enviarJson(API + 'admin/combos.php', { accion: 'sucursal', ...x });
    avisar('Combos guardados');
    await comboCargar();
    return true;
  } catch (err) { $('cb-error').textContent = err.message; return false; }
}
PAG['dlg-combos'] = { sucio: comboSucio, guardar: comboGuardar };
$('cb-activo').addEventListener('change', () => acActualizar());
comboBtnNueva.addEventListener('click', () => {
  const t = comboTarjeta({ nombre: '', precio: '', activo: true }); comboTarjetas.push(t);
  if (comboUI.panel.querySelector(':scope > p.ayuda')) comboUI.panel.replaceChildren();
  comboUI.pb.limpiar(); comboUI.lista.append(t.item); comboUI.panel.append(t.el); comboSelec(t);
  t.el.querySelector('input[type=text]').focus(); acActualizar();
});
$('btn-combos').addEventListener('click', async () => {
  $('cb-error').textContent = '';
  try { await comboCargar(); } catch (err) { avisar(err.message, true); return; }
  abrirPagina(dlgCombos, 'btn-combos');
});
$('cb-cerrar').addEventListener('click', () => dlgCombos.close());


/* ------------------------------------------------------------------ */
/*  Horarios del menú: turnos del día y qué se sirve en cada uno       */
/* ------------------------------------------------------------------ */
const dlgHorarios = $('dlg-horarios');
const hrNuevoBtn = $('hr-nuevo');
let hrDatos = null, hrTarjetas = [], hrBorrados = [], hrBase = null, hrUI = null, hrActual = null;
const hrMin = (t) => { const [h, m] = String(t || '0:0').split(':').map(Number); return (h || 0) * 60 + (m || 0); };

function hrTarjeta(h) {
  const edita = hrDatos.puede_editar;
  const cambio = () => { resumen(); hrBarra(); acActualizar(); };
  const d = el('div', 'promo-editor');
  const item = el('div', 'hr-grupo');   // en la lista lateral: el turno y, debajo, sus sucursales cuando se configura una por una
  const btn = el('button', 'promo-item'); btn.type = 'button'; const tt = el('span', 'promo-item-nombre'); const rs = el('span', 'promo-item-sub'); btn.append(tt, rs);
  const hijos = el('div', 'hr-hijos'); item.append(btn, hijos);
  const cuerpo = el('div', 'promo-cuerpo');
  const tip = (txt) => { const i = el('span', 'tip', 'i'); i.tabIndex = 0; i.dataset.tip = txt; return i; };
  const campo = (txt, nodo, ayuda) => { const l = el('label', 'promo-campo'); const t = el('span', 'fa-et', txt); if (ayuda) t.append(tip(ayuda)); l.append(t, nodo); return l; };
  const nombre = document.createElement('input'); nombre.type = 'text'; nombre.maxLength = 40; nombre.value = h.nombre || ''; nombre.placeholder = 'Ej. Desayuno, Comida, Cena';
  const ini = horaSel(h.hora_ini || '');
  const fin = horaSel(h.hora_fin || '');
  const horas = el('div', 'cj-com-campos'); horas.append(campo('Desde', ini), campo('Hasta', fin, 'La hora final ya no cuenta: un turno de 07:00 a 12:00 termina a las 11:59. Si la hora final es menor que la de inicio, el turno cruza la medianoche.'));
  const diasSel = new Set((h.dias || []).length ? h.dias : PROMO_DIAS.map(([v]) => v));
  const dias = el('div', 'promo-dias'); const diaBtns = [];
  const pintaDias = () => { for (const [v, b] of diaBtns) { b.classList.toggle('on', diasSel.has(v)); b.setAttribute('aria-pressed', diasSel.has(v) ? 'true' : 'false'); } todosD.classList.toggle('on', diasSel.size === 7); };
  for (const [v, nom] of PROMO_DIAS) { const b = el('button', 'promo-dia', nom); b.type = 'button'; b.addEventListener('click', () => { if (diasSel.has(v)) diasSel.delete(v); else diasSel.add(v); pintaDias(); cambio(); }); diaBtns.push([v, b]); dias.append(b); }
  const todosD = el('button', 'promo-dia', 'Todos'); todosD.type = 'button';
  todosD.addEventListener('click', () => { if (diasSel.size === 7) diasSel.clear(); else for (const [v] of PROMO_DIAS) diasSel.add(v); pintaDias(); cambio(); });
  dias.append(todosD);
  const leerDias = () => (diasSel.size === 7 ? [] : PROMO_DIAS.map(([v]) => v).filter((v) => diasSel.has(v)));

  // Qué se sirve: el mismo árbol de Conjuntos y Promociones (sin modificadores)
  const arbol = cnArbol(hrDatos.categorias, hrDatos.productos, h.categorias || [], h.productos || [], h.modificadores || {}, () => { resumenQ(); cambio(); });
  const dq = el('details', 'desplegable promo-entra'); const sq = el('summary'); const rq = el('span', 'desp-resumen ayuda');
  const tq = el('span', 'desp-titulo', 'Todo el menú'); tq.append(tip('Lo que marques solo se sirve en este turno. Un platillo suelto manda sobre su categoría: si lo marcas en otro turno, vale solo en los turnos donde esté marcado. Dentro de un platillo puedes limitar sus modificadores a esta hora (por ejemplo, sin «extra queso» en el desayuno).')); sq.append(tq, rq); dq.append(sq);
  const cq = el('div', 'desp-cuerpo'); cq.append(arbol.el); dq.append(cq);
  const resumenQ = () => { const v = arbol.leer(), nc = v.categorias.length, np = v.productos.length; rq.textContent = [nc ? `${nc} categoría${nc === 1 ? '' : 's'}` : '', np ? `${np} platillo${np === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ') || 'Ninguno'; };
  resumenQ();

  // Dónde: por defecto «todas las sucursales»; apagado, cada sucursal se configura aparte (lista lateral) y hereda lo del turno salvo lo que cambie
  const sucs = hrDatos.sucursales;
  const variasS = sucs.length > 1;
  const estS = new Map(sucs.map((su) => {
    const a = (h.sucursales || []).find((x) => x.sucursal_id === su.id);
    const propio = !!(a && a.hora_ini && a.hora_fin);
    return [su.id, { inc: h.id ? !!a : true, custom: propio, ini: propio ? a.hora_ini : '', fin: propio ? a.hora_fin : '', menu: a && a.menu ? a.menu : null, arbol: null }];
  }));
  let esGlobal = !variasS || !h.id || [...estS.values()].every((e) => e.inc && !e.custom && !e.menu);
  let sucSel = null;
  const gl = document.createElement('input'); gl.type = 'checkbox'; gl.checked = esGlobal;
  const glTxt = el('span', '', 'Aplicar a todas las sucursales ');
  glTxt.append(tip('Encendido: el mismo horario en todas las sucursales. Apagado: debajo del turno, en la lista de la izquierda, aparecen tus sucursales para configurar cada una (su propio horario, o quitarle el turno); las que no cambies usan lo del turno.'));
  const glSw = el('label', 'switch'); glSw.append(gl, el('span', 'slider'), glTxt);
  const panelesS = new Map();
  const efectivo = (vista) => {
    const base = { ini: ini.value, fin: fin.value };
    if (!vista || esGlobal || !variasS) return base;
    const e = estS.get(vista);
    if (!e || !e.inc) return null;
    return e.custom && e.ini && e.fin ? { ini: e.ini, fin: e.fin } : base;
  };
  const subSuc = (su) => { const e = estS.get(su.id); if (!e.inc) return 'no aplica'; const hs = e.custom && e.ini && e.fin ? `${e.ini} – ${e.fin}` : 'igual'; return e.menu ? `${hs} · menú propio` : hs; };
  const pintaHijos = () => {
    hijos.replaceChildren(); hijos.hidden = esGlobal || !variasS;
    if (hijos.hidden) return;
    for (const su of sucs) {
      const b = el('button', 'promo-item hr-hijo' + (sucSel === su.id ? ' sel' : '') + (estS.get(su.id).inc ? '' : ' promo-pausa')); b.type = 'button';
      b.append(el('span', 'promo-item-nombre', su.nombre), el('span', 'promo-item-sub', subSuc(su)));
      b.addEventListener('click', () => hrSelec(t, su.id));
      hijos.append(b);
    }
  };
  const copiarA = (origen) => {
    const grupos = sucs.filter((x) => x.id !== origen.id).map((x) => ({ id: String(x.id), nombre: x.nombre, propio: true, marcado: false, hijos: [] }));
    const d2 = document.createElement('dialog'); d2.className = 'dlg-confirmar';
    const arbol2 = arbolSel({ raiz: 'Todas las demás', grupos, abierto: false });
    const aviso = el('p', 'ayuda', 'Se copia el horario de esta sucursal (o «igual que el turno»), lo que se sirve y si el turno aplica o no. Reemplaza lo que esas sucursales tenían en este turno; se guarda al pulsar «Guardar».');
    const bt = el('div', 'confirmar-botones'); const cancelar = el('button', 'btn', 'Cancelar'); cancelar.type = 'button'; const ok = el('button', 'btn principal', 'Copiar'); ok.type = 'button';
    cancelar.addEventListener('click', () => d2.close());
    ok.addEventListener('click', () => {
      const o = estS.get(origen.id);
      for (const g of grupos) if (g.marcado) Object.assign(estS.get(Number(g.id)), { inc: o.inc, custom: o.custom, ini: o.ini, fin: o.fin, menu: leerMenuSuc(origen.id) });
      for (const f of panelesS.values()) f.refrescar();
      pintaHijos(); cambio(); d2.close();
    });
    bt.append(cancelar, ok);
    d2.append(el('p', 'confirmar-texto', `Copiar la configuración de «${origen.nombre}» a:`), arbol2.nodo, aviso, bt);
    d2.addEventListener('close', () => d2.remove());
    document.body.append(d2); d2.showModal();
  };
  const panelSuc = (su) => {
    const e = estS.get(su.id);
    const P = el('div', 'promo-cuerpo hr-suc-panel'); P.hidden = true;
    const titulo = el('p', 'promo-sec', '');
    const inc = document.createElement('input'); inc.type = 'checkbox';
    const incSw = el('label', 'switch'); incSw.append(inc, el('span', 'slider'), el('span', '', `Este turno aplica en ${su.nombre}`));
    const igual = document.createElement('input'); igual.type = 'checkbox';
    const igualSw = el('label', 'switch'); const igualTxt = el('span', '', ''); igualSw.append(igual, el('span', 'slider'), igualTxt);
    const si = horaSel(''), sf = horaSel('');
    const hrs = el('div', 'cj-com-campos'); hrs.append(campo('Desde', si), campo('Hasta', sf));
    const propM = document.createElement('input'); propM.type = 'checkbox';   // encendido = misma lista que el turno
    const propSw = el('label', 'switch'); const propTxt = el('span', '', ''); const propTip = tip('Encendido: aquí se sirve lo mismo que en el turno. Apagado: esta sucursal tiene su propia lista (platillos, categorías y modificadores) y solo ahí sustituye a la del turno.');
    propSw.append(propM, el('span', 'slider'), propTxt, propTip);
    const resumenTurno = () => { const v = arbol.leer(), nc = v.categorias.length, np = v.productos.length; return [nc ? `${nc} categoría${nc === 1 ? '' : 's'}` : '', np ? `${np} platillo${np === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ') || 'nada elegido'; };
    const base0 = e.menu || { productos: h.productos || [], categorias: h.categorias || [], modificadores: h.modificadores || {} };
    const a2 = cnArbol(hrDatos.categorias, hrDatos.productos, base0.categorias, base0.productos, base0.modificadores, () => { resumenA2(); cambio(); });
    e.arbol = a2;
    const dq2 = el('details', 'desplegable promo-entra'); const sq2 = el('summary'); const rq2 = el('span', 'desp-resumen ayuda');
    sq2.append(el('span', 'desp-titulo', 'Todo el menú'), rq2); dq2.append(sq2); const cq2 = el('div', 'desp-cuerpo'); cq2.append(a2.el); dq2.append(cq2);
    const resumenA2 = () => { const v = a2.leer(), nc = v.categorias.length, np = v.productos.length; rq2.textContent = [nc ? `${nc} categoría${nc === 1 ? '' : 's'}` : '', np ? `${np} platillo${np === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ') || 'Ninguno'; };
    resumenA2();
    const platillos = el('div', 'hr-menu-suc'); platillos.append(propSw, dq2);
    const copiar = el('button', 'btn chico', 'Copiar a otras sucursales…'); copiar.type = 'button';
    const bloqueH = blq('Horario', igualSw, hrs), bloqueP = blq('Qué se sirve', platillos), pieS = el('div', 'promo-pie'); pieS.append(copiar);
    P.append(titulo, blq('Dónde', incSw), bloqueH, bloqueP, pieS);
    const refrescar = () => {
      titulo.textContent = `${nombre.value.trim() || 'Nuevo turno'} · ${su.nombre}`;
      inc.checked = e.inc; igual.checked = !e.custom;
      igualTxt.textContent = `Heredar el horario del turno (${horaTexto(ini.value) || '--:--'} – ${horaTexto(fin.value) || '--:--'})`;
      si.value = e.ini; sf.value = e.fin; hrs.hidden = !e.custom;
      propM.checked = !e.menu; dq2.hidden = !e.menu;
      propTxt.textContent = `Heredar la misma lista de platillos del turno (${resumenTurno()}) `;
      bloqueH.hidden = bloqueP.hidden = pieS.hidden = !e.inc;
    };
    inc.addEventListener('change', () => { e.inc = inc.checked; refrescar(); pintaHijos(); cambio(); });
    igual.addEventListener('change', () => { e.custom = !igual.checked; if (e.custom && !e.ini) { e.ini = ini.value; e.fin = fin.value; } refrescar(); pintaHijos(); cambio(); });
    propM.addEventListener('change', () => { e.menu = propM.checked ? null : (e.menu || a2.leer()); dq2.hidden = propM.checked; pintaHijos(); cambio(); });
    si.addEventListener('input', () => { e.ini = si.value; pintaHijos(); cambio(); });
    sf.addEventListener('input', () => { e.fin = sf.value; pintaHijos(); cambio(); });
    copiar.addEventListener('click', () => copiarA(su));
    if (!edita) for (const x of P.querySelectorAll('input, button')) x.disabled = true;
    return { el: P, refrescar, leerMenu: () => (propM.checked ? null : a2.leer()) };
  };
  const leerMenuSuc = (sid) => { const f = panelesS.get(sid); return f ? f.leerMenu() : null; };
  const bloqueDonde = variasS ? el('div', 'promo-blq') : null;
  if (bloqueDonde) bloqueDonde.append(el('p', 'promo-sec', 'Dónde'), glSw);
  gl.addEventListener('change', () => { esGlobal = gl.checked; if (esGlobal) sucSel = null; pintaHijos(); hrSelec(t); cambio(); });
  const activo = document.createElement('input'); activo.type = 'checkbox'; activo.checked = h.activo !== false;
  const sw = el('label', 'switch'); sw.append(activo, el('span', 'slider'), el('span', '', 'Turno activo'));
  const borrar = el('button', 'btn peligro chico', 'Eliminar turno'); borrar.type = 'button';
  const blq = (titulo, ...hijos) => { const c = el('div', 'promo-blq'); c.append(el('p', 'promo-sec', titulo), ...hijos); return c; };
  const par = (...hijos) => { const g = el('div', 'promo-par'); g.append(...hijos); return g; };
  const pie = el('div', 'promo-pie'); pie.append(borrar, el('span', 'promo-sp'), sw);
  cuerpo.append(...(bloqueDonde ? [bloqueDonde] : []), blq('Datos', par(campo('Nombre', nombre, 'Ej. Desayuno, Comida o Cena. Es solo para ti.'), horas)), blq('Días', dias), blq('Qué se sirve', dq), pie);
  if (variasS) for (const su of sucs) panelesS.set(su.id, panelSuc(su));
  d.append(cuerpo, ...[...panelesS.values()].map((x) => x.el));
  const resumen = () => {
    tt.textContent = nombre.value.trim() || 'Nuevo turno';
    const l = leerDias(); const dt = !l.length ? 'todos los días' : l.length <= 3 ? PROMO_DIAS.filter(([v]) => l.includes(v)).map(([, n]) => n).join(', ') : l.length + ' días';
    rs.textContent = `${ini.value || '--:--'} – ${fin.value || '--:--'} · ${dt}${variasS && !esGlobal ? ' · por sucursal' : ''}${activo.checked ? '' : ' · en pausa'}`;
    btn.classList.toggle('promo-pausa', !activo.checked);
    for (const f of panelesS.values()) f.refrescar();
  };
  for (const x of [nombre, ini, fin, activo]) { x.addEventListener('input', cambio); x.addEventListener('change', cambio); }
  const t = {
    id: h.id || null, el: d, item,
    btn, ini: () => ini.value, fin: () => fin.value, nombre: () => nombre.value.trim(), activo: () => activo.checked, dias: leerDias, efectivo,
    marcar: (on, sid) => {
      sucSel = on && sid ? sid : null;
      btn.classList.toggle('sel', on && !sid); cuerpo.hidden = !!(on && sid);
      for (const [id, f] of panelesS) f.el.hidden = !(on && sid === id);
      pintaHijos();
    },
    leer: () => { const v = arbol.leer(); return { id: t.id, nombre: nombre.value.trim(), hora_ini: ini.value, hora_fin: fin.value, dias: leerDias(), productos: v.productos, categorias: v.categorias, modificadores: v.modificadores,
      sucursales: (variasS && esGlobal)
        ? sucs.map((su) => ({ sucursal_id: su.id, hora_ini: null, hora_fin: null, menu: null }))
        : sucs.filter((su) => !variasS || estS.get(su.id).inc).map((su) => { const e = estS.get(su.id), c = e.custom && e.ini && e.fin; return { sucursal_id: su.id, hora_ini: c ? e.ini : null, hora_fin: c ? e.fin : null, menu: leerMenuSuc(su.id) }; }), activo: activo.checked }; },
  };
  borrar.addEventListener('click', async () => {
    if (!(await confirmar(`¿Eliminar el turno «${nombre.value.trim() || 'sin nombre'}»? Sus platillos dejan de tener este horario.`, { si: 'Eliminar', peligro: true }))) return;
    if (t.id) hrBorrados.push(t.id);
    hrTarjetas = hrTarjetas.filter((x) => x !== t); d.remove(); item.remove(); hrSelec(hrTarjetas[0] || null); hrBarra(); acActualizar();
  });
  btn.addEventListener('click', () => hrSelec(t));
  if (!edita) for (const x of cuerpo.querySelectorAll('input, select, button')) if (!x.closest('.promo-dias')) x.disabled = true;
  if (!edita) for (const x of cuerpo.querySelectorAll('.promo-dia')) x.disabled = true;
  pintaDias(); resumen(); pintaHijos();
  return t;
}
const hrSnap = () => JSON.stringify({ p: hrTarjetas.map((t) => t.leer()), b: hrBorrados });
const hrSucio = () => hrBase !== null && hrDatos && hrDatos.puede_editar && hrSnap() !== hrBase;
let hrVista = 0;   // sucursal cuyo día se ve en la línea de arriba (0 = el turno tal cual)
function hrSelec(t, sid = null) {
  hrActual = t; hrVista = t && sid ? sid : 0;
  for (const x of hrTarjetas) { x.el.hidden = x !== t; x.marcar(x === t, x === t ? sid : null); }
  hrBarra();
}
/** Línea del día con los turnos y aviso si dos turnos activos se traslapan. */
function hrBarra() {
  const barra = $('hr-barra'); barra.replaceChildren();
  const aviso = $('hr-aviso'); const segs = [];
  const vistas = $('hr-vista'); vistas.replaceChildren();
  const varias = hrDatos.sucursales.length > 1;
  vistas.hidden = !varias;
  if (varias) {
    vistas.append(el('span', 'ayuda', 'Ver el día de:'));
    for (const [id, nom] of [[0, 'Todas las sucursales'], ...hrDatos.sucursales.map((x) => [x.id, x.nombre])]) {
      const c = el('button', 'hr-chip' + (hrVista === id ? ' on' : ''), nom); c.type = 'button';
      c.addEventListener('click', () => { hrVista = id; hrBarra(); });
      vistas.append(c);
    }
  }
  hrTarjetas.forEach((t, i) => {
    const ef = t.efectivo(hrVista);
    if (!ef || !ef.ini || !ef.fin) return;
    const a = hrMin(ef.ini), b = hrMin(ef.fin);
    const tramos = a < b ? [[a, b]] : a > b ? [[a, 1440], [0, b]] : [];
    for (const [x, y] of tramos) {
      const s = el('div', `hr-seg c${i % 4}${t === hrActual ? ' sel' : ''}${t.activo() ? '' : ' off'}`, t.nombre() || 'Turno');
      s.style.left = (x / 1440 * 100) + '%'; s.style.width = ((y - x) / 1440 * 100) + '%';
      s.addEventListener('click', () => hrSelec(t)); barra.append(s);
    }
    if (t.activo()) segs.push({ t, tramos });
  });
  // traslapes entre turnos activos que coinciden en algún día
  const msgs = [];
  for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) {
    const di = segs[i].t.dias(), dj = segs[j].t.dias();
    const comparten = !di.length || !dj.length || di.some((x) => dj.includes(x));
    if (comparten && segs[i].tramos.some(([a, b]) => segs[j].tramos.some(([c, e]) => a < e && c < b))) msgs.push(`«${segs[i].t.nombre() || 'Turno'}» y «${segs[j].t.nombre() || 'Turno'}»`);
  }
  aviso.hidden = !msgs.length;
  aviso.textContent = msgs.length ? `Se traslapan: ${msgs.join(', ')}. En esas horas un platillo marcado en ambos se sirve; no es un error.` : '';
}
function hrPintar() {
  const previo = hrActual ? hrActual.id : null;
  const cont = $('hr-lista'); cont.replaceChildren(); hrTarjetas = []; hrBorrados = []; hrActual = null; cont.className = 'promo-maestro';
  const lat = el('div', 'promo-lateral'), lista = el('div', 'promo-items'), panel = el('div', 'promo-panel');
  const pb = promoBuscador(hrNuevoBtn, () => hrTarjetas);
  lat.append(pb.fila, lista); cont.append(lat, panel); hrUI = { lista, panel, pb };
  for (const h of hrDatos.horarios) { const t = hrTarjeta(h); hrTarjetas.push(t); lista.append(t.item); panel.append(t.el); }
  if (!hrDatos.horarios.length) panel.append(el('p', 'ayuda', hrDatos.puede_editar ? 'Todavía no hay turnos. Crea el primero con «＋ Turno». Mientras no haya, todo se vende todo el día.' : 'Todavía no hay turnos en tu sucursal.'));
  hrSelec(hrTarjetas.find((x) => previo && x.id === previo) || hrTarjetas[0] || null);
  hrNuevoBtn.disabled = !hrDatos.puede_editar;
  hrBase = hrSnap();
}
async function hrCargar() { hrDatos = await pedir(API + 'admin/horarios.php'); hrPintar(); }
async function hrGuardar() {
  $('hr-error').textContent = '';
  try {
    const base = JSON.parse(hrBase);
    for (const id of hrBorrados) await enviarJson(API + 'admin/horarios.php', { accion: 'borrar', id });
    for (const t of hrTarjetas) {
      const x = t.leer(), antes = base.p.find((b) => b.id === t.id);
      if (t.id && antes && JSON.stringify(antes) === JSON.stringify(x)) continue;
      await enviarJson(API + 'admin/horarios.php', { accion: 'guardar', ...x });
    }
    avisar('Horarios guardados');
    await hrCargar();
    return true;
  } catch (err) { $('hr-error').textContent = err.message; return false; }
}
PAG['dlg-horarios'] = { sucio: hrSucio, guardar: hrGuardar };
hrNuevoBtn.addEventListener('click', () => {
  const t = hrTarjeta({ nombre: '', hora_ini: '', hora_fin: '', activo: true }); hrTarjetas.push(t);
  if (hrUI.panel.querySelector(':scope > p.ayuda')) hrUI.panel.replaceChildren();
  hrUI.pb.limpiar(); hrUI.lista.append(t.item); hrUI.panel.append(t.el); hrSelec(t);
  t.el.querySelector('input[type=text]').focus(); acActualizar();
});
$('btn-horarios').addEventListener('click', async () => {
  $('hr-error').textContent = '';
  try { await hrCargar(); } catch (err) { avisar(err.message, true); return; }
  abrirPagina(dlgHorarios, 'btn-horarios');
});
$('hr-cerrar').addEventListener('click', () => dlgHorarios.close());


/* ------------------------------------------------------------------ */
/*  Conjuntos (listas reutilizables de platillos y categorías)         */
/* ------------------------------------------------------------------ */
const dlgConjuntos = $('dlg-conjuntos');
let cnDatos = null, cnTarjetas = [], cnBorrados = [], cnBase = null;

/** Árbol «categoría → platillos». Marcar una categoría incluye todos sus platillos (también los que agregues después);
 *  marcar platillos sueltos incluye solo esos. Desmarcar un platillo de una categoría completa la convierte en platillos sueltos. */
/** Modificadores activos de un platillo que hoy cuentan como marcados (sin limitación guardada = todos). */
function cnVisiblesDe(sm, sp, sc, p, mods) {
  const lim = sm.get(p.id);
  if (!lim) return mods.map((m) => m.id);
  return mods.filter((m) => lim.has(m.id)).map((m) => m.id);
}
function cnArbol(cats, prods, selCats, selProds, selMods, cambio, opts) {
  const sc = new Set(selCats), sp = new Set(selProds), sm = new Map();   // sm: platillo → Set de modificadores que lo limitan
  for (const [k, l] of Object.entries(selMods || {})) { sm.set(Number(k), new Set(l)); sp.add(Number(k)); }
  const visibles = (p, mods) => cnVisiblesDe(sm, sp, sc, p, mods);
  const raiz = el('div', 'cn-arbol');
  const barra = el('div', 'cn-arbol-barra');
  const todo = el('button', 'btn chico', 'Seleccionar todo'); todo.type = 'button';
  const exp = el('button', 'btn chico', 'Expandir categorías'); exp.type = 'button';
  const resumen = el('span', 'ayuda');
  const ayuda = el('span', 'info-i', 'ⓘ'); ayuda.title = 'Marca una categoría para incluir todos sus platillos (también los que agregues después), o abre la categoría y marca platillos sueltos. Dentro de un platillo puedes marcar uno o varios modificadores (por ejemplo «Pastor»): entonces cuenta solo cuando se pide con ese modificador. Sin marcar ninguno, cuenta cualquier versión del platillo. Solo salen los modificadores que el platillo tiene activos.';
  barra.append(todo, exp, ayuda, resumen);
  const lista = el('div', 'cn-arbol-lista'); lista.style.cssText = 'display:flex;flex-direction:column;gap:6px';
  raiz.append(barra, lista);
  const filas = cats.map((c) => {
    const platillos = prods.filter((p) => p.categoria_id === c.id);
    const det = el('details', 'lote-cat');
    const smm = el('summary', 'lote-cat-resumen');
    const marca = document.createElement('input'); marca.type = 'checkbox'; marca.className = 'lote-cat-marca';
    marca.setAttribute('aria-label', 'Toda la categoría ' + c.nombre);
    marca.addEventListener('click', (ev) => ev.stopPropagation());
    marca.addEventListener('change', () => {
      for (const p of platillos) { sp.delete(p.id); sm.delete(p.id); }
      if (marca.checked) sc.add(c.id); else sc.delete(c.id);
      pintar(); cambio();
    });
    const cuenta = el('span', 'chip');
    smm.append(marca, el('span', 'cat-nombre', c.nombre), cuenta); det.append(smm);
    const cuerpo = el('div', 'lote-cat-cuerpo'); cuerpo.dataset.sinSeltodo = '1';
    if (!platillos.length) cuerpo.append(el('p', 'ayuda', 'Esta categoría aún no tiene platillos.'));
    // una categoría completa pasa a platillos sueltos en cuanto se toca un platillo o modificador (los demás quedan marcados)
    const descomponer = () => { if (sc.has(c.id)) { sc.delete(c.id); for (const q of platillos) sp.add(q.id); } };
    const casillas = platillos.map((p) => {
      const mods = p.modificadores || [];
      const x = document.createElement('input'); x.type = 'checkbox';
      const chipP = el('span', 'chip cn-plato-chip');
      let nodo, cuerpoMods = null;
      if (mods.length) {
        nodo = el('details', 'cn-plato');
        const r = el('summary', 'cn-plato-resumen'); x.addEventListener('click', (ev) => ev.stopPropagation());
        r.append(x, el('span', '', p.nombre), chipP); nodo.append(r);
        cuerpoMods = el('div', 'cn-mods'); cuerpoMods.dataset.sinSeltodo = '1';
        const todoM = el('button', 'cn-mini', 'Deseleccionar todo'); todoM.type = 'button'; todoM.dataset.todoMods = '1';
        todoM.addEventListener('click', () => {
          descomponer(); sp.add(p.id);
          const fijos = mods.filter((m) => m.defecto).map((m) => m.id);               // los que vienen marcados en el platillo no se pueden quitar
          if (visibles(p, mods).length === mods.length && fijos.length < mods.length) sm.set(p.id, new Set(fijos));   // quedan solo los fijos (o ninguno); el platillo sigue elegido para que se escojan a mano
          else sm.delete(p.id);                                                      // todos marcados = cualquier versión
          pintar(); cambio();
        });
        const cab = el('div', 'cn-mods-cab'); cab.append(el('span', 'ayuda', 'Modificadores con los que cuenta'), todoM); cuerpoMods.append(cab);
        const porGrupo = new Map(); for (const m of mods) porGrupo.set(m.grupo, [...(porGrupo.get(m.grupo) ?? []), m]);
        for (const [g, lm] of porGrupo) {
          const bloque = el('div', 'cn-mods-grupo'); bloque.dataset.sinSeltodo = '1'; bloque.append(el('div', 'cn-mods-titulo', g));
          const fila = el('div', 'cn-mods-fila'); fila.dataset.sinSeltodo = '1';
          for (const m of lm) {
            const f = el('label', 'lote-op'); const y = document.createElement('input'); y.type = 'checkbox'; y.dataset.m = String(m.id);
            y.addEventListener('change', () => {
              const eraCompleta = sc.has(c.id); descomponer();
              const estabaElegido = sp.has(p.id) || eraCompleta; sp.add(p.id);
              // lo marcado ahora: si el platillo ya estaba elegido sin limitar, todos; si apenas se elige con este modificador, solo ese
              const act = new Set([...(estabaElegido ? visibles(p, mods) : []), ...mods.filter((q) => q.defecto).map((q) => q.id)]);
              if (y.checked) act.add(m.id); else act.delete(m.id);
              const ocultos = [...(sm.get(p.id) || [])].filter((id) => !mods.some((q) => q.id === id));
              if (act.size === mods.length) sm.delete(p.id);                         // todos marcados = cualquier versión
              else sm.set(p.id, new Set(act.size ? [...act, ...ocultos] : []));      // ninguno = a escoger a mano (no guarda limitación)
              pintar(); cambio();
            });
            if (m.defecto) { y.disabled = true; f.title = 'Viene marcado por defecto en este platillo, por eso no se puede quitar aquí.'; f.classList.add('cn-fijo'); }
            f.append(y, el('span', '', m.defecto ? m.nombre + ' ★' : m.nombre)); fila.append(f);
          }
          bloque.append(fila); cuerpoMods.append(bloque);
        }
        nodo.append(cuerpoMods);
      } else {
        nodo = el('label', 'lote-op'); nodo.append(x, el('span', '', p.nombre));
      }
      x.addEventListener('change', () => {
        descomponer();
        if (x.checked) {
          sp.add(p.id);
          // en combos: un platillo con modificadores por defecto (★) arranca solo con ellos; con «Seleccionar todo» se abre el resto
          if (opts && opts.soloDefectos && !sm.has(p.id) && mods.some((m) => m.defecto)) sm.set(p.id, new Set(mods.filter((m) => m.defecto).map((m) => m.id)));
        } else { sp.delete(p.id); sm.delete(p.id); }
        if (platillos.every((q) => sp.has(q.id) && !(sm.get(q.id) || new Set()).size)) { sc.add(c.id); for (const q of platillos) sp.delete(q.id); }   // todos marcados = categoría completa
        pintar(); cambio();
      });
      cuerpo.append(nodo); return { p, x, chipP, cuerpoMods };
    });
    det.append(cuerpo); lista.append(det);
    return { c, det, marca, cuenta, casillas, platillos };
  });
  function pintar() {
    for (const { c, marca, cuenta, casillas, platillos } of filas) {
      const completa = sc.has(c.id), sueltos = platillos.filter((p) => sp.has(p.id)).length;
      marca.checked = completa; marca.indeterminate = !completa && sueltos > 0;
      for (const { p, x, chipP, cuerpoMods } of casillas) {
        const lim = sm.get(p.id) || new Set();
        const elegido = completa || sp.has(p.id);
        x.checked = elegido;
        const marcados = new Set(elegido ? [...visibles(p, p.modificadores || []), ...(p.modificadores || []).filter((m) => m.defecto).map((m) => m.id)] : []);
        if (chipP) {
          const nombres = (p.modificadores || []).filter((m) => lim.has(m.id)).map((m) => m.nombre);
          const sinLimite = !sm.has(p.id);
          const apagados = sm.has(p.id) && lim.size > 0 && nombres.length === 0;   // lo guardado son modificadores hoy apagados: se conserva y vuelve a valer al encenderlos
          chipP.textContent = completa ? '' : !elegido ? `${p.modificadores.length} modificador${p.modificadores.length === 1 ? '' : 'es'}` : nombres.length ? 'Solo con ' + nombres.join(', ') : apagados ? 'Limitado a modificadores apagados' : sinLimite ? 'Cualquier versión' : 'Ninguno marcado: cuenta cualquier versión';
          chipP.classList.toggle('activo', !completa && elegido);
        }
        if (cuerpoMods) {
          for (const y of cuerpoMods.querySelectorAll('input[data-m]')) { y.checked = marcados.has(Number(y.dataset.m)); }
          const tm = cuerpoMods.querySelector('[data-todo-mods]');
          if (tm) { tm.textContent = marcados.size === (p.modificadores || []).length && elegido ? 'Deseleccionar todo' : 'Seleccionar todo'; }
        }
      }
      cuenta.textContent = completa ? 'Toda la categoría' : sueltos ? `${sueltos} de ${platillos.length}` : 'Ninguno';
      cuenta.classList.toggle('activo', completa || sueltos > 0);
    }
    const nc = sc.size, np = sp.size;
    resumen.textContent = nc || np ? [nc ? `${nc} categoría${nc === 1 ? '' : 's'}` : '', np ? `${np} platillo${np === 1 ? '' : 's'} suelto${np === 1 ? '' : 's'}` : ''].filter(Boolean).join(' + ') : 'Nada elegido';
    exp.textContent = filas.some((f) => !f.det.open) ? 'Expandir categorías' : 'Colapsar categorías';
  }
  todo.addEventListener('click', () => {
    const on = !(filas.length && filas.every((f) => sc.has(f.c.id)));
    sc.clear(); sp.clear(); sm.clear(); if (on) for (const f of filas) sc.add(f.c.id);
    pintar(); cambio();
  });
  exp.addEventListener('click', () => { const abrir = filas.some((f) => !f.det.open); for (const f of filas) f.det.open = abrir; pintar(); });
  for (const f of filas) f.det.addEventListener('toggle', () => pintar());
  pintar();
  const mods = () => { const r = {}; for (const [k, v] of sm) if (v.size && sp.has(k)) r[k] = [...v]; return r; };
  return { el: raiz, leer: () => ({ categorias: [...sc], productos: [...sp], modificadores: mods() }), nombres: () => [...filas.filter((f) => sc.has(f.c.id)).map((f) => f.c.nombre), ...filas.flatMap((f) => f.platillos.filter((p) => sp.has(p.id)).map((p) => p.nombre))] };
}

function cnTarjeta(k) {
  const cambio = () => { resumen(); acActualizar(); };
  const d = el('div', 'promo-editor');
  const item = el('button', 'promo-item'); item.type = 'button'; const tt = el('span', 'promo-item-nombre'); const rs = el('span', 'promo-item-sub'); item.append(tt, rs);
  const cuerpo = el('div', 'promo-cuerpo');
  const nombre = document.createElement('input'); nombre.type = 'text'; nombre.maxLength = 60; nombre.value = k.nombre || ''; nombre.placeholder = 'Ej. Tacos';
  const ln = el('label', 'promo-campo'); const msgNombre = el('span', 'campo-msg'); msgNombre.hidden = true; ln.append(el('span', 'fa-et', 'Nombre'), nombre, msgNombre);
  const arbol = cnArbol(cnDatos.categorias, cnDatos.productos, k.categorias || [], k.productos || [], k.modificadores || {}, cambio);
  cuerpo.append(ln, arbol.el);
  // Lista propia por sucursal: sustituye a la global en esa sucursal
  const propias = [];
  let resPropias = null;
  if (cnDatos.sucursales.length > 1) {
    const ds = el('details', 'desplegable'); const sms = el('summary'); const t2 = el('span', 'desp-titulo', 'Distinto en algunas sucursales'); const r2 = el('span', 'desp-resumen ayuda');
    const tip = el('span', 'info-i', 'ⓘ'); tip.title = 'Por omisión todas las sucursales usan la lista de arriba. Activa una sucursal para darle su propia lista (sustituye a la de arriba solo ahí).'; t2.append(tip);
    sms.append(t2, r2); ds.append(sms);
    const cs = el('div', 'desp-cuerpo');
    for (const s of cnDatos.sucursales) {
      const ya = (k.por_sucursal || {})[s.id];
      const caja = el('div', 'cn-suc');
      const on = document.createElement('input'); on.type = 'checkbox'; on.checked = !!ya;
      const sw = el('label', 'switch'); sw.append(on, el('span', 'slider'), el('span', '', s.nombre + ' usa su propia lista'));
      const a2 = cnArbol(cnDatos.categorias, cnDatos.productos, ya ? ya.categorias : [], ya ? ya.productos : [], ya ? ya.modificadores : {}, cambio);
      const interior = el('div', 'cn-suc'); interior.append(a2.el); interior.hidden = !on.checked;
      on.addEventListener('change', () => { interior.hidden = !on.checked; cambio(); });
      caja.append(sw, interior); cs.append(caja);
      propias.push({ id: s.id, on, a2 });
    }
    ds.append(cs); cuerpo.append(ds);
    resPropias = () => { const n = propias.filter((x) => x.on.checked).length; r2.textContent = n ? n + ' con lista propia' : 'Todas usan la misma'; };
  }
  const uso = el('p', 'ayuda', (k.usado_en || []).length ? 'Lo usan: ' + k.usado_en.join(', ') : 'Todavía no lo usa ninguna promoción.');
  const borrar = el('button', 'btn peligro chico', 'Eliminar conjunto'); borrar.type = 'button';
  cuerpo.append(uso, borrar); d.append(cuerpo);
  const resumen = () => {
    const v = arbol.leer();
    tt.textContent = nombre.value.trim() || 'Nuevo conjunto';
    rs.textContent = `${v.categorias.length} categoría${v.categorias.length === 1 ? '' : 's'} · ${v.productos.length} platillo${v.productos.length === 1 ? '' : 's'} suelto${v.productos.length === 1 ? '' : 's'}`;
    if (resPropias) resPropias();
  };
  const msgArbol = el('p', 'campo-msg'); msgArbol.hidden = true; arbol.el.before(msgArbol);
  const limpiar = () => { nombre.classList.remove('campo-error'); msgNombre.hidden = true; msgArbol.hidden = true; };
  nombre.addEventListener('input', () => { limpiar(); cambio(); });
  const t = {
    id: k.id || null, el: d, item,
    /** Revisa lo obligatorio antes de guardar: marca el campo en rojo, abre la tarjeta y devuelve el aviso (o null si está completo). */
    validar: () => {
      limpiar();
      const v = arbol.leer();
      if (!nombre.value.trim()) { nombre.classList.add('campo-error'); msgNombre.textContent = 'Falta el nombre del conjunto.'; msgNombre.hidden = false; cnSelec(t); nombre.focus(); return 'Falta el nombre de un conjunto.'; }
      if (!v.categorias.length && !v.productos.length) { msgArbol.textContent = 'Elige al menos una categoría o un platillo.'; msgArbol.hidden = false; cnSelec(t); return `El conjunto «${nombre.value.trim()}» no tiene nada elegido.`; }
      return null;
    },
    leer: () => {
      const por = {}; for (const x of propias) if (x.on.checked) por[x.id] = x.a2.leer();
      const v = arbol.leer();
      return { id: t.id, nombre: nombre.value.trim(), productos: v.productos, categorias: v.categorias, modificadores: v.modificadores, por_sucursal: por };
    },
    coincide: (q) => [nombre.value, ...arbol.nombres()].some((x) => cnSin(x).includes(q)),
    usado: k.usado_en || [],
  };
  borrar.addEventListener('click', async () => {
    const aviso = t.usado.length ? ` Se quitará de: ${t.usado.join(', ')}.` : '';
    if (!(await confirmar(`¿Eliminar el conjunto «${nombre.value.trim() || 'sin nombre'}»?${aviso}`, { si: 'Eliminar', peligro: true }))) return;
    if (t.id) cnBorrados.push(t.id);
    cnTarjetas = cnTarjetas.filter((x) => x !== t); d.remove(); item.remove(); cnSelec(cnTarjetas[0] || null); cnBarra(); acActualizar();
  });
  item.addEventListener('click', () => cnSelec(t));
  resumen();
  return t;
}
const cnSin = (t) => String(t).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
/** Fila «buscador + ＋ Nuevo» de la lista lateral (igual que Insumos); filtra los ítems por su texto. */
function promoBuscador(btnNuevo, tarjetas) {
  const buscar = document.createElement('input'); buscar.type = 'search'; buscar.className = 'ins-busca'; buscar.placeholder = 'Buscar…'; buscar.setAttribute('aria-label', 'Buscar'); buscar.autocomplete = 'off';
  const fila = el('div', 'ins-fila-busca'); fila.append(buscar, btnNuevo);
  const aplicar = () => { const q = sinAcentos(buscar.value.trim()); for (const t of tarjetas()) t.item.hidden = !!q && !sinAcentos(t.item.textContent).includes(q); };
  buscar.addEventListener('input', aplicar);
  return { fila, buscar, aplicar, limpiar: () => { buscar.value = ''; aplicar(); } };
}
let cnUI = null, cnActual = null;
const cnBtnNuevo = $('cn-nuevo');   // referencia fija: la lista se repinta y el botón sale del DOM
/** Muestra el editor del conjunto elegido (los demás quedan ocultos). */
function cnSelec(t) {
  cnActual = t;
  for (const x of cnTarjetas) { x.el.hidden = x !== t; x.item.classList.toggle('sel', x === t); }
  if (cnUI) cnUI.vacio.hidden = !!t || cnTarjetas.length > 0;
}
/** Buscador de la lista lateral: filtra por nombre y por lo que contiene el conjunto. */
function cnBarra() {
  const q = cnSin(cnUI ? cnUI.buscar.value.trim() : '');
  let visibles = 0;
  for (const t of cnTarjetas) { const ok = !q || t.coincide(q); t.item.hidden = !ok; if (ok) visibles++; }
  if (!cnUI) return;
  cnUI.sin.hidden = !(cnTarjetas.length && !visibles);
}
const cnSnap = () => JSON.stringify({ p: cnTarjetas.map((t) => t.leer()), b: cnBorrados });
const cnSucio = () => cnBase !== null && cnSnap() !== cnBase;
function cnPintar() {
  const previo = cnActual ? cnActual.id : null;
  const cont = $('cn-lista'); cont.replaceChildren(); cnTarjetas = []; cnBorrados = []; cnActual = null; cont.className = 'promo-maestro';
  const lat = el('div', 'promo-lateral'), lista = el('div', 'promo-items'), panel = el('div', 'promo-panel');
  const buscar = document.createElement('input'); buscar.type = 'search'; buscar.className = 'ins-busca'; buscar.placeholder = 'Buscar…'; buscar.title = 'Busca por nombre o por lo que contiene'; buscar.setAttribute('aria-label', 'Buscar conjunto'); buscar.autocomplete = 'off';
  buscar.addEventListener('input', () => cnBarra());
  const nuevo = cnBtnNuevo; nuevo.hidden = false;
  const fila = el('div', 'ins-fila-busca'); fila.append(buscar, nuevo);   // buscador + ＋ Conjunto, como en Insumos
  const sin = el('p', 'ayuda', 'Ningún conjunto coincide con la búsqueda.'); sin.hidden = true;
  const vacio = el('p', 'ayuda', 'Todavía no hay conjuntos. Crea el primero con «＋ Conjunto».'); vacio.hidden = true;
  lat.append(fila, sin, lista); cont.append(lat, panel); cnUI = { lista, panel, buscar, sin, vacio };
  panel.append(vacio);
  for (const k of cnDatos.conjuntos) { const t = cnTarjeta(k); cnTarjetas.push(t); lista.append(t.item); panel.append(t.el); }
  cnSelec(cnTarjetas.find((x) => previo && x.id === previo) || cnTarjetas[0] || null);
  const edita = cnDatos.puede_editar;
  cnBarra();
  for (const x of dlgConjuntos.querySelectorAll('input:not(.ins-busca), button.peligro, #cn-nuevo')) x.disabled = !edita;
  cnBase = cnSnap();
}
async function cnCargar() { cnDatos = await pedir(API + 'admin/conjuntos.php'); cnPintar(); }
async function cnGuardar() {
  $('cn-error').textContent = '';
  try {
    // primero se revisa TODO lo obligatorio; si falta algo no se guarda nada (así no queda a medias)
    for (const t of cnTarjetas) {
      const falta = t.validar();
      if (falta) { $('cn-error').textContent = falta; avisar(falta + ' Completa los campos marcados en rojo.', true); t.el.scrollIntoView({ block: 'center', behavior: 'smooth' }); return false; }
    }
    const base = JSON.parse(cnBase);
    for (const id of cnBorrados) await enviarJson(API + 'admin/conjuntos.php', { accion: 'borrar', id });
    for (const t of cnTarjetas) {
      const x = t.leer(), antes = base.p.find((b) => b.id === t.id);
      if (t.id && antes && JSON.stringify(antes) === JSON.stringify(x)) continue;
      await enviarJson(API + 'admin/conjuntos.php', { accion: 'guardar', ...x });
    }
    $('cn-error').textContent = '';
    avisar('Conjuntos guardados');
    await cnCargar();
    return true;
  } catch (err) { $('cn-error').textContent = err.message; avisar(err.message, true); return false; }
}
PAG['dlg-conjuntos'] = { sucio: cnSucio, guardar: cnGuardar };
cnBtnNuevo.addEventListener('click', () => {
  const t = cnTarjeta({ nombre: '' }); cnTarjetas.push(t);
  if (cnUI.buscar.value) { cnUI.buscar.value = ''; }
  cnUI.lista.append(t.item); cnUI.panel.append(t.el); cnSelec(t); cnBarra(); acActualizar();
  const ent = t.el.querySelector('input[type=text]'); if (ent) ent.focus();
});
$('btn-conjuntos').addEventListener('click', async () => {
  $('cn-error').textContent = '';
  try { await cnCargar(); } catch (err) { avisar(err.message, true); return; }
  abrirPagina(dlgConjuntos, 'btn-conjuntos');
});
$('cn-cerrar').addEventListener('click', () => dlgConjuntos.close());


/* ------------------------------------------------------------------ */
/*  Cupones                                                             */
/* ------------------------------------------------------------------ */
const dlgCupones = $('dlg-cupones');
let cuDatos = null, cuTarjetas = [], cuBorrados = [], cuBase = null;

function cuTarjeta(k) {
  const cambio = () => { resumen(); acActualizar(); };
  const d = el('details', 'desplegable promo-tarjeta');
  const sm = el('summary'); const tt = el('span', 'desp-titulo'); const rs = el('span', 'desp-resumen ayuda'); sm.append(tt, rs); d.append(sm);
  const cuerpo = el('div', 'desp-cuerpo');
  const campo = (txt, nodo, tip) => { const l = el('label', 'promo-campo'); const t = el('span', 'fa-et', txt); if (tip) { const i = el('span', 'tip', 'i'); i.tabIndex = 0; i.dataset.tip = tip; t.append(i); } l.append(t, nodo); return l; };
  const num = (v, min, max, step = '1') => { const i = document.createElement('input'); i.type = 'number'; i.min = min; i.max = max; i.step = step; i.value = v; i.inputMode = 'decimal'; return i; };
  const codigo = document.createElement('input'); codigo.type = 'text'; codigo.maxLength = 20; codigo.className = 'cu-codigo'; codigo.value = k.codigo || ''; codigo.placeholder = 'Ej. VERANO10'; codigo.autocapitalize = 'characters';
  const gen = el('button', 'btn chico', 'Generar'); gen.type = 'button';
  gen.addEventListener('click', () => { const L = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; codigo.value = Array.from(crypto.getRandomValues(new Uint8Array(6)), (x) => L[x % L.length]).join(''); cambio(); });
  const filaCodigo = el('div', 'cj-com-campos'); filaCodigo.append(campo('Código', codigo, 'Lo que escribe el cliente o el personal. Solo letras y números; no importa si es mayúscula o minúscula.'), gen);
  const nombre = document.createElement('input'); nombre.type = 'text'; nombre.maxLength = 60; nombre.value = k.nombre || ''; nombre.placeholder = 'Ej. Promo de verano';
  const tipo = document.createElement('select'); for (const [v, t] of [['pct', 'Porcentaje (%)'], ['monto', 'Monto fijo ($)']]) { const o = el('option', '', t); o.value = v; tipo.append(o); } tipo.value = k.tipo || 'pct';
  const valor = num(k.valor ?? '', 0, 100000, '0.01'); const minimo = num(k.minimo || '', 0, 1000000, '0.01');
  const filaValor = el('div', 'cj-com-campos'); filaValor.append(campo('Tipo', tipo), campo('Descuenta', valor, 'Si es porcentaje, de 1 a 100. Si es monto, los pesos que se rebajan (nunca más que lo que cubre el cupón).'), campo('Compra mínima ($)', minimo, 'Opcional: el pedido debe llegar a este monto para que el cupón valga.'));
  const limite = document.createElement('select'); for (const [v, t] of [['ilimitado', 'Ilimitado'], ['uno', 'Un solo uso'], ['max', 'Máximo de usos en total']]) { const o = el('option', '', t); o.value = v; limite.append(o); } limite.value = k.limite || 'ilimitado';
  const maxU = num(k.max_usos ?? '', 1, 1000000); maxU.placeholder = 'Usos';
  const filaLimite = el('div', 'cj-com-campos'); filaLimite.append(campo('Límite de uso', limite, 'Un solo uso: el cupón sirve para un único pedido. Máximo: sirve hasta ese total de pedidos. Un cupón cuyo pedido se cancela o al que se le quita el cupón vuelve a quedar disponible.'), campo('Usos permitidos', maxU));
  const desde = document.createElement('input'); desde.type = 'date'; desde.value = k.desde || ''; const hasta = document.createElement('input'); hasta.type = 'date'; hasta.value = k.hasta || '';
  const vig = el('div', 'cj-com-campos'); vig.append(campo('Vale desde', desde, 'Opcional. Déjalo vacío para que valga desde ya.'), campo('Vale hasta', hasta, 'Opcional. Incluye ese día.'));
  const conj = promoLista('Conjuntos que cubre', (cuDatos.conjuntos || []).map((x) => [x.id, x.nombre]), k.conjuntos || [], 'Todo el pedido (si no eliges nada)', cambio);
  const cats = promoLista('Categorías que cubre', cuDatos.categorias.map((c) => [c.id, c.nombre]), k.categorias || [], 'Todo el pedido (si no eliges nada)', cambio);
  const prods = promoLista('Platillos que cubre', cuDatos.productos.map((x) => [x.id, x.nombre]), k.productos || [], 'Todo el pedido (si no eliges nada)', cambio);
  const sucs = promoLista('Sucursales', cuDatos.sucursales.map((s) => [s.id, s.nombre]), k.id ? (k.sucursales || []) : sucursalesPorDefecto(cuDatos.sucursales), 'Todas', cambio);
  const mods = promoLista('Tipos de pedido', PROMO_MODS, k.modalidades || [], 'Todos', cambio);
  const activo = document.createElement('input'); activo.type = 'checkbox'; activo.checked = k.activo !== false;
  const sw = el('label', 'switch'); sw.append(activo, el('span', 'slider'), el('span', '', 'Cupón activo'));
  const borrar = el('button', 'btn peligro chico', 'Eliminar cupón'); borrar.type = 'button';
  const usos = el('p', 'ayuda', k.id ? `Se ha usado ${k.usos || 0} ${(k.usos || 0) === 1 ? 'vez' : 'veces'}.` : '');
  cuerpo.append(filaCodigo, campo('Nombre', nombre, 'Solo para ti y el reporte; el cliente ve el código.'), filaValor, filaLimite, vig, conj.el, cats.el, prods.el, sucs.el, mods.el, sw, usos, borrar);
  d.append(cuerpo);
  const resumen = () => {
    const c = codigo.value.trim().toUpperCase();
    tt.textContent = c || 'Nuevo cupón';
    const v = tipo.value === 'pct' ? `${valor.value || 0} %` : dinero.format(Number(valor.value) || 0);
    const l = limite.value === 'uno' ? 'un solo uso' : limite.value === 'max' ? `máx. ${maxU.value || '?'} usos` : 'sin límite';
    rs.textContent = `${v} · ${l}${activo.checked ? '' : ' · en pausa'}`;
    maxU.disabled = limite.value !== 'max' || !cuDatos.puede_editar; maxU.closest('label').hidden = limite.value !== 'max';
    d.classList.toggle('promo-pausa', !activo.checked);
  };
  for (const x of [codigo, nombre, tipo, valor, minimo, limite, maxU, desde, hasta, activo]) { x.addEventListener('input', cambio); x.addEventListener('change', cambio); }
  const t = {
    id: k.id || null, el: d,
    leer: () => ({ id: t.id, codigo: codigo.value.trim().toUpperCase(), nombre: nombre.value.trim(), tipo: tipo.value, valor: Number(valor.value), minimo: Number(minimo.value) || 0, limite: limite.value, max_usos: limite.value === 'max' ? Number(maxU.value) : null, desde: desde.value, hasta: hasta.value, conjuntos: conj.leer(), categorias: cats.leer(), productos: prods.leer(), sucursales: sucs.leer(), modalidades: mods.leer(), activo: activo.checked }),
  };
  borrar.addEventListener('click', async () => {
    if (!(await confirmar(`¿Eliminar el cupón ${codigo.value.trim().toUpperCase() || 'sin código'}? (Si ya se usó en pedidos, mejor pausarlo.)`, { si: 'Eliminar', peligro: true }))) return;
    if (t.id) cuBorrados.push(t.id);
    cuTarjetas = cuTarjetas.filter((x) => x !== t); d.remove(); acActualizar();
  });
  resumen();
  return t;
}
const cuSnap = () => JSON.stringify({ a: $('cu-activo').checked, p: cuTarjetas.map((t) => t.leer()), b: cuBorrados });
const cuSucio = () => cuBase !== null && cuSnap() !== cuBase;
function cuPintar() {
  const cont = $('cu-lista'); cont.replaceChildren(); cuTarjetas = []; cuBorrados = [];
  $('cu-activo').checked = cuDatos.activo;
  for (const k of cuDatos.cupones) { const t = cuTarjeta(k); cuTarjetas.push(t); cont.append(t.el); }
  if (!cuDatos.cupones.length) cont.append(el('p', 'ayuda', 'Todavía no hay cupones. Crea el primero con «Nuevo cupón».'));
  const edita = cuDatos.puede_editar;
  for (const x of dlgCupones.querySelectorAll('input, select, button.peligro, button.chico, #cu-nuevo')) if (x.id !== 'cu-cerrar') x.disabled = !edita;
  cuBase = cuSnap();
}
async function cuCargar() { cuDatos = await pedir(API + 'admin/cupones.php'); cuPintar(); }
async function cuGuardar() {
  $('cu-error').textContent = '';
  try {
    const base = JSON.parse(cuBase);
    for (const id of cuBorrados) await enviarJson(API + 'admin/cupones.php', { accion: 'borrar', id });
    for (const t of cuTarjetas) {
      const x = t.leer(), antes = base.p.find((b) => b.id === t.id);
      if (t.id && antes && JSON.stringify(antes) === JSON.stringify(x)) continue;
      const r = await enviarJson(API + 'admin/cupones.php', { accion: 'guardar', ...x });
      if (!x.activo || (antes && antes.activo !== x.activo)) await enviarJson(API + 'admin/cupones.php', { accion: 'pausar', id: r.id, activo: x.activo });
    }
    if ($('cu-activo').checked !== base.a) await enviarJson(API + 'admin/cupones.php', { accion: 'activo', activo: $('cu-activo').checked });
    avisar('Cupones guardados');
    await cuCargar();
    return true;
  } catch (err) { $('cu-error').textContent = err.message; return false; }
}
PAG['dlg-cupones'] = { sucio: cuSucio, guardar: cuGuardar };
$('cu-activo').addEventListener('change', () => acActualizar());
$('cu-nuevo').addEventListener('click', () => {
  const t = cuTarjeta({ activo: true, tipo: 'pct', limite: 'ilimitado' }); cuTarjetas.push(t);
  const cont = $('cu-lista'); if (cont.querySelector('p.ayuda')) cont.replaceChildren();
  cont.append(t.el); t.el.open = true; t.el.scrollIntoView({ block: 'center' }); acActualizar();
});
$('btn-cupones').addEventListener('click', async () => {
  $('cu-error').textContent = '';
  try { await cuCargar(); } catch (err) { avisar(err.message, true); return; }
  abrirPagina(dlgCupones, 'btn-cupones');
});
$('cu-cerrar').addEventListener('click', () => dlgCupones.close());

// Los botones dentro del encabezado de Modificadores no abren ni cierran la sección
for (const b of $('f-mods-det').querySelectorAll('summary button')) b.addEventListener('click', (ev) => ev.preventDefault());

/* Altura real de la barra superior (cambia si el título o los botones pasan a otra línea): lo fijo de cada página se detiene debajo de ella */
{
  const barra = document.querySelector('.barra-panel');
  if (barra && 'ResizeObserver' in window) new ResizeObserver(() => document.documentElement.style.setProperty('--alto-barra-panel', barra.offsetHeight + 'px')).observe(barra);
}


/* ------------------------------------------------------------------ */
/*  Cascada estándar para «Toda la empresa» + sucursales                */
/*  (pedir por mesa, código rápido, caja en pedidos, etc.): la fila de  */
/*  «Toda la empresa» hace de raíz y las sucursales cuelgan de ella.    */
/* ------------------------------------------------------------------ */
(function () {
  function armar(fila) {
    if (fila.dataset.casc) return;
    const lista = document.getElementById(fila.id.replace('-general-fila', '-lista'));
    if (!lista) return;
    fila.dataset.casc = '1';
    fila.classList.add('casc-raiz'); lista.classList.add('casc-hijos');
    const fl = el('span', 'as-flecha', '▾'); const chip = el('span', 'as-chip', '');
    fila.prepend(fl); fila.append(chip);
    lista.classList.add('casc-cerrada'); fl.textContent = '▸';   // estándar: la jerarquía mayor arranca colapsada
    const cajas = () => [...lista.querySelectorAll('input[type="checkbox"]')];
    const sync = () => {
      const c = cajas(), n = c.filter((x) => x.checked).length;
      const tx = !c.length ? '' : n === c.length ? 'Todas' : n ? `${n} de ${c.length}` : 'Ninguna';
      if (chip.textContent !== tx) chip.textContent = tx;
      chip.className = 'as-chip' + (n ? ' on' : '');
    };
    const pegar = () => { const g = parseFloat(getComputedStyle(lista.parentElement).rowGap); lista.style.marginTop = (g > 0 ? -g : 0) + 'px'; };   // la lista queda pegada a su raíz sea cual sea el espacio entre filas
    pegar(); setTimeout(pegar, 600);
    fila.addEventListener('click', (ev) => {
      if (ev.target.closest('input')) return;
      ev.preventDefault();
      const cerrada = lista.classList.toggle('casc-cerrada'); fl.textContent = cerrada ? '▸' : '▾';
    });
    const raizCb = fila.querySelector('input[type="checkbox"]');
    if (raizCb) {   // un clic en la raíz: si todo estaba marcado, desmarca todo; si estaba vacío o parcial, marca todo
      let antes = { on: false, lleno: false }, rehaciendo = false;
      raizCb.addEventListener('click', () => { antes = { on: !raizCb.checked, lleno: !raizCb.checked && cajas().every((x) => x.checked) }; }, true);
      raizCb.addEventListener('change', () => {
        if (rehaciendo) return;
        if (antes.on && !antes.lleno) {   // estaba parcial: en vez de apagar, marca todas
          rehaciendo = true; raizCb.checked = true; raizCb.dispatchEvent(new Event('change', { bubbles: true })); rehaciendo = false;
        }
        for (const x of cajas()) if (x.checked !== raizCb.checked) { x.disabled = false; x.checked = raizCb.checked; x.dispatchEvent(new Event('change', { bubbles: true })); }
        sync();
      });
    }
    lista.addEventListener('change', sync);
    new MutationObserver(sync).observe(lista, { childList: true, subtree: true });
    setInterval(sync, 900);   // casillas marcadas desde el código no avisan
    sync();
  }
  const buscar = () => document.querySelectorAll('label[id$="-general-fila"]').forEach(armar);
  new MutationObserver(buscar).observe(document.body, { childList: true, subtree: true });
  buscar();
})();

/* Dependencias entre ajustes (ver dependeDe en comun.js): lo que solo sirve con otra opción encendida se ve bloqueado, con aviso */
for (const [dest, prin, nombre] of [
  ['cj-detalle', 'cj-turnos', 'Turnos y corte de caja'],
  ['cj-pct-fila', 'cj-propina', 'Propinas'],
  ['cj-propia-fila', 'cj-terminales', 'Registrar la terminal en cada cobro con tarjeta'],
  ['cj-term-desp', 'cj-terminales', 'Registrar la terminal en cada cobro con tarjeta'],
  ['cc-desp', 'cj-control', 'Autorizaciones'],
  ['rv-reglas-sec', 'rv-global', 'Reservaciones'],
  ['rv-hor-sec', 'rv-global', 'Reservaciones'],
  ['rv-cli-sec', 'rv-global', 'Reservaciones'],
  ['oa-cuerpo', 'oa-promo', 'Promociones'],
  ['cp-mods-sec', 'cp-general', 'Permitir que el cliente levante su pedido'],
  ['cp-pestanas', 'cp-general', 'Permitir que el cliente levante su pedido'],
]) dependeDe(dest, prin, nombre);
