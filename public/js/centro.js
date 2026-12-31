/* Centro de ajustes: una sola página con buscador y una lista de áreas a la izquierda.
   Las páginas de «Ajustes» de cada sección se conservan tal cual: aquí se muestran dentro del Centro
   (con su mismo Guardar de la barra superior y el aviso de cambios pendientes). */

// [nombre del área, botón del menú que la abre, página, palabras para el buscador]
const CA_PAGINAS = [
  ['Apertura y cierre', 'btn-jornada-ajustes', 'dlg-jornada-ajustes', 'conteo inventario cierre turno insumos contar'],
  ['Menú', 'btn-menu-ajustes', 'dlg-menu-ajustes', 'recetas horarios turnos desayuno comida cena'],
  ['Ofertas', 'btn-ofertas-ajustes', 'dlg-ofertas-ajustes', 'combos promociones cupones descuentos combinar'],
  ['Inventario', 'btn-inv-ajustes', 'dlg-inv-ajustes', 'descontar caducidad mermas envase resurtido producción recetas obligatorias'],
  ['Cliente', 'btn-pedidos-qr', 'dlg-pedidos-qr', 'qr pedidos por qr pestañas menú celular reservaciones transferencia pago'],
  ['Tomar pedido', 'btn-toma-pedidos', 'dlg-toma-pedidos', 'código rápido mesero mostrador plano mesas pedir por mesa entregadas reservaciones reservar agenda tipos de pedido comer aquí llevar recoger domicilio plato por plato mesa obligatoria envío'],
  ['Caja', 'btn-caja-cfg', 'dlg-caja', 'turnos corte conteo ciego fondo propina terminales cobro descuentos ticket'],
  ['Cocina', 'btn-prioridades', 'dlg-prioridades', 'tiempos prioridad orden comandas lote parrillas semáforo'],
  ['Repartidor', 'btn-reparto-cfg', 'dlg-reparto-ajustes', 'reparto domicilio asignar mensaje aviso cliente envío'],
  ['Sucursales y mesas', 'btn-suc-ajustes', 'dlg-suc-ajustes', 'plano de mesas'],
  ['Empresa', 'btn-empresa-ajustes', 'dlg-empresa-ajustes', 'datos fiscales rfc razón social facturación qr logo colores apariencia'],
];
const CA_DLG = new Set(CA_PAGINAS.map((p) => p[2]));
const caDlg = $('dlg-centro');
const caEmb = { dlg: null, padre: null, sig: null, btn: '' };   // la página de ajustes que está dentro del Centro y dónde vivía
let caSel = '';                                                  // botón del área que se ve ('' = resumen)

const caNorm = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const caVisible = (id) => { const b = $(id); return !!b && !b.hidden && !b.closest('[hidden]'); };
const caDesc = (id) => { const i = $(id) && $(id).querySelector('.info-i'); return i ? i.title : ''; };
const caAreas = () => CA_PAGINAS.filter((p) => caVisible(p[1]));

/** Devuelve la página de ajustes a su lugar de origen (para que siga funcionando fuera del Centro). */
function caDevolver() {
  const d = caEmb.dlg;
  if (!d) return;
  caEmb.dlg = null; caEmb.btn = '';
  if (caEmb.padre && caEmb.padre.isConnected) caEmb.padre.insertBefore(d, caEmb.sig && caEmb.sig.parentNode === caEmb.padre ? caEmb.sig : null);
}

/** Lo llama abrirPagina(): si es una página de ajustes la muestra dentro del Centro y devuelve true. */
function centroMostrar(dlg, idBoton) {
  if (!CA_DLG.has(dlg.id)) return false;
  for (const o of paginasPortal) if (o !== dlg && o !== caDlg && o.open) o.close();
  $('vista-platillos').hidden = true;
  if (caEmb.dlg !== dlg) {
    caDevolver();
    caEmb.dlg = dlg; caEmb.padre = dlg.parentNode; caEmb.sig = dlg.nextSibling;
    $('ca-slot').append(dlg);
  }
  caEmb.btn = idBoton;
  $('ca-q').value = '';
  if (!caDlg.open) caDlg.show();
  if (!dlg.open) dlg.show();
  caSel = idBoton;
  caPintarRiel();
  caVista();
  fijarRuta(idBoton);
  marcarMenu('btn-centro-ajustes');
  window.scrollTo({ top: 0 });
  acActualizar();
  return true;
}

/** Qué se ve a la derecha: resultados de la búsqueda, la página elegida o el resumen de áreas. */
function caVista() {
  const q = $('ca-q').value.trim();
  const pagina = !!caEmb.dlg && caEmb.dlg.open && !q;
  $('ca-slot').hidden = !pagina;
  $('ca-lista').hidden = pagina;
  if (pagina) return;
  if (q) caResultados(q); else caResumen();
}

function caPintarRiel() {
  const riel = $('ca-areas'); riel.replaceChildren();
  const crear = (texto, id, ayuda) => {
    const b = el('button', 'ca-item ca-nav' + (id === caSel ? ' sel activo' : ''));
    b.type = 'button'; b.dataset.ca = id;
    b.append(el('span', '', texto));
    if (ayuda) b.append(el('span', 'info-i', 'ⓘ'));
    if (ayuda) b.lastChild.title = ayuda;
    b.addEventListener('click', () => caIr(id));
    return b;
  };
  riel.append(crear('Todos los ajustes', ''));
  for (const [nombre, btn] of caAreas()) riel.append(crear(nombre, btn, caDesc(btn)));
}

/** Va a un área (o al resumen con ''). El botón original del menú hace la carga de datos y abre la página. */
function caIr(id, destacar) {
  $('ca-q').value = '';
  if (!id) {
    caSel = '';
    for (const o of paginasPortal) if (o !== caDlg && o.open) o.close();
    caDevolver();
    caPintarRiel(); caVista();
    return;
  }
  if (id === caEmb.btn && caEmb.dlg && caEmb.dlg.open) { caSel = id; caPintarRiel(); caVista(); if (destacar) caDestacar(destacar); return; }
  $(id).click();
  if (destacar) caDestacar(destacar);
}

/** Espera a que la página abra, despliega lo que haga falta y marca el ajuste encontrado. */
function caDestacar(elemento) {
  let intentos = 0;
  const t = setInterval(() => {
    if (++intentos > 40) { clearInterval(t); return; }
    if (!caEmb.dlg || !caEmb.dlg.open || !caEmb.dlg.contains(elemento)) return;
    clearInterval(t);
    for (let p = elemento.parentElement; p && p !== caEmb.dlg; p = p.parentElement) if (p.tagName === 'DETAILS') p.open = true;
    elemento.scrollIntoView({ block: 'center', behavior: 'smooth' });
    elemento.classList.add('ca-resalte');
    setTimeout(() => elemento.classList.remove('ca-resalte'), 2200);
  }, 100);
}

function caResumen() {
  const caja = $('ca-lista'); caja.replaceChildren();
  const areas = caAreas();
  if (!areas.length) { caja.append(el('p', 'ayuda', 'No tienes ajustes disponibles.')); return; }
  const rejilla = el('div', 'ca-tarjetas');
  for (const [nombre, btn] of areas) {
    const t = el('button', 'ca-tarj ca-nav'); t.type = 'button'; t.dataset.ca = btn;
    t.append(el('strong', '', nombre), el('span', 'ayuda', caDesc(btn)));
    t.addEventListener('click', () => caIr(btn));
    rejilla.append(t);
  }
  caja.append(rejilla);
}

/** Textos de cada página de ajustes (títulos, etiquetas y ayudas) para poder buscar dentro de ellas. */
function caIndice() {
  const filas = [];
  for (const [nombre, btn, dlgId] of caAreas()) {
    const d = $(dlgId);
    if (!d) continue;
    d.querySelectorAll('.sec-tit h3, .sec-sub, label, summary, legend, h3, h4').forEach((e) => {
      if (e.closest('[hidden]')) return;
      const tip = e.querySelector('.tip');
      let propio = '';
      for (const n of e.childNodes) if (n.nodeType === 3) propio += n.textContent;
      propio = (propio || e.textContent).replace(/\s+/g, ' ').trim();
      if (propio.length < 3 || propio.length > 90) return;
      filas.push({ area: nombre, btn, el: e, texto: propio, ayuda: tip ? tip.dataset.tip || '' : '' });
    });
  }
  return filas;
}

function caResultados(q) {
  const caja = $('ca-lista'); caja.replaceChildren();
  const palabras = caNorm(q).split(/\s+/).filter(Boolean);
  const coincide = (t) => { const n = caNorm(t); return palabras.every((w) => n.includes(w)); };
  const lista = el('div', 'ca-res');
  let hay = 0;
  for (const [nombre, btn, , claves] of caAreas()) {
    if (!coincide(nombre + ' ' + caDesc(btn) + ' ' + claves)) continue;
    hay++;
    lista.append(caFila(nombre, 'Abrir la página de ajustes de ' + nombre, nombre, btn, null, true));
  }
  const vistos = new Set();
  for (const f of caIndice()) {
    if (hay > 40) break;
    if (!coincide(f.texto + ' ' + f.ayuda)) continue;
    const clave = f.btn + '|' + caNorm(f.texto);
    if (vistos.has(clave)) continue;
    vistos.add(clave); hay++;
    lista.append(caFila(f.texto, f.ayuda, f.area, f.btn, f.el, false));
  }
  caja.append(hay ? lista : el('p', 'ayuda ca-vacio', 'No hay ajustes con ese texto.'));
}

function caFila(titulo, ayuda, area, btn, elemento, esPagina) {
  const b = el('button', 'ca-fila ca-nav' + (esPagina ? ' pagina' : '')); b.type = 'button'; b.dataset.ca = btn;
  const t = el('span', 'ca-fila-t');
  t.append(el('strong', '', titulo));
  if (ayuda) t.append(el('span', 'ayuda', ayuda.length > 110 ? ayuda.slice(0, 107) + '…' : ayuda));
  b.append(t, el('span', 'chip', area));
  b.addEventListener('click', () => caIr(btn, elemento || undefined));
  return b;
}

$('ca-q').addEventListener('input', caVista);
$('ca-q').addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') { $('ca-q').value = ''; caVista(); }
  if (ev.key === 'Enter') { const p = $('ca-lista').querySelector('.ca-fila'); if (p) p.click(); }
});

$('btn-centro-ajustes').addEventListener('click', () => {
  caSel = '';
  $('ca-q').value = '';
  abrirPagina(caDlg, 'btn-centro-ajustes');
  caPintarRiel(); caVista();
});

// Al salirse del Centro, la página de ajustes vuelve a su lugar; si se cierra la página, se muestra el resumen.
caDlg.addEventListener('close', () => { caDevolver(); $('ca-slot').hidden = true; $('ca-lista').hidden = false; });
for (const [, , id] of CA_PAGINAS) {
  const d = $(id);
  if (d) d.addEventListener('close', () => { if (caEmb.dlg === d && caDlg.open) { caDevolver(); caSel = ''; caPintarRiel(); caVista(); } });
}


/* =====================================================================
   Buscador del menú lateral: «Ir a» (secciones) + «Ajustes» (páginas y opciones) + salida al Centro de ajustes.
   Reutiliza el índice del Centro (caAreas, caIndice, caNorm). Atajos: Ctrl K o «/».
   ===================================================================== */
const BUS_SIN = {
  'btn-reportes': 'inicio reportes ventas resumen estadisticas dashboard',
  'btn-productos': 'platillo plato platos comida producto carta menu precio foto categoria',
  'btn-extras': 'modificador modificadores extra extras opcion opciones sin queso tamano complemento',
  'btn-inv-recetas': 'receta recetas ingredientes costo porcion',
  'btn-horarios': 'horario horarios turno turnos desayuno comida cena',
  'btn-combos': 'combo combos paquete paquetes',
  'btn-conjuntos': 'conjunto conjuntos lista grupo',
  'btn-promos': 'promocion promociones descuento descuentos oferta ofertas 2x1',
  'btn-cupones': 'cupon cupones codigo descuento',
  'btn-inv-existencias': 'existencias stock cuanto tengo conteo',
  'btn-inv-insumos': 'insumo insumos ingredientes catalogo unidades proveedor',
  'btn-inv-preparados': 'preparado preparados base bases salsa salsas produccion',
  'btn-inv-resurtir': 'resurtir resurtido comprar compras pedir agotado por comprar',
  'btn-inv-proveedores': 'proveedor proveedores compras',
  'btn-inv-mermas': 'merma mermas perdida desperdicio',
  'btn-pago': 'pago pagos transferencia cuenta clabe terminal mercado pago',
  'btn-control': 'descuento descuentos cancelacion cancelaciones cortesia permisos autorizar reembolso',
  'btn-carriles': 'carril carriles cocina estaciones',
  'btn-parrillas': 'parrilla parrillas cocina estacion',
  'btn-sucursales': 'sucursal sucursales direccion horario',
  'btn-plano': 'plano mesas zonas mesa qr',
  'btn-usuarios': 'usuario usuarios persona personas empleado empleados gerente mesero cajero taquero repartidor permisos contrasena acceso',
  'btn-bitacora': 'registro registros actividad bitacora auditoria historial cambios movimientos agotados cancelo reembolso',
  'btn-carga-completa': 'importacion importar carga inicial excel plantilla',
  'btn-centro-ajustes': 'configuracion configurar ajustes preferencias',
};
let busSel = -1;

function busGrupoDe(b) {
  const g = b.closest('.menu-desp');
  if (!g) return '';
  const s = g.querySelector('.nav-sum > span'); if (!s) return '';
  let t = ''; for (const n of s.childNodes) if (n.nodeType === 3) t += n.textContent;
  return t.trim();
}
function busPropio(b) { let t = ''; for (const n of b.childNodes) if (n.nodeType === 3) t += n.textContent; return t.trim(); }

/** Secciones del menú visibles para esta persona (las páginas de «Ajustes» se buscan aparte, con el Centro). */
function busSecciones() {
  const out = [];
  for (const b of document.querySelectorAll('#menu-principal .nav-ico[id^="btn-"]')) {
    if (CA_PAGINAS.some((p) => p[1] === b.id)) continue;
    if (b.hidden || b.closest('[hidden]')) continue;
    const titulo = busPropio(b); if (!titulo) continue;
    const grupo = busGrupoDe(b);
    out.push({ id: b.id, titulo, ruta: grupo, clases: [...b.classList].filter((c) => /^i-/.test(c)), texto: titulo + ' ' + grupo + ' ' + (BUS_SIN[b.id] || '') });
  }
  return out;
}

function busResaltar(texto, palabras) {
  const n = caNorm(texto); const frag = document.createDocumentFragment();
  if (n.length !== texto.length) { frag.append(texto); return frag; }
  const marcas = new Array(texto.length).fill(false);
  for (const w of palabras) { let i = n.indexOf(w); while (i >= 0) { for (let k = i; k < i + w.length; k++) marcas[k] = true; i = n.indexOf(w, i + w.length); } }
  let i = 0;
  while (i < texto.length) { let j = i; while (j < texto.length && marcas[j] === marcas[i]) j++; const trozo = texto.slice(i, j); if (marcas[i]) { const m = document.createElement('mark'); m.textContent = trozo; frag.append(m); } else frag.append(trozo); i = j; }
  return frag;
}
function busPuntaje(titulo, palabras) {
  const t = caNorm(titulo); let p = 0;
  for (const w of palabras) { if (t.startsWith(w)) p += 3; else if (t.split(/\s+/).some((x) => x.startsWith(w))) p += 2; else if (t.includes(w)) p += 1; }
  return p;
}

function busCerrar() {
  const r = $('bus-res'); r.hidden = true; r.replaceChildren(); busSel = -1;
  $('bus-q').setAttribute('aria-expanded', 'false');
  document.body.classList.remove('bus-flotante');
}
function busPosicion() {
  const r = $('bus-res'), c = $('bus-q').closest('.bus-caja').getBoundingClientRect();
  const compacto = document.body.classList.contains('menu-compacto') && window.innerWidth > 900;
  r.style.left = (compacto ? c.left : c.left) + 'px';
  r.style.top = (c.bottom + 6) + 'px';
  r.style.width = (compacto ? 320 : Math.max(c.width, 300)) + 'px';
}
function busElegir(i) {
  const filas = [...$('bus-res').querySelectorAll('.bus-r')];
  filas.forEach((f, k) => { f.classList.toggle('sel', k === i); f.setAttribute('aria-selected', String(k === i)); });
  busSel = i; if (filas[i]) filas[i].scrollIntoView({ block: 'nearest' });
}
function busIrACentro(q) {
  $('btn-centro-ajustes').click();
  $('ca-q').value = q; caVista();
}

function busPintar() {
  const q = $('bus-q').value.trim();
  const r = $('bus-res');
  if (!q) { busCerrar(); if (document.activeElement === $('bus-q')) {} return; }
  const palabras = caNorm(q).split(/\s+/).filter(Boolean);
  const todas = (t) => { const n = caNorm(t); return palabras.every((w) => n.includes(w)); };
  const filas = [];   // { grupo, titulo, ruta, clases, accion }
  const ir = busSecciones().filter((x) => todas(x.texto)).map((x) => ({ ...x, p: busPuntaje(x.titulo, palabras) })).sort((a, b) => b.p - a.p).slice(0, 6);
  for (const x of ir) filas.push({ grupo: 'Ir a', titulo: x.titulo, ruta: x.ruta, clases: x.clases, accion: () => $(x.id).click() });
  const aj = [];
  for (const [nombre, btn, , claves] of caAreas()) if (todas(nombre + ' ' + caDesc(btn) + ' ' + claves)) aj.push({ titulo: 'Ajustes de ' + nombre, ruta: 'Centro de ajustes', p: busPuntaje(nombre, palabras) + 1, accion: () => caIr(btn) });
  const vistos = new Set();
  for (const f of caIndice()) {
    if (!todas(f.texto + ' ' + f.ayuda)) continue;
    const k = f.btn + '|' + caNorm(f.texto); if (vistos.has(k)) continue; vistos.add(k);
    aj.push({ titulo: f.texto.replace(/\s+[iⓘ]$/, ''), ruta: f.area + ' · Ajustes', p: busPuntaje(f.texto, palabras), accion: () => caIr(f.btn, f.el) });
  }
  aj.sort((a, b) => b.p - a.p);
  for (const x of aj.slice(0, 6)) filas.push({ grupo: 'Ajustes', titulo: x.titulo, ruta: x.ruta, clases: ['i-centro'], accion: x.accion });

  r.replaceChildren();
  let grupoActual = '';
  filas.forEach((f) => {
    if (f.grupo !== grupoActual) { grupoActual = f.grupo; r.append(el('div', 'bus-g', f.grupo)); }
    const b = el('button', 'bus-r'); b.type = 'button'; b.setAttribute('role', 'option');
    const ico = el('span', 'r-ico ' + (f.clases || []).join(' ')); ico.setAttribute('aria-hidden', 'true');
    const t = el('span', 'r-t'); const s = el('span'); s.append(busResaltar(f.titulo, palabras)); t.append(s);
    if (f.ruta) t.append(el('small', '', f.ruta));
    b.append(ico, t);
    b.addEventListener('mousedown', (ev) => ev.preventDefault());
    b.addEventListener('click', () => { busCerrar(); $('bus-q').value = ''; $('bus-q').blur(); if (typeof menuAbierto === 'function') menuAbierto(false); f.accion(); });
    r.append(b);
  });
  if (!filas.length) r.append(el('div', 'bus-vacio', 'Sin resultados para «' + q + '»'));
  const pie = el('div', 'bus-pie'); const bp = el('button', 'bus-r'); bp.type = 'button'; bp.setAttribute('role', 'option');
  const ico = el('span', 'r-ico i-centro'); ico.setAttribute('aria-hidden', 'true');
  bp.append(ico, el('span', 'r-t', filas.length ? 'Ver todo sobre «' + q + '» en el Centro de ajustes' : 'Buscar «' + q + '» en el Centro de ajustes'));
  bp.addEventListener('mousedown', (ev) => ev.preventDefault());
  bp.addEventListener('click', () => { busCerrar(); $('bus-q').value = ''; $('bus-q').blur(); if (typeof menuAbierto === 'function') menuAbierto(false); busIrACentro(q); });
  pie.append(bp); r.append(pie);
  r.querySelectorAll('.bus-r').forEach((f, k) => f.addEventListener('mouseenter', () => busElegir(k)));
  r.hidden = false; $('bus-q').setAttribute('aria-expanded', 'true');
  busPosicion(); busElegir(0);
}

function busAbrirEntrada() {
  if (document.body.classList.contains('menu-compacto') && window.innerWidth > 900) {
    const c = $('bus-lupa').getBoundingClientRect();
    document.body.classList.add('bus-flotante');
    const caja = $('bus-q').closest('.bus-caja'); caja.style.top = c.top + 'px';
  }
  $('bus-q').focus();
}

$('bus-q').addEventListener('input', busPintar);
$('bus-q').addEventListener('focus', () => { if ($('bus-q').value.trim()) busPintar(); });
$('bus-q').addEventListener('blur', () => { setTimeout(() => { if (document.activeElement !== $('bus-q')) busCerrar(); }, 120); });
$('bus-q').addEventListener('keydown', (ev) => {
  const filas = [...$('bus-res').querySelectorAll('.bus-r')];
  if (ev.key === 'ArrowDown') { ev.preventDefault(); if (filas.length) busElegir((busSel + 1) % filas.length); }
  else if (ev.key === 'ArrowUp') { ev.preventDefault(); if (filas.length) busElegir((busSel - 1 + filas.length) % filas.length); }
  else if (ev.key === 'Enter') { ev.preventDefault(); if (filas[busSel]) filas[busSel].click(); }
  else if (ev.key === 'Escape') { ev.preventDefault(); $('bus-q').value = ''; busCerrar(); $('bus-q').blur(); }
});
$('bus-lupa').addEventListener('click', busAbrirEntrada);
window.addEventListener('resize', () => { if (!$('bus-res').hidden) busPosicion(); });
document.addEventListener('keydown', (ev) => {
  const escribiendo = /^(INPUT|TEXTAREA|SELECT)$/.test((ev.target.tagName || '')) || ev.target.isContentEditable;
  const atajo = ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'k') || (ev.key === '/' && !escribiendo && !ev.ctrlKey && !ev.metaKey && !ev.altKey);
  if (!atajo || !$('menu-principal') || !$('menu-principal').offsetParent && window.innerWidth > 900) return;
  if (document.querySelector('dialog[open]:not(.pagina)')) return;   // no se cruza con ventanas modales
  ev.preventDefault();
  if (window.innerWidth <= 900 && typeof menuAbierto === 'function') menuAbierto(true);
  busAbrirEntrada();
});
