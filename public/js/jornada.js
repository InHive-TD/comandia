/* Apertura y cierre de sucursal, sus ajustes y el registro de actividad. Se carga después de admin.js e inventario.js. */
const dlgJr = $('dlg-jornada'), dlgJa = $('dlg-jornada-ajustes'), dlgBt = $('dlg-bitacora');
const jr = { d: null, sid: null, sucursales: null };
const hora = (t) => (t ? String(t).slice(11, 16) : '');
const nn = (n) => Number(n).toLocaleString('es-MX', { maximumFractionDigits: 3 });
const dinero0 = (n) => Number(n).toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });

/** Selector de sucursal (solo el administrador de la empresa con varias sucursales). */
async function jrSucursales(sel, fila) {
  if (!jr.sucursales) { try { jr.sucursales = (await pedir(API + 'admin/sucursales.php')).sucursales.filter((x) => x.activa); } catch { jr.sucursales = []; } }
  if (esGerente || jr.sucursales.length < 2) { fila.hidden = true; return jr.sucursales[0] ? jr.sucursales[0].id : null; }
  if (!sel.options.length) for (const s of jr.sucursales) sel.append(new Option(s.nombre, s.id));
  fila.hidden = false;
  return Number(sel.value) || jr.sucursales[0].id;
}
const jrQuery = (sid) => (sid ? '?sucursal=' + sid : '');

/* ------------------------------------------------------------------ Hoy: apertura y cierre */
function filaConteo(i, { entrada = false, motivos = null } = {}) {
  const f = el('div', 'jr-fila'); f.dataset.id = i.id;
  const n = el('span', '', i.nombre); n.append(el('span', 'ayuda', ' · ' + i.unidad));
  const sis = el('span', 'num', nn(i.existencia));
  const cont = el('input'); cont.type = 'number'; cont.step = 'any'; cont.min = '0'; cont.inputMode = 'decimal'; cont.placeholder = nn(i.existencia); cont.dataset.k = 'contado';
  let ult;
  if (entrada) { ult = el('input'); ult.type = 'number'; ult.step = 'any'; ult.min = '0'; ult.placeholder = '+0'; ult.dataset.k = 'entrada'; }
  else { ult = el('select'); ult.dataset.k = 'motivo'; for (const m of motivos) ult.append(new Option(m.nombre, m.id)); ult.hidden = true; }
  f.append(n, sis, cont, ult);
  cont.addEventListener('input', () => {
    if (!entrada) ult.hidden = cont.value === '' || Math.abs(Number(cont.value) - i.existencia) < 0.0005;
    if (entrada) jrResumenApertura();
  });
  if (entrada) ult.addEventListener('input', jrResumenApertura);
  return f;
}
function cabConteo(a, b) { const f = el('div', 'jr-fila cab'); f.append(el('span', '', 'Insumo'), el('span', 'num', 'Sistema'), el('span', 'num', a), el('span', 'num', b)); return f; }

function jrResumenApertura() {
  const cambios = [...$('jr-ap-lista').querySelectorAll('.jr-fila[data-id]')].filter((f) => f.querySelector('[data-k="contado"]').value !== '' || f.querySelector('[data-k="entrada"]').value !== '').length;
  $('jr-ap-res').textContent = cambios ? `${cambios} insumo(s) con cambios` : 'Sin cambios';
  $('jr-ap-ok').textContent = cambios ? 'Confirmar apertura con cambios' : 'Confirmar apertura';
}

function jrPintar() {
  const d = jr.d, j = d.jornada || {};
  $('jr-fecha').textContent = new Date(d.fecha + 'T12:00').toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long' });
  $('jr-apagado').hidden = d.cfg.activo;
  const permiso = d.permisos.includes('jornada');
  // Apertura
  const ap = $('jr-ap-chip'); ap.textContent = j.apertura_en ? `Confirmada ${hora(j.apertura_en)}${j.apertura_por ? ' · ' + j.apertura_por : ''}` : 'Pendiente'; ap.classList.toggle('ok', !!j.apertura_en);
  const lista = $('jr-ap-lista'); lista.replaceChildren(cabConteo('Corregir a', '+ Entrada'));
  const principales = d.insumos.filter((i) => i.critico || i.toca);
  for (const i of (principales.length ? principales : d.insumos)) lista.append(filaConteo(i, { entrada: true }));
  $('jr-ap-det').querySelectorAll('.jr-mas').forEach((b) => b.remove());
  if (d.insumos.length > (principales.length || d.insumos.length)) {
    const mas = el('button', 'btn chico jr-mas', `Ver los ${d.insumos.length} insumos`); mas.type = 'button';
    mas.addEventListener('click', () => { lista.replaceChildren(cabConteo('Corregir a', '+ Entrada'), ...d.insumos.map((i) => filaConteo(i, { entrada: true }))); mas.remove(); jrResumenApertura(); });
    $('jr-ap-det').querySelector('.desp-cuerpo').append(mas);
  }
  jrResumenApertura();
  $('jr-ap-ok').disabled = !permiso || !d.cfg.activo;
  $('jr-ap-ok').title = !d.cfg.activo ? 'Activa el conteo de esta sucursal en Ajustes' : !permiso ? 'No tienes permiso para abrir la sucursal' : '';
  // Cierre
  const ci = $('jr-ci-chip'); const cerrado = !!j.cierre_en;
  ci.textContent = cerrado ? `Cerrado ${hora(j.cierre_en)}${j.cierre_por ? ' · ' + j.cierre_por : ''}` : d.toca ? `Toca contar (${d.por_contar})` : 'Hoy no toca contar'; ci.classList.toggle('ok', cerrado);
  $('jr-ci-alcance').value = d.toca ? 'hoy' : 'todos';
  jrPintarCierre();
  $('jr-ci-resumen').textContent = cerrado ? `Se contaron ${j.cierre_contados} insumos, ${j.cierre_difs} con diferencia (${dinero0(j.cierre_valor)}).` : '';
  for (const id of ['jr-ci-ok', 'jr-ci-igual', 'jr-ci-alcance']) { $(id).disabled = cerrado || !permiso || !d.cfg.activo; $(id).title = !d.cfg.activo ? 'Activa el conteo de esta sucursal en Ajustes' : cerrado ? 'El cierre de hoy ya se hizo' : ''; }
}
function jrPintarCierre() {
  const d = jr.d, todos = $('jr-ci-alcance').value === 'todos';
  const lista = $('jr-ci-lista'); lista.replaceChildren(cabConteo('Contado', 'Motivo'));
  const ins = d.insumos.filter((i) => todos || i.toca);
  if (!ins.length) lista.append(el('p', 'ayuda', 'No hay insumos para contar hoy.'));
  for (const i of ins) lista.append(filaConteo(i, { motivos: d.motivos }));
}

async function jrCargar() {
  $('jr-error').textContent = '';
  const sid = await jrSucursales($('jr-sucursal'), $('jr-suc-fila'));
  jr.sid = sid;
  try { jr.d = await pedir(API + 'admin/jornada.php' + jrQuery(sid)); jrPintar(); }
  catch (e) { $('jr-error').textContent = e.message; }
}

$('jr-sucursal').addEventListener('change', jrCargar);
$('jr-ci-alcance').addEventListener('change', jrPintarCierre);
$('jr-ci-igual').addEventListener('click', () => { for (const f of $('jr-ci-lista').querySelectorAll('.jr-fila[data-id]')) { const c = f.querySelector('[data-k="contado"]'); c.value = c.placeholder.replace(/\./g, '').replace(',', '.'); } });

$('jr-ap-ok').addEventListener('click', async () => {
  $('jr-error').textContent = '';
  const conteos = [], entradas = [];
  for (const f of $('jr-ap-lista').querySelectorAll('.jr-fila[data-id]')) {
    const id = Number(f.dataset.id), c = f.querySelector('[data-k="contado"]').value, e = f.querySelector('[data-k="entrada"]').value;
    if (c !== '') conteos.push({ insumo_id: id, contado: c, motivo: 'conteo' });
    if (e !== '') entradas.push({ insumo_id: id, cantidad: e });
  }
  try {
    const r = await enviarJson(API + 'admin/jornada.php', { accion: 'apertura', sucursal_id: jr.sid, conteos, entradas });
    avisar(r.diferencias.length || r.entradas ? 'Apertura confirmada con cambios' : 'Apertura confirmada');
    await jrCargar();
  } catch (e) { $('jr-error').textContent = e.message; }
});

$('jr-ci-ok').addEventListener('click', async () => {
  $('jr-error').textContent = '';
  const conteos = [];
  for (const f of $('jr-ci-lista').querySelectorAll('.jr-fila[data-id]')) {
    const c = f.querySelector('[data-k="contado"]').value;
    if (c !== '') conteos.push({ insumo_id: Number(f.dataset.id), contado: c, motivo: f.querySelector('[data-k="motivo"]').value });
  }
  if (!conteos.length) { $('jr-error').textContent = 'Captura lo que contaste o usa «Todo coincide».'; return; }
  const vacios = $('jr-ci-lista').querySelectorAll('.jr-fila[data-id]').length - conteos.length;
  if (vacios > 0 && !(await confirmar(`Quedan ${vacios} insumo(s) sin contar. ¿Cerrar de todos modos?`))) return;
  try {
    const r = await enviarJson(API + 'admin/jornada.php', { accion: 'cierre', sucursal_id: jr.sid, conteos });
    avisar(`Inventario cerrado: ${r.diferencias.length} diferencia(s)`);
    await jrCargar();
  } catch (e) { $('jr-error').textContent = e.message; }
});

$('btn-jornada').addEventListener('click', async () => { abrirPagina(dlgJr, 'btn-jornada'); await jrCargar(); });
$('jr-cerrar').addEventListener('click', () => dlgJr.close());

/* ------------------------------------------------------------------ Ajustes (un solo «Guardar» fijo) */
// La configuración es por sucursal, pero se puede aplicar a varias a la vez: la cascada «Aplica a» decide dónde se guarda lo que se ve.
const ja = { d: null, base: '', baseForm: '', sid: null, marcadas: new Set(), sucs: [], abierto: false };
const JA_CORTO = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
const JA_PLURAL = ['domingos', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábados'];
const JA_ORDEN = [1, 2, 3, 4, 5, 6, 0];                     // la semana empieza en lunes
const jaDias = new Set();
let jaFrec = 'diaria';
const jaOrdenados = (set) => JA_ORDEN.filter((d) => set.has(d));
const jaLista = (a) => (a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' y ' + a[a.length - 1]);
const jaCriticos = () => [...document.querySelectorAll('#ja-criticos input[data-id]')].filter((x) => x.checked).map((x) => x.dataset.id).sort();
const jaForm = () => JSON.stringify({ a: $('ja-activo').checked, f: jaFrec, n: $('ja-n').value, d: [...jaDias].sort(), r: $('ja-rot').checked, c: jaCriticos() });
const jaSnap = () => jaForm() + '|' + [...ja.marcadas].sort().join(',');
const jaTextoCfg = (c) => (!c ? '' : !c.activo ? 'Apagado' : c.frecuencia === 'diaria' ? 'Todos los días' : c.frecuencia === 'cada_n' ? `Cada ${c.cada_n} días` : jaOrdenados(new Set(c.dias)).map((d) => JA_CORTO[d]).join(', '));
const jaFirma = (c) => JSON.stringify([c.activo, c.frecuencia, c.cada_n, c.frecuencia === 'semanal' ? c.dias : null, c.rotativo]);

function jaResumen() {
  const nombres = ja.sucs.filter((x) => ja.marcadas.has(x.id)).map((x) => x.nombre);
  const n = jaCriticos().length, plural = nombres.length > 1;
  let t;
  if (!nombres.length) t = 'Marca al menos una sucursal.';
  else if (!$('ja-activo').checked) t = `${jaLista(nombres)} ${plural ? 'no piden' : 'no pide'} conteo de inventario.`;
  else if (jaFrec === 'semanal' && !jaDias.size) t = 'Marca al menos un día de la semana.';
  else {
    const rot = $('ja-rot').checked;
    const cuando = jaFrec === 'diaria' ? 'todos los días' : jaFrec === 'cada_n' ? `cada ${$('ja-n').value || 2} días` : 'los ' + jaLista(jaOrdenados(jaDias).map((d) => JA_PLURAL[d]));
    let que;
    if (jaFrec === 'semanal' && jaDias.size === 1) que = 'se cuenta todo ese día.';
    else if (jaFrec === 'semanal') que = !rot ? 'se cuenta todo cada vez.' : n ? `siempre los ${n} críticos y el resto se reparte entre esos días.` : 'los insumos se reparten entre esos días.';
    else que = rot ? (n ? `siempre los ${n} críticos y el resto se reparte durante la semana.` : 'los insumos se reparten durante la semana.') : (n ? `solo los ${n} críticos.` : 'no hay insumos por contar: marca críticos o activa la rotación.');
    t = `${jaLista(nombres)} cuenta${plural ? 'n' : ''} el inventario ${cuando}: ${que}`;
  }
  $('ja-resumen').textContent = t;
}
function jaVisibles() {
  const on = $('ja-activo').checked;
  $('ja-campos').classList.toggle('ja-apagado', !on);
  $('ja-criticos').closest('.sec').classList.toggle('ja-apagado', !on);
  for (const b of $('ja-frec').querySelectorAll('button')) b.classList.toggle('on', b.dataset.f === jaFrec);
  $('ja-dias-fila').hidden = jaFrec !== 'semanal';
  for (const b of $('ja-dias-fila').querySelectorAll('button')) { const sel = jaDias.has(Number(b.dataset.d)); b.classList.toggle('on', sel); b.setAttribute('aria-pressed', String(sel)); }
  $('ja-n-fila').hidden = jaFrec !== 'cada_n';
  $('ja-rot-fila').hidden = jaFrec === 'semanal' && jaDias.size <= 1;
  $('ja-rot-txt').textContent = jaFrec === 'semanal' ? 'Rotar el resto de los insumos entre esos días' : 'Rotar el resto de los insumos durante la semana';
  const firmas = new Set(ja.sucs.filter((x) => ja.marcadas.has(x.id) && x.cfg).map((x) => jaFirma(x.cfg)));
  $('ja-mixto').hidden = firmas.size < 2;
  jaResumen();
}
function jaPoner(c) {
  $('ja-activo').checked = c.activo; jaFrec = c.frecuencia; $('ja-n').value = c.cada_n; $('ja-rot').checked = c.rotativo;
  jaDias.clear(); for (const d of c.dias && c.dias.length ? c.dias : [c.dia_semana]) jaDias.add(Number(d));
}

/** Cascada «Toda la empresa» → sucursales, cada una con su estado actual; las que no se pueden cambiar salen bloqueadas. */
function jaPintarSucs() {
  const cont = $('ja-sucs'); cont.replaceChildren();
  $('ja-aplica-sec').hidden = ja.sucs.length < 2;
  if (ja.sucs.length < 2) return;
  const nodo = el('div', 'as-arbol');
  const libres = ja.sucs.filter((x) => x.editable);
  const mk = (grupo) => { const x = document.createElement('input'); x.type = 'checkbox'; if (grupo) x.dataset.grupo = '1'; return x; };
  const cbRaiz = mk(true); cbRaiz.disabled = libres.length < ja.sucs.length;
  if (cbRaiz.disabled) cbRaiz.title = 'Solo el dueño puede aplicar a todas las sucursales.';
  const fl = el('span', 'as-flecha', ja.abierto ? '▾' : '▸'); fl.setAttribute('role', 'button');
  const chip = el('span', 'as-chip');
  const raiz = el('div', 'as-fila as-raiz'); raiz.append(fl, cbRaiz, el('span', 'as-nom', 'Toda la empresa'), chip);
  const cuerpo = el('div', 'as-cuerpo'); cuerpo.hidden = !ja.abierto;
  const cajas = new Map();
  for (const x of ja.sucs) {
    const c = mk(false); c.checked = ja.marcadas.has(x.id); c.disabled = !x.editable; cajas.set(x.id, c);
    const f = el('div', 'as-fila as-h' + (x.editable ? '' : ' bloqueada'));
    f.append(el('span', 'as-flecha', ''), c, el('span', 'as-nom', x.nombre));
    const e = el('span', 'as-chip' + (x.cfg && x.cfg.activo ? ' on' : ''), x.editable ? jaTextoCfg(x.cfg) : '🔒');
    if (!x.editable) f.title = 'Solo el dueño o quien administra esa sucursal puede cambiarla.';
    f.append(e); cuerpo.append(f);
    c.addEventListener('change', () => { if (c.checked) ja.marcadas.add(x.id); else ja.marcadas.delete(x.id); sync(); jaMarcasCambio(); });
  }
  const sync = () => {
    const n = ja.marcadas.size, todas = n === ja.sucs.length;
    cbRaiz.checked = todas; cbRaiz.indeterminate = !todas && n > 0;
    chip.textContent = todas ? 'Todas' : n ? `${n} de ${ja.sucs.length}` : 'Ninguna'; chip.className = 'as-chip' + (n ? ' on' : '');
  };
  cbRaiz.addEventListener('change', () => { for (const x of libres) { if (cbRaiz.checked) ja.marcadas.add(x.id); else ja.marcadas.delete(x.id); cajas.get(x.id).checked = cbRaiz.checked; } sync(); jaMarcasCambio(); });
  raiz.addEventListener('click', (ev) => { if (ev.target === cbRaiz) return; ja.abierto = cuerpo.hidden; cuerpo.hidden = !ja.abierto; fl.textContent = ja.abierto ? '▾' : '▸'; });
  nodo.append(raiz, cuerpo); cont.append(nodo); sync();
}

/** Al cambiar las sucursales marcadas: si aún no se ha editado nada, se muestran los ajustes de la primera marcada. */
async function jaMarcasCambio() {
  const primera = ja.sucs.find((x) => ja.marcadas.has(x.id));
  if (primera && primera.id !== ja.sid && jaForm() === ja.baseForm) { await jaCargar(primera.id); return; }
  jaVisibles(); acActualizar();
}

/** Lee la configuración de una sucursal (la primera de la empresa si no se indica) y la muestra; `conservar` mantiene las marcas. */
async function jaCargar(sid, conservar = true) {
  $('ja-error').textContent = '';
  try {
    if (!sid && !jr.sucursales) { try { jr.sucursales = (await pedir(API + 'admin/sucursales.php')).sucursales.filter((x) => x.activa); } catch { jr.sucursales = []; } }
    if (!sid && jr.sucursales[0]) sid = jr.sucursales[0].id;
    ja.d = await pedir(API + 'admin/jornada/ajustes.php' + jrQuery(sid || null));
    ja.sid = ja.d.sucursal_id; ja.sucs = ja.d.sucursales || [];
    if (!conservar || !ja.marcadas.size) ja.marcadas = new Set([ja.sid]);
    for (const id of [...ja.marcadas]) if (!ja.sucs.some((x) => x.id === id && x.editable)) ja.marcadas.delete(id);
    jaPoner(ja.d.cfg);
    const cont = $('ja-criticos'); cont.replaceChildren();
    // Cascada estándar: «Todos los insumos» → categoría → insumo
    const porCat = new Map();
    for (const i of ja.d.insumos) { const c = i.categoria || 'Sin categoría'; if (!porCat.has(c)) porCat.set(c, []); porCat.get(c).push({ id: String(i.id), nombre: i.nombre, marcado: !!i.critico }); }
    cont.append(arbolSel({ raiz: 'Todos los insumos', grupos: [...porCat].map(([c, hijos]) => ({ id: c, nombre: c, hijos })), dato: 'id' }).nodo);
    jaPintarSucs(); jaVisibles();
    ja.baseForm = jaForm(); ja.base = jaSnap(); acActualizar();
  } catch (e) { $('ja-error').textContent = e.message; }
}
const jaBloqueado = () => ja.marcadas.size === 0 || (jaFrec === 'semanal' && jaDias.size === 0);
async function jaGuardar() {
  $('ja-error').textContent = '';
  if (jaBloqueado()) { $('ja-error').textContent = ja.marcadas.size === 0 ? 'Marca al menos una sucursal.' : 'Marca al menos un día de la semana.'; return false; }
  const dias = {}; for (const i of ja.d.insumos) if (i.dia !== null) dias[i.id] = i.dia;
  const varias = ja.sucs.every((x) => x.editable);
  try {
    await enviarJson(API + 'admin/jornada.php', {
      accion: 'cfg_guardar', sucursal_id: ja.sid, sucursal_ids: varias ? [...ja.marcadas] : undefined,
      activo: $('ja-activo').checked, frecuencia: jaFrec, cada_n: Number($('ja-n').value),
      dias_semana: jaOrdenados(jaDias), rotativo: $('ja-rot').checked,
      criticos: jaCriticos().map(Number), dias,
    });
    avisar(ja.marcadas.size > 1 ? `Ajustes guardados en ${ja.marcadas.size} sucursales` : 'Ajustes guardados');
    await jaCargar(ja.sid);
    return true;
  } catch (e) { $('ja-error').textContent = e.message; return false; }
}
PAG['dlg-jornada-ajustes'] = { sucio: () => ja.d !== null && jaSnap() !== ja.base, guardar: jaGuardar, bloqueado: jaBloqueado };
const jaCambio = () => { jaVisibles(); acActualizar(); };
for (const id of ['ja-activo', 'ja-n', 'ja-rot']) $(id).addEventListener('input', jaCambio);
$('ja-criticos').addEventListener('change', jaCambio);
$('ja-frec').addEventListener('click', (ev) => { const b = ev.target.closest('button[data-f]'); if (!b) return; jaFrec = b.dataset.f; jaCambio(); });
$('ja-dias-fila').addEventListener('click', (ev) => { const b = ev.target.closest('button[data-d]'); if (!b) return; const d = Number(b.dataset.d); if (jaDias.has(d)) jaDias.delete(d); else jaDias.add(d); jaCambio(); });
$('btn-jornada-ajustes').addEventListener('click', async () => { abrirPagina(dlgJa, 'btn-jornada-ajustes'); await jaCargar(null, false); });
$('jr-ir-ajustes').addEventListener('click', () => $('btn-jornada-ajustes').click());
$('ja-cerrar').addEventListener('click', () => dlgJa.close());

/* ------------------------------------------------------------------ Registro de actividad (solo lectura) */
const bt = { ultimo: null, listo: false, tab: 'cambios', dia: '' };
const BT_TITULO = { cambios: 'Cambios del sistema', caja: 'Movimientos de caja', agotados: 'Agotados', jornada: 'Apertura y cierre' };
const ROLES_TXT = { admin: 'Administrador', gerente: 'Gerente', caja: 'Caja', mesero: 'Mesero', taquero: 'Cocina' };
const btFechaDe = (r) => new Date(String(r.fecha).replace(' ', 'T'));
const btIso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
/** Encabezado «Hoy · 24 dic» cuando cambia el día (también al pedir «Ver más»). */
function btDia(lista, d) {
  const k = btIso(d); if (k === bt.dia) return; bt.dia = k;
  const hoy = new Date(); const ayer = new Date(); ayer.setDate(hoy.getDate() - 1);
  const corto = d.toLocaleDateString('es-MX', { day: 'numeric', month: 'short' }).replace('.', '');
  lista.append(el('div', 'bt-dia', k === btIso(hoy) ? `Hoy · ${corto}` : k === btIso(ayer) ? `Ayer · ${corto}` : d.toLocaleDateString('es-MX', { weekday: 'short', day: 'numeric', month: 'short' }).replace(/\./g, '')));
}
const btIniciales = (n) => (String(n || 'S').trim().split(/\s+/).slice(0, 2).map((x) => x[0]).join('') || 'S').toUpperCase();
const btClaseAccion = (a) => /elimin|borr|cancel|quit|baja/i.test(a) ? 'el' : /crear|alta|lote|agreg|nuevo|invit/i.test(a) ? 'cr' : /edit|activ|guard|cambi|renombr|principal|clave|permiso/i.test(a) ? 'ed' : 'ot';
function btFilaBase(d, nombre, cuerpo, ultimo, tres, panel = null) {
  const f = el('div', 'bt-r' + (tres ? ' bt-3' : ''));
  f.append(el('span', 'ayuda', d.toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' })), el('span', 'bt-av', btIniciales(nombre)), cuerpo);
  if (ultimo) f.append(ultimo);
  if (!panel) return f;
  // Con detalle: la fila se abre y se cierra (antes/después, qué se afectó…)
  const w = el('div', 'bt-w'); const det = el('div', 'bt-det'); det.hidden = true; det.append(panel);
  const flecha = el('button', 'bt-abre', '▸'); flecha.type = 'button'; flecha.title = 'Ver el detalle'; flecha.setAttribute('aria-label', 'Ver el detalle'); flecha.setAttribute('aria-expanded', 'false');
  cuerpo.prepend(flecha);
  const alterna = () => { det.hidden = !det.hidden; flecha.textContent = det.hidden ? '▸' : '▾'; flecha.setAttribute('aria-expanded', String(!det.hidden)); f.classList.toggle('abierta', !det.hidden); };
  f.classList.add('bt-con-det'); f.addEventListener('click', (ev) => { if (!ev.target.closest('a,select,input')) alterna(); });
  w.append(f, det); return w;
}
const BT_TIPO = { creo: ['Creó', 'cr'], cambio: ['Cambió', 'ed'], elimino: ['Eliminó', 'el'], cancelo: ['Canceló', 'el'], ajuste: ['Ajuste', 'aj'] };
/** Panel de un cambio del sistema: lo afectado en chips y el antes → después de cada campo. */
function btPanelCambio(det) {
  if (!det) return null;
  const p = el('div');
  if (det.n && det.n.length) { const c = el('div', 'bt-chips-n'); for (const n of det.n) c.append(el('span', 'bt-ch', n)); if (det.mas) c.append(el('span', 'bt-ch ayuda', 'y ' + det.mas + ' más')); p.append(c); }
  if (det.c && det.c.length) {
    const t = el('table', 'bt-dt'); const h = el('tr'); for (const x of ['Campo', 'Antes', 'Después']) h.append(el('th', '', x)); t.append(h);
    for (const [campo, antes, despues] of det.c) { const r = el('tr'); r.append(el('td', '', campo), el('td', 'bt-ant', antes), el('td', 'bt-des', despues)); t.append(r); }
    p.append(t);
  }
  return p.childNodes.length ? p : null;
}
/** Panel de las otras pestañas: pares «etiqueta · valor». */
function btPanelPares(pares) {
  if (!pares || !pares.length) return null;
  const t = el('div', 'bt-kv'); for (const [k, v] of pares) t.append(el('span', 'ayuda', k), el('span', '', v));
  return t;
}
function btFila(r) {
  const t = el('span', 'bt-cuerpo');
  t.append(el('b', '', `${r.usuario || 'Sistema'}`), el('span', 'ayuda', ` ${ROLES_TXT[r.rol] || r.rol || '—'}${r.sucursal ? ' · ' + r.sucursal : ''}`), el('br'), document.createTextNode(r.resumen || `${r.accion ? r.accion + ' en ' : ''}${String(r.ruta).replace('/:slug/api/', '')}`));
  if (r.area) t.append(el('br'), el('span', 'ayuda bt-area', r.area));
  const tp = BT_TIPO[r.tipo];
  const etiqueta = tp ? el('span', 'bt-tag ' + tp[1], tp[0]) : r.accion ? el('span', 'bt-tag ' + btClaseAccion(r.accion), r.accion) : null;
  return btFilaBase(btFechaDe(r), r.usuario, t, etiqueta, false, btPanelCambio(r.detalle));
}
const btDinero = (n) => '$' + Number(n).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function btOtraFila(r) {
  const t = el('span', 'bt-cuerpo');
  t.append(el('b', '', r.titulo), el('span', 'ayuda', ' ' + [r.quien, r.sucursal].filter(Boolean).join(' · ')));
  if (r.detalle) t.append(el('br'), el('span', '', r.detalle));
  let monto = null;
  if (bt.tab === 'caja' && r.monto !== undefined) { monto = el('span', 'bt-monto', (r.signo > 0 ? '+ ' : '− ') + btDinero(r.monto)); monto.style.color = r.signo > 0 ? 'var(--text-success, #0a6b4e)' : 'var(--text-danger, #a32d2d)'; }
  return btFilaBase(btFechaDe(r), r.quien, t, monto, bt.tab !== 'caja', btPanelPares(r.det));
}
const BT_COLS = {
  cambios: ['Persona y qué hizo', 'Tipo'], caja: ['Movimiento y motivo', 'Monto'],
  agotados: ['Qué se agotó y quién lo marcó', ''], jornada: ['Apertura o cierre y quién lo hizo', ''],
};
/** Fila de encabezados de columna, alineada con las filas de cada sección. */
function btEncabezado(lista) {
  const [c, u] = BT_COLS[bt.tab];
  const h = el('div', 'bt-hd' + (u ? '' : ' bt-3'));
  h.append(el('span', '', 'Hora'), el('span', ''), el('span', '', c));
  if (u) h.append(el('span', bt.tab === 'caja' ? 'bt-der' : '', u));
  lista.append(h);
}
/** Marca los atajos de fecha activos y muestra «Limpiar filtros» solo si hay algo filtrado. */
function btSync() {
  const d = $('bt-desde').value, h = $('bt-hasta').value, hoy = btIso(new Date());
  for (const b of document.querySelectorAll('#bt-cols [data-rango]')) {
    const ini = new Date(); ini.setDate(ini.getDate() - Number(b.dataset.rango));
    b.classList.toggle('on', d === btIso(ini) && h === (b.dataset.rango === '0' ? hoy : ''));
  }
  const rango = [...document.querySelectorAll('#bt-cols [data-rango]')].some((b) => b.classList.contains('on'));
  $('bt-fechas-btn').classList.toggle('on', (d !== '' || h !== '') && !rango);
  $('bt-fechas').hidden = !($('bt-fechas').dataset.abierto === '1' || ((d !== '' || h !== '') && !rango));
  const alguno = (bt.tab === 'cambios' && ($('bt-usuario').value || $('bt-area').value || $('bt-tipo').value)) || $('bt-sucursal').value || d || h || $('bt-q').value.trim();
  $('bt-limpiar').hidden = !alguno;
}
async function btCargar(mas = false) {
  $('bt-error').textContent = ''; btSync();
  if (bt.tab !== 'cambios') {
    const p = new URLSearchParams({ tipo: bt.tab });
    if ($('bt-sucursal').value) p.set('sucursal', $('bt-sucursal').value);
    if ($('bt-desde').value) p.set('desde', $('bt-desde').value);
    if ($('bt-hasta').value) p.set('hasta', $('bt-hasta').value);
    try {
      const r = await pedir(API + 'admin/registros.php?' + p);
      const lista = $('bt-lista'); lista.replaceChildren(); bt.dia = '';
      if (!r.registros.length) lista.append(el('p', 'ayuda', 'Sin registros con esos filtros.')); else btEncabezado(lista);
      for (const x of r.registros) { btDia(lista, btFechaDe(x)); lista.append(btOtraFila(x)); }
      $('bt-mas').hidden = true;
    } catch (e) { $('bt-error').textContent = e.message; }
    return;
  }
  const p = new URLSearchParams();
  if ($('bt-area').value) p.set('area', $('bt-area').value);
  if ($('bt-tipo').value) p.set('tipo', $('bt-tipo').value);
  if ($('bt-usuario').value) p.set('usuario', $('bt-usuario').value);
  if ($('bt-sucursal').value) p.set('sucursal', $('bt-sucursal').value);
  if ($('bt-desde').value) p.set('desde', $('bt-desde').value);
  if ($('bt-hasta').value) p.set('hasta', $('bt-hasta').value);
  if ($('bt-q').value.trim()) p.set('q', $('bt-q').value.trim());
  if (mas && bt.ultimo) p.set('antes', bt.ultimo);
  try {
    const r = await pedir(API + 'admin/bitacora.php?' + p);
    const lista = $('bt-lista'); if (!mas) { lista.replaceChildren(); bt.dia = ''; }
    if (!r.registros.length && !mas) lista.append(el('p', 'ayuda', 'Sin actividad con esos filtros.')); else if (!mas) btEncabezado(lista);
    for (const x of r.registros) { btDia(lista, btFechaDe(x)); lista.append(btFila(x)); }
    bt.ultimo = r.registros.length ? r.registros[r.registros.length - 1].id : bt.ultimo;
    $('bt-mas').hidden = !r.hay_mas;
  } catch (e) { $('bt-error').textContent = e.message; }
}
async function btIniciar() {
  try {
    const u = await pedir(API + 'admin/bitacora/usuarios.php');
    const sel = $('bt-usuario'); const prev = sel.value; sel.replaceChildren(new Option('Todas las personas', ''));
    for (const x of u.usuarios) sel.append(new Option(`${x.nombre} (${ROLES_TXT[x.rol] || x.rol})`, x.id));
    sel.value = prev;
    try {
      const a = await pedir(API + 'admin/bitacora/areas.php'); const sa = $('bt-area'); const pa = sa.value; sa.replaceChildren(new Option('Todas las áreas', ''));
      for (const x of a.areas) sa.append(new Option(x, x));
      sa.value = pa;
    } catch { /* sin áreas: queda «Todas» */ }
    if (!esGerente && !bt.listo) {
      if (!jr.sucursales) jr.sucursales = (await pedir(API + 'admin/sucursales.php')).sucursales.filter((s) => s.activa);
      if (jr.sucursales.length > 1) { for (const s of jr.sucursales) $('bt-sucursal').append(new Option(s.nombre, s.id)); $('bt-suc-fila').hidden = false; }
      const v = await pedir(API + 'admin/bitacora/verificar.php');
      $('bt-integridad').textContent = v.integra ? `✓ ${v.revisados} registros íntegros` : `Atención: el registro ${v.roto} no coincide con su código`;
      $('bt-integridad').classList.toggle('mal', !v.integra); $('bt-integridad').hidden = false;
    }
    bt.listo = true;
  } catch { /* el filtro queda con "Todas" */ }
  await btCargar();
}
for (const b of document.querySelectorAll('#bt-tabs [data-bt]')) b.addEventListener('click', () => {
  bt.tab = b.dataset.bt;
  for (const x of document.querySelectorAll('#bt-tabs [data-bt]')) x.classList.toggle('sel', x === b);
  $('bt-titulo').textContent = BT_TITULO[bt.tab];
  $('bt-usuario-fila').hidden = $('bt-q-fila').hidden = $('bt-area-fila').hidden = $('bt-tipo-fila').hidden = bt.tab !== 'cambios';
  btCargar();
});
for (const b of document.querySelectorAll('#bt-cols [data-rango]')) b.addEventListener('click', () => {
  if (b.classList.contains('on')) { $('bt-desde').value = $('bt-hasta').value = ''; }
  else { const ini = new Date(); ini.setDate(ini.getDate() - Number(b.dataset.rango)); $('bt-desde').value = btIso(ini); $('bt-hasta').value = b.dataset.rango === '0' ? btIso(new Date()) : ''; }
  $('bt-fechas').dataset.abierto = ''; btCargar();
});
$('bt-fechas-btn').addEventListener('click', () => { const ab = $('bt-fechas').hidden; $('bt-fechas').dataset.abierto = ab ? '1' : ''; $('bt-fechas').hidden = !ab; if (ab) $('bt-desde').focus(); });
$('bt-limpiar').addEventListener('click', () => { for (const id of ['bt-usuario', 'bt-area', 'bt-tipo', 'bt-sucursal', 'bt-desde', 'bt-hasta', 'bt-q']) $(id).value = ''; $('bt-fechas').dataset.abierto = ''; btCargar(); });
for (const id of ['bt-usuario', 'bt-area', 'bt-tipo', 'bt-sucursal', 'bt-desde', 'bt-hasta']) $(id).addEventListener('change', () => btCargar());
$('bt-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') btCargar(); });
$('bt-mas').addEventListener('click', () => btCargar(true));
$('btn-bitacora').addEventListener('click', async () => { abrirPagina(dlgBt, 'btn-bitacora'); await btIniciar(); });
/** Atajo desde Usuarios: abre el registro ya filtrado por esa persona. */
async function verActividadDe(u) {
  dlgUsuarios.close();
  abrirPagina(dlgBt, 'btn-bitacora');
  ['bt-sucursal', 'bt-desde', 'bt-hasta', 'bt-q'].forEach((id) => { $(id).value = ''; });
  $('bt-usuario').value = '';
  await btIniciar();
  const sel = $('bt-usuario');
  if (![...sel.options].some((o) => o.value === String(u.id))) sel.append(new Option(`${u.nombre} (${ROLES_TXT[u.rol] || u.rol})`, u.id));
  sel.value = String(u.id);
  await btCargar();
}
/** El botón del menú solo se muestra a quien puede ver el registro (administrador; gerente solo con permiso delegado). */
$('btn-bitacora').hidden = true;
pedir(API + 'admin/bitacora/usuarios.php').then(() => { $('btn-bitacora').hidden = false; }).catch(() => { /* sin permiso: queda oculto */ });
$('bt-cerrar').addEventListener('click', () => dlgBt.close());
