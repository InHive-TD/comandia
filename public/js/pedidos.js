/**
 * Toma de pedidos: menú completo (con nombres y fotos), extras, código rápido
 * y envío del pedido. El servidor vuelve a calcular precios y totales.
 */

const API = '../api/';
const RUTA_FOTOS = '../uploads/';
const $ = (id) => document.getElementById(id);

let menu = [];                 // [{categoria, productos:[...]}]
let porId = new Map();         // id → producto
let porCodigo = new Map();     // CÓDIGO → producto
let interfaz = 'clasica';   // clasica | mosaico | panel (la elige el administrador en Tomar pedidos → Ajustes)
let catElegida = false;     // solo en «mosaico»: false = se ven las categorías; true = se ven los platillos de la categoría activa
const PALETA_CAT = [['#F5C4B3', '#712B13'], ['#B5D4F4', '#0C447C'], ['#F4C0D1', '#72243E'], ['#FAC775', '#633806'], ['#C0DD97', '#27500A'], ['#CECBF6', '#3C3489'], ['#9FE1CB', '#085041'], ['#D1D1D1', '#2C2C2C']];
function aplicarInterfaz() {
  const v = $('vista-pedido');
  v.classList.remove('ui-mosaico', 'ui-panel');
  if (interfaz !== 'clasica') v.classList.add('ui-' + interfaz);
  v.dataset.vista = interfaz === 'mosaico' && !catElegida ? 'cats' : 'platos';
}
let categoriaActiva = 0;
let combosMenu = [];            // combos que se pueden vender ahora en esta sucursal
let carrito = [];              // [{producto, extras:[extra], cantidad, notas}]
let tokenPedido = nuevoToken();
let enviando = false;

function nuevoToken() {
  const a = new Uint8Array(12);
  crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/* ------------------------------------------------------------------ */
/*  Pantallas, avisos y sesión                                         */
/* ------------------------------------------------------------------ */

const hashInicial = location.hash;   // antes de que mostrar() lo reescriba
let puedeCobrarYo = true;   // la sucursal puede dejar cobrar solo a algunas personas (permiso «Cobrar en Caja»); llega con los pedidos
let cajaEnPedidos = true;   // el administrador puede quitar el botón «Caja» de esta pantalla (Ajustes de pedidos)
/** Caja y «Por cobrar» se ofrecen si el administrador dejó la Caja en esta pantalla y esta persona puede cobrar. */
function conCaja() { return cajaEnPedidos && puedeCobrarYo; }
function aplicarCaja() {
  const sesion = Object.keys(VISTAS).some((id) => !$(id).hidden);
  $('btn-caja').hidden = !sesion || !conCaja();
  $('btn-cobrar').hidden = !sesion || !conCaja();
}
const VISTAS = { 'vista-pedido': 'btn-tomar', 'vista-seguimiento': 'btn-seguimiento', 'vista-listos': 'btn-listos', 'vista-cobrar': 'btn-cobrar', 'vista-finalizados': 'btn-finalizados', 'vista-caja': 'btn-caja' };
const HASH_VISTA = { 'vista-caja': '#caja', 'vista-seguimiento': '#preparando', 'vista-listos': '#listos', 'vista-cobrar': '#cobrar', 'vista-finalizados': '#finalizados' };
function mostrar(vista) {
  for (const id of ['vista-login', 'vista-aviso', ...Object.keys(VISTAS)]) $(id).hidden = id !== vista;
  $('btn-salir').hidden = vista === 'vista-login';
  $('btn-caja').hidden = vista === 'vista-login' || vista === 'vista-aviso' || !conCaja();   // (se vuelve a calcular abajo en el ciclo)
  const sesion = vista in VISTAS;
  if (sesion) iniciarSeguimiento(); else detenerSeguimiento();   // con sesión se vigilan siempre los pedidos (los globitos del menú)
  for (const [v, b] of Object.entries(VISTAS)) {
    $(b).hidden = !sesion || ((b === 'btn-cobrar' || b === 'btn-caja') && !conCaja());   // «Por cobrar» solo si la persona tiene Caja a la mano
    $(b).classList.toggle('activo', vista === v);
    $(b).setAttribute('aria-current', String(vista === v));
  }
  document.body.classList.toggle('pedido-activo', vista === 'vista-pedido');
  // La dirección recuerda la pantalla: al recargar en Preparando se queda en Preparando
  if (sesion) history.replaceState(null, '', location.pathname + location.search + (HASH_VISTA[vista] || ''));
}

let temporizadorAviso;
function avisar(texto, esError = false) {
  const t = $('toast');
  t.textContent = texto;
  t.className = 'toast' + (esError ? ' error' : '');
  t.hidden = false;
  clearTimeout(temporizadorAviso);
  temporizadorAviso = setTimeout(() => { t.hidden = true; }, 3500);
}

async function iniciar() {
  try {
    const s = await pedir(API + 'sesion.php');
    fijarCsrf(s.csrf);
    if (s.autenticado) await entrar(s.usuario); else mostrar('vista-login');
  } catch (err) {
    $('aviso-titulo').textContent = 'No se pudo iniciar';
    $('aviso-texto').textContent = err.message;
    mostrar('vista-aviso');
  }
}

/* Mesas de la sucursal: el mesero elige a cuál lleva el pedido (si la sucursal tiene mesas).
   Con el plano activado se elige tocando la mesa en el dibujo (zonas: piso 1, patio…). */
let mesas = [];
let planoActivo = false;
let zonasPed = [];
const campoMesa = crearCampoMesa($('mesa'), $('mesa-plano-btn'), () => actualizarMesa());
async function cargarMesas() {
  let r = { mesas: [], zonas: [], plano: false };
  try { r = await pedir(API + 'mesas.php'); } catch { /* sin mesas */ }
  mesas = r.mesas || []; zonasPed = r.zonas || []; planoActivo = r.plano === true;
  campoMesa.poner(r, 'Elige la mesa…');
  const ed = $('ed-mesa');
  ed.replaceChildren(new Option('Sin mesa', ''), ...mesas.map((m) => new Option(etiquetaMesaLista(m, r.zonas), String(m.id))));
  actualizarMesa();
}
let pedirPorMesa = false; // ajuste del administrador: en pedidos "aquí" la mesa es obligatoria y el nombre opcional
function mesaObligatoria() { return pedirPorMesa && modalidad === 'aqui' && !ordenDestino; }
/* El nombre es opcional si ya se eligió mesa; para llevar o recoger siempre se pide. */
function nombreOpcional() { return !ordenDestino && modalidad === 'aqui' && mesas.length > 0 && ($('mesa').value !== '' || pedirPorMesa); }
function actualizarMesa() {
  $('mesa-fila').hidden = !(mesas.length && modalidad === 'aqui' && !ordenDestino);
  if ($('mesa-fila').hidden) $('mesa').value = '';
  campoMesa.refrescar();
  // Sin mesas en esta sucursal no hay nada que elegir: se avisa en vez de esconderlo sin explicación
  const sinMesas = !mesas.length && modalidad === 'aqui' && !ordenDestino;
  $('mesa-aviso').hidden = !sinMesas;
  $('mesa-aviso').textContent = sinMesas ? 'Esta sucursal no tiene mesas todavía (se pide por nombre). ¿Estás en la sucursal correcta? Cámbiala arriba o crea las mesas en Ajustes → Sucursales y mesas.' : '';
  const op = nombreOpcional();
  $('mesa-rotulo').textContent = mesaObligatoria() ? 'Mesa (obligatoria)' : 'Mesa';
  $('cliente-rotulo').textContent = op ? 'Nombre (opcional)' : 'Nombre';
  $('cliente').placeholder = op ? 'Opcional' : 'Obligatorio';
}

async function entrar(usuario) {
  $('quien').textContent = document.body.dataset.shell ? '' : usuario.nombre;   // con el menú lateral el nombre va abajo, junto a la foto
  montarSucursal();
  await cargarMesas();
  mostrar('vista-pedido');
  restaurarCarrito();
  await cargarMenu();
  if (pendiente && pendiente.destino && pendiente.destino.id) {
    venimosDeCocina = !!pendiente.destino.desdeCocina;
    fijarDestino(pendiente.destino);
    platoActual = pendiente.plato || platoActual;
    pintarCarrito();
  }
  await entrarDesdeCocina();
  await entrarReabriendo();
  entrarVista();
}

/* La cocina manda aquí con ?agregar=ID para sumar platillos a un pedido */
async function entrarDesdeCocina() {
  const id = Number(new URLSearchParams(location.search).get('agregar'));
  if (!id) return;
  history.replaceState(null, '', location.pathname);
  try {
    const r = await pedir(API + 'ordenes.php');
    const o = r.ordenes.find((x) => x.id === id);
    if (!o) { avisar('No encontré ese pedido', true); return; }
    if (o.estado === 'entregada') {
      // Ya salió de cocina: se reabre (con prioridad) para poder agregarle platillos
      if (!(await confirmar(`El pedido de ${o.nombre_cliente} ya se marcó como entregado.\n\n¿Reabrirlo para agregar platillos? Pasará a cocina con PRIORIDAD.`, { si: 'Reabrir' }))) return;
      await enviarJson(API + 'cocina.php', { accion: 'reabrir_entregada', orden_id: o.id });
    } else if (!['nueva', 'preparando', 'lista'].includes(o.estado)) {
      avisar(`Ese pedido está ${o.estado === 'cancelada' ? 'cancelado' : 'cerrado'} y no se puede editar`, true); return;
    }
    venimosDeCocina = true;
    fijarDestino({ id: o.id, turno: o.turno, nombre_cliente: o.nombre_cliente, modalidad: o.modalidad, llevarPlatos: o.items.filter((i) => i.llevar).map((i) => i.plato), platos: Math.max(1, ...o.items.map((i) => i.plato || 1)) });
  } catch (err) { avisar(err.message, true); }
}
let venimosDeCocina = false;

/* Pedido ya entregado al que el cliente quiere agregar algo: se reabre (con prioridad en cocina) y se abre el editor */
async function reabrirYEditar(id, nombre) {
  if (!(await confirmar(`¿Reabrir el pedido de ${nombre} para agregar o cambiar algo?\n\nLo que agregues pasará a cocina con PRIORIDAD, antes que todos los demás.`, { si: 'Reabrir' }))) return false;
  try {
    await enviarJson(API + 'cocina.php', { accion: 'reabrir_entregada', orden_id: id });
  } catch (err) { avisar(err.message, true); return false; }
  await abrirEditar(id);
  return true;
}

/* Enlaces desde Caja: ?vista=curso */
function entrarVista() {
  if (hashInicial === '#preparando') { abrirSeguimiento(); return; }
  if (hashInicial === '#listos') { abrirListos(); return; }
  if (hashInicial === '#cobrar' && conCaja()) { abrirCobrar(); return; }
  if (hashInicial === '#finalizados') { abrirFinalizados(); return; }
  if (hashInicial === '#caja' && conCaja()) { abrirCaja(); return; }
  const v = new URLSearchParams(location.search).get('vista');
  if (!v) return;
  history.replaceState(null, '', location.pathname);
  if (v === 'curso') abrirSeguimiento();
}

async function entrarReabriendo() {
  const id = Number(new URLSearchParams(location.search).get('reabrir'));
  if (!id) return;
  history.replaceState(null, '', location.pathname);
  try {
    const r = await pedir(API + 'ordenes.php');
    const o = r.ordenes.find((x) => x.id === id);
    if (!o) { avisar('No encontré ese pedido', true); return; }
    if (o.estado === 'entregada') await reabrirYEditar(o.id, o.nombre_cliente);
    else if (['nueva', 'preparando', 'lista'].includes(o.estado)) await abrirEditar(o.id);
    else avisar('Ese pedido ya no se puede editar', true);
  } catch (err) { avisar(err.message, true); }
}

$('form-login').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const boton = ev.target.querySelector('button[type="submit"]');
  $('login-msg').textContent = '';
  boton.disabled = true;
  try {
    const r = await enviarJson(API + 'login.php', { usuario: $('login-usuario').value.trim(), password: $('login-password').value });
    $('login-password').value = '';
    fijarCsrf(r.csrf);
    await entrar(r.usuario);
  } catch (err) {
    $('login-msg').textContent = err.message;
  } finally {
    boton.disabled = false;
  }
});

$('btn-salir').addEventListener('click', async () => {
  try { await pedir(API + 'logout.php', { method: 'POST' }); } catch { /* da igual */ }
  vaciarTodo();
  await iniciar();
});

/* ------------------------------------------------------------------ */
/*  Menú                                                               */
/* ------------------------------------------------------------------ */

async function cargarMenu() {
  try {
    const r = await pedir(API + 'productos.php');
    menu = r.menu;
    interfaz = ['mosaico', 'panel'].includes(r.interfaz) ? r.interfaz : 'clasica';
    aplicarInterfaz();
    combosMenu = r.combos || [];
    // El dueño puede apagar el buscador por código rápido: se oculta toda la sección (campo, botón y mensajes)
    $('form-codigo').hidden = r.codigo_rapido === false;
    cajaEnPedidos = r.caja_en_pedidos !== false;
    COMISION_CFG = r.comision || { activa: false, fija: 0, pct: 0 };
    if (cajaEnPedidos === false) { $('btn-caja').hidden = true; $('btn-cobrar').hidden = true; }
    pedirPorMesa = r.pedir_por_mesa === true;
    tiposOk = Array.isArray(r.tipos_pedido) && r.tipos_pedido.length ? r.tipos_pedido : ['aqui', 'llevar', 'recoger'];
    envioDom = Number(r.envio) || 0; envioGratisDesde = Number(r.envio_gratis) || 0;
    ajustarTiposOk();
    actualizarMesa();
    if (r.codigo_rapido === false) $('codigo-msg').textContent = '';
    porId = new Map();
    porCodigo = new Map();
    for (const c of menu) for (const p of c.productos) {
      porId.set(p.id, p);
      if (p.codigo) porCodigo.set(p.codigo.toUpperCase(), p);
    }
    if (categoriaActiva > menu.length || (categoriaActiva === menu.length && !combosVisibles().length)) categoriaActiva = 0;
    // El carrito recuperado se reconstruye con datos frescos (precios, agotados)
    carrito = carrito.map((l) => {
      if (l.combo) { const k = combosMenu.find((x) => x.id === l.combo.id); return k ? lineaCombo(k, l.elecciones, l.cantidad, l.notas, l.plato) : null; }
      const p = porId.get(l.producto.id);
      if (!p || p.agotado) return null;
      const extras = l.extras.map((x) => p.extras.find((e) => e.id === x.id)).filter(Boolean);
      return { ...l, producto: p, extras };
    }).filter(Boolean);
    pintarCategorias();
    pintarProductos();
    pintarCarrito();
    consultarVoz();
  } catch (err) {
    if (err.estado === 401) { await iniciar(); return; }
    avisar(err.message, true);
  }
}

/* ------------------------------------------------------------------ */
/*  Pedir con voz                                                      */
/* ------------------------------------------------------------------ */

const MAX_VOZ_SEG = 60;
const dlgVoz = $('dlg-voz');
let vozGrabador = null, vozPartes = [], vozTimer = null, vozInicio = 0, vozProcesando = false;
let vozPropuesta = { lineas: [], dudas: [], pedido: {} };
let vozMod = 'aqui';
let vozPendientesOpciones = [];
const NOMBRE_MOD = { aqui: 'Comer aquí', llevar: 'Llevar', recoger: 'Recoger', domicilio: 'A domicilio' };
const MIC_SVG = '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v4M8 22h8"/></svg>';

/** Muestra el botón del micrófono solo si la voz está activada para esta empresa y hay micrófono disponible. */
async function consultarVoz() {
  const btn = $('btn-voz');
  btn.hidden = true;
  if (!navigator.mediaDevices || !window.MediaRecorder) return;
  try {
    const r = await pedir(API + 'voz/estado.php');
    btn.hidden = !r.disponible;
  } catch { /* sin voz: no pasa nada */ }
}

function tipoAudio() {
  for (const t of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']) if (MediaRecorder.isTypeSupported(t)) return t;
  return '';
}

/** Qué se ve según el momento: 'grabando' (control grande) o 'resultado' (pedido armado + micrófono redondo arriba). */
function vozVista(v) {
  const resultado = v === 'resultado';
  $('voz-controles').hidden = resultado;
  $('voz-resultado').hidden = !resultado;
  $('voz-agregar').hidden = !resultado;
  $('voz-regrabar').hidden = !resultado;
}

function vozReiniciar() {
  $('voz-error').textContent = '';
  cuandoVoz.fijar(null);
  vozPropuesta = { lineas: [], dudas: [], pedido: {} };
  vozVista('grabando');
  $('voz-estado').textContent = 'Toca el micrófono y di el pedido.';
  $('voz-grabar').textContent = '🎤 Empezar a hablar';
  $('voz-grabar').disabled = false;
}

function vozDetener(cancelar = false) {
  $('voz-grabar').classList.remove('grabando');
  $('voz-regrabar').classList.remove('grabando');
  clearInterval(vozTimer);
  vozTimer = null;
  if (vozGrabador && vozGrabador.state !== 'inactive') {
    if (cancelar) vozGrabador.onstop = null;
    vozGrabador.stop();
  }
  if (vozGrabador) for (const t of vozGrabador.stream.getTracks()) t.stop();
  if (cancelar) vozGrabador = null;
}

async function vozEmpezar() {
  $('voz-error').textContent = '';
  let flujo;
  try { flujo = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } }); }
  catch { $('voz-error').textContent = 'No se pudo usar el micrófono. Revisa el permiso del navegador.'; return; }
  vozPartes = [];
  const tipo = tipoAudio();
  vozGrabador = new MediaRecorder(flujo, { ...(tipo ? { mimeType: tipo } : {}), audioBitsPerSecond: 64000 });
  vozGrabador.ondataavailable = (e) => { if (e.data.size) vozPartes.push(e.data); };
  vozGrabador.onstop = vozEnviar;
  vozGrabador.start();
  vozInicio = Date.now();
  vozVista('grabando');   // si venía de un resultado (hablar otra vez), vuelve al control de grabar
  $('voz-grabar').disabled = false;
  $('voz-grabar').textContent = '⏹ Listo, enviar';
  $('voz-grabar').classList.add('grabando');
  const pintar = () => {
    const s = Math.floor((Date.now() - vozInicio) / 1000);
    $('voz-estado').textContent = `Escuchando… ${s} s (máximo ${MAX_VOZ_SEG})`;
    if (s >= MAX_VOZ_SEG) vozDetener();
  };
  pintar();
  vozTimer = setInterval(pintar, 500);
}

function aBase64(blob) {
  return new Promise((ok, mal) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] || ''); r.onerror = mal; r.readAsDataURL(blob); });
}

/** Lo que ya hay armado: lo que se está viendo en la ventana (si ya se dictó algo) o, si no, el pedido en curso. Lo nuevo que se diga se aplica SOBRE esto. */
function vozActual() {
  if (vozPropuesta.lineas.length) return vozPropuesta.lineas.map((l) => ({ producto_id: l.producto_id, nombre: l.nombre, cantidad: l.cantidad, extras: l.extras.map((x) => x.id), notas: l.notas || '', plato: l.plato || 1, llevar: !!l.llevar }));
  const llevarMix = modalidad === 'aqui' && !ordenDestino;
  return carrito.filter((l) => !l.combo).map((l) => ({ producto_id: l.producto.id, nombre: l.producto.nombre, cantidad: l.cantidad, extras: l.extras.map((x) => x.id), notas: l.notas || '', plato: l.plato || 1, llevar: llevarMix && platosLlevar.has(l.plato) }));
}
let vozAntes = [], vozDudasAntes = [];   // cómo estaba el pedido antes del último dictado (para volver a entenderlo si se corrige el texto)
let vozBase = 0;   // renglones que había en el pedido al abrir la ventana (si hay, lo que se confirme los reemplaza ya con los cambios)

/** Convierte lo grabado a WAV mono de 16 kHz: lo entienden todos los modelos (MAI, Whisper, GPT…), no solo los que leen webm. Si el navegador no puede, se manda tal cual. */
async function aWav(blob) {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ctx = new Ctx();
    const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
    ctx.close();
    const n = Math.ceil(buf.duration * 16000);
    const off = new OfflineAudioContext(1, n, 16000);
    const src = off.createBufferSource(); src.buffer = buf; src.connect(off.destination); src.start();
    const pcm = (await off.startRendering()).getChannelData(0);
    const out = new DataView(new ArrayBuffer(44 + n * 2));
    const txt = (o, t) => { for (let i = 0; i < t.length; i++) out.setUint8(o + i, t.charCodeAt(i)); };
    txt(0, 'RIFF'); out.setUint32(4, 36 + n * 2, true); txt(8, 'WAVE'); txt(12, 'fmt '); out.setUint32(16, 16, true);
    out.setUint16(20, 1, true); out.setUint16(22, 1, true); out.setUint32(24, 16000, true); out.setUint32(28, 32000, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true);
    txt(36, 'data'); out.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) out.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i])) * 0x7fff, true);
    return new Blob([out], { type: 'audio/wav' });
  } catch { return null; }
}

async function vozEnviar() {
  const segundos = Math.max(1, Math.round((Date.now() - vozInicio) / 1000));
  const tipo = (vozGrabador && vozGrabador.mimeType) || 'audio/webm';
  const blob = new Blob(vozPartes, { type: tipo });
  vozGrabador = null;
  vozProcesando = true;
  $('voz-grabar').disabled = true;
  $('voz-grabar').classList.remove('grabando');
  $('voz-estado').textContent = 'Entendiendo el pedido…';
  try {
    const wav = await aWav(blob);
    const formato = wav ? 'wav' : tipo.includes('mp4') ? 'mp4' : tipo.includes('ogg') ? 'ogg' : 'webm';
    vozAntes = vozActual(); vozDudasAntes = [...vozPropuesta.dudas];
    const r = await enviarJson(API + 'voz.php', { audio: await aBase64(wav || blob), formato, segundos, actual: vozAntes });
    vozPintar(r, vozPropuesta.lineas.length > 0 || vozPropuesta.dudas.length > 0);
  } catch (err) {
    $('voz-error').textContent = err.message;
    $('voz-estado').textContent = 'No se pudo. Intenta otra vez.';
    $('voz-grabar').textContent = '🎤 Hablar otra vez';
  } finally {
    vozProcesando = false;
    $('voz-grabar').disabled = false;
  }
}

const cuandoVoz = montarCuando($('voz-cuando'));   // «Agendar pedido para más tarde», dentro de la ventana de voz
const campoVozMesa = crearCampoMesa($('voz-mesa'), $('voz-mesa-plano'), () => vozPintarDatos());

/** Platos seguidos (1, 2, 3…) ya en la ventana, para que lo que se ve sea lo que se va a agregar. */
function vozNormalizarPlatos() {
  const nums = [...new Set([...vozPropuesta.lineas.map((l) => l.plato), ...vozPropuesta.dudas.map((d) => d.plato || 1)])].sort((a, b) => a - b);
  for (const l of vozPropuesta.lineas) l.plato = nums.indexOf(l.plato) + 1;
  for (const d of vozPropuesta.dudas) d.plato = nums.indexOf(d.plato || 1) + 1;
}

function vozPintar(r, continuando = false) {
  const pd = r.pedido || {};
  const pendientes = continuando ? vozPropuesta.dudas : [];
  vozPropuesta = { lineas: (r.lineas || []).map((l) => ({ ...l, plato: l.plato || 1 })), dudas: [...pendientes, ...(r.dudas || [])], pedido: pd };
  vozNormalizarPlatos();
  if (continuando) {   // se sigue dictando: lo ya elegido en la ventana (tipo, mesa, nombre, notas) se queda salvo que se diga otra cosa
    vozMod = pd.modalidad || vozMod;
    if (pd.mesa_id && mesas.some((m) => m.id === pd.mesa_id)) $('voz-mesa').value = String(pd.mesa_id);
    if (pd.nombre) $('voz-nombre').value = pd.nombre;
    if (pd.direccion) dirVoz.poner({ ...dirVoz.leer(), calle: pd.direccion });
    if (pd.referencias) $('voz-referencias').value = pd.referencias;
    if (pd.telefono) $('voz-telefono').value = pd.telefono;
    if (pd.notas) $('voz-notas-pedido').value = pd.notas;
    campoVozMesa.refrescar();
    if (pd.para_hora) cuandoVoz.fijar(pd.para_hora);
    $('voz-texto').value = r.texto || '';
    $('voz-no').textContent = (r.resumen || []).length ? 'Cambios: ' + r.resumen.join(' · ') : '';
    $('voz-no').classList.add('voz-resumen');
    $('voz-estado').textContent = r.aviso ? 'Ya llevas más del 80% del límite de voz de hoy.' : 'Revisa, corrige lo que haga falta y agrégalo al pedido.';
    $('voz-error').textContent = [pd.aviso_hora, ...(r.avisos || [])].filter(Boolean).join(' ');
    vozVista('resultado');
    vozPintarDatos();
    vozPintarPlatos();
    return;
  }
  // Punto de partida: lo que dijo el mesero; si no dijo nada, lo que ya estaba elegido en la pantalla
  vozMod = pd.modalidad || modalidad;
  campoVozMesa.poner({ mesas, zonas: zonasPed, plano: planoActivo }, 'Elige la mesa…');
  $('voz-mesa').value = pd.mesa_id && mesas.some((m) => m.id === pd.mesa_id) ? String(pd.mesa_id) : ($('mesa').value || '');
  campoVozMesa.refrescar();
  cuandoVoz.fijar(pd.para_hora || null);
  $('voz-nombre').value = pd.nombre || $('cliente').value || '';
  if (pd.direccion) dirVoz.poner({ calle: pd.direccion }); else dirVoz.poner(dirMostrador.leer());
  $('voz-referencias').value = pd.referencias || $('dom-referencias').value || '';
  $('voz-telefono').value = pd.telefono || $('telefono').value || '';
  $('voz-notas-pedido').value = pd.notas || '';
  $('voz-texto').value = r.texto || '';
  $('voz-no').textContent = (r.resumen || []).length ? 'Cambios: ' + r.resumen.join(' · ') : '';
  $('voz-no').classList.add('voz-resumen');
  $('voz-estado').textContent = r.aviso ? 'Ya llevas más del 80% del límite de voz de hoy.' : 'Revisa, corrige lo que haga falta y agrégalo al pedido.';
  $('voz-error').textContent = [pd.aviso_hora, ...(r.avisos || [])].filter(Boolean).join(' ');
  vozVista('resultado');
  vozPintarDatos();
  vozPintarPlatos();
}

/** ¿Falta algo para poder levantar el pedido? Mismas reglas que el formulario normal. */
function vozFalta() {
  if (ordenDestino) return null;
  if (cuandoVoz.incompleto()) return { campo: 'voz-nombre', texto: 'Completa la hora del pedido agendado (hora, minutos y AM/PM) o quítala.' };
  const mesaVal = $('voz-mesa').value;
  if (vozMod === 'aqui' && mesas.length && pedirPorMesa && !mesaVal) return { campo: 'voz-mesa', texto: 'Elige la mesa del pedido.' };
  const opcional = vozMod === 'aqui' && mesas.length > 0 && (mesaVal !== '' || pedirPorMesa);
  if (!$('voz-nombre').value.trim() && !opcional) return { campo: 'voz-nombre', texto: vozMod === 'aqui' && mesas.length ? 'Elige la mesa o escribe el nombre del cliente.' : 'Escribe el nombre del cliente.' };
  if (vozMod === 'domicilio') {
    const errDirVoz = dirVoz.validar();
    if (errDirVoz) return { campo: 'voz-dir', texto: errDirVoz };
    if (!$('voz-telefono').value.trim()) return { campo: 'voz-telefono', texto: 'Escribe el teléfono del cliente (10 dígitos).' };
  }
  return null;
}

/** Tipo de pedido, mesa y nombre (lo que cambia según el tipo). */
function vozPintarDatos() {
  const nuevo = !ordenDestino;
  $('voz-mod').hidden = !nuevo;
  for (const b of $('voz-mod').querySelectorAll('button')) { const off = !tiposOk.includes(b.dataset.mod); b.disabled = off; b.title = off ? RAZON_TIPO_APAGADO : ''; b.setAttribute('aria-pressed', String(b.dataset.mod === vozMod)); }
  $('voz-mesa-fila').hidden = !(nuevo && vozMod === 'aqui' && mesas.length);
  $('voz-nombre-fila').hidden = !nuevo;
  $('voz-dom').hidden = !(nuevo && vozMod === 'domicilio');
  $('voz-cuando').hidden = !nuevo;
  const mesaVal = $('voz-mesa').value;
  const opcional = vozMod === 'aqui' && mesas.length > 0 && (mesaVal !== '' || pedirPorMesa);
  $('voz-nombre-fila').firstChild.textContent = opcional ? 'Nombre del cliente (opcional)' : 'Nombre del cliente';
  $('voz-mesa-fila').firstChild.textContent = pedirPorMesa ? 'Mesa (obligatoria)' : 'Mesa';
  campoVozMesa.refrescar();
  vozPintarPlatos();
}
for (const b of $('voz-mod').querySelectorAll('button')) b.addEventListener('click', () => { vozMod = b.dataset.mod; vozPintarDatos(); });
$('voz-nombre').addEventListener('input', () => { $('voz-error').textContent = ''; vozPintarDatos(); });

const vozPrecioLinea = (l) => {
  const p = porId.get(l.producto_id);
  if (!p) return 0;
  const extras = l.extras.map((x) => p.extras.find((e) => e.id === x.id)).filter(Boolean);
  return precioLinea({ producto: p, extras, cantidad: l.cantidad });
};

/** El pedido armado, ordenado por plato como se verá en las órdenes: tipo del plato, platillos, modificadores y notas. */
function vozPintarPlatos() {
  const cont = $('voz-platos');
  // Al repintar no se pierde dónde estaba el mesero: se recuerda el scroll de la ventana
  const desplazables = [];
  for (let n = cont; n; n = n.parentElement) if (n.scrollHeight > n.clientHeight + 1 && n.scrollTop > 0) desplazables.push([n, n.scrollTop]);
  cont.replaceChildren();
  queueMicrotask(() => { for (const [n, y] of desplazables) n.scrollTop = y; });
  const numeros = [...new Set(vozPropuesta.lineas.map((l) => l.plato))].sort((a, b) => a - b);
  for (const n of numeros) {
    const lineas = vozPropuesta.lineas.filter((l) => l.plato === n);
    const llevar = vozMod === 'llevar' || (vozMod === 'aqui' && lineas.every((l) => l.llevar));
    const caja = el('section', 'voz-plato');
    const cab = el('div', 'voz-plato-cab');
    cab.append(el('b', '', numeros.length > 1 || n > 1 ? `Plato ${n}` : 'Pedido'));
    if (vozMod === 'aqui' && !ordenDestino || (ordenDestino && ordenDestino.modalidad === 'aqui')) {
      const seg = el('div', 'voz-seg chico');
      for (const [valor, texto] of [[false, 'Aquí'], [true, 'Para llevar']]) {
        const b = el('button', '', texto); b.type = 'button'; b.setAttribute('aria-pressed', String(llevar === valor));
        b.addEventListener('click', () => { for (const l of lineas) l.llevar = valor; vozPintarPlatos(); });
        seg.append(b);
      }
      cab.append(seg);
    } else cab.append(el('span', 'chip-mod', NOMBRE_MOD[ordenDestino ? ordenDestino.modalidad : vozMod]));
    caja.append(cab);

    for (const l of lineas) {
      const p = porId.get(l.producto_id);
      const fila = el('div', 'voz-linea');
      const arriba = el('div', 'voz-linea-arriba');
      const cant = el('div', 'voz-cant');
      const menos = el('button', 'btn chico', '−'); menos.type = 'button'; menos.setAttribute('aria-label', 'Menos');
      const mas = el('button', 'btn chico', '＋'); mas.type = 'button'; mas.setAttribute('aria-label', 'Más');
      menos.addEventListener('click', () => { if (l.cantidad > 1) l.cantidad--; vozPintarPlatos(); });
      mas.addEventListener('click', () => { l.cantidad = Math.min(50, l.cantidad + 1); vozPintarPlatos(); });
      cant.append(menos, el('output', '', String(l.cantidad)), mas);
      const nombre = el('div', 'voz-nombre');
      nombre.append(el('strong', '', l.nombre));
      if (l.extras.length) nombre.append(el('div', 'voz-extras', l.extras.map(nombreExtra).join(' · ')));
      if (l.falta_opcion) nombre.append(el('div', 'voz-aviso', 'Falta elegir la opción obligatoria'));
      const precio = el('span', 'voz-precio', dinero.format(vozPrecioLinea(l)));
      const quitar = el('button', 'btn chico', '✕'); quitar.type = 'button'; quitar.setAttribute('aria-label', 'Quitar');
      quitar.addEventListener('click', () => { vozPropuesta.lineas.splice(vozPropuesta.lineas.indexOf(l), 1); vozPintarPlatos(); });
      arriba.append(cant, nombre, precio, quitar);
      fila.append(arriba);

      // Modificadores del platillo: se eligen igual que en el menú (los marcados son los que se entendieron)
      if (p && p.extras.length) {
        const det = el('details', 'voz-mods');
        det.append(el('summary', '', l.extras.length ? 'Cambiar modificadores' : 'Agregar modificadores'));
        const grupos = new Map();
        for (const x of p.extras) grupos.set(x.grupo || 'Extras', [...(grupos.get(x.grupo || 'Extras') || []), x]);
        for (const [g, xs] of grupos) {
          const fil = el('div', 'voz-mods-grupo');
          fil.append(el('span', 'voz-mods-nombre', g));
          for (const x of xs) {
            const on = l.extras.some((e) => e.id === x.id);
            const b = el('button', 'voz-chip', x.nombre + (x.precio > 0 ? ` +${dinero.format(x.precio)}` : '')); b.type = 'button'; b.setAttribute('aria-pressed', String(on));
            b.addEventListener('click', () => {
              l.extras = on ? l.extras.filter((e) => e.id !== x.id) : [...l.extras, { id: x.id, nombre: x.nombre, grupo: x.grupo || null }];
              l.falta_opcion = p.obligatorias && l.extras.length === 0;
              vozPintarPlatos();
            });
            fil.append(b);
          }
          det.append(fil);
        }
        det.open = l.abierto !== undefined ? l.abierto : !!l.falta_opcion;   // se queda abierto/cerrado como lo dejó el mesero
        det.addEventListener('toggle', () => { l.abierto = det.open; });
        fila.append(det);
      }
      if (l.sin_resolver && l.sin_resolver.length) fila.append(el('div', 'voz-aviso', `«${l.sin_resolver.join(', ')}» no es una opción de este platillo: quedó como nota.`));
      if (l.notas) fila.append(el('div', 'voz-nota', 'Nota: ' + l.notas));
      caja.append(fila);
    }
    cont.append(caja);
  }
  if (!numeros.length) cont.append(el('p', 'ayuda', 'No quedó ningún platillo. Toca el micrófono para volver a decirlo.'));

  // Pendientes: lo que no quedó claro o no está en el menú. El mesero elige aquí mismo (sugerencias o cualquier platillo del menú).
  const dudas = $('voz-dudas');
  dudas.replaceChildren();
  const agregarPendiente = (d, producto_id, nombre) => {
    const prod = porId.get(producto_id) || {};
    vozPropuesta.lineas.push({ producto_id, nombre, cantidad: d.cantidad, extras: [], notas: '', plato: d.plato || 1, llevar: !!d.llevar, falta_opcion: !!prod.obligatorias });
    vozPropuesta.dudas.splice(vozPropuesta.dudas.indexOf(d), 1);
    vozPintarPlatos();
  };
  for (const d of [...vozPropuesta.dudas]) {
    const caja = el('div', 'voz-duda');
    const cant = d.cantidad > 1 ? ` (${d.cantidad})` : '';
    caja.append(el('p', 'ayuda', d.sin_coincidencia
      ? `No encontré «${d.texto}»${cant} en el menú.${d.opciones.length ? ' ¿Te referías a alguno de estos?' : ' Elige qué platillo es, o descártalo.'}`
      : `No estoy seguro de «${d.texto}»${cant}. ¿Cuál es?`));
    for (const o of d.opciones) {
      const b = el('button', 'btn chico', o.nombre); b.type = 'button';
      b.addEventListener('click', () => agregarPendiente(d, o.id, o.nombre));
      caja.append(b);
    }
    // Cualquier platillo del menú, por categoría
    const sel = el('select', 'voz-otro');
    sel.setAttribute('aria-label', 'Elegir otro platillo del menú');
    sel.append(new Option(d.opciones.length ? 'Otro platillo…' : 'Buscar en el menú…', ''));
    for (const c of menu) {
      const grupo = document.createElement('optgroup'); grupo.label = c.categoria;
      for (const pr of c.productos) if (!pr.agotado) grupo.append(new Option(pr.nombre, String(pr.id)));
      if (grupo.children.length) sel.append(grupo);
    }
    sel.addEventListener('change', () => { const pr = porId.get(Number(sel.value)); if (pr) agregarPendiente(d, pr.id, pr.nombre); });
    caja.append(sel);
    const ninguno = el('button', 'btn chico', 'Descartar'); ninguno.type = 'button';
    ninguno.addEventListener('click', () => { vozPropuesta.dudas.splice(vozPropuesta.dudas.indexOf(d), 1); vozPintarPlatos(); });
    caja.append(ninguno);
    dudas.append(caja);
  }

  const total = vozPropuesta.lineas.reduce((s, l) => s + vozPrecioLinea(l), 0);
  $('voz-total').hidden = !vozPropuesta.lineas.length;
  $('voz-total').textContent = 'Total: ' + dinero.format(total);
  $('voz-agregar').disabled = vozPropuesta.lineas.length === 0 || vozPropuesta.dudas.length > 0;
}

/** Platos del diálogo marcados «para llevar» (todos sus renglones). */
function platosVozLlevar() {
  const por = new Map();
  for (const l of vozPropuesta.lineas) por.set(l.plato, (por.get(l.plato) ?? true) && !!l.llevar);
  return new Set([...por].filter(([, v]) => v).map(([n]) => n));
}

/** Pasa lo confirmado al pedido en curso (con el mismo flujo de siempre). Los platillos que piden opción obligatoria abren su hoja de opciones. */
function vozAgregar() {
  const falta = vozFalta();
  if (falta) {   // se pide aquí mismo, para no perder lo que ya se armó
    $('voz-error').textContent = falta.texto;
    const campo = $(falta.campo);
    if (campo.offsetParent === null && falta.campo === 'voz-mesa') $('voz-mesa-plano').click(); else campo.focus();
    return;
  }
  const faltan = [];

  // Si ya había platillos, lo que se confirma YA los trae con los cambios dictados: se reconstruye el pedido en curso (no se duplica ni se pierde nada)
  const reemplaza = vozBase > 0;
  if (reemplaza) {
    carrito = carrito.filter((l) => l.combo);   // los combos no se dictan por voz: se conservan
    const nums = [...new Set(vozPropuesta.lineas.map((l) => l.plato))].sort((a, b) => a - b);
    for (const l of vozPropuesta.lineas) l.plato = nums.indexOf(l.plato) + 1;   // platos seguidos: 1, 2, 3…
    platoActual = Math.min(platoActual, Math.max(1, nums.length));
  }

  // Tipo de pedido, nombre y mesa (solo en pedidos nuevos; a un pedido ya levantado solo se le agregan platillos)
  if (!ordenDestino) {
    const llevarPlatos = platosVozLlevar();
    const todosPlatos = new Set(vozPropuesta.lineas.map((l) => l.plato));
    platosLlevar.clear();
    if (esTodo(vozMod)) fijarModalidad(vozMod);
    else if (vozMod === 'llevar' || (llevarPlatos.size > 0 && llevarPlatos.size === todosPlatos.size && !carrito.length)) fijarModalidad('llevar');
    else fijarModalidad('aqui');   // los platos «para llevar» se marcan al final, cuando ya existen en el pedido
    $('cliente').value = $('voz-nombre').value.trim();
    if (vozMod === 'domicilio') { dirMostrador.poner(dirVoz.leer()); $('dom-referencias').value = $('voz-referencias').value.trim(); }
    if (esTodo(vozMod) && $('voz-telefono').value.trim()) $('telefono').value = $('voz-telefono').value.trim();
    const hora = cuandoVoz.datos().para_hora;
    if (hora) cuando.fijar(hora);
    if (modalidad === 'aqui' && $('voz-mesa').value && mesas.some((m) => String(m.id) === $('voz-mesa').value)) $('mesa').value = $('voz-mesa').value;
  }
  const notasPedido = $('voz-notas-pedido').value.trim();
  if (notasPedido) { const a = $('notas-orden').value.trim(); if (!a.includes(notasPedido)) $('notas-orden').value = a ? `${a} · ${notasPedido}` : notasPedido; }

  const asignado = new Map();   // plato del diálogo → plato real en el pedido
  for (const l of vozPropuesta.lineas) {
    const p = porId.get(l.producto_id);
    if (!p || p.agotado) { avisar(`${l.nombre} ya no está disponible`, true); continue; }
    if (l.falta_opcion) { faltan.push(p); continue; }
    const extras = l.extras.map((x) => p.extras.find((e) => e.id === x.id)).filter(Boolean);
    // Cada plato nuevo toma el siguiente número (sin saltarse ninguno)
    const plato = reemplaza ? l.plato : (l.plato > 1 ? Math.min(l.plato, maxPlato() + 1) : platoActual);
    asignado.set(l.plato, plato);
    agregarLinea(p, extras, l.cantidad, l.notas, plato);
  }
  // «Para llevar» por plato: se marca DESPUÉS de agregar todo (si se marca antes, al ir agregando el plato 1 el pedido borra la marca del plato 2, que aún no existe)
  const llevarFinal = platosVozLlevar();
  if (!ordenDestino ? modalidad === 'aqui' : ordenDestino.modalidad === 'aqui') {
    for (const [n, real] of asignado) { if (llevarFinal.has(n)) platosLlevar.add(real); else if (ordenDestino) platosLlevar.delete(real); }
  }
  actualizarMesa();
  pintarCarrito();
  dlgVoz.close();
  avisar('Agregado al pedido');
  vozPendientesOpciones = faltan;
  vozSiguienteOpcion();
}

function vozSiguienteOpcion() {
  const p = vozPendientesOpciones.shift();
  if (!p) return;
  avisar(`Elige la opción de ${p.nombre}`);
  abrirOpciones(p);
}
$('dlg-opciones').addEventListener('close', () => { if (vozPendientesOpciones.length) setTimeout(vozSiguienteOpcion, 150); });

// El texto escuchado se puede corregir y volver a entender (sin volver a grabar ni gastar transcripción)
$('voz-reentender').addEventListener('click', async () => {
  const texto = $('voz-texto').value.trim();
  if (!texto || vozProcesando) return;
  vozProcesando = true; $('voz-reentender').disabled = true; $('voz-estado').textContent = 'Entendiendo el pedido…'; $('voz-error').textContent = '';
  try {
    const r = await enviarJson(API + 'voz.php', { texto, actual: vozAntes });
    vozPropuesta.dudas = [...vozDudasAntes];
    vozPintar(r, true);
  } catch (err) { $('voz-error').textContent = err.message; $('voz-estado').textContent = 'No se pudo. Intenta otra vez.'; }
  finally { vozProcesando = false; $('voz-reentender').disabled = false; }
});

// Al tocar el micrófono se abre la ventana y empieza a grabar de inmediato
$('btn-voz').addEventListener('click', () => { vozReiniciar(); vozBase = carrito.length; dlgVoz.showModal(); vozEmpezar(); });
$('voz-grabar').addEventListener('click', () => {
  if (vozProcesando) return;
  if (vozGrabador && vozGrabador.state === 'recording') vozDetener(); else vozEmpezar();
});
// «Hablar otra vez»: el micrófono redondo junto a «Agregar al pedido» vuelve a grabar de inmediato
$('voz-regrabar').addEventListener('click', () => { if (!vozProcesando) vozEmpezar(); });
$('voz-agregar').addEventListener('click', vozAgregar);
$('voz-cancelar').addEventListener('click', () => dlgVoz.close());
dlgVoz.addEventListener('close', () => vozDetener(true));

function pintarCategorias() {
  const caja = $('cats');
  caja.replaceChildren();
  const color = (b, i) => { if (interfaz !== 'clasica') { const [f, t] = PALETA_CAT[i % PALETA_CAT.length]; b.style.setProperty('--cc', f); b.style.setProperty('--cf', t); } };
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
  if (menu.length === 0) {
    caja.append(el('p', 'vacio', 'No hay productos disponibles. Agrégalos desde la administración.'));
    return;
  }
  for (const p of (menu[categoriaActiva] || { productos: [] }).productos) {
    const b = el('button', 'pr' + (p.agotado ? ' agotado' : ''));
    b.type = 'button';

    const foto = el('div', 'pr-foto');
    if (p.foto) {
      const img = document.createElement('img');
      img.src = '../' + p.foto;
      img.alt = '';
      img.loading = 'lazy';
      foto.append(img);
    } else {
      foto.classList.add('vacia');
      foto.append(el('span', 'sin-foto', '🌮'));
    }

    const info = el('div', 'pr-info');
    info.append(el('span', 'pr-nombre', p.nombre));
    if (p.porcion) info.append(el('span', 'pr-meta', p.porcion));
    if (p.descripcion) info.append(el('span', 'pr-desc', p.descripcion));
    info.append(el('span', 'pr-precio', dinero.format(p.precio)));

    b.append(foto, info);
    if (p.codigo) b.append(el('span', 'pr-cod', p.codigo));
    if (p.agotado) info.append(el('span', 'pr-agotado', 'AGOTADO HOY'));
    else if (p.extras.length) info.append(el('span', 'pr-mas', 'con opciones ›'));
    b.addEventListener('click', (ev) => { if (!ignorarClic) tocarProducto(p, !!ev.target.closest('.pr-foto')); });
    mantenerPresionado(b, () => abrirDetalle(p));
    caja.append(b);
  }
}

/* Mantener presionado un producto = menú con dos opciones: ver el platillo (como lo ve el cliente) o darlo de baja / habilitarlo hoy */
const dlgAcciones = $('dlg-acciones-plato');
let accionesProducto = null;
function abrirAccionesPlato(p) {
  accionesProducto = p;
  $('pa-titulo').textContent = p.nombre;
  $('pa-baja').textContent = p.agotado ? 'Volver a habilitar' : 'Marcar como agotado';
  $('pa-baja').classList.toggle('peligro', !p.agotado);
  dlgAcciones.showModal();
}
$('pa-ver').addEventListener('click', () => { dlgAcciones.close(); abrirDetalle(accionesProducto); });
$('pa-baja').addEventListener('click', () => { dlgAcciones.close(); alternarAgotado(accionesProducto); });   // pide confirmación
$('pa-cerrar').addEventListener('click', () => dlgAcciones.close());

/* Detalle del platillo: igual que lo ve el cliente (foto grande y descripción completa) */
const dlgDetalle = $('dlg-detalle');
function abrirDetalle(p) {
  $('dt-titulo').textContent = p.nombre;
  $('dt-meta').textContent = p.porcion || '';
  $('dt-meta').hidden = !p.porcion;
  $('dt-desc').textContent = p.descripcion || '';
  $('dt-desc').hidden = !p.descripcion;
  $('dt-precio').textContent = dinero.format(p.precio) + (p.agotado ? ' · Agotado hoy' : '');
  const img = $('dt-foto');
  if (p.foto) { img.src = '../' + p.foto; img.hidden = false; } else { img.removeAttribute('src'); img.hidden = true; }
  $('dt-agregar').hidden = !!p.agotado;
  const sw = $('dt-agotar-sw');
  if (sw) {   // interruptor «Agotado» junto a la ✕: no cambia solo, primero pregunta «¿Estás seguro?»
    sw.checked = !!p.agotado;
    $('dt-agotar').title = p.agotado ? 'Agotado hoy: toca para volver a habilitarlo' : 'Marcar como agotado por hoy';
    sw.onclick = async (ev) => {
      ev.preventDefault();
      dlgDetalle.close();
      await alternarAgotado(p);
      abrirDetalle(porId.get(p.id) || p);   // sea que confirme o cancele, se queda en el detalle del platillo
    };
  }
  $('dt-agregar').onclick = () => { dlgDetalle.close(); tocarProducto(p); };   // con modificadores abre sus opciones; sin ellos lo agrega directo
  dlgDetalle.showModal();
}
$('dt-cerrar').addEventListener('click', () => dlgDetalle.close());

async function alternarAgotado(p) {
  const habilitar = !!p.agotado;
  const pregunta = habilitar
    ? `¿Volver a habilitar “${p.nombre}”?`
    : `¿Estás seguro de marcar “${p.nombre}” como AGOTADO por hoy?\n\nYa no se podrá pedir (tampoco desde el celular del cliente). Mañana vuelve a estar habilitado solo.`;
  if (!(await confirmar(pregunta, habilitar ? { si: 'Habilitar' } : { si: 'Sí, marcar agotado', peligro: true }))) return;
  try {
    await enviarJson(API + 'agotar.php', { producto_id: p.id, disponible: habilitar });
    await cargarMenu();
    avisar(habilitar ? `${p.nombre} habilitado` : `${p.nombre} marcado como agotado`);
  } catch (err) { avisar(err.message, true); }
}

/** Marcar un combo agotado hoy (o volver a habilitarlo) solo en esta sucursal. No toca los platillos que lo forman. */
async function alternarAgotadoCombo(k) {
  const habilitar = !!k.agotado;
  if (habilitar && k.motivo && k.motivo !== 'Agotado directamente') { avisar(`${k.nombre} está agotado porque ${k.motivo.charAt(0).toLowerCase() + k.motivo.slice(1)}. Vuelve cuando se habilite ese platillo.`, true); return; }
  const pregunta = habilitar ? `¿Volver a habilitar el combo “${k.nombre}”?` : `¿Estás seguro de marcar el combo “${k.nombre}” como AGOTADO por hoy?\n\nYa no se podrá pedir (tampoco desde el celular del cliente). Mañana vuelve a estar habilitado solo.`;
  if (!(await confirmar(pregunta, habilitar ? { si: 'Habilitar' } : { si: 'Sí, marcar agotado', peligro: true }))) return;
  try {
    await enviarJson(API + 'agotar.php', { combo_id: k.id, disponible: habilitar });
    await cargarMenu();
    avisar(habilitar ? `${k.nombre} habilitado` : `${k.nombre} marcado como agotado`);
  } catch (err) { avisar(err.message, true); }
}

/** Con extras disponibles se abre la hoja de opciones; si no, se agrega directo. */
/** Tocar la foto agrega el platillo completo (sin opciones); tocar la parte de abajo abre las opciones. */
function tocarProducto(p, desdeFoto = false) {
  if (p.agotado) { avisar(`${p.nombre} está agotado hoy. Mantén presionado para verlo o habilitarlo.`, true); return; }
  if (p.extras.length && (!desdeFoto || p.pedir_opciones)) abrirOpciones(p);
  else { agregarLinea(p, extrasPorDefecto(p), 1, ''); avisar(`${p.nombre} agregado`); }
}

/* ------------------------------------------------------------------ */
/*  Hoja de opciones (cantidad + extras + nota)                        */
/* ------------------------------------------------------------------ */

const dlgOpciones = $('dlg-opciones');
let opProducto = null;
let opCantidad = 1;

/** Secciones de la opción obligatoria (varias separadas por «|»; vacío = cualquier opción). */
/** Platillos con opción obligatoria (ej. burrito): texto de lo que falta elegir ('' si ya está completo). */
$('op-extras').addEventListener('change', () => { $('op-error').textContent = ''; });
let opEditando = null;   // línea del carrito que se está editando (null = se agrega una nueva)

/** Abre la hoja de opciones. Con `linea` se edita esa línea del carrito: sale con sus extras, cantidad y nota ya marcados. */
function abrirOpciones(p, linea = null) {
  opProducto = p;
  opEditando = linea;
  pintarRequisito(p);
  opCantidad = linea ? linea.cantidad : 1;
  $('op-cantidad').textContent = String(opCantidad);
  $('op-agregar').textContent = linea ? 'Guardar cambios' : 'Agregar';
  $('op-agregados').hidden = true; $('op-agregados').replaceChildren();
  $('op-titulo').textContent = p.nombre;
  $('op-precio').textContent = dinero.format(p.precio) + (p.porcion ? ` · ${p.porcion}` : '');
  $('op-notas').value = linea ? linea.notas : '';
  $('op-desc').textContent = p.descripcion || '';
  $('op-desc').hidden = !p.descripcion;

  const caja = $('op-extras');
  pintarExtrasPlegables(caja, p, linea ? linea.extras : null, true);
  limitarCarnes(caja, p, p.extras);
  limitarSecciones(caja, p);
  prepararDefectos(caja, p, !linea);
  $('op-extras-caja').hidden = p.extras.length === 0;
  $('op-agregar').dataset.base = linea ? 'Guardar cambios' : 'Agregar';
  refrescarHoja();
  dlgOpciones.showModal();
}

$('op-menos').addEventListener('click', () => { opCantidad = Math.max(1, opCantidad - 1); $('op-cantidad').textContent = String(opCantidad); refrescarHoja(); });
$('op-mas').addEventListener('click', () => { opCantidad = Math.min(50, opCantidad + 1); $('op-cantidad').textContent = String(opCantidad); refrescarHoja(); });
$('op-cancelar').addEventListener('click', () => dlgOpciones.close());
/** Extras marcados en la hoja de opciones. */
const extrasElegidos = () => {
  const ids = [...$('op-extras').querySelectorAll('input:checked')].map((c) => Number(c.value));
  return opProducto.extras.filter((x) => ids.includes(x.id));
};

$('form-opciones').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const extras = extrasElegidos();
  const notas = $('op-notas').value.trim();
  const falta = faltaOpcion(opProducto, extras.map((x) => x.id));
  if (falta) { $('op-error').textContent = falta; abrirSeccionesObligatorias(); return; }
  if (opEditando) {
    // Editar: la línea cambia sus extras/cantidad/nota en el MISMO plato; si queda igual a otra línea, se juntan
    const l = opEditando;
    carrito = carrito.filter((x) => x !== l);
    agregarLinea(l.producto, extras, opCantidad, notas, l.plato);
    dlgOpciones.close();
    avisar(`${l.producto.nombre} actualizado`);
    return;
  }
  // Agregar NO cierra la ventana: queda abierta, anota lo agregado abajo y limpia las opciones para pedir otra variante
  // (por ejemplo un combinado de arrachera y luego otro de pastor). Se sale con la ✕.
  agregarLinea(opProducto, extras, opCantidad, notas);
  const lista = $('op-agregados');
  lista.hidden = false;
  lista.append(el('li', '', `✔ ${opCantidad} × ${opProducto.nombre}` + (extras.length ? ' · ' + extras.map(nombreExtra).join(', ') : '') + (notas ? ` · “${notas}”` : '')));
  opCantidad = 1; $('op-cantidad').textContent = '1';
  $('op-notas').value = '';
  for (const c of $('op-extras').querySelectorAll('input[type=checkbox]')) { c.checked = false; c.disabled = false; }   // rehabilita las bloqueadas por el máximo de carnes
  marcarDefectos($('op-extras'), opProducto);
  refrescarHoja();
});

/* ------------------------------------------------------------------ */
/*  Carrito                                                            */
/* ------------------------------------------------------------------ */

const clave = (l) => `${l.plato}|${l.producto.id}|${l.extras.map((x) => x.id).sort((a, b) => a - b).join(',')}|${l.notas}${l.combo ? '|' + JSON.stringify(l.elecciones) : ''}`;
const precioLinea = (l) => (l.producto.precio + l.extras.reduce((s, x) => s + x.precio, 0)) * l.cantidad;
const subtotalCarrito = () => carrito.reduce((s, l) => s + precioLinea(l), 0);
const envioAplicado = () => (envioGratisDesde > 0 && subtotalCarrito() >= envioGratisDesde ? 0 : envioDom);
let promoElegida = null;   // modo «la elige el personal o el cliente»: null = la mejor, 0 = ninguna, id = esa promoción
let promoCarrito = { ahorro: 0, promos: [] };   // promociones automáticas del carrito (las calcula el servidor)

/* Cupón: el cliente escribe un código; el servidor lo revisa al cotizar y lo aplica de verdad al levantar el pedido */
let cuponCodigo = '', cuponInfo = null, cuponError = '', cuponesActivos = false;
const cuponMonto = () => (cuponInfo ? cuponInfo.monto : 0);
function pintarCupon() {
  const caja = $('cupon-caja');
  caja.hidden = !cuponesActivos || !!ordenDestino;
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
const totalCarrito = () => subtotalCarrito() - promoCarrito.ahorro - (ordenDestino ? 0 : cuponMonto()) + (modalidad === 'domicilio' && !ordenDestino ? envioAplicado() : 0);

let modalidad = 'aqui';
const esTodo = (m) => m === 'recoger' || m === 'domicilio';   // se deciden para TODO el pedido (no por plato)
let envioDom = 0; let envioGratisDesde = 0;                 // costo de envío fijo de la sucursal
let tiposOk = ['aqui', 'llevar', 'recoger'];   // tipos de pedido que esta sucursal ofrece (los activa el administrador)
const tipoInicial = () => (tiposOk.includes('aqui') ? 'aqui' : tiposOk[0] || 'aqui');
const cuando = montarCuando($('cuando'));
const actualizarEspera = montarEspera($('espera-previa'), API + 'cliente/espera.php', () => ({
  modalidad,
  unidades: carrito.reduce((n, l) => n + l.cantidad, 0),
  agendado: Object.keys(cuando.datos()).length > 0,
  oculto: !!ordenDestino,
}), { detalle: true });
cuando.onChange = actualizarEspera;
const textoModalidad = (m) => infoMod(m).corto;
const chipModalidad = (m) => el('span', 'chip-mod ' + infoMod(m).clase, textoModalidad(m));
function fijarModalidad(m) {
  modalidad = m;
  $('tel-fila').hidden = !esTodo(m);
  $('tel-nota-p').textContent = m === 'domicilio' ? '(obligatorio)' : '(opcional)';
  $('dom-fila').hidden = m !== 'domicilio';
  pintarNotaEnvio();
  if (typeof actualizarMesa === 'function') actualizarMesa();
  if (typeof actualizarEspera === 'function') actualizarEspera();
  try { pintarPlatos(); } catch { /* aún no inicia la pantalla */ }
  if (typeof refrescarCombos === 'function') refrescarCombos();
}
document.querySelectorAll('#tipo-bloque .mod-btn').forEach((b) => b.addEventListener('click', () => {
  if (b.dataset.mod) { elegirTipo(b.dataset.mod); return; }
  // «Para llevar» (grupo): si ya está en uno de sus tipos no cambia; si no, entra por «Llevar» (o «Recoger» / «A domicilio» si es lo único)
  if (modDePlato(platoActual) !== 'aqui') return;
  elegirTipo(tiposOk.includes('llevar') ? 'llevar' : tiposOk.includes('recoger') ? 'recoger' : 'domicilio');
}));

let platoActual = 1;
let pagoPrevisto = null;           // efectivo | tarjeta | transferencia | null (sin definir)
const platosLlevar = new Set();   // platos marcados "para llevar" dentro de un pedido para comer aquí
const mixtoPosible = () => (ordenDestino ? ordenDestino.modalidad === 'aqui' : modalidad === 'aqui');
const esLlevar = (n) => mixtoPosible() && platosLlevar.has(n);

/* Tipo de pedido por plato: los tres botones se aplican al PLATO seleccionado.
   Todos iguales → el pedido es de ese tipo. Unos «aquí» y otros «para llevar» → el pedido va en «comer aquí»
   (cocina) y esos platos se marcan «para llevar». «Recoger» es de todo el pedido: se bloquea si hay mezcla. */
const baseMod = () => (ordenDestino ? ordenDestino.modalidad : modalidad);
const modDePlato = (n) => (baseMod() === 'aqui' && platosLlevar.has(n) ? 'llevar' : baseMod());
const platosEnUso = () => [...new Set([...carrito.map((l) => l.plato || 1), platoActual])].sort((a, b) => a - b);
const hayMezcla = () => !ordenDestino && modalidad === 'aqui' && platosLlevar.size > 0;
function normalizarTipo() {
  if (ordenDestino) return;
  const con = new Set(carrito.map((l) => l.plato || 1));
  for (const n of [...platosLlevar]) if (!con.has(n) && n !== platoActual) platosLlevar.delete(n);
  if (modalidad === 'aqui' && con.size > 0 && [...con].every((n) => platosLlevar.has(n))) { platosLlevar.clear(); fijarModalidad('llevar'); }
}
function elegirTipo(m) {
  const n = platoActual;
  if (ordenDestino) {   // pedido ya levantado: solo se decide por plato entre «aquí» y «para llevar»
    if (!mixtoPosible() || esTodo(m)) return;
    if (m === 'llevar') platosLlevar.add(n); else platosLlevar.delete(n);
    pintarCarrito();
    return;
  }
  if (esTodo(m)) { if (hayMezcla()) return; platosLlevar.clear(); fijarModalidad(m); pintarCarrito(); return; }
  const platos = platosEnUso();
  if (platos.length === 1 || esTodo(modalidad)) { platosLlevar.clear(); fijarModalidad(m); pintarCarrito(); return; }
  const mods = platos.map((x) => (x === n ? m : modDePlato(x)));
  platosLlevar.clear();
  if (mods.every((x) => x === 'aqui')) fijarModalidad('aqui');
  else if (mods.every((x) => x === 'llevar')) fijarModalidad('llevar');
  else { platos.forEach((x, i) => { if (mods[i] === 'llevar') platosLlevar.add(x); }); fijarModalidad('aqui'); }
  pintarCarrito();
}
function pintarTipo() {
  const bloque = $('tipo-bloque');
  const variosPlatos = platosEnUso().length > 1 && !esTodo(modalidad);   // con 2+ platos «Recoger» y «A domicilio» desaparecen
  const hay = pintarTipoAgrupado(bloque, modDePlato(platoActual),
    (m) => !(esTodo(m) && (!!ordenDestino || variosPlatos)),
    (m) => (!tiposOk.includes(m) ? RAZON_TIPO_APAGADO : (esTodo(m) && hayMezcla() ? 'No se puede si unos platos son para comer aquí y otros para llevar' : '')));
  bloque.hidden = (!!ordenDestino && !mixtoPosible()) || !hay;
  $('tipo-plato').hidden = platosEnUso().length < 2;
  $('tipo-plato').textContent = `Tipo del plato ${platoActual} (elige el plato en «Plato:» más abajo)`;
}
let platosBase = 0;            // platos que ya tiene el pedido al que se agrega
const maxPlato = () => Math.max(platoActual, platosBase, ...carrito.map((l) => l.plato || 1));

function agregarLinea(producto, extras, cantidad, notas, plato = platoActual) {
  const nueva = { producto, extras, cantidad, notas, plato };
  const igual = carrito.find((l) => clave(l) === clave(nueva));
  if (igual) igual.cantidad = Math.min(50, igual.cantidad + cantidad);
  else carrito.push(nueva);
  pintarCarrito();
}

function pintarCarrito() {
  const caja = $('lineas');
  caja.replaceChildren();

  if (carrito.length === 0) {
    caja.append(el('p', 'vacio', 'Toca un producto del menú o escribe un código rápido.'));
  }
  normalizarTipo();
  pintarPlatos();
  pintarTipo();
  const mezcla = (ordenDestino ? ordenDestino.modalidad === 'aqui' : modalidad === 'aqui') && platosLlevar.size > 0;
  const hayVarios = maxPlato() > 1;
  const ordenado = [...carrito].sort((a, b) => a.plato - b.plato);
  let ultimo = 0;
  for (const l of ordenado) {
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
    ctl.append(menos, num, mas);
    // Editar: solo para platillos con opciones; reabre la hoja con lo elegido para cambiarlo sin quitar y volver a agregar
    if (l.producto.extras && l.producto.extras.length) {
      const editar = el('button', 'btn editar-linea', '✏️'); editar.type = 'button'; editar.title = 'Editar opciones'; editar.setAttribute('aria-label', 'Editar opciones');
      editar.addEventListener('click', () => abrirOpciones(l.producto, l));
      ctl.append(editar);
    }
    ctl.append(quitar);
    fila.append(ctl);
    caja.append(fila);
  }

  pintarTotales();
  cotizarPromos();
  actualizarEspera();
  guardarCarrito();
}

function pintarTotales() {
  pintarNotaEnvio();
  const total = dinero.format(totalCarrito());
  const piezas = carrito.reduce((s, l) => s + l.cantidad, 0);
  $('total').textContent = total;
  $('barra-total').textContent = total;
  $('barra-texto').textContent = piezas ? `Ver pedido (${piezas})` : 'Ver pedido';
  const pl = $('promo-lineas'); pl.replaceChildren();
  for (const p of promoCarrito.promos) { const f = el('div', 'promo-linea'); f.append(el('span', '', '🎁 ' + p.nombre), el('strong', '', '−' + dinero.format(p.ahorro))); pl.append(f); }
  if (cuponInfo && !ordenDestino) { const f = el('div', 'promo-linea'); f.append(el('span', '', '🏷️ Cupón ' + cuponInfo.codigo), el('strong', '', '≈ −' + dinero.format(cuponInfo.monto))); pl.append(f); }
  pintarSelectorPromo(pl, promoCarrito, promoElegida, (v) => { promoElegida = v; cotizarPromos(); });
  pl.hidden = pl.children.length === 0;
  pintarCupon();
  pintarPago();
}

/* Promociones automáticas: el servidor dice cuánto se ahorra con lo que hay en el carrito (si el pedido es nuevo; al agregar a uno existente las recalcula al guardar) */
let promoTimer = null, promoSolicitud = 0;
function cotizarPromos() {
  clearTimeout(promoTimer);
  if (!carrito.length || ordenDestino) {
    if (promoCarrito.ahorro || promoCarrito.promos.length || cuponInfo) { promoCarrito = { ahorro: 0, promos: [] }; promoElegida = null; cuponInfo = null; pintarTotales(); }
    return;
  }
  promoTimer = setTimeout(async () => {
    const id = ++promoSolicitud;
    let r = { ahorro: 0, promos: [] };
    try { r = await enviarJson(API + 'ordenes-cotizar.php', { modalidad, items: itemsParaServidor(), cupon: cuponCodigo || undefined, promo: promoElegida === null ? undefined : promoElegida }); } catch { /* sin promociones que mostrar */ }
    if (id !== promoSolicitud) return;
    aplicarRespuestaCupon(r);
    promoCarrito = { ahorro: r.ahorro || 0, promos: r.promos || [], modo: r.modo, opciones: r.opciones || [] };
    pintarTotales();
  }, 250);
}

/* ¿Cómo pagará? Muestra cuánto es según el método (con comisión si es tarjeta) y el cambio si es efectivo */
function pintarPago() {
  document.querySelectorAll('#pp-botones .btn').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.pago === pagoPrevisto)));
  const d = $('pp-detalle');
  const total = totalCarrito();
  if (!pagoPrevisto || total <= 0) { d.hidden = true; d.replaceChildren(); return; }
  d.hidden = false;
  const previo = document.getElementById('pp-recibido') ? document.getElementById('pp-recibido').value : '';
  d.replaceChildren();
  if (pagoPrevisto === 'tarjeta') {
    const c = comisionTarjeta(total);
    d.append(...(c > 0 ? [el('p', 'pp-linea', `Pedido ${dinero.format(total)} + comisión de tarjeta ${dinero.format(c)}`)] : []), el('p', 'pp-total', `Total con tarjeta: ${dinero.format(total + c)}`));
  } else if (pagoPrevisto === 'transferencia') {
    d.append(el('p', 'pp-total', `Total a transferir: ${dinero.format(total)}`), el('p', 'pp-linea', 'Concepto: el nombre de quien pide · CLABE en la pantalla del cliente'));
  } else {
    d.append(el('p', 'pp-total', `Total en efectivo: ${dinero.format(total)}`));
    const fila = el('label', 'pp-recibido', '¿Con cuánto paga? ');
    const inp = document.createElement('input');
    inp.type = 'number'; inp.inputMode = 'decimal'; inp.min = '0'; inp.step = '1'; inp.id = 'pp-recibido'; inp.placeholder = '0'; inp.value = previo;
    const cambio = el('p', 'pp-cambio');
    const calc = () => { const v = parseFloat(inp.value); cambio.textContent = Number.isFinite(v) && v > 0 ? (v >= total ? `Cambio: ${dinero.format(v - total)}` : `Faltan ${dinero.format(total - v)}`) : ''; };
    inp.addEventListener('input', calc);
    fila.append(inp);
    d.append(fila, cambio);
    calc();
  }
}
document.querySelectorAll('#pp-botones .btn').forEach((b) => b.addEventListener('click', () => {
  pagoPrevisto = pagoPrevisto === b.dataset.pago ? null : b.dataset.pago;   // tocar otra vez lo quita
  pintarPago();
}));

function pintarPlatos() {
  const caja = $('platos');
  caja.replaceChildren(el('span', 'platos-et', 'Plato:'));
  for (let n = 1; n <= maxPlato(); n++) {
    const b = el('button', 'btn plato-chip' + (n === platoActual ? ' activo' : ''), String(n) + (esLlevar(n) ? ' 🥡' : ''));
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


/* ------------------------------------------------------------------ */
/*  Combos: precio fijo con espacios a elegir                           */
/* ------------------------------------------------------------------ */

const combosVisibles = () => combosMenu.filter((k) => !k.modalidades.length || k.modalidades.includes(ordenDestino ? ordenDestino.modalidad : modalidad));
function refrescarCombos() {
  if (!Array.isArray(menu) || !combosMenu.length) return;
  if (categoriaActiva === menu.length && !combosVisibles().length) categoriaActiva = 0;
  pintarCategorias(); pintarProductos();
}
const itemsParaServidor = () => carrito.map((l) => (l.combo
  ? { combo_id: l.combo.id, elecciones: l.elecciones, cantidad: l.cantidad, notas: l.notas, plato: l.plato, llevar: esLlevar(l.plato) }
  : { producto_id: l.producto.id, cantidad: l.cantidad, extras: l.extras.map((x) => x.id), notas: l.notas, plato: l.plato, llevar: esLlevar(l.plato) }));

function pintarCombos(caja) {
  for (const k of combosVisibles()) {
    const b = el('button', 'pr' + (k.agotado ? ' agotado' : '')); b.type = 'button';
    const foto = el('div', 'pr-foto');
    if (k.foto) { const img = document.createElement('img'); img.src = '../' + k.foto; img.alt = ''; img.loading = 'lazy'; foto.append(img); }
    else { foto.classList.add('vacia'); foto.append(el('span', 'sin-foto', '🍱')); }
    const info = el('div', 'pr-info');
    info.append(el('span', 'pr-nombre', k.nombre));
    if (k.descripcion) info.append(el('span', 'pr-desc', k.descripcion));
    info.append(el('span', 'pr-precio', dinero.format(k.precio)), el('span', 'pr-mas', k.agotado ? '' : 'armar combo ›'));
    if (k.agotado) info.append(el('span', 'pr-agotado', 'AGOTADO HOY'), el('span', 'pr-desc', k.motivo || ''));
    b.append(foto, info);
    b.addEventListener('click', () => { if (k.agotado) avisar(`${k.nombre} está agotado hoy. Mantén presionado para habilitarlo.`, true); else abrirCombo(k); });
    mantenerPresionado(b, () => alternarAgotadoCombo(k));   // mismo gesto que un platillo: marcar o volver a habilitar
    caja.append(b);
  }
}

/** Arma la línea del carrito para un combo con lo elegido (o null si lo elegido ya no cuadra con el combo). */
function lineaCombo(k, elecciones, cantidad, notas, plato) { return cmbLinea(k, elecciones, cantidad, notas, plato, (id) => porId.get(id)); }
const dlgCombo = $('dlg-combo');
cmbRutaFoto = (f) => '../' + f;
let cmbActual = null, cmbCantidad = 1, cmbEstado = new Map();   // estado: espacio_id → [{ producto_id, extras }] (una por pieza)
function cmbPintar() {
  const k = cmbActual;
  cmbPintarEspacios($('cmb-espacios'), k, cmbEstado, (id) => porId.get(id), cmbPintar);
  $('cmb-precio').textContent = `${dinero.format(k.precio + cmbExtraTotal(k, cmbEstado, (id) => porId.get(id)))} por combo`;
  $('cmb-cantidad').textContent = String(cmbCantidad);
  const unit = k.precio + cmbExtraTotal(k, cmbEstado, (id) => porId.get(id));
  $('cmb-agregar').textContent = 'Agregar · ' + dinero.format(unit * cmbCantidad);
  $('cmb-error').textContent = '';
}
function abrirCombo(k) {
  cmbActual = k; cmbCantidad = 1; cmbEstado = cmbEstadoInicial(k, (id) => porId.get(id));
  $('cmb-titulo').textContent = k.nombre;
  $('cmb-desc').textContent = k.descripcion || ''; $('cmb-desc').hidden = !k.descripcion;
  $('cmb-notas').value = ''; $('cmb-error').textContent = '';
  const fo = $('cmb-foto'); fo.hidden = !k.foto; if (k.foto) fo.src = '../' + k.foto;
  cmbPintar();
  dlgCombo.showModal();
}
$('cmb-menos').addEventListener('click', () => { cmbCantidad = Math.max(1, cmbCantidad - 1); cmbPintar(); });
$('cmb-mas').addEventListener('click', () => { cmbCantidad = Math.min(20, cmbCantidad + 1); cmbPintar(); });
$('cmb-cancelar').addEventListener('click', () => dlgCombo.close());
$('form-combo').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const k = cmbActual, elegido = cmbEleccionesDe(k, cmbEstado);
  const falta = cmbValidar(k, cmbEstado, (id) => porId.get(id));
  if (falta) { cmbAvisar(k, cmbEstado, (id) => porId.get(id)); return; }
  const nueva = lineaCombo(k, elegido, cmbCantidad, $('cmb-notas').value.trim(), platoActual);
  if (!nueva) { $('cmb-error').textContent = 'Alguno de los platillos elegidos ya no está disponible.'; return; }
  const igual = carrito.find((l) => clave(l) === clave(nueva));
  if (igual) igual.cantidad = Math.min(20, igual.cantidad + nueva.cantidad); else carrito.push(nueva);
  dlgCombo.close();
  pintarCarrito();
});

/* El pedido en curso sobrevive a una recarga accidental de la página. */
function guardarCarrito() {
  try {
    sessionStorage.setItem(claveLS('pedido_en_curso'), JSON.stringify({
      cliente: $('cliente').value, notas: $('notas-orden').value,
      plato: platoActual,
      llevar: [...platosLlevar],
      // "Agregando al pedido #…": se recuerda para que, si la página se recarga, no vuelva a pedir el nombre del cliente
      destino: ordenDestino ? { id: ordenDestino.id, turno: ordenDestino.turno, nombre_cliente: ordenDestino.nombre_cliente, modalidad: ordenDestino.modalidad, llevarPlatos: ordenDestino.llevarPlatos, platos: ordenDestino.platos, desdeCocina: venimosDeCocina } : null,
      lineas: carrito.map((l) => (l.combo ? { combo_id: l.combo.id, elecciones: l.elecciones, cantidad: l.cantidad, notas: l.notas, plato: l.plato } : { id: l.producto.id, extras: l.extras.map((x) => x.id), cantidad: l.cantidad, notas: l.notas, plato: l.plato })),
    }));
  } catch { /* sin almacenamiento: no pasa nada */ }
}
let pendiente = null;
function restaurarCarrito() {
  try { pendiente = JSON.parse(sessionStorage.getItem(claveLS('pedido_en_curso')) || 'null'); } catch { pendiente = null; }
  if (!pendiente) return;
  $('cliente').value = pendiente.cliente || '';
  $('notas-orden').value = pendiente.notas || '';
  // se reconstruye en cargarMenu() con datos frescos
  carrito = (pendiente.lineas || []).map((l) => (l.combo_id ? { combo: { id: l.combo_id }, elecciones: l.elecciones || [], producto: { id: -l.combo_id }, extras: [], cantidad: l.cantidad, notas: l.notas || '', plato: l.plato || 1 } : { producto: { id: l.id }, extras: l.extras.map((id) => ({ id })), cantidad: l.cantidad, notas: l.notas || '', plato: l.plato || 1 }));
  platoActual = pendiente.plato || 1;
  platosLlevar.clear(); (pendiente.llevar || []).forEach((n) => platosLlevar.add(n));
}
$('cliente').addEventListener('input', guardarCarrito);
$('notas-orden').addEventListener('input', guardarCarrito);

$('btn-vaciar').addEventListener('click', async () => {
  if (carrito.length === 0 || await confirmar('¿Vaciar el pedido en curso?', { si: 'Vaciar', peligro: true })) vaciarTodo();
});
/* Modo "agregar a un pedido ya levantado" (el cliente pidió algo más) */
let ordenDestino = null;
function fijarDestino(o) {
  ordenDestino = o;
  if (o) (o.llevarPlatos || []).forEach((n) => platosLlevar.add(n));
  platosBase = o ? (o.platos || 1) : 0;
  if (o) platoActual = platosBase;
  else platoActual = 1;
  $('destino').hidden = !o;
  $('datos-pedido').hidden = !!o;
  $('campos-cliente').hidden = !!o;
  if (typeof actualizarMesa === 'function') actualizarMesa();
  if (o) $('destino-texto').textContent = `Agregando al pedido #${o.turno.slice(-3)} · ${o.nombre_cliente}`;
  $('btn-levantar').textContent = o ? 'Agregar al pedido' : 'Levantar pedido';
  $('btn-levantar-pagar').textContent = o ? '💵 Agregar y pagar ahora' : '💵 Levantar y pagar ahora';
  pintarCarrito();
}
$('destino-quitar').addEventListener('click', () => { fijarDestino(null); avisar('Se canceló: vuelves a un pedido nuevo'); });

function vaciarTodo() {
  fijarDestino(null);
  fijarModalidad(tipoInicial());
  $('telefono').value = ''; dirMostrador.limpiar(); $('dom-referencias').value = '';
  $('mesa').value = '';
  cuando.fijar(null);
  cuando.fijar(null);
  platoActual = 1;
  platosLlevar.clear();
  pagoPrevisto = null;
  carrito = [];
  $('cliente').value = '';
  $('notas-orden').value = '';
  $('pedido-error').textContent = '';
  tokenPedido = nuevoToken();
  pintarCarrito();
}

/* Hoja del pedido en celular */
$('barra-carrito').addEventListener('click', () => $('carrito').classList.add('abierto'));
$('btn-cerrar-carrito').addEventListener('click', () => $('carrito').classList.remove('abierto'));

/* ------------------------------------------------------------------ */
/*  Código rápido:  "2Arra 1HChTodo xChil 1CharoChBAsa"                  */
/* ------------------------------------------------------------------ */

$('form-codigo').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const msg = $('codigo-msg');
  msg.textContent = '';
  const texto = $('codigo-rapido').value.trim();
  if (!texto) return;

  const r = interpretarCodigos(texto, menu, { plato: platoActual, maxPlato: maxPlato() });
  if (r.error) { msg.textContent = r.error; return; }
  const agotado = r.lineas.find((l) => l.producto.agotado);
  if (agotado) { msg.textContent = `${agotado.producto.nombre} está agotado hoy.`; return; }
  const sinOpcion = r.lineas.find((l) => faltaOpcion(l.producto, l.extras.map((x) => x.id)));
  if (sinOpcion) { msg.textContent = `${sinOpcion.producto.nombre} necesita una opción obligatoria: tócalo en el menú para elegirla.`; return; }
  const nuevas = r.lineas;
  for (const l of nuevas) agregarLinea(l.producto, l.extras, l.cantidad, '', l.plato);
  platoActual = r.plato;
  $('codigo-rapido').value = '';
  avisar(nuevas.length === 1 ? `${nuevas[0].producto.nombre} agregado` : `${nuevas.length} productos agregados`);
});

/* ------------------------------------------------------------------ */
/*  Levantar el pedido                                                 */
/* ------------------------------------------------------------------ */

async function levantar(pagarAhora = false) {
  if (enviando) return;
  const error = $('pedido-error');
  error.textContent = '';
  const cliente = $('cliente').value.trim();
  if (carrito.length === 0) { error.textContent = 'Agrega al menos un producto.'; return; }
  if (cuando.incompleto()) { error.textContent = 'Completa la hora del pedido agendado (hora, minutos y AM/PM) o quita la agenda.'; return; }
  if (mesaObligatoria()) {
    if (!mesas.length) { error.textContent = 'Esta sucursal no tiene mesas. Pide al administrador que las cree en “Sucursales y mesas”.'; return; }
    if (!$('mesa').value) { error.textContent = 'Elige la mesa del pedido.'; $('mesa').focus(); return; }
  } else if (!cliente && !ordenDestino && !nombreOpcional()) { error.textContent = modalidad === 'aqui' && mesas.length ? 'Elige la mesa o escribe el nombre del cliente.' : 'Escribe el nombre del cliente.'; $('cliente').focus(); return; }

  if (!ordenDestino && modalidad === 'domicilio') {
    const errDir = dirMostrador.validar();
    if (errDir) { error.textContent = errDir; return; }
    if (!$('telefono').value.trim()) { error.textContent = 'Para un pedido a domicilio escribe el teléfono del cliente (10 dígitos).'; $('telefono').focus(); return; }
  }
  enviando = true;
  const boton = pagarAhora ? $('btn-levantar-pagar') : $('btn-levantar');
  $('btn-levantar').disabled = true; $('btn-levantar-pagar').disabled = true;
  boton.textContent = 'Enviando…';
  try {
    const r = await enviarJson(API + 'ordenes.php', {
      token: tokenPedido,
      orden_id: ordenDestino ? ordenDestino.id : undefined,
      nombre_cliente: cliente,
      modalidad,
      mesa_id: modalidad === 'aqui' && $('mesa').value ? Number($('mesa').value) : undefined,
      confirmar_reserva: modalidad === 'aqui' && campoMesa.reservaConfirmada() ? true : undefined,
      pago_previsto: pagoPrevisto || undefined,
      telefono: esTodo(modalidad) ? $('telefono').value.trim() : undefined,
      ...(modalidad === 'domicilio' ? dirMostrador.leer() : {}),
      referencias: modalidad === 'domicilio' ? $('dom-referencias').value.trim() : undefined,
      ...cuando.datos(),
      notas: $('notas-orden').value.trim(),
      items: itemsParaServidor(),
      cupon: !ordenDestino && cuponInfo ? cuponCodigo : undefined,
      promo: !ordenDestino && promoElegida !== null ? promoElegida : undefined,
    });
    if (r.cupon_aviso) avisar('Pedido levantado, pero el cupón no se aplicó: ' + r.cupon_aviso);
    cuponCodigo = ''; cuponInfo = null; cuponError = ''; $('cupon-codigo').value = '';
    $('listo-titulo').textContent = ordenDestino ? 'Productos agregados al pedido' : 'Pedido levantado';
    $('listo-turno').textContent = r.orden.turno;
    $('listo-cliente').textContent = r.orden.nombre_cliente;
    $('listo-total').textContent = dinero.format(r.orden.total);
    const esp = $('listo-espera');
    esp.hidden = r.orden.estimado == null && !r.orden.para;
    esp.textContent = r.orden.estimado != null ? `⏱ Tiempo de espera estimado: ${r.orden.estimado} min` + (r.orden.delante > 0 ? ` · ${r.orden.delante} ${r.orden.delante === 1 ? 'pedido' : 'pedidos'} por delante` : '')
      : r.orden.para ? `📅 Agendado para las ${hora12(r.orden.para)}` : '';
    $('carrito').classList.remove('abierto');
    vaciarTodo();
    if (pagarAhora) {   // directo a Caja con la ventana de cobro de este pedido abierta
      if (cajaEnPedidos) abrirCaja(r.orden.id); else location.href = '../caja/?orden=' + r.orden.id;
      return;
    }
    if (venimosDeCocina) {   // vienen de editar en cocina: regresan solos a la cocina (no levantan pedidos nuevos)
      avisar('Agregado al pedido ✓');
      setTimeout(() => { location.href = '../cocina/'; }, 600);
      return;
    }
    $('listo-volver').hidden = true;
    $('dlg-listo').showModal();
  } catch (err) {
    error.textContent = err.message;
    avisar(err.message, true);   // también como aviso grande, por si el panel del pedido está cerrado
    if (err.estado === 401) await iniciar();
  } finally {
    enviando = false;
    $('btn-levantar').disabled = false; $('btn-levantar-pagar').disabled = false;
    $('btn-levantar').textContent = ordenDestino ? 'Agregar al pedido' : 'Levantar pedido';
    $('btn-levantar-pagar').textContent = ordenDestino ? '💵 Agregar y pagar ahora' : '💵 Levantar y pagar ahora';
  }
}
$('btn-levantar').addEventListener('click', () => levantar(false));
$('btn-levantar-pagar').addEventListener('click', () => levantar(true));
$('listo-nuevo').addEventListener('click', () => { $('dlg-listo').close(); $('codigo-rapido').focus(); });

/* ------------------------------------------------------------------ */
/*  Editar un pedido ya levantado (aunque ya esté listo)               */
/* ------------------------------------------------------------------ */

const edCuando = montarCuando($('ed-cuando'), { abierto: true });
let editandoId = null;
let editandoOrden = null;
const ESTADO_ITEM = { pendiente: 'Pendiente', preparando: 'Preparando', listo: 'Listo' };

async function abrirEditar(id) {
  editandoId = id;
  edQuiereDomicilio = false;
  dirEdicion.limpiar(); $('ed-dom-referencias').value = ''; $('ed-dom-telefono').value = '';
  edCuando.fijar(null);
  $('ed-error').textContent = '';
  if (await refrescarEditar()) { if (!$('dlg-editar').open) $('dlg-editar').showModal(); }
}

async function refrescarEditar() {
  try {
    const r = await pedir(API + 'ordenes.php');
    editandoOrden = r.ordenes.find((o) => o.id === editandoId) || null;
  } catch (err) { $('ed-error').textContent = err.message; return false; }
  if (!editandoOrden || !['nueva', 'preparando', 'lista'].includes(editandoOrden.estado)) {
    if ($('dlg-editar').open) $('dlg-editar').close();
    avisar('Ese pedido ya no se puede editar');
    return false;
  }
  pintarEditar();
  return true;
}

function pintarEditar() {
  const o = editandoOrden;
  $('ed-titulo').textContent = `#${o.turno.slice(-3)} · ${o.nombre_cliente}` + (o.mesa ? ` · ${etiquetaMesa(o)}` : '');
  $('ed-mesa-fila').hidden = !mesas.length;
  const sm = mesas.find((m) => m.nombre === o.mesa && (o.mesa_zona ? (zonasPed.find((z) => z.id === m.zona_id) || {}).nombre === o.mesa_zona : true));
  $('ed-mesa').value = sm ? String(sm.id) : '';
  document.querySelectorAll('#ed-modalidad .mod-btn').forEach((b) => { const off = !tiposOk.includes(b.dataset.mod); b.disabled = off; b.title = off ? RAZON_TIPO_APAGADO : ''; b.setAttribute('aria-pressed', String(b.dataset.mod === o.modalidad)); });
  pintarEditarDomicilio();
  $('ed-total').textContent = `Total ${dinero.format(o.total)} · ${ETIQUETA_ESTADO[o.estado]}` + (o.para ? ` · 🕒 para las ${hora12(o.para)}` : '');
  const caja = $('ed-platos');
  caja.replaceChildren();
  const platos = [...new Set(o.items.map((i) => i.plato))].sort((a, b) => a - b);
  for (const n of platos) {
    const bloque = el('section', 'ed-plato');
    const llevaN = o.items.some((x) => x.plato === n && x.llevar);
    bloque.append(el('h3', 'plato-titulo' + (llevaN ? ' llevar' : ''), `Plato ${n}` + (llevaN ? ' · 🥡 PARA LLEVAR' : '')));
    for (const i of o.items.filter((x) => x.plato === n)) {
      const fila = el('div', 'ed-item');
      const extras = i.extras.map((x) => x.nombre).join(', ');
      const txt = el('div', 'ed-nombre', i.nombre + (extras ? ' — ' + extras : ''));
      txt.append(el('span', 'estado-chip', ESTADO_ITEM[i.estado]));
      fila.append(txt);
      if (i.notas) fila.append(el('div', 'linea-detalle', `“${i.notas}”`));
      const ctl = el('div', 'linea-ctl');
      const menos = el('button', 'btn', '−'); menos.type = 'button'; menos.disabled = i.cantidad <= 1;
      const num = el('output', '', String(i.cantidad));
      const mas = el('button', 'btn', '＋'); mas.type = 'button'; mas.disabled = i.cantidad >= 50;
      const quitar = el('button', 'btn peligro quitar', 'Quitar'); quitar.type = 'button';
      menos.addEventListener('click', () => accionEditar({ accion: 'cantidad', item_id: i.id, cantidad: i.cantidad - 1 }));
      mas.addEventListener('click', () => accionEditar({ accion: 'cantidad', item_id: i.id, cantidad: i.cantidad + 1 }));
      quitar.addEventListener('click', async () => {
        if (window.controlCocina && controlCocina.activo) {
          try { const m = await pedirMotivoControl(controlCocina, `Quitar ${i.cantidad}× ${i.nombre} del pedido`); if (m) accionEditar({ accion: 'quitar_item', item_id: i.id, ...m }); } catch (e) { $('ed-error').textContent = e.message; }
        } else if (await confirmar(`¿Quitar ${i.cantidad}× ${i.nombre} del pedido?`, { si: 'Quitar', peligro: true })) accionEditar({ accion: 'quitar_item', item_id: i.id });
      });
      ctl.append(menos, num, mas, quitar);
      if (i.estado !== 'listo') {
        const sale = el('button', 'btn salio', '✓ Ya salió');
        sale.type = 'button';
        sale.title = 'Marcar este renglón como ya hecho/entregado';
        sale.addEventListener('click', () => accionEditar({ accion: 'item', item_id: i.id, estado: 'listo' }));
        ctl.append(sale);
      }
      fila.append(ctl);
      bloque.append(fila);
    }
    const agregar = el('button', 'btn', `＋ Agregar al plato ${n}`);
    agregar.type = 'button';
    agregar.addEventListener('click', () => agregarAPlato(n));
    bloque.append(agregar);
    caja.append(bloque);
  }
  pintarAccionesEditar(o);
}

/* Cerrar, cobrar o cancelar el pedido desde el mismo editor */
function pintarAccionesEditar(o) {
  const caja = $('ed-acciones');
  caja.replaceChildren();
  const pago = el('div', 'ed-pago ' + (o.pagado ? 'ok' : 'debe'));
  pago.append(el('span', '', o.pagado ? 'Pagado ✓' : 'Sin pagar'), el('strong', '', dinero.format(o.total)));
  if (!o.pagado) {
    const cb = el('a', 'btn principal', '💵 Cobrar en caja');
    cb.href = '../caja/?orden=' + o.id;
    pago.append(cb);
  }
  caja.append(pago);

  const fila = el('div', 'ed-fila-botones');
  const cerrar = el('button', 'btn verde', '✓ Ya se entregó todo');
  cerrar.type = 'button';
  cerrar.addEventListener('click', async () => {
    if (!(await confirmar(`¿Marcar todo el pedido de ${o.nombre_cliente} como entregado?`, { si: 'Entregado' }))) return;
    try { await enviarJson(API + 'cocina.php', { accion: 'cerrar', orden_id: o.id }); $('dlg-editar').close(); avisar(`Pedido #${o.turno.slice(-3)} entregado` + (o.pagado ? '' : ' · falta cobrar')); }
    catch (err) { $('ed-error').textContent = err.message; }
  });
  const cancelar = el('button', 'btn peligro', 'Cancelar pedido');
  cancelar.type = 'button';
  cancelar.addEventListener('click', async () => {
    if (!(await confirmar(`¿Cancelar el pedido #${o.turno.slice(-3)} de ${o.nombre_cliente}? La cocina recibirá un aviso.` + (o.pagado ? '\n\nYa estaba pagado: Caja lo mostrará para devolver el dinero.' : ''), { si: 'Cancelar pedido', no: 'Volver', peligro: true }))) return;
    let motivo = {};
    try { motivo = await pedirMotivoControl(window.controlCocina, `Cancelar el pedido #${o.turno.slice(-3)}`); } catch (e) { $('ed-error').textContent = e.message; return; }
    if (motivo === null) return;
    try { await enviarJson(API + 'cocina.php', { accion: 'cancelar', orden_id: o.id, ...motivo }); $('dlg-editar').close(); avisar(`Pedido #${o.turno.slice(-3)} cancelado`); }
    catch (err) { $('ed-error').textContent = err.message; }
  });
  fila.append(cerrar, cancelar);
  caja.append(fila);
}

$('ed-mesa').addEventListener('change', () => { if (editandoOrden) accionEditar({ accion: 'mesa', orden_id: editandoOrden.id, mesa_id: Number($('ed-mesa').value) || 0 }); });
let edQuiereDomicilio = false;   // eligió «A domicilio» y todavía falta la dirección
document.querySelectorAll('#ed-modalidad .mod-btn').forEach((b) => b.addEventListener('click', () => {
  if (!editandoOrden) return;
  if (b.dataset.mod === 'domicilio') { edQuiereDomicilio = true; pintarEditarDomicilio(); return; }
  edQuiereDomicilio = false;
  if (editandoOrden.modalidad !== b.dataset.mod) accionEditar({ accion: 'modalidad', orden_id: editandoOrden.id, modalidad: b.dataset.mod });
  else pintarEditarDomicilio();
}));
/** Datos de entrega del pedido que se edita: se muestran si ya es a domicilio o si acaban de elegir ese tipo. */
function pintarEditarDomicilio() {
  const o = editandoOrden;
  if (!o) return;
  const es = o.modalidad === 'domicilio';
  $('ed-dom').hidden = !(es || edQuiereDomicilio);
  document.querySelectorAll('#ed-modalidad .mod-btn').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mod === (edQuiereDomicilio ? 'domicilio' : o.modalidad))));
  if ($('ed-dom').hidden) return;
  if (es && !edQuiereDomicilio) {
    if (!$('ed-dom-dir').contains(document.activeElement) && document.activeElement !== $('ed-dom-referencias') && document.activeElement !== $('ed-dom-telefono')) {
      dirEdicion.poner(o.dom || { calle: o.direccion || '' }); $('ed-dom-referencias').value = o.referencias || ''; $('ed-dom-telefono').value = o.telefono || '';
    }
  } else if (!$('ed-dom-telefono').value && o.telefono) $('ed-dom-telefono').value = o.telefono;
  $('ed-dom-envio').hidden = !(envioDom > 0);
  $('ed-dom-envio').textContent = es ? `Envío incluido en el total: ${dinero.format(o.costo_envio || 0)}.` : `Al guardar se suman ${dinero.format(envioDom)} de envío al total` + (envioGratisDesde > 0 ? ` (gratis desde ${dinero.format(envioGratisDesde)}).` : '.');
  $('ed-dom-guardar').textContent = es ? 'Guardar datos de entrega' : 'Pasar a domicilio';
}
$('ed-dom-guardar').addEventListener('click', async () => {
  if (!editandoOrden) return;
  const errDirEd = dirEdicion.validar();
  if (errDirEd) { $('ed-error').textContent = errDirEd; return; }
  if (!$('ed-dom-telefono').value.trim()) { $('ed-error').textContent = 'Escribe el teléfono del cliente (10 dígitos).'; $('ed-dom-telefono').focus(); return; }
  edQuiereDomicilio = false;
  await accionEditar({ accion: 'modalidad', orden_id: editandoOrden.id, modalidad: 'domicilio', ...dirEdicion.leer(), referencias: $('ed-dom-referencias').value.trim(), telefono: $('ed-dom-telefono').value.trim() });
});

$('ed-cuando-guardar').addEventListener('click', () => {
  if (edCuando.incompleto()) { $('ed-error').textContent = 'Escribe la hora.'; return; }
  accionEditar({ accion: 'programar', orden_id: editandoId, ...edCuando.datos() });
});

async function accionEditar(cuerpo) {
  $('ed-error').textContent = '';
  try { await enviarJson(API + 'cocina.php', cuerpo); } catch (err) { $('ed-error').textContent = err.message; }
  await refrescarEditar();
}

function agregarAPlato(n) {
  const o = editandoOrden;
  $('dlg-editar').close();
  mostrar('vista-pedido');
  fijarDestino({ id: o.id, turno: o.turno, nombre_cliente: o.nombre_cliente, modalidad: o.modalidad, llevarPlatos: o.items.filter((i) => i.llevar).map((i) => i.plato), platos: Math.max(1, ...o.items.map((i) => i.plato || 1)) });
  platoActual = n;
  pintarCarrito();
  $('codigo-rapido').focus();
}
$('ed-agregar-menu').addEventListener('click', () => agregarAPlato(Math.max(1, ...editandoOrden.items.map((i) => i.plato || 1))));
$('ed-nuevo-plato').addEventListener('click', () => agregarAPlato(Math.max(1, ...editandoOrden.items.map((i) => i.plato || 1)) + 1));
$('ed-cerrar').addEventListener('click', () => $('dlg-editar').close());
$('dlg-editar').addEventListener('close', () => { if ($('vista-pedido').hidden) cargarSeguimiento(); });

/* ------------------------------------------------------------------ */
/*  Seguimiento: cómo van los pedidos (para informar al cliente)       */
/* ------------------------------------------------------------------ */

let segDatos = null, segRecibido = 0, segTimer = null, segCargando = false, segFirma = '', segEstados = new Map();

function detenerSeguimiento() { if (segTimer) segTimer.detener(); segTimer = null; }

/** Vigila los pedidos mientras haya sesión (aunque se esté tomando un pedido): alimenta Preparando, Listos y el globito del menú. */
function iniciarSeguimiento() {
  if (segTimer) return;
  segDatos = null; segFirma = ''; segEstados = new Map();
  cargarSeguimiento();
  segTimer = suscribirCambios(cargarSeguimiento, { respaldoMs: 3000, url: API + 'eventos' });
}
function abrirSeguimiento() { mostrar('vista-seguimiento'); if (segDatos) pintarSeguimiento(); }
function abrirListos() { mostrar('vista-listos'); if (segDatos) pintarSeguimiento(); }
function abrirCobrar() { mostrar('vista-cobrar'); if (segDatos) pintarSeguimiento(); }
/** Caja se abre dentro de esta misma pantalla (sin perder el menú); «orden» abre directo la ventana de cobro de ese pedido. */
function abrirCaja(ordenId) {
  document.querySelectorAll('dialog[open]').forEach((d) => d.close());
  $('caja-marco').src = '../caja/?embed=1' + (ordenId ? '&orden=' + encodeURIComponent(ordenId) : '');
  mostrar('vista-caja');
}
document.addEventListener('click', (ev) => {
  const a = ev.target.closest('a[href^="../caja/"]');
  if (!a || !conCaja() || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.button !== 0) return;
  ev.preventDefault();
  const m = /orden=(\d+)/.exec(a.getAttribute('href'));
  abrirCaja(m ? m[1] : '');
});
function abrirFinalizados() { mostrar('vista-finalizados'); if (segDatos) pintarSeguimiento(); finHoy(); }

/* ---- Finalizados: tabla por día o rango; cada fila se expande con el desglose. Reabrir solo vale para pedidos de hoy. ---- */
let finModo = 'dia', finDia = '', finDatos = [], finAbiertos = new Set(), finTodo = false, finPuedeReabrir = false, finUltimoN = -1, finSolicitud = 0;
const fISO = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const fDesdeISO = (iso) => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); };
const fSumar = (iso, n) => { const d = fDesdeISO(iso); d.setDate(d.getDate() + n); return fISO(d); };
const fTexto = (iso) => fDesdeISO(iso).toLocaleDateString('es-MX', { weekday: 'short', day: 'numeric', month: 'short' }).replace('.', '');
const METODO_FIN = { efectivo: 'Efectivo', tarjeta: 'Tarjeta', transferencia: 'Transferencia' };
function finRango() {
  const hoy = fISO(new Date());
  if (finModo === '7') return [fSumar(hoy, -6), hoy];
  if (finModo === 'rango') return [$('fin-desde').value || hoy, $('fin-hasta').value || $('fin-desde').value || hoy];
  return [finDia, finDia];
}
function finHoy() { finModo = 'dia'; finDia = fISO(new Date()); $('fin-modo').value = 'dia'; cargarFinalizados(); }
async function cargarFinalizados() {
  const [d, h] = finRango(); const hoy = fISO(new Date());
  $('fin-ant').hidden = $('fin-sig').hidden = finModo !== 'dia'; $('fin-hoy').hidden = finModo === 'dia' && finDia === hoy;
  $('fin-sig').disabled = finDia >= hoy; $('fin-custom').hidden = finModo !== 'rango';
  $('fin-dia').textContent = finModo === 'dia' ? (finDia === hoy ? 'Hoy · ' : '') + fTexto(finDia) : finModo === '7' ? 'Últimos 7 días' : '';
  $('fin-aviso').hidden = h >= hoy && d >= hoy;
  const n = ++finSolicitud;
  try {
    const r = await pedir(API + `cocina/finalizados.php?desde=${d}&hasta=${h}`);
    if (n !== finSolicitud) return;
    finDatos = r.ordenes; finPuedeReabrir = !!r.puede_reabrir;
    pintarFinalizados();
  } catch (err) { if (n === finSolicitud) { $('fin-lista').replaceChildren(el('p', 'vacio', err.message)); } }
}
function pintarFinalizados() {
  const q = $('fin-q').value.trim().toLowerCase();
  const ords = finDatos.filter((o) => !q || `${o.turno.slice(-3)} ${o.mesa || ''} ${o.cliente}`.toLowerCase().includes(q));
  const varios = new Set(finDatos.map((o) => o.dia)).size > 1;
  const filas = []; let diaActual = '';
  for (const o of ords) {
    if (varios && o.dia !== diaActual) {
      diaActual = o.dia; const delDia = ords.filter((x) => x.dia === o.dia);
      filas.push(el('div', 'fz-dia-cab', `${fTexto(o.dia)} · ${delDia.length} ${delDia.length === 1 ? 'pedido' : 'pedidos'} · ${dinero.format(delDia.reduce((t, x) => t + x.total, 0))}`));
    }
    filas.push(filaFinalizado(o));
  }
  $('fin-lista').replaceChildren(...filas);
  if (!ords.length) $('fin-lista').append(el('p', 'vacio', q ? 'Ningún pedido coincide con la búsqueda.' : 'No hay pedidos finalizados en esta fecha.'));
  const tot = ords.reduce((t, o) => t + o.total, 0);
  $('fin-pie-n').textContent = `${ords.length} ${ords.length === 1 ? 'pedido' : 'pedidos'}`; $('fin-pie-t').textContent = dinero.format(tot);
  $('fin-resumen').textContent = ords.length ? `${ords.length} ${ords.length === 1 ? 'pedido' : 'pedidos'} · Total ${dinero.format(tot)}` : '';
  $('fin-btn-q').classList.toggle('on', !!q); $('fin-btn-fil').classList.toggle('on', finModo !== 'dia' || finTodo);
}
function filaFinalizado(o) {
  const it = el('div', 'fz-item'); const abierto = finTodo || finAbiertos.has(o.id); if (abierto) it.classList.add('abierto');
  const fila = el('div', 'fz-row'); fila.tabIndex = 0; fila.setAttribute('role', 'button'); fila.setAttribute('aria-expanded', abierto);
  const mesa = o.mesa ? (/^mesa\b/i.test(o.mesa) ? o.mesa : 'Mesa ' + o.mesa) : o.modalidad === 'domicilio' ? 'A domicilio' : o.modalidad === 'recoger' ? 'Para llevar' : '';
  const quien = el('span', 'fz-mesa', mesa || o.cliente || '—'); if (mesa && o.cliente && o.cliente !== mesa && o.cliente !== o.mesa) quien.append(el('small', '', o.cliente)); else if (!mesa && o.cliente) quien.textContent = o.cliente;
  const pago = el('span', 'fz-pago', ''); if (o.metodo) pago.append(el('span', 'fz-pill', METODO_FIN[o.metodo] || o.metodo));
  fila.append(el('span', 'fz-chev', '›'), el('span', 'fz-num', '#' + o.turno.slice(-3)), quien, el('span', 'fz-hora', o.hora), el('strong', 'fz-tot', dinero.format(o.total)), pago);
  if (finPuedeReabrir && o.de_hoy) {
    const rb = el('button', 'btn chico fz-reabrir', 'Reabrir'); rb.type = 'button';
    rb.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      if (!(await confirmar(`¿Reabrir el pedido #${o.turno.slice(-3)}? Vuelve a cocina con prioridad.`, { si: 'Reabrir' }))) return;
      try { await enviarJson(API + 'cocina.php', { accion: 'reabrir_entregada', orden_id: o.id }); avisar('Pedido reabierto'); }
      catch (err) { avisar(err.message, true); }
      cargarSeguimiento(); cargarFinalizados();
    });
    fila.append(rb);
  } else fila.append(el('span', 'fz-vacio', ''));
  const det = el('div', 'fz-det'); const tabla = el('table');
  for (const l of o.items) {
    const tr = el('tr'); const c2 = el('td', '', l.nombre);
    const extra = [...l.extras.map((x) => '+ ' + x), ...(l.notas ? ['Nota: ' + l.notas] : [])].join(' · '); if (extra) c2.append(el('span', 'fz-x', extra));
    tr.append(el('td', 'fz-c', l.cantidad + '×'), c2, el('td', 'fz-p', dinero.format(l.precio))); tabla.append(tr);
  }
  const meta = el('div', 'fz-meta'); if (o.mesero) meta.append(el('span', '', 'Mesero '), el('b', '', o.mesero)); if (o.hora_cobro) meta.append(el('span', '', ` · Cobrado ${o.hora_cobro}`));
  det.append(tabla, meta); it.append(fila, det);
  const alternar = () => { const a = !it.classList.contains('abierto'); it.classList.toggle('abierto', a); fila.setAttribute('aria-expanded', a); if (a) finAbiertos.add(o.id); else finAbiertos.delete(o.id); };
  fila.addEventListener('click', alternar);
  fila.addEventListener('keydown', (ev) => { if ((ev.key === 'Enter' || ev.key === ' ') && ev.target === fila) { ev.preventDefault(); alternar(); } });
  return it;
}
$('fin-ant').addEventListener('click', () => { finDia = fSumar(finDia, -1); cargarFinalizados(); });
$('fin-sig').addEventListener('click', () => { if (finDia < fISO(new Date())) { finDia = fSumar(finDia, 1); cargarFinalizados(); } });
$('fin-hoy').addEventListener('click', finHoy);
$('fin-modo').addEventListener('change', () => {
  finModo = $('fin-modo').value;
  if (finModo === 'rango' && !$('fin-desde').value) { const hoy = fISO(new Date()); $('fin-desde').value = fSumar(hoy, -6); $('fin-hasta').value = hoy; }
  if (finModo === 'dia' && !finDia) finDia = fISO(new Date());
  cargarFinalizados();
});
for (const id of ['fin-desde', 'fin-hasta']) $(id).addEventListener('change', cargarFinalizados);
$('fin-q').addEventListener('input', pintarFinalizados);
/* En celular la búsqueda y los filtros van tras un icono (lupa y embudo) para ocupar menos espacio */
for (const [btn, cls, foco] of [['fin-btn-q', 'con-q', 'fin-q'], ['fin-btn-fil', 'con-fil', null]]) {
  $(btn).addEventListener('click', () => {
    const top = $(btn).closest('.fz-top'); const abrir = !top.classList.contains(cls);
    top.classList.toggle(cls, abrir); $(btn).setAttribute('aria-expanded', String(abrir));
    if (abrir && foco) $(foco).focus();
  });
}
$('fin-todo').addEventListener('click', () => { finTodo = !finTodo; if (!finTodo) finAbiertos.clear(); $('fin-todo').textContent = finTodo ? 'Contraer todo' : 'Expandir todo'; pintarFinalizados(); });
$('btn-tomar').addEventListener('click', () => mostrar('vista-pedido'));
$('btn-seguimiento').addEventListener('click', abrirSeguimiento);
$('btn-listos').addEventListener('click', abrirListos);
$('btn-cobrar').addEventListener('click', abrirCobrar);
$('btn-finalizados').addEventListener('click', abrirFinalizados);

/** Globito con la cantidad en cada pestaña. tono: 'ambar' (algo por entregar) y 'rojo' (dinero por cobrar) se mueven; 'gris' es solo informativo. */
const globitoPrevio = {};
/** n = cantidad que se muestra; accion = cuántos piden acción ya (con tono ámbar/rojo, solo estos hacen que se mueva; sin ellos queda gris). */
function pintarGlobito(idBoton, n, tono, accion = n) {
  let b = $('cuenta-' + idBoton);
  if (!b) { b = el('span', 'nav-cuenta', ''); b.id = 'cuenta-' + idBoton; $(idBoton).append(b); }
  const t = accion > 0 ? tono : 'gris';
  b.classList.remove('ambar', 'rojo', 'gris'); b.classList.add(t);
  b.hidden = n === 0;
  b.textContent = String(n);
  b.classList.toggle('pulsa', accion > 0 && t !== 'gris');
  if (accion > (globitoPrevio[idBoton] || 0) && t !== 'gris') { b.classList.remove('rebota'); void b.offsetWidth; b.classList.add('rebota'); }   // llegó uno nuevo
  globitoPrevio[idBoton] = accion;
}

/** Resumen compacto de otra etapa (solo nombres): al tocarlo lleva a la pestaña de esa etapa. */
function franja(titulo, ordenes, destino, detalle) {
  const f = el('div', 'seg-franja'); f.tabIndex = 0; f.setAttribute('role', 'button');
  const hd = el('div', 'seg-franja-hd'); hd.append(el('span', '', `${titulo} (${ordenes.length})`), el('span', 'ver', 'Ver ›'));
  f.append(hd);
  for (const o of ordenes) {
    const fila = el('div', 'seg-franja-fila');
    fila.append(el('span', '', `#${o.turno.slice(-3)} ${o.cliente || (o.mesa ? 'Mesa ' + o.mesa : '')}`), el('small', '', detalle(o)));
    f.append(fila);
  }
  f.addEventListener('click', destino);
  f.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); destino(); } });
  return f;
}
const avancePrep = (o) => `${o.items.filter((i) => i.estado === 'listo').length}/${o.items.length} listos${o.pagado ? ' · pagado' : ''}`;

async function cargarSeguimiento() {
  if (segCargando) return;
  segCargando = true;
  try {
    const r = await pedir(API + 'cocina.php?estacion=0');
    segDatos = r; segRecibido = performance.now(); window.controlCocina = r.control;
    fijarUmbralesRestante(r.prioridad);
    // aviso cuando un pedido pasa a "lista"
    for (const o of r.listas) {
      if (segEstados.get(o.id) && segEstados.get(o.id) !== 'lista') avisar(`¡Pedido #${o.turno.slice(-3)} de ${o.cliente} está listo!`);
    }
    segEstados = new Map([...r.ordenes, ...r.listas].map((o) => [o.id, o.estado]));
    const f = JSON.stringify([r.por_cobrar || [], r.ordenes, r.listas, r.programadas || []].map((l) => l.map((o) => ({ ...o, espera: 0, puntaje: 0, restante: 0, estimado: 0, pos: 0 }))));
    if (f !== segFirma) { segFirma = f; pintarSeguimiento(); }
    relojSeguimiento();
  } catch (err) {
    if (err.estado === 401) { detenerSeguimiento(); await iniciar(); }
  } finally { segCargando = false; }
}

function hora12(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}

const segExpandidos = new Set();   // pedidos con la lista de platillos abierta (sobrevive a las actualizaciones)
function tarjetaSeg(o, lista, programada = false) {
  const c = el('article', 'seg-tarjeta ' + (o.modalidad === 'aqui' ? 'aqui' : 'llevar') + (o.modalidad === 'recoger' ? ' recoger' : '') + (lista ? ' lista' : ''));
  c.dataset.espera = String(o.espera);
  const cab = el('div', 'seg-cab');
  const izq = el('div', 'seg-izq');
  izq.append(el('div', 'seg-cliente', o.cliente + (o.origen === 'qr' ? ' 📱' : '')));
  const datos = el('div', 'seg-datos');
  datos.append(el('span', 'seg-turno', '#' + o.turno.slice(-3)), chipModalidad(o.modalidad), ...(o.mesa ? [el('span', 'chip-mesa', '🪑 ' + etiquetaMesa(o))] : []), el('span', '', 'Levantado ' + hora12(o.hora)), el('strong', '', dinero.format(o.total)), el('span', 'estado-chip' + (o.pagado ? '' : ' sin-pagar'), o.pagado ? 'Pagado ✓' : 'Sin pagar'));
  izq.append(datos);
  if (o.modalidad === 'domicilio' && o.direccion) izq.append(el('div', 'linea-detalle', '📍 ' + o.direccion + (o.referencias ? ' · ' + o.referencias : '') + (o.telefono ? ' · 📞 ' + o.telefono : '')));
  const t = el('div', 'seg-espera');
  if (programada) t.append(el('span', 'seg-min seg-prog', hora12(o.para)), el('span', 'seg-lbl', 'agendado'));
  else {
    t.append(el('span', 'seg-min', lista ? '✓' : '—'), el('span', 'seg-lbl', lista ? 'lista' : 'faltan'));
    if (!lista && o.restante != null) { t.dataset.rest = String(o.restante); pintarRestante(t, o.restante, '.seg-min', '.seg-lbl'); }
    if (o.urgente && !lista) c.classList.add('urgente');
  }
  if (!programada && !lista) datos.append(el('span', 'seg-trans', '⏱ 0:00'));
  if (!programada && o.para && !lista) datos.append(el('span', 'chip-para', '🕒 ' + hora12(o.para)));
  cab.append(izq, t);
  c.append(cab);

  const total = o.items.length;
  const listos = o.items.filter((i) => i.estado === 'listo').length;
  const barra = el('div', 'seg-progreso');
  const rel = el('div', 'seg-relleno');
  rel.style.width = `${total ? Math.round((listos / total) * 100) : 0}%`;
  barra.append(rel);
  c.append(barra, el('div', 'seg-cuenta', `${listos} de ${total} renglones listos`));

  const varios = new Set(o.items.map((i) => i.plato)).size > 1 || o.items.some((i) => i.llevar);
  let platoVisto = 0;
  const ul = el('div', 'seg-items');
  for (const i of o.items) {
    if (varios && i.plato !== platoVisto) { platoVisto = i.plato; ul.append(el('h4', 'plato-titulo' + (o.items.some((x) => x.plato === i.plato && x.estado !== 'listo') ? ' con-pendientes' : '') + (i.llevar ? ' llevar' : ''), `Plato ${i.plato}` + (i.llevar ? ' · 🥡 PARA LLEVAR' : ''))); }
    const f = el('div', 'seg-item estado-' + i.estado);
    const extras = i.extras.map((x) => x.nombre).join(', ');
    f.append(el('span', '', `${i.cantidad}× ${i.nombre}${extras ? ' — ' + extras : ''}`), el('span', 'estado-chip', ESTADO_ITEM[i.estado]));
    ul.append(f);
  }
  // Se ve lo que falta; lo que ya está listo se oculta tras "Ver todos"
  const abierto = segExpandidos.has(o.id);
  ul.classList.toggle('ver-listos', abierto);
  const ver = el('button', 'btn seg-ver', '');
  ver.type = 'button';
  const textoVer = () => (ul.classList.contains('ver-listos') ? '▴ Ocultar los listos' : `▾ Ver todos (${listos} listo${listos === 1 ? '' : 's'} oculto${listos === 1 ? '' : 's'})`);
  ver.textContent = textoVer();
  ver.addEventListener('click', () => {
    const abre = !ul.classList.contains('ver-listos');
    ul.classList.toggle('ver-listos', abre);
    if (abre) segExpandidos.add(o.id); else segExpandidos.delete(o.id);
    ver.textContent = textoVer();
  });
  if (listos > 0) c.append(ver);
  c.append(ul);

  const acc = el('div', 'seg-acciones');
  if (lista) {
    const en = el('button', 'btn principal seg-entregar', 'Entregado ✓');
    en.type = 'button';
    en.addEventListener('click', async () => {
      try { await enviarJson(API + 'cocina.php', { accion: 'entregar', orden_id: o.id }); avisar(`Pedido #${o.turno.slice(-3)} entregado`); }
      catch (err) { avisar(err.message, true); }
      cargarSeguimiento();
    });
    acc.append(en);
  }
  if (!o.pagado) {
    const cb = el('a', 'btn seg-cobrar-btn', '💵 Cobrar');
    cb.href = '../caja/?orden=' + o.id;
    acc.append(cb);
  }
  const ed = el('button', 'btn seg-editar', '✎');
  ed.type = 'button';
  ed.title = 'Editar pedido';
  ed.setAttribute('aria-label', 'Editar pedido');
  ed.addEventListener('click', () => abrirEditar(o.id));
  acc.append(ed);
  c.append(acc);
  return c;
}

function pintarSeguimiento() {
  const r = segDatos;
  if (r.puede_cobrar !== undefined && r.puede_cobrar !== puedeCobrarYo) { puedeCobrarYo = r.puede_cobrar; aplicarCaja(); }
  const pc = r.por_cobrar || [];
  $('seg-cobrar').replaceChildren(...pc.map((o) => {
    const t = el('div', 'seg-cobrar-item');
    t.append(el('span', 'nombre', `#${o.turno.slice(-3)} ${o.cliente}`), el('strong', '', dinero.format(o.total)));
    const cb = el('a', 'btn principal', '💵 Cobrar');
    cb.href = '../caja/?orden=' + o.id;
    const ed = el('button', 'btn', '✎ Agregar / editar');
    ed.type = 'button';
    ed.addEventListener('click', () => reabrirYEditar(o.id, o.cliente));
    t.append(ed, cb);
    return t;
  }));
  if (pc.length === 0) $('seg-cobrar').append(el('p', 'vacio', 'No hay entregados por cobrar.'));
  $('cob-n').textContent = `(${pc.length})`;
  // Cascada: todo pedido abierto y sin pagar (aunque siga en cocina o por entregar) cuenta como por cobrar
  const listasSin = r.listas.filter((o) => !o.pagado), prepSin = r.ordenes.filter((o) => !o.pagado);
  const totalCobrar = pc.length + listasSin.length + prepSin.length;
  $('cob-resumen').textContent = totalCobrar ? `${totalCobrar} sin pagar` : '';
  $('cob-franjas').replaceChildren(
    ...(listasSin.length ? [franja('Por entregar', listasSin, abrirListos, (o) => dinero.format(o.total))] : []),
    ...(prepSin.length ? [franja('Preparando', prepSin, abrirSeguimiento, (o) => `${avancePrep(o)} · ${dinero.format(o.total)}`)] : []),
  );
  pintarGlobito('btn-cobrar', totalCobrar, 'rojo', pc.length);
  const fin = r.finalizadas || [];
  finPuedeReabrir = !!r.puede_reabrir;
  if (!$('vista-finalizados').hidden && fin.length !== finUltimoN) cargarFinalizados();
  finUltimoN = fin.length;
  pintarGlobito('btn-finalizados', fin.length, 'gris');
  $('lst-tablero').replaceChildren(...r.listas.map((o) => tarjetaSeg(o, true)));
  if (r.listas.length === 0) $('lst-tablero').append(el('p', 'vacio', 'No hay pedidos listos para entregar.'));
  const faltan = r.listas.length + r.ordenes.length;   // cascada: lo que aún no se entrega (listo o todavía en cocina)
  $('lst-resumen').textContent = faltan ? `${r.listas.length} listos · ${r.ordenes.length} en preparación` : '';
  $('lst-franjas').replaceChildren(...(r.ordenes.length ? [franja('Preparando', r.ordenes, abrirSeguimiento, avancePrep)] : []));
  pintarGlobito('btn-listos', faltan, 'ambar', r.listas.length);
  const prog = r.programadas || [];
  $('seg-prog').replaceChildren(...prog.map((o) => tarjetaSeg(o, false, true)));
  $('seg-prog-bloque').hidden = prog.length === 0;
  $('seg-prog-n').textContent = `(${prog.length})`;
  const tab = $('seg-tablero');
  tab.replaceChildren(...r.ordenes.map((o) => tarjetaSeg(o, false)));
  if (r.ordenes.length === 0) tab.append(el('p', 'vacio', 'No hay pedidos en preparación.'));
  $('seg-prep-titulo').hidden = prog.length === 0;
  $('seg-resumen').textContent = `${r.ordenes.length} en preparación · ${prog.length} agendados`;
  pintarGlobito('btn-seguimiento', r.ordenes.length, 'gris');
}

function relojSeguimiento() {
  if (!segDatos) return;
  const extra = Math.floor((performance.now() - segRecibido) / 1000);
  for (const c of document.querySelectorAll('.seg-tarjeta')) {
    if (c.querySelector('.seg-prog')) continue;
    const seg = Number(c.dataset.espera) + extra;
    const min = Math.floor(seg / 60);
    const tr = c.querySelector('.seg-trans');
    if (tr) tr.textContent = `⏱ ${min}:${String(seg % 60).padStart(2, '0')}`;
  }
  for (const e of document.querySelectorAll('.seg-espera[data-rest]')) {
    pintarRestante(e, Number(e.dataset.rest) - extra, '.seg-min', '.seg-lbl');
  }
}
setInterval(relojSeguimiento, 1000);

/* ------------------------------------------------------------------ */
/*  Etiquetas de estado                                                */
/* ------------------------------------------------------------------ */

const ETIQUETA_ESTADO = { nueva: 'Levantado', preparando: 'En preparación', lista: 'Lista', entregada: 'Entregada', cancelada: 'Cancelada' };

iniciar();






/** Si el tipo en uso ya no se ofrece (el administrador lo apagó), pasa al primero que sí. */
function ajustarTiposOk() {
  if (!tiposOk.includes(modalidad)) { platosLlevar.clear(); fijarModalidad(tipoInicial()); }
  try { pintarTipo(); } catch { /* aún no inicia la pantalla */ }
}


/* ------------------------------------------------------------------ */
/*  Reservaciones (solo si la sucursal las tiene activas)               */
/* ------------------------------------------------------------------ */
const rs = { fecha: '', datos: null, zona: 0, hora: '' };
const RS_ETI = { activa: 'Por llegar', sentada: 'Llegó', cancelada: 'Cancelada', no_llego: 'No llegó' };
const rsPorLlegar = (r) => r.reservas.filter((x) => x.estado === 'activa').length;
async function rsRevisar() {
  let r = { activo: false };
  try { r = await pedir(API + 'reservas.php'); } catch { /* sin reservaciones */ }
  $('btn-reservas').hidden = !r.activo;
  rsContador(r.activo ? rsPorLlegar(r) : 0);
}
/** El menú lateral reconstruye los botones y puede quitar el contador: se pone solo si existe. */
function rsContador(n) { const b = $('rs-cuenta-btn'); if (!b) return; b.textContent = n ? `${n} hoy` : ''; b.hidden = !n; }
async function rsCargar(fecha) {
  const r = await pedir(API + 'reservas.php' + (fecha ? '?fecha=' + encodeURIComponent(fecha) : ''));
  if (!r.activo) { $('btn-reservas').hidden = true; $('dlg-reservas').close(); return; }
  rs.datos = r; rs.fecha = r.fecha; $('rs-dia').value = r.fecha;
  const n = rsPorLlegar(r); $('rs-cuenta').textContent = n ? `· ${n} por llegar` : '';
  if (r.fecha === r.hoy) rsContador(n);
  const lista = $('rs-lista'); lista.replaceChildren();
  if (!r.reservas.length) lista.append(el('p', 'ayuda', 'No hay reservaciones este día.'));
  for (const x of r.reservas) {
    const f = el('div', 'rs-fila' + (x.estado === 'cancelada' || x.estado === 'no_llego' ? ' rs-nada' : ''));
    f.append(el('strong', 'rs-hora', x.hora), el('span', 'rs-quien', `${x.nombre} · ${x.personas} pers. · mesa ${x.mesa}${x.telefono ? ' · ' + x.telefono : ''}${x.notas ? ' · ' + x.notas : ''}`), el('span', 'rs-estado ' + x.estado, RS_ETI[x.estado] || x.estado));
    const acc = (txt, estado) => { const b = el('button', 'btn chico', txt); b.type = 'button'; b.addEventListener('click', async () => { try { await enviarJson(API + 'reservas.php', { accion: 'estado', id: x.id, estado }); await rsCargar(rs.fecha); } catch (err) { avisar(err.message, true); } }); return b; };
    if (x.estado === 'activa') f.append(acc('Llegó', 'sentada'), acc('No llegó', 'no_llego'), acc('Cancelar', 'cancelada')); else f.append(acc('Reactivar', 'activa'));
    lista.append(f);
  }
}
function rsVista(nueva) { $('rs-vista-lista').hidden = nueva; $('rs-vista-nueva').hidden = !nueva; $('rs-pie').hidden = nueva; }
/** Horas con mesa libre para la fecha, personas y zona elegidas (lista desplegable). */
async function rsHoras() {
  const sel = $('rs-hora'); rs.hora = '';
  const personas = Number($('rs-personas').value), fecha = $('rs-fecha').value;
  const vacio = (txt) => { sel.replaceChildren(new Option(txt, '')); sel.disabled = true; };
  if (!fecha || !(personas >= 1)) { vacio('Elige fecha y personas'); return; }
  try {
    const r = await pedir(API + `reservas.php?horas=1&fecha=${encodeURIComponent(fecha)}&personas=${personas}&zona=${rs.zona || 0}`);
    if (!r.horas.length) { vacio('Sin horarios libres'); return; }
    sel.disabled = false; sel.replaceChildren(new Option('Elige la hora', ''), ...r.horas.map((h) => new Option(h, h)));
  } catch (err) { vacio(err.message); }
}
function rsNueva() {
  const D = rs.datos; $('rs-error').textContent = ''; rs.zona = 0;
  $('rs-fecha').value = rs.fecha; $('rs-fecha').min = D.hoy;
  const hayZonas = D.modo === 'zona' && D.zonas.length > 0;
  $('rs-zona-campo').hidden = !hayZonas;
  $('rs-zona').replaceChildren(new Option('Cualquiera', '0'), ...D.zonas.map((z) => new Option(z.nombre, String(z.id))));
  $('rs-personas').max = D.personas_max || 60;
  $('rs-mesa-campo').hidden = D.modo !== 'mesa';
  $('rs-mesa').replaceChildren(new Option('Asignar automáticamente', ''), ...D.mesas.map((m) => new Option(`Mesa ${m.nombre}${m.capacidad ? ` (${m.capacidad} pers.)` : ''}`, String(m.id))));
  rsVista(true); rsHoras();
}
$('btn-reservas').addEventListener('click', async () => {
  try { await rsCargar(''); rsVista(false); $('dlg-reservas').showModal(); } catch (err) { avisar(err.message, true); }
});
$('rs-dia').addEventListener('change', () => rsCargar($('rs-dia').value).catch((err) => avisar(err.message, true)));
$('rs-cerrar').addEventListener('click', () => { $('dlg-reservas').close(); rsRevisar(); });
$('rs-nueva').addEventListener('click', rsNueva);
$('rs-volver').addEventListener('click', () => rsVista(false));
$('rs-fecha').addEventListener('change', rsHoras);
$('rs-zona').addEventListener('change', () => { rs.zona = Number($('rs-zona').value) || 0; rsHoras(); });
$('rs-hora').addEventListener('change', () => { rs.hora = $('rs-hora').value; });
$('rs-personas').addEventListener('change', rsHoras);
for (const [id, d] of [['rs-menos', -1], ['rs-mas', 1]]) $(id).addEventListener('click', () => {
  const i = $('rs-personas'); i.value = Math.min(Number(i.max) || 60, Math.max(1, (Number(i.value) || 1) + d)); rsHoras();
});
$('rs-crear').addEventListener('click', async () => {
  $('rs-error').textContent = '';
  if (!rs.hora) { $('rs-error').textContent = 'Elige una hora.'; return; }
  try {
    const r = await enviarJson(API + 'reservas.php', { accion: 'crear', nombre: $('rs-nombre').value.trim(), telefono: $('rs-tel').value.trim(), personas: Number($('rs-personas').value), fecha: $('rs-fecha').value, hora: rs.hora, zona_id: rs.zona || undefined, mesa_id: $('rs-mesa').value ? Number($('rs-mesa').value) : undefined, notas: $('rs-notas').value.trim() });
    avisar(`Reservado: mesa ${r.mesa}, código ${r.codigo}`);
    $('rs-nombre').value = ''; $('rs-tel').value = ''; $('rs-notas').value = '';
    await rsCargar($('rs-fecha').value); rsVista(false);
  } catch (err) { $('rs-error').textContent = err.message; rsHoras(); }
});
rsRevisar();

const dirMostrador = campoDireccion($('dom-dir'));
const dirVoz = campoDireccion($('voz-dir'));
const dirEdicion = campoDireccion($('ed-dom-dir'));
