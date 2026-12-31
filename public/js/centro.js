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
