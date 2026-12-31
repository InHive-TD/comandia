/**
 * Caja: ve qué pedidos faltan por cobrar (aunque ya estén entregados),
 * cobra con efectivo / tarjeta / transferencia, registra la propina aparte
 * y muestra el corte del día. Pagar y entregar son cosas independientes.
 */

const API = '../api/';
const $ = (id) => document.getElementById(id);
const METODOS = [['efectivo', '💵 Efectivo'], ['tarjeta', '💳 Tarjeta'], ['transferencia', '📲 Transferencia']];
const NOMBRE_METODO = { efectivo: 'Efectivo', tarjeta: 'Tarjeta', transferencia: 'Transferencia' };
const ESTADO_TXT = { nueva: 'En cola', preparando: 'En preparación', lista: 'Lista para entregar', entregada: 'Entregada', cancelada: 'Cancelada' };
const ORDEN_ESTADO = { entregada: 0, lista: 1, preparando: 2, nueva: 3 };

let datos = null;
let pestana = 'cobrar';
let fecha = '';
let temporizador = null;
let cargando = false;
let abrirOrden = Number(new URLSearchParams(location.search).get('orden')) || 0;
let anularPendiente = null;

const redondear = (n) => Math.round(n * 100) / 100;
const hoyLocal = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

function avisar(texto, error = false) {
  const t = $('toast');
  $('toast-texto').textContent = texto;
  t.className = 'toast' + (error ? ' error' : '');
  t.hidden = false;
  clearTimeout(avisar.t);
  avisar.t = setTimeout(() => { t.hidden = true; }, 3500);
}

/* ------------------------------------------------------------------ */
/*  Pantallas y sesión                                                 */
/* ------------------------------------------------------------------ */
function mostrar(vista) {
  for (const id of ['vista-login', 'vista-aviso', 'vista-caja']) $(id).hidden = id !== vista;
  $('barra-caja').hidden = vista === 'vista-login';
}

function detener() { clearInterval(temporizador); temporizador = null; }

async function iniciar() {
  detener();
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
  $('quien').textContent = document.body.dataset.shell ? '' : usuario.nombre;   // con el menú lateral el nombre va abajo, junto a la foto
  montarSucursal();
  if (!['caja', 'admin', 'gerente', 'mesero'].includes(usuario.rol)) {
    if (irAMiPantalla(usuario.rol)) return;   // va solo a su pantalla
    $('aviso-titulo').textContent = 'Esta pantalla es para caja';
    $('aviso-texto').textContent = 'Entra con un usuario de caja o administrador para cobrar.';
    mostrar('vista-aviso');
    return;
  }
  fecha = hoyLocal();
  $('fecha').value = fecha;
  mostrar('vista-caja');
  await cargar();
  retomarMp();
  if (temporizador) temporizador.detener();
  temporizador = suscribirCambios(() => { if (!$('dlg-cobro').open) cargar(); }, { respaldoMs: 5000, url: API + 'eventos' });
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
  detener();
  try { await pedir(API + 'logout.php', { method: 'POST' }); } catch { /* da igual */ }
  await iniciar();
});

/* ------------------------------------------------------------------ */
/*  Datos                                                              */
/* ------------------------------------------------------------------ */
async function cargar() {
  if (cargando) return;
  cargando = true;
  try {
    datos = await pedir(API + 'caja.php?fecha=' + encodeURIComponent(fecha));
    if (datos.ordenes.some((x) => x.modalidad === 'domicilio')) await cargarRepartidores();
    pintar();
    await cargarTurno();
    if (abrirOrden) {
      const o = datos.ordenes.find((x) => x.id === abrirOrden);
      abrirOrden = 0;
      if (o && o.saldo > 0.004) abrirCobro(o);
    }
  } catch (err) {
    if (err.estado === 401) { await iniciar(); return; }
    if (err.estado === 403) { $('aviso-titulo').textContent = 'Sin permiso'; $('aviso-texto').textContent = err.message; mostrar('vista-aviso'); return; }
    avisar(err.message, true);
  } finally {
    cargando = false;
  }
}

$('fecha').addEventListener('change', () => { fecha = $('fecha').value || hoyLocal(); cargar(); });
$('btn-hoy').addEventListener('click', () => { fecha = hoyLocal(); $('fecha').value = fecha; cargar(); });
function moverDia(n) {
  const [a, m, d] = (fecha || hoyLocal()).split('-').map(Number);
  const x = new Date(a, m - 1, d + n);
  fecha = `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
  $('fecha').value = fecha; cargar();
}
$('btn-dia-ant').addEventListener('click', () => moverDia(-1));
$('btn-dia-sig').addEventListener('click', () => moverDia(1));
for (const b of document.querySelectorAll('.pestana')) {
  b.addEventListener('click', () => {
    pestana = b.dataset.tab;
    for (const x of document.querySelectorAll('.pestana')) x.setAttribute('aria-pressed', String(x === b));
    pintar();
  });
}

/* ------------------------------------------------------------------ */
/*  Pintar                                                             */
/* ------------------------------------------------------------------ */
function tile(titulo, valor, clase = '') {
  const t = el('div', 'tile ' + clase);
  t.append(el('small', '', titulo), el('strong', '', valor));
  return t;
}

function pintar() {
  if (!datos) return;
  const r = datos.resumen;
  $('tiles').replaceChildren(
    tile(`Por cobrar · ${r.n_por_cobrar}`, dinero.format(r.por_cobrar), r.por_cobrar > 0 ? 'alerta' : ''),
    tile('Ya cobrado', dinero.format(r.cobrado), 'ok'),
    tile('Propinas', dinero.format(r.propinas)),
    tile('Entregadas sin pagar', String(r.entregadas_sin_pagar), r.entregadas_sin_pagar ? 'alerta' : ''),
  );
  $('n-cobrar').textContent = r.n_por_cobrar ? String(r.n_por_cobrar) : '';
  const nCobrados = datos.ordenes.filter((o) => o.pagos.some((p) => !p.anulado)).length;
  $('n-cobrados').textContent = nCobrados ? String(nCobrados) : '';
  if (pestana === 'cobrar') pintarPorCobrar();
  else if (pestana === 'cobrados') pintarCobrados();
  else pintarCorte();
}

function chipsPedido(o) {
  const c = el('div', 'cobro-chips');
  c.append(el('span', 'estado-chip' + (o.estado === 'entregada' ? ' entregada-chip' : ''), ESTADO_TXT[o.estado] || o.estado));
  c.append(el('span', 'chip-mod ' + infoMod(o.modalidad).clase, infoMod(o.modalidad).chip));
  if (o.mesa) c.append(el('span', 'chip-mesa', '🪑 ' + etiquetaMesa(o)));
  if (o.telefono) c.append(el('span', 'estado-chip', '📞 ' + o.telefono));
  if (o.origen === 'qr') c.append(el('span', 'estado-chip', '📱 QR'));
  if (o.modalidad === 'domicilio') {
    if (o.direccion) c.append(el('span', 'estado-chip', '📍 ' + o.direccion + (o.referencias ? ' · ' + o.referencias : '')));
    if (o.costo_envio > 0) c.append(el('span', 'estado-chip', '🛵 Envío ' + dinero.format(o.costo_envio)));
    const rep = repartidoresDe.get(o.repartidor_id);
    if (o.repartidor_id) c.append(el('span', 'estado-chip', (o.en_camino ? '🛵 En camino · ' : '🛵 Asignado a ') + (rep || 'repartidor')));
    else if (repartoCfg && repartoCfg.activo && o.estado !== 'entregada' && o.estado !== 'cancelada') c.append(el('span', 'estado-chip', '🛵 Sin repartidor'));
  }
  return c;
}

/* Reparto a domicilio: Caja asigna el pedido a un repartidor (solo si el negocio lo permite en Ajustes de pedidos → Reparto) */
let repartoCfg = null;
const repartidoresDe = new Map();
async function cargarRepartidores() {
  try {
    repartoCfg = await pedir(API + 'reparto/repartidores.php');
    repartidoresDe.clear();
    for (const r of repartoCfg.repartidores) repartidoresDe.set(r.id, r.nombre);
  } catch { repartoCfg = null; }
}
function selectorRepartidor(o) {
  if (!repartoCfg || !repartoCfg.activo || repartoCfg.asignacion === 'toma' || o.modalidad !== 'domicilio' || o.en_camino) return null;
  if (o.estado === 'entregada' || o.estado === 'cancelada') return null;
  const sel = el('select', 'cobro-repartidor');
  sel.setAttribute('aria-label', 'Repartidor');
  const o0 = el('option', '', 'Sin repartidor'); o0.value = '0'; sel.append(o0);
  for (const r of repartoCfg.repartidores) { const op = el('option', '', r.nombre); op.value = String(r.id); sel.append(op); }
  sel.value = String(o.repartidor_id || 0);
  sel.addEventListener('change', async () => {
    try { await enviarJson(API + 'reparto/asignar.php', { orden_id: o.id, repartidor_id: Number(sel.value) }); avisar('Repartidor asignado'); await cargar(); }
    catch (err) { avisar(err.message, true); sel.value = String(o.repartidor_id || 0); }
  });
  return sel;
}

function cabeza(o) {
  const cab = el('div', 'cobro-cab');
  cab.append(el('span', 'nombre', o.cliente), el('span', 'num', '#' + o.turno.slice(-3)), el('span', 'ayuda', o.hora));
  return cab;
}

const expandidos = new Set();   // pedidos con el detalle abierto (se conserva al refrescar)

/** Platillos y nota de "pedido modificado" plegados tras un botón, para ocupar menos espacio */
function lista(o) {
  const ul = el('ul', 'cobro-items');
  for (const i of o.items) ul.append(el('li', '', `${i.cantidad}× ${i.nombre}${i.combo ? ' · 🍱 ' + i.combo : ''}`));
  const detalle = el('div', 'cobro-detalle');
  detalle.append(ul);
  const modificado = !!(o.cambios && o.cambios.length);
  if (modificado) {
    // Nota de "pedido modificado": qué se le cambió (solo para quien cobra)
    const caja = el('div', 'cobro-modificado');
    caja.append(el('strong', '', '✎ Pedido modificado'));
    const cl = el('ul', '');
    for (const c of o.cambios) cl.append(el('li', '', `${c.hora} · ${c.detalle}${c.tras_entrega ? ' · tras entregar' : ''}`));
    caja.append(cl);
    detalle.append(caja);
  }
  const piezas = o.items.reduce((n, i) => n + i.cantidad, 0);
  const resumen = `${piezas} ${piezas === 1 ? 'pieza' : 'piezas'}${modificado ? ' · ✎ modificado' : ''}`;
  detalle.hidden = !expandidos.has(o.id);
  const ver = el('button', 'btn cobro-ver', '');
  ver.type = 'button';
  const texto = () => (detalle.hidden ? `▾ Ver platillos (${resumen})` : '▴ Ocultar platillos');
  ver.textContent = texto();
  ver.addEventListener('click', () => {
    detalle.hidden = !detalle.hidden;
    if (detalle.hidden) expandidos.delete(o.id); else expandidos.add(o.id);
    ver.textContent = texto();
  });
  const todo = el('div', 'cobro-plegable');
  todo.append(ver, detalle);
  return todo;
}

/* ------------------------------------------------------------------ */
/*  Descuentos y cortesías (solo con el control encendido)             */
/* ------------------------------------------------------------------ */
function selectorTexto(texto, opciones) {
  const f = el('label', '', texto);
  const sel = el('select');
  for (const [v, t] of opciones) { const op = el('option', '', t); op.value = v; sel.append(op); }
  f.append(sel);
  return { fila: f, input: sel };
}
const puedeControl = (k) => !!(datos && datos.control && datos.control.puede[k]);
const motivosOpciones = () => Object.entries(datos.control.motivos);

/** Campos comunes: motivo, nota y quién lo pidió. */
function camposMotivo() {
  const motivo = selectorTexto('Motivo', [['', 'Elige el motivo…'], ...motivosOpciones()]);
  const nota = campoTurno('Nota (opcional; obligatoria con «Otro»)', 'text', { maxlength: '200', autocomplete: 'off' });
  const pidio = campoTurno('Quién lo pidió (cliente, mesero…)', 'text', { maxlength: '60', autocomplete: 'off' });
  return { nodos: [motivo.fila, pidio.fila, nota.fila], leer: () => ({ motivo: motivo.input.value, nota: nota.input.value.trim(), pidio: pidio.input.value.trim() }) };
}

function abrirDescuento(o, volverACobrar = false) {
  const tipos = [];
  if (puedeControl('descuento')) tipos.push(['pct', 'Porcentaje del pedido'], ['monto', 'Monto fijo'], ['platillo', 'Descuento a un platillo']);
  if (puedeControl('cortesia')) tipos.push(['cortesia', 'Cortesía (100 %)']);
  const tipo = selectorTexto('Tipo', tipos);
  const valor = campoTurno('Porcentaje a descontar (%)', 'number', { min: '0', step: '0.01', inputmode: 'decimal', autocomplete: 'off' });
  const platillo = selectorTexto('Platillo', o.items.map((i) => [String(i.id), `${i.cantidad}× ${i.nombre}`]));
  const m = camposMotivo();
  const vista = () => {
    const t = tipo.input.value;
    valor.fila.firstChild.textContent = t === 'monto' ? 'Monto a descontar ($)' : 'Porcentaje a descontar (%)';
    valor.fila.hidden = t === 'cortesia';
    platillo.fila.hidden = !(t === 'platillo');
    if (t === 'cortesia') { platillo.input.querySelector('.todo')?.remove(); const op = el('option', 'todo', 'Todo el pedido'); op.value = ''; platillo.input.prepend(op); platillo.input.value = ''; platillo.fila.hidden = false; }
    else platillo.input.querySelector('.todo')?.remove();
    if (t !== 'cortesia' && t !== 'platillo') platillo.fila.hidden = true;
  };
  tipo.input.addEventListener('change', vista);
  vista();
  dialogoTurno(`Descuento · #${o.turno.slice(-3)}`, [tipo.fila, valor.fila, platillo.fila, ...m.nodos], 'Aplicar', async () => {
    const t = tipo.input.value;
    const r = await enviarJson(API + 'caja.php', { accion: 'descuento', orden_id: o.id, tipo: t, valor: Number(valor.input.value), item_id: (t === 'platillo' || t === 'cortesia') && platillo.input.value ? Number(platillo.input.value) : null, ...m.leer() });
    avisar('Descuento aplicado');
    if (volverACobrar) abrirOrden = o.id;   // vuelve a abrir el cobro con el total nuevo
    await cargar();
    return r && true;
  });
}

function quitarDescuentoUI(d) {
  const m = camposMotivo();
  dialogoTurno('Quitar descuento', [el('p', 'ayuda', `${d.tipo === 'cortesia' ? 'Cortesía' : d.tipo === 'monto' ? dinero.format(d.valor) : d.valor + ' %'}${d.platillo ? ' · ' + d.platillo : ''} (−${dinero.format(d.monto)})`), ...m.nodos], 'Quitar', async () => {
    await enviarJson(API + 'caja.php', { accion: 'quitar_descuento', id: d.id, ...m.leer() });
    avisar('Descuento quitado');
    await cargar();
  });
}

/** Promociones automáticas que se aplicaron al pedido (solo informativas). */
function bloquePromos(o) {
  const g = el('div', 'cobro-descuentos');
  for (const p of o.promos || []) {
    const f = el('div', 'cobro-desc');
    f.append(el('span', '', '🎁 ' + p.nombre), el('strong', '', '−' + dinero.format(p.ahorro)));
    g.append(f);
  }
  g.hidden = g.childElementCount === 0;
  return g;
}

/** Línea del descuento del pedido (con ✕ para quitarlo si tiene permiso) y botón para dar uno. */
function bloqueDescuento(o, conBoton) {
  const g = el('div', 'cobro-descuentos');
  for (const d of o.descuentos || []) {
    const f = el('div', 'cobro-desc');
    f.append(el('span', '', `🏷️ ${d.tipo === 'cortesia' ? 'Cortesía' : d.tipo === 'monto' ? dinero.format(d.valor) : d.valor + ' %'}${d.platillo ? ' · ' + d.platillo : ''}`), el('strong', '', '−' + dinero.format(d.monto)));
    if (puedeControl(d.tipo === 'cortesia' ? 'cortesia' : 'descuento')) {
      const x = el('button', 'btn chico', '✕'); x.type = 'button'; x.title = 'Quitar este descuento'; x.setAttribute('aria-label', 'Quitar este descuento');
      x.addEventListener('click', () => quitarDescuentoUI(d));
      f.append(x);
    }
    g.append(f);
  }
  if (conBoton && o.estado !== 'cancelada' && (puedeControl('descuento') || puedeControl('cortesia'))) {
    const b = el('button', 'btn chico', '🏷️ Descuento o cortesía'); b.type = 'button';
    b.addEventListener('click', () => abrirDescuento(o));
    g.append(b);
  }
  return g;
}

function pintarPorCobrar() {
  const caja = $('panel');
  const devolver = datos.ordenes.filter((o) => o.devolver > 0.004);
  const cobrar = datos.ordenes
    .filter((o) => o.estado !== 'cancelada' && o.total > 0 && o.saldo > 0.004)
    .sort((a, b) => (ORDEN_ESTADO[a.estado] - ORDEN_ESTADO[b.estado]) || (a.id - b.id));
  caja.replaceChildren();

  for (const o of devolver) {
    const t = el('article', 'cobro-tarjeta devolver');
    t.append(cabeza(o), chipsPedido(o));
    t.append(el('p', 'cobro-aviso', o.estado === 'cancelada'
      ? `Pedido cancelado con pago: devolver ${dinero.format(o.devolver)}`
      : `Se pagó de más: devolver ${dinero.format(o.devolver)}`));
    { const bp = bloquePagos(o, true); if (bp) t.append(bp); }
    caja.append(t);
  }

  if (cobrar.length === 0 && devolver.length === 0) {
    caja.append(el('p', 'vacio ancho-total', 'No hay pedidos por cobrar. 🎉'));
    return;
  }
  for (const o of cobrar) {
    const urgente = o.estado === 'entregada';
    const t = el('article', 'cobro-tarjeta' + (urgente ? ' urgente' : ''));
    t.append(cabeza(o), chipsPedido(o));
    const asig = selectorRepartidor(o); if (asig) t.append(asig);
    if (urgente) t.append(el('p', 'cobro-aviso', 'Ya se entregó y NO ha pagado'));
    t.append(lista(o));
    const m = el('div', 'cobro-monto');
    m.append(el('span', '', o.pagado > 0 ? `Falta (de ${dinero.format(o.total)})` : 'Total'), el('strong', '', dinero.format(o.saldo)));
    t.append(m);
    t.append(bloquePromos(o));
    if (datos.control) t.append(bloqueDescuento(o, true));
    { const bp = bloquePagos(o, true); if (bp) t.append(bp); }
    const b = el('button', 'btn principal', '💵 Cobrar');
    b.type = 'button';
    b.addEventListener('click', () => abrirCobro(o));
    t.append(b);
    if (o.estado === 'entregada') t.append(enlaceReabrir(o));
    caja.append(t);
  }
}

/** Ya se entregó y el cliente quiere agregar algo: se reabre desde Tomar pedidos (con prioridad en cocina) */
function enlaceReabrir(o) {
  const a = el('a', 'btn', '✎ Agregar o editar pedido');
  a.href = '../pedidos/?reabrir=' + o.id;
  return a;
}

function filaPago(p) {
  const f = el('div', 'pago-fila' + (p.anulado ? ' anulado' : ''));
  f.append(el('span', '', `${p.hora} · ${NOMBRE_METODO[p.metodo]} ${dinero.format(p.monto)}` + (p.propina > 0 ? ` + propina ${dinero.format(p.propina)}` : '') + (p.comision > 0 ? ` + comisión ${dinero.format(p.comision)}` : '') + (p.terminal ? ` · 💳 ${p.terminal}` : '') + (p.ref ? ` · folio …${p.ref}` : '') + (p.cobro ? ` · ${p.cobro}` : '')));
  if (p.partes && p.partes.length) f.append(el('small', 'pago-partes', 'Pagó: ' + p.partes.map((x) => `${x.unidades}× ${x.nombre}`).join(' · ')));
  if (!p.anulado) {
    const b = el('button', 'btn peligro', anularPendiente === p.id ? '¿Seguro? Anular' : 'Anular');
    b.type = 'button';
    b.addEventListener('click', async () => {
      if (turnoInfo && turnoInfo.cfg.turnos) {   // con turnos de caja se pide siempre el motivo (queda registrado con quién anuló)
        const motivo = await pedirTexto('¿Por qué se anula este pago?', { si: 'Anular pago', minimo: 3 });
        if (motivo === null) return;
        b.disabled = true;
        try { await enviarJson(API + 'caja.php', { accion: 'anular', pago_id: p.id, motivo: motivo.trim() }); avisar('Pago anulado.'); } catch (err) { avisar(err.message, true); }
        await cargar();
        return;
      }
      if (anularPendiente !== p.id) {
        anularPendiente = p.id;
        pintar();
        clearTimeout(filaPago.t);
        filaPago.t = setTimeout(() => { anularPendiente = null; pintar(); }, 4000);
        return;
      }
      anularPendiente = null;
      b.disabled = true;
      try {
        await enviarJson(API + 'caja.php', { accion: 'anular', pago_id: p.id });
        avisar('Pago anulado.');
      } catch (err) { avisar(err.message, true); }
      await cargar();
    });
    f.append(b);
  }
  return f;
}

/** Los pagos de un pedido (con su botón Anular) juntos en un recuadro, para que se entiendan de un vistazo */
function bloquePagos(o, soloVigentes = false) {
  const lista_ = soloVigentes ? o.pagos.filter((x) => !x.anulado) : o.pagos;
  if (!lista_.length) return null;
  const c = el('div', 'cobro-pagos');
  c.append(el('small', 'cobro-pagos-tit', 'Pagos'));
  for (const p of lista_) c.append(filaPago(p));
  return c;
}

function pintarCobrados() {
  const caja = $('panel');
  caja.replaceChildren();
  const pagados = datos.ordenes.filter((o) => o.pagos.some((p) => !p.anulado));
  if (pagados.length === 0) { caja.append(el('p', 'vacio ancho-total', 'Todavía no hay cobros este día.')); return; }
  for (const o of pagados) {
    const completo = o.saldo <= 0.004 && o.estado !== 'cancelada';
    const t = el('article', 'cobro-tarjeta' + (completo ? ' pagada' : ''));
    t.append(cabeza(o), chipsPedido(o));
    const asig = selectorRepartidor(o); if (asig) t.append(asig);
    t.append(lista(o));
    const m = el('div', 'cobro-monto');
    m.append(el('span', '', completo ? 'Pagado ✓' : `Pagado ${dinero.format(o.pagado)} de ${dinero.format(o.total)}`), el('strong', '', dinero.format(o.pagado)));
    t.append(m);
    t.append(bloquePromos(o));
    if (datos.control) t.append(bloqueDescuento(o, false));
    if (o.propina > 0) t.append(el('p', '', `Propina: ${dinero.format(o.propina)}`));
    if (!completo && o.saldo > 0.004) {
      const b = el('button', 'btn principal', `💵 Cobrar lo que falta (${dinero.format(o.saldo)})`);
      b.type = 'button';
      b.addEventListener('click', () => abrirCobro(o));
      t.append(b);
    }
    if (o.estado === 'entregada') t.append(enlaceReabrir(o));
    { const bp = bloquePagos(o); if (bp) t.append(bp); }
    caja.append(t);
  }
}

function pintarCorte() {
  const caja = $('panel');
  caja.replaceChildren();
  const r = datos.resumen;

  const c1 = el('section', 'corte ancho-total');
  c1.append(el('h3', '', 'Corte del día ' + datos.fecha));
  const tabla = el('table');
  const cab = el('thead');
  const fc = el('tr');
  for (const [txt, n] of [['Método', 0], ['Cobros', 1], ['Ventas', 1], ['Propinas', 1], ['Comisión tarjeta', 1], ['Total en caja', 1]]) fc.append(Object.assign(el('th', n ? 'n' : '', txt)));
  cab.append(fc);
  const cuerpo = el('tbody');
  let nTot = 0;
  const totalComision = Object.values(r.por_metodo).reduce((a, x) => a + x.comision, 0);
  for (const m of Object.keys(NOMBRE_METODO)) {
    const x = r.por_metodo[m];
    nTot += x.n;
    const f = el('tr');
    f.append(el('td', '', NOMBRE_METODO[m]), el('td', 'n', String(x.n)), el('td', 'n', dinero.format(x.monto)), el('td', 'n', dinero.format(x.propina)), el('td', 'n', dinero.format(x.comision)), el('td', 'n', dinero.format(x.monto + x.propina + x.comision)));
    cuerpo.append(f);
  }
  const pie = el('tfoot');
  const fp = el('tr');
  fp.append(el('td', '', 'Total'), el('td', 'n', String(nTot)), el('td', 'n', dinero.format(r.cobrado)), el('td', 'n', dinero.format(r.propinas)), el('td', 'n', dinero.format(totalComision)), el('td', 'n', dinero.format(r.cobrado + r.propinas + totalComision)));
  pie.append(fp);
  tabla.append(cab, cuerpo, pie);
  c1.append(tabla, el('p', 'ayuda', 'Las propinas y la comisión de tarjeta no cuentan como venta. "Total en caja" es lo que recibiste (ventas + propinas). Efectivo en caja = lo de la fila de efectivo.'));
  if (r.por_cobrar > 0) c1.append(el('p', 'cobro-aviso', `Aún por cobrar: ${dinero.format(r.por_cobrar)} (${r.n_por_cobrar} pedidos).`));
  caja.append(c1);

  if (r.por_terminal && r.por_terminal.length && turnoInfo && turnoInfo.cfg.terminales) {
    const ct = el('section', 'corte ancho-total');
    ct.append(el('h3', '', 'Tarjeta por terminal'));
    const tt = el('table');
    const th = el('thead'), fh = el('tr');
    for (const [txt, n] of [['Terminal', 0], ['Cobros', 1], ['Ventas', 1], ['Propinas', 1]]) fh.append(el('th', n ? 'n' : '', txt));
    th.append(fh);
    const tb = el('tbody');
    for (const x of r.por_terminal) { const f = el('tr'); f.append(el('td', '', x.terminal), el('td', 'n', String(x.n)), el('td', 'n', dinero.format(x.monto)), el('td', 'n', dinero.format(x.propina))); tb.append(f); }
    tt.append(th, tb);
    ct.append(tt, el('p', 'ayuda', 'Compara cada total con el reporte de su terminal. «Sin terminal» son cobros hechos antes de activar esta función.'));
    caja.append(ct);
  }

  const conPropina = datos.ordenes.filter((o) => o.propina > 0);
  const c2 = el('section', 'corte ancho-total');
  c2.append(el('h3', '', `Propinas por pedido (${conPropina.length})`));
  if (conPropina.length === 0) c2.append(el('p', 'vacio', 'No hubo propinas este día.'));
  else {
    const t2 = el('table');
    const cuerpo2 = el('tbody');
    for (const o of conPropina) {
      const f = el('tr');
      const metodos = [...new Set(o.pagos.filter((p) => !p.anulado && p.propina > 0).map((p) => NOMBRE_METODO[p.metodo]))].join(', ');
      f.append(el('td', '', `#${o.turno.slice(-3)} ${o.cliente}`), el('td', '', metodos), el('td', 'n', dinero.format(o.propina)));
      cuerpo2.append(f);
    }
    t2.append(cuerpo2);
    c2.append(t2);
  }
  caja.append(c2);
}

/* ------------------------------------------------------------------ */
/*  Diálogo de cobro                                                   */
/* ------------------------------------------------------------------ */
/** Comisión de tarjeta que se suma al cliente: la propia de Mercado Pago si se cobra en una terminal conectada y la tiene; si no, la general. El servidor calcula lo mismo. */
function comisionVigente() {
  const cfg = (turnoInfo && turnoInfo.cfg) || {};
  const t = terminalElegida();
  return (t && (t.tipo === 'conectada' ? (cfg.comisiones || {})[t.pasarela || 'mercadopago'] : t.comision)) || { activa: false, fija: 0, pct: 0 };
}
let cobro = null;   // { orden, metodo, enviando, modo: 'plato'|'platillo'|'monto', sel: Map(item_id → piezas a cobrar ahora) }

const MODOS_DIVISION = [['plato', 'Por plato'], ['platillo', 'Por platillo'], ['monto', 'Por monto']];
const dividiendo = () => $('cb-parte').open;
const restantes = (i) => Math.max(0, i.cantidad - (i.pagadas || 0));
/** ¿Se eligieron TODAS las piezas que faltan? Entonces se cobra el saldo exacto. */
function seleccionaTodo() {
  const its = cobro.orden.items.filter((i) => restantes(i) > 0);
  return its.length > 0 && its.every((i) => (cobro.sel.get(i.id) || 0) >= restantes(i));
}
function montoSeleccion() {
  if (seleccionaTodo()) return cobro.orden.saldo;
  let s = 0;
  for (const i of cobro.orden.items) s += (cobro.sel.get(i.id) || 0) * i.unitario;
  return Math.min(redondear(s), cobro.orden.saldo);
}
const haySeleccion = () => [...cobro.sel.values()].some((n) => n > 0);

function montoActual() {
  const saldo = cobro.orden.saldo;
  if (dividiendo() && cobro.modo !== 'monto') return haySeleccion() ? montoSeleccion() : 0;
  const v = parseFloat($('cb-monto').value);
  return dividiendo() && Number.isFinite(v) && v > 0 ? Math.min(redondear(v), saldo) : saldo;
}
const propinaOn = () => !(turnoInfo && turnoInfo.cfg && turnoInfo.cfg.propina === false);
function propinaPcts() {
  const l = turnoInfo && turnoInfo.cfg && turnoInfo.cfg.propina_pct;
  return Array.isArray(l) && l.length ? l : [5, 10, 15];
}
/** Propina en pesos según lo elegido: un porcentaje rápido, o «Otra» en % o en pesos. Se calcula sobre lo que se paga ahora (sin la comisión de tarjeta). */
function pintarPropina() {
  $('cb-propina-grupo').hidden = !propinaOn();
  if (!propinaOn()) return;
  const p = cobro.prop, base = montoActual();
  const chips = $('cb-prop-chips'); chips.replaceChildren();
  const boton = (txt, activo, alClic) => { const b = el('button', 'btn', txt); b.type = 'button'; b.setAttribute('aria-pressed', activo ? 'true' : 'false'); b.addEventListener('click', alClic); chips.append(b); };
  const elegir = (sel) => { p.sel = sel; if (sel !== 'otra') $('cb-propina').value = ''; recalcular(); if (sel === 'otra') $('cb-propina').focus(); };
  boton('Sin propina', p.sel === 'no', () => elegir('no'));
  for (const n of propinaPcts()) boton(`${n}% · ${dinero.format(redondear(base * n / 100))}`, p.sel === n, () => elegir(n));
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

/** Pide el código y lo pone al pedido (el servidor lo valida: vigencia, límite de usos, sucursal, mínimo). */
async function ponerCuponUI(o) {
  const codigo = await pedirTexto('Código del cupón:', { si: 'Aplicar' });
  if (!codigo) return;
  try {
    const r = await enviarJson(API + 'caja.php', { accion: 'cupon', orden_id: o.id, codigo });
    avisar(`Cupón ${r.codigo}: −${dinero.format(r.monto)}`);
    $('dlg-cobro').close(); await cargar();
  } catch (err) { avisar(err.message, true); }
}
async function quitarCuponUI(o) {
  if (!(await confirmar(`¿Quitar el cupón ${o.cupon.codigo} de este pedido?`, { si: 'Quitar', peligro: true }))) return;
  try { await enviarJson(API + 'caja.php', { accion: 'quitar_cupon', orden_id: o.id }); avisar('Cupón quitado'); $('dlg-cobro').close(); await cargar(); }
  catch (err) { avisar(err.message, true); }
}

function abrirCobro(o) {
  cobro = { orden: o, metodo: ['efectivo', 'tarjeta', 'transferencia'].includes(o.pago_previsto) ? o.pago_previsto : 'efectivo', enviando: false, modo: (o.items || []).some((i) => i.id) ? 'plato' : 'monto', sel: new Map() };
  $('cb-titulo').textContent = `${o.cliente} · #${o.turno.slice(-3)}`;
  $('cb-sub').textContent = (o.pagado > 0 ? `Ya pagó ${dinero.format(o.pagado)} de ${dinero.format(o.total)}.` : 'Pedido ' + (ESTADO_TXT[o.estado] || o.estado).toLowerCase()) + (o.pago_previsto ? ` · Dijo que pagaría con ${NOMBRE_METODO[o.pago_previsto] || o.pago_previsto}.` : '');
  $('cb-saldo').textContent = dinero.format(o.saldo);
  const dz = $('cb-desc'); dz.replaceChildren();
  for (const p of o.promos || []) dz.append(el('p', 'ayuda', `🎁 ${p.nombre}: −${dinero.format(p.ahorro)}`));
  if (datos.control) {
    for (const d of o.descuentos || []) dz.append(el('p', 'ayuda', `🏷️ ${d.tipo === 'cortesia' ? 'Cortesía' : d.tipo === 'monto' ? dinero.format(d.valor) : d.valor + ' %'}${d.platillo ? ' · ' + d.platillo : ''}: −${dinero.format(d.monto)}`));
    if (puedeControl('descuento') || puedeControl('cortesia')) {
      const b = el('button', 'btn chico', '🏷️ Descuento o cortesía'); b.type = 'button';
      b.addEventListener('click', () => { $('dlg-cobro').close(); abrirDescuento(o, true); });
      dz.append(b);
    }
  }
  if (o.cupon) {
    const f = el('p', 'ayuda', `🎟 Cupón ${o.cupon.codigo}: −${dinero.format(o.cupon.monto)} `);
    if (o.estado !== 'cancelada') { const x = el('button', 'btn chico', '✕'); x.type = 'button'; x.title = 'Quitar el cupón'; x.addEventListener('click', () => quitarCuponUI(o)); f.append(x); }
    dz.append(f);
  } else if (datos.cupones && o.estado !== 'cancelada') {
    const b = el('button', 'btn chico', '🎟 Poner cupón'); b.type = 'button';
    b.addEventListener('click', () => ponerCuponUI(o));
    dz.append(b);
  }
  dz.hidden = dz.childElementCount === 0;
  $('cb-monto').value = '';
  $('cb-monto').max = String(o.saldo);
  $('cb-parte').open = false;
  pintarDivision();
  $('cb-propina').value = '';
  cobro.prop = { sel: 'no', tipo: 'pesos' };
  $('cb-recibido').value = '';
  $('cb-error').textContent = '';
  $('cb-confirmar').disabled = false;
  cobro.terminal = null;
  $('cb-ref').value = '';
  pintarOpciones();
  recalcular();
  $('dlg-cobro').showModal();
}

/** Pinta el selector de la cuenta dividida: por plato, por platillo (con piezas) o por monto. */
function pintarDivision() {
  const modos = $('cb-modos');
  modos.replaceChildren();
  for (const [v, txt] of MODOS_DIVISION) {
    const b = el('button', 'btn', txt);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(cobro.modo === v));
    b.addEventListener('click', () => { cobro.modo = v; cobro.sel = new Map(); $('cb-monto').value = ''; pintarDivision(); recalcular(); });
    modos.append(b);
  }
  $('cb-monto-fila').hidden = cobro.modo !== 'monto';
  const caja = $('cb-seleccion');
  caja.replaceChildren();
  caja.hidden = cobro.modo === 'monto';
  if (cobro.modo === 'monto') return;

  const items = cobro.orden.items.filter((i) => i.id);
  const cambiar = () => { pintarDivision(); recalcular(); };
  if (cobro.modo === 'plato') {
    const platos = [...new Set(items.map((i) => i.plato))].sort((a, b) => a - b);
    for (const n of platos) {
      const del = items.filter((i) => i.plato === n);
      const faltan = del.filter((i) => restantes(i) > 0);
      const fila = el('label', 'cb-sel-fila' + (faltan.length ? '' : ' pagado'));
      const chk = document.createElement('input'); chk.type = 'checkbox';
      chk.disabled = faltan.length === 0;
      chk.checked = faltan.length > 0 && faltan.every((i) => (cobro.sel.get(i.id) || 0) >= restantes(i));
      chk.addEventListener('change', () => { for (const i of faltan) { if (chk.checked) cobro.sel.set(i.id, restantes(i)); else cobro.sel.delete(i.id); } cambiar(); });
      const texto = el('div', 'cb-sel-texto');
      const llevar = del.every((i) => i.llevar);
      texto.append(el('strong', '', `Plato ${n}${llevar ? ' · para llevar' : ''}`));
      texto.append(el('small', '', del.map((i) => `${restantes(i) > 0 ? restantes(i) : i.cantidad}× ${i.nombre}${restantes(i) === 0 ? ' (pagado)' : ''}`).join(' · ')));
      const resto = faltan.reduce((s, i) => s + restantes(i) * i.unitario, 0);
      fila.append(chk, texto, el('span', 'cb-sel-precio', faltan.length ? dinero.format(redondear(resto)) : 'Pagado'));
      caja.append(fila);
    }
  } else {
    for (const i of items) {
      const quedan = restantes(i);
      const fila = el('div', 'cb-sel-fila' + (quedan ? '' : ' pagado'));
      const texto = el('div', 'cb-sel-texto');
      texto.append(el('strong', '', i.nombre + (i.combo ? ' · 🍱 ' + i.combo : '')));
      const extra = [i.extras && i.extras.length ? i.extras.join(', ') : '', `Plato ${i.plato}`, i.pagadas ? `ya pagó ${i.pagadas} de ${i.cantidad}` : ''].filter(Boolean).join(' · ');
      texto.append(el('small', '', extra));
      const cant = el('div', 'cb-sel-cant');
      const sel = cobro.sel.get(i.id) || 0;
      if (quedan > 0) {
        const menos = el('button', 'btn chico', '−'); menos.type = 'button'; menos.disabled = sel <= 0;
        const mas = el('button', 'btn chico', '＋'); mas.type = 'button'; mas.disabled = sel >= quedan;
        menos.addEventListener('click', () => { const v = sel - 1; if (v <= 0) cobro.sel.delete(i.id); else cobro.sel.set(i.id, v); cambiar(); });
        mas.addEventListener('click', () => { cobro.sel.set(i.id, Math.min(quedan, sel + 1)); cambiar(); });
        cant.append(menos, el('output', '', `${sel} de ${quedan}`), mas);
      }
      fila.append(texto, cant, el('span', 'cb-sel-precio', quedan ? dinero.format(i.unitario) + (quedan > 1 ? ' c/u' : '') : 'Pagado'));
      caja.append(fila);
    }
  }
  const todos = el('button', 'btn chico', 'Elegir todo lo que falta'); todos.type = 'button';
  todos.addEventListener('click', () => { for (const i of items) if (restantes(i) > 0) cobro.sel.set(i.id, restantes(i)); cambiar(); });
  const nada = el('button', 'btn chico', 'Quitar selección'); nada.type = 'button';
  nada.addEventListener('click', () => { cobro.sel = new Map(); cambiar(); });
  const pie = el('div', 'cb-sel-pie');
  pie.append(todos, nada, el('span', 'cb-sel-suma', haySeleccion() ? `Seleccionado: ${dinero.format(montoSeleccion())}` : 'Elige qué paga ahora'));
  caja.append(pie);
}
$('cb-parte').addEventListener('toggle', () => { if (cobro) { if (!$('cb-parte').open) { cobro.sel = new Map(); $('cb-monto').value = ''; } pintarDivision(); recalcular(); } });

/** Terminal de tarjeta: si el negocio las registra y hay más de una disponible, se elige con cuál se cobró (viene marcada la sugerida). */
function pintarTerminales() {
  const lista = (turnoInfo && turnoInfo.terminales) || [];
  if (cobro.terminal === null || cobro.terminal === undefined) {
    const s = lista.find((x) => x.sugerida) || (lista.length === 1 ? lista[0] : null);
    cobro.terminal = s ? s.id : null;
  }
  const ver = cobro.metodo === 'tarjeta' && lista.length > 0;   // también con una sola: así siempre se ve con cuál terminal se cobra
  $('cb-terminal-grupo').hidden = !ver;
  const c = $('cb-terminales');
  c.replaceChildren();
  if (!ver) return;
  // Dos grupos: conectadas (Mercado Pago, se envía el cobro) y manuales (Bluetooth/celular). Solo aparece el botón de un grupo si tiene terminales.
  const grupos = [['conectada', '🌐 Conectadas'], ['manual', '📱 Manuales']].map(([tipo, txt]) => [tipo, txt, lista.filter((x) => (x.tipo === 'conectada' ? 'conectada' : 'manual') === tipo)]).filter((g) => g[2].length > 0);
  const actual = lista.find((x) => x.id === cobro.terminal);
  const tipoActual = actual ? (actual.tipo === 'conectada' ? 'conectada' : 'manual') : grupos[0][0];
  const elegir = (id) => { cobro.terminal = id; pintarTerminales(); pintarOpciones(); recalcular(); };
  if (grupos.length > 1) {
    const fila = el('div', 'cb-opciones cb-tipos');
    for (const [tipo, txt, ts] of grupos) {
      const b = el('button', 'btn', `${txt} (${ts.length})`); b.type = 'button';
      b.setAttribute('aria-pressed', String(tipo === tipoActual));
      b.addEventListener('click', () => { if (tipo !== tipoActual) elegir((ts.find((x) => x.sugerida) || ts[0]).id); });
      fila.append(b);
    }
    c.append(fila);
  }
  const ts = grupos.find((g) => g[0] === tipoActual)[2];
  const sel = el('select', 'cb-sel-terminal'); sel.setAttribute('aria-label', 'Terminal');
  for (const t of ts) { const o = el('option', '', t.nombre + (t.sugerida ? ' · por defecto' : '')); o.value = String(t.id); sel.append(o); }
  sel.value = String(cobro.terminal);
  sel.addEventListener('change', () => elegir(Number(sel.value)));
  c.append(sel);
}

/** Si hay que capturar los últimos dígitos: solo con tarjeta y en terminales manuales (las conectadas devuelven su folio). Devuelve 'no' | 'opcional' | 'obligatorio'. */
function refPedida() {
  const modo = (turnoInfo && turnoInfo.cfg && turnoInfo.cfg.ref_tarjeta) || 'no';
  if (cobro.metodo !== 'tarjeta' || modo === 'no') return 'no';
  const t = ((turnoInfo && turnoInfo.terminales) || []).find((x) => x.id === cobro.terminal);
  return t && t.tipo !== 'manual' ? 'no' : modo;
}
/** ¿La terminal elegida es una terminal conectada (el cobro se envía a la terminal)? */
function terminalElegida() {
  if (!cobro || cobro.metodo !== 'tarjeta') return null;
  return ((turnoInfo && turnoInfo.terminales) || []).find((x) => x.id === cobro.terminal) || null;
}
function terminalConectada() {
  const t = terminalElegida();
  return !!t && t.tipo === 'conectada';
}
function pintarOpciones() {
  const m = $('cb-metodos');
  m.replaceChildren();
  for (const [v, txt] of METODOS) {
    const b = el('button', 'btn', txt);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(cobro.metodo === v));
    b.addEventListener('click', () => { cobro.metodo = v; pintarOpciones(); recalcular(); });
    m.append(b);
  }
  $('cb-efectivo').hidden = cobro.metodo !== 'efectivo';
  pintarTerminales();
  const pideRef = refPedida();
  $('cb-ref-grupo').hidden = pideRef === 'no';
  $('cb-ref').required = pideRef === 'obligatorio';
}

function recalcular() {
  pintarPropina();
  const cv = comisionVigente();
  const comision = cobro.metodo === 'tarjeta' ? comisionTarjeta(montoActual(), cv) : 0;
  $('cb-comision').hidden = cobro.metodo !== 'tarjeta' || !cv.activa;
  $('cb-comision-detalle').textContent = `(${cv.fija > 0 ? '$' + cv.fija + (cv.pct > 0 ? ' + ' : '') : ''}${cv.pct > 0 ? cv.pct + '%' : ''})`;
  $('cb-comision-monto').textContent = '+' + dinero.format(comision);
  const total = montoActual() + propinaActual() + comision;
  $('cb-total').textContent = dinero.format(total);
  $('cb-confirmar').textContent = terminalConectada() ? `Enviar ${dinero.format(total)} a terminal` : `Cobrar ${dinero.format(total)}`;
  const rec = parseFloat($('cb-recibido').value);
  const cambio = $('cb-cambio');
  if (cobro.metodo === 'efectivo' && Number.isFinite(rec) && rec > 0) {
    const dif = redondear(rec - total);
    cambio.className = 'cb-cambio' + (dif < 0 ? ' falta' : '');
    cambio.textContent = dif < 0 ? `Faltan ${dinero.format(-dif)}` : `Cambio: ${dinero.format(dif)}`;
  } else {
    cambio.textContent = '';
  }
}

$('cb-monto').addEventListener('input', () => { pintarOpciones(); recalcular(); });
$('cb-propina').addEventListener('input', recalcular);
$('cb-recibido').addEventListener('input', recalcular);
$('cb-cancelar').addEventListener('click', () => $('dlg-cobro').close());

$('form-cobro').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  if (!cobro || cobro.enviando) return;
  cobro.enviando = true;
  $('cb-confirmar').disabled = true;
  $('cb-error').textContent = '';
  try {
    const carga = { accion: 'cobrar', orden_id: cobro.orden.id, metodo: cobro.metodo, propina: propinaActual() };
    const terms = (turnoInfo && turnoInfo.terminales) || [];
    if (cobro.metodo === 'tarjeta' && terms.length > 0) {
      if (!cobro.terminal) { $('cb-error').textContent = 'Elige la terminal con la que se cobró.'; $('cb-confirmar').disabled = false; cobro.enviando = false; return; }
      carga.terminal_id = cobro.terminal;
    }
    const modoRef = refPedida();
    if (modoRef !== 'no') {
      const r = $('cb-ref').value.trim();
      if (r === '' && modoRef === 'obligatorio') { $('cb-error').textContent = 'Captura los últimos dígitos de la transacción (los que muestra la terminal).'; $('cb-confirmar').disabled = false; cobro.enviando = false; return; }
      if (r !== '' && !/^\d{4,6}$/.test(r)) { $('cb-error').textContent = 'Los últimos dígitos son de 4 a 6 números.'; $('cb-confirmar').disabled = false; cobro.enviando = false; return; }
      if (r !== '') carga.ref_tarjeta = r;
    }
    if (dividiendo() && cobro.modo !== 'monto') {
      if (!haySeleccion()) { $('cb-error').textContent = 'Elige qué platos o platillos paga ahora.'; $('cb-confirmar').disabled = false; cobro.enviando = false; return; }
      carga.items = [...cobro.sel].filter(([, n]) => n > 0).map(([item_id, unidades]) => ({ item_id, unidades }));
    } else if (dividiendo() && $('cb-monto').value !== '') carga.monto = montoActual();
    if (terminalConectada()) {
      carga.accion = 'iniciar';
      const rm = await enviarJson(API + 'caja-mp.php', carga);
      $('dlg-cobro').close();
      cobro.enviando = false;
      esperarMp(rm.cobro);
      return;
    }
    const r = await enviarJson(API + 'caja.php', carga);
    $('dlg-cobro').close();
    avisar(r.pagado ? 'Pedido pagado ✓' : `Pago registrado. Faltan ${dinero.format(r.saldo)}.`);
    if (!r.pagado && r.saldo > 0.004) abrirOrden = carga.orden_id;   // pago parcial: el cobro sigue abierto con lo que falta
    await cargar();
  } catch (err) {
    $('cb-error').textContent = err.message;
    $('cb-confirmar').disabled = false;
    cobro.enviando = false;
    if (err.codigo === 'turno_requerido') { await cargarTurno(); abrirTurnoUI(() => $('form-cobro').requestSubmit()); return; }   // pide abrir el turno y sigue con el cobro
    if (err.estado === 409) cargar();
  }
});

/* ------------------------------------------------------------------ */
/*  Turnos de caja (solo si el negocio los activó en Ajustes de caja)  */
/* ------------------------------------------------------------------ */
let turnoInfo = null;
const ETQ_MOV = { entrada: 'Entrada', salida: 'Salida', retiro: 'Retiro', entrega: 'Entrega', recepcion: 'Recibido', devolucion: 'Devolución' };
const MENOS = new Set(['salida', 'retiro', 'entrega', 'devolucion']);

async function cargarTurno() {
  try { turnoInfo = await pedir(API + 'caja-turno.php'); } catch { turnoInfo = null; }
  pintarTurno();
}

let accionTurno = null;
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

/** Abrir turno: fondo inicial y, si el negocio usa cajas con nombre, en cuál. `despues` se ejecuta al abrirse. */
function abrirTurnoUI(despues) {
  if (!turnoInfo) return;
  const cf = turnoInfo.cfg;
  const nodos = [];
  const fondo = campoTurno('Fondo inicial: efectivo con el que empiezas (déjalo en 0 si no hay)', 'number', { min: 0, step: 1, inputmode: 'decimal', placeholder: '0' });
  let sel = null;
  if (cf.modo === 'cajas') {
    sel = el('select');
    for (const c of turnoInfo.cajas) {
      const o = el('option', '', c.nombre + (c.ocupada_por ? ` · en uso (${c.ocupada_por})` : ''));
      o.value = String(c.id); o.disabled = Boolean(c.ocupada_por);
      sel.append(o);
    }
    const libre = [...sel.options].find((o) => !o.disabled);
    if (libre) sel.value = libre.value;
    if (turnoInfo.cajas.length === 0) nodos.push(el('p', 'ayuda', 'Todavía no hay cajas en esta sucursal. El administrador debe crearlas en Ajustes de caja → Cajas con nombre (o cambiar a caja compartida).'));
    else { const f = el('label', '', '¿En qué caja vas a cobrar?'); f.append(sel); nodos.push(f); }
  } else if (cf.modo === 'personal' && turnoInfo.mio === null) {
    nodos.push(el('p', 'ayuda', 'Si levantas pedidos y cobras, esta es tu caja personal: al cerrar entregas lo que tengas a la caja principal.'));
  }
  const sinCajas = cf.modo === 'cajas' && turnoInfo.cajas.length === 0;
  if (!sinCajas) nodos.push(fondo.fila);
  dialogoTurno('Abrir turno', nodos, 'Abrir turno', async () => {
    await enviarJson(API + 'caja-turno.php', { accion: 'abrir', fondo: fondo.input.value === '' ? 0 : Number(fondo.input.value), caja_id: sel ? Number(sel.value) : undefined });
    avisar('Turno abierto ✓');
    await cargarTurno();
    if (despues) despues();
  });
  if (sinCajas) $('tn-ok').disabled = true;   // sin cajas creadas no se puede abrir: antes hay que crearlas en Ajustes de caja
}

function movimientoUI(turno) {
  const tipo = el('select');
  for (const [v, t] of [['salida', 'Salida: pagué algo con dinero del cajón'], ['retiro', 'Retiro a caja fuerte'], ['entrada', 'Entrada: agregué efectivo']]) { const o = el('option', '', t); o.value = v; tipo.append(o); }
  const f = el('label', '', 'Tipo de movimiento'); f.append(tipo);
  const monto = campoTurno('Monto', 'number', { min: 0.01, step: 0.01, inputmode: 'decimal' });
  const motivo = campoTurno('Motivo (ej. hielo, proveedor de tortillas)', 'text', { maxlength: 120 });
  dialogoTurno('Movimiento de efectivo', [f, monto.fila, motivo.fila], 'Registrar', async () => {
    await enviarJson(API + 'caja-turno.php', { accion: 'movimiento', tipo: tipo.value, monto: Number(monto.input.value), motivo: motivo.input.value.trim(), turno_id: turno ? turno.id : undefined });
    avisar('Movimiento registrado ✓');
    await cargarTurno();
  });
}

/** Cerrar un turno: se cuenta el efectivo (conteo ciego si el negocio lo usa) y se muestra el resultado. */
function cerrarTurnoUI(turno) {
  const cf = turnoInfo.cfg;
  const contado = campoTurno(cf.ciego ? 'Efectivo que hay en el cajón (cuéntalo y escribe el total)' : 'Efectivo contado', 'number', { min: 0, step: 0.5, inputmode: 'decimal', placeholder: '0' });
  const nota = campoTurno('Nota (opcional)', 'text', { maxlength: 200 });
  const nodos = [contado.fila, nota.fila];
  if (turno.tipo === 'personal') nodos.unshift(el('p', 'ayuda', 'Lo que cuentes se entrega a la caja principal.'));
  if (!cf.ciego && turno.esperado !== null) nodos.unshift(el('p', 'ayuda', `Debería haber ${dinero.format(turno.esperado)}.`));
  dialogoTurno(`Cerrar turno${turno.caja ? ' · ' + turno.caja : ''}`, nodos, 'Cerrar turno', async () => {
    if (contado.input.value === '') throw new Error('Escribe cuánto efectivo hay (0 si no hay).');
    const r = await enviarJson(API + 'caja-turno.php', { accion: 'cerrar', contado: Number(contado.input.value), nota: nota.input.value.trim(), turno_id: turno.id });
    const x = r.resultado;
    const cls = Math.abs(x.diferencia) < 0.005 ? 'ok' : 'alerta';
    const res = el('div', 'tiles');
    res.append(tile('Esperado', dinero.format(x.esperado)), tile('Contado', dinero.format(x.contado)), tile(x.diferencia < -0.004 ? 'Faltante' : x.diferencia > 0.004 ? 'Sobrante' : 'Diferencia', dinero.format(Math.abs(x.diferencia)), cls));
    const nodosRes = [res];
    if (x.entrega_a_caja_principal) nodosRes.push(el('p', 'ayuda', '✓ Entregado a la caja principal.'));
    if (x.entrega_pendiente) nodosRes.push(el('p', 'ayuda', 'No hay turno de caja principal abierto: entrega el efectivo y regístralo cuando abran la caja.'));
    $('tn-titulo').textContent = 'Turno cerrado ✓';
    $('tn-cuerpo').replaceChildren(...nodosRes);
    $('tn-ok').textContent = 'Listo';
    $('tn-cancelar').hidden = true;
    accionTurno = async () => true;
    await cargarTurno();
    return false;
  });
}

function resumenTurno(t) {
  const e = t.por_metodo;
  return `Efectivo ${dinero.format(e.efectivo.monto)} · Tarjeta ${dinero.format(e.tarjeta.monto)} · Transferencia ${dinero.format(e.transferencia.monto)} · Propinas ${dinero.format(e.efectivo.propina + e.tarjeta.propina + e.transferencia.propina)}`;
}

function filaTurno(t, { cerrar = false } = {}) {
  const f = el('div', 'turno-lista-fila');
  const tit = `${t.caja ? t.caja + ' · ' : ''}${t.usuario}`;
  const info = el('div', 'turno-lista-info');
  info.append(el('strong', '', tit), el('small', '', `${t.abierto_en}${t.cerrado_en ? ' → ' + t.cerrado_en.slice(11) : ''} · fondo ${dinero.format(t.fondo)}`), el('small', '', resumenTurno(t)));
  if (turnoInfo && turnoInfo.cfg.terminales && t.tarjeta_por_terminal && t.tarjeta_por_terminal.length) info.append(el('small', '', '💳 ' + t.tarjeta_por_terminal.map((x) => `${x.terminal} ${dinero.format(x.monto)}`).join(' · ')));
  f.append(info);
  if (t.estado === 'cerrado') {
    const d = t.diferencia;
    f.append(el('span', 'turno-dif ' + (Math.abs(d) < 0.005 ? 'ok' : 'alerta'), Math.abs(d) < 0.005 ? '✓ Cuadró' : (d < 0 ? 'Faltó ' : 'Sobró ') + dinero.format(Math.abs(d))));
  } else if (cerrar) {
    if (t.esperado !== null) f.append(el('span', 'turno-esperado', 'Esperado ' + dinero.format(t.esperado)));
    const b = el('button', 'btn chico', 'Cerrar'); b.type = 'button';
    b.addEventListener('click', () => cerrarTurnoUI(t));
    f.append(b);
  }
  return f;
}

function ayudaIcono() {
  const i = el('span', 'tip tip-turno', 'i');
  i.tabIndex = 0;
  i.dataset.tip = ayudaTurno();
  return i;
}

/** Ayuda breve de la barra de turno (ⓘ): cambia según haya o no turno abierto y según el modo de caja. */
function ayudaTurno() {
  const cf = turnoInfo.cfg, t = turnoInfo.mio;
  if (!t) {
    if (cf.modo === 'cajas') return 'Para empezar pulsa «Abrir turno», elige tu caja y escribe el fondo: el efectivo con el que empiezas (por ejemplo, el cambio).';
    if (cf.pedir_fondo) return 'Para empezar pulsa «Abrir turno» y escribe el fondo: el efectivo con el que empiezas (por ejemplo, el cambio).';
    return 'Tu turno se abre solo con tu primer cobro en efectivo.\nSi quieres anotar un fondo (el cambio con el que empiezas), pulsa «Abrir turno» antes de cobrar.';
  }
  return '1. Cobra con normalidad.\n2. Con «Movimiento» anota el efectivo que entra o sale del cajón (hielo, proveedor, retiro a caja fuerte) y su motivo.\n3. Al terminar pulsa «Cerrar turno», cuenta el efectivo del cajón y escribe el total: el sistema te dice si cuadra.\n' + (t.tipo === 'personal' ? 'Lo que cuentes se entrega a la caja principal. ' : '') + 'Tarjeta y transferencia no se cuentan.';
}

function pintarTurno() {
  const b = $('barra-turno');
  if (!turnoInfo || !turnoInfo.cfg.turnos) { b.hidden = true; return; }
  b.hidden = false;
  b.replaceChildren();
  const t = turnoInfo.mio;
  const fila = el('div', 'turno-fila');
  if (t) {
    fila.append(el('strong', '', `🟢 Mi turno${t.caja ? ' · ' + t.caja : ''}`), ayudaIcono(), el('span', 'ayuda', `desde ${t.abierto_en.slice(11)} · fondo ${dinero.format(t.fondo)}`));
    fila.append(t.esperado !== null ? el('span', 'turno-esperado', 'Efectivo esperado ' + dinero.format(t.esperado)) : el('span', 'ayuda', 'Conteo ciego: se muestra al cerrar'));
    const bm = el('button', 'btn chico', '💸 Movimiento'); bm.type = 'button'; bm.addEventListener('click', () => movimientoUI(null));
    const bc = el('button', 'btn chico peligro', 'Cerrar turno'); bc.type = 'button'; bc.addEventListener('click', () => cerrarTurnoUI(t));
    fila.append(bm, bc);
  } else {
    fila.append(el('strong', '', '⚪ Sin turno abierto'), ayudaIcono());
    if (!turnoInfo.cfg.pedir_fondo && turnoInfo.cfg.modo !== 'cajas') fila.append(el('span', 'ayuda', 'Se abre solo con tu primer cobro'));
    const ba = el('button', 'btn chico principal', 'Abrir turno'); ba.type = 'button'; ba.addEventListener('click', () => abrirTurnoUI());
    fila.append(ba);
  }
  b.append(fila);
  if (t && t.movimientos.length) {
    const d = el('details', 'turno-det');
    d.append(el('summary', '', `Movimientos de efectivo (${t.movimientos.length})`));
    for (const m of t.movimientos) d.append(el('div', 'turno-mov', `${m.hora} · ${ETQ_MOV[m.tipo] || m.tipo} ${MENOS.has(m.tipo) ? '−' : '+'}${dinero.format(m.monto)} · ${m.motivo || ''}`));
    b.append(d);
  }
  if (turnoInfo.abiertos.length) {
    const d = el('details', 'turno-det');
    d.append(el('summary', '', `Turnos abiertos en esta sucursal (${turnoInfo.abiertos.length})`));
    for (const x of turnoInfo.abiertos) d.append(filaTurno(x, { cerrar: true }));
    b.append(d);
  }
  if (turnoInfo.cerrados.length) {
    const d = el('details', 'turno-det');
    d.append(el('summary', '', 'Cortes anteriores'));
    for (const x of turnoInfo.cerrados) d.append(filaTurno(x));
    b.append(d);
  }
}

iniciar();

// ------------------------------------------------------------------ Cobro en una terminal conectada (Mercado Pago)
let mpActual = null, mpTimer = null;
const mpFinal = { pagado: ['Pago aprobado ✓', 'ok'], rechazado: ['El pago fue rechazado en la terminal.', 'mal'], cancelado: ['El cobro se canceló.', 'mal'], expirado: ['Se acabó el tiempo sin que se pagara.', 'mal'], sin_registrar: ['⚠ Se cobró en la terminal pero no se pudo anotar en Comandia.', 'mal'] };

function pintarMp(c) {
  mpActual = c;
  $('mp-monto').textContent = dinero.format(c.total);
  $('mp-titulo').textContent = `Cobro en ${c.terminal || 'la terminal'} · pedido #${c.orden_id}`;
  const est = $('mp-estado');
  const fin = mpFinal[c.estado];
  est.className = 'mp-estado ' + (fin ? fin[1] : 'espera');
  est.textContent = fin ? fin[0] : c.estado === 'cancelando' ? 'Cancelando…' : c.estado === 'creado' ? 'Enviando el cobro a la terminal…' : 'Esperando el pago en la terminal…';
  $('mp-nota').textContent = (c.detalle || '') + (c.estado === 'sin_registrar' ? ' Anota el pago a mano en el pedido para que cuadre la caja y avisa al administrador.' : '');
  $('mp-sim-ok').hidden = $('mp-sim-no').hidden = !c.puede_simular;
  $('mp-cancelar').hidden = !c.pendiente;
  $('mp-cerrar').hidden = c.pendiente;
}
function esperarMp(c) {
  pintarMp(c);
  if (!$('dlg-mp').open) $('dlg-mp').showModal();
  clearTimeout(mpTimer);
  if (c.pendiente) mpTimer = setTimeout(sondearMp, 2000);
}
async function sondearMp() {
  if (!mpActual || !$('dlg-mp').open) return;
  try {
    const r = await pedir(API + 'caja-mp.php?id=' + mpActual.id);
    esperarMp(r.cobro);
    if (!r.cobro.pendiente) await cargar();
  } catch { mpTimer = setTimeout(sondearMp, 3000); }   // un corte de red momentáneo no cancela el cobro: se sigue consultando
}
async function accionMp(cuerpo) {
  try { const r = await enviarJson(API + 'caja-mp.php', { id: mpActual.id, ...cuerpo }); esperarMp(r.cobro); if (!r.cobro.pendiente) await cargar(); }
  catch (err) { $('mp-nota').textContent = err.message; }
}
$('mp-cancelar').addEventListener('click', () => accionMp({ accion: 'cancelar' }));
$('mp-sim-ok').addEventListener('click', () => accionMp({ accion: 'simular', resultado: 'aprobado' }));
$('mp-sim-no').addEventListener('click', () => accionMp({ accion: 'simular', resultado: 'rechazado' }));
$('mp-cerrar').addEventListener('click', () => { clearTimeout(mpTimer); $('dlg-mp').close(); mpActual = null; });
$('dlg-mp').addEventListener('cancel', (ev) => { if (mpActual && mpActual.pendiente) ev.preventDefault(); });   // no se cierra con Esc mientras el cobro está pendiente
/** Al abrir la pantalla: si esta persona dejó un cobro pendiente (o uno cobrado sin anotar), se retoma. */
async function retomarMp() {
  try {
    const r = await pedir(API + 'caja-mp.php');
    const c = (r.pendientes || [])[0];
    if (c) esperarMp(c);
  } catch { /* sin terminales conectadas */ }
}
