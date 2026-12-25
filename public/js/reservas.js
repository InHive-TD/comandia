/* ======================================================================================================
   Reservaciones · Ajustes
   - Tomar pedido → tarjetas «Reservaciones», «Cómo se reserva» y «Horario y anticipación»
   - Cliente → «Reservaciones por el cliente» (beta, apagado por defecto)
   Se guardan con el «Guardar» de cada página. Crear y ver reservaciones se hace desde el botón «Reservaciones» de Tomar pedido.
   ====================================================================================================== */
const RV_URL = API + 'admin/reservas.php';
const rv = { datos: null, base: null, cascada: null, caps: [] };
const RV_FRASE = {
  zona: 'Se reserva por personas y, si la sucursal tiene zonas (Terraza, Salón…), por zona. El sistema asigna una mesa libre con lugar suficiente.',
  capacidad: 'Se reserva solo por número de personas. El sistema asigna cualquier mesa libre con lugar suficiente.',
  mesa: 'Quien toma pedidos elige la mesa concreta al reservar. Los clientes reservan por personas.',
};

/** Envuelve un campo numérico con botones − / + (misma pieza que Caducidad en Inventario). */
function rvStepper(id) {
  const inp = $(id); if (inp.parentElement.classList.contains('ia-stepper')) return;
  const caja = el('span', 'ia-stepper');
  const paso = (d) => {
    const mn = inp.min === '' ? 0 : Number(inp.min), mx = inp.max === '' ? 9999 : Number(inp.max), st = Number(inp.step) || 1;
    inp.value = Math.min(mx, Math.max(mn, (Number(inp.value) || 0) + d * st));
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const menos = el('button', '', '−'), mas = el('button', '', '+'); menos.type = mas.type = 'button';
  menos.setAttribute('aria-label', 'Menos'); mas.setAttribute('aria-label', 'Más');
  menos.addEventListener('click', () => paso(-1)); mas.addEventListener('click', () => paso(1));
  inp.before(caja); caja.append(menos, inp, mas);
}
for (const id of ['rv-pmax', 'rv-dur', 'rv-antic', 'rv-dias', 'rv-antes']) rvStepper(id);

function rvSeg(segId, valor) { for (const b of $(segId).querySelectorAll('button')) b.classList.toggle('on', b.dataset.v === String(valor)); }
const rvSegVal = (segId) => ($(segId).querySelector('button.on') || {}).dataset?.v;
for (const segId of ['rv-modo-seg', 'rv-int-seg']) {
  $(segId).addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-v]'); if (!b) return;
    rvSeg(segId, b.dataset.v); if (segId === 'rv-modo-seg') $('rv-modo-frase').textContent = RV_FRASE[b.dataset.v]; acActualizar();
  });
}

function rvLeerCfg() {
  return {
    activo: false, modo: rvSegVal('rv-modo-seg') || 'zona', duracion_min: Number($('rv-dur').value), antes_min: Number($('rv-antes').value),
    anticipacion_min: Number($('rv-antic').value), dias_max: Number($('rv-dias').value), intervalo_min: Number(rvSegVal('rv-int-seg') || 30),
    hora_ini: $('rv-hi').value, hora_fin: $('rv-hf').value, personas_max: Number($('rv-pmax').value),
  };
}
function rvPonerCfg(c) {
  rvSeg('rv-modo-seg', c.modo || 'zona'); $('rv-modo-frase').textContent = RV_FRASE[c.modo || 'zona']; rvSeg('rv-int-seg', c.intervalo_min);
  $('rv-dur').value = c.duracion_min; $('rv-antes').value = c.antes_min; $('rv-antic').value = c.anticipacion_min; $('rv-dias').value = c.dias_max;
  $('rv-hi').value = c.hora_ini; $('rv-hf').value = c.hora_fin; $('rv-pmax').value = c.personas_max;
}
const rvSucs = () => Object.fromEntries([...$('rv-ambitos').querySelectorAll('input[data-rv]:not([data-rv="general"])')].map((x) => [x.dataset.rv, x.checked]));
const rvCaps = () => rv.caps.map(([id, i]) => ({ id, capacidad: Number(i.value) }));
const rvSnap = () => JSON.stringify({ g: $('rv-global').checked, c: $('rv-cliente').checked, s: rvSucs(), cfg: rvLeerCfg(), caps: rvCaps() });
const rvSucio = () => rv.base !== null && rvSnap() !== rv.base;

function rvPintarMesas() {
  const caps = $('rv-caps'); caps.replaceChildren(); rv.caps = [];
  const D = rv.datos;
  if (!D.mesas.length) { caps.append(el('p', 'ayuda', 'Esta sucursal no tiene mesas todavía.')); return; }
  for (const m of D.mesas) {
    const i = document.createElement('input'); i.type = 'number'; i.min = 1; i.max = 60; i.step = 1; i.inputMode = 'numeric'; i.value = m.capacidad;
    i.addEventListener('input', () => acActualizar());
    const l = el('label', '', ''); l.append(el('span', '', 'Mesa ' + m.nombre + (m.zona ? ' · ' + m.zona : '')), i); caps.append(l); rv.caps.push([m.id, i]);
  }
}

function rvPintar() {
  const D = rv.datos;
  $('rv-global').checked = D.global; $('rv-global').disabled = !D.puede_global;
  $('rv-global').closest('label').title = D.puede_global ? '' : 'Solo el dueño de la empresa puede cambiar esto';
  $('rv-cliente').checked = D.cliente; $('rv-cliente').disabled = !D.puede_global;
  $('rv-cliente').closest('label').title = D.puede_global ? '' : 'Solo el dueño de la empresa puede cambiar esto';
  const cont = $('rv-ambitos'); cont.replaceChildren();
  const opciones = [['general', 'Toda la empresa'], ...D.sucursales.map((s) => [String(s.id), s.nombre])];
  rv.cascada = ambitoCascadaEmpresa(cont, opciones, D.sucursales.filter((s) => s.activo).map((s) => String(s.id)), 'rv');
  for (const s of D.sucursales) {
    if (s.mesas > 0) continue;
    const x = cont.querySelector(`input[data-rv="${s.id}"]`); if (!x) continue;
    x.checked = false; x.disabled = true; x.closest('.as-fila').title = 'Esta sucursal no tiene mesas. Créalas en Sucursales y mesas.';
  }
  rv.cascada.refrescar();
  $('rv-suc-fila').hidden = D.sucursales.length < 2;
  const sel = $('rv-sucursal'); sel.replaceChildren(...D.sucursales.map((s) => new Option(s.nombre, String(s.id)))); sel.value = String(D.sucursal);
  rvPonerCfg(D.cfg); rvPintarMesas(); rvApagado();
  rv.base = rvSnap(); rv.baseCfg = rvLeerCfg(); rv.baseCaps = rvCaps();
}
function rvApagado() {
  const on = $('rv-global').checked;
  for (const id of ['rv-reglas-sec', 'rv-hor-sec']) $(id).classList.toggle('ja-apagado', !on);
}
async function rvCargar(sucursal) {
  const q = sucursal ? '?sucursal=' + encodeURIComponent(sucursal) : '';
  rv.datos = await pedir(RV_URL + q); rvPintar();
}

// cambio de sucursal para las reglas: solo recarga las reglas de esa sucursal (lo demás queda como está)
$('rv-sucursal').addEventListener('change', async () => {
  const nueva = Number($('rv-sucursal').value);
  const hayCambiosReglas = JSON.stringify({ c: rvLeerCfg(), k: rvCaps() }) !== JSON.stringify({ c: { ...rv.baseCfg, activo: false }, k: rv.baseCaps });
  if (hayCambiosReglas && !(await confirmar('Tienes cambios sin guardar en las reglas de esta sucursal. ¿Descartarlos?', { si: 'Descartar' }))) { $('rv-sucursal').value = String(rv.datos.sucursal); return; }
  try {
    const D = await pedir(RV_URL + '?sucursal=' + nueva);
    rv.datos.sucursal = D.sucursal; rv.datos.cfg = D.cfg; rv.datos.mesas = D.mesas; rv.datos.zonas = D.zonas;
    rvPonerCfg(D.cfg); rvPintarMesas();
    const base = JSON.parse(rv.base); rv.base = JSON.stringify({ g: base.g, c: base.c, s: base.s, cfg: rvLeerCfg(), caps: rvCaps() });
    rv.baseCfg = rvLeerCfg(); rv.baseCaps = rvCaps();
  } catch (e) { avisar(e.message, true); }
});

async function rvGuardarGlobal() {
  const b = JSON.parse(rv.base), a = JSON.parse(rvSnap());
  if (rv.datos.puede_global && (a.g !== b.g || a.c !== b.c)) await enviarJson(RV_URL, { accion: 'global', activo: a.g, cliente: a.c });
  return a;
}
/** Guarda todo lo de Reservaciones que cambió. Devuelve false si falla. */
async function rvGuardar() {
  $('rv-error').textContent = '';
  try {
    const b = JSON.parse(rv.base), a = await rvGuardarGlobal();
    const actual = String(rv.datos.sucursal);
    for (const [id, on] of Object.entries(a.s)) {
      if (id === actual || on === b.s[id]) continue;
      await enviarJson(RV_URL, { accion: 'activar_suc', sucursal_id: Number(id), activo: on });
    }
    const cfg = { ...a.cfg, activo: !!a.s[actual] };
    if (JSON.stringify(a.cfg) !== JSON.stringify(b.cfg) || a.s[actual] !== b.s[actual]) await enviarJson(RV_URL, { accion: 'config', sucursal_id: Number(actual), cfg });
    if (JSON.stringify(a.caps) !== JSON.stringify(b.caps) && a.caps.length) await enviarJson(RV_URL, { accion: 'capacidad', sucursal_id: Number(actual), mesas: a.caps });
    await rvCargar(actual);
    return true;
  } catch (e) { $('rv-error').textContent = e.message; avisar(e.message, true); return false; }
}
/** El interruptor del cliente (beta) se guarda aparte, desde la página Cliente. */
async function rvGuardarCliente() {
  try { await rvGuardarGlobal(); await rvCargar(String(rv.datos.sucursal)); return true; }
  catch (e) { avisar(e.message, true); return false; }
}

for (const id of ['rv-global']) $(id).addEventListener('change', () => { rvApagado(); acActualizar(); });
$('rv-cliente').addEventListener('change', () => acActualizar());
$('rv-ambitos').addEventListener('change', () => acActualizar());
for (const id of ['rv-pmax', 'rv-dur', 'rv-antic', 'rv-dias', 'rv-antes', 'rv-hi', 'rv-hf']) { $(id).addEventListener('input', () => acActualizar()); $(id).addEventListener('change', () => acActualizar()); }

{
  const prev = PAG['dlg-toma-pedidos'];
  PAG['dlg-toma-pedidos'] = { ...prev, sucio: () => prev.sucio() || (rvSucio() && rvSnapSinCliente()), guardar: async () => {
    const a = await prev.guardar(); if (a === false) return false;
    if (rvSucio() && rvSnapSinCliente()) { if (!(await rvGuardar())) return false; }
    return a;
  } };
  const prevC = PAG['dlg-pedidos-qr'];
  PAG['dlg-pedidos-qr'] = { ...prevC, sucio: () => prevC.sucio() || rvClienteSucio(), guardar: async () => {
    const a = await prevC.guardar(); if (a === false) return false;
    if (rvClienteSucio()) { if (!(await rvGuardarCliente())) return false; }
    return a;
  } };
  $('btn-toma-pedidos').addEventListener('click', () => rvCargar('').catch((e) => avisar(e.message, true)));
  $('btn-pedidos-qr').addEventListener('click', () => rvCargar('').catch((e) => avisar(e.message, true)));
}
/** ¿Cambió algo de la página Tomar pedido (todo menos el interruptor del cliente)? */
function rvSnapSinCliente() {
  if (rv.base === null) return false;
  const b = JSON.parse(rv.base), a = JSON.parse(rvSnap());
  return JSON.stringify({ ...a, c: 0 }) !== JSON.stringify({ ...b, c: 0 });
}
const rvClienteSucio = () => rv.base !== null && $('rv-cliente').checked !== JSON.parse(rv.base).c;
