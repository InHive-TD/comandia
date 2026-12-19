/* Código de colores y medidas de las órdenes de Cocina.
   - En la pantalla de Cocina: aplica lo guardado (cada minuto y al volver a la pestaña).
   - En el panel (Cocina → Ajustes): editor con vista previa en vivo. Se carga después de admin.js. */
(() => {
  const DEF = { aqui: '#5aa878', llevar: '#3f8fcb', recoger: '#7b4fb8', domicilio: '#34d399', combo: '#e8741a', modificado: '#7a3db8', prioridad: '#ff7a30', prioridad_cinta: '#c8261a', urgente: '#c8261a', espera_ok: '#1e9e6a', espera_media: '#ff7a30', espera_larga: '#c8261a', preparando: '#ff7a30', listo: '#2f8f4e', agenda: '#0f766e', notas: '#fff0b3', carril_aqui: '#5aa878', carril_llevar: '#3f8fcb' };
  const MED = { ancho: 320, franja: 6, aro: 4, radio: 10, separacion: 14, escala: 100, turno: 100, cliente: 100, platillo: 100, tiempo: 100, etiquetas: 100, notas: 100 };
  const mix = (c, p, con = 'white') => `color-mix(in srgb, ${c} ${p}%, ${con})`;

  const TIPOS = ['aqui', 'llevar', 'recoger', 'domicilio'];
  const AUTO_SOLIDO = ['combo', 'modificado', 'prioridad_cinta', 'agenda', 'preparando', 'notas', 'carril_aqui', 'carril_llevar'];   // donde el color es el fondo sólido del texto
  const SEL_AUTO = { modificado: (p) => `${p}.cinta-agregado.cinta-mod` };   // del pedido modificado, solo la cinta es sólida; la banda es un tinte
  const oscuro = (h, pct) => { const n = parseInt(String(h).slice(1), 16), f = 1 - pct / 100, v = [n >> 16, (n >> 8) & 255, n & 255].map((x) => Math.round(x * f)); return '#' + v.map((x) => x.toString(16).padStart(2, '0')).join(''); };
  const contraste = (h) => { const n = parseInt(String(h).slice(1), 16); return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) > 165 ? '#1b1b1b' : '#ffffff'; };
  /** Dónde se pinta el color del texto de cada fila de «Colores». */
  const SEL_TXT = {
    aqui: (p) => `${p}.comanda[data-tipo="aqui"]:not(.todo-listo):not(.parte-lista) :is(.com-cliente,.com-turno,.com-tipo)`,
    llevar: (p) => `${p}.comanda[data-tipo="llevar"]:not(.todo-listo):not(.parte-lista) :is(.com-cliente,.com-turno,.com-tipo)`,
    recoger: (p) => `${p}.comanda[data-tipo="recoger"]:not(.todo-listo):not(.parte-lista) :is(.com-cliente,.com-turno,.com-tipo)`,
    domicilio: (p) => `${p}.comanda[data-tipo="domicilio"]:not(.todo-listo):not(.parte-lista) :is(.com-cliente,.com-turno,.com-tipo)`,
    combo: (p) => `${p}.combo-bloque-cab`,
    modificado: (p) => `${p}.cinta-agregado.cinta-mod,${p}.com-modificado`,
    prioridad_cinta: (p) => `${p}.cinta-agregado:not(.cinta-mod):not(.cinta-agenda)`,
    agenda: (p) => `${p}.cinta-agregado.cinta-agenda`,
    preparando: (p) => `${p}.it.estado-preparando .est`,
    espera_ok: (p) => `${p}.comanda:not(.espera-media):not(.espera-larga) .com-espera:not([class*="rest-"])`,
    espera_media: (p) => `${p}.comanda.espera-media .com-espera:not([class*="rest-"])`,
    espera_larga: (p) => `${p}.comanda.espera-larga .com-espera:not([class*="rest-"])`,
    listo: (p) => `${p}.comanda.todo-listo .com-cab,${p}.comanda.parte-lista .com-cab,${p}.comanda.todo-listo .com-cab :is(.com-cliente,.com-turno),${p}.comanda.parte-lista .com-cab :is(.com-cliente,.com-turno)`,
    notas: (p) => `${p}.com-notas`,
    carril_aqui: (p) => `${p}.carril.aqui .carril-titulo`,
    carril_llevar: (p) => `${p}.carril.llevar .carril-titulo`,
  };

  /** Reglas CSS de lo que se apartó de fábrica. `p` es el ámbito: '' en Cocina, '.apv ' en la vista previa. */
  function apReglas(cfg, p = '') {
    const c = cfg.colores || {}, m = cfg.medidas || {}, r = [];
    const tablero = p === '';
    for (const t of ['aqui', 'llevar', 'recoger', 'domicilio']) if (c[t]) r.push(`${p}.comanda[data-tipo="${t}"]{--tc:${c[t]}}`);
    if (c.aqui) r.push(`${p}.comanda.aqui{border-color:${mix(c.aqui, 35)};border-top-color:${c.aqui};background:${mix(c.aqui, 9)}}`);
    if (c.llevar) r.push(`${p}.comanda.llevar{border-color:${mix(c.llevar, 35)};border-top-color:${c.llevar};background:${mix(c.llevar, 9)}}${p}.carril.llevar .carril-titulo,${p}.chip-mod.llevar{background:${c.llevar}}`);
    if (c.recoger) r.push(`${p}.comanda.recoger{border-color:${mix(c.recoger, 35)};border-top-color:${c.recoger};background:${mix(c.recoger, 9)}}`);
    if (c.domicilio) r.push(`${p}.com-tipo.domicilio{border-color:${c.domicilio};background:${mix(c.domicilio, 12)};color:${mix(c.domicilio, 40, 'black')}}`);
    if (c.carril_aqui) r.push(`${p}.carril.aqui .carril-titulo{background:${c.carril_aqui}}`);
    if (c.carril_llevar) r.push(`${p}.carril.llevar .carril-titulo{background:${c.carril_llevar}}`);
    if (c.combo) r.push(`${p}.combo-bloque{border-color:${c.combo}}${p}.combo-bloque-cab{background:${c.combo}}`);
    if (c.modificado) r.push(`${p}.cinta-agregado.cinta-mod{background:${c.modificado}}${p}.com-modificado{background:${mix(c.modificado, 16)};color:${mix(c.modificado, 45, 'black')}}`);
    if (c.prioridad_cinta) r.push(`${p}.cinta-agregado:not(.cinta-mod):not(.cinta-agenda){background:${c.prioridad_cinta}}`);
    if (c.modificado || c.prioridad || c.urgente || m.aro !== undefined) {
      const a = m.aro ?? MED.aro, i = Math.max(1, Math.round(a * 0.75)), o = Math.round(a * 1.75);
      const M = c.modificado || DEF.modificado, P = c.prioridad || 'var(--color-amarillo)', U = c.urgente || DEF.urgente;
      r.push(`${p}.comanda.modificado{box-shadow:0 0 0 ${a}px ${M}}${p}.comanda.prioritaria{box-shadow:0 0 0 ${a}px ${P}}${p}.comanda.urgente{box-shadow:0 0 0 ${a}px ${U}}`
        + `${p}.comanda.modificado.urgente{box-shadow:0 0 0 ${i}px ${M},0 0 0 ${o}px ${U}}${p}.comanda.modificado.prioritaria{box-shadow:0 0 0 ${i}px ${M},0 0 0 ${o}px ${P}}`);
    }
    for (const [k, clase] of [['espera_ok', ''], ['espera_media', '.espera-media'], ['espera_larga', '.espera-larga']]) {
      if (!c[k]) continue;
      r.push(`${p}.comanda${clase}{--franja:${c[k]}}${p}${clase ? clase.slice(0) + ' ' : ''}.com-espera:not([class*="rest-"]){background:${mix(c[k], 18)};color:${mix(c[k], 45, 'black')}}`);
    }
    if (c.preparando) r.push(`${p}.it.estado-preparando{background:${mix(c.preparando, 20)};border-color:${c.preparando}}${p}.it.estado-preparando .est{background:${c.preparando}}`);
    if (c.listo) r.push(`${p}.comanda.completo{box-shadow:0 0 0 3px ${c.listo}}${p}.comanda.todo-listo .com-cab{background:${mix(c.listo, 30)}}${p}.comanda.parte-lista .com-cab{background:${mix(c.listo, 14)};border-bottom-color:${c.listo}}`);
    if (c.agenda) r.push(`${p}.cinta-agregado.cinta-agenda{background:${c.agenda}}`);
    if (c.notas) r.push(`${p}.com-notas{background:${c.notas}}`);
    if (m.franja !== undefined) r.push(`${p}.comanda{border-top-width:${m.franja}px}`);
    if (m.radio !== undefined) r.push(`${p}.comanda{border-radius:${m.radio}px}`);
    if (tablero && m.ancho !== undefined) r.push(`.tablero:not(.carriles):not(.alt-tablero){grid-template-columns:repeat(auto-fill,minmax(min(100%,${m.ancho}px),1fr))}`);
    if (tablero && m.separacion !== undefined) r.push(`.tablero{gap:${m.separacion}px}`);
    if (tablero && m.escala !== undefined) r.push(`html{font-size:${m.escala}%}`);
    if (m.turno !== undefined) r.push(`${p}.com-turno{zoom:${m.turno / 100}}`);
    if (m.cliente !== undefined) r.push(`${p}.com-cliente{zoom:${m.cliente / 100}}`);
    if (m.platillo !== undefined) r.push(`${p}.it{zoom:${m.platillo / 100}}`);
    if (m.tiempo !== undefined) r.push(`${p}.com-espera{zoom:${m.tiempo / 100}}`);
    if (m.etiquetas !== undefined) r.push(`${p}.com-tipo,${p}.chip-mesa{zoom:${m.etiquetas / 100}}`);
    if (m.notas !== undefined) r.push(`${p}.com-notas{zoom:${m.notas / 100}}`);
    const tx = cfg.texto || {}, solido = ['B', 'D'].includes(cfg.estilo_tipo || 'D');
    for (const k of Object.keys(SEL_TXT)) {
      let fijo = tx[k] || '';
      if (!fijo && c[k] && (AUTO_SOLIDO.includes(k) || (solido && TIPOS.includes(k)))) fijo = contraste(c[k]);
      if (fijo) r.push(`${(SEL_AUTO[k] || SEL_TXT[k])(p)}{color:${fijo}!important}`);
    }
    if (cfg.animaciones === false) r.push(`${p}.comanda.recien{animation:none}`);
    return r.join('\n');
  }
  function aplicar(cfg) {
    let s = document.getElementById('ap-cocina-css');
    if (!s) { s = document.createElement('style'); s.id = 'ap-cocina-css'; document.head.append(s); }
    s.textContent = apReglas(cfg);
    document.documentElement.dataset.estTipo = cfg.estilo_tipo || 'D';   // cómo se marca el tipo de pedido (A, B, C, D o actual)
  }

  /* ---------------- Pantalla de Cocina ---------------- */
  if (document.getElementById('tablero')) {
    const cargar = async () => { try { const r = await pedir(API + 'admin/cocina/apariencia.php'); aplicar(r.cfg); } catch { /* sin sesión todavía */ } };
    cargar(); setInterval(cargar, 60000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) cargar(); });
    window.recargarAparienciaCocina = cargar;
    return;
  }

  /* ---------------- Editor en el panel ---------------- */
  const cont = document.getElementById('ap-cocina'); if (!cont) return;
  const ETQ = [
    ['aqui', 'Comer aquí', 'Borde, franja y fondo de las órdenes para comer aquí.'],
    ['llevar', 'Para llevar', 'Borde, fondo y título de la columna de las órdenes para llevar.'],
    ['recoger', 'Recoger', 'Órdenes que el cliente pasa a recoger.'],
    ['domicilio', 'A domicilio', 'Etiqueta de las órdenes a domicilio.'],
    ['combo', 'Combo', 'Marco y etiqueta que rodea los platillos de un combo.'],
    ['modificado', 'Pedido modificado', 'Aro de la orden, banda «Modificado» y cinta.'],
    ['prioridad', 'Prioridad o reabierto · aro', 'Aro alrededor de la orden marcada como prioridad o reabierta.'],
    ['prioridad_cinta', 'Prioridad o reabierto · cinta', 'Cinta fija arriba de la orden («★ PRIORIDAD · REABIERTO»).'],
    ['urgente', 'Urgente', 'Aro cuando falta poco o ya va atrasada. Los minutos se ajustan en «Prioridad y tiempos».'],
    ['espera_ok', 'Tiempo · en tiempo', 'Franja y marcador mientras la orden va bien de tiempo.'],
    ['espera_media', 'Tiempo · por pasarse', 'Cuando pasa del primer aviso de «Prioridad y tiempos».'],
    ['espera_larga', 'Tiempo · atrasada', 'Cuando pasa del segundo aviso.'],
    ['preparando', 'Platillo en preparación', 'Fondo del platillo que ya se empezó.'],
    ['listo', 'Parte lista o todo listo', 'Verde de la cabecera y del aro cuando ya está lista.'],
    ['agenda', 'Pedido agendado', 'Cinta «Para las…» de pedidos programados.'],
    ['notas', 'Notas del pedido', 'Fondo del recuadro de notas.'],
    ['carril_aqui', 'Columna · Comer aquí', 'Título de la columna de las órdenes para comer aquí (interfaz por columnas).'],
    ['carril_llevar', 'Columna · Para llevar', 'Título de la columna de las órdenes para llevar. Si no lo cambias, usa el color de «Para llevar».'],
  ];
  const TXT = [
    ['escala', 'Todo el texto de Cocina', 'Agranda o achica toda la pantalla de Cocina de una vez (órdenes, botones y títulos).'],
    ['turno', 'Número de turno', 'Tamaño del #turno de cada orden.'],
    ['cliente', 'Nombre del cliente', ''],
    ['platillo', 'Platillos y cantidades', 'Qué tan grande se lee cada platillo con su cantidad. Es lo más importante para leer a distancia.'],
    ['tiempo', 'Minutos de espera', 'El tiempo que aparece arriba a la derecha de cada orden.'],
    ['etiquetas', 'Etiquetas (Llevar, mesa…)', 'Las etiquetas del tipo de orden y de la mesa.'],
    ['notas', 'Notas del pedido', 'El recuadro con las notas del cliente.'],
  ];
  const MEDS = [
    ['ancho', 'Ancho mínimo de la orden', 'px', 'Cuántas caben por fila (Clásica y Tickets). Más ancho, menos órdenes a la vez.'],
    ['franja', 'Franja de arriba', 'px', 'Grosor de la franja de color del tipo de orden y del tiempo.'],
    ['aro', 'Aro de estado', 'px', 'Grosor del aro de modificado, prioridad y urgente.'],
    ['radio', 'Esquinas redondeadas', 'px', '0 para esquinas rectas.'],
    ['separacion', 'Separación entre órdenes', 'px', ''],
  ];
  const ap = { cfg: { colores: {}, texto: {}, medidas: {}, animaciones: true, estilo_tipo: 'D' }, base: '', ver: { tipo: 'aqui', espera: 'ok', combo: true, modificado: false, prioridad: false, urgente: false, agenda: false, notas: true, prep: true, listo: false } };
  const snap = () => JSON.stringify(ap.cfg);
  const tip = (t) => { const s = el('span', 'tip', 'i'); s.tabIndex = 0; s.dataset.tip = t; return s; };

  function vista() {
    const v = ap.ver, caja = $('ap-prev'); caja.replaceChildren();
    const tarj = el('article', 'comanda ' + (v.tipo === 'aqui' ? 'aqui' : 'llevar') + (v.tipo === 'recoger' ? ' recoger' : '') + ' espera-' + (v.espera === 'ok' ? 'ok' : v.espera === 'media' ? 'media' : 'larga') + (v.modificado ? ' modificado' : '') + (v.prioridad ? ' prioritaria' : '') + (v.urgente ? ' urgente' : '') + (v.listo ? ' todo-listo completo' : ''));
    tarj.dataset.tipo = v.tipo;
    if (v.prioridad) tarj.append(Object.assign(el('div', 'cinta-agregado', '★ PRIORIDAD · REABIERTO')));
    if (v.agenda) tarj.append(el('div', 'cinta-agregado cinta-agenda', '🕒 Para las 2:30 pm'));
    const cab = el('div', 'com-cab'); const izq = el('div', 'com-izq'); izq.append(el('div', 'com-cliente', 'Ana López'));
    const dat = el('div', 'com-datos'); const idl = el('span', 'com-id'); idl.append(el('span', 'com-turno', '#042'));
    if (v.tipo !== 'aqui') idl.append(el('span', 'com-tipo ' + v.tipo, { llevar: 'Llevar', recoger: 'Recoger', domicilio: 'A domicilio' }[v.tipo]));
    dat.append(idl);
    izq.append(dat); const esp = el('div', 'com-espera'); esp.append(el('span', 'com-min', v.espera === 'ok' ? '4 min' : v.espera === 'media' ? '12 min' : '21 min'));
    cab.append(izq, esp); tarj.append(cab);
    if (v.modificado) tarj.append(el('div', 'com-modificado', '✎ Modificado · 2:12 pm'));
    if (v.notas) tarj.append(el('div', 'com-notas', 'Sin cebolla, salsa aparte'));
    const items = el('div', 'com-items');
    if (v.combo) { const b = el('div', 'combo-bloque'); b.append(el('div', 'combo-bloque-cab', '1× Combo familiar'), el('div', 'it', '2 × Taco al pastor'), el('div', 'it', '1 × Orden de papas')); items.append(b); }
    const q = el('div', 'it' + (v.prep ? ' estado-preparando' : ''), '1 × Quesadilla'); if (v.prep) q.append(el('span', 'est', 'Preparando')); items.append(q, el('div', 'it', '2 × Agua de horchata'));
    tarj.append(items); caja.append(tarj);
    let s = document.getElementById('ap-prev-css'); if (!s) { s = document.createElement('style'); s.id = 'ap-prev-css'; document.head.append(s); }
    s.textContent = apReglas(ap.cfg, '.apv ');
    const dv = document.querySelector('#ap-cocina .ap-der'); if (dv) dv.dataset.estTipo = ap.cfg.estilo_tipo || 'D';
    esquema();
  }

  /** Esquema de cómo se reparten las órdenes según la interfaz de cocina elegida (usa los colores y la forma actuales). */
  const interfazVista = () => (document.querySelector('input[name="ui-coc"]:checked') || {}).value || 'clasica';
  function esquema() {
    const caja = document.getElementById('ap-esq'); if (!caja) return;
    const c = ap.cfg.colores, m = ap.cfg.medidas, tipos = { aqui: c.aqui || DEF.aqui, llevar: c.llevar || DEF.llevar, recoger: c.recoger || DEF.recoger };
    const tiempos = { ok: c.espera_ok || DEF.espera_ok, media: c.espera_media || DEF.espera_media, larga: c.espera_larga || DEF.espera_larga };
    const mini = (tipo, t) => { const x = el('i', 'ap-mini'); x.style.cssText = `border:1px solid ${mix(tipos[tipo], 35)};border-top:${Math.min(m.franja ?? MED.franja, 9)}px solid ${tiempos[t]};background:${mix(tipos[tipo], 9)};border-radius:${Math.min(m.radio ?? MED.radio, 12)}px`; return x; };
    const col = (titulo, color, minis, texto) => { const k = el('div', 'ap-esq-col'); const h = el('b', 'ap-esq-tit', titulo); h.style.background = color; if (texto) h.style.color = texto; k.append(h, ...minis); return k; };
    const v = interfazVista(); caja.replaceChildren(); caja.dataset.v = v;
    if (v === 'tablero') caja.append(col('Nuevos', '#3f8fcb', [mini('aqui', 'ok'), mini('llevar', 'ok')]), col('Preparando', '#e08a1e', [mini('llevar', 'media'), mini('aqui', 'larga'), mini('recoger', 'ok')]), col('Listos', '#4f9a6a', []));
    else if (v === 'tickets') caja.append(mini('llevar', 'larga'), mini('aqui', 'media'), mini('aqui', 'ok'), mini('recoger', 'ok'));
    else caja.append(col('Comer aquí', c.carril_aqui || DEF.carril_aqui, [mini('aqui', 'media'), mini('aqui', 'ok')], ap.cfg.texto.carril_aqui || (c.carril_aqui ? contraste(c.carril_aqui) : '#10361d')), col('Para llevar', c.carril_llevar || tipos.llevar, [mini('llevar', 'larga'), mini('llevar', 'ok')], ap.cfg.texto.carril_llevar || (c.carril_llevar ? contraste(c.carril_llevar) : '#ffffff')));
  }
  document.addEventListener('change', (ev) => { if (ev.target && ev.target.name === 'ui-coc') esquema(); });

  function montar() {
    cont.replaceChildren();
    const izq = el('div', 'ap-izq'), der = el('div', 'ap-der apv');
    const ET = [['D', 'Tinte completo', 'Cabecera de color y toda la orden con tinte y marco del tipo (el de fábrica).'], ['B', 'Cabecera sólida', 'Cabecera en el color del tipo, con letras blancas.'], ['A', 'Cabecera suave', 'Cabecera con fondo suave del color del tipo y franja arriba.'], ['C', 'Barra lateral', 'Barra gruesa del color del tipo a la izquierda y cabecera suave.'], ['actual', 'Solo franja', 'Una franja delgada arriba (como se veía antes).']];
    const es = el('h4', '', 'Cómo se marca el tipo de pedido '); es.append(tip('Elige cómo se distingue Aquí, Llevar, Recoger y A domicilio en cada orden. Los colores de cada tipo se cambian más abajo.')); izq.append(es);
    const rej = el('div', 'ap-estilos');
    for (const [k, nombre, ayuda] of ET) {
      const l = el('label', 'ap-estilo'); l.title = ayuda; const x = el('input'); x.type = 'radio'; x.name = 'ap-estilo'; x.value = k; x.checked = (ap.cfg.estilo_tipo || 'D') === k;
      x.addEventListener('change', () => { ap.cfg.estilo_tipo = k; vista(); acActualizar(); });
      const mini = el('div', 'ap-estilo-v apv'); mini.dataset.estTipo = k;
      const t = el('article', 'comanda llevar'); t.dataset.tipo = 'llevar'; const cb = el('div', 'com-cab'); const iz = el('div', 'com-izq'); iz.append(el('div', 'com-cliente', 'Ana López'));
      const dd = el('div', 'com-datos'); const id = el('span', 'com-id'); id.append(el('span', 'com-turno', '#042'), el('span', 'com-tipo llevar', 'Llevar')); dd.append(id); iz.append(dd); cb.append(iz, el('div', 'com-espera', '4 min')); t.append(cb); mini.append(t);
      l.append(x, mini, el('span', 'ap-estilo-n', nombre)); rej.append(l);
    }
    izq.append(rej);
    const tt = el('h4', '', 'Tamaño del texto '); tt.append(tip('Muévelo para ver cómo queda en la vista previa. 100 % es el tamaño de fábrica; el botón ↺ regresa uno a 100 %.')); izq.append(tt);
    for (const [k, nombre, ayuda] of TXT) {
      const f = el('div', 'ap-fila ap-desliz'); const n = el('span', 'ap-nom', nombre + ' '); if (ayuda) n.append(tip(ayuda));
      const s = el('input'); s.type = 'range'; s.min = k === 'escala' ? '70' : '60'; s.max = k === 'escala' ? '200' : '220'; s.step = '5'; s.value = ap.cfg.medidas[k] ?? 100; s.setAttribute('aria-label', nombre);
      const v = el('output', 'ap-valor', (ap.cfg.medidas[k] ?? 100) + ' %');
      const r = el('button', 'btn chico ap-r', '↺'); r.type = 'button'; r.title = 'Tamaño de fábrica (100 %)'; r.style.visibility = ap.cfg.medidas[k] === undefined ? 'hidden' : '';
      s.addEventListener('input', () => { const x = Number(s.value); if (x === 100) delete ap.cfg.medidas[k]; else ap.cfg.medidas[k] = x; v.textContent = x + ' %'; r.style.visibility = x === 100 ? 'hidden' : ''; vista(); acActualizar(); });
      r.addEventListener('click', () => { delete ap.cfg.medidas[k]; s.value = 100; v.textContent = '100 %'; r.style.visibility = 'hidden'; vista(); acActualizar(); });
      f.append(n, s, v, r); izq.append(f);
    }
    const tm = el('h4', '', 'Forma y espacio '); tm.append(tip('Déjalo vacío para usar el tamaño de fábrica.')); izq.append(tm);
    for (const [k, nombre, un, ayuda] of MEDS) {
      const f = el('div', 'ap-fila'); const n = el('span', 'ap-nom', nombre + ' '); if (ayuda) n.append(tip(ayuda));
      const i = el('input'); i.type = 'number'; i.step = '1'; i.inputMode = 'numeric'; i.placeholder = String(MED[k]); i.value = ap.cfg.medidas[k] ?? ''; i.setAttribute('aria-label', nombre);
      i.addEventListener('input', () => { if (i.value === '' || Number(i.value) === MED[k]) delete ap.cfg.medidas[k]; else ap.cfg.medidas[k] = Number(i.value); vista(); acActualizar(); });
      f.append(n, i, el('span', 'ayuda', un)); izq.append(f);
    }
    const th = el('h4', '', 'Colores '); th.append(tip('Escoge el color de cada tipo de orden y de cada aviso. «Aa» es el color del texto que va encima: se elige solo el que mejor se lee, y lo puedes cambiar. El botón ↺ regresa uno al valor de fábrica. Los minutos en que cambia el color del tiempo se ajustan en «Prioridad y tiempos».')); izq.append(th);
    for (const [k, nombre, ayuda] of ETQ) {
      const f = el('div', 'ap-fila'); const n = el('span', 'ap-nom', nombre + ' '); n.append(tip(ayuda));
      const i = el('input'); i.type = 'color'; i.value = ap.cfg.colores[k] || DEF[k]; i.setAttribute('aria-label', nombre);
      const r = el('button', 'btn chico ap-r', '↺'); r.type = 'button'; r.title = 'Color de fábrica'; r.hidden = !ap.cfg.colores[k];
      i.addEventListener('input', () => { if (i.value === DEF[k]) delete ap.cfg.colores[k]; else ap.cfg.colores[k] = i.value; r.hidden = !ap.cfg.colores[k]; vista(); acActualizar(); });
      r.addEventListener('click', () => { delete ap.cfg.colores[k]; i.value = DEF[k]; r.hidden = true; vista(); acActualizar(); });
      f.append(n, i, r);
      if (SEL_TXT[k]) {
        const grupo = el('span', 'ap-tx'); grupo.title = 'Color del texto sobre este color (si no lo cambias, se elige solo el que mejor se lee)';
        const ti = el('input'); ti.type = 'color'; ti.setAttribute('aria-label', 'Color del texto de ' + nombre);
        const tr = el('button', 'btn chico ap-r', '↺'); tr.type = 'button'; tr.title = 'Texto automático';
        const pinta = () => { const bg = ap.cfg.colores[k] || DEF[k]; ti.value = ap.cfg.texto[k] || (k === 'carril_aqui' && !ap.cfg.colores[k] ? '#10361d' : k === 'carril_llevar' && !ap.cfg.colores[k] ? '#ffffff' : '') || (AUTO_SOLIDO.includes(k) || (TIPOS.includes(k) && ['B', 'D'].includes(ap.cfg.estilo_tipo || 'D')) ? contraste(bg) : oscuro(bg, 45)); tr.style.visibility = ap.cfg.texto[k] ? 'visible' : 'hidden'; };
        pinta();
        ti.addEventListener('input', () => { ap.cfg.texto[k] = ti.value; tr.style.visibility = 'visible'; vista(); acActualizar(); });
        tr.addEventListener('click', () => { delete ap.cfg.texto[k]; pinta(); vista(); acActualizar(); });
        i.addEventListener('input', () => { if (!ap.cfg.texto[k]) pinta(); });
        r.addEventListener('click', () => { if (!ap.cfg.texto[k]) pinta(); });
        grupo.append(el('span', 'ap-aa', 'Aa'), ti, tr); f.append(grupo);
      } else { const vacio = el('span', 'ap-tx'); vacio.style.visibility = 'hidden'; vacio.setAttribute('aria-hidden', 'true'); vacio.append(el('span', 'ap-aa', 'Aa'), Object.assign(el('input'), { type: 'color' }), el('button', 'btn chico ap-r', '↺')); f.append(vacio); }
      izq.append(f);
    }
    const an = el('label', 'ap-fila ap-anim'); const ca = el('input'); ca.type = 'checkbox'; ca.checked = ap.cfg.animaciones !== false;
    ca.addEventListener('change', () => { ap.cfg.animaciones = ca.checked; vista(); acActualizar(); });
    const at = el('span', 'ap-nom', 'Parpadeo en órdenes nuevas '); at.append(tip('Resalta unos segundos la orden que acaba de llegar.')); an.append(ca, at); izq.append(an);
    const re = el('button', 'btn chico', 'Restablecer todo'); re.type = 'button'; re.addEventListener('click', () => { ap.cfg = { colores: {}, texto: {}, medidas: {}, animaciones: true, estilo_tipo: 'D' }; montar(); acActualizar(); }); izq.append(re);

    const vt = el('h4', '', 'Vista previa '); vt.append(tip('Una orden de ejemplo con lo que elijas aquí. Cambia los interruptores para ver cada caso.')); der.append(vt);
    const ctl = el('div', 'ap-ver');
    const radios = (nombre, clave, ops) => { const g = el('div', 'ap-grupo'); g.append(el('small', 'ayuda', nombre)); for (const [v, t] of ops) { const l = el('label'); const x = el('input'); x.type = 'radio'; x.name = 'apv-' + clave; x.checked = ap.ver[clave] === v; x.addEventListener('change', () => { ap.ver[clave] = v; vista(); }); l.append(x, el('span', '', t)); g.append(l); } return g; };
    ctl.append(radios('Tipo', 'tipo', [['aqui', 'Aquí'], ['llevar', 'Llevar'], ['recoger', 'Recoger'], ['domicilio', 'Domicilio']]), radios('Tiempo', 'espera', [['ok', 'En tiempo'], ['media', 'Por pasarse'], ['larga', 'Atrasada']]));
    const sw = el('div', 'ap-grupo'); sw.append(el('small', 'ayuda', 'Mostrar'));
    for (const [k, t] of [['combo', 'Combo'], ['modificado', 'Modificado'], ['prioridad', 'Prioridad'], ['urgente', 'Urgente'], ['agenda', 'Agendado'], ['notas', 'Notas'], ['prep', 'Preparando'], ['listo', 'Todo listo']]) { const l = el('label'); const x = el('input'); x.type = 'checkbox'; x.checked = ap.ver[k]; x.addEventListener('change', () => { ap.ver[k] = x.checked; vista(); }); l.append(x, el('span', '', t)); sw.append(l); }
    ctl.append(sw); der.append(ctl); const pv = el('div', 'ap-prev'); pv.id = 'ap-prev'; der.append(pv);
    const et = el('h4', '', 'Así se acomodan '); et.append(tip('Un esquema de cómo se reparten las órdenes en la interfaz de cocina elegida en «Interfaz de cocina» (arriba). Usa tus colores y la forma de las órdenes.')); const ee = el('div', 'ap-esq'); ee.id = 'ap-esq'; der.append(et, ee);
    cont.append(izq, der); vista();
  }

  async function cargar() {
    try { const r = await pedir(API + 'admin/cocina/apariencia.php'); ap.cfg = { colores: r.cfg.colores || {}, texto: r.cfg.texto || {}, medidas: r.cfg.medidas || {}, animaciones: r.cfg.animaciones !== false, estilo_tipo: r.cfg.estilo_tipo || 'D' }; ap.base = snap(); montar(); } catch { /* sin acceso */ }
  }
  const sucio = () => ap.base !== '' && snap() !== ap.base;
  async function guardar() { if (!sucio()) return true; await enviarJson(API + 'admin/cocina/apariencia.php', { cfg: ap.cfg }); ap.base = snap(); return true; }

  const previo = PAG['dlg-prioridades'];
  PAG['dlg-prioridades'] = { sucio: () => previo.sucio() || sucio(), guardar: async () => { if (!(await previo.guardar())) return false; try { return await guardar(); } catch (e) { $('pr-error').textContent = e.message; return false; } } };
  $('btn-prioridades').addEventListener('click', cargar);
})();
