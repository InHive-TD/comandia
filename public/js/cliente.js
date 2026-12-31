/**
 * Pantalla del cliente (QR): arma su pedido, lo envía y lo sigue en tiempo real.
 * Cada pedido tiene una "clave" creada en este celular y guardada en localStorage:
 * por eso, aunque recargue o cierre la página, sigue viendo sus pedidos.
 * Puede tener varios pedidos a la vez; cada uno con varios platos.
 */

const API = 'api/';

/* Datos de pago por transferencia: vienen de la configuración de la sucursal (panel de administración). */
const $ = (id) => document.getElementById(id);
const ESTADO_ITEM = { pendiente: 'Pendiente', preparando: 'Preparando', listo: 'Listo' };
const CLAVE_LS = 'taqueria_pedidos';
const TERMINADOS = ['entregada', 'cancelada'];

let menu = [];
let categoriaActiva = 0;
let interfaz = 'clasica';   // clasica | mosaico | panel (la elige el administrador en Ajustes de cliente)
let catElegida = false;     // solo en «mosaico»: false = se ven las categorías; true = los platillos de la categoría activa
const PALETA_CAT = [['#F5C4B3', '#712B13'], ['#B5D4F4', '#0C447C'], ['#F4C0D1', '#72243E'], ['#FAC775', '#633806'], ['#C0DD97', '#27500A'], ['#CECBF6', '#3C3489'], ['#9FE1CB', '#085041'], ['#D1D1D1', '#2C2C2C']];
function aplicarInterfaz() {
  const v = $('vista-pedido');
  v.classList.remove('ui-mosaico', 'ui-panel', 'ui-app');
  document.body.classList.toggle('ui-app', interfaz === 'app');
  if (interfaz !== 'clasica') v.classList.add('ui-' + interfaz);
  v.dataset.vista = interfaz === 'mosaico' && !catElegida ? 'cats' : 'platos';
}
let combosMenu = [];            // combos que se pueden pedir ahora en esta sucursal
let porIdCmb = new Map();
let carrito = [];                 // [{producto, extras, cantidad, notas, plato}]
let claves = [];                  // claves de los pedidos de este celular
let ordenes = [];                 // última vista de cada pedido (del servidor)
let buscados = [];                // pedidos consultados por número + nombre (solo lectura): [{q}]
let ordenesBuscadas = [];         // su última vista
let destino = null;               // pedido al que se le agrega (null = pedido nuevo)
let claveNueva = null;            // clave del pedido nuevo mientras se envía
let modalidad = 'aqui';
let pedidosActivos = true;        // ¿el cliente puede levantar su pedido aquí? (si no, solo ve el menú)
let sucursalesNegocio = [];       // [{id, nombre, pedidos}]
const cuando = montarCuando($('cuando'));
const actualizarEspera = montarEspera($('espera-previa'), API + 'cliente/espera.php', () => ({
  modalidad,
  unidades: carrito.reduce((n, l) => n + l.cantidad, 0),
  agendado: Object.keys(cuando.datos()).length > 0,
  oculto: !!destino,
}));
cuando.onChange = actualizarEspera;
const esTodo = (m) => m === 'recoger' || m === 'domicilio';   // se deciden para TODO el pedido (no por plato)
let envioDom = 0; let envioGratisDesde = 0;  // costo de envío fijo de la sucursal
let modalidadesOk = ['aqui', 'llevar', 'recoger'];   // tipos de pedido que esta sucursal ofrece
let mixtoOk = false;                                  // ¿se puede elegir plato por plato (uno aquí y otro para llevar)?
const platosLlevar = new Set();                       // platos marcados «para llevar» dentro de un pedido para comer aquí
const mixtoPosible = () => mixtoOk && (destino ? destino.modalidad === 'aqui' : modalidad === 'aqui');
const esLlevar = (n) => mixtoPosible() && platosLlevar.has(n);
let mesasSuc = [];                                    // mesas activas de esta sucursal
let modoMesa = 'opcional';                            // 'no' | 'opcional' | 'obligatoria' (lo decide el negocio)
const mesaVisible = () => modalidad === 'aqui' && !destino && mesasSuc.length > 0 && modoMesa !== 'no';
const mesaObligatoria = () => mesaVisible() && modoMesa === 'obligatoria';
const campoMesa = crearCampoMesa($('mesa'), $('mesa-plano-btn'), () => actualizarMesaCliente(), { bloquear: true });
/* El nombre es opcional si ya se eligió mesa; para llevar o recoger siempre se pide (la orden se entrega por nombre). */
const nombreOpcional = () => mesaVisible() && ($('mesa').value !== '' || modoMesa === 'obligatoria');
function actualizarMesaCliente() {
  const ver = mesaVisible();
  $('mesa-fila').hidden = !ver;
  if (!ver) $('mesa').value = '';
  campoMesa.refrescar();
  const op = nombreOpcional();
  $('mesa-rotulo').textContent = mesaObligatoria() ? 'Mesa (obligatoria)' : 'Mesa';
  $('cliente-rotulo').textContent = op ? 'Nombre (opcional)' : 'Nombre';
  $('cliente').placeholder = op ? 'Opcional' : 'Obligatorio';
}
function aplicarMesas(suc) {
  mesasSuc = Array.isArray(suc.mesas) ? suc.mesas : [];
  modoMesa = suc.mesa || 'opcional';
  campoMesa.poner({ mesas: mesasSuc, zonas: suc.zonas, plano: suc.plano }, 'Elige tu mesa…');
  const deLaDireccion = new URLSearchParams(location.search).get('mesa');   // QR de una mesa: /…?mesa=ID
  if (deLaDireccion && mesasSuc.some((m) => String(m.id) === deLaDireccion)) { $('mesa').value = deLaDireccion; campoMesa.refrescar(); }
  actualizarMesaCliente();
  iniciarReservas();
  aplicarQrMesa();
}
/* QR de una mesa (/…?qm=CÓDIGO): el servidor dice a qué mesa pertenece y si la mesa/el tipo de pedido quedan fijos.
   Si el código ya no sirve, se avisa y el menú sigue funcionando como siempre. */
let mesaQr = null;
async function aplicarQrMesa() {
  const qm = new URLSearchParams(location.search).get('qm');
  if (!qm) return;
  let r = null;
  try { r = await pedir(API + 'cliente/mesa.php?qm=' + encodeURIComponent(qm)); } catch { /* sin respuesta */ }
  if (!r || !r.mesa) { mesaQr = null; avisar('Este QR de mesa ya no es válido. Elige tu mesa o pide ayuda al personal.'); return; }
  mesaQr = { token: qm, id: r.mesa.id, nombre: r.mesa.nombre, fija: r.fija !== false, solo_aqui: r.solo_aqui !== false };
  if (mesasSuc.some((m) => m.id === mesaQr.id)) { $('mesa').value = String(mesaQr.id); campoMesa.refrescar(); }
  if (mesaQr.solo_aqui && modalidadesOk.includes('aqui')) fijarModalidad('aqui');
  document.body.classList.toggle('qr-mesa-fija', mesaQr.fija);
  document.body.classList.toggle('qr-mesa-solo', mesaQr.solo_aqui);
  let chip = document.getElementById('chip-mesa-qr');
  if (!chip) { chip = el('p', 'chip-mesa-qr'); chip.id = 'chip-mesa-qr'; $('datos-pedido').before(chip); }
  chip.textContent = 'Estás en ' + mesaQr.nombre;
  actualizarMesaCliente();
  pintarTiposApp();
  $('btn-levantar').textContent = destino ? 'Agregar a mi pedido' : 'Enviar pedido a ' + mesaQr.nombre;
}
const dirEntrega = campoDireccion($('dom-dir'));
function aplicarTipos(suc) {
  modalidadesOk = Array.isArray(suc.modalidades) && suc.modalidades.length ? suc.modalidades : ['aqui', 'llevar', 'recoger'];
  // Enlace por canal (ej. el de WhatsApp): /…?tipos=domicilio,recoger muestra solo esos tipos, siempre dentro de lo que la sucursal ya permite
  const delEnlace = (new URLSearchParams(location.search).get('tipos') || '').split(',').map((x) => x.trim()).filter(Boolean);
  const comunes = modalidadesOk.filter((m) => delEnlace.includes(m));
  if (comunes.length) modalidadesOk = comunes;
  mixtoOk = suc.mixto === true;
  envioDom = Number(suc.envio) || 0; envioGratisDesde = Number(suc.envio_gratis) || 0;
  dirEntrega.mostrarUbicacion(suc.ubicacion === true);
  fijarModalidad(modalidadesOk.includes(modalidad) ? modalidad : modalidadesOk[0]);
  aplicarMesas(suc);
}
const ETQ_CUENTA = { clabe: 'Clave interbancaria (CLABE)', tarjeta: 'Número de tarjeta', cuenta: 'Número de cuenta' };
function aplicarPago(suc) {
  const cuentas = Array.isArray(suc.pago) ? suc.pago : [];
  const caja = $('transf-cuentas');
  caja.replaceChildren();
  for (const c of cuentas) {
    const bloque = el('div', 'transf-cuenta');
    if (c.nombre || cuentas.length > 1) bloque.append(el('strong', 'transf-nombre', c.nombre || ETQ_CUENTA[c.tipo]));
    const fila = el('div', 'transf-fila');
    const texto = el('div', 'transf-texto');
    const codigo = el('code', 'clabe', c.numero.replace(/(\d{4})(?=\d)/g, '$1 '));
    texto.append(el('span', 'transf-etq', ETQ_CUENTA[c.tipo] || ETQ_CUENTA.clabe), codigo);
    const copiar = el('button', 'btn', 'Copiar'); copiar.type = 'button';
    copiar.addEventListener('click', (ev) => copiarTexto(c.numero, codigo, ev.currentTarget));   // se ve en grupos, se copia sin espacios
    fila.append(texto, copiar);
    bloque.append(fila);
    if (c.beneficiario) { const s = el('span', 'transf-dato'); s.append(el('b', '', 'Beneficiario: '), c.beneficiario); bloque.append(s); }
    if (c.institucion) { const s = el('span', 'transf-dato'); s.append(el('b', '', 'Institución: '), c.institucion); bloque.append(s); }
    caja.append(bloque);
  }
  $('transferencias').hidden = cuentas.length === 0;
  $('sin-pago').hidden = cuentas.length > 0;
}
const subtotalCarrito = () => carrito.reduce((s, l) => s + precioLinea(l), 0);
const envioAplicado = () => (envioGratisDesde > 0 && subtotalCarrito() >= envioGratisDesde ? 0 : envioDom);
/* Interfaz «App»: tipo de pedido arriba del menú (comer aquí / recoger / a domicilio / para llevar), solo los que esta sucursal y este enlace permiten. */
const ETQ_TIPO_APP = { aqui: 'Comer aquí', recoger: 'Recoger', domicilio: 'A domicilio', llevar: 'Para llevar' };
function pintarTiposApp() {
  let caja = document.getElementById('app-tipos');
  const col = document.querySelector('#vista-pedido .menu-col');
  if (!col) return;
  if (!caja) {
    caja = el('div', 'app-tipos'); caja.id = 'app-tipos';
    const seg = el('div', 'app-seg'); seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'Tipo de pedido');
    const info = el('p', 'app-info'); info.id = 'app-info';
    caja.append(seg, info); col.insertBefore(caja, $('cats'));
  }
  // El tipo de pedido ya no va arriba del menú: se elige en «Tu pedido» (por plato si la sucursal lo permite)
  const ver = false;
  caja.hidden = true;
  const seg = caja.firstChild; seg.replaceChildren();
  seg.hidden = !ver;
  for (const m of ['aqui', 'recoger', 'domicilio', 'llevar']) {
    if (!modalidadesOk.includes(m)) continue;
    const b = el('button', 'app-seg-btn', ETQ_TIPO_APP[m]); b.type = 'button';
    b.setAttribute('aria-pressed', String(m === modalidad));
    b.addEventListener('click', () => elegirTipo(m));
    seg.append(b);
  }
  const info = $('app-info');
  info.textContent = modalidad === 'domicilio' ? (envioDom > 0 ? `Envío ${dinero.format(envioDom)}` + (envioGratisDesde > 0 ? ` · gratis desde ${dinero.format(envioGratisDesde)}` : '') : 'Envío gratis') : '';
  info.hidden = info.textContent === '';
}
/* Interfaz «App»: la cantidad pedida de cada platillo se ve en su «＋» */
function refrescarInsignias() {
  if (interfaz !== 'app') return;
  const por = new Map();
  for (const l of carrito) if (!l.combo && l.producto) por.set(l.producto.id, (por.get(l.producto.id) || 0) + l.cantidad);
  for (const b of document.querySelectorAll('#productos .pr-app')) {
    const n = por.get(Number(b.dataset.id)) || 0, m = b.querySelector('.pr-plus');
    if (m) { m.textContent = n ? String(n) : '+'; m.classList.toggle('on', n > 0); }
  }
}
function fijarModalidad(m) {
  modalidad = m;
  $('tel-nota').textContent = m === 'recoger' ? '(obligatorio para recoger)' : m === 'domicilio' ? '(obligatorio para el envío)' : '(opcional)';
  $('dom-fila').hidden = m !== 'domicilio';
  pintarNotaEnvio();
  $('telefono').placeholder = esTodo(m) ? 'Obligatorio · 10 dígitos, ej. 322 123 4567' : '10 dígitos, ej. 322 123 4567';
  if (typeof actualizarEspera === 'function') actualizarEspera();
  if (typeof actualizarMesaCliente === 'function') actualizarMesaCliente();
  if (typeof pintarTipo === 'function') pintarTipo();
  pintarTiposApp();
  if (typeof refrescarCombos === 'function') refrescarCombos();
}

/* Tipo de pedido por plato: los tres botones se aplican al PLATO seleccionado.
   - Si todos los platos son iguales, el pedido entero es de ese tipo.
   - Si hay unos para comer aquí y otros para llevar, el pedido va en «comer aquí» (cocina) y esos platos se marcan «para llevar».
   - «Recoger» es de todo el pedido: se bloquea cuando hay mezcla. */
const baseMod = () => (destino ? destino.modalidad : modalidad);
const modDePlato = (n) => (mixtoOk && baseMod() === 'aqui' && platosLlevar.has(n) ? 'llevar' : baseMod());
const platosEnUso = () => [...new Set([...carrito.map((l) => l.plato), platoActual])].sort((a, b) => a - b);
const hayMezcla = () => !destino && modalidad === 'aqui' && platosLlevar.size > 0;
function normalizarTipo() {
  if (destino) return;
  const con = new Set(carrito.map((l) => l.plato));
  for (const n of [...platosLlevar]) if (!con.has(n) && n !== platoActual) platosLlevar.delete(n);
  if (modalidad === 'aqui' && con.size > 0 && [...con].every((n) => platosLlevar.has(n))) { platosLlevar.clear(); fijarModalidad('llevar'); }
}
function elegirTipo(m) {
  const n = platoActual;
  if (destino) {   // pedido ya levantado: solo se decide por plato entre «aquí» y «para llevar»
    if (!mixtoPosible() || esTodo(m)) return;
    if (m === 'llevar') platosLlevar.add(n); else platosLlevar.delete(n);
    pintarCarrito();
    return;
  }
  if (esTodo(m)) { if (hayMezcla()) return; platosLlevar.clear(); fijarModalidad(m); pintarCarrito(); return; }
  const platos = platosEnUso();
  if (!mixtoOk || platos.length === 1 || esTodo(modalidad)) { platosLlevar.clear(); fijarModalidad(m); pintarCarrito(); return; }
  const mods = platos.map((x) => (x === n ? m : modDePlato(x)));
  platosLlevar.clear();
  if (mods.every((x) => x === 'aqui')) fijarModalidad('aqui');
  else if (mods.every((x) => x === 'llevar')) fijarModalidad('llevar');
  else { platos.forEach((x, i) => { if (mods[i] === 'llevar') platosLlevar.add(x); }); fijarModalidad('aqui'); }
  pintarCarrito();
}
function pintarTipo() {
  const bloque = $('tipo-bloque');
  // «Recoger» es de todo el pedido: con 2 o más platos desaparece (para recoger se hace otro pedido)
  const variosPlatos = platosEnUso().length > 1 && !esTodo(modalidad);
  const hay = pintarTipoAgrupado(bloque, modDePlato(platoActual),
    (m) => (destino ? !esTodo(m) : !(esTodo(m) && variosPlatos)),
    (m) => (!modalidadesOk.includes(m) ? RAZON_TIPO_APAGADO : (esTodo(m) && hayMezcla() ? 'No se puede si unos platos son para comer aquí y otros para llevar' : '')));
  bloque.hidden = destino ? !mixtoPosible() || !hay : !hay;
  const varios = platosEnUso().length > 1;
  $('tipo-plato').hidden = !varios;
  $('tipo-plato').textContent = `Tipo del plato ${platoActual} (elige el plato en «Plato:» más abajo)`;
}
bloqueTipoListo();
function bloqueTipoListo() {
  document.querySelectorAll('#tipo-bloque .mod-btn').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.mod) { elegirTipo(b.dataset.mod); return; }
    // «Para llevar» (grupo): si ya está en uno de sus tipos no cambia; si no, entra por «Llevar» (o «Recoger» / «A domicilio» si es lo único)
    if (modDePlato(platoActual) !== 'aqui') return;
    elegirTipo(modalidadesOk.includes('llevar') ? 'llevar' : modalidadesOk.includes('recoger') ? 'recoger' : 'domicilio');
  }));
}
let platoActual = 1;
let enviando = false;
let temporizador = null;
const estadosVistos = new Map();  // clave -> último estado (para avisar cuando queda listo)

/* ------------------------------------------------------------------ */
/*  Almacenamiento (puede fallar en modo privado)                      */
/* ------------------------------------------------------------------ */
function leerClaves() {
  try {
    const v = JSON.parse(localStorage.getItem(claveLS(CLAVE_LS)) || '[]');
    return Array.isArray(v) ? v.filter((c) => /^[a-f0-9]{32}$/.test(c)).slice(-10) : [];
  } catch { return []; }
}
function guardarClaves() { try { localStorage.setItem(claveLS(CLAVE_LS), JSON.stringify(claves.slice(-10))); } catch { /* sin almacenamiento */ } }

function nuevaClave() {
  const b = new Uint8Array(16);
  (window.crypto || window.msCrypto).getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

/* ------------------------------------------------------------------ */
/*  Pantallas                                                          */
/* ------------------------------------------------------------------ */
function mostrar(vista) {
  for (const id of ['vista-cargando', 'vista-sucursales', 'vista-aviso', 'vista-pedido', 'vista-mis', 'vista-pagar']) $(id).hidden = id !== vista;
  $('subtitulo-texto').textContent = vista === 'vista-mis' ? 'Sigue tus pedidos' : vista === 'vista-pagar' ? 'Paga por transferencia' : 'Menú sucursal';
  if (vista === 'vista-mis') iniciarSondeo(); else detenerSondeo();
}

let temporizadorAviso;
function avisar(texto, esError = false) {
  const t = $('toast');
  t.textContent = texto;
  t.className = 'toast' + (esError ? ' error' : '');
  t.hidden = false;
  clearTimeout(temporizadorAviso);
  temporizadorAviso = setTimeout(() => { t.hidden = true; }, 3000);
}

function falloGrave(titulo, texto) {
  $('aviso-titulo').textContent = titulo;
  $('aviso-texto').textContent = texto;
  mostrar('vista-aviso');
}
$('aviso-reintentar').addEventListener('click', iniciar);

/* Sucursal: la fija la DIRECCIÓN del QR (/lavale/centro/). El cliente no puede cambiarla ni elegirla, para que nadie levante
   un pedido en una sucursal equivocada. Sin sucursal en la dirección solo se atiende si la empresa tiene una única sucursal. */
async function cargarNegocio() {
  const r = await pedir(API + 'negocio.php');
  sucursalesNegocio = r.sucursales;
  const deLaDireccion = sucursalDeLaDireccion();
  let suc = null;
  if (deLaDireccion) {
    suc = r.sucursales.find((s) => s.slug === deLaDireccion) || null;
    if (!suc) throw new Error('Esta sucursal no está disponible por ahora. Pregunta en el mostrador.');
  } else if (r.sucursales.length === 1) {
    suc = r.sucursales[0];
  } else {
    // Varias sucursales y la dirección no dice cuál: el cliente elige (cada una tiene su propia dirección, la misma del QR).
    const base = location.pathname.endsWith('/') ? location.pathname : location.pathname + '/';
    const lista = $('lista-sucursales'); lista.replaceChildren();
    for (const s of r.sucursales.filter((x) => x.slug)) {
      const a = document.createElement('a'); a.className = 'btn principal'; a.href = base + s.slug + '/' + location.search; a.textContent = s.nombre;
      if (s.direccion) { const d = document.createElement('small'); d.className = 'ayuda'; d.textContent = s.direccion; a.append(document.createElement('br'), d); }
      lista.append(a);
    }
    mostrar('vista-sucursales');
    $('subtitulo-texto').textContent = 'Elige tu sucursal';
    const e = new Error('sin sucursal'); e.sinSucursal = true; throw e;
  }
  const elegida = String(suc.id);
  mostrar('vista-cargando');
  sucursalPublica = Number(elegida);
  aplicarPestanas(suc);
  aplicarTipos(suc);
  aplicarPago(suc);
  aplicarModoPedidos();
  // Con varias sucursales se muestra, fija y bien visible, en cuál está el cliente (no es un selector).
  const fija = $('sucursal-fija');
  fija.hidden = r.sucursales.length < 2;
  fija.textContent = suc.nombre;   // solo el nombre dentro de la etiqueta; "Menú sucursal" va antes, como texto
}

/* Pestañas "Mi pedido" y "Pagar": cada sucursal puede ocultarlas. Si se ocultan las dos, desaparece toda la barra
   (la de "Menú" sola no sirve de nada) y el menú sube hasta arriba. */
let verPedido = true, verPagar = true, verMenu = true, verMods = true;
function aplicarPestanas(suc) {
  verMenu = suc.ver_menu !== false;
  verMods = suc.ver_mods !== false;
  verPedido = suc.ver_pedido !== false;
  verPagar = suc.ver_pagar !== false && suc.transferencia !== false;   // sin pago por transferencia, la pestaña «Pagar» no tiene nada que mostrar
  const formas = $('formas-pago');
  if (formas) formas.textContent = suc.transferencia === false ? 'efectivo y tarjeta' : 'efectivo, transferencia y tarjeta';
  if (!verMenu && !verPedido && !verPagar) verMenu = true;   // por seguridad, nunca queda la pantalla vacía
  $('nav-menu').hidden = !verMenu;
  $('nav-pedido').hidden = !verPedido;
  $('nav-pagar').hidden = !verPagar;
  document.querySelector('.cliente-nav').hidden = [verMenu, verPedido, verPagar].filter(Boolean).length < 2;   // con una sola pestaña, la barra no sirve
}

/* Si en esta sucursal el cliente no puede pedir (lo desactivó el dueño o el gerente), la pantalla queda en "solo menú":
   se ven los productos, pero sin carrito ni botones para agregar. El servidor también rechaza esos pedidos. */
function aplicarModoPedidos() {
  const suc = sucursalesNegocio.find((s) => s.id === sucursalPublica);
  pedidosActivos = (!suc || suc.pedidos !== false) && verMenu;   // sin la pestaña Menú no se arman pedidos
  document.body.classList.toggle('solo-menu', !pedidosActivos);
  $('subtitulo-texto').textContent = 'Menú sucursal';
}

async function iniciar() {
  mostrar('vista-cargando');
  try {
    await cargarNegocio();
    await cargarMenu();
    claves = leerClaves();
    try { const b = JSON.parse(localStorage.getItem(claveLS('taqueria_buscados')) || '[]'); buscados = Array.isArray(b) ? b.filter((x) => x && typeof x.q === 'string' && x.q).slice(0, 5) : []; } catch { buscados = []; }
    if (verPedido && (claves.length || buscados.length)) {   // sin la pestaña "Mi pedido" no se abre el seguimiento
      await refrescar();
      if (ordenes.length || ordenesBuscadas.length) { mostrar('vista-mis'); pintarMis(); return; }
    }
    irANuevoPedido();
  } catch (err) {
    if (err.sinSucursal) return;
    falloGrave('No pudimos abrir el menú', err.message);
  }
}

function recordarContacto() {
  try {
    const c = JSON.parse(localStorage.getItem(claveLS('taqueria_contacto')) || 'null');
    if (c) { if (!$('cliente').value) $('cliente').value = c.nombre || ''; if (!$('telefono').value) $('telefono').value = c.telefono || ''; $('promos-fila').hidden = $('telefono').value.trim() === ''; }
  } catch { /* sin almacenamiento */ }
}
/* Concepto de la transferencia: se busca con el número de pedido (o se llena solo con el pedido propio) */
function fijarConcepto(nombre) {
  const res = document.getElementById('transf-concepto');
  if (!res || !nombre) return;
  res.textContent = nombre;
  document.getElementById('concepto-res').hidden = false;
}
function guardarContacto(nombre, telefono) { try { localStorage.setItem(claveLS('taqueria_contacto'), JSON.stringify({ nombre, telefono })); } catch { /* nada */ } }

function irANuevoPedido() {
  platosLlevar.clear();
  fijarModalidad(modalidadesOk.includes('aqui') ? 'aqui' : modalidadesOk[0]);
  cuando.fijar(null);
  destino = null;
  claveNueva = null;
  carrito = [];
  platoActual = 1;
  $('pedido-error').textContent = '';
  recordarContacto();
  pintarCarrito();
  if (!verMenu) {   // esta sucursal ocultó el menú: se abre la primera pestaña que sí muestra
    if (verPedido) { mostrar('vista-mis'); pintarMis(); } else mostrar('vista-pagar');
    return;
  }
  mostrar('vista-pedido');
}

/* ------------------------------------------------------------------ */
/*  Menú                                                               */
/* ------------------------------------------------------------------ */
async function cargarMenu() {
  const r = await pedir(API + 'productos.php');
  menu = r.menu;
  interfaz = 'app';   // la pantalla del cliente usa siempre la interfaz App (las otras ya no se ofrecen)
  aplicarInterfaz();
  combosMenu = r.combos || [];
  porIdCmb = new Map(menu.flatMap((c) => c.productos.map((p) => [p.id, p])));
  if (categoriaActiva > menu.length || (categoriaActiva === menu.length && !combosVisibles().length)) categoriaActiva = 0;
  pintarCategorias();
  pintarProductos();
  pintarTiposApp();
  refrescarInsignias();
}

function pintarCategorias() {
  const caja = $('cats');
  caja.replaceChildren();
  const color = (b, i) => { if (interfaz === 'mosaico' || interfaz === 'panel') { const [f, t] = PALETA_CAT[i % PALETA_CAT.length]; b.style.setProperty('--cc', f); b.style.setProperty('--cf', t); } };
  menu.forEach((c, i) => {
    const b = el('button', 'cat', c.categoria);
    b.type = 'button'; color(b, i);
    b.setAttribute('aria-pressed', String(i === categoriaActiva));
    b.addEventListener('click', () => {
      categoriaActiva = i; catElegida = true; aplicarInterfaz(); pintarCategorias(); pintarProductos();
      if (window.matchMedia('(max-width: 640px)').matches) $('productos').scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    caja.append(b);
  });
  if (combosVisibles().length) {
    const b = el('button', 'cat', 'Combos'); b.type = 'button'; color(b, menu.length); b.setAttribute('aria-pressed', String(categoriaActiva === menu.length));
    b.addEventListener('click', () => { categoriaActiva = menu.length; catElegida = true; aplicarInterfaz(); pintarCategorias(); pintarProductos(); });
    caja.append(b);
  }
}

function pintarProductos() {
  const caja = $('productos');
  caja.replaceChildren();
  if (interfaz === 'mosaico' && catElegida) {
    const nombre = categoriaActiva === menu.length ? 'Combos' : (menu[categoriaActiva] || {}).categoria || '';
    const volver = el('button', 'btn volver-cats', '‹ Categorías'); volver.type = 'button';
    volver.addEventListener('click', () => { catElegida = false; aplicarInterfaz(); });
    const cab = el('div', 'cab-cat'); cab.append(volver, el('strong', '', nombre));
    caja.append(cab);
  }
  if (categoriaActiva === menu.length && combosVisibles().length) { pintarCombos(caja); return; }
  if (menu.length === 0) { caja.append(el('p', 'vacio', 'Por ahora no hay productos disponibles.')); return; }
  for (const p of (menu[categoriaActiva] || { productos: [] }).productos) {
    const b = el('button', 'pr' + (p.agotado ? ' agotado' : ''));
    b.type = 'button';
    if (p.agotado) b.disabled = true;
    const foto = el('div', 'pr-foto');
    if (p.foto) {
      const img = document.createElement('img');
      img.src = p.foto; img.alt = ''; img.loading = 'lazy';
      foto.append(img);
    } else {
      foto.classList.add('vacia');
      foto.append(el('span', 'sin-foto', '🌮'));
    }
    const info = el('div', 'pr-info');
    info.append(el('span', 'pr-nombre', p.nombre));
    if (p.porcion) info.append(el('span', 'pr-meta', p.porcion));
    // Descripción (2 líneas); si no cabe completa aparece "Ver más ›", que abre el detalle del platillo
    const desc = p.descripcion ? el('span', 'pr-desc', p.descripcion) : null;
    if (desc) info.append(desc);
    const verMas = desc ? el('button', 'pr-ver-mas', 'Ver más ›') : null;
    if (verMas) { verMas.type = 'button'; verMas.hidden = true; info.append(verMas); verMas.addEventListener('click', (ev) => { ev.stopPropagation(); abrirDetalle(p); }); }
    info.append(el('span', 'pr-precio', dinero.format(p.precio)));
    if (p.agotado) info.append(el('span', 'pr-agotado', 'Agotado por hoy'));
    else if (p.extras.length) info.append(el('span', 'pr-mas', 'con opciones ›'));
    b.append(foto, info);
    if (interfaz === 'app') {
      b.classList.add('pr-app'); b.dataset.id = String(p.id);
      if (!p.foto) foto.hidden = true;
      if (!p.agotado) { const mas = el('span', 'pr-plus', '+'); mas.setAttribute('role', 'button'); mas.setAttribute('aria-label', 'Agregar ' + p.nombre); b.append(mas); }
    }
    mantenerPresionado(b, () => abrirDetalle(p));   // mantener presionado = ver el platillo en grande (foto y descripción)
    b.addEventListener('click', (ev) => {
      if (ignorarClic) return;   // venía de un presionado largo: ya se abrió el detalle, no se agrega
      if (!pedidosActivos) { abrirDetalle(p); return; }     // solo se puede ver el menú: un toque muestra el detalle del platillo
      if (interfaz === 'app') {   // un toque en la tarjeta abre el platillo (cantidad, opciones y notas); el «＋» agrega rápido si no tiene opciones
        if (ev.target.closest('.pr-plus') && !p.extras.length) { agregarLinea(p, extrasPorDefecto(p), 1, ''); avisar(`${p.nombre} agregado`); } else abrirOpciones(p);
        return;
      }
      const desdeFoto = !!ev.target.closest('.pr-foto');
      if (p.extras.length && (!desdeFoto || p.pedir_opciones)) abrirOpciones(p);
      else { agregarLinea(p, extrasPorDefecto(p), 1, ''); avisar(`${p.nombre} agregado`); }
    });
    caja.append(b);
    // ¿La descripción quedó cortada? Entonces se muestra "Ver más ›" (se mide ya con la tarjeta en pantalla)
    if (desc) requestAnimationFrame(() => { verMas.hidden = !(desc.scrollHeight > desc.clientHeight + 1); });
  }
}

/* Detalle del platillo: foto grande, descripción completa y, si hay pedidos activos, botón para agregarlo */
const dlgDetalle = $('dlg-detalle');
function abrirDetalle(p) {
  $('dt-titulo').textContent = p.nombre;
  $('dt-meta').textContent = p.porcion || '';
  $('dt-meta').hidden = !p.porcion;
  $('dt-desc').textContent = p.descripcion || '';
  $('dt-desc').hidden = !p.descripcion;
  $('dt-precio').textContent = dinero.format(p.precio);
  // Modificadores disponibles (solo para ver), en grupos plegables; se muestran aunque no se pueda pedir desde aquí si el negocio lo permite
  const cajaEx = $('dt-extras'); cajaEx.replaceChildren();
  const grupos = new Map();
  for (const x of verMods ? (p.extras || []) : []) { const g = x.grupo || 'Extras'; if (!grupos.has(g)) grupos.set(g, []); grupos.get(g).push(x); }
  let primero = true;
  for (const [g, lista] of grupos) {
    const d = el('details', 'dt-grupo'); d.open = primero; primero = false;
    const sm = el('summary', ''); sm.append(el('span', '', g), el('span', 'dt-flecha', '⌄'));
    const cuerpo = el('div', 'dt-grupo-cuerpo');
    for (const x of lista) {
      const f = el('label', 'dt-op'); const c = document.createElement('input'); c.type = 'checkbox'; c.dataset.precio = String(x.precio || 0);
      f.append(c, el('span', 'dt-nom', x.nombre), el('span', 'dt-pre', x.precio > 0 ? `+${dinero.format(x.precio)}` : '')); cuerpo.append(f);
    }
    d.append(sm, cuerpo); cajaEx.append(d);
  }
  cajaEx.hidden = grupos.size === 0;
  // Al tocar extras con costo, el precio sube y debajo dice cuántos incluye (solo es un cálculo: no se agrega nada al pedido)
  const base = Number(p.precio) || 0, nota = $('dt-nota');
  const sumar = () => {
    const con = [...cajaEx.querySelectorAll('input:checked')].filter((c) => Number(c.dataset.precio) > 0);
    const extra = con.reduce((t, c) => t + Number(c.dataset.precio), 0);
    $('dt-precio').textContent = dinero.format(base + extra);
    nota.hidden = grupos.size === 0 || !grupos.size;
    nota.textContent = con.length ? `Incluye ${con.length} ${con.length === 1 ? 'extra' : 'extras'} (+${dinero.format(extra)})` : 'Precio base, sin extras';
  };
  cajaEx.onchange = sumar;
  sumar();
  const img = $('dt-foto');
  if (p.foto) { img.src = p.foto; img.hidden = false; } else { img.removeAttribute('src'); img.hidden = true; }
  const puede = pedidosActivos && !p.agotado;
  $('dt-agregar').hidden = !puede;
  $('dt-agregar').onclick = () => {
    dlgDetalle.close();
    abrirOpciones(p);   // misma ventana para todo: cantidad ＋/−, extras si los hay, y sigue abierta para agregar más (se sale con la ✕)
  };
  dlgDetalle.showModal();
}
$('dt-cerrar').addEventListener('click', () => dlgDetalle.close());

/* Hoja de opciones */
const dlgOpciones = $('dlg-opciones');
let opProducto = null, opCantidad = 1;

/** Secciones de la opción obligatoria (varias separadas por «|»; vacío = cualquier opción). */
/** Platillos con opción obligatoria (ej. burrito): texto de lo que falta elegir ('' si ya está completo). */
$('op-extras').addEventListener('change', () => { $('op-error').textContent = ''; });

function abrirOpciones(p) {
  opProducto = p; opCantidad = 1;
  $('op-agregados').hidden = true; $('op-agregados').replaceChildren();
  pintarRequisito(p);
  $('op-cantidad').textContent = '1';
  $('op-titulo').textContent = p.nombre;
  const fotoOp = $('op-foto'); if (p.foto) { fotoOp.src = p.foto; fotoOp.alt = p.nombre; fotoOp.hidden = false; } else { fotoOp.removeAttribute('src'); fotoOp.hidden = true; }
  $('op-precio').textContent = dinero.format(p.precio) + (p.porcion ? ` · ${p.porcion}` : '');
  $('op-notas').value = '';
  $('op-desc').textContent = p.descripcion || '';
  $('op-desc').hidden = !p.descripcion;
  const caja = $('op-extras');
  pintarExtrasPlegables(caja, p, null, false);
  limitarCarnes(caja, p, p.extras);
  limitarSecciones(caja, p);
  prepararDefectos(caja, p, true);
  $('op-extras-caja').hidden = p.extras.length === 0;
  $('op-agregar').dataset.base = 'Agregar';
  refrescarHoja();
  dlgOpciones.showModal();
}
$('op-menos').addEventListener('click', () => { opCantidad = Math.max(1, opCantidad - 1); $('op-cantidad').textContent = String(opCantidad); refrescarHoja(); });
$('op-mas').addEventListener('click', () => { opCantidad = Math.min(50, opCantidad + 1); $('op-cantidad').textContent = String(opCantidad); refrescarHoja(); });
$('op-cancelar').addEventListener('click', () => dlgOpciones.close());
$('form-opciones').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const ids = [...$('op-extras').querySelectorAll('input:checked')].map((c) => Number(c.value));
  const falta = faltaOpcion(opProducto, ids);
  if (falta) { $('op-error').textContent = falta; abrirSeccionesObligatorias(); return; }
  const elegidos = opProducto.extras.filter((x) => ids.includes(x.id));
  const notas = $('op-notas').value.trim();
  agregarLinea(opProducto, elegidos, opCantidad, notas);
  // La ventana NO se cierra: se anota lo agregado arriba y se limpia todo para pedir otra variante (se sale con la ✕).
  const lista = $('op-agregados');
  lista.hidden = false;
  lista.append(el('li', '', `✔ ${opCantidad} × ${opProducto.nombre}` + (elegidos.length ? ' · ' + elegidos.map(nombreExtra).join(', ') : '') + (notas ? ` · “${notas}”` : '') + ' agregado'));
  opCantidad = 1; $('op-cantidad').textContent = '1';
  $('op-notas').value = '';
  $('op-error').textContent = '';
  for (const c of $('op-extras').querySelectorAll('input[type=checkbox]')) { c.checked = false; c.disabled = false; }   // también rehabilita las bloqueadas por el máximo de carnes
  marcarDefectos($('op-extras'), opProducto);
  refrescarHoja();
  dlgOpciones.scrollTop = 0;
});

/* ------------------------------------------------------------------ */
/*  Carrito (con platos)                                               */
/* ------------------------------------------------------------------ */
const platosBase = () => (destino ? Math.max(1, ...destino.items.map((i) => i.plato)) : 1);
const maxPlato = () => Math.max(platoActual, platosBase(), ...carrito.map((l) => l.plato));
const claveLinea = (l) => `${l.plato}|${l.producto.id}|${l.extras.map((x) => x.id).sort((a, b) => a - b).join(',')}|${l.notas}${l.combo ? '|' + JSON.stringify(l.elecciones) : ''}`;
const precioLinea = (l) => (l.producto.precio + l.extras.reduce((s, x) => s + x.precio, 0)) * l.cantidad;

function agregarLinea(producto, extras, cantidad, notas) {
  const nueva = { producto, extras, cantidad, notas, plato: platoActual };
  const igual = carrito.find((l) => claveLinea(l) === claveLinea(nueva));
  if (igual) igual.cantidad = Math.min(50, igual.cantidad + cantidad); else carrito.push(nueva);
  pintarCarrito();
}

function pintarPlatos() {
  const caja = $('platos');
  caja.replaceChildren(el('span', 'platos-et', 'Plato:'));
  for (let n = 1; n <= maxPlato(); n++) {
    const b = el('button', 'btn plato-chip' + (n === platoActual ? ' activo' : ''), String(n));
    b.type = 'button';
    b.setAttribute('aria-pressed', String(n === platoActual));
    b.addEventListener('click', () => { platoActual = n; pintarCarrito(); });
    caja.append(b);
  }
  if (maxPlato() < 20) {
    const mas = el('button', 'btn plato-chip', '＋ Plato');
    mas.type = 'button';
    mas.addEventListener('click', () => { platoActual = maxPlato() + 1; pintarCarrito(); });
    caja.append(mas);
  }
}

/* Cierra la hoja del pedido (celular) y lleva al inicio del menú */
function irAlMenu() {
  $('carrito').classList.remove('abierto');
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function pintarCarrito() {
  normalizarTipo();
  const caja = $('lineas');
  caja.replaceChildren();
  pintarPlatos();
  if (carrito.length === 0) {
    const vacio = el('div', 'carrito-vacio');
    const ir = el('button', 'btn principal grande', '🌮 Ver el menú y agregar platillos');
    ir.type = 'button';
    ir.addEventListener('click', irAlMenu);
    vacio.append(el('p', 'vacio-titulo', 'Tu pedido está vacío'), el('p', 'ayuda', 'Elige tus platillos del menú; toca uno cada vez que quieras sumar otro.'), ir);
    caja.append(vacio);
  }
  const hayVarios = maxPlato() > 1;
  const mezcla = (destino ? destino.modalidad === 'aqui' && mixtoOk : modalidad === 'aqui') && platosLlevar.size > 0;
  let ultimo = 0;
  for (const l of [...carrito].sort((a, b) => a.plato - b.plato)) {
    if (hayVarios && l.plato !== ultimo) {
      const piezas = carrito.filter((x) => x.plato === l.plato).reduce((n, x) => n + x.cantidad, 0);
      caja.append(el('h3', 'plato-titulo' + (esLlevar(l.plato) ? ' llevar' : ''), `Plato ${l.plato} · ${piezas} pza` + (esLlevar(l.plato) ? ' · 🥡 PARA LLEVAR' : (mezcla ? ' · 🍽 PARA COMER AQUÍ' : ''))));
    }
    ultimo = l.plato;
    const fila = el('div', 'linea');
    fila.append(el('span', 'linea-nombre', l.producto.nombre), el('span', 'linea-precio', dinero.format(precioLinea(l))));
    const detalle = l.combo ? [l.resumen, ...(l.notas ? [`“${l.notas}”`] : [])].join(' · ') : [...l.extras.map(nombreExtra), ...(l.notas ? [`“${l.notas}”`] : [])].join(' · ');
    if (detalle) fila.append(el('span', 'linea-detalle', detalle));
    const ctl = el('div', 'linea-ctl');
    const menos = el('button', 'btn', '−'); menos.type = 'button'; menos.setAttribute('aria-label', 'Menos');
    const num = el('output', '', String(l.cantidad));
    const mas = el('button', 'btn', '＋'); mas.type = 'button'; mas.setAttribute('aria-label', 'Más');
    const quitar = el('button', 'btn peligro quitar', 'Quitar'); quitar.type = 'button';
    menos.addEventListener('click', () => { if (l.cantidad > 1) l.cantidad--; else carrito = carrito.filter((x) => x !== l); pintarCarrito(); });
    mas.addEventListener('click', () => { l.cantidad = Math.min(l.combo ? 20 : 50, l.cantidad + 1); pintarCarrito(); });
    quitar.addEventListener('click', () => { carrito = carrito.filter((x) => x !== l); pintarCarrito(); });
    ctl.append(menos, num, mas, quitar);
    fila.append(ctl);
    caja.append(fila);
  }
  pintarTotales();
  cotizarPromos();
  actualizarEspera();
  $('datos-pedido').hidden = !!destino;
  $('campos-cliente').hidden = !!destino;
  pintarTipo();
  $('agregando').hidden = !destino;
  $('ver-mis').hidden = !!destino || ordenes.length === 0;
  $('ver-mis-n').textContent = String(ordenes.length);
  $('btn-levantar').textContent = destino ? 'Agregar a mi pedido' : (mesaQr ? 'Enviar pedido a ' + mesaQr.nombre : 'Enviar pedido');
  if (destino) $('agregando-texto').textContent = `Agregando al pedido #${destino.numero} de ${destino.cliente}`;
}

$('telefono').addEventListener('input', () => { $('promos-fila').hidden = $('telefono').value.trim() === ''; });
$('ver-aviso').addEventListener('click', (ev) => { ev.preventDefault(); $('dlg-aviso').showModal(); });
$('aviso-cerrar').addEventListener('click', () => $('dlg-aviso').close());
$('btn-vaciar').addEventListener('click', async () => { if (carrito.length === 0 || await confirmar('¿Vaciar tu pedido?', { si: 'Vaciar', peligro: true })) { carrito = []; platosLlevar.clear(); platoActual = destino ? platosBase() : 1; pintarCarrito(); } });
$('barra-carrito').addEventListener('click', () => $('carrito').classList.add('abierto'));
$('btn-cerrar-carrito').addEventListener('click', () => $('carrito').classList.remove('abierto'));
$('agregando-volver').addEventListener('click', verMisPedidos);
$('ver-mis').addEventListener('click', verMisPedidos);

function verMisPedidos() {
  destino = null; carrito = [];
  $('carrito').classList.remove('abierto');
  mostrar('vista-mis');
  pintarMis();
  refrescar();
}

let promoElegida = null;   // modo «la elige el personal o el cliente»: null = la mejor, 0 = ninguna, id = esa promoción
let promoCarrito = { ahorro: 0, promos: [] };   // promociones automáticas del carrito (las calcula el servidor)

/* Cupón: el cliente escribe un código; el servidor lo revisa al cotizar y lo aplica de verdad al levantar el pedido */
let cuponCodigo = '', cuponInfo = null, cuponError = '', cuponesActivos = false;
const cuponMonto = () => (cuponInfo ? cuponInfo.monto : 0);
function pintarCupon() {
  const caja = $('cupon-caja');
  caja.hidden = !cuponesActivos || !!destino;
  if (caja.hidden) return;
  const msg = $('cupon-msg');
  msg.hidden = !(cuponInfo || cuponError);
  msg.classList.toggle('error', !!cuponError);
  msg.textContent = cuponInfo ? `Cupón ${cuponInfo.codigo} aplicado (≈ −${dinero.format(cuponInfo.monto)})` : cuponError;
  $('cupon-aplicar').textContent = cuponInfo ? 'Quitar' : 'Aplicar';
  if (cuponInfo) { $('cupon-campo').hidden = false; $('cupon-codigo').disabled = true; } else $('cupon-codigo').disabled = false;
}
$('cupon-abrir').addEventListener('click', () => { $('cupon-campo').hidden = !$('cupon-campo').hidden; if (!$('cupon-campo').hidden) $('cupon-codigo').focus(); });
$('cupon-aplicar').addEventListener('click', () => {
  if (cuponInfo) { cuponCodigo = ''; cuponInfo = null; cuponError = ''; $('cupon-codigo').value = ''; promoElegida = null; pintarCupon(); pintarTotales(); return; }
  cuponCodigo = $('cupon-codigo').value.trim().toUpperCase();
  cuponError = cuponCodigo ? '' : 'Escribe el código del cupón.';
  if (!cuponCodigo) { pintarCupon(); return; }
  cotizarPromos();
});
$('cupon-codigo').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('cupon-aplicar').click(); } });
function pintarTotales() {
  pintarNotaEnvio();
  const total = dinero.format(subtotalCarrito() - promoCarrito.ahorro - (destino ? 0 : cuponMonto()) + (!destino && modalidad === 'domicilio' ? envioAplicado() : 0));
  const piezas = carrito.reduce((s, l) => s + l.cantidad, 0);
  $('total').textContent = total;
  $('barra-total').textContent = total;
  $('barra-texto').textContent = piezas ? `Ver tu pedido (${piezas})` : 'Ver tu pedido';
  refrescarInsignias();
  const pl = $('promo-lineas'); pl.replaceChildren();
  for (const p of promoCarrito.promos) { const f = el('div', 'promo-linea'); f.append(el('span', '', '🎁 ' + p.nombre), el('strong', '', '−' + dinero.format(p.ahorro))); pl.append(f); }
  if (cuponInfo && !destino) { const f = el('div', 'promo-linea'); f.append(el('span', '', '🏷️ Cupón ' + cuponInfo.codigo), el('strong', '', '≈ −' + dinero.format(cuponInfo.monto))); pl.append(f); }
  pintarSelectorPromo(pl, promoCarrito, promoElegida, (v) => { promoElegida = v; cotizarPromos(); });
  pl.hidden = pl.children.length === 0;
  pintarCupon();
}

/* ------------------------------------------------------------------ */
/*  Combos: precio fijo con espacios a elegir                           */
/* ------------------------------------------------------------------ */
const combosVisibles = () => combosMenu.filter((k) => !k.modalidades.length || k.modalidades.includes(destino ? destino.modalidad : modalidad));
function refrescarCombos() {
  if (!combosMenu.length || !Array.isArray(menu)) return;
  if (categoriaActiva === menu.length && !combosVisibles().length) categoriaActiva = 0;
  pintarCategorias(); pintarProductos();
}
function pintarCombos(caja) {
  for (const k of combosVisibles()) {
    const b = el('button', 'pr' + (k.agotado ? ' agotado' : '')); b.type = 'button';
    if (!pedidosActivos || k.agotado) b.disabled = true;
    const foto = el('div', 'pr-foto');
    if (k.foto) { const img = document.createElement('img'); img.src = k.foto; img.alt = ''; img.loading = 'lazy'; foto.append(img); }
    else { foto.classList.add('vacia'); foto.append(el('span', 'sin-foto', '🍱')); }
    const info = el('div', 'pr-info');
    info.append(el('span', 'pr-nombre', k.nombre));
    if (k.descripcion) info.append(el('span', 'pr-desc', k.descripcion));
    info.append(el('span', 'pr-precio', dinero.format(k.precio)));
    if (k.agotado) info.append(el('span', 'pr-agotado', 'Agotado por hoy')); else info.append(el('span', 'pr-mas', 'armar combo ›'));
    b.append(foto, info);
    b.addEventListener('click', () => { if (!k.agotado) abrirCombo(k); });
    caja.append(b);
  }
}
function lineaCombo(k, elecciones, cantidad, notas, plato) { return cmbLinea(k, elecciones, cantidad, notas, plato, (id) => porIdCmb.get(id)); }
const dlgCombo = $('dlg-combo');
let cmbActual = null, cmbCantidad = 1, cmbEstado = new Map();   // estado: espacio_id → [{ producto_id, extras }] (una por pieza)
function cmbPintar() {
  const k = cmbActual;
  cmbPintarEspacios($('cmb-espacios'), k, cmbEstado, (id) => porIdCmb.get(id), cmbPintar);
  $('cmb-precio').textContent = `${dinero.format(k.precio + cmbExtraTotal(k, cmbEstado, (id) => porIdCmb.get(id)))} por combo`;
  $('cmb-cantidad').textContent = String(cmbCantidad);
  const unit = k.precio + cmbExtraTotal(k, cmbEstado, (id) => porIdCmb.get(id));
  $('cmb-agregar').textContent = 'Agregar · ' + dinero.format(unit * cmbCantidad);
  $('cmb-error').textContent = '';
}
function abrirCombo(k) {
  cmbActual = k; cmbCantidad = 1; cmbEstado = cmbEstadoInicial(k, (id) => porIdCmb.get(id));
  $('cmb-titulo').textContent = k.nombre;
  $('cmb-desc').textContent = k.descripcion || ''; $('cmb-desc').hidden = !k.descripcion;
  $('cmb-notas').value = ''; $('cmb-error').textContent = '';
  const fo = $('cmb-foto'); fo.hidden = !k.foto; if (k.foto) fo.src = k.foto;
  cmbPintar();
  dlgCombo.showModal();
}
$('cmb-menos').addEventListener('click', () => { cmbCantidad = Math.max(1, cmbCantidad - 1); cmbPintar(); });
$('cmb-mas').addEventListener('click', () => { cmbCantidad = Math.min(20, cmbCantidad + 1); cmbPintar(); });
$('cmb-cancelar').addEventListener('click', () => dlgCombo.close());
$('form-combo').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const k = cmbActual, elegido = cmbEleccionesDe(k, cmbEstado);
  const falta = cmbValidar(k, cmbEstado, (id) => porIdCmb.get(id));
  if (falta) { cmbAvisar(k, cmbEstado, (id) => porIdCmb.get(id)); return; }
  const nueva = lineaCombo(k, elegido, cmbCantidad, $('cmb-notas').value.trim(), platoActual);
  if (!nueva) { $('cmb-error').textContent = 'Alguno de los platillos elegidos ya no está disponible.'; return; }
  const igual = carrito.find((l) => claveLinea(l) === claveLinea(nueva));
  if (igual) igual.cantidad = Math.min(20, igual.cantidad + nueva.cantidad); else carrito.push(nueva);
  dlgCombo.close();
  pintarCarrito();
  avisar(`${k.nombre} agregado`);
});

let promoTimer = null, promoSolicitud = 0;
function cotizarPromos() {
  clearTimeout(promoTimer);
  if (!carrito.length || destino) {
    if (promoCarrito.ahorro || promoCarrito.promos.length || cuponInfo) { promoCarrito = { ahorro: 0, promos: [] }; promoElegida = null; cuponInfo = null; pintarTotales(); }
    return;
  }
  promoTimer = setTimeout(async () => {
    const id = ++promoSolicitud;
    let r = { ahorro: 0, promos: [] };
    try { r = await enviarJson(API + 'cliente/cotizar.php', { modalidad, items: itemsParaEnviar(), cupon: cuponCodigo || undefined, promo: promoElegida === null ? undefined : promoElegida }); } catch { /* sin promociones que mostrar */ }
    if (id !== promoSolicitud) return;
    aplicarRespuestaCupon(r);
    promoCarrito = { ahorro: r.ahorro || 0, promos: r.promos || [], modo: r.modo, opciones: r.opciones || [] };
    pintarTotales();
  }, 250);
}
const itemsParaEnviar = () => carrito.map((l) => (l.combo
  ? { combo_id: l.combo.id, elecciones: l.elecciones, cantidad: l.cantidad, notas: l.notas, plato: l.plato, llevar: esLlevar(l.plato) }
  : { producto_id: l.producto.id, cantidad: l.cantidad, extras: l.extras.map((x) => x.id), notas: l.notas, plato: l.plato, llevar: esLlevar(l.plato) }));

$('btn-levantar').addEventListener('click', async () => {
  if (enviando) return;
  const error = $('pedido-error');
  error.textContent = '';
  if (carrito.length === 0) { error.textContent = 'Agrega al menos un producto.'; return; }
  const nombre = $('cliente').value.trim();
  const telefono = $('telefono').value.trim();
  if (!destino && cuando.incompleto()) { error.textContent = 'Completa la hora del pedido agendado (hora, minutos y AM/PM) o quita la agenda.'; return; }
  if (!destino && modalidad === 'recoger' && !telefono) { error.textContent = 'Para recoger tu pedido escribe tu teléfono de 10 dígitos (te avisamos cuando esté listo).'; $('telefono').focus(); return; }
  if (!destino && modalidad === 'domicilio') {
    if (!telefono) { error.textContent = 'Para el envío a domicilio escribe tu teléfono de 10 dígitos (el repartidor puede llamarte).'; $('telefono').focus(); return; }
    const errDir = dirEntrega.validar();
    if (errDir) { error.textContent = errDir; return; }
  }
  if (!destino && telefono && !/^(\+?52)?\D*(\d\D*){10}$/.test(telefono)) { error.textContent = 'El teléfono debe tener 10 dígitos' + (esTodo(modalidad) ? '.' : ' (o déjalo vacío).'); $('telefono').focus(); return; }
  if (!destino && mesaObligatoria() && !$('mesa').value) { error.textContent = 'Elige tu mesa.'; $('mesa').focus(); return; }
  if (!destino && !nombre && !nombreOpcional()) { error.textContent = modalidad === 'aqui' ? 'Elige tu mesa o escribe tu nombre.' : 'Escribe tu nombre para entregarte tu pedido.'; $('cliente').focus(); return; }

  enviando = true;
  const boton = $('btn-levantar');
  boton.disabled = true;
  boton.textContent = 'Enviando…';
  try {
    if (destino) {
      await enviarJson(API + 'cliente/pedido.php', { accion: 'agregar', clave: destino.clave, items: itemsParaEnviar() });
      avisar('Agregamos tus productos');
    } else {
      // La clave se crea una sola vez: si el envío se repite por mala señal, el servidor devuelve el mismo pedido.
      if (!claveNueva) claveNueva = nuevaClave();
      const creado = await enviarJson(API + 'cliente/pedido.php', {
        accion: 'crear', clave: claveNueva, nombre_cliente: nombre, modalidad, ...(modalidad === 'domicilio' ? dirEntrega.leer() : {}), referencias: modalidad === 'domicilio' ? $('dom-referencias').value.trim() : undefined, mesa_id: mesaVisible() && $('mesa').value ? Number($('mesa').value) : undefined, mesa_token: mesaQr ? mesaQr.token : undefined, ...cuando.datos(), telefono, acepta_promos: !!telefono && $('acepta-promos').checked, notas: $('notas-orden').value.trim(), web: $('web').value, items: itemsParaEnviar(), cupon: cuponInfo ? cuponCodigo : undefined, promo: promoElegida !== null ? promoElegida : undefined,
      });
      if (creado.cupon_aviso) avisar('Pedido enviado, pero el cupón no se aplicó: ' + creado.cupon_aviso);
      cuponCodigo = ''; cuponInfo = null; cuponError = ''; $('cupon-codigo').value = '';
      if (creado.orden && creado.orden.estimado != null) avisar(`¡Pedido enviado! Tiempo de espera: unos ${creado.orden.estimado} min`);
      guardarContacto(nombre, telefono);
      if (!claves.includes(claveNueva)) claves.push(claveNueva);
      guardarClaves();
      $('notas-orden').value = '';
      // el teléfono y el nombre se quedan para el siguiente pedido
    }
    destino = null; claveNueva = null; carrito = []; platosLlevar.clear(); platoActual = 1;
    $('carrito').classList.remove('abierto');
    await refrescar();
    mostrar('vista-mis');
    pintarMis();
  } catch (err) {
    error.textContent = err.message;
  } finally {
    enviando = false;
    boton.disabled = false;
    boton.textContent = destino ? 'Agregar a mi pedido' : (mesaQr ? 'Enviar pedido a ' + mesaQr.nombre : 'Enviar pedido');
  }
});

/* ------------------------------------------------------------------ */
/*  Mis pedidos: seguimiento en tiempo real                            */
/* ------------------------------------------------------------------ */
const TEXTOS = {
  nueva: ['Recibimos tu pedido', 'En un momento empezamos a prepararlo.'],
  programado: ['Tu pedido está agendado', 'Lo empezamos a preparar poco antes para que esté fresco a la hora que pediste.'],
  preparando: ['Estamos preparando tu pedido', 'Te avisamos aquí mismo cuando esté listo.'],
  lista: ['¡Tu pedido está listo!', 'Pasa por él. Te lo entregamos con tu nombre.'],
  entregada: ['Entregado. ¡Buen provecho!', 'Gracias por pedir con nosotros.'],
  cancelada: ['Pedido cancelado', 'Si fue un error, acércate a caja.'],
};

function iniciarSondeo() { detenerSondeo(); temporizador = suscribirCambios(refrescar, { respaldoMs: 4000, url: API + 'eventos' }); }
function detenerSondeo() { if (temporizador) temporizador.detener(); temporizador = null; }
document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('vista-mis').hidden) refrescar(); });

/* Pedidos consultados por número + nombre (solo lectura): se vuelven a consultar en cada ciclo */
async function refrescarBuscados() {
  const vistas = [];
  const vigentes = [];
  for (const b of buscados) {
    try {
      const r = await pedir(API + 'cliente/pedido.php?buscar=' + encodeURIComponent(b.q));
      for (const o of r.ordenes) vistas.push({ ...o, buscaKey: b.q });
      vigentes.push(b);
    } catch (e) {
      if (e.status === 404 || /No encontramos/.test(e.message || '')) continue;   // ya no existe: se olvida
      vigentes.push(b);                                                           // sin conexión: se conserva
      vistas.push(...ordenesBuscadas.filter((x) => x.buscaKey === b.q));
    }
  }
  buscados = vigentes;
  ordenesBuscadas = vistas;
  try { localStorage.setItem(claveLS('taqueria_buscados'), JSON.stringify(buscados)); } catch { /* sin almacenamiento */ }
}

async function refrescar() {
  await refrescarBuscados();
  if (claves.length === 0) { ordenes = []; if (!$('vista-mis').hidden) pintarMis(); return; }
  try {
    const r = await pedir(API + 'cliente/pedido.php?claves=' + claves.join(','));
    ordenes = r.ordenes;
    // Las claves que el servidor ya no conoce se olvidan
    const conocidas = new Set(ordenes.map((o) => o.clave));
    if (claves.some((c) => !conocidas.has(c))) { claves = claves.filter((c) => conocidas.has(c)); guardarClaves(); }
    for (const o of ordenes) {
      const antes = estadosVistos.get(o.clave);
      if (antes && antes !== 'lista' && o.estado === 'lista') {
        try { navigator.vibrate && navigator.vibrate([200, 100, 200, 100, 300]); } catch { /* sin vibración */ }
        document.title = '✅ ¡Tu pedido está listo!';
        avisar(`¡El pedido #${o.numero} de ${o.cliente} está listo!`);
      }
      estadosVistos.set(o.clave, o.estado);
    }
    if (!$('vista-mis').hidden) pintarMis();
  } catch { /* sin conexión: se reintenta en el siguiente ciclo */ }
}

function pintarMis() {
  const todos = [...ordenes, ...ordenesBuscadas];
  const activos = todos.filter((o) => !TERMINADOS.includes(o.estado));
  const fin = todos.filter((o) => TERMINADOS.includes(o.estado));
  $('mis-vacio').hidden = todos.length > 0;
  $('mis-activos').replaceChildren(...activos.map(tarjetaPedido));
  $('mis-fin').replaceChildren(...fin.map(tarjetaPedido));
  $('mis-activos-t').hidden = activos.length === 0;
  $('mis-fin-t').hidden = fin.length === 0;
}

function tarjetaPedido(o) {
  const c = el('article', 'tarjeta seg-orden');
  fijarConcepto(o.cliente);
  c.dataset.clave = o.clave;
  const [titulo, texto] = TEXTOS[o.programado ? 'programado' : o.estado] || ['', ''];
  const banner = el('div', 'estado-banner ' + (o.programado ? 'nueva' : o.estado));
  banner.append(el('p', 'estado-titulo', titulo), el('p', 'estado-texto', texto));
  c.append(banner);

  const ident = el('div', 'seg-ident');
  const izq = el('div');
  izq.append(el('p', 'seg-nombre', o.cliente), el('p', 'ayuda', `${infoMod(o.modalidad).largo} · Pedido a las ${hora12(o.hora)}` + (o.para ? ` · 🕒 Para las ${hora12(o.para)}` : '')));
  ident.append(izq, el('div', 'seg-num', '#' + o.numero));
  c.append(ident);

  const total = o.items.length;
  const listos = o.items.filter((i) => i.estado === 'listo').length;
  const entregado = o.estado === 'entregada';
  const prog = el('div', 'seg-progreso');
  const rel = el('div', 'seg-relleno');
  rel.style.width = `${entregado ? 100 : total ? Math.round((listos / total) * 100) : 0}%`;
  prog.append(rel);
  c.append(prog, el('p', 'seg-cuenta', entregado ? 'Todo entregado' : `${listos} de ${total} listos`));
  if (o.estimado != null && !o.programado) c.append(el('p', 'estimado', `⏱ Tiempo estimado: unos ${o.estimado} min`));
  if (o.delante > 0) c.append(el('p', 'ayuda', o.delante === 1 ? 'Hay 1 pedido antes que el tuyo.' : `Hay ${o.delante} pedidos antes que el tuyo.`));

  const items = el('div', 's-items');
  const varios = new Set(o.items.map((i) => i.plato)).size > 1;
  let platoVisto = 0;
  for (const i of o.items) {
    if (varios && i.plato !== platoVisto) { platoVisto = i.plato; items.append(el('h4', 'plato-titulo', `Plato ${i.plato}`)); }
    items.append(filaItem(o, i));
  }
  c.append(items);

  if (o.cupon) { const f = el('div', 'promo-linea'); f.append(el('span', '', '🏷️ Cupón ' + o.cupon.codigo), el('strong', '', '−' + dinero.format(o.cupon.monto))); c.append(f); }
  const tot = el('div', 'total-fila');
  tot.append(el('span', '', 'Total'), el('strong', '', dinero.format(o.total)));
  c.append(tot, el('p', 'ayuda', o.pagado ? 'Pagado ✓' : 'El pago se hace en caja (efectivo, transferencia o tarjeta).'));
  const err = el('p', 'msg-error');
  err.setAttribute('role', 'alert');
  c.append(err);

  const acc = el('div', 'acciones-dialogo');
  if (o.editable) {
    // En modo solo menú no se ofrece "Agregar más" (el cliente ya no arma pedidos desde el QR).
    if (pedidosActivos) {
      const ag = el('button', 'btn principal grande', '＋ Agregar más'); ag.type = 'button';
      ag.addEventListener('click', () => agregarAPedido(o));
      acc.append(ag);
    }
    if (o.items.every((i) => i.estado === 'pendiente')) {
      const ca = el('button', 'btn peligro', 'Cancelar pedido'); ca.type = 'button';
      ca.addEventListener('click', async () => { if (await confirmar('¿Cancelar este pedido?', { si: 'Cancelar pedido', no: 'Volver', peligro: true })) await accion(o, err, { accion: 'cancelar' }); });
      acc.append(ca);
    }
  } else {
    const q = el('button', 'btn', 'Quitar de mi lista'); q.type = 'button';
    q.addEventListener('click', () => {
      if (o.soloLectura) { buscados = buscados.filter((b) => b.q !== o.buscaKey); ordenesBuscadas = ordenesBuscadas.filter((x) => x.buscaKey !== o.buscaKey); try { localStorage.setItem(claveLS('taqueria_buscados'), JSON.stringify(buscados)); } catch { /* nada */ } pintarMis(); return; }
      claves = claves.filter((x) => x !== o.clave); guardarClaves(); ordenes = ordenes.filter((x) => x.clave !== o.clave); pintarMis();
    });
    acc.append(q);
  }
  c.append(acc);
  return c;
}

function filaItem(o, i) {
  const f = el('div', 'estado-' + i.estado + ' s-item');
  const cab = el('div', 's-item-cab');
  cab.append(el('span', 's-item-nombre', `${i.cantidad}× ${i.nombre}`), el('span', 'estado-chip', o.estado === 'entregada' ? 'Entregado' : ESTADO_ITEM[i.estado]));
  f.append(cab);
  const detalle = [...i.extras, ...(i.notas ? [`“${i.notas}”`] : [])].join(' · ');
  if (detalle) f.append(el('p', 'linea-detalle', detalle));
  if (o.editable) {
    const ctl = el('div', 'linea-ctl');
    const menos = el('button', 'btn', '−'); menos.type = 'button'; menos.disabled = i.bloqueado || i.cantidad <= 1;
    menos.setAttribute('aria-label', 'Una pieza menos');
    const num = el('output', '', String(i.cantidad));
    const mas = el('button', 'btn', '＋'); mas.type = 'button'; mas.disabled = i.cantidad >= 50;
    mas.setAttribute('aria-label', 'Una pieza más');
    const dondeError = () => f.closest('.seg-orden').querySelector('.msg-error');
    menos.addEventListener('click', () => accion(o, dondeError(), { accion: 'cantidad', item_id: i.id, cantidad: i.cantidad - 1 }));
    mas.addEventListener('click', () => accion(o, dondeError(), { accion: 'cantidad', item_id: i.id, cantidad: i.cantidad + 1 }));
    ctl.append(menos, num, mas);
    if (!i.bloqueado) {
      const q = el('button', 'btn peligro quitar', 'Quitar'); q.type = 'button';
      q.addEventListener('click', async () => { if (await confirmar(`¿Quitar ${i.nombre} de tu pedido?`, { si: 'Quitar', peligro: true })) accion(o, dondeError(), { accion: 'quitar', item_id: i.id }); });
      ctl.append(q);
    }
    f.append(ctl);
    if (i.bloqueado) f.append(el('p', 's-bloqueo', '🔒 Ya se está preparando o ya está listo: puedes pedir más, pero para bajarlo o quitarlo acércate a caja.'));
  }
  return f;
}

async function accion(o, zonaError, cuerpo) {
  if (zonaError) zonaError.textContent = '';
  try {
    await enviarJson(API + 'cliente/pedido.php', { ...cuerpo, clave: o.clave });
  } catch (err) {
    if (zonaError) zonaError.textContent = err.message;
  }
  await refrescar();
}

function agregarAPedido(o) {
  if (!pedidosActivos) { avisar('Por ahora los pedidos se toman en el mostrador.', true); return; }
  destino = o;
  carrito = [];
  platosLlevar.clear(); (o.items || []).filter((i) => i.llevar).forEach((i) => platosLlevar.add(i.plato));
  platoActual = platosBase();
  $('pedido-error').textContent = '';
  pintarCarrito();
  mostrar('vista-pedido');
}

$('mis-nuevo').addEventListener('click', () => {
  document.title = 'Pide aquí · ' + (nombreNegocio || 'Comandia');
  irANuevoPedido();
});

function hora12(hhmm) {
  const [h, m] = (hhmm || '0:0').split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}

iniciar();


/* Transferencias: copiar la CLABE y el concepto con un toque; el concepto se busca por número de pedido */
async function copiarTexto(texto, zona, boton) {
  let ok = false;
  try { await navigator.clipboard.writeText(texto); ok = true; } catch { /* sin permiso: se usa el método de respaldo */ }
  if (!ok) {
    const r = document.createRange();
    r.selectNodeContents(zona);
    const s = window.getSelection();
    s.removeAllRanges(); s.addRange(r);
    try { ok = document.execCommand('copy'); } catch { ok = false; }
  }
  boton.textContent = ok ? '✓ Copiado' : 'Selecciónalo y copia';
  setTimeout(() => { boton.textContent = 'Copiar'; }, 2200);
}
(function () {
  if (!document.getElementById('transf-cuentas')) return;
  const concepto = document.getElementById('transf-concepto');
  document.getElementById('concepto-copiar').addEventListener('click', (ev) => copiarTexto(concepto.textContent, concepto, ev.currentTarget));
  const err = document.getElementById('concepto-error');
  document.getElementById('concepto-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const numero = document.getElementById('concepto-numero').value.replace(/\D/g, '');
    err.textContent = '';
    document.getElementById('concepto-res').hidden = true;
    if (!numero) { err.textContent = 'Escribe el número de tu pedido.'; return; }
    try {
      const r = await fetch(API + 'cliente/concepto.php?numero=' + encodeURIComponent(numero), { headers: { Accept: 'application/json' } });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.ok) { err.textContent = d.mensaje || 'No pudimos buscar el pedido. Inténtalo de nuevo.'; return; }
      fijarConcepto(d.concepto);
    } catch { err.textContent = 'Sin conexión. Inténtalo de nuevo.'; }
  });
})();

/* ------------------------------------------------------------------ */
/*  Atajos (Menú / Mi pedido / Transferencia) y búsqueda de pedido     */
/* ------------------------------------------------------------------ */
function marcarNav() {
  $('nav-menu').classList.toggle('activo', !$('vista-pedido').hidden);
  $('nav-pedido').classList.toggle('activo', !$('vista-mis').hidden);
  $('nav-pagar').classList.toggle('activo', !$('vista-pagar').hidden);
}
new MutationObserver(marcarNav).observe(document.querySelector('main'), { attributes: true, subtree: true, attributeFilter: ['hidden'] });

$('nav-menu').addEventListener('click', () => {
  if ($('vista-pedido').hidden) { if (!destino && carrito.length) mostrar('vista-pedido'); else irANuevoPedido(); }
  window.scrollTo({ top: 0, behavior: 'smooth' });
});
$('nav-pedido').addEventListener('click', async () => {
  if ($('vista-cargando').hidden === false) return;
  mostrar('vista-mis');
  pintarMis();
  window.scrollTo({ top: 0, behavior: 'smooth' });
  refrescar();
});
$('nav-pagar').addEventListener('click', () => {
  if ($('vista-cargando').hidden === false) return;
  mostrar('vista-pagar');
  window.scrollTo({ top: 0 });
});

$('buscar-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const err = $('buscar-error');
  let q = $('buscar-texto').value.trim();
  if (/^#?\d+$/.test(q)) q = q.replace('#', '').replace(/^0+(?=\d)/, '');   // "#042" = "42"
  err.textContent = '';
  if (!q) { err.textContent = 'Escribe tu número de pedido o el nombre con el que lo pediste.'; return; }
  try {
    await pedir(API + 'cliente/pedido.php?buscar=' + encodeURIComponent(q));
  } catch (e) { err.textContent = e.message || 'No pudimos buscar el pedido.'; return; }
  if (!buscados.some((b) => b.q.toLowerCase() === q.toLowerCase())) buscados.push({ q });
  buscados = buscados.slice(-5);
  $('buscar-texto').value = '';
  await refrescar();
  pintarMis();
});

/* Las categorías (Tacos, Volcanes…) se quedan fijas justo debajo de la barra de secciones */
function medirNav() {
  const n = document.querySelector('.cliente-nav');
  if (n) document.documentElement.style.setProperty('--alto-nav', n.offsetHeight + 'px');
}
medirNav();
window.addEventListener('resize', medirNav);
window.addEventListener('load', medirNav);

/* En el menú, la barra de secciones se esconde al bajar (para ver más platillos) y reaparece al subir */
(function () {
  const nav = document.querySelector('.cliente-nav');
  if (!nav) return;
  let ultimo = window.scrollY;
  function ajustar() {
    const y = window.scrollY;
    const baja = y > ultimo + 6, sube = y < ultimo - 6;
    const enMenu = !$('vista-pedido').hidden;
    if (!enMenu || y < 80 || sube) document.body.classList.remove('nav-oculta');
    else if (baja) document.body.classList.add('nav-oculta');
    if (baja || sube) ultimo = y;
    document.documentElement.style.setProperty('--alto-nav', document.body.classList.contains('nav-oculta') ? '0px' : nav.offsetHeight + 'px');
  }
  window.addEventListener('scroll', ajustar, { passive: true });
  new MutationObserver(() => { document.body.classList.remove('nav-oculta'); ajustar(); }).observe($('vista-pedido'), { attributes: true, attributeFilter: ['hidden'] });
})();

/* El logo y el nombre del negocio llevan siempre al inicio del menú de ESTA sucursal (la misma dirección del QR), nunca fuera de ella. */
{
  const marca = document.getElementById('marca-inicio');
  if (marca) {
    marca.href = location.pathname + location.search;   // conserva sucursal y mesa; también sirve con clic derecho o mantener pulsado
    marca.addEventListener('click', (ev) => { ev.preventDefault(); $('nav-menu').click(); });
  }
}


/* ------------------------------------------------------------------ */
/*  Reservar mesa (solo si el administrador lo activó en la sucursal)  */
/* ------------------------------------------------------------------ */
let rvCfg = null;
async function iniciarReservas() {
  let r = { activo: false };
  try { r = await pedir(API + 'cliente/reservas.php'); } catch { /* sin reservaciones */ }
  rvCfg = r.activo ? r.cfg : null;
  $('nav-reservar').hidden = !rvCfg;
}
async function rvCargarHoras() {
  const fecha = $('rv-fecha').value, personas = $('rv-personas').value;
  const sel = $('rv-hora'); $('rv-error').textContent = '';
  if (!fecha || !personas) { sel.replaceChildren(new Option('Elige fecha y personas…', '')); return; }
  sel.replaceChildren(new Option('Buscando…', ''));
  try {
    const r = await pedir(API + `cliente/reservas.php?fecha=${encodeURIComponent(fecha)}&personas=${encodeURIComponent(personas)}`);
    sel.replaceChildren(new Option(r.horas.length ? 'Elige la hora…' : 'No hay horarios libres ese día', ''), ...r.horas.map((h) => new Option(h, h)));
  } catch (err) { sel.replaceChildren(new Option('—', '')); $('rv-error').textContent = err.message; }
}
$('nav-reservar').addEventListener('click', () => {
  if (!rvCfg) return;
  $('rv-captura').hidden = false; $('rv-listo').hidden = true; $('rv-error').textContent = '';
  $('rv-info').textContent = `Elige día, hora y cuántos son; te asignamos una mesa. La mesa se guarda por ${rvCfg.duracion_min} minutos.`;
  $('rv-personas').replaceChildren(...Array.from({ length: rvCfg.personas_max }, (_, i) => new Option(String(i + 1) + (i ? ' personas' : ' persona'), String(i + 1))));
  $('rv-personas').value = '2';
  const hoy = new Date(); const f = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  $('rv-fecha').min = f(hoy); $('rv-fecha').max = f(new Date(hoy.getTime() + rvCfg.dias_max * 86400000));
  $('rv-fecha').value = ''; $('rv-hora').replaceChildren(new Option('Elige fecha y personas…', ''));
  $('dlg-reservar').showModal();
});
$('rv-fecha').addEventListener('change', rvCargarHoras);
$('rv-personas').addEventListener('change', rvCargarHoras);
$('rv-cerrar').addEventListener('click', () => $('dlg-reservar').close());
$('rv-listo-cerrar').addEventListener('click', () => $('dlg-reservar').close());
$('form-reservar').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  $('rv-error').textContent = '';
  if (!$('rv-hora').value) { $('rv-error').textContent = 'Elige la hora.'; return; }
  $('rv-enviar').disabled = true;
  try {
    const r = await enviarJson(API + 'cliente/reservas.php', { nombre: $('rv-nombre').value.trim(), telefono: $('rv-telefono').value.trim(), personas: Number($('rv-personas').value), fecha: $('rv-fecha').value, hora: $('rv-hora').value, notas: $('rv-notas').value.trim(), web: $('rv-web').value });
    $('rv-captura').hidden = true; $('rv-listo').hidden = false;
    $('rv-listo-texto').textContent = `¡Listo! Tu mesa quedó reservada el ${r.fecha} a las ${r.hora} (mesa ${r.mesa}, ${r.duracion_min} min). Tu código es ${r.codigo}: guárdalo por si necesitas cancelar.`;
  } catch (err) { $('rv-error').textContent = err.message; rvCargarHoras().then(() => { $('rv-error').textContent = err.message; }); }
  finally { $('rv-enviar').disabled = false; }
});
$('rv-cancelar').addEventListener('click', async () => {
  $('rv-error').textContent = '';
  try {
    await enviarJson(API + 'cliente/reservas.php', { accion: 'cancelar', codigo: $('rv-c-codigo').value.trim(), telefono: $('rv-c-telefono').value.trim(), web: $('rv-web').value });
    $('rv-captura').hidden = true; $('rv-listo').hidden = false; $('rv-listo-texto').textContent = 'Tu reservación se canceló.';
  } catch (err) { $('rv-error').textContent = err.message; }
});

