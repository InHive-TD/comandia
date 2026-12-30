/* Recetas (inventario nivel completo): ingredientes por porción de platillos, preparados y modificadores; ajustes del descuento; carga por Excel. Se carga después de admin.js. */
const dlgRecetas = $('dlg-recetas');
const dlgRecetaEd = $('dlg-receta-editor');
const rc = { datos: null, tab: 'platillos', q: '', abiertas: new Set(), editando: null, suc: 0, base: null };
const RC_FAMILIAS = [['mg', 'g', 'kg', 'oz', 'lb'], ['ml', 'cl', 'l', 'cdta', 'cda', 'taza'], ['pza', 'docena']];
const rcFamilia = (u) => RC_FAMILIAS.find((f) => f.includes(u)) || [u];
const RC_TXT = UNIDAD_TXT;
const rcSin = (t) => String(t).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

async function iniciarRecetas() {
  try {
    const e = await pedir(API + 'admin/inventario/estado.php');
    $('btn-menu-ajustes').hidden = esGerente;
    $('btn-recetas').hidden = !(e.activo && e.recetas_on) || esGerente; $('btn-recetas-excel').hidden = $('btn-recetas').hidden; $('btn-ex-recetas').hidden = $('btn-recetas').hidden;   // atajos dentro de Platillos y Modificadores
  } catch { $('btn-recetas').hidden = true; $('btn-recetas-excel').hidden = true; $('btn-ex-recetas').hidden = true; }
}
const rcInsumo = (id) => rc.datos.insumos.find((i) => i.id === id);
const rcMoneda = (n) => dinero.format(n);
/** Unidades que se pueden escribir para un insumo: todas las que se convierten a la suya (su familia, equivalencias propias y, con peso de pieza o densidad, las otras familias). */
function rcUnidades(i) {
  if (!i) return ['g'];
  const cand = [...rcFamilia(i.unidad), ...RC_FAMILIAS.flat(), ...Object.keys(i.equiv || {}), i.unidad];
  return [...new Set(cand)].filter((u) => Number.isFinite(convInsumo(1, u, i.unidad, i)));
}
/** ¿Faltan puentes (peso de una pieza o densidad) que abrirían más unidades para este insumo? */
function rcFaltanPuentes(i) {
  const fam = i && U_FAMILIA[i.unidad]; if (!fam) return false;
  const tienePieza = i.pieza_gramos > 0, tieneDens = i.densidad > 0;
  return !(tienePieza && tieneDens);
}
/** Cantidad escrita en `u` pasada a la unidad del insumo. */
function rcAUnidadInsumo(valor, u, i) {
  if (!u || u === i.unidad) return valor;
  const r = convInsumo(valor, u, i.unidad, i);
  return Number.isFinite(r) ? r : valor;
}
/** Cómo mostrar una línea guardada sin unidad propia: 0.04 kg → 40 g. */
function rcMostrar(cantidad, unidadInsumo) {
  if ((unidadInsumo === 'kg' || unidadInsumo === 'l' || unidadInsumo === 'lb') && cantidad < 1) {
    const chica = unidadInsumo === 'kg' ? 'g' : unidadInsumo === 'l' ? 'ml' : 'oz';
    return { v: Math.round(((cantidad * U_FACTOR[unidadInsumo]) / U_FACTOR[chica]) * 1000) / 1000, u: chica };
  }
  return { v: cantidad, u: unidadInsumo };
}
/** Costo de una lista de líneas {insumo_id, cantidad, unidad, merma[, modo]}; las preparaciones cuestan lo que sus ingredientes entre su rendimiento. */
function rcCosto(lineas, nivel = 0) {
  let t = 0;
  for (const l of lineas) {
    const i = rcInsumo(l.insumo_id); if (!i || !(l.cantidad > 0)) continue;
    let q = rcAUnidadInsumo(l.cantidad, l.unidad || i.unidad, i);
    if (l.merma > 0 && l.merma < 95) q /= 1 - l.merma / 100;
    const unit = i.preparacion && i.rendimiento > 0 && i.lineas.length && nivel < 5 ? rcCosto(i.lineas, nivel + 1) / i.rendimiento : i.costo;
    t += q * unit * (l.modo === 'resta' ? -1 : 1);
  }
  return t;
}
const rcCosteable = (x) => x.lineas.length > 0;

async function rcCargar() { rc.datos = await pedir(API + 'admin/recetas.php'); rcCfgPintar(); }
/** Igual que rcCargar, pero si Recetas no está incluido en esta empresa (lo habilita la plataforma) no es un error: se esconde su sección y el resto de Ajustes sigue funcionando. Devuelve si hay recetas. */
async function rcCargarSeguro() {
  const sec = $('rc-activo-sec');
  try { await rcCargar(); if (sec) sec.hidden = false; return true; }
  catch (e) {
    if (e && e.codigo === 'modulo_apagado') { rc.datos = null; rc.base = null; if (sec) sec.hidden = true; return false; }
    throw e;
  }
}
$('btn-recetas').addEventListener('click', () => $('btn-inv-recetas').click());   // atajo: misma pantalla que Inventario → Recetas
$('btn-inv-recetas').addEventListener('click', async () => {
  $('rc-error').textContent = '';
  try { await rcCargar(); } catch (err) { avisar(err.message, true); return; }
  rc.q = ''; $('rc-buscar').value = ''; rc.suc = 0; rc.sel = null; rc.f = 'todos';
  rcPintar();
  abrirPagina(dlgRecetas, 'btn-inv-recetas');
});
$('rc-cerrar').addEventListener('click', () => dlgRecetas.close());
for (const [id, tab] of [['rc-tab-platillos', 'platillos'], ['rc-tab-preps', 'preps'], ['rc-tab-extras', 'extras']]) {
  $(id).addEventListener('click', () => rcIrA(() => { if (rc.tab !== tab) { rc.tab = tab; rc.sel = null; rc.f = 'todos'; if (rcUI.montado) rcEditorVacio(); } rcPintar(); }));
}
$('rc-sucursal').addEventListener('change', () => rcIrA(() => { rc.suc = Number($('rc-sucursal').value) || 0; rc.sel = null; rcEditorVacio(); rcPintar(); }));

/* ---- Ajustes (con el «Guardar» fijo de la página) ---- */
const rcCfgSnap = () => JSON.stringify([$('rc-activo').checked, $('rc-cuando').value, $('rc-sinstock').value, $('rc-oblig').checked, Number($('rc-dias').value) || 3]);
function rcCfgPintar() {
  const c = rc.datos.cfg;
  $('rc-activo').checked = c.activo;
  $('rc-cuando').value = c.cuando; $('rc-sinstock').value = c.sin_stock; $('rc-oblig').checked = c.obligatorias; $('rc-dias').value = c.dias_aviso;
  const sin = rc.datos.platillos.filter((p) => !p.lineas.length && !Object.keys(p.por_sucursal).length).length;
  const av = $('rc-aviso-sin'); av.hidden = false; av.disabled = !sin; av.classList.toggle('ok', !sin);
  av.textContent = sin ? `⚠ ${sin} platillo${sin === 1 ? '' : 's'} sin receta · Ver` : '✓ Todos con receta';
  av.title = sin ? `${c.obligatorias ? 'Con recetas obligatorias hay que completarlos' : 'No descontarán inventario hasta que tengan receta'}. Abre Recetas con solo esos platillos.` : '';
  if (c.cuando !== 'apagado') rc.ultCuando = c.cuando;
  rcDepPintar();
  rcDescPintar();
  rc.base = rcCfgSnap();
}
/** Lo que depende de Recetas queda visible pero deshabilitado (con aviso al pasar el cursor) mientras Recetas esté apagado. */
function rcDepPintar() {
  const on = $('rc-activo').checked;
  const bloqueables = ['rc-desc-on', 'rc-oblig', 'rc-dias', 'rc-dias-menos', 'rc-dias-mas', 'rc-cuando', 'rc-sinstock'];
  for (const id of bloqueables) $(id).disabled = !on;
  for (const b of document.querySelectorAll('#rc-cuando-seg button, #rc-sinstock-seg button')) b.disabled = !on;
  $('rc-dep').classList.toggle('ja-apagado', !on); $('rc-dias-fila').classList.toggle('ja-apagado', !on);
  $('rc-dep').title = on ? '' : 'Requiere activar Recetas'; $('rc-dias-fila').title = on ? '' : 'Requiere activar Recetas';
  $('rc-aviso-off').hidden = on;
}
/** Refleja en la tarjeta de descuento lo elegido (el interruptor equivale a «No descontar» y se recuerda la última opción). */
function rcDescPintar() {
  const v = $('rc-cuando').value, on = v !== 'apagado';
  if (on) rc.ultCuando = v;
  $('rc-desc-on').checked = on;
  $('rc-desc-cuerpo').classList.toggle('ja-apagado', !on);
  for (const b of $('rc-cuando-seg').querySelectorAll('button')) b.classList.toggle('on', on && b.dataset.v === v);
  for (const b of $('rc-sinstock-seg').querySelectorAll('button')) b.classList.toggle('on', b.dataset.v === $('rc-sinstock').value);
  const cuando = { enviar: 'en cuanto se envía el pedido a cocina', listo: 'cuando cocina marca el platillo como listo', cobrar: 'al cobrar el pedido' }[v];
  $('rc-desc-frase').textContent = !on ? 'No se descuenta inventario: las recetas solo sirven para calcular costos.'
    : `Se descuenta ${cuando}. ` + ($('rc-sinstock').value === 'permitir' ? 'Si falta, la venta sigue y la existencia puede quedar en negativo.' : 'Si falta algún insumo, no se deja levantar el pedido.')
    + ($('rc-oblig').checked ? ' Todos los platillos necesitan receta.' : ' Los platillos sin receta no descuentan nada.');
}
const rcPonerSelect = (id, v) => { const x = $(id); if (x.value === v) return; x.value = v; x.dispatchEvent(new Event('change', { bubbles: true })); };
$('rc-desc-on').addEventListener('change', () => rcPonerSelect('rc-cuando', $('rc-desc-on').checked ? (rc.ultCuando || 'cobrar') : 'apagado'));
$('rc-cuando-seg').addEventListener('click', (ev) => { const b = ev.target.closest('button[data-v]'); if (b && !b.disabled) rcPonerSelect('rc-cuando', b.dataset.v); });
$('rc-sinstock-seg').addEventListener('click', (ev) => { const b = ev.target.closest('button[data-v]'); if (b && !b.disabled) rcPonerSelect('rc-sinstock', b.dataset.v); });
for (const [id, paso] of [['rc-dias-menos', -1], ['rc-dias-mas', 1]]) $(id).addEventListener('click', () => {
  const n = Math.min(60, Math.max(1, (Number($('rc-dias').value) || 3) + paso));
  $('rc-dias').value = n; $('rc-dias').dispatchEvent(new Event('input', { bubbles: true }));
});
for (const id of ['rc-cuando', 'rc-sinstock', 'rc-oblig']) $(id).addEventListener('change', rcDescPintar);
/** Abre Recetas ya filtrada en «Sin receta» (con aviso si hay cambios sin guardar aquí). */
$('rc-aviso-sin').addEventListener('click', async () => {
  if (PAG['dlg-inv-ajustes'].sucio()) {
    const r = await decidirCambios('Tienes cambios sin guardar en estos ajustes.');
    if (r === null) return;
    if (r === 'guardar' && !(await PAG['dlg-inv-ajustes'].guardar())) return;
  }
  try { await rcCargar(); } catch (err) { avisar(err.message, true); return; }
  rc.q = ''; $('rc-buscar').value = ''; rc.suc = 0; rc.sel = null; rc.tab = 'platillos'; rc.f = 'sin';
  if (rcUI.montado) rcEditorVacio();
  rcPintar();
  abrirPagina(dlgRecetas, 'btn-inv-recetas');
});
$('ia-ir-caducar').addEventListener('click', async () => {
  if (PAG['dlg-inv-ajustes'].sucio()) {
    const r = await decidirCambios('Tienes cambios sin guardar en estos ajustes.');
    if (r === null) return;
    if (r === 'guardar' && !(await PAG['dlg-inv-ajustes'].guardar())) return;
  }
  await abrirInventario('existencias'); inv.tab = 'caducidad'; if (inv.datos) pintarInventario();
});
$('rc-activo').addEventListener('change', () => { rcDepPintar(); acActualizar(); });
for (const id of ['rc-cuando', 'rc-sinstock', 'rc-oblig', 'rc-dias']) { $(id).addEventListener('input', () => acActualizar()); $(id).addEventListener('change', () => acActualizar()); }
PAG['dlg-recetas'] = { inline: true, sucio: () => rcSucio(), guardar: () => rcGuardarReceta(), avisar: (s) => { if (rcUI.cab) rcUI.cab.marcar(s); } };

/* ---- Menú · Ajustes e Inventario · Ajustes: encender/apagar módulos y reglas del inventario (un solo «Guardar» fijo) ---- */
const MA = [['ma-horarios', 'horarios']];
const ia = { env: false, ok: false };
const maSucio = () => iaCocinaSucio() || (!esGerente && rc.base !== null && (rcCfgSnap() !== rc.base)) || (ia.ok && $('ia-envases').checked !== ia.env) || (typeof modSucio === 'function' && modSucio(MA));
/** Lo que se ve en el menú depende de qué módulos estén encendidos: se vuelve a calcular al guardar y al entrar. */
async function modulosRefrescar() {
  if (typeof iniciarInventario === 'function') await iniciarInventario();
  await iniciarRecetas();
  if (typeof modulosCargar === 'function') await modulosCargar();
}
async function maGuardar() {
  $('ma-error').textContent = ''; $('ia-error').textContent = '';
  const err = (m) => { $('ma-error').textContent = m; $('ia-error').textContent = m; };
  try {
    if (!esGerente && rc.datos && rcCfgSnap() !== rc.base) {
      if (rc.datos.cfg.activo && !$('rc-activo').checked && !(await confirmar('¿Apagar Recetas? Se detiene el descuento automático de inventario, el frenar la venta sin existencias, las recetas obligatorias, el costo por platillo y el aviso de qué platillos usar primero. Tus recetas se conservan y Recetas desaparece del menú hasta que lo vuelvas a encender.'))) return false;
      await enviarJson(API + 'admin/recetas.php', { accion: 'config', activo: $('rc-activo').checked, cuando: $('rc-cuando').value, sin_stock: $('rc-sinstock').value, obligatorias: $('rc-oblig').checked, dias_aviso: Number($('rc-dias').value) || 3 });
    }
    if (ia.ok && $('ia-envases').checked !== ia.env) { await enviarJson(API + 'admin/inventario.php', { accion: 'envases_guardar', activo: $('ia-envases').checked }); ia.env = $('ia-envases').checked; if (typeof inv !== 'undefined') inv.datos = null; }
    if (modSucio(MA) && !(await modGuardar(MA, 'ma-error'))) return false;
    if (!(await iaCocinaGuardar())) return false;
    avisar('Ajustes guardados');
    await rcCargarSeguro();
    await modulosRefrescar();
    return true;
  } catch (e) { err(e.message); return false; }
}
PAG['dlg-menu-ajustes'] = { sucio: maSucio, guardar: maGuardar };
PAG['dlg-inv-ajustes'] = { sucio: maSucio, guardar: maGuardar };
async function abrirAjustesMod(dlg, idBoton) {
  try {
    if (!esGerente || dlg.id !== 'dlg-inv-ajustes') await rcCargarSeguro();
  } catch (e) { avisar(e.message, true); return; }
  if (dlg.id === 'dlg-inv-ajustes') { await iaCocinaCargar(); if (esGerente) { $('rc-aviso-off').hidden = true; $('rc-vista-ajustes').hidden = true; } else $('rc-vista-ajustes').hidden = false; }
  if (typeof modulosCargar === 'function') { await modulosCargar(); modPintar(MA); }
  if (dlg.id === 'dlg-inv-ajustes') {
    ia.ok = false; $('ia-env-caja').hidden = true;
    {
      const es = rc.datos && rc.datos.envases_estado;
      if (es) { const ch = $('ia-envases'); ch.checked = !!es.empresa; ch.disabled = es.global === false; $('ia-env-caja').title = es.global === false ? 'La plataforma desactivó esta función para todas las empresas.' : ''; ia.env = ch.checked; ia.ok = true; $('ia-env-caja').hidden = false; }
    }
  }
  abrirPagina(dlg, idBoton);
}
$('ma-horarios').addEventListener('change', () => acActualizar());
$('ia-envases').addEventListener('change', () => acActualizar());
$('btn-menu-ajustes').addEventListener('click', () => abrirAjustesMod($('dlg-menu-ajustes'), 'btn-menu-ajustes'));
$('btn-inv-ajustes').addEventListener('click', () => abrirAjustesMod($('dlg-inv-ajustes'), 'btn-inv-ajustes'));
$('ma-cerrar').addEventListener('click', () => $('dlg-menu-ajustes').close());
/* ---- Inventario · Ajustes · Cocina: interruptor + quién puede preparar y quién puede pedir resurtido ---- */
const iaC = { d: null, base: '', activo: false, mermas: false, exigir: true, sel: { produccion_registrar: new Set(), resurtido_pedir: new Set(), agotados_indicar: new Set(), mermas_registrar: new Set() }, roles: { produccion_registrar: new Set(), resurtido_pedir: new Set(), agotados_indicar: new Set(), mermas_registrar: new Set() } };
const iaCSnap = () => JSON.stringify([iaC.activo, iaC.mermas, iaC.exigir, ...Object.keys(iaC.sel).map((k) => [...iaC.sel[k]].sort()), ...Object.keys(iaC.roles).map((k) => [...iaC.roles[k]].sort())]);
function iaCocinaSucio() { return !!iaC.d && iaCSnap() !== iaC.base; }
async function iaCocinaGuardar() {
  if (!iaCocinaSucio()) return true;
  const cuerpo = { asignaciones: Object.fromEntries(Object.keys(iaC.sel).map((k) => [k, [...iaC.sel[k]]])) };
  if (iaC.d.puede_activar) { cuerpo.activo = iaC.activo; cuerpo.mermas = iaC.mermas; cuerpo.exigir_agotados = iaC.exigir; cuerpo.asignaciones_roles = Object.fromEntries(Object.keys(iaC.roles).map((k) => [k, [...iaC.roles[k]]])); }
  await enviarJson(API + 'admin/resurtido/equipo.php', cuerpo);
  iaC.base = iaCSnap();
  if (typeof iniciarCocinaMenu === 'function') iniciarCocinaMenu();
  if (typeof iniciarInventario === 'function') iniciarInventario();
  return true;
}
async function iaCocinaCargar() {
  const caja = $('ia-cocina'); caja.hidden = true; iaC.d = null; $('ia-mermas').hidden = true;
  try {
    const d = await pedir(API + 'admin/resurtido/equipo.php');
    if (!d.interruptor_global) return;
    iaC.d = d; iaC.activo = d.activo; iaC.mermas = !!d.mermas; iaC.exigir = d.exigir_agotados !== false;
    for (const k of Object.keys(iaC.sel)) { iaC.sel[k] = new Set(d.asignados[k] || []); iaC.roles[k] = new Set((d.asignados_roles || {})[k] || []); }
    iaC.base = iaCSnap();
    iaCocinaPintar();
  } catch { /* sin acceso: la sección no se muestra */ }
}
/** Desplegable «quién puede…»: por puesto (incluye a quien entre después) y personas en específico, con «Seleccionar todo». st = { sel: {clave: Set de ids}, roles: {clave: Set de puestos} } */
function selPermiso(d, st, clave, titulo, ayuda) {
  const det = document.createElement('details'); det.className = 'ia-sel'; det.open = true;
  const sm = document.createElement('summary');
  const resumen = () => {
    const pr = d.roles.filter((r) => st.roles[clave].has(r.id)).map((r) => r.nombre);
    const n = d.usuarios.filter((x) => st.sel[clave].has(x.id) && !st.roles[clave].has(x.rol_id)).length;
    const partes = [...pr, ...(n ? [n + (n === 1 ? ' persona' : ' personas')] : [])];
    sm.replaceChildren(document.createTextNode(titulo + ' · ' + (partes.length ? partes.join(', ') : 'nadie')));
    const t = document.createElement('span'); t.className = 'tip'; t.tabIndex = 0; t.textContent = 'i'; t.dataset.tip = ayuda; sm.append(' ', t);
  };
  // Cascada estándar: «Todos los roles» → puesto → personas. Marcar un puesto incluye a quien entre después.
  const grupos = d.roles.map((r) => ({
    id: r.id, nombre: r.nombre, propio: true, marcado: st.roles[clave].has(r.id), disabled: !d.puede_activar,
    razon: 'Solo el administrador de la empresa asigna por puesto.',
    hijos: d.usuarios.filter((u) => u.rol_id === r.id).map((u) => ({ id: u.id, nombre: u.nombre, nota: u.sucursal || '', marcado: st.sel[clave].has(u.id) })),
  }));
  const a = arbolSel({
    raiz: 'Todos los roles', grupos,
    alCambiar: () => {
      st.roles[clave] = new Set(grupos.filter((g) => g.marcado).map((g) => g.id));
      st.sel[clave] = new Set(grupos.flatMap((g) => g.hijos.filter((h) => h.marcado).map((h) => h.id)));
      resumen(); acActualizar();
    },
  });
  const lista = document.createElement('div'); lista.className = 'ia-sel-lista as-lista'; lista.append(a.nodo);
  if (!d.usuarios.length) { const v = document.createElement('p'); v.className = 'ayuda'; v.textContent = 'Aún no hay personal de cocina, caja o mesero en esta sucursal.'; lista.append(v); }
  resumen(); det.append(sm, lista); return det;
}
function iaCocinaPintar() {
  const caja = $('ia-cocina'); const d = iaC.d; caja.replaceChildren(); caja.hidden = false;
  const sec = document.createElement('section'); sec.className = 'sec';
  const cab = document.createElement('div'); cab.className = 'sec-cab';
  const bloqueT = document.createElement('div'); bloqueT.className = 'sec-tit';
  const h = document.createElement('h3'); h.append('Preparar y resurtir desde Cocina ');
  const tip = document.createElement('span'); tip.className = 'tip'; tip.tabIndex = 0; tip.textContent = 'i';
  tip.dataset.tip = 'Apagado por defecto. Encendido, en Cocina aparecen «Preparar» (registrar lo que se preparó) y «Resurtir» (avisar qué se está acabando) para las personas que elijas abajo. Los avisos llegan a Proveedores y compras → Por comprar.' + (d.puede_activar ? '' : ' Solo el administrador de la empresa lo enciende.');
  h.append(tip);
  const sub = document.createElement('p'); sub.className = 'sec-sub'; sub.textContent = 'Que cocina registre lo preparado y avise qué se acaba.';
  bloqueT.append(h, sub);
  const interr = document.createElement('label'); interr.className = 'switch sec-switch'; interr.title = 'Preparar y resurtir desde Cocina';
  const ck = document.createElement('input'); ck.type = 'checkbox'; ck.checked = iaC.activo; ck.disabled = !d.puede_activar; ck.setAttribute('aria-label', 'Preparar y resurtir desde Cocina');
  const sl = document.createElement('span'); sl.className = 'slider'; interr.append(ck, sl);
  cab.append(bloqueT, interr);
  const cuerpo = document.createElement('div'); cuerpo.className = 'sec-cuerpo';
  const bloque = (clave, titulo, ayuda) => selPermiso(d, iaC, clave, titulo, ayuda);
  cuerpo.append(
    bloque('produccion_registrar', 'Quién puede preparar', 'Pueden registrar desde Cocina cuánto salió de cada preparado. No ven costos ni editan recetas. El administrador y el gerente siempre pueden.'),
    bloque('resurtido_pedir', 'Quién puede pedir resurtido', 'Pueden avisar desde Cocina qué insumos están por acabarse. No ven costos ni proveedores. El administrador y el gerente siempre pueden.'),
    bloque('agotados_indicar', 'Quién gestiona agotados', 'Ven los agotados del día en Cocina, pueden marcarlos e indicar qué insumo se acabó (llega a Resurtir y a Por comprar). El administrador y el gerente siempre pueden.'),
  );
  // Exigir indicar qué se acabó antes de cerrar la sucursal (encendido por defecto; solo el administrador)
  const exi = document.createElement('label'); exi.className = 'switch';
  const ce = document.createElement('input'); ce.type = 'checkbox'; ce.checked = iaC.exigir; ce.disabled = !d.puede_activar;
  const se = document.createElement('span'); se.className = 'slider';
  const te = document.createElement('span'); te.append('Exigir indicar qué se acabó para cerrar la sucursal ');
  const tipE = document.createElement('span'); tipE.className = 'tip'; tipE.tabIndex = 0; tipE.textContent = 'i';
  tipE.dataset.tip = 'Encendido: al cerrar la sucursal no se puede confirmar el cierre mientras haya agotados sin indicar qué insumo se acabó. Así la lista de resurtido siempre queda completa.' + (d.puede_activar ? '' : ' Solo el administrador de la empresa lo cambia.');
  te.append(tipE); exi.append(ce, se, te);
  ce.addEventListener('change', () => { iaC.exigir = ce.checked; acActualizar(); });
  cuerpo.append(exi);
  cuerpo.hidden = !iaC.activo;
  ck.addEventListener('change', () => { iaC.activo = ck.checked; cuerpo.hidden = !ck.checked; acActualizar(); });
  sec.append(cab, cuerpo); caja.append(sec);
  iaMermasPintar();
}
/** Tarjeta «Mermas»: interruptor + quién puede registrarlas (puestos y personas, en cascada). */
function iaMermasPintar() {
  const caja = $('ia-mermas'); const d = iaC.d; caja.replaceChildren(); caja.hidden = false;
  const sec = document.createElement('section'); sec.className = 'sec';
  const cab = document.createElement('div'); cab.className = 'sec-cab';
  const bloqueT = document.createElement('div');
  const tit = document.createElement('div'); tit.className = 'sec-tit'; const h3m = document.createElement('h3'); h3m.append('Mermas '); tit.append(h3m);
  const tip = document.createElement('span'); tip.className = 'tip'; tip.tabIndex = 0; tip.textContent = 'i';
  tip.dataset.tip = 'Apagado por defecto. Encendido, aparece «Mermas» en Inventario y, para las personas que elijas abajo, también en Cocina, Caja y Tomar pedidos. Cada merma queda con el nombre de quien la registró en la bitácora de inventario.' + (d.puede_activar ? '' : ' Solo el administrador de la empresa lo cambia.');
  h3m.append(tip);
  const sub = document.createElement('p'); sub.className = 'sec-sub'; sub.textContent = 'Registrar lo que se pierde: caducó, se cayó, error de cocina…';
  tit.append(sub); bloqueT.append(tit);
  const interr = document.createElement('label'); interr.className = 'switch sec-switch';
  const ck = document.createElement('input'); ck.type = 'checkbox'; ck.checked = iaC.mermas; ck.disabled = !d.puede_activar;
  const sl = document.createElement('span'); sl.className = 'slider'; interr.append(ck, sl);
  cab.append(bloqueT, interr);
  const cuerpo = document.createElement('div'); cuerpo.className = 'sec-cuerpo'; cuerpo.hidden = !iaC.mermas;
  cuerpo.append(selPermiso(d, iaC, 'mermas_registrar', 'Quién puede registrar mermas', 'Además del administrador y el gerente, que siempre pueden. Marca un puesto (Cocina, Caja, Meseros) para incluir a quien entre después, o elige personas en específico. No ven costos.'));
  ck.addEventListener('change', () => { iaC.mermas = ck.checked; cuerpo.hidden = !ck.checked; acActualizar(); });
  sec.append(cab, cuerpo); caja.append(sec);
}
$('ia-cerrar').addEventListener('click', () => $('dlg-inv-ajustes').close());

function rcLista() {
  const d = rc.datos;
  if (rc.tab === 'platillos') return d.platillos.map((p) => {
    const ls = rc.suc ? (p.por_sucursal[rc.suc] || null) : p.lineas;
    const propia = !!(rc.suc && p.por_sucursal[rc.suc]);
    const lineas = ls || (rc.suc ? p.lineas : []);
    return { ...p, lineas, propia, grupo: p.categoria };
  });
  if (rc.tab === 'preps') return d.insumos.filter((i) => i.preparacion).map((i) => ({ ...i, precio: 0, grupo: i.categoria || 'Otros' }));
  return d.extras.map((x) => ({ ...x, grupo: x.grupo || 'Otros' }));
}
/* ===== Recetas: lista por categoría (izquierda) + editor de la receta (derecha), como Inventario → Insumos ===== */
const RC_FILTROS = [['todos', 'Todos'], ['sin', 'Sin receta'], ['con', 'Con receta']];
const rcUI = { montado: false, lista: null, ed: null, cab: null, base: null, activo: false };
rc.f = 'todos'; rc.ab = {}; rc.sel = null; rc.catsNuevas = new Set();
const rcSnap = () => JSON.stringify(rcLineasEditor());
function rcEditando() { return rcUI.activo && dlgRecetas.open; }
const rcSucio = () => rcEditando() && rcUI.base !== null && rcSnap() !== rcUI.base;
async function rcIrA(fn) {
  if (rcSucio()) {
    const r = await decidirCambios('Tienes cambios sin guardar en esta receta.');
    if (r === null) return;
    if (r === 'guardar' && !(await PAG['dlg-recetas'].guardar())) return;
  }
  fn();
}
function rcGrupos() {
  const todos = rcLista();
  const m = new Map();
  for (const x of todos) { const g = x.grupo || 'Otros'; if (!m.has(g)) m.set(g, []); m.get(g).push(x); }
  if (rc.tab === 'preps') for (const g of rc.catsNuevas) if (!m.has(g)) m.set(g, []);   // categoría recién creada, todavía vacía
  const orden = [...m].sort((a, b) => (a[0] === 'Otros') - (b[0] === 'Otros'));   // «Otros» al final
  return orden.map(([g, items]) => ({ k: rc.tab + '|' + g, nombre: g, items, acc: [{ txt: '＋', tit: 'Crear aquí', fn: () => rcNuevo(g) }] }));
}
function rcMontar() {
  if (rcUI.montado) return;
  rcUI.montado = true;
  const raiz = $('rc-lista'); raiz.className = 'ins-cols plat-cols';
  rcUI.lista = listaMaestra({
    S: rc, placeholder: 'Buscar…', titBusca: 'Busca por nombre o categoría',
    filtroExtra: (rc.tab === 'platillos' && rc.datos.sucursales.length > 1) ? {
      titulo: 'Receta de sucursal', etiqueta: 'Receta de', def: 0,
      opciones: [[0, 'General (todas)'], ...rc.datos.sucursales.map((x) => [x.id, x.nombre])],
      valor: () => rc.suc,
      poner: (v) => rcIrA(() => { rc.suc = Number(v) || 0; rc.sel = null; rcEditorVacio(); rcPintar(); }),
    } : null,
    filtros: RC_FILTROS, pasa: (x, f) => (f === 'sin' ? !x.lineas.length : f === 'con' ? x.lineas.length > 0 : true),
    grupos: rcGrupos,
    busqueda: (x) => `${x.nombre} ${x.grupo || ''}`,
    fila: (x) => ({ n: x.nombre, c: x.lineas.length ? rcMoneda(rcCosto(x.lineas)) : el('span', 'ins-pill aviso', 'Sin receta') }),
    sel: (x) => rc.sel === x.id,
    elegir: (x) => rcIrA(() => rcAbrirEditor(x)),
    vacio: 'Aún no hay nada en esta pestaña.', vacioGrupo: 'Nada aquí todavía. Usa ＋ para crear el primero.',
    nuevo: { texto: '＋ Platillo', tit: 'Crear uno nuevo sin salir de Recetas', fn: () => rcNuevo(null) },
  });
  const barra = el('div', 'ins-barra');
  barra.append(menuFlotante(boton('Importar ▾', () => {}, 'chico'), () => [
    { texto: 'Subir Excel', fn: () => $('rc-importar').click() },
    { texto: 'Descargar plantilla', fn: rcDescargarPlantilla, titulo: 'Excel con tus platillos y sus recetas actuales, más una hoja «Ejemplo» de cómo llenarlo (el ejemplo no se importa)' },
  ]));
  rcUI.ed = el('div', 'ins-der');
  const der = el('div', 'ins-der-col'); der.append(barra, rcUI.ed);
  raiz.replaceChildren(rcUI.lista.el, der);
}
/** Descargar la plantilla (siempre con los platillos y sus recetas; la hoja «Ejemplo» no se importa). Con varias sucursales pregunta: todas o solo una. */
function rcDescargarPlantilla() {
  const bajar = (suc) => { const a = el('a'); a.href = API + 'admin/recetas-plantilla.php' + (suc ? '?sucursal=' + encodeURIComponent(suc) : ''); a.download = ''; document.body.append(a); a.click(); a.remove(); };
  const sucs = rc.datos.sucursales;
  if (sucs.length < 2) { bajar(0); return; }
  const d = el('dialog', 'dlg-confirmar'); const caja = el('div', 'formulario dialogo'); d.append(caja);
  const mk = (v, t, marcado) => { const l = el('label', 'inv-check'); const r = el('input'); r.type = 'radio'; r.name = 'rc-pl-suc'; r.value = v; r.checked = marcado; l.append(r, document.createTextNode(' ' + t)); return [l, r]; };
  const [lT, rT] = mk('todas', 'Todas las sucursales', true); const [lU, rU] = mk('una', 'Solo una sucursal', false);
  const sel = el('select'); sel.append(new Option('Elige la sucursal…', ''), ...sucs.map((x) => new Option(x.nombre, String(x.id)))); sel.hidden = true;
  const err = el('p', 'msg-error'); err.setAttribute('role', 'alert');
  for (const r of [rT, rU]) r.addEventListener('change', () => { sel.hidden = !rU.checked; err.textContent = ''; });
  const info = el('p', 'ayuda'); info.textContent = 'Trae tus platillos con sus recetas. «Todas»: la receta general y las propias de cada sucursal. «Una»: solo las recetas propias de esa sucursal.';
  const f = el('div', 'acciones-dialogo');
  f.append(boton('Cancelar', () => d.close(), 'btn'), boton('Descargar', () => { if (rU.checked && !sel.value) { err.textContent = 'Elige una sucursal para continuar.'; return; } bajar(rU.checked ? sel.value : 0); d.close(); }, 'btn principal'));
  caja.append(el('h3', '', 'Descargar plantilla de recetas'), el('p', 'ayuda', '¿De qué sucursal?'), lT, lU, sel, info, err, f);
  d.addEventListener('close', () => d.remove()); document.body.append(d); d.showModal();
}
/** Crear desde Recetas, sin salir: platillo, preparado o modificador (según la pestaña). `grupo` = categoría/tipo donde se creó con el ＋ del grupo. */
function rcNuevo(grupo) {
  // Platillo y modificador: el formulario COMPLETO de su pestaña; al guardar se vuelve a Recetas con el nuevo ya elegido.
  if (rc.tab === 'platillos' || (rc.tab === 'extras' && rc.datos.tipos_extra.length)) return rcNuevoCompleto(grupo);
  const tab = rc.tab, d = rc.datos;
  const q = document.createElement('dialog'); q.className = 'dlg-confirmar';
  const f = el('div', 'formulario');
  const T = { platillos: 'Nuevo platillo', preps: 'Nuevo preparado', extras: 'Nuevo modificador' }[tab];
  f.append(el('h3', '', T));
  const lab = (t, n, ayuda) => { const l = el('label'); const c = el('span', '', t); if (ayuda) c.append(' ', tipInv(ayuda)); l.append(c, n); return l; };
  const nombre = el('input'); nombre.type = 'text'; nombre.maxLength = 100; nombre.placeholder = 'Nombre';
  const err = el('p', 'msg-error'); err.setAttribute('role', 'alert');
  const no = el('button', 'btn', 'Cancelar'); no.type = 'button'; const si = el('button', 'btn principal', 'Crear y armar su receta'); si.type = 'button';
  const fila = el('div', 'acciones-dialogo'); fila.append(no, si);
  let cat, precio, uni, rinde, enviar;
  if (tab === 'platillos') {
    cat = selectorColapsable({ vacio: 'Elige una categoría…', buscar: false, grupos: () => [{ etiqueta: null, items: d.categorias_menu.map((c) => [c.id, c.nombre]) }],
      crear: { texto: '＋ Agregar categoría…', fn: async (t) => { const n = await rcPedirNombre('Nueva categoría del menú', t); if (!n) return null; const r = await enviarJson(API + 'admin/categorias.php', { accion: 'crear', nombre: n }); d.categorias_menu.push({ id: r.id, nombre: n }); return r.id; } } });
    const c0 = grupo && d.categorias_menu.find((c) => c.nombre === grupo); if (c0) cat.value = c0.id;
    precio = el('input'); precio.type = 'text'; precio.inputMode = 'decimal'; precio.placeholder = 'Precio de venta';
    f.append(lab('Nombre', nombre), lab('Categoría', cat), lab('Precio', precio));
    enviar = async () => {
      const fd = new FormData(); fd.append('accion', 'crear'); fd.append('nombre', nombre.value); fd.append('categoria_id', cat.value); fd.append('precio', precio.value); fd.append('disponible', '1');
      return (await pedir(API + 'admin/productos.php', { method: 'POST', body: fd })).id;
    };
  } else if (tab === 'preps') {
    cat = selectorColapsable({ vacio: 'Otros', buscar: false, grupos: () => [{ etiqueta: null, items: [...new Set([...d.categorias_insumo, ...rc.catsNuevas])].map((c) => [c, c]) }],
      crear: { texto: '＋ Agregar categoría…', fn: async (t) => { const n = await rcPedirNombre('Nueva categoría de preparados (ej. Salsas, Aguas)', t); if (!n) return null; await enviarJson(API + 'admin/inventario.php', { accion: 'categoria_crear', nombre: n }); d.categorias_insumo.push(n); rc.catsNuevas.add(n); return n; } } });
    if (grupo) cat.value = grupo;
    uni = selectorColapsable({ grupos: () => gruposUnidades(), valor: 'l', buscar: false, etiqueta: (u) => UNIDAD_TXT[u], crear: { texto: '＋ Nueva unidad…', fn: () => abrirNuevaUnidad('') } });
    rinde = el('input'); rinde.type = 'text'; rinde.inputMode = 'decimal'; rinde.placeholder = 'Cuánto rinde una tanda';
    f.append(lab('Nombre', nombre), lab('Categoría', cat), lab('Unidad en que lo controlas', uni), lab('Una tanda completa rinde', rinde, 'Ej. 2 si de una tanda salen 2 litros de salsa; así se calcula el costo por porción.'));
    enviar = async () => (await enviarJson(API + 'admin/inventario.php', { accion: 'insumo_crear', nombre: nombre.value, categoria: cat.value || 'Otros', unidad: uni.value, costo: 0, preparacion: true, rendimiento: String(rinde.value).replace(',', '.') })).id;
  } else {
    cat = selectorColapsable({ vacio: 'Elige un tipo…', buscar: false, grupos: () => [{ etiqueta: null, items: d.tipos_extra.map((t) => [t, t]) }],
      crear: { texto: '＋ Agregar tipo…', fn: async (t) => { const n = await rcPedirNombre('Nuevo tipo de modificador (ej. Salsas, Extras)', t); if (!n) return null; await enviarJson(API + 'admin/extras.php', { accion: 'grupo_crear', nombre: n }); d.tipos_extra.push(n); return n; } } });
    if (grupo && grupo !== 'Otros') cat.value = grupo;
    precio = el('input'); precio.type = 'text'; precio.inputMode = 'decimal'; precio.placeholder = '0 si no tiene costo';
    f.append(lab('Nombre', nombre), lab('Tipo', cat), lab('Precio extra', precio));
    enviar = async () => (await enviarJson(API + 'admin/extras.php', { accion: 'crear', nombre: nombre.value, grupo: cat.value, precio: String(precio.value).replace(',', '.') || '0' })).id;
  }
  f.append(err, fila); q.append(f); document.body.append(q); q.showModal(); nombre.focus();
  const fin = () => { q.close(); q.remove(); };
  no.addEventListener('click', fin); q.addEventListener('cancel', (e) => { e.preventDefault(); fin(); });
  si.addEventListener('click', async () => {
    err.textContent = '';
    if (!nombre.value.trim()) { err.textContent = 'Escribe el nombre.'; return; }
    if (tab === 'platillos' && !cat.value) { err.textContent = 'Elige la categoría del platillo.'; return; }
    if (tab === 'extras' && !cat.value) { err.textContent = 'Elige el tipo del modificador (o crea uno con «＋ Agregar tipo…»).'; return; }
    si.disabled = true;
    try {
      const id = await enviar(); fin();
      await rcCargar();
      if (typeof cargarCatalogo === 'function') cargarCatalogo().catch(() => {});
      rc.tab = tab; const x = rcLista().find((y) => y.id === id);
      if (x) { rc.ab[tab + '|' + (x.grupo || 'Otros')] = true; rc.q = ''; rc.f = 'todos'; }
      rcPintar(); if (x) rcAbrirEditor(x);
      avisar(T.replace('Nuevo ', '').replace(/^./, (c) => c.toUpperCase()) + ' creado: ' + nombre.value.trim());
    } catch (e) { err.textContent = e.message; si.disabled = false; }
  });
}
/** Sección «Receta (opcional)» para el final del formulario de un platillo o de un preparado. Se guarda junto con el registro.
 *  o = { tab: 'platillos'|'preps', id (null si es nuevo), precio(): número, rend(): número, unidad(): texto }  →  { el, sucio(), valida(), guardar(id) } */
function rcSeccion(o) {
  const caja = el('details', 'rc-sec' + (o.tab === 'preps' ? ' prep' : '')); caja.hidden = true;
  const sm = el('summary', 'rc-sec-cab');
  const tit = el('span', 'rc-sec-tit', o.tab === 'preps' ? 'Receta de preparado' : 'Receta');
  const resumen = el('span', 'rc-sec-res');
  sm.append(tit, el('span', 'rc-sec-op', 'opcional'), tipInv(o.tab === 'preps' ? 'Los insumos que se gastan al preparar UNA tanda completa (la que rinde lo indicado arriba). Los platillos que usen este preparado descuentan la parte proporcional.' : 'Los insumos que gasta UNA porción. Sirve para calcular el costo, el margen y descontar el inventario. Puedes dejarla vacía y llenarla después.'), resumen);
  const cuerpo = el('div', 'rc-sec-cuerpo'); const cont = el('div', 'rc-lineas'); const err = el('p', 'msg-error'); err.setAttribute('role', 'alert');
  const mas = el('button', 'btn chico', '＋ Ingrediente'); mas.type = 'button';
  const pie = el('p', 'ayuda', o.tab === 'preps' ? 'Una tanda completa gasta estos ingredientes. Al guardar, el preparado se usa como un insumo más en tus platillos.' : 'Se guarda junto con el platillo.');
  cuerpo.append(rcEncabezado(false), cont, mas, err, pie); caja.append(sm, cuerpo);
  let listo = false, snap = '[]';
  const ctx = { tab: () => o.tab, editando: () => (o.id ? { id: o.id } : null), total: () => { pintaRes(); rcCostosFilas(cont); if (listo) caja.dispatchEvent(new Event('input', { bubbles: true })); } };
  const leer = () => [...cont.children].map((f) => f.leer()).filter(Boolean);
  const firma = () => JSON.stringify(leer().map((l) => [l.insumo_id, l.cantidad, l.unidad, l.merma]));
  function pintaRes() {
    const ls = leer().filter((l) => l.ok);
    if (!ls.length) { resumen.textContent = ''; return; }
    const costo = rcCosto(ls);
    if (o.tab === 'preps') { const r = o.rend(); resumen.textContent = `Tanda ${rcMoneda(costo)}${r > 0 ? ` · ${rcMoneda(costo / r)} por ${RC_TXT[o.unidad()] || o.unidad()}` : ''}`; }
    else { const pr = o.precio(); resumen.textContent = `Costo por porción ${rcMoneda(costo)}${pr > 0 ? ` · Margen ${Math.round(((pr - costo) / pr) * 100)}%` : ''}`; }
  }
  mas.addEventListener('click', () => { const f = rcFila(null, ctx); cont.append(f); const b = f.querySelector('.sc-btn, select'); if (b) b.focus(); });
  (async () => {
    try { await rcCargar(); } catch { return; }   // sin permiso o Recetas apagado: la sección no aparece
    if ($('btn-recetas').hidden || !caja.isConnected) return;
    const x = o.id ? (o.tab === 'preps' ? rc.datos.insumos.find((i) => i.id === o.id) : rc.datos.platillos.find((i) => i.id === o.id)) : null;
    const ls = x ? x.lineas : [];
    for (const l of ls) cont.append(rcFila(l, ctx));
    cont.append(rcFila(null, ctx));
    snap = firma(); listo = true; caja.hidden = false; caja.open = o.tab === 'preps' || !ls.length; pintaRes(); rcCostosFilas(cont);
  })();
  return {
    el: caja,
    sucio: () => listo && firma() !== snap,
    valida: () => (listo && leer().some((l) => !l.ok) ? 'En la receta, cada ingrediente necesita un insumo, una cantidad mayor a 0 y una merma de 0 a 90 (o borra la fila).' : null),
    refrescar: pintaRes,
    guardar: async (id) => {
      if (!listo || firma() === snap) return;
      const lineas = leer().map((l) => ({ insumo_id: l.insumo_id, cantidad: l.cantidad, unidad: l.unidad, merma: l.merma }));
      try { await enviarJson(API + 'admin/recetas.php', o.tab === 'preps' ? { accion: 'receta_prep', insumo_id: id, lineas } : { accion: 'receta_platillo', producto_id: id, lineas }); }
      catch (e) { throw new Error('Se guardó, pero la receta no: ' + e.message); }
      snap = firma();
    },
  };
}
window.rcRegreso = null;
function rcNuevoCompleto(grupo) {
  const tab = rc.tab;
  window.rcRegreso = { tab };
  if (tab === 'platillos') {
    const c = rc.datos.categorias_menu.find((x) => x.nombre === grupo);
    $('btn-productos').click(); abrirFormulario(null, c ? c.id : null);
  } else {
    $('btn-extras').click(); abrirFormExtra(null, grupo && grupo !== 'Otros' ? grupo : undefined);
  }
  avisar('Llena el formulario; al guardar regresas a Recetas.');
}
/** Abre Recetas directo en una pestaña y deja elegido un elemento (p. ej. desde Inventario → Preparados). */
async function rcAbrirEn(tab, id) {
  window.rcRegreso = { tab };
  return rcRegresar(id);
}
/** Vuelve a Recetas (tras crear desde ahí) y deja elegido lo recién creado. */
async function rcRegresar(id) {
  const r = window.rcRegreso; window.rcRegreso = null; if (!r) return;
  try { await rcCargar(); } catch (err) { avisar(err.message, true); return; }
  rc.tab = r.tab; rc.q = ''; rc.suc = 0; rc.f = 'todos'; rc.sel = null;
  rcPintar(); abrirPagina(dlgRecetas, 'btn-inv-recetas');
  const x = id ? rcLista().find((y) => y.id === id) : null;
  if (x) { rc.ab[rc.tab + '|' + (x.grupo || 'Otros')] = true; rcPintar(); rcAbrirEditor(x); }
}
// Si la persona se va a otra sección por su cuenta, ya no se le regresa a Recetas
document.addEventListener('click', (ev) => { if (ev.isTrusted && window.rcRegreso && ev.target.closest && ev.target.closest('button.nav-ico')) window.rcRegreso = null; }, true);
/** Ventanita para pedir un solo nombre (categoría o tipo nuevo). Devuelve el texto o null. */
function rcPedirNombre(titulo, inicial) {
  return new Promise((resolver) => {
    const d = document.createElement('dialog'); d.className = 'dlg-confirmar';
    const f = el('div', 'formulario'); f.append(el('h3', '', titulo));
    const n = el('input'); n.type = 'text'; n.maxLength = 40; n.value = inicial || '';
    const err = el('p', 'msg-error'); err.setAttribute('role', 'alert');
    const no = el('button', 'btn', 'Cancelar'); no.type = 'button'; const si = el('button', 'btn principal', 'Agregar'); si.type = 'button';
    const fila = el('div', 'acciones-dialogo'); fila.append(no, si);
    f.append(n, err, fila); d.append(f); document.body.append(d); d.showModal(); n.focus();
    const fin = (v) => { d.close(); d.remove(); resolver(v); };
    no.addEventListener('click', () => fin(null)); d.addEventListener('cancel', (e) => { e.preventDefault(); fin(null); });
    const ok = () => { if (!n.value.trim()) { err.textContent = 'Escribe el nombre.'; return; } fin(n.value.trim()); };
    si.addEventListener('click', ok); n.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ok(); } });
  });
}
/** Guarda (oculto) el formulario de la receta para volver a usarlo. */
function rcCerrarForm() { dlgRecetaEd.append($('form-receta')); rcUI.cab = null; rcUI.activo = false; rcUI.base = null; }
function rcEditorVacio() {
  rcCerrarForm(); rc.editando = null; rc.sel = null;
  const txt = rc.tab === 'platillos' ? 'Elige un platillo de la lista para crear o editar su receta.' : rc.tab === 'preps' ? 'Elige un preparado de la lista para ver o editar su receta.' : 'Elige un modificador de la lista para crear o editar su receta.';
  rcUI.ed.replaceChildren(el('p', 'ayuda ins-vacio', txt));
  acActualizar();
}
function rcPintar() {
  const d = rc.datos;
  const tabs = { platillos: 'rc-tab-platillos', preps: 'rc-tab-preps', extras: 'rc-tab-extras' };
  for (const [t, id] of Object.entries(tabs)) {
    $(id).classList.toggle('principal', rc.tab === t); $(id).setAttribute('aria-selected', String(rc.tab === t));
    $(id).disabled = false; $(id).title = $(id).dataset.ayuda || $(id).title;
  }
  const esP = rc.tab === 'platillos';
  const sc = $('rc-suc-caja'); sc.hidden = true;   // el selector «Receta de» ahora vive dentro del filtro (embudo)
  const sel = $('rc-sucursal');
  if (!sc.hidden && sel.options.length !== d.sucursales.length + 1) { sel.replaceChildren(new Option('General (todas)', '0'), ...d.sucursales.map((s) => new Option('Solo ' + s.nombre, String(s.id)))); }
  sel.value = String(rc.suc);
  const todos = rcLista();
  const conReceta = todos.filter((x) => x.lineas.length).length;
  $('rc-resumen').textContent = `${conReceta} de ${todos.length} con receta`;
  rcMontar();
  { const bn = rcUI.lista.el.querySelector('.ins-fila-busca .principal'); if (bn) { const n = { platillos: 'Platillo', preps: 'Preparado', extras: 'Modificador' }[rc.tab]; bn.textContent = '＋ ' + n; bn.title = 'Crear un ' + n.toLowerCase() + ' nuevo sin salir de Recetas'; } }
  $('rc-tab-resumen').textContent = $('rc-resumen').textContent;
  if (rc.sel !== null && !todos.some((x) => x.id === rc.sel)) rcEditorVacio();
  else if (rc.sel === null && !rcUI.activo) rcEditorVacio();
  rcUI.lista.pintar();
  acActualizar();
  if (d.insumos.length === 0) $('rc-error').textContent = 'Primero crea tus insumos en Inventario (cada uno con su unidad y costo); después los usas aquí.'; else $('rc-error').textContent = '';
}

/* ---- Editor de una receta ---- */

/** Selector de insumo de una línea de receta: desplegable estándar (categorías colapsables, búsqueda y «＋ Crear insumo…» al final). */
const RC_CTX_PAG = { tab: () => rc.tab, editando: () => rc.editando, total: () => rcTotal() };
function rcSelectorInsumo(ctx = RC_CTX_PAG) {
  return selectorColapsable({
    vacio: 'Elige un insumo…',
    etiqueta: (v) => rcInsumo(Number(v))?.nombre ?? null,
    grupos: () => {
      const porCat = new Map();
      for (const i of rc.datos.insumos) {
        if (ctx.tab() === 'preps' && ctx.editando() && i.id === ctx.editando().id) continue;
        const c = i.preparacion ? 'Preparados' : (i.categoria || 'Sin categoría');
        if (!porCat.has(c)) porCat.set(c, []);
        porCat.get(c).push([i.id, i.nombre]);
      }
      return [...porCat].map(([etiqueta, items]) => ({ etiqueta, items }));
    },
    crear: { texto: '＋ Crear insumo…', fn: (q) => rcCrearInsumoCompleto(q) },
  });
}
/** «＋ Crear insumo…»: abre el formulario COMPLETO de Inventario → Insumos (el mismo) y devuelve el id nuevo. */
async function rcCrearInsumoCompleto(nombreInicial) {
  const id = await abrirAltaInsumo(nombreInicial);
  if (id) await rcCargar();
  return id;
}
/** Ventana sencilla (ya no se usa; queda por compatibilidad) para crear un insumo sin salir de la receta. Devuelve el id nuevo o null. */
function rcCrearInsumo(nombreInicial) {
  return new Promise((resolver) => {
    const d = document.createElement('dialog'); d.className = 'dlg-confirmar';
    const f = el('div', 'formulario');
    f.append(el('h3', '', 'Crear insumo'));
    const nombre = el('input'); nombre.type = 'text'; nombre.maxLength = 80; nombre.value = nombreInicial || ''; nombre.placeholder = 'Nombre';
    const uni = selectorColapsable({ grupos: () => gruposUnidades(), valor: 'g', buscar: false, etiqueta: (u) => UNIDAD_TXT[u], crear: { texto: '＋ Nueva unidad…', fn: () => abrirNuevaUnidad('') } });
    const cat = el('input'); cat.type = 'text'; cat.maxLength = 40; cat.placeholder = 'Categoría (opcional)'; cat.setAttribute('list', 'rc-cats');
    const dl = document.createElement('datalist'); dl.id = 'rc-cats'; for (const c of new Set(rc.datos.insumos.map((i) => i.categoria).filter(Boolean))) dl.append(new Option(c));
    const costo = el('input'); costo.type = 'text'; costo.inputMode = 'decimal'; costo.placeholder = 'Costo por unidad (opcional)';
    const lab = (t, n) => { const l = el('label', '', t); l.append(n); return l; };
    const err = el('p', 'msg-error'); err.setAttribute('role', 'alert');
    const no = el('button', 'btn', 'Cancelar'); no.type = 'button'; const si = el('button', 'btn principal', 'Crear y usar'); si.type = 'button';
    const fila = el('div', 'acciones-dialogo'); fila.append(no, si);
    f.append(lab('Nombre', nombre), lab('Unidad en que lo controlas', uni), lab('Categoría', cat), dl, lab('Costo por unidad', costo), err, fila);
    d.append(f); document.body.append(d); d.showModal(); nombre.focus();
    const fin = (v) => { d.close(); d.remove(); resolver(v); };
    no.addEventListener('click', () => fin(null)); d.addEventListener('cancel', (e) => { e.preventDefault(); fin(null); });
    si.addEventListener('click', async () => {
      err.textContent = '';
      if (!nombre.value.trim()) { err.textContent = 'Escribe el nombre del insumo.'; return; }
      try {
        const r = await enviarJson(API + 'admin/inventario.php', { accion: 'insumo_crear', nombre: nombre.value, categoria: cat.value, unidad: uni.value, costo: String(costo.value).replace(',', '.') || 0 });
        await rcCargar(); avisar('Insumo creado: ' + nombre.value.trim()); fin(r.id);
      } catch (e) { err.textContent = e.message; }
    });
  });
}
function rcFila(l, ctx = RC_CTX_PAG) {
  const esExtra = ctx.tab() === 'extras';
  const f = el('div', 'rc-linea' + (esExtra ? ' con-modo' : ''));
  let modo = null;
  if (esExtra) { modo = el('select'); modo.append(new Option('Suma', 'suma'), new Option('Resta', 'resta')); modo.value = l?.modo || 'suma'; f.append(modo); }
  const ins = rcSelectorInsumo(ctx);
  const cant = el('input'); cant.type = 'text'; cant.inputMode = 'decimal'; cant.placeholder = '0'; cant.setAttribute('aria-label', 'Cantidad');
  const uni = el('select'); uni.setAttribute('aria-label', 'Unidad'); let uniPrevia = '';
  const merma = el('input'); merma.type = 'text'; merma.inputMode = 'decimal'; merma.placeholder = '0'; merma.title = 'Merma al limpiar o preparar: si rinde 90 %, escribe 10'; merma.setAttribute('aria-label', 'Porcentaje de merma');
  const mermaCaja = el('span', 'rc-pc'); mermaCaja.append(merma, el('em', '', '%'));
  const costoTxt = el('span', 'rc-lin-costo', '—');
  const quitar = el('button', 'btn chico', '🗑'); quitar.type = 'button'; quitar.title = 'Quitar'; quitar.addEventListener('click', () => { f.remove(); ctx.total(); });
  const poner = (idIns, unidadSel) => {
    const i = rcInsumo(Number(idIns)); uni.replaceChildren();
    for (const u of rcUnidades(i)) uni.append(new Option(RC_TXT[u] || u, u));
    if (unidadSel && [...uni.options].some((o) => o.value === unidadSel)) uni.value = unidadSel;
    else if (i && [...uni.options].some((o) => o.value === i.unidad)) uni.value = i.unidad;   // por defecto, la unidad propia del insumo
    if (i && rcFaltanPuentes(i)) uni.append(new Option('＋ Convertir a otra medida…', '__puente'));
    uni.append(new Option('＋ Nueva unidad…', '__nueva'));
    uniPrevia = uni.value;
  };
  if (l) {
    const i = rcInsumo(l.insumo_id); ins.value = String(l.insumo_id);
    const m = l.unidad ? { v: l.cantidad, u: l.unidad } : i ? rcMostrar(l.cantidad, i.unidad) : { v: l.cantidad, u: 'g' };
    poner(l.insumo_id, m.u); cant.value = String(m.v); if (l.merma > 0) merma.value = String(l.merma);
  } else poner('', null);
  ins.addEventListener('change', () => { poner(ins.value, null); const mi = rcInsumo(Number(ins.value)); if (mi && mi.merma_pct > 0 && merma.value === '') merma.value = String(mi.merma_pct); ctx.total(); });
  cant.addEventListener('input', () => ctx.total()); uni.addEventListener('change', async () => { if (uni.value === '__puente') { const mi = rcInsumo(Number(ins.value)); if (mi && await abrirPuentes(mi)) poner(ins.value, uniPrevia); else uni.value = uniPrevia; } else if (uni.value === '__nueva') { const mi = rcInsumo(Number(ins.value)); const n = await abrirNuevaUnidad('', mi ? (U_FAMILIA[mi.unidad] || null) : null); poner(ins.value, n || uniPrevia); } else uniPrevia = uni.value; ctx.total(); }); merma.addEventListener('input', () => ctx.total()); if (modo) modo.addEventListener('change', () => ctx.total());
  f.append(ins, cant, uni, mermaCaja, costoTxt, quitar);
  f.pintaCosto = () => {
    const l = f.leer();
    if (!l || !l.ok) { costoTxt.textContent = '—'; costoTxt.classList.add('sin-dato'); return; }
    const c = rcCosto([l]); costoTxt.textContent = rcMoneda(Math.abs(c)); costoTxt.classList.remove('sin-dato');
    costoTxt.title = 'Lo que cuesta este ingrediente en una ' + (ctx.tab() === 'preps' ? 'tanda' : ctx.tab() === 'extras' ? 'selección' : 'porción');
  };
  f.leer = () => {
    const i = rcInsumo(Number(ins.value)); const v = Number(String(cant.value).replace(',', '.')); const m = Number(String(merma.value).replace(',', '.')) || 0;
    if (!i && !cant.value.trim()) return null;   // fila vacía: se ignora
    return { insumo_id: Number(ins.value), cantidad: v, unidad: uni.value, merma: m, modo: modo ? modo.value : 'suma', ok: !!i && Number.isFinite(v) && v > 0 && m >= 0 && m <= 90 };
  };
  return f;
}
/** Encabezado de columnas de las líneas de receta (Ingrediente · Cantidad · Unidad · Merma · Costo). */
function rcEncabezado(esExtra) {
  const h = el('div', 'rc-linea rc-th' + (esExtra ? ' con-modo' : ''));
  if (esExtra) h.append(el('span', '', 'Efecto'));
  const m = el('span', '', 'Merma '); m.append(tipInv('Lo que se pierde al limpiar o preparar el insumo. Si rinde 90 %, escribe 10. Es opcional.'));
  h.append(el('span', '', 'Ingrediente'), el('span', '', 'Cantidad'), el('span', '', 'Unidad'), m, el('span', 'rc-th-costo', 'Costo'), el('span'));
  return h;
}
const rcCostosFilas = (cont) => { for (const f of cont.children) if (f.pintaCosto) f.pintaCosto(); };
function rcLineasEditor() { return [...$('rc-ed-lineas').children].map((f) => f.leer()).filter(Boolean); }
function rcTotal() {
  const ls = rcLineasEditor().filter((l) => l.ok);
  const costo = rcCosto(ls);
  let t;
  if (rc.tab === 'platillos') { t = `Costo por porción: ${rcMoneda(costo)}`; if (rc.editando.precio > 0) t += ` · Precio ${rcMoneda(rc.editando.precio)} · Margen ${Math.round(((rc.editando.precio - costo) / rc.editando.precio) * 100)}%`; }
  else if (rc.tab === 'preps') t = `Costo de un preparado completo: ${rcMoneda(costo)}${rc.editando.rendimiento > 0 ? ` · ${rcMoneda(costo / rc.editando.rendimiento)} por ${RC_TXT[rc.editando.unidad] || rc.editando.unidad}` : ''}`;
  else t = `Efecto en el costo: ${costo >= 0 ? '+' : '−'}${rcMoneda(Math.abs(costo))}`;
  $('rc-ed-total').textContent = ls.length ? t : '';
  rcCostosFilas($('rc-ed-lineas'));
  acActualizar();
}
function rcAbrirEditor(x) {
  rc.editando = x;
  const tab = rc.tab;
  $('rc-ed-titulo').textContent = (tab === 'extras' ? 'Receta del modificador · ' : tab === 'preps' ? 'Preparado · ' : 'Receta · ') + (tab === 'extras' ? (x.grupo ? x.grupo + ' ' : '') + x.nombre : x.nombre);
  $('rc-ed-sub').textContent = tab === 'platillos' ? 'Insumos que gasta UNA porción, en la unidad que quieras (g, ml, piezas…). La merma es opcional.' : tab === 'preps' ? `Ingredientes de UNO de estos preparados completo, que rinde ${x.rendimiento ?? '?'} ${RC_TXT[x.unidad] || x.unidad}. Los platillos lo usan por porciones.` : '«Suma» agrega insumos (con queso: +20 g de queso). «Resta» quita lo que la receta del platillo llevaba (sin cebolla: −10 g de cebolla).';
  const suc = $('rc-ed-suc'); const sn = rc.suc ? rc.datos.sucursales.find((s) => s.id === rc.suc)?.nombre : null;
  suc.hidden = !(tab === 'platillos' && sn);
  if (!suc.hidden) suc.textContent = x.propia ? `Receta propia de ${sn}: reemplaza a la general solo ahí.` : `Estás creando una receta propia para ${sn}; mientras no la guardes se usa la general.`;
  $('rc-ed-general').hidden = !(tab === 'platillos' && sn && x.propia);
  const pool = tab === 'platillos' ? rc.datos.platillos : tab === 'preps' ? rc.datos.insumos.filter((i) => i.preparacion) : rc.datos.extras;
  const cop = $('rc-ed-copiar'); cop.replaceChildren(new Option('Elige…', ''));
  for (const o of pool) if (o.id !== x.id && o.lineas.length) cop.append(new Option(o.nombre, String(o.id)));
  $('rc-ed-copiar-caja').hidden = cop.options.length <= 1;
  $('rc-ed-th').replaceChildren(rcEncabezado(tab === 'extras'));
  const cont = $('rc-ed-lineas'); cont.replaceChildren();
  for (const l of x.lineas) cont.append(rcFila(l));
  if (!x.lineas.length) cont.append(rcFila(null));
  $('rc-ed-error').textContent = '';
  $('rc-ed-sin-insumos').hidden = rc.datos.insumos.some((i) => !(rc.tab === 'preps' && x.id === i.id));
  rc.sel = x.id;
  rcCerrarForm(); rcUI.activo = true;
  const m = [];
  if (!$('rc-ed-general').hidden) m.push({ texto: 'Usar la receta general', fn: () => $('rc-ed-general').click() });
  rcUI.cab = cabEditor({
    titulo: $('rc-ed-titulo').textContent, menu: m,
    descartar: () => rcIrA(() => rcAbrirEditor(rcLista().find((z) => z.id === x.id) || x)),
    guardar: () => $('form-receta').requestSubmit(), txtGuardar: 'Guardar',
  });
  rcUI.ed.replaceChildren(rcUI.cab, $('form-receta'));
  rcUI.base = null; rcTotal(); rcUI.base = rcSnap();
  rcUI.lista.pintar(); acActualizar();
}
$('rc-ed-copiar').addEventListener('change', () => {
  const pool = rc.tab === 'platillos' ? rc.datos.platillos : rc.tab === 'preps' ? rc.datos.insumos.filter((i) => i.preparacion) : rc.datos.extras;
  const o = pool.find((z) => z.id === Number($('rc-ed-copiar').value));
  if (!o) return;
  const cont = $('rc-ed-lineas'); cont.replaceChildren();
  for (const l of o.lineas) cont.append(rcFila(l));
  $('rc-ed-copiar').value = ''; rcTotal();
});
$('rc-ed-mas').addEventListener('click', () => { $('rc-ed-lineas').append(rcFila(null)); });
$('rc-ed-ir-insumos').addEventListener('click', () => { $('btn-inv-insumos').click(); });
$('rc-ed-general').addEventListener('click', async () => {
  if (!(await confirmar('¿Quitar la receta propia de esta sucursal y usar la general?', { si: 'Usar la general' }))) return;
  try { const id = rc.editando.id; await enviarJson(API + 'admin/recetas.php', { accion: 'receta_platillo', producto_id: id, sucursal_id: rc.suc, lineas: [] }); await rcCargar(); rcPintar(); const z = rcLista().find((q) => q.id === id); if (z) rcAbrirEditor(z); avisar('Ahora usa la receta general'); }
  catch (err) { $('rc-ed-error').textContent = err.message; }
});
async function rcGuardarReceta() {
  const ls = rcLineasEditor();
  if (ls.some((l) => !l.ok)) { $('rc-ed-error').textContent = 'Cada ingrediente necesita un insumo, una cantidad mayor a 0 y una merma de 0 a 90 (o borra la fila).'; return false; }
  const lineas = ls.map((l) => ({ insumo_id: l.insumo_id, cantidad: l.cantidad, unidad: l.unidad, merma: l.merma, modo: l.modo }));
  try {
    await enviarJson(API + 'admin/recetas.php', rc.tab === 'platillos'
      ? { accion: 'receta_platillo', producto_id: rc.editando.id, sucursal_id: rc.suc || undefined, lineas }
      : rc.tab === 'preps' ? { accion: 'receta_prep', insumo_id: rc.editando.id, lineas }
        : { accion: 'receta_extra', extra_id: rc.editando.id, lineas });
    const id = rc.editando.id;
    await rcCargar(); rcPintar();
    const z = rcLista().find((q) => q.id === id); if (z) rcAbrirEditor(z);   // se queda en la receta, ya guardada
    avisar('Receta guardada');
    return true;
  } catch (err) { $('rc-ed-error').textContent = err.message; return false; }
}
$('form-receta').addEventListener('submit', async (ev) => { ev.preventDefault(); await rcGuardarReceta(); });

/* ---- Importar desde Excel (vista previa → decisiones → guardar), con el importador estándar ---- */
const dlgImp = $('dlg-rc-importar');
let rciDecisiones = { productos: {}, insumos: {} };
const rcImp = montarImportador($('imp-recetas'), {
  titulo: 'Importar recetas desde Excel',
  subtitulo: 'Una fila por ingrediente. Verás una vista previa antes de guardar; la receta que subas reemplaza a la que ya tenía el platillo.',
  plantillas: [
    { texto: 'Plantilla en blanco', href: '../api/admin/recetas-plantilla.php?blanco=1' },
    { texto: 'Plantilla con mis platillos', href: '../api/admin/recetas-plantilla.php?platillos=1', titulo: 'Trae todos tus platillos y las recetas que ya tienen, para completarlas o corregirlas' },
  ],
  archivos: [{ clave: 'planilla', etiqueta: 'tu planilla (.xlsx)', aceptar: '.xlsx' }],
  ayuda: ['Columnas: <b>Platillo, Insumo, Cantidad, Unidad</b> (g, kg, ml, pza… o una presentación como «lata»), <b>Merma %</b> y <b>Sucursal</b> (opcional).'],
  textoValidar: 'Validar planilla',
  validar: (a) => { rciDecisiones = { productos: {}, insumos: {} }; return rciEnviar(a, false); },
  pintar: (v, c) => rciPintar(v, c),
  importar: (a) => rciEnviar(a, true),
  pintarFinal: (r, c) => {
    const det = r.detalle || [];
    const items = [
      ...det.map((d) => ({ nombre: d.nombre, grupo: d.estado === 'guardada' ? (d.tipo === 'preparacion' ? 'Preparados' : 'Platillos') : 'No se guardaron', accion: d.estado === 'guardada' ? 'crear' : 'error', meta: `${d.ingredientes} ingrediente${d.ingredientes === 1 ? '' : 's'}`, errores: d.motivo ? [d.motivo] : [] })),
      ...r.errores.map((e) => ({ nombre: `Fila ${e.fila}`, grupo: 'Filas que no se leyeron', accion: 'error', errores: [e.mensaje] })),
    ];
    impResultadoFinal(c, {
      unidad: ['receta', 'recetas'], sub: 'recetas guardadas',
      acciones: { crear: { etq: 'Guardada', chip: 'ok', kpi: 'Recetas guardadas', leyenda: 'guardadas' }, error: { etq: 'No guardada', chip: 'err', kpi: 'Con problema', leyenda: 'con problema', malo: true } },
      items,
      tab2: { titulo: 'Creados', secciones: [{ titulo: 'Insumos creados', nombres: r.insumos_nuevos || [], chip: 'ok' }], vacio: 'No se creó ningún insumo nuevo.' },
      csv: { nombre: 'reporte-importacion-recetas.csv', cabecera: ['Receta', 'Resultado', 'Detalle'], fila: (it) => [it.nombre, it.accion === 'crear' ? 'guardada' : 'no guardada', [it.meta, ...(it.errores || [])].filter(Boolean).join(' · ')] },
    });
    const b = el('button', 'btn', 'Ver recetas'); b.type = 'button'; b.addEventListener('click', () => abrirPagina(dlgRecetas, 'btn-inv-recetas'));
    return { botones: [b] };
  },
  alImportar: async (r) => { await rcCargar(); rcPintar(); avisar(`Listo: ${r.platillos} receta${r.platillos === 1 ? '' : 's'}${r.preparaciones ? `, ${r.preparaciones} preparado(s)` : ''}${r.insumos_creados ? `, ${r.insumos_creados} insumo(s) nuevo(s)` : ''}${r.omitidos.length ? ` · ${r.omitidos.length} omitido(s)` : ''}`); },
});
$('rc-importar').addEventListener('click', () => { $('menu-importar-rc').open = false; rcImp.reiniciar(); abrirPagina(dlgImp, 'btn-inv-recetas'); });
{
  const m = $('menu-importar-rc');
  document.addEventListener('click', (ev) => { if (m.open && !m.contains(ev.target)) m.open = false; });
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') m.open = false; });
}
async function rciEnviar(a, confirmar) {
  const datos = new FormData();
  datos.append('planilla', a.planilla);
  datos.append('confirmar', confirmar ? '1' : '0');
  datos.append('decisiones', JSON.stringify(rciDecisiones));
  return pedir(API + 'admin/recetas-importar.php', { method: 'POST', body: datos });
}
function rciPintar(v, c) {
  c.append(el('p', 'ayuda', `${v.filas} fila${v.filas === 1 ? '' : 's'} leída${v.filas === 1 ? '' : 's'}.`));
  if (v.errores.length) { const e = el('div', 'msg-error'); e.append(el('strong', '', `${v.errores.length} fila${v.errores.length === 1 ? '' : 's'} con problema (se omiten):`)); for (const x of v.errores.slice(0, 12)) e.append(el('div', '', `Fila ${x.fila}: ${x.mensaje}`)); c.append(e); }
  c.append(el('h3', '', 'Platillos'));
  for (const p of v.platillos) {
    const f = el('div', 'rc-fila');
    f.append(el('span', 'rc-nombre', p.nombre + (p.sucursal ? ` · ${p.sucursal}` : '')), el('span', 'chip', `${p.ingredientes} ingrediente${p.ingredientes === 1 ? '' : 's'}`));
    if (p.estado === 'ok') f.append(el('span', 'chip ex-res todos', `→ ${p.destino.tipo === 'preparacion' ? 'Preparado' : 'Platillo'} «${p.destino.nombre}»`));
    else {
      const s = el('select'); s.append(new Option(p.estado === 'dudoso' ? 'No estoy seguro: elige…' : p.estado === 'repetido' ? 'Hay varios iguales: elige…' : 'No existe: omitir', '0'));
      const opciones = p.opciones.length ? p.opciones : [];
      for (const o of opciones) s.append(new Option(o.nombre, String(o.id)));
      s.addEventListener('change', () => { rciDecisiones.productos[p.clave] = Number(s.value) || 0; });
      rciDecisiones.productos[p.clave] = 0;
      f.append(s, el('span', 'chip sin', p.estado === 'no_encontrado' ? 'No encontrado' : 'Revisar'));
    }
    c.append(f);
  }
  const faltan = v.insumos.filter((i) => i.estado === 'falta');
  c.append(el('h3', '', `Insumos (${v.insumos.length - faltan.length} encontrados${faltan.length ? `, ${faltan.length} nuevos` : ''})`));
  for (const i of faltan) {
    const f = el('div', 'rc-fila'); f.append(el('span', 'rc-nombre', i.nombre));
    // Una sola decisión por insumo nuevo: crearlo (escogiendo su unidad), ligarlo a uno que ya existe u omitirlo
    const s = el('select'); s.setAttribute('aria-label', `Qué hacer con ${i.nombre}`);
    s.append(new Option('Crear como insumo nuevo', 'crear'), new Option('Omitir este ingrediente', '0'));
    const og1 = document.createElement('optgroup'); og1.label = 'Es uno que ya tengo (parecidos)';
    for (const o of i.opciones) og1.append(new Option(o.nombre, String(o.id)));
    if (og1.children.length) s.append(og1);
    const og2 = document.createElement('optgroup'); og2.label = 'Es uno que ya tengo (todos)';
    for (const o of v.catalogo) og2.append(new Option(o.nombre, String(o.id)));
    s.append(og2);
    const u = el('select'); u.setAttribute('aria-label', `Unidad de ${i.nombre}`); u.title = 'Unidad en la que se controla este insumo (las recetas pueden usar otras de su misma familia)';
    for (const x of v.unidades) u.append(new Option(RC_TXT[x] || x, x));
    u.value = v.unidades.includes(i.unidad) ? i.unidad : 'pza';
    const dec = () => { rciDecisiones.insumos[i.clave] = s.value === 'crear' ? `crear:${u.value}` : Number(s.value); u.hidden = s.value !== 'crear'; };
    s.addEventListener('change', dec); u.addEventListener('change', dec); dec();
    f.append(s, u); c.append(f);
  }
  return { n: v.platillos.length, etiqueta: `Guardar ${v.platillos.length} receta${v.platillos.length === 1 ? '' : 's'}` };
}
/** Panel para decir cómo se convierte este insumo a otras medidas: cuánto pesa una pieza y cuánto pesa 1 ml (densidad). Devuelve true si guardó. */
function abrirPuentes(i) {
  return new Promise((resolver) => {
    const d = document.createElement('dialog'); d.className = 'dlg-confirmar';
    const f = el('div', 'formulario');
    f.append(el('h3', '', `Convertir «${i.nombre}» a otras medidas`));
    f.append(el('p', 'ayuda', 'Con estos datos puedes usar este insumo en recetas con cualquier unidad (tazas, ml, piezas, gramos…). Llena solo lo que necesites.'));
    const pieza = el('input'); pieza.type = 'text'; pieza.inputMode = 'decimal'; pieza.placeholder = 'Ej. 80'; pieza.value = i.pieza_gramos || '';
    const dens = el('input'); dens.type = 'text'; dens.inputMode = 'decimal'; dens.placeholder = 'Ej. 0.92'; dens.value = i.densidad || '';
    const sug = el('select'); sug.append(new Option('Sugerencias de densidad…', '')); for (const [n, v] of DENSIDADES) sug.append(new Option(`${n} · ${v}`, String(v)));
    sug.addEventListener('change', () => { if (sug.value) dens.value = sug.value; sug.value = ''; });
    const lab = (t, ...ns) => { const l = el('label', '', t); l.append(...ns); return l; };
    const err = el('p', 'msg-error'); err.setAttribute('role', 'alert');
    const no = el('button', 'btn', 'Cancelar'); no.type = 'button'; const si = el('button', 'btn principal', 'Guardar'); si.type = 'button';
    const fila = el('div', 'acciones-dialogo'); fila.append(no, si);
    f.append(lab('1 pieza pesa (gramos)', pieza), lab('1 ml pesa (gramos) · densidad', dens, sug), err, fila);
    d.append(f); document.body.append(d); d.showModal(); pieza.focus();
    const fin = (v) => { d.close(); d.remove(); resolver(v); };
    no.addEventListener('click', () => fin(false)); d.addEventListener('cancel', (e) => { e.preventDefault(); fin(false); });
    si.addEventListener('click', async () => {
      err.textContent = '';
      try {
        await enviarJson(API + 'admin/inventario.php', { accion: 'insumo_puentes', id: i.id, pieza_gramos: String(pieza.value).replace(',', '.'), densidad: String(dens.value).replace(',', '.') });
        await rcCargar(); avisar('Conversión guardada'); fin(true);
      } catch (e) { err.textContent = e.message; }
    });
  });
}


/* ======================================================================================================
   Módulos que se encienden/apagan (Ofertas, Cocina → Parrillas, Sucursales y mesas → Reservaciones y Plano).
   Cada uno vive en el «Ajustes» de su sección; apagado, su entrada desaparece del menú (los datos se conservan).
   ====================================================================================================== */
const MODS = {
  combos: { url: 'admin/combos.php', leer: (d) => ({ on: !!d.activo, puede: true }), poner: (v) => ({ accion: 'activo', activo: v }), ocultar: ['btn-combos'] },
  promos: { url: 'admin/promociones.php', leer: (d) => ({ on: !!d.activo, puede: true, modo: d.modo || 'auto' }), poner: (v) => ({ accion: 'activo', activo: v }), ocultar: ['btn-promos'] },
  horarios: { url: 'admin/horarios.php', leer: (d) => ({ on: !!d.activo, puede: !!d.puede_editar }), poner: (v) => ({ accion: 'activo', activo: v }), ocultar: ['btn-horarios'] },
  cupones: { url: 'admin/cupones.php', leer: (d) => ({ on: !!d.activo, puede: true }), poner: (v) => ({ accion: 'activo', activo: v }), ocultar: ['btn-cupones'] },
  parrillas: { url: 'admin/parrillas.php', leer: (d) => ({ on: !!d.activo, puede: true }), poner: (v) => ({ accion: 'activo', activo: v }), ocultar: ['btn-parrillas'] },
  pendiente: { url: 'admin/cocina/pantallas.php', leer: (d) => ({ on: !!d.pendiente, puede: !!d.puede }), poner: (v) => ({ pendiente: v }), ocultar: [] },
  entregadas: { url: 'admin/cocina/pantallas.php', leer: (d) => ({ on: !!d.entregadas, puede: !!d.puede }), poner: (v) => ({ entregadas: v }), ocultar: [] },
  plano: { url: 'admin/plano.php', leer: (d) => ({ on: !!d.general_activo, puede: !!d.puede_general, sid: d.sucursal }), poner: (v, m) => ({ accion: 'activar', ambito: 'general', sucursal_id: m.sid, activo: v }), ocultar: ['btn-plano'] },
};
const modEst = {};
async function modulosCargar() {
  await Promise.all(Object.entries(MODS).map(async ([k, m]) => {
    try { modEst[k] = m.leer(await pedir(API + m.url)); } catch { modEst[k] = modEst[k] || { on: true, puede: false }; }
  }));
  const off = (id, v) => { const b = $(id); if (b) b.classList.toggle('mod-off', v); };
  for (const [k, m] of Object.entries(MODS)) for (const id of m.ocultar) off(id, !modEst[k].on);
  // Conjuntos los usan Combos y Promociones: solo se esconden cuando ambos están apagados
  off('btn-conjuntos', !modEst.combos.on && !modEst.promos.on && !modEst.cupones.on);
  // el grupo Ofertas nunca se esconde entero: «Ajustes» siempre queda para volver a encender lo apagado
  for (const id of ['btn-ofertas-ajustes', 'btn-suc-ajustes']) $(id).hidden = esGerente;
}
/** ¿Algún interruptor de la lista difiere de lo guardado? */
const modSucio = (pares) => pares.some(([id, k]) => modEst[k] && $(id).checked !== modEst[k].on);
async function modGuardar(pares, errId) {
  $(errId).textContent = '';
  try {
    for (const [id, k] of pares) {
      if (!modEst[k] || $(id).checked === modEst[k].on) continue;
      await enviarJson(API + MODS[k].url, MODS[k].poner($(id).checked, modEst[k]));
    }
    await modulosCargar();
    for (const [id, k] of pares) $(id).checked = modEst[k].on;
    avisar('Ajustes guardados');
    return true;
  } catch (e) { $(errId).textContent = e.message; avisar(e.message, true); return false; }
}
function modPintar(pares) {
  for (const [id, k] of pares) {
    $(id).checked = modEst[k].on; $(id).disabled = !modEst[k].puede;
    const l = $(id).closest('label'); l.title = modEst[k].puede ? '' : 'Solo el dueño de la empresa puede cambiar esto';
  }
}
const OA = [['oa-combos', 'combos'], ['oa-promo', 'promos'], ['oa-cupon', 'cupones']];
const SA = [['sa-plano', 'plano']];
PAG['dlg-ofertas-ajustes'] = { sucio: () => modSucio(OA), guardar: () => modGuardar(OA, 'oa-error') };
PAG['dlg-suc-ajustes'] = { sucio: () => modSucio(SA), guardar: () => modGuardar(SA, 'sa-error') };
for (const [btn, dlg, pares] of [['btn-ofertas-ajustes', 'dlg-ofertas-ajustes', OA], ['btn-suc-ajustes', 'dlg-suc-ajustes', SA]]) {
  $(btn).addEventListener('click', async () => { await modulosCargar(); modPintar(pares); abrirPagina($(dlg), btn); });
  for (const [id] of pares) $(id).addEventListener('change', () => acActualizar());
}
// Ofertas → Ajustes: cómo se escoge cuando varias promociones aplican al mismo pedido
{
  const previa = PAG['dlg-ofertas-ajustes'];
  const modoSucio = () => !!modEst.promos && $('oa-modo').value !== (modEst.promos.modo || 'auto');
  PAG['dlg-ofertas-ajustes'] = { sucio: () => previa.sucio() || modoSucio(), guardar: async () => {
    const a = await previa.guardar(); if (a === false) return false;
    if (!modoSucio()) return true;
    try { await enviarJson(API + 'admin/promociones.php', { accion: 'modo', modo: $('oa-modo').value }); await modulosCargar(); return true; }
    catch (e) { $('oa-error').textContent = e.message; avisar(e.message, true); return false; }
  } };
  $('btn-ofertas-ajustes').addEventListener('click', async () => { await modulosCargar(); $('oa-modo').value = modEst.promos.modo || 'auto'; $('oa-modo').disabled = !modEst.promos.puede; $('oa-modo').dispatchEvent(new Event('change')); });
  const modoPintar = () => {
    const v = $('oa-modo').value, on = $('oa-promo').checked, puede = !modEst.promos || modEst.promos.puede;
    for (const b of $('oa-modo-seg').querySelectorAll('button')) { b.classList.toggle('on', b.dataset.v === v); b.disabled = !puede; }
    $('oa-cuerpo').classList.toggle('ja-apagado', !on);
    $('oa-modo-frase').textContent = { auto: 'Pieza por pieza gana la promoción que más ahorra; las marcadas «Exclusiva» compiten solas.', una: 'En cada pedido se aplica solo la promoción que más ahorra.', elegir: 'Si hay más de una opción, el cliente o el personal escoge cuál aplicar (o ninguna); sin elegir se aplica la mejor.' }[v] || '';
  };
  $('oa-modo-seg').addEventListener('click', (ev) => { const b = ev.target.closest('button[data-v]'); if (!b || b.disabled) return; $('oa-modo').value = b.dataset.v; $('oa-modo').dispatchEvent(new Event('change', { bubbles: true })); });
  $('oa-modo').addEventListener('change', () => { modoPintar(); acActualizar(); });
  $('oa-promo').addEventListener('change', modoPintar);
  $('btn-ofertas-ajustes').addEventListener('click', () => setTimeout(modoPintar, 0));
}
// Cocina → Ajustes: interruptor de parrillas junto a las demás reglas de cocina
{
  const CA = [['ca-parrillas', 'parrillas'], ['ca-pendiente', 'pendiente']], previa = PAG['dlg-prioridades'];
  PAG['dlg-prioridades'] = { ...previa, sucio: () => previa.sucio() || modSucio(CA), guardar: async () => { const a = await previa.guardar(); if (a === false) return false; return modGuardar(CA, 'pr-error'); } };
  $('btn-prioridades').addEventListener('click', async () => { await modulosCargar(); modPintar(CA); });
  $('ca-parrillas').addEventListener('change', () => acActualizar());
  $('ca-pendiente').addEventListener('change', () => acActualizar());
}
// Tomar pedidos → Ajustes: «Entregadas» (interruptor + quién las ve y quién las reabre)
const en = { d: null, base: '', sel: { entregadas_ver: new Set(), entregadas_reabrir: new Set() }, roles: { entregadas_ver: new Set(), entregadas_reabrir: new Set() } };
const enSnap = () => JSON.stringify([...Object.keys(en.sel).map((k) => [...en.sel[k]].sort()), ...Object.keys(en.roles).map((k) => [...en.roles[k]].sort())]);
const enSucio = () => !!en.d && enSnap() !== en.base;
async function enGuardar() {
  if (!enSucio()) return true;
  const cuerpo = { asignaciones: Object.fromEntries(Object.keys(en.sel).map((k) => [k, [...en.sel[k]]])) };
  if (en.d.puede_activar) cuerpo.asignaciones_roles = Object.fromEntries(Object.keys(en.roles).map((k) => [k, [...en.roles[k]]]));
  await enviarJson(API + 'admin/entregadas/equipo.php', cuerpo);
  en.base = enSnap();
  return true;
}
function enPintar() {
  const caja = $('te-bloques'); caja.replaceChildren();
  caja.append(
    selPermiso(en.d, en, 'entregadas_ver', 'Quién ve las entregadas', 'Ven la lista de pedidos entregados de las últimas 24 horas (en Cocina o en Tomar pedidos). El administrador y el gerente siempre pueden.'),
    selPermiso(en.d, en, 'entregadas_reabrir', 'Quién puede reabrir', 'Pueden regresar a Cocina, con prioridad, un pedido ya entregado. El tiempo de entrega original no cambia ni cuenta como un pedido nuevo en los reportes. El administrador y el gerente siempre pueden.'),
  );
}
async function enCargar() {
  en.d = null; $('te-bloques').replaceChildren();
  try {
    const d = await pedir(API + 'admin/entregadas/equipo.php');
    en.d = d;
    for (const k of Object.keys(en.sel)) { en.sel[k] = new Set(d.asignados[k] || []); en.roles[k] = new Set((d.asignados_roles || {})[k] || []); }
    en.base = enSnap(); enPintar();
  } catch { /* sin acceso: no se muestra */ }
  $('te-bloques').hidden = !$('te-activo').checked;
}
// Interfaz para levantar pedidos (Clásica, Mosaico o Panel): una por empresa; solo el administrador la cambia
const uiPed = { base: 'clasica', puede: true };
const uiActual = () => (document.querySelector('input[name="ui-ped"]:checked') || {}).value || 'clasica';
const uiSucio = () => uiPed.puede && uiActual() !== uiPed.base;
async function uiCargar() {
  try {
    const d = await pedir(API + 'admin/pedidos/interfaz.php');
    uiPed.base = d.interfaz; uiPed.puede = !!d.puede;
    for (const x of document.querySelectorAll('input[name="ui-ped"]')) { x.checked = x.value === d.interfaz; x.disabled = !d.puede; }
    $('ui-ped').title = d.puede ? '' : 'Solo el administrador de la empresa cambia la interfaz.';
  } catch { /* sin acceso */ }
}
async function uiGuardar() {
  if (!uiSucio()) return;
  await enviarJson(API + 'admin/pedidos/interfaz.php', { interfaz: uiActual() });
  uiPed.base = uiActual();
}
$('ui-ped').addEventListener('change', () => acActualizar());
// Interfaz de cocina por defecto (Clásica, Tablero o Tickets): una por empresa; solo el administrador la cambia
const ic = { base: 'clasica', puede: true };
const icActual = () => (document.querySelector('input[name="ui-coc"]:checked') || {}).value || 'clasica';
const icSucio = () => ic.puede && icActual() !== ic.base;
async function icCargar() {
  try {
    const d = await pedir(API + 'admin/cocina/interfaz.php');
    ic.base = d.interfaz; ic.puede = !!d.puede;
    for (const x of document.querySelectorAll('input[name="ui-coc"]')) { x.checked = x.value === d.interfaz; x.disabled = !d.puede; }
    $('ui-coc').title = d.puede ? '' : 'Solo el administrador de la empresa cambia la interfaz por defecto.';
  } catch { /* sin acceso */ }
}
$('ui-coc').addEventListener('change', () => acActualizar());
{
  const previaC = PAG['dlg-prioridades'];
  PAG['dlg-prioridades'] = { ...previaC, sucio: () => previaC.sucio() || icSucio(), guardar: async () => {
    const r = await previaC.guardar(); if (r === false) return false;
    if (icSucio()) { try { await enviarJson(API + 'admin/cocina/interfaz.php', { interfaz: icActual() }); ic.base = icActual(); } catch (e) { $('pr-error').textContent = e.message; return false; } }
    return r;
  } };
  $('btn-prioridades').addEventListener('click', icCargar);
}
// Interfaz de la pantalla del cliente: propia, o la misma de Tomar pedidos (interruptor en las dos pantallas, mismo valor)
const uc = { baseIgual: false, baseInterfaz: 'app', puede: true };
{
  const ops = $('uc-ops');
  const app = document.createElement('label'); app.className = 'ui-op';
  app.innerHTML = '<input type="radio" name="ui-cli" value="app"><span class="ui-vista"><span class="ui-mini ui-lista"><i></i><i></i><i></i><i></i></span><span class="ui-cuenta"></span></span><span class="ui-nom"><strong>App</strong> <span class="info-i" title="Por defecto. Estilo de las apps de comida: tipo de pedido arriba, categorías en una tira, tarjetas con foto a la derecha y barra «Ver pedido» abajo.">ⓘ</span></span>';
  ops.append(app);
  for (const l of $('ui-ped').querySelectorAll('label.ui-op')) {
    const c = l.cloneNode(true);
    c.querySelector('input').name = 'ui-cli';
    ops.append(c);
  }
}
const ucIgual = () => $('uc-igual').checked;
const ucActual = () => (document.querySelector('input[name="ui-cli"]:checked') || {}).value || 'app';
const ucSucio = () => uc.puede && (ucIgual() !== uc.baseIgual || (!ucIgual() && ucActual() !== uc.baseInterfaz));
function ucPintar() {
  const igual = ucIgual();
  $('ui-igual').checked = igual;
  for (const x of document.querySelectorAll('input[name="ui-cli"]')) {
    x.checked = x.value === (igual ? uiActual() : (uc.elegida || uc.baseInterfaz));
    x.disabled = !uc.puede || igual;
  }
  $('uc-igual').disabled = !uc.puede; $('ui-igual').disabled = !uc.puede;
  $('uc-ops').classList.toggle('apagado', igual);
  $('uc-ops').title = !uc.puede ? 'Solo el administrador de la empresa cambia la interfaz.' : igual ? 'Usa la misma interfaz que Tomar pedidos. Apaga el interruptor para elegir otra.' : '';
}
async function ucCargar() {
  try {
    const d = await pedir(API + 'admin/cliente/interfaz.php');
    uc.baseIgual = d.igual; uc.baseInterfaz = d.interfaz; uc.elegida = d.interfaz; uc.puede = !!d.puede;
    $('uc-igual').checked = d.igual;
    ucPintar();
  } catch { /* sin acceso */ }
}
async function ucGuardar(idError) {
  if (!ucSucio()) return;
  try {
    const cuerpo = { igual: ucIgual() };
    if (!ucIgual()) cuerpo.interfaz = ucActual();
    await enviarJson(API + 'admin/cliente/interfaz.php', cuerpo);
    uc.baseIgual = ucIgual(); if (!ucIgual()) { uc.baseInterfaz = ucActual(); uc.elegida = ucActual(); }
  } catch (e) { $(idError).textContent = e.message; avisar(e.message, true); throw e; }
}
$('uc-ops').addEventListener('change', (ev) => { if (ev.target.name === 'ui-cli') uc.elegida = ucActual(); acActualizar(); });
$('uc-igual').addEventListener('change', () => { ucPintar(); acActualizar(); });
$('ui-igual').addEventListener('change', () => { $('uc-igual').checked = $('ui-igual').checked; ucPintar(); acActualizar(); });
$('ui-ped').addEventListener('change', () => ucPintar());
{
  const prev = PAG['dlg-pedidos-qr'];
  PAG['dlg-pedidos-qr'] = { ...prev, sucio: () => prev.sucio() || ucSucio(), guardar: async () => {
    const a = await prev.guardar(); if (a === false) return false;
    try { await ucGuardar('uc-error'); } catch { return false; }
    return a;
  } };
  $('btn-pedidos-qr').addEventListener('click', async () => { await uiCargar(); await ucCargar(); });
}
{
  const TE = [['te-activo', 'entregadas']], previa = PAG['dlg-toma-pedidos'];
  PAG['dlg-toma-pedidos'] = { ...previa, sucio: () => previa.sucio() || modSucio(TE) || enSucio() || uiSucio() || ucSucio(), guardar: async () => {
    const a = await previa.guardar(); if (a === false) return false;
    try { await uiGuardar(); } catch (e) { $('ui-error').textContent = e.message; avisar(e.message, true); return false; }
    try { await ucGuardar('ui-error'); } catch { return false; }
    try { await enGuardar(); } catch (e) { $('te-error').textContent = e.message; avisar(e.message, true); return false; }
    return modGuardar(TE, 'te-error');
  } };
  $('btn-toma-pedidos').addEventListener('click', async () => { await modulosCargar(); modPintar(TE); await enCargar(); await uiCargar(); await ucCargar(); });
  $('te-activo').addEventListener('change', () => { $('te-bloques').hidden = !$('te-activo').checked; acActualizar(); });
}
// Cocina → Ajustes: resumen de lo elegido en los desplegables «Distribución de las comandas» y «Preparar en lote»
{
  const dlg = $('dlg-prioridades');
  const poner = (id, tx) => { const n = $(id); if (n.textContent !== tx) n.textContent = tx; };   // solo si cambió: evita que el observador se llame a sí mismo
  const resumir = () => {
    const filas = [...document.querySelectorAll('#ch-lista input[type=checkbox]')].filter((x) => x.checked).length;
    poner('ch-resumen', $('ch-general').checked ? 'Una fila con scroll · toda la empresa' : filas ? `Una fila con scroll en ${filas} sucursal${filas === 1 ? '' : 'es'}` : 'Apiladas hacia abajo');
    const c = typeof loteCats !== 'undefined' ? loteCats.size : 0, p = typeof loteProds !== 'undefined' ? loteProds.size : 0, m = typeof loteMods !== 'undefined' ? loteMods.size : 0;
    poner('lt-resumen', c || p || m ? [c ? `${c} categoría${c === 1 ? '' : 's'}` : '', p ? `${p} platillo${p === 1 ? '' : 's'} suelto${p === 1 ? '' : 's'}` : '', m ? `${m} modificador${m === 1 ? '' : 'es'}` : ''].filter(Boolean).join(' · ') : 'Ninguno');
  };
  let t = 0; const luego = () => { clearTimeout(t); t = setTimeout(resumir, 60); };
  dlg.addEventListener('change', luego); dlg.addEventListener('click', luego);
  new MutationObserver(luego).observe(dlg, { childList: true, subtree: true });
}
// los interruptores que vivían dentro de cada pantalla ahora están en Ajustes
document.head.insertAdjacentHTML('beforeend', '<style>.mod-off{display:none!important}label.switch:has(#promo-activo),label.switch:has(#cu-activo),label.switch:has(#rs-global),label.switch:has(#pa-activo),#pl-general-fila{display:none!important}</style>');
modulosCargar();
