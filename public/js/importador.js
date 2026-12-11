/* Importador estándar (Excel + ZIP opcional): todas las importaciones de Comandia se ven y se comportan igual.
 *   Plantilla → Archivos → Revisión → Importar, con el botón «Validar» arriba a la derecha que pasa a «Importar N».
 * Uso:
 *   const imp = montarImportador(contenedor, {
 *     titulo, subtitulo,
 *     plantillas: [{ texto, href, titulo? }],                     // la primera es la principal
 *     archivos: [{ clave:'planilla', etiqueta:'la planilla (.xlsx)', aceptar:'.xlsx' }, { clave:'zip', etiqueta:'el ZIP de fotos', aceptar:'.zip', opcional:true }],
 *     ayuda: ['texto o <b>html</b> corto', …], opciones: [nodo…],  // opciones: controles extra (ej. «Cargar en») sobre la zona de archivos
 *     textoValidar: 'Validar planilla',
 *     validar: async (archivos) => datos,                          // archivos = { planilla: File, zip: File|undefined }
 *     pintar: (datos, cuerpo, imp) => ({ n, etiqueta, bloquea, botones }),   // dibuja la vista previa; n = cuántos se importarán
 *     importar: async (archivos) => datos,
 *     pintarFinal: (datos, cuerpo, imp) => ({ botones }),          // dibuja el resultado final
 *     alImportar: (datos) => …                                     // ya importado (refrescar catálogos, avisar…)
 *   });
 * Devuelve { reiniciar(), error(txt), archivos(), setArchivo(clave, File) }. */
function montarImportador(cont, cfg) {
  const ET = ['Plantilla', 'Archivos', 'Revisión', 'Importar'];
  const est = { fase: 'inicio', files: {}, datos: null, extraBtn: [] };
  const raiz = el('div', 'imp');
  cont.replaceChildren(raiz);

  /* --- encabezado: título + botones de acción (arriba a la derecha) --- */
  const cab = el('div', 'imp-cab');
  const tit = el('div', 'imp-tit'); tit.append(el('h2', '', cfg.titulo)); if (cfg.subtitulo) tit.append(el('p', 'ayuda', cfg.subtitulo));
  const acc = el('div', 'imp-acc');
  cab.append(tit, acc);

  /* --- progreso --- */
  const prog = el('ol', 'imp-prog'); prog.setAttribute('aria-label', 'Progreso de la importación');
  const pasos = ET.map((t, i) => { const li = el('li', 'imp-paso'); li.append(el('span', 'imp-num', String(i + 1)), el('span', 'imp-pt', t)); prog.append(li); return li; });

  /* --- archivos (zona de arrastre) + ayuda --- */
  const zona = el('div', 'imp-zona');
  const cuerpoArch = el('div', 'imp-arch');
  const op = el('div', 'imp-opc'); for (const o of cfg.opciones || []) op.append(o);
  if (op.children.length) cuerpoArch.append(op);
  const dz = el('div', 'imp-dz'); dz.tabIndex = -1;
  const dzT = el('div', 'imp-dz-t'); const dzS = el('div', 'imp-dz-s');
  const principal = cfg.archivos[0];
  dzT.textContent = 'Suelta aquí ' + principal.etiqueta;
  const extras = cfg.archivos.slice(1);
  dzS.textContent = extras.length ? `y, si quieres, ${extras.map((a) => a.etiqueta).join(' y ')}. También puedes elegirlos desde tu equipo.` : 'También puedes elegirla desde tu equipo.';
  const btnElegir = el('button', 'btn chico', 'Elegir archivo'); btnElegir.type = 'button';
  dz.append(dzT, dzS, btnElegir);
  const filas = el('div', 'imp-filas');
  const entradas = {};
  for (const a of cfg.archivos) {
    const inp = el('input'); inp.type = 'file'; inp.accept = a.aceptar; inp.hidden = true; entradas[a.clave] = inp;
    inp.addEventListener('change', () => { if (inp.files[0]) poner(a.clave, inp.files[0]); inp.value = ''; });
  }
  const ext = (f) => '.' + (f.name.split('.').pop() || '').toLowerCase();
  const claveDe = (f) => cfg.archivos.find((a) => a.aceptar.split(',').map((x) => x.trim().toLowerCase()).includes(ext(f)))?.clave;
  function poner(clave, f) { est.files[clave] = f; irAListo(); }
  function quitar(clave) { delete est.files[clave]; if (!est.files[principal.clave]) { est.fase = 'inicio'; est.datos = null; } else irAListo(); pintarTodo(); }
  function irAListo() { est.fase = est.files[principal.clave] ? 'listo' : 'inicio'; est.datos = null; error(''); pintarTodo(); }
  btnElegir.addEventListener('click', () => entradas[principal.clave].click());
  dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('sobre'); });
  dz.addEventListener('dragleave', () => dz.classList.remove('sobre'));
  dz.addEventListener('drop', (e) => {
    e.preventDefault(); dz.classList.remove('sobre');
    const malos = [];
    for (const f of e.dataTransfer.files) { const k = claveDe(f); if (k) est.files[k] = f; else malos.push(f.name); }
    irAListo();
    if (malos.length) error(`No se puede usar: ${malos.join(', ')}. Solo se aceptan ${cfg.archivos.map((a) => a.aceptar).join(' y ')}.`);
  });
  const ayuda = el('aside', 'imp-ayuda');
  ayuda.append(el('h3', '', '¿Primera vez?'));
  (cfg.plantillas || []).forEach((p, i) => { const a = el('a', 'btn chico' + (i === 0 ? '' : ' imp-sec'), p.texto); a.href = p.href; a.download = ''; if (p.titulo) a.title = p.titulo; ayuda.append(a); });
  if ((cfg.ayuda || []).length) { const ul = el('ul', 'imp-tips'); for (const t of cfg.ayuda) { const li = el('li'); li.innerHTML = t; ul.append(li); } ayuda.append(ul); }
  cuerpoArch.append(dz, filas);
  zona.append(cuerpoArch, ayuda);

  /* --- resultado --- */
  const res = el('div', 'imp-res');
  const err = el('p', 'msg-error'); err.setAttribute('role', 'alert');
  raiz.append(cab, prog, zona, res, err, ...Object.values(entradas));
  function error(t) { err.textContent = t || ''; }

  function boton(texto, fn, clase = 'btn') { const b = el('button', clase, texto); b.type = 'button'; if (fn) b.addEventListener('click', fn); return b; }

  function pintarFilas() {
    filas.replaceChildren();
    for (const a of cfg.archivos) {
      const f = est.files[a.clave];
      const fila = el('div', 'imp-fila' + (f ? ' lleno' : ''));
      if (f) {
        fila.append(el('span', 'imp-tick', '✓'), el('span', 'imp-nom', f.name), el('span', 'imp-peso', (f.size / 1024 < 1024 ? Math.max(1, Math.round(f.size / 1024)) + ' KB' : (f.size / 1048576).toFixed(1) + ' MB')));
        const x = boton('✕', () => quitar(a.clave), 'btn imp-x'); x.title = 'Quitar'; x.setAttribute('aria-label', 'Quitar ' + f.name); fila.append(x);
      } else {
        fila.append(el('span', 'imp-nom hueco', a.opcional ? `Sin ${a.etiqueta.replace(/^el |^la /, '')} · puedes agregarlo después` : `Falta ${a.etiqueta}`));
        if (a !== principal) fila.append(boton('Elegir', () => entradas[a.clave].click(), 'btn chico'));
      }
      filas.append(fila);
    }
  }

  function pintarProgreso() {
    const act = { inicio: 1, listo: 2, revisando: 2, validado: 3, importando: 3, hecho: 4 }[est.fase];
    pasos.forEach((li, i) => { li.className = 'imp-paso ' + (i < act ? 'hecho' : i === act ? 'act' : 'pend'); li.querySelector('.imp-num').textContent = i < act ? '✓' : String(i + 1); if (i === act) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current'); });
    if (est.fase === 'hecho') pasos[3].className = 'imp-paso hecho', pasos[3].querySelector('.imp-num').textContent = '✓';
  }

  function pintarAcciones() {
    acc.replaceChildren();
    const f = est.fase;
    const val = boton(f === 'revisando' ? 'Revisando…' : (cfg.textoValidar || 'Validar planilla'), validar, 'btn principal');
    if (f === 'inicio') { val.disabled = true; val.title = `Elige ${principal.etiqueta} para poder validarla`; acc.append(val); }
    else if (f === 'listo' || f === 'revisando') { val.disabled = f === 'revisando'; acc.append(val); }
    else if (f === 'validado' || f === 'importando') {
      acc.append(boton('Cambiar archivos', () => { est.fase = 'listo'; est.datos = null; pintarTodo(); }, 'btn'));
      for (const b of est.extraBtn) acc.append(b);
      const r = est.resumen || { n: 0 };
      const imp = boton(f === 'importando' ? 'Importando… (puede tardar con muchas fotos)' : (r.etiqueta || `Importar ${r.n}`), importar, 'btn principal');
      if (f === 'importando' || r.bloquea || !(r.n > 0)) { imp.disabled = true; if (f !== 'importando') imp.title = r.bloquea ? 'Corrige los errores marcados y valida de nuevo' : 'No hay nada que importar'; }
      acc.append(imp);
    } else if (f === 'hecho') {
      for (const b of est.extraBtn) acc.append(b);
      acc.append(boton('Nueva importación', reiniciar, 'btn principal'));
    }
  }

  function pintarResultado() {
    res.replaceChildren();
    if (est.fase === 'inicio' || est.fase === 'listo' || est.fase === 'revisando') {
      const v = el('div', 'imp-vacio'); v.append(el('strong', '', 'La vista previa aparecerá aquí'), el('span', '', 'No se guarda nada hasta que confirmes la importación.')); res.append(v);
    }
  }

  function pintarTodo() { pintarFilas(); pintarProgreso(); pintarAcciones(); if (['inicio', 'listo', 'revisando'].includes(est.fase)) pintarResultado(); zona.classList.toggle('imp-compacta', ['validado', 'importando', 'hecho'].includes(est.fase)); }

  async function validar() {
    error(''); est.fase = 'revisando'; pintarTodo();
    try {
      est.datos = await cfg.validar(est.files);
      est.fase = 'validado'; res.replaceChildren();
      est.resumen = cfg.pintar(est.datos, res, api) || { n: 0 }; est.extraBtn = est.resumen.botones || [];
    } catch (e) { est.fase = 'listo'; error(e.message); }
    pintarTodo();
    if (est.fase === 'validado') res.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
  async function importar() {
    error(''); est.fase = 'importando'; pintarAcciones(); pintarProgreso();
    try {
      const d = await cfg.importar(est.files);
      est.fase = 'hecho'; res.replaceChildren();
      const fin = (cfg.pintarFinal && cfg.pintarFinal(d, res, api)) || {}; est.extraBtn = fin.botones || [];
      if (cfg.alImportar) await cfg.alImportar(d);
    } catch (e) { est.fase = 'validado'; error(e.message); }
    pintarTodo();
  }
  function reiniciar() { est.fase = 'inicio'; est.files = {}; est.datos = null; est.extraBtn = []; est.resumen = null; error(''); pintarTodo(); }

  const api = { reiniciar, revalidar: () => validar(), error, archivos: () => ({ ...est.files }), setArchivo: (k, f) => poner(k, f), invalidar: () => { if (est.fase === 'validado') { est.fase = 'listo'; est.datos = null; pintarTodo(); } } };
  pintarTodo();
  return api;
}

/* Piezas de vista previa que comparten todas las importaciones */
const impChip = (texto, tipo = 'ok') => el('span', 'imp-chip imp-' + tipo, texto);
function impResumen(chips) { const d = el('div', 'imp-resumen'); for (const [t, k] of chips) d.append(impChip(t, k)); return d; }
/** Tabla de vista previa: cols = ['Platillo', …]; filas = [[celda|texto, …], …] ; max = cuántas filas se muestran. */
function impTabla(cols, filas, max = 50) {
  const t = el('div', 'imp-tabla'); t.style.setProperty('--cols', cols.length);
  const h = el('div', 'imp-tr imp-th'); for (const c of cols) h.append(el('span', '', c)); t.append(h);
  for (const f of filas.slice(0, max)) { const r = el('div', 'imp-tr'); for (const c of f) r.append(c instanceof Node ? c : el('span', '', String(c ?? ''))); t.append(r); }
  if (filas.length > max) t.append(el('div', 'imp-mas', `… y ${filas.length - max} fila${filas.length - max === 1 ? '' : 's'} más`));
  return t;
}
/** Bloque de avisos o errores (con sus líneas). tipo: 'error' | 'aviso' */
function impBloque(titulo, tipo, lineas) { const b = el('div', 'imp-bloque imp-b-' + tipo); b.append(el('strong', '', titulo)); const ul = el('ul'); for (const l of lineas) ul.append(el('li', '', l)); b.append(ul); return b; }

/**
 * «Faltan en el sistema»: lo que la planilla nombra y todavía no existe (modificador, parrilla…).
 * Estándar de todas las importaciones: el servidor manda `faltantes` + `faltantes_def` (los campos de cada tipo, con sus
 * obligatorios) y esta ventana se arma sola. Al crear, se vuelve a validar el mismo archivo.
 *   datos.faltantes_def[tipo] = { etiqueta, plural, puede, porque, campos: [{ clave, etiqueta, obligatorio, tipo, opciones, crearOpcion, porDefecto, ayuda }] }
 *   opts.sucursal() → id de sucursal destino (o '')
 */
function impFaltantes(datos, cuerpo, imp, opts = {}) {
  const lista = datos.faltantes || [];
  if (!lista.length) return;
  const porTipo = new Map();
  for (const f of lista) { if (!porTipo.has(f.tipo)) porTipo.set(f.tipo, []); porTipo.get(f.tipo).push(f); }
  const caja = el('div', 'imp-bloque imp-b-aviso imp-falta');
  caja.append(el('strong', '', 'Faltan en el sistema'));
  caja.append(el('p', 'ayuda', 'La planilla nombra cosas que todavía no existen. Puedes crearlas aquí mismo y se vuelve a validar solo.'));
  for (const [tipo, items] of porTipo) {
    const def = datos.faltantes_def[tipo];
    const fila = el('div', 'imp-falta-fila');
    const nombres = items.map((i) => `${i.nombre}${i.filas > 1 ? ` (${i.filas} filas)` : ''}`).join(', ');
    fila.append(el('span', 'imp-falta-t', `${items.length} ${items.length === 1 ? def.etiqueta : def.plural}: `), el('span', '', nombres));
    const b = el('button', 'btn principal', `Crear ${items.length} ${items.length === 1 ? def.etiqueta : def.plural}…`); b.type = 'button';
    if (!def.puede) { b.disabled = true; b.title = def.porque || 'No tienes permiso para crearlo.'; }
    b.addEventListener('click', () => dialogoFaltantes(def, items, imp, opts));
    fila.append(b);
    caja.append(fila);
  }
  cuerpo.append(caja);
}

function dialogoFaltantes(def, items, imp, opts) {
  const d = document.createElement('dialog'); d.className = 'dlg-confirmar dlg-faltantes';
  d.append(el('h3', '', `Crear ${def.plural}`));
  const campos = def.campos;
  const lista = el('div', 'falta-lista'); lista.style.setProperty('--cols', campos.length);
  const cab = el('div', 'falta-tr falta-th');
  for (const c of campos) { const t = el('span', '', c.etiqueta + (c.obligatorio ? ' *' : '')); if (c.ayuda) { const i = el('span', 'info-i', 'ⓘ'); i.title = c.ayuda; t.append(' ', i); } cab.append(t); }
  cab.append(el('span', ''));
  lista.append(cab);
  const filas = [];
  const errGlobal = el('p', 'confirmar-error');
  const anadirOpcion = (sel, texto, elegir) => { const o = new Option(texto, texto); sel.insertBefore(o, sel.querySelector('option[data-nueva]')); if (elegir) sel.value = texto; };
  for (const it of items) {
    const tr = el('div', 'falta-tr'); const ent = {};
    for (const c of campos) {
      let inp;
      if (c.tipo === 'catalogo') {
        inp = el('select');
        inp.append(new Option('Elige…', ''));
        for (const o of c.opciones || []) inp.append(new Option(o, o));
        const n = new Option(c.crearOpcion || '＋ Agregar…', '__nueva'); n.dataset.nueva = '1'; inp.append(n);
        inp.dataset.nuevas = '';
        // Si los platillos que lo piden exigen elegir de una sección (ej. «Carne a elegir»), esa es la que se propone
        if (c.clave === 'grupo' && it.seccion && (c.opciones || []).includes(it.seccion)) inp.value = it.seccion;
        inp.addEventListener('change', async () => {
          if (inp.value === '__nueva') {
            // «＋ Agregar…» abre el formulario COMPLETO de ese registro (ver ALTAS en comun.js) y lo crea ahí mismo
            inp.value = '';
            const creado = c.alta ? await abrirAlta(c.alta, {}) : null;
            if (creado) { if (opts.alCrear) opts.alCrear(c.alta, [creado.nombre]); for (const f of filas) { const s2 = f.ent[c.clave]; if (s2 && ![...s2.options].some((o) => o.value === creado.nombre)) anadirOpcion(s2, creado.nombre, false); } inp.value = creado.nombre; }
          }
          // Lo que elijas en la primera fila se propone en las que sigan vacías
          if (inp.value) for (const f of filas) { const s = f.ent[c.clave]; if (s && s !== inp && !s.value) s.value = inp.value; }
        });
      } else {
        inp = el('input'); inp.type = 'text'; inp.autocomplete = 'off';
        if (c.tipo === 'precio') { inp.inputMode = 'decimal'; inp.placeholder = '0'; }
        inp.value = c.clave === 'nombre' ? it.nombre : (c.porDefecto || '');
      }
      inp.setAttribute('aria-label', c.etiqueta);
      ent[c.clave] = inp; tr.append(inp);
    }
    const quitar = el('button', 'btn-icono', '✕'); quitar.type = 'button'; quitar.title = 'No crear este'; quitar.setAttribute('aria-label', 'No crear este');
    const reg = { it, ent, tr, msg: el('div', 'falta-msg'), quitado: false };
    quitar.addEventListener('click', () => { reg.quitado = true; tr.hidden = true; reg.msg.hidden = true; });
    tr.append(quitar);
    lista.append(tr);
    if (it.seccion) { const h = el('div', 'falta-aviso falta-nota', `ⓘ Los platillos que lo usan piden elegir de la sección «${it.seccion}»: por eso se propone ese tipo.`); lista.append(h); }
    if (it.parecido) { const a = el('div', 'falta-aviso', `⚠ Se parece a «${it.parecido}», que ya existe. Si fue un error de escritura, corrige tu planilla y no lo crees (✕).`); lista.append(a); reg.aviso = a; }
    lista.append(reg.msg);
    filas.push(reg);
  }
  d.append(lista, errGlobal);
  const bts = el('div', 'confirmar-botones');
  const bNo = el('button', 'btn', 'Cancelar'); bNo.type = 'button';
  const bSi = el('button', 'btn principal', 'Crear y validar de nuevo'); bSi.type = 'button';
  bts.append(bNo, bSi); d.append(bts);
  bNo.addEventListener('click', () => d.close());
  bSi.addEventListener('click', async () => {
    errGlobal.textContent = '';
    const activos = filas.filter((f) => !f.quitado);
    if (!activos.length) { d.close(); return; }
    let falta = false;
    for (const f of activos) {
      f.msg.textContent = '';
      for (const c of campos) { const v = f.ent[c.clave].value.trim(); const mal = c.obligatorio && (v === '' || v === '__nueva'); f.ent[c.clave].classList.toggle('mal', mal); if (mal) falta = true; }
    }
    if (falta) { errGlobal.textContent = 'Completa los campos marcados con *.'; return; }
    bSi.disabled = true; bSi.textContent = 'Creando…';
    const envio = activos.map((f) => {
      const datos = {};
      for (const c of campos) {
        datos[c.clave] = f.ent[c.clave].value.trim();
        if (c.tipo === 'catalogo' && (f.ent[c.clave].dataset.nuevas || '').split('|').includes(datos[c.clave])) datos[c.clave + '_nuevo'] = true;
      }
      if (datos.grupo_nuevo === undefined && datos.grupo !== undefined && (f.ent.grupo.dataset.nuevas || '').split('|').includes(datos.grupo)) datos.grupo_nuevo = true;
      return { tipo: def.tipo, datos };
    });
    try {
      const r = await enviarJson(API + 'admin/faltantes-crear.php', { items: envio, sucursal: opts.sucursal ? opts.sucursal() : '' });
      if (r.errores.length) {
        for (const e of r.errores) { const f = activos[e.indice]; f.msg.textContent = '⛔ ' + e.mensaje; }
        const malos = new Set(r.errores.map((e) => e.indice));
        activos.forEach((f, i) => { if (!malos.has(i)) { f.quitado = true; f.tr.hidden = true; } });
        errGlobal.textContent = `${r.creados} creado${r.creados === 1 ? '' : 's'}. Corrige los que quedan y vuelve a intentar.`;
        bSi.disabled = false; bSi.textContent = 'Crear y validar de nuevo';
        if (r.creados) { const malos2 = new Set(r.errores.map((e) => e.indice)); if (opts.alCrear) opts.alCrear(def.tipo, envio.filter((_, i) => !malos2.has(i)).map((x) => x.datos.nombre)); if (typeof cargarCatalogo === 'function') cargarCatalogo(); }
        return;
      }
      d.close();
      if (opts.alCrear) opts.alCrear(def.tipo, envio.map((x) => x.datos.nombre));
      if (typeof cargarCatalogo === 'function') await cargarCatalogo();
      if (typeof avisar === 'function') avisar(`Listo: ${r.creados} ${r.creados === 1 ? def.etiqueta : def.plural} creado${r.creados === 1 ? '' : 's'}`);
      imp.revalidar();
    } catch (e) { errGlobal.textContent = e.message; bSi.disabled = false; bSi.textContent = 'Crear y validar de nuevo'; }
  });
  d.addEventListener('close', () => d.remove());
  document.body.append(d); d.showModal();
  const primero = d.querySelector('input,select'); if (primero) primero.focus();
}
