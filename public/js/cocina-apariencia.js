/* Código de colores y medidas de las órdenes de Cocina.
   - En la pantalla de Cocina: aplica lo guardado (cada minuto y al volver a la pestaña).
   - En el panel (Cocina → Ajustes): editor con vista previa en vivo. Se carga después de admin.js. */
(() => {
  const DEF = { aqui: '#5aa878', llevar: '#3f8fcb', recoger: '#7b4fb8', domicilio: '#34d399', combo: '#e8741a', modificado: '#7a3db8', prioridad: '#ff7a30', prioridad_cinta: '#c8261a', urgente: '#c8261a', espera_ok: '#1e9e6a', espera_media: '#ff7a30', espera_larga: '#c8261a', preparando: '#ff7a30', listo: '#2f8f4e', agenda: '#0f766e', notas: '#fff0b3' };
  const MED = { ancho: 320, franja: 6, aro: 4, radio: 10, separacion: 14, escala: 100, turno: 100, cliente: 100, platillo: 100 };
  const mix = (c, p, con = 'white') => `color-mix(in srgb, ${c} ${p}%, ${con})`;

  /** Reglas CSS de lo que se apartó de fábrica. `p` es el ámbito: '' en Cocina, '.apv ' en la vista previa. */
  function apReglas(cfg, p = '') {
    const c = cfg.colores || {}, m = cfg.medidas || {}, r = [];
    const tablero = p === '';
    if (c.aqui) r.push(`${p}.comanda.aqui{border-color:${mix(c.aqui, 35)};border-top-color:${c.aqui};background:${mix(c.aqui, 9)}}`);
    if (c.llevar) r.push(`${p}.comanda.llevar{border-color:${mix(c.llevar, 35)};border-top-color:${c.llevar};background:${mix(c.llevar, 9)}}${p}.carril.llevar .carril-titulo,${p}.chip-mod.llevar{background:${c.llevar}}`);
    if (c.recoger) r.push(`${p}.comanda.recoger{border-color:${mix(c.recoger, 35)};border-top-color:${c.recoger};background:${mix(c.recoger, 9)}}`);
    if (c.domicilio) r.push(`${p}.com-tipo.domicilio{border-color:${c.domicilio};background:${mix(c.domicilio, 12)};color:${mix(c.domicilio, 40, 'black')}}`);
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
    if (tablero && m.ancho !== undefined) r.push(`.tablero:not(.carriles){grid-template-columns:repeat(auto-fill,minmax(min(100%,${m.ancho}px),1fr))}`);
    if (tablero && m.separacion !== undefined) r.push(`.tablero{gap:${m.separacion}px}`);
    if (tablero && m.escala !== undefined) r.push(`html{font-size:${m.escala}%}`);
    if (m.turno !== undefined) r.push(`${p}.com-turno{zoom:${m.turno / 100}}`);
    if (m.cliente !== undefined) r.push(`${p}.com-cliente{zoom:${m.cliente / 100}}`);
    if (m.platillo !== undefined) r.push(`${p}.it{zoom:${m.platillo / 100}}`);
    if (cfg.animaciones === false) r.push(`${p}.comanda.recien{animation:none}`);
    return r.join('\n');
  }
  function aplicar(cfg) {
    let s = document.getElementById('ap-cocina-css');
    if (!s) { s = document.createElement('style'); s.id = 'ap-cocina-css'; document.head.append(s); }
    s.textContent = apReglas(cfg);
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
  ];
  const MEDS = [
    ['ancho', 'Ancho mínimo de la orden', 'px', 'Cuántas caben por fila. Más ancho, menos órdenes a la vez.'],
    ['franja', 'Franja de arriba', 'px', 'Grosor de la franja de color del tipo de orden y del tiempo.'],
    ['aro', 'Aro de estado', 'px', 'Grosor del aro de modificado, prioridad y urgente.'],
    ['radio', 'Esquinas redondeadas', 'px', '0 para esquinas rectas.'],
    ['separacion', 'Separación entre órdenes', 'px', ''],
    ['escala', 'Tamaño general de todo el texto', '%', 'Agranda o achica toda la pantalla de Cocina.'],
    ['turno', 'Número de turno', '%', 'Tamaño relativo del #turno.'],
    ['cliente', 'Nombre del cliente', '%', ''],
    ['platillo', 'Platillos y cantidades', '%', 'Qué tan grande se lee cada platillo.'],
  ];
  const ap = { cfg: { colores: {}, medidas: {}, animaciones: true }, base: '', ver: { tipo: 'aqui', espera: 'ok', combo: true, modificado: false, prioridad: false, urgente: false, agenda: false, notas: true, prep: true, listo: false } };
  const snap = () => JSON.stringify(ap.cfg);
  const tip = (t) => { const s = el('span', 'tip', 'i'); s.tabIndex = 0; s.dataset.tip = t; return s; };

  function vista() {
    const v = ap.ver, caja = $('ap-prev'); caja.replaceChildren();
    const tarj = el('article', 'comanda ' + (v.tipo === 'aqui' ? 'aqui' : 'llevar') + (v.tipo === 'recoger' ? ' recoger' : '') + ' espera-' + (v.espera === 'ok' ? 'ok' : v.espera === 'media' ? 'media' : 'larga') + (v.modificado ? ' modificado' : '') + (v.prioridad ? ' prioritaria' : '') + (v.urgente ? ' urgente' : '') + (v.listo ? ' todo-listo completo' : ''));
    if (v.prioridad) tarj.append(Object.assign(el('div', 'cinta-agregado', '★ PRIORIDAD · REABIERTO')));
    if (v.agenda) tarj.append(el('div', 'cinta-agregado cinta-agenda', '🕒 Para las 2:30 pm'));
    const cab = el('div', 'com-cab'); const izq = el('div', 'com-izq'); izq.append(el('div', 'com-cliente', 'Ana López'));
    const dat = el('div', 'com-datos'); dat.append(el('span', 'com-turno', '#042'));
    if (v.tipo !== 'aqui') dat.append(el('span', 'com-tipo ' + v.tipo, { llevar: 'Llevar', recoger: 'Recoger', domicilio: 'A domicilio' }[v.tipo]));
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
  }

  function montar() {
    cont.replaceChildren();
    const izq = el('div', 'ap-izq'), der = el('div', 'ap-der apv');
    const th = el('h4', '', 'Colores '); th.append(tip('Escoge el color de cada tipo de orden y de cada aviso. El botón ↺ regresa uno al color de fábrica. Los minutos en que cambia el color del tiempo se ajustan en «Prioridad y tiempos».')); izq.append(th);
    for (const [k, nombre, ayuda] of ETQ) {
      const f = el('div', 'ap-fila'); const n = el('span', 'ap-nom', nombre + ' '); n.append(tip(ayuda));
      const i = el('input'); i.type = 'color'; i.value = ap.cfg.colores[k] || DEF[k]; i.setAttribute('aria-label', nombre);
      const r = el('button', 'btn chico ap-r', '↺'); r.type = 'button'; r.title = 'Color de fábrica'; r.hidden = !ap.cfg.colores[k];
      i.addEventListener('input', () => { if (i.value === DEF[k]) delete ap.cfg.colores[k]; else ap.cfg.colores[k] = i.value; r.hidden = !ap.cfg.colores[k]; vista(); acActualizar(); });
      r.addEventListener('click', () => { delete ap.cfg.colores[k]; i.value = DEF[k]; r.hidden = true; vista(); acActualizar(); });
      f.append(n, i, r); izq.append(f);
    }
    const tm = el('h4', '', 'Tamaño y forma '); tm.append(tip('Déjalo vacío para usar el tamaño de fábrica.')); izq.append(tm);
    for (const [k, nombre, un, ayuda] of MEDS) {
      const f = el('div', 'ap-fila'); const n = el('span', 'ap-nom', nombre + ' '); if (ayuda) n.append(tip(ayuda));
      const i = el('input'); i.type = 'number'; i.step = '1'; i.inputMode = 'numeric'; i.placeholder = String(MED[k]); i.value = ap.cfg.medidas[k] ?? ''; i.setAttribute('aria-label', nombre);
      i.addEventListener('input', () => { if (i.value === '' || Number(i.value) === MED[k]) delete ap.cfg.medidas[k]; else ap.cfg.medidas[k] = Number(i.value); vista(); acActualizar(); });
      f.append(n, i, el('span', 'ayuda', un)); izq.append(f);
    }
    const an = el('label', 'ap-fila ap-anim'); const ca = el('input'); ca.type = 'checkbox'; ca.checked = ap.cfg.animaciones !== false;
    ca.addEventListener('change', () => { ap.cfg.animaciones = ca.checked; vista(); acActualizar(); });
    const at = el('span', 'ap-nom', 'Parpadeo en órdenes nuevas '); at.append(tip('Resalta unos segundos la orden que acaba de llegar.')); an.append(ca, at); izq.append(an);
    const re = el('button', 'btn chico', 'Restablecer todo'); re.type = 'button'; re.addEventListener('click', () => { ap.cfg = { colores: {}, medidas: {}, animaciones: true }; montar(); acActualizar(); }); izq.append(re);

    const vt = el('h4', '', 'Vista previa '); vt.append(tip('Una orden de ejemplo con lo que elijas aquí. Cambia los interruptores para ver cada caso.')); der.append(vt);
    const ctl = el('div', 'ap-ver');
    const radios = (nombre, clave, ops) => { const g = el('div', 'ap-grupo'); g.append(el('small', 'ayuda', nombre)); for (const [v, t] of ops) { const l = el('label'); const x = el('input'); x.type = 'radio'; x.name = 'apv-' + clave; x.checked = ap.ver[clave] === v; x.addEventListener('change', () => { ap.ver[clave] = v; vista(); }); l.append(x, el('span', '', t)); g.append(l); } return g; };
    ctl.append(radios('Tipo', 'tipo', [['aqui', 'Aquí'], ['llevar', 'Llevar'], ['recoger', 'Recoger'], ['domicilio', 'Domicilio']]), radios('Tiempo', 'espera', [['ok', 'En tiempo'], ['media', 'Por pasarse'], ['larga', 'Atrasada']]));
    const sw = el('div', 'ap-grupo'); sw.append(el('small', 'ayuda', 'Mostrar'));
    for (const [k, t] of [['combo', 'Combo'], ['modificado', 'Modificado'], ['prioridad', 'Prioridad'], ['urgente', 'Urgente'], ['agenda', 'Agendado'], ['notas', 'Notas'], ['prep', 'Preparando'], ['listo', 'Todo listo']]) { const l = el('label'); const x = el('input'); x.type = 'checkbox'; x.checked = ap.ver[k]; x.addEventListener('change', () => { ap.ver[k] = x.checked; vista(); }); l.append(x, el('span', '', t)); sw.append(l); }
    ctl.append(sw); der.append(ctl); const pv = el('div', 'ap-prev'); pv.id = 'ap-prev'; der.append(pv);
    cont.append(izq, der); vista();
  }

  async function cargar() {
    try { const r = await pedir(API + 'admin/cocina/apariencia.php'); ap.cfg = { colores: r.cfg.colores || {}, medidas: r.cfg.medidas || {}, animaciones: r.cfg.animaciones !== false }; ap.base = snap(); montar(); } catch { /* sin acceso */ }
  }
  const sucio = () => ap.base !== '' && snap() !== ap.base;
  async function guardar() { if (!sucio()) return true; await enviarJson(API + 'admin/cocina/apariencia.php', { cfg: ap.cfg }); ap.base = snap(); return true; }

  const previo = PAG['dlg-prioridades'];
  PAG['dlg-prioridades'] = { sucio: () => previo.sucio() || sucio(), guardar: async () => { if (!(await previo.guardar())) return false; try { return await guardar(); } catch (e) { $('pr-error').textContent = e.message; return false; } } };
  $('btn-prioridades').addEventListener('click', cargar);
})();
