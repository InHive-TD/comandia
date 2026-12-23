/**
 * Portal del repartidor: ve los pedidos a domicilio listos, toma el suyo, llama o avisa al cliente por WhatsApp,
 * abre la dirección en Google Maps y marca entregado (cobrando en efectivo si el cliente aún no pagó).
 */
const API = '../api/';
const $ = (id) => document.getElementById(id);
const money = (n) => dinero.format(n).replace(/\.00$/, '');

let datos = null;
let pestana = 'listos';
let suscripcion = null;
let cargando = false;

function avisar(texto, error = false) {
  const t = $('toast');
  $('toast-texto').textContent = texto;
  t.className = 'toast' + (error ? ' error' : '');
  t.hidden = false;
  clearTimeout(avisar.t);
  avisar.t = setTimeout(() => { t.hidden = true; }, 3500);
}

function mostrar(vista) {
  for (const id of ['vista-login', 'vista-aviso', 'vista-reparto']) $(id).hidden = id !== vista;
  $('btn-salir').hidden = vista === 'vista-login';
  $('pie').hidden = vista !== 'vista-reparto';
}

async function iniciar() {
  if (suscripcion) { suscripcion.detener(); suscripcion = null; }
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

async function entrar(usuario) {
  $('quien').textContent = usuario.nombre;
  $('quien').classList.remove('quien-linea');
  mostrar('vista-reparto');
  montarSucursal();   // quien tiene varias sucursales elige aquí la que quiere ver
  await cargar();
  if (!suscripcion) suscripcion = suscribirCambios(() => cargar(), { respaldoMs: 8000, url: API + 'eventos' });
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
  if (suscripcion) { suscripcion.detener(); suscripcion = null; }
  try { await pedir(API + 'logout.php', { method: 'POST' }); } catch { /* da igual */ }
  await iniciar();
});

async function cargar() {
  if (cargando) return;
  cargando = true;
  try {
    datos = await pedir(API + 'reparto.php');
    await cargarTurno();
    pintar();
  } catch (err) {
    if (err.estado === 401) { await iniciar(); return; }
    if (err.estado === 403) { $('aviso-titulo').textContent = 'Sin acceso a Repartos'; $('aviso-texto').textContent = err.message; mostrar('vista-aviso'); return; }
    avisar(err.message, true);
  } finally {
    cargando = false;
  }
}

for (const b of document.querySelectorAll('.rp-tab')) {
  b.addEventListener('click', () => {
    pestana = b.dataset.tab;
    pintar();
  });
}

async function accion(a, o, extra = {}) {
  try {
    const r = await enviarJson(API + 'reparto.php', { accion: a, orden_id: o.id, ...extra });
    await cargar();
    return r;
  } catch (err) {
    if (err.codigo === 'turno_requerido') { await cargar(); abrirTurnoUI(() => accion(a, o, extra)); return null; }   // el efectivo exige caja abierta: se abre y sigue
    avisar(err.message, true);
    await cargar();
    return null;
  }
}

const mapaUrl = (o) => enlaceMapa(o);

function enlaceIcono(href, texto, clase, icono) {
  const a = el('a', 'rp-ico ' + clase, icono);
  a.href = href; a.title = texto; a.setAttribute('aria-label', texto);
  return a;
}

/* Acciones compartidas por todas las interfaces */
const hacerTomar = (o) => accion('tomar', o);
async function hacerDevolver(o) {
  if (await confirmar('¿Devolver este pedido a «Listos»? Otro repartidor (o tú) podrá tomarlo.', { si: 'Devolver' })) accion('devolver', o);
}
async function hacerEntregar(o) {
  let cobrado = false;
  if (!o.pagado) {
    cobrado = await confirmar(`¿Cobraste ${money(o.saldo)} en efectivo a ${o.cliente}?`, { si: 'Sí, cobrado', no: 'Aún no' });
    if (!cobrado && !(await confirmar('El pedido queda entregado SIN cobrar. Caja lo verá como pendiente de pago. ¿Continuar?', { si: 'Entregar sin cobrar', peligro: true }))) return;
  }
  const r = await accion('entregar', o, { cobrado });
  if (r) avisar(r.cobrado ? `Entregado · cobraste ${money(r.cobrado)}` : 'Entregado');
}
const hacerAvisar = (o) => { accion('avisar', o); };
const interfaz = () => (datos && datos.cfg && datos.cfg.interfaz) || 'compacta';
const textoPago = (o) => (o.pagado ? 'Pagado' : 'Cobrar ' + money(o.saldo) + ({ efectivo: ' · efectivo', tarjeta: ' · tarjeta', transferencia: ' · transferencia' }[o.pago_previsto] || ''));
function btn(txt, clase, clic) { const b = el('button', 'btn ' + clase, txt); b.type = 'button'; b.addEventListener('click', clic); return b; }
function enlaceBtn(href, txt, clase, blanco) { const a = el('a', 'btn ' + clase, txt); a.href = href; if (blanco) { a.target = '_blank'; a.rel = 'noopener'; } return a; }
const telLimpio = (o) => (o.telefono || '').replace(/\D/g, '');
function iconosContacto(o) {
  const f = el('div', 'rp-icos');
  if (o.direccion) { const m = enlaceIcono(mapaUrl(o), 'Abrir en Google Maps', 'principal', '📍'); m.target = '_blank'; m.rel = 'noopener'; f.append(m); }
  if (telLimpio(o)) f.append(enlaceIcono('tel:' + telLimpio(o), 'Llamar', '', '📞'));
  if (o.wa) { const w = enlaceIcono(o.wa, o.aviso ? 'Aviso enviado · ' + o.aviso : 'Avisarle que voy en camino', o.aviso ? 'hecho' : '', '💬'); w.target = '_blank'; w.rel = 'noopener'; w.addEventListener('click', () => hacerAvisar(o)); f.append(w); }
  return f;
}

/* ---- A · Ruta compacta: una fila por pedido ---- */
function filaCompacta(o, modo) {
  const t = el('article', 'rp-fila');
  const cab = el('div', 'rp-fila-cab');
  const dato = el('div', 'rp-fila-dato');
  dato.append(el('b', '', `${o.pedido} ${o.cliente} · ${money(o.total)}`));
  const dir = el('div', 'rp-fila-dir', o.direccion || 'Sin dirección');
  if (o.referencias) dir.append(el('small', '', o.referencias));
  dato.append(dir);
  cab.append(dato);
  if (modo !== 'entregados') cab.append(iconosContacto(o));
  t.append(cab);
  const pie = el('div', 'rp-fila-pie');
  if (modo === 'entregados') { pie.append(el('span', 'chip ok', 'Entregado ' + (o.entregado_a || ''))); t.append(pie); return t; }
  if (modo === 'camino') {
    pie.append(el('span', 'chip ' + (o.pagado ? 'ok' : 'efe'), textoPago(o)), el('span', 'rp-fila-hora', o.salio_hace === null ? '' : o.salio_hace < 1 ? 'Salió ahora' : `Hace ${o.salio_hace} min`));
    const acc = el('div', 'rp-fila-acc');
    const dev = btn('↩', 'rp-mini', () => hacerDevolver(o)); dev.title = 'Devolver a «Listos»'; dev.setAttribute('aria-label', 'Devolver a Listos');
    acc.append(dev);
    if (!o.pagado) acc.append(btn('Cobrar', 'rp-mini', () => abrirCobro(o)));
    acc.append(btn('Entregado', 'principal rp-mini', () => hacerEntregar(o)));
    pie.append(acc);
  } else {
    pie.append(el('span', 'chip ' + (o.pagado ? 'ok' : 'efe'), textoPago(o)), el('span', 'rp-fila-hora', 'Pedido ' + o.hora));
    pie.append(btn(o.asignado ? 'Salir con este pedido' : 'Tomar pedido', 'principal rp-mini', () => hacerTomar(o)));
  }
  t.append(pie);
  return t;
}

/* ---- B · Una parada a la vez ---- */
let paradaSel = null;
function vistaParada(grupo) {
  const caja = el('div', 'rp-parada-caja');
  if (!grupo.some((x) => x.id === paradaSel)) paradaSel = grupo[0].id;
  const idx = grupo.findIndex((x) => x.id === paradaSel), o = grupo[idx];
  const t = el('article', 'rp-parada');
  const cab = el('div', 'rp-fila-cab');
  cab.append(el('b', '', `Parada ${idx + 1} de ${grupo.length}`), el('span', 'rp-fila-hora', o.salio_hace === null ? '' : o.salio_hace < 1 ? 'Salió ahora' : `Salió hace ${o.salio_hace} min`));
  const barra = el('div', 'rp-barra'); const lleno = el('i'); lleno.style.width = Math.round((idx + 1) / grupo.length * 100) + '%'; barra.append(lleno);
  t.append(cab, barra, el('div', 'rp-parada-nom', `${o.cliente} · ${o.pedido}`));
  const dir = el('div', 'rp-parada-dir', o.direccion || 'Sin dirección');
  if (o.referencias) dir.append(el('small', '', o.referencias));
  t.append(dir);
  if (o.notas) t.append(el('p', 'rp-notas', 'Nota: ' + o.notas));
  t.append(el('div', 'rp-chips', '')); t.lastChild.append(el('span', 'chip ' + (o.pagado ? 'ok' : 'efe'), textoPago(o)), el('span', 'chip', o.piezas + (o.piezas === 1 ? ' pieza' : ' piezas')));
  if (o.direccion) t.append(enlaceBtn(mapaUrl(o), '🧭 Navegar con Google Maps', 'principal rp-grande', true));
  const dos = el('div', 'rp-dos');
  if (telLimpio(o)) dos.append(enlaceBtn('tel:' + telLimpio(o), '📞 Llamar', 'rp-btn'));
  if (o.wa) { const a = enlaceBtn(o.wa, o.aviso ? '✔ Avisado' : '💬 Avisar', 'rp-btn' + (o.aviso ? ' hecho' : ''), true); a.addEventListener('click', () => hacerAvisar(o)); dos.append(a); }
  if (dos.children.length) t.append(dos);
  const dos2 = el('div', 'rp-dos');
  if (!o.pagado) dos2.append(btn('💵 Cobrar ' + money(o.saldo), 'rp-btn', () => abrirCobro(o)));
  dos2.append(btn('Entregado', 'principal rp-btn', () => hacerEntregar(o)));
  t.append(dos2, btn('Devolver a «Listos»', 'rp-enlace', () => hacerDevolver(o)));
  caja.append(t);
  if (grupo.length > 1) {
    const sig = el('div', 'rp-siguientes');
    sig.append(el('span', '', 'Otros pedidos:'));
    for (const x of grupo) if (x.id !== o.id) sig.append(btn(`${x.pedido} ${x.cliente}`, 'rp-chipbtn', () => { paradaSel = x.id; pintar(); }));
    caja.append(sig);
  }
  return caja;
}

/* ---- C · Un botón, siguiente paso ---- */
function vistaPasos(o, modo) {
  const t = el('article', 'rp-tarjeta rp-pasos');
  const cab = el('div', 'rp-fila-cab');
  cab.append(el('b', '', `${o.pedido} · ${o.cliente}`), el('span', 'rp-fila-hora', money(o.total)));
  t.append(cab);
  if (modo === 'listos') {
    t.append(el('div', 'rp-fila-dir', o.direccion || 'Sin dirección'));
    t.append(btn(o.asignado ? 'Salir con este pedido' : 'Tomar pedido', 'principal rp-grande', () => hacerTomar(o)));
    return t;
  }
  const pasos = [['Salió', true, null]];
  if (o.wa) pasos.push([o.aviso ? 'Avisado' : 'Avisar', !!o.aviso, () => { window.open(o.wa, '_blank', 'noopener'); hacerAvisar(o); }]);
  pasos.push([o.pagado ? 'Pagado' : 'Cobrar', o.pagado, () => abrirCobro(o)]);
  pasos.push(['Entregar', false, () => hacerEntregar(o)]);
  const sig = pasos.findIndex((p) => !p[1]);
  const cinta = el('div', 'rp-cinta');
  pasos.forEach((p, i) => {
    if (i) cinta.append(el('span', 'rp-cinta-sep', '›'));
    const c = p[2] && !p[1] ? btn(p[0], 'rp-paso' + (i === sig ? ' actual' : ''), p[2]) : el('span', 'rp-paso' + (p[1] ? ' hecho' : ''), (p[1] ? '✔ ' : '') + p[0]);
    cinta.append(c);
  });
  t.append(cinta);
  const [txt, , fn] = pasos[sig];
  const etiqueta = { Avisar: '💬 Avisar que voy en camino', Cobrar: '💵 Cobrar ' + money(o.saldo), Entregar: 'Marcar entregado' }[txt] || txt;
  t.append(btn(etiqueta, 'principal rp-grande', fn));
  const pie = el('div', 'rp-fila-pie');
  pie.append(el('span', 'rp-fila-dir', o.direccion || 'Sin dirección'), iconosContacto(o));
  t.append(pie, btn('Devolver a «Listos»', 'rp-enlace', () => hacerDevolver(o)));
  return t;
}

function chipsPago(o) {
  const f = el('div', 'rp-chips');
  if (o.pagado) f.append(el('span', 'chip ok', 'Ya pagado'));
  else f.append(el('span', 'chip efe', 'Cobrar ' + money(o.saldo) + ({ efectivo: ' · en efectivo', tarjeta: ' · con tarjeta', transferencia: ' · por transferencia' }[o.pago_previsto] || '')));
  f.append(el('span', 'chip', 'Total ' + money(o.total)), el('span', 'chip', o.piezas + (o.piezas === 1 ? ' pieza' : ' piezas')));
  return f;
}

function tarjeta(o, modo) {
  const t = el('article', 'rp-tarjeta');
  const cab = el('div', 'rp-cab');
  cab.append(el('b', '', `${o.pedido} · ${o.cliente}`));
  let hora = 'Pedido ' + o.hora;
  if (modo === 'camino' && o.salio_hace !== null) hora = o.salio_hace < 1 ? 'Salió ahora' : `Salió hace ${o.salio_hace} min`;
  if (modo === 'entregados') hora = 'Entregado ' + (o.entregado_a || '');
  cab.append(el('span', '', hora));
  t.append(cab);

  const dir = el('div', 'rp-dir');
  const txt = el('div', 'rp-dir-txt');
  txt.append(document.createTextNode(o.direccion || 'Sin dirección'));
  if (o.referencias) txt.append(el('small', '', o.referencias));
  dir.append(txt);
  if (o.direccion && modo !== 'entregados') {
    const mapa = enlaceIcono(mapaUrl(o), 'Abrir en Google Maps', 'principal', '📍');
    mapa.target = '_blank'; mapa.rel = 'noopener';
    dir.append(mapa);
  }
  t.append(dir);

  if (o.telefono && modo !== 'entregados') {
    const tel = el('div', 'rp-tel');
    const n = o.telefono.replace(/\D/g, '');
    const numero = n.length === 10 ? `${n.slice(0, 2)} ${n.slice(2, 6)} ${n.slice(6)}` : o.telefono;
    const c = el('div', '', numero);
    c.append(el('small', '', 'Toca para llamar'));
    tel.append(c, enlaceIcono('tel:' + n, 'Llamar', '', '📞'));
    t.append(tel);
  }
  if (o.notas) t.append(el('p', 'rp-notas', 'Nota: ' + o.notas));
  t.append(chipsPago(o));

  if (modo === 'listos') {
    const b = el('button', 'btn principal rp-btn', o.asignado ? 'Salir con este pedido' : 'Tomar pedido');
    b.type = 'button';
    b.addEventListener('click', () => accion('tomar', o));
    t.append(b);
  } else if (modo === 'camino') {
    if (o.wa) {
      const a = el('a', 'btn rp-btn rp-aviso' + (o.aviso ? ' hecho' : ''), o.aviso ? `✔ Aviso enviado · ${o.aviso}` : '💬 Avisarle que voy en camino');
      a.href = o.wa; a.target = '_blank'; a.rel = 'noopener';
      a.addEventListener('click', () => { accion('avisar', o); });
      t.append(a);
    }
    const fila = el('div', 'rp-fila-btn');
    const dev = el('button', 'btn rp-btn rp-dev', 'Devolver');
    dev.type = 'button';
    dev.title = 'Regresa el pedido a «Listos» si lo tomaste por error o no se pudo entregar';
    dev.addEventListener('click', async () => {
      if (await confirmar('¿Devolver este pedido a «Listos»? Otro repartidor (o tú) podrá tomarlo.', { si: 'Devolver' })) accion('devolver', o);
    });
    const ent = el('button', 'btn principal rp-btn', 'Marcar entregado');
    ent.type = 'button';
    ent.addEventListener('click', async () => {
      let cobrado = false;
      if (!o.pagado) {
        cobrado = await confirmar(`¿Cobraste ${money(o.saldo)} en efectivo a ${o.cliente}?`, { si: 'Sí, cobrado', no: 'Aún no' });
        if (!cobrado && !(await confirmar('El pedido queda entregado SIN cobrar. Caja lo verá como pendiente de pago. ¿Continuar?', { si: 'Entregar sin cobrar', peligro: true }))) return;
      }
      const r = await accion('entregar', o, { cobrado });
      if (r) avisar(r.cobrado ? `Entregado · cobraste ${money(r.cobrado)}` : 'Entregado');
    });
    if (!o.pagado) {
      const cob = el('button', 'btn rp-btn', '💵 Cobrar');
      cob.type = 'button';
      cob.addEventListener('click', () => abrirCobro(o));
      fila.classList.add('mitad');
      fila.append(dev, cob);
      t.append(fila);
      ent.classList.add('rp-entregar');
      t.append(ent);
    } else {
      fila.append(dev, ent);
      t.append(fila);
    }
  }
  return t;
}

function pintar() {
  if (!datos) return;
  $('n-listos').textContent = datos.listos.length;
  $('n-camino').textContent = datos.en_camino.length;
  $('n-entregados').textContent = datos.entregados.length;
  for (const b of document.querySelectorAll('.rp-tab')) b.setAttribute('aria-pressed', String(b.dataset.tab === pestana));
  const lista = $('lista');
  lista.replaceChildren();
  const grupo = { listos: datos.listos, camino: datos.en_camino, entregados: datos.entregados }[pestana];
  if (!grupo.length) {
    const vacio = { listos: 'No hay pedidos listos para reparto.', camino: 'No llevas ningún pedido en camino.', entregados: 'Aún no has entregado pedidos hoy.' }[pestana];
    lista.append(el('p', 'rp-vacio', vacio + (pestana === 'listos' && datos.ayuda_vacio ? ' ' + datos.ayuda_vacio : '')));
  }
  const ui = interfaz();
  lista.className = 'rp-lista rp-ui-' + ui;
  if (ui === 'parada' && pestana === 'camino' && grupo.length) lista.append(vistaParada(grupo));
  else for (const o of grupo) {
    if (ui === 'clasica') lista.append(tarjeta(o, pestana));
    else if (ui === 'pasos' && pestana !== 'entregados') lista.append(vistaPasos(o, pestana));
    else lista.append(filaCompacta(o, pestana));
  }
  pintarCaja();
  $('pie-efectivo').textContent = money(datos.efectivo);
  $('pie-entregados').textContent = datos.entregados.length;
}

/* ------------------------------------------------------------------ */
/*  Caja del repartidor y cobro (mismas reglas que Caja)               */
/* ------------------------------------------------------------------ */
const METODOS = [['efectivo', '💵 Efectivo'], ['tarjeta', '💳 Tarjeta'], ['transferencia', '📲 Transferencia']];
const redondear = (n) => Math.round(n * 100) / 100;
let turnoInfo = null;

async function cargarTurno() {
  try { turnoInfo = await pedir(API + 'caja-turno.php'); } catch { turnoInfo = null; }
}

function pintarCaja() {
  const b = $('rp-caja');
  if (!turnoInfo || !turnoInfo.cfg || !turnoInfo.cfg.turnos) { b.hidden = true; return; }
  const m = turnoInfo.mio;
  b.hidden = false;
  b.classList.toggle('abierta', !!m);
  b.replaceChildren();
  const botones = el('div', 'rp-caja-botones');
  const boton = (txt, clic, principal) => { const x = el('button', 'btn' + (principal ? ' principal' : ''), txt); x.type = 'button'; x.addEventListener('click', clic); botones.append(x); };
  if (m) {
    b.append(el('span', '', `🟢 Caja abierta desde ${m.abierto_en.slice(11)} · fondo ${money(m.fondo)}`));
    boton('Movimiento', () => movimientoUI(m));
    boton('Cerrar caja', () => cerrarTurnoUI(m), true);
  } else {
    b.append(el('span', '', '⚪ Tu caja está cerrada'));
    boton('Abrir caja', () => abrirTurnoUI(), true);
  }
  b.append(botones);
}

function campoTurno(texto, tipo, attrs = {}) {
  const f = el('label', '', texto);
  const i = el('input'); i.type = tipo;
  for (const [k, v] of Object.entries(attrs)) i.setAttribute(k, v);
  f.append(i);
  return { fila: f, input: i };
}
let accionTurno = null;
function dialogoTurno(titulo, nodos, textoOk, enviar) {
  $('tn-titulo').textContent = titulo;
  $('tn-cuerpo').replaceChildren(...nodos);
  $('tn-error').textContent = '';
  $('tn-ok').textContent = textoOk;
  $('tn-ok').disabled = false;
  $('tn-cancelar').hidden = false;
  accionTurno = enviar;
  if (!$('dlg-turno').open) $('dlg-turno').showModal();
}
$('tn-cancelar').addEventListener('click', () => $('dlg-turno').close());
$('form-turno').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  if (!accionTurno) return;
  $('tn-ok').disabled = true;
  $('tn-error').textContent = '';
  try {
    const cerrar = await accionTurno();
    if (cerrar !== false) $('dlg-turno').close();
  } catch (err) { $('tn-error').textContent = err.message; }
  $('tn-ok').disabled = false;
});

function abrirTurnoUI(despues) {
  const fondo = campoTurno('Fondo inicial: efectivo con el que sales (déjalo en 0 si no llevas)', 'number', { min: 0, step: 1, inputmode: 'decimal', placeholder: '0' });
  dialogoTurno('Abrir caja', [el('p', 'ayuda', 'Aquí se anota el efectivo que cobras en la calle. Al cerrar lo entregas a la caja principal.'), fondo.fila], 'Abrir caja', async () => {
    await enviarJson(API + 'caja-turno.php', { accion: 'abrir', fondo: fondo.input.value === '' ? 0 : Number(fondo.input.value) });
    avisar('Caja abierta ✓');
    await cargar();
    if (despues) despues();
  });
}

function movimientoUI(turno) {
  const tipo = el('select');
  for (const [v, t] of [['salida', 'Salida: pagué algo con este efectivo (gasolina…)'], ['entrada', 'Entrada: agregué efectivo']]) { const o = el('option', '', t); o.value = v; tipo.append(o); }
  const f = el('label', '', 'Tipo de movimiento'); f.append(tipo);
  const monto = campoTurno('Monto', 'number', { min: 0.01, step: 0.01, inputmode: 'decimal' });
  const motivo = campoTurno('Motivo (ej. gasolina)', 'text', { maxlength: 120 });
  dialogoTurno('Movimiento de efectivo', [f, monto.fila, motivo.fila], 'Registrar', async () => {
    await enviarJson(API + 'caja-turno.php', { accion: 'movimiento', tipo: tipo.value, monto: Number(monto.input.value), motivo: motivo.input.value.trim(), turno_id: turno.id });
    avisar('Movimiento registrado ✓');
    await cargar();
  });
}

function cerrarTurnoUI(turno) {
  const cf = turnoInfo.cfg;
  const contado = campoTurno(cf.ciego ? 'Efectivo que traes (cuéntalo y escribe el total)' : 'Efectivo contado', 'number', { min: 0, step: 0.5, inputmode: 'decimal', placeholder: '0' });
  const nota = campoTurno('Nota (opcional)', 'text', { maxlength: 200 });
  const nodos = [el('p', 'ayuda', 'Lo que cuentes se entrega a la caja principal.'), contado.fila, nota.fila];
  if (!cf.ciego && turno.esperado !== null) nodos.unshift(el('p', 'ayuda', `Debería haber ${money(turno.esperado)}.`));
  dialogoTurno('Cerrar caja', nodos, 'Cerrar caja', async () => {
    if (contado.input.value === '') throw new Error('Escribe cuánto efectivo traes (0 si no traes).');
    const r = await enviarJson(API + 'caja-turno.php', { accion: 'cerrar', contado: Number(contado.input.value), nota: nota.input.value.trim(), turno_id: turno.id });
    const x = r.resultado;
    const cls = Math.abs(x.diferencia) < 0.005 ? 'ok' : 'alerta';
    const tile = (t, v, c = '') => { const d = el('div', 'tile ' + c); d.append(el('small', '', t), el('strong', '', v)); return d; };
    const res = el('div', 'tiles');
    res.append(tile('Esperado', money(x.esperado)), tile('Contado', money(x.contado)), tile(x.diferencia < -0.004 ? 'Faltante' : x.diferencia > 0.004 ? 'Sobrante' : 'Diferencia', money(Math.abs(x.diferencia)), cls));
    const nodosRes = [res];
    if (x.entrega_a_caja_principal) nodosRes.push(el('p', 'ayuda', '✓ Entregado a la caja principal.'));
    if (x.entrega_pendiente) nodosRes.push(el('p', 'ayuda', 'No hay caja principal abierta: entrega el efectivo en Caja cuando la abran.'));
    $('tn-titulo').textContent = 'Caja cerrada ✓';
    $('tn-cuerpo').replaceChildren(...nodosRes);
    $('tn-ok').textContent = 'Listo';
    $('tn-cancelar').hidden = true;
    accionTurno = async () => true;
    await cargar();
    return false;
  });
}

/* ---- Cobro ---- */
let cobro = null;
const cfgCaja = () => (turnoInfo && turnoInfo.cfg) || {};
const todasTerminales = () => (turnoInfo && turnoInfo.terminales) || [];
const terminalesManuales = () => todasTerminales().filter((t) => t.tipo !== 'conectada');
const terminalElegida = () => (cobro.metodo === 'tarjeta' ? terminalesManuales().find((t) => t.id === cobro.terminal) || null : null);
const comisionVigente = () => { const t = terminalElegida(); return (t && t.comision) || { activa: false, fija: 0, pct: 0 }; };
const propinaOn = () => !!turnoInfo && cfgCaja().propina !== false;
const propinaPcts = () => { const l = cfgCaja().propina_pct; return Array.isArray(l) && l.length ? l : [5, 10, 15]; };
const dividiendo = () => $('cb-parte').open;
function montoActual() {
  const saldo = cobro.orden.saldo;
  const v = parseFloat($('cb-monto').value);
  return dividiendo() && Number.isFinite(v) && v > 0 ? Math.min(redondear(v), saldo) : saldo;
}
function propinaActual() {
  if (!propinaOn()) return 0;
  const p = cobro.prop;
  if (typeof p.sel === 'number') return redondear(montoActual() * p.sel / 100);
  if (p.sel !== 'otra') return 0;
  const v = parseFloat($('cb-propina').value);
  if (!Number.isFinite(v) || v <= 0) return 0;
  return p.tipo === 'pct' ? redondear(montoActual() * v / 100) : redondear(v);
}
function refPedida() {
  const modo = cfgCaja().ref_tarjeta || 'no';
  return cobro.metodo === 'tarjeta' && modo !== 'no' ? modo : 'no';
}

function abrirCobro(o) {
  cobro = { orden: o, metodo: ['efectivo', 'tarjeta', 'transferencia'].includes(o.pago_previsto) ? o.pago_previsto : 'efectivo', enviando: false, prop: { sel: 'no', tipo: 'pesos' }, terminal: null };
  $('cb-titulo').textContent = `${o.cliente} · ${o.pedido}`;
  $('cb-saldo').textContent = money(o.saldo);
  $('cb-monto').value = ''; $('cb-monto').max = String(o.saldo);
  $('cb-parte').open = false;
  $('cb-propina').value = ''; $('cb-recibido').value = ''; $('cb-ref').value = '';
  $('cb-error').textContent = '';
  $('cb-confirmar').disabled = false;
  pintarOpciones();
  recalcular();
  $('dlg-cobro').showModal();
}

function pintarTerminales() {
  const lista = terminalesManuales();
  if (cobro.terminal === null) { const s = lista.find((x) => x.sugerida) || (lista.length === 1 ? lista[0] : null); cobro.terminal = s ? s.id : null; }
  const ver = cobro.metodo === 'tarjeta' && lista.length > 0;
  $('cb-terminal-grupo').hidden = !ver;
  const c = $('cb-terminales'); c.replaceChildren();
  if (!ver) return;
  const sel = el('select', 'cb-sel-terminal'); sel.setAttribute('aria-label', 'Terminal');
  for (const t of lista) { const op = el('option', '', t.nombre + (t.sugerida ? ' · por defecto' : '')); op.value = String(t.id); sel.append(op); }
  if (cobro.terminal === null) { const op = el('option', '', 'Elige la terminal'); op.value = ''; sel.prepend(op); sel.value = ''; } else sel.value = String(cobro.terminal);
  sel.addEventListener('change', () => { cobro.terminal = sel.value === '' ? null : Number(sel.value); recalcular(); });
  c.append(sel);
}

function pintarOpciones() {
  const m = $('cb-metodos'); m.replaceChildren();
  for (const [v, txt] of METODOS) {
    const b = el('button', 'btn', txt); b.type = 'button';
    b.setAttribute('aria-pressed', String(cobro.metodo === v));
    b.addEventListener('click', () => { cobro.metodo = v; pintarOpciones(); recalcular(); });
    m.append(b);
  }
  $('cb-efectivo').hidden = cobro.metodo !== 'efectivo';
  pintarTerminales();
  $('cb-ref-grupo').hidden = refPedida() === 'no';
}

function pintarPropina() {
  $('cb-propina-grupo').hidden = !propinaOn();
  if (!propinaOn()) return;
  const p = cobro.prop, base = montoActual();
  const chips = $('cb-prop-chips'); chips.replaceChildren();
  const boton = (txt, activo, alClic) => { const b = el('button', 'btn', txt); b.type = 'button'; b.setAttribute('aria-pressed', activo ? 'true' : 'false'); b.addEventListener('click', alClic); chips.append(b); };
  const elegir = (sel) => { p.sel = sel; if (sel !== 'otra') $('cb-propina').value = ''; recalcular(); if (sel === 'otra') $('cb-propina').focus(); };
  boton('Sin propina', p.sel === 'no', () => elegir('no'));
  for (const n of propinaPcts()) boton(`${n}% · ${money(redondear(base * n / 100))}`, p.sel === n, () => elegir(n));
  boton('Otra', p.sel === 'otra', () => elegir('otra'));
  $('cb-prop-otra').hidden = p.sel !== 'otra';
  const tipo = $('cb-prop-tipo'); tipo.replaceChildren();
  for (const [v, tx] of [['pesos', '$ Pesos'], ['pct', '% Porcentaje']]) {
    const b = el('button', 'btn', tx); b.type = 'button'; b.setAttribute('aria-pressed', p.tipo === v ? 'true' : 'false');
    b.addEventListener('click', () => { p.tipo = v; recalcular(); });
    tipo.append(b);
  }
  $('cb-propina').placeholder = p.tipo === 'pct' ? 'Ej. 12' : 'Ej. 20';
}

function recalcular() {
  pintarPropina();
  const cv = comisionVigente();
  const comision = cobro.metodo === 'tarjeta' ? comisionTarjeta(montoActual(), cv) : 0;
  $('cb-comision').hidden = cobro.metodo !== 'tarjeta' || !cv.activa;
  $('cb-comision-detalle').textContent = `(${cv.fija > 0 ? '$' + cv.fija + (cv.pct > 0 ? ' + ' : '') : ''}${cv.pct > 0 ? cv.pct + '%' : ''})`;
  $('cb-comision-monto').textContent = '+' + money(comision);
  const total = montoActual() + propinaActual() + comision;
  $('cb-total').textContent = money(total);
  $('cb-confirmar').textContent = `Cobrar ${money(total)}`;
  const rec = parseFloat($('cb-recibido').value);
  const cambio = $('cb-cambio');
  if (cobro.metodo === 'efectivo' && Number.isFinite(rec) && rec > 0) {
    const dif = redondear(rec - total);
    cambio.className = 'cb-cambio' + (dif < 0 ? ' falta' : '');
    cambio.textContent = dif < 0 ? `Faltan ${money(-dif)}` : `Cambio: ${money(dif)}`;
  } else cambio.textContent = '';
}
$('cb-monto').addEventListener('input', recalcular);
$('cb-parte').addEventListener('toggle', recalcular);
$('cb-propina').addEventListener('input', recalcular);
$('cb-recibido').addEventListener('input', recalcular);
$('cb-cancelar').addEventListener('click', () => $('dlg-cobro').close());

$('form-cobro').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  if (!cobro || cobro.enviando) return;
  const fallar = (txt) => { $('cb-error').textContent = txt; $('cb-confirmar').disabled = false; cobro.enviando = false; };
  cobro.enviando = true;
  $('cb-confirmar').disabled = true;
  $('cb-error').textContent = '';
  try {
    const carga = { accion: 'cobrar', orden_id: cobro.orden.id, metodo: cobro.metodo, propina: propinaActual() };
    if (cobro.metodo === 'tarjeta') {
      const man = terminalesManuales();
      if (todasTerminales().length > 0 && man.length === 0) return fallar('Las terminales conectadas se usan desde Caja. Elige otro método o cobra en Caja.');
      if (man.length > 0) { if (!cobro.terminal) return fallar('Elige la terminal con la que se cobró.'); carga.terminal_id = cobro.terminal; }
    }
    const modoRef = refPedida();
    if (modoRef !== 'no') {
      const r = $('cb-ref').value.trim();
      if (r === '' && modoRef === 'obligatorio') return fallar('Captura los últimos dígitos de la transacción (los que muestra la terminal).');
      if (r !== '' && !/^\d{4,6}$/.test(r)) return fallar('Los últimos dígitos son de 4 a 6 números.');
      if (r !== '') carga.ref_tarjeta = r;
    }
    if (dividiendo() && $('cb-monto').value !== '') carga.monto = montoActual();
    const r = await enviarJson(API + 'reparto.php', carga);
    $('dlg-cobro').close();
    avisar(r.pagado ? 'Pedido pagado ✓' : `Pago registrado. Faltan ${money(r.saldo)}.`);
    await cargar();
  } catch (err) {
    fallar(err.message);
    if (err.codigo === 'turno_requerido') { const ord = cobro.orden; await cargar(); $('dlg-cobro').close(); abrirTurnoUI(() => abrirCobro(ord)); return; }
    if (err.estado === 409) cargar();
  }
});

iniciar();
