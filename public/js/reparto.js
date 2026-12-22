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
  if (!['repartidor', 'admin', 'gerente'].includes(usuario.rol)) {
    if (irAMiPantalla(usuario.rol)) return;
    $('aviso-titulo').textContent = 'Esta pantalla es para repartidores';
    $('aviso-texto').textContent = 'Entra con un usuario de repartidor.';
    mostrar('vista-aviso');
    return;
  }
  mostrar('vista-reparto');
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
    pintar();
  } catch (err) {
    if (err.estado === 401) { await iniciar(); return; }
    if (err.estado === 403) { $('aviso-titulo').textContent = 'Sin acceso'; $('aviso-texto').textContent = err.message; mostrar('vista-aviso'); return; }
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
    avisar(err.message, true);
    await cargar();
    return null;
  }
}

const mapaUrl = (o) => 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(o.direccion);

function enlaceIcono(href, texto, clase, icono) {
  const a = el('a', 'rp-ico ' + clase, icono);
  a.href = href; a.title = texto; a.setAttribute('aria-label', texto);
  return a;
}

function chipsPago(o) {
  const f = el('div', 'rp-chips');
  if (o.pagado) f.append(el('span', 'chip ok', 'Ya pagado'));
  else f.append(el('span', 'chip efe', 'Cobrar ' + money(o.saldo) + ' en efectivo'));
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
    fila.append(dev, ent);
    t.append(fila);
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
  for (const o of grupo) lista.append(tarjeta(o, pestana));
  $('pie-efectivo').textContent = money(datos.efectivo);
  $('pie-entregados').textContent = datos.entregados.length;
}

iniciar();
