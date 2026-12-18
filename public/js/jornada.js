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
const ja = { d: null, base: '', sid: null };
const jaSnap = () => JSON.stringify({ a: $('ja-activo').checked, f: $('ja-frecuencia').value, n: $('ja-n').value, d: $('ja-dia').value, r: $('ja-rot').checked, c: [...document.querySelectorAll('#ja-criticos input[data-id]')].filter((x) => x.checked).map((x) => x.dataset.id).sort() });
function jaVisibles() {
  const f = $('ja-frecuencia').value;
  $('ja-n-fila').hidden = f !== 'cada_n'; $('ja-dia-fila').hidden = f !== 'semanal'; $('ja-rot-fila').hidden = f === 'semanal';
  $('ja-campos').style.opacity = $('ja-activo').checked ? '' : '.5';
}
async function jaCargar() {
  $('ja-error').textContent = '';
  jr.sucursales = jr.sucursales || null;
  const sid = await jrSucursales($('ja-sucursal'), $('ja-suc-fila'));
  ja.sid = sid;
  try {
    ja.d = await pedir(API + 'admin/jornada/ajustes.php' + jrQuery(sid));
    const c = ja.d.cfg;
    $('ja-activo').checked = c.activo; $('ja-frecuencia').value = c.frecuencia; $('ja-n').value = c.cada_n; $('ja-dia').value = c.dia_semana; $('ja-rot').checked = c.rotativo;
    const cont = $('ja-criticos'); cont.replaceChildren();
    // Cascada estándar: «Todos los insumos» → categoría → insumo
    const porCat = new Map();
    for (const i of ja.d.insumos) { const c = i.categoria || 'Sin categoría'; if (!porCat.has(c)) porCat.set(c, []); porCat.get(c).push({ id: String(i.id), nombre: i.nombre, marcado: !!i.critico }); }
    cont.append(arbolSel({ raiz: 'Todos los insumos', grupos: [...porCat].map(([c, hijos]) => ({ id: c, nombre: c, hijos })), dato: 'id' }).nodo);
    cont.addEventListener('change', acActualizar);
    jaVisibles(); ja.base = jaSnap(); acActualizar();
  } catch (e) { $('ja-error').textContent = e.message; }
}
async function jaGuardar() {
  $('ja-error').textContent = '';
  const dias = {}; for (const i of ja.d.insumos) if (i.dia !== null) dias[i.id] = i.dia;
  try {
    await enviarJson(API + 'admin/jornada.php', {
      accion: 'cfg_guardar', sucursal_id: ja.sid, activo: $('ja-activo').checked, frecuencia: $('ja-frecuencia').value, cada_n: Number($('ja-n').value),
      dia_semana: Number($('ja-dia').value), rotativo: $('ja-rot').checked,
      criticos: [...document.querySelectorAll('#ja-criticos input[data-id]')].filter((x) => x.checked).map((x) => Number(x.dataset.id)), dias,
    });
    avisar('Ajustes guardados');
    ja.base = jaSnap(); acActualizar();
    return true;
  } catch (e) { $('ja-error').textContent = e.message; return false; }
}
PAG['dlg-jornada-ajustes'] = { sucio: () => ja.d !== null && jaSnap() !== ja.base, guardar: jaGuardar };
for (const id of ['ja-activo', 'ja-frecuencia', 'ja-n', 'ja-dia', 'ja-rot']) $(id).addEventListener('input', () => { jaVisibles(); acActualizar(); });
$('ja-sucursal').addEventListener('change', async () => { if (acSucio()) { const r = await decidirCambios('Tienes cambios sin guardar en esta sucursal.'); if (r === null) { $('ja-sucursal').value = ja.sid; return; } if (r === 'guardar' && !(await jaGuardar())) { $('ja-sucursal').value = ja.sid; return; } } jaCargar(); });
$('btn-jornada-ajustes').addEventListener('click', async () => { abrirPagina(dlgJa, 'btn-jornada-ajustes'); await jaCargar(); });
$('jr-ir-ajustes').addEventListener('click', () => $('btn-jornada-ajustes').click());
$('ja-cerrar').addEventListener('click', () => dlgJa.close());

/* ------------------------------------------------------------------ Registro de actividad (solo lectura) */
const bt = { ultimo: null, listo: false, tab: 'cambios' };
const BT_AYUDA = { cambios: 'Todo lo que hacen las personas en el sistema. Los registros no se pueden editar ni borrar.', caja: 'Dinero que entra y sale de la caja: gastos, retiros, entregas y devoluciones, con quién lo hizo.', agotados: 'Lo que se agotó, quién lo marcó y qué se acabó.', jornada: 'Cuándo y quién abrió y cerró cada sucursal, y qué diferencias hubo en el conteo.' };
const ROLES_TXT = { admin: 'Administrador', gerente: 'Gerente', caja: 'Caja', mesero: 'Mesero', taquero: 'Cocina' };
function btFila(r) {
  const f = el('div', 'jr-bt');
  f.append(el('span', 'ayuda', new Date(String(r.fecha).replace(' ', 'T')).toLocaleString('es-MX', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })));
  const t = el('span', '');
  t.append(el('b', '', `${r.usuario || 'Sistema'}`), el('span', 'ayuda', ` (${ROLES_TXT[r.rol] || r.rol || '—'}${r.sucursal ? ' · ' + r.sucursal : ''}) `), document.createTextNode(r.resumen || `${r.accion ? r.accion + ' en ' : ''}${String(r.ruta).replace('/:slug/api/', '')}`));
  f.append(t);
  return f;
}
function btOtraFila(r) {
  const f = el('div', 'jr-bt');
  f.append(el('span', 'ayuda', new Date(String(r.fecha).replace(' ', 'T')).toLocaleString('es-MX', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })));
  const t = el('span', ''); const tit = el('b', '', r.titulo); if (r.signo) tit.style.color = r.signo > 0 ? 'var(--text-success, #0a6b4e)' : 'var(--text-danger, #a32d2d)';
  t.append(tit, el('span', 'ayuda', ' · ' + [r.quien, r.sucursal].filter(Boolean).join(' · ')));
  if (r.detalle) t.append(el('br'), el('span', '', r.detalle));
  f.append(t); return f;
}
async function btCargar(mas = false) {
  $('bt-error').textContent = '';
  if (bt.tab !== 'cambios') {
    const p = new URLSearchParams({ tipo: bt.tab });
    if ($('bt-sucursal').value) p.set('sucursal', $('bt-sucursal').value);
    if ($('bt-desde').value) p.set('desde', $('bt-desde').value);
    if ($('bt-hasta').value) p.set('hasta', $('bt-hasta').value);
    try {
      const r = await pedir(API + 'admin/registros.php?' + p);
      const lista = $('bt-lista'); lista.replaceChildren();
      if (!r.registros.length) lista.append(el('p', 'ayuda', 'Sin registros con esos filtros.'));
      for (const x of r.registros) lista.append(btOtraFila(x));
      $('bt-mas').hidden = true;
    } catch (e) { $('bt-error').textContent = e.message; }
    return;
  }
  const p = new URLSearchParams();
  if ($('bt-usuario').value) p.set('usuario', $('bt-usuario').value);
  if ($('bt-sucursal').value) p.set('sucursal', $('bt-sucursal').value);
  if ($('bt-desde').value) p.set('desde', $('bt-desde').value);
  if ($('bt-hasta').value) p.set('hasta', $('bt-hasta').value);
  if ($('bt-q').value.trim()) p.set('q', $('bt-q').value.trim());
  if (mas && bt.ultimo) p.set('antes', bt.ultimo);
  try {
    const r = await pedir(API + 'admin/bitacora.php?' + p);
    const lista = $('bt-lista'); if (!mas) lista.replaceChildren();
    if (!r.registros.length && !mas) lista.append(el('p', 'ayuda', 'Sin actividad con esos filtros.'));
    for (const x of r.registros) lista.append(btFila(x));
    bt.ultimo = r.registros.length ? r.registros[r.registros.length - 1].id : bt.ultimo;
    $('bt-mas').hidden = !r.hay_mas;
  } catch (e) { $('bt-error').textContent = e.message; }
}
async function btIniciar() {
  try {
    const u = await pedir(API + 'admin/bitacora/usuarios.php');
    const sel = $('bt-usuario'); const prev = sel.value; sel.replaceChildren(new Option('Todas', ''));
    for (const x of u.usuarios) sel.append(new Option(`${x.nombre} (${ROLES_TXT[x.rol] || x.rol})`, x.id));
    sel.value = prev;
    if (!esGerente && !bt.listo) {
      if (!jr.sucursales) jr.sucursales = (await pedir(API + 'admin/sucursales.php')).sucursales.filter((s) => s.activa);
      if (jr.sucursales.length > 1) { for (const s of jr.sucursales) $('bt-sucursal').append(new Option(s.nombre, s.id)); $('bt-suc-fila').hidden = false; }
      const v = await pedir(API + 'admin/bitacora/verificar.php');
      $('bt-integridad').textContent = v.integra ? `Verificado: ${v.revisados} registros íntegros.` : `Atención: el registro ${v.roto} no coincide con su código.`;
      $('bt-integridad').style.color = v.integra ? '' : 'var(--peligro, #b00020)';
    }
    bt.listo = true;
  } catch { /* el filtro queda con "Todas" */ }
  await btCargar();
}
for (const b of document.querySelectorAll('#bt-tabs [data-bt]')) b.addEventListener('click', () => {
  bt.tab = b.dataset.bt;
  for (const x of document.querySelectorAll('#bt-tabs [data-bt]')) x.classList.toggle('activo', x === b);
  $('bt-usuario-fila').hidden = $('bt-q-fila').hidden = bt.tab !== 'cambios';
  $('bt-ayuda').firstChild.textContent = BT_AYUDA[bt.tab] + ' ';
  btCargar();
});
for (const id of ['bt-usuario', 'bt-sucursal', 'bt-desde', 'bt-hasta']) $(id).addEventListener('change', () => btCargar());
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
