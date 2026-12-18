/* Cocina: «Preparar» (registrar lo que se preparó) y «Resurtir» (avisar qué se acaba). Solo aparecen si la empresa encendió la función
   (Inventario → Ajustes → Cocina) y la persona tiene el permiso. Sin costos, proveedores ni recetas. Se carga después de cocina.js. */
(() => {
  const h = (tag, clase, texto) => { const n = document.createElement(tag); if (clase) n.className = clase; if (texto !== undefined) n.textContent = texto; return n; };
  const num = (n) => Number(n).toLocaleString('es-MX', { maximumFractionDigits: 3 });
  const UN = { g: 'g', kg: 'kg', ml: 'ml', l: 'L', pza: 'pza', pieza: 'pza', porcion: 'porc.', porción: 'porc.' };
  const u = (x) => UN[x] || x;
  let yaMontado = false, estado = null;

  /** Ventana a pantalla completa con la ✕ arriba a la izquierda (como el resto del sistema) y el título al lado. */
  function dialogo(id, titulo, menu) {
    let d = document.getElementById(id);
    if (!d) {
      d = h('dialog', 'pagina'); d.id = id; d.dataset.menu = menu || '';
      const f = h('div', 'formulario dialogo');
      const cab = h('div', 'ce-cab'); cab.append(h('h2', '', titulo));   // el título visible es el de la barra de arriba; se sale desde el menú
      f.append(cab, h('div', 'ce-cuerpo'), h('p', 'msg-error ce-error'));
      d.append(f); (document.querySelector('main') || document.body).append(d);   // dentro del área de contenido: una pantalla más, con el menú a la vista
      d.addEventListener('close', () => restaurar(d));
    }
    return d;
  }
  /** Devuelve la pantalla a como estaba (idempotente: se llama al cerrar y al elegir otra entrada del menú). */
  function restaurar(d) {
    if (!d._ocultas) return;
    for (const n of d._ocultas) n.hidden = false;
    const mi = document.querySelector(`#menu-principal [data-ce="${d.dataset.menu}"]`); if (mi) mi.classList.remove('activo');
    for (const n of d._activos || []) n.classList.add('activo');
    const h1 = tituloPagina(); if (h1 && d._h1 !== undefined) setTimeout(() => { h1.textContent = d._h1; }, 0);
    d._ocultas = d._activos = null;
    if (d._alMenu) { document.getElementById('menu-principal')?.removeEventListener('click', d._alMenu, true); d._alMenu = null; }
  }
  const tituloPagina = () => [...document.querySelectorAll('h1')].find((n) => !n.closest('.ac-marca'));
  /** Abre la ventana como PANTALLA: oculta lo que había en el área de contenido y marca su entrada en el menú (al cerrar, todo vuelve). */
  function abrir(d) {
    if (d.open) return;
    d._ocultas = [...d.parentElement.children].filter((n) => n !== d && n.tagName !== 'DIALOG' && !n.hidden);
    for (const n of d._ocultas) n.hidden = true;
    d._activos = [...document.querySelectorAll('#menu-principal .nav-ico.activo')];
    for (const n of d._activos) n.classList.remove('activo');
    const mi = document.querySelector(`#menu-principal [data-ce="${d.dataset.menu}"]`); if (mi) mi.classList.add('activo');
    const h1 = tituloPagina(); if (h1) { d._h1 = h1.textContent; const t = d.querySelector('.ce-cab h2').textContent; setTimeout(() => { h1.textContent = t; }, 0); }   // el título de arriba pasa a ser el de esta pantalla
    // Elegir otra entrada del menú cierra esta pantalla antes de que la otra se muestre
    d._alMenu = (ev) => { const t = ev.target.closest('.nav-ico, a'); if (t && t.dataset.ce !== d.dataset.menu) { d.close(); restaurar(d); } };
    document.getElementById('menu-principal')?.addEventListener('click', d._alMenu, true);
    d.show(); window.scrollTo({ top: 0 });
  }
  const cuerpo = (d) => d.querySelector('.ce-cuerpo');
  const fallo = (d, e) => { d.querySelector('.ce-error').textContent = e ? e.message : ''; };
  window.CE = { h, dialogo, cuerpo, fallo, abrir };   // lo usa cocina-pantallas.js

  /* ---------- Preparar ---------- */
  async function abrirPreparar() {
    const d = dialogo('dlg-ce-preparar', 'Preparar', 'preparar'); fallo(d, null);
    const c = cuerpo(d); c.replaceChildren(h('p', 'ayuda', 'Cargando…')); if (!d.open) abrir(d);
    try {
      const r = await pedir(API + 'admin/produccion.php');
      c.replaceChildren(h('p', 'ayuda', 'Elige lo que preparaste y anota cuánto salió. Se descuenta lo que se usó y se suma lo preparado.'));
      const lista = r.preparados.filter((p) => p.con_existencia && p.tiene_receta);
      if (!lista.length) c.append(h('p', 'ayuda', 'No hay preparados disponibles todavía. El administrador los activa en Inventario → Preparados («Tenerlo en existencia»).'));
      for (const p of lista) {
        const f = h('div', 'ce-fila'); const n = h('div', 'ce-nom'); n.append(h('b', '', p.nombre), h('small', 'ayuda', 'Hay ' + num(p.existencia) + ' ' + u(p.unidad)));
        const b = h('button', 'btn principal chico', 'Preparar'); b.type = 'button'; b.addEventListener('click', () => formPreparar(d, p));
        f.append(n, b); c.append(f);
      }
      if (r.historial.length) {
        c.append(h('h3', '', 'Hoy'));
        for (const x of r.historial.slice(0, 8)) c.append(h('p', 'ayuda', num(x.cantidad) + ' ' + u(x.unidad) + ' de ' + x.nombre + (x.quien ? ' · ' + x.quien : '')));
      }
    } catch (e) { c.replaceChildren(); fallo(d, e); }
  }
  function formPreparar(d, p) {
    const c = cuerpo(d); fallo(d, null); c.replaceChildren();
    c.append(h('h3', '', p.nombre));
    const campo = (et, tipo, ph) => { const l = h('label', 'promo-campo'); l.append(h('span', 'fa-et', et)); const i = h('input'); i.type = tipo; if (ph) i.placeholder = ph; if (tipo === 'number') { i.min = '0'; i.step = 'any'; i.inputMode = 'decimal'; } l.append(i); c.append(l); return i; };
    const cant = campo('Cuánto salió (' + u(p.unidad) + ')', 'number', p.rendimiento ? String(p.rendimiento) : '');
    const cad = campo('Caduca (opcional)', 'date');
    const nota = campo('Nota (opcional)', 'text'); nota.maxLength = 120;
    const aviso = h('p', 'ayuda'); c.append(aviso);
    let t = 0;
    cant.addEventListener('input', () => {
      clearTimeout(t); aviso.textContent = '';
      t = setTimeout(async () => {
        if (!(Number(cant.value) > 0)) return;
        try { const r = await pedir(API + 'admin/produccion.php?insumo=' + p.id + '&cantidad=' + encodeURIComponent(cant.value)); const falta = (r.plan?.gastos || []).filter((g) => g.alcanza === false || g.falta > 0); aviso.textContent = falta.length ? 'Ojo: puede faltar ' + falta.map((g) => g.nombre).join(', ') + '.' : ''; } catch { /* sin plan: se puede registrar igual */ }
      }, 350);
    });
    const ac = h('div', 'acciones-dialogo');
    const atras = h('button', 'btn', 'Atrás'); atras.type = 'button'; atras.addEventListener('click', abrirPreparar);
    const ok = h('button', 'btn principal', 'Registrar'); ok.type = 'button';
    ok.addEventListener('click', async () => {
      ok.disabled = true; fallo(d, null);
      try { await enviarJson(API + 'admin/produccion.php', { accion: 'producir', insumo_id: p.id, cantidad: cant.value, caduca: cad.value, nota: nota.value }); if (typeof avisar === 'function') avisar('Registrado: ' + p.nombre); abrirPreparar(); }
      catch (e) { fallo(d, e); ok.disabled = false; }
    });
    ac.append(atras, ok); c.append(ac); cant.focus();
  }

  /* ---------- Resurtir ---------- */
  async function abrirResurtir() {
    const d = dialogo('dlg-ce-resurtir', 'Resurtir', 'resurtir'); fallo(d, null);
    const c = cuerpo(d); c.replaceChildren(h('p', 'ayuda', 'Cargando…')); if (!d.open) abrir(d);
    try {
      const r = await pedir(API + 'admin/resurtido.php');
      c.replaceChildren(h('p', 'ayuda', 'Marca lo que se está acabando. Le llega un aviso a quien hace las compras.'));
      const busca = h('input'); busca.type = 'search'; busca.placeholder = 'Buscar insumo…'; c.append(busca);
      const caja = h('div', 'ce-lista'); c.append(caja);
      const mod = new Map();   // insumo → 'poco' | 'agotado'
      const pie = h('div', 'acciones-dialogo'); const enviar = h('button', 'btn principal', 'Avisar'); enviar.type = 'button'; enviar.disabled = true; pie.append(enviar); c.append(pie);
      const pinta = () => {
        caja.replaceChildren(); const q = busca.value.trim().toLowerCase();
        const orden = [...r.insumos].filter((i) => !q || i.nombre.toLowerCase().includes(q)).sort((a, b) => (b.bajo || !!b.aviso) - (a.bajo || !!a.aviso) || a.nombre.localeCompare(b.nombre));
        for (const i of orden) {
          const f = h('div', 'ce-fila'); const n = h('div', 'ce-nom'); n.append(h('b', '', i.nombre));
          if (i.aviso) n.append(h('small', 'ayuda', 'Ya se avisó' + (i.aviso_por ? ' (' + i.aviso_por + ')' : '') + ': ' + (i.aviso === 'agotado' ? 'se acabó' : 'poco')));
          else if (i.bajo) n.append(h('small', 'ayuda', 'Está bajo'));
          const g = h('div', 'ce-op');
          for (const [k, tx] of [['poco', 'Poco'], ['agotado', 'Se acabó']]) {
            const b = h('button', 'btn chico' + (mod.get(i.id) === k ? ' principal' : ''), tx); b.type = 'button';
            b.addEventListener('click', () => { mod.get(i.id) === k ? mod.delete(i.id) : mod.set(i.id, k); enviar.disabled = !mod.size; enviar.textContent = mod.size ? 'Avisar (' + mod.size + ')' : 'Avisar'; pinta(); });
            g.append(b);
          }
          f.append(n, g); caja.append(f);
        }
        if (!orden.length) caja.append(h('p', 'ayuda', 'Sin resultados.'));
      };
      busca.addEventListener('input', pinta); pinta();
      enviar.addEventListener('click', async () => {
        enviar.disabled = true; fallo(d, null);
        try { await enviarJson(API + 'admin/resurtido.php', { accion: 'avisar', avisos: [...mod].map(([insumo_id, nivel]) => ({ insumo_id, nivel })) }); if (typeof avisar === 'function') avisar('Aviso enviado'); abrirResurtir(); }
        catch (e) { fallo(d, e); enviar.disabled = false; }
      });
    } catch (e) { c.replaceChildren(); fallo(d, e); }
  }

  /* ---------- Mermas ---------- */
  async function abrirMermas() {
    const d = dialogo('dlg-ce-mermas', 'Mermas', 'mermas'); fallo(d, null);
    const c = cuerpo(d); c.replaceChildren(h('p', 'ayuda', 'Cargando…')); if (!d.open) abrir(d);
    try {
      const r = await pedir(API + 'admin/mermas.php');
      c.replaceChildren(h('p', 'ayuda', 'Anota lo que se perdió. Baja de inmediato del inventario y queda con tu nombre.'));
      c.append(window.MermasUI.crear({ insumos: r.insumos, motivos: r.motivos, registrar: async (x) => { await enviarJson(API + 'admin/mermas.php', x); if (typeof avisar === 'function') avisar('Merma registrada'); abrirMermas(); } }));
      if (r.hoy.length) {
        c.append(h('h3', 'mm-hoy-tit', 'Registradas hoy'));
        const l = h('div', 'mm-hoy');
        for (const m of r.hoy) { const f = h('div', 'mm-hoy-fila'); const n = h('span'); n.append(h('b', '', m.insumo), h('small', '', m.motivo + (m.nota ? ' · ' + m.nota : '') + (m.quien ? ' · ' + m.quien : '') + ' · ' + new Date(m.hora).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' }))); f.append(n, h('em', '', '−' + Number(m.cantidad).toLocaleString('es-MX', { maximumFractionDigits: 3 }) + ' ' + (m.unidad === 'l' ? 'L' : m.unidad))); l.append(f); }
        c.append(l);
      }
    } catch (e) { c.replaceChildren(); fallo(d, e); }
  }

  /* ---------- Apertura y cierre ---------- */
  async function abrirJornada() {
    const d = dialogo('dlg-ce-jornada', 'Apertura y cierre', 'jornada'); fallo(d, null);
    const c = cuerpo(d); c.replaceChildren(h('p', 'ayuda', 'Cargando…')); if (!d.open) abrir(d);
    try {
      const r = await pedir(API + 'admin/jornada.php'); const j = r.jornada || {}; const hora = (t) => (t ? String(t).slice(11, 16) : '');
      const puede = r.permisos.includes('jornada') || r.permisos.includes('inventario_conteo');
      c.replaceChildren();
      if (!r.cfg.activo) { c.append(h('p', 'ayuda', 'El conteo de esta sucursal está apagado. El administrador lo enciende en Ajustes de apertura y cierre.')); return; }
      const fila = (i, ph, motivos) => {
        const f = h('div', 'ce-fila'); f.dataset.id = i.id; const n = h('div', 'ce-nom'); n.append(h('b', '', i.nombre), h('small', 'ayuda', 'Sistema: ' + num(i.existencia) + ' ' + u(i.unidad)));
        const g = h('div', 'ce-op'); const inp = h('input'); inp.type = 'number'; inp.min = '0'; inp.step = 'any'; inp.inputMode = 'decimal'; inp.placeholder = ph; inp.style.width = '96px'; inp.dataset.k = 'v'; g.append(inp);
        if (motivos) { const m = h('select'); m.dataset.k = 'm'; for (const x of motivos) m.append(new Option(x.nombre, x.id)); m.hidden = true; g.append(m); inp.addEventListener('input', () => { m.hidden = inp.value === '' || Math.abs(Number(inp.value) - i.existencia) < 0.0005; }); }
        f.append(n, g); return f;
      };
      const seccion = (titulo, chip, ok) => { const t = h('h3', '', titulo + ' '); const ch = h('small', 'ayuda', chip); t.append(ch); c.append(t); if (ok) c.append(h('p', 'ayuda', ok)); };
      // Apertura
      seccion('Apertura', j.apertura_en ? 'Confirmada ' + hora(j.apertura_en) + (j.apertura_por ? ' · ' + j.apertura_por : '') : 'Pendiente', 'Revisa lo principal. Si algo no coincide, escribe la cantidad correcta; si no, confirma directo.');
      const lAp = h('div', 'ce-lista'); const ppal = r.insumos.filter((i) => i.critico || i.toca); for (const i of (ppal.length ? ppal : r.insumos)) lAp.append(fila(i, 'Corregir a'));
      c.append(lAp);
      const bAp = h('button', 'btn principal', 'Confirmar apertura'); bAp.type = 'button'; bAp.disabled = !puede || !!j.apertura_en; c.append(bAp);
      bAp.addEventListener('click', async () => {
        const conteos = [...lAp.querySelectorAll('.ce-fila')].map((f) => ({ insumo_id: Number(f.dataset.id), contado: f.querySelector('[data-k=v]').value, motivo: 'conteo' })).filter((x) => x.contado !== '');
        bAp.disabled = true; fallo(d, null);
        try { await enviarJson(API + 'admin/jornada.php', { accion: 'apertura', conteos, entradas: [] }); if (typeof avisar === 'function') avisar('Apertura confirmada'); abrirJornada(); } catch (e) { fallo(d, e); bAp.disabled = false; }
      });
      // Agotados sin indicar: no se puede cerrar la sucursal hasta decir qué se acabó (si el administrador lo exige)
      const faltan = r.agotados_pendientes || 0;
      if (faltan && !j.cierre_en) {
        c.append(h('h3', '', 'Agotados por indicar (' + faltan + ')'));
        c.append(h('p', 'ayuda', r.exigir_agotados ? 'Antes de cerrar, indica qué se acabó en cada uno.' : 'Indica qué se acabó para que llegue a Resurtir.'));
        const bI = h('button', 'btn', 'Indicar ahora'); bI.type = 'button'; bI.addEventListener('click', () => window.CocinaPantallas && window.CocinaPantallas.agotados(abrirJornada)); c.append(bI);
      }
      // Cierre
      const cerrado = !!j.cierre_en;
      seccion('Cierre', cerrado ? 'Cerrado ' + hora(j.cierre_en) + (j.cierre_por ? ' · ' + j.cierre_por : '') : r.toca ? 'Toca contar (' + r.por_contar + ')' : 'Hoy no toca contar', cerrado ? '' : 'Escribe lo que contaste. Si difiere del sistema, elige el motivo.');
      if (!cerrado) {
        const lCi = h('div', 'ce-lista'); for (const i of r.insumos.filter((x) => x.toca)) lCi.append(fila(i, 'Contado', r.motivos));
        if (!lCi.children.length) lCi.append(h('p', 'ayuda', 'No hay insumos para contar hoy.'));
        c.append(lCi);
        const bCi = h('button', 'btn principal', 'Confirmar cierre'); bCi.type = 'button'; bCi.disabled = !puede || (!!r.exigir_agotados && faltan > 0); if (bCi.disabled && faltan) bCi.title = 'Indica primero qué se acabó en los agotados.'; c.append(bCi);
        bCi.addEventListener('click', async () => {
          const conteos = [...lCi.querySelectorAll('.ce-fila')].map((f) => ({ insumo_id: Number(f.dataset.id), contado: f.querySelector('[data-k=v]').value, motivo: f.querySelector('[data-k=m]').value })).filter((x) => x.contado !== '');
          if (!conteos.length) { fallo(d, new Error('Captura lo que contaste.')); return; }
          bCi.disabled = true; fallo(d, null);
          try { const x = await enviarJson(API + 'admin/jornada.php', { accion: 'cierre', conteos }); if (typeof avisar === 'function') avisar('Cierre hecho: ' + x.diferencias.length + ' diferencia(s)'); abrirJornada(); } catch (e) { fallo(d, e); bCi.disabled = false; }
        });
      } else c.append(h('p', 'ayuda', 'Se contaron ' + j.cierre_contados + ' insumos, ' + j.cierre_difs + ' con diferencia.'));
    } catch (e) { c.replaceChildren(); fallo(d, e); }
  }

  /* ---------- Menú lateral ---------- */
  function montar() {
    // Tomar pedidos (mesero, mostrador): botón «Entregadas» si la empresa lo encendió y la persona puede verlas
    const be = document.getElementById('btn-entregadas');
    if (be) {
      be.hidden = !(estado && estado.entregadas);
      if (!be.dataset.on) { be.dataset.on = '1'; be.addEventListener('click', () => { if (window.CocinaPantallas) window.CocinaPantallas.entregadas(); }); }
    }
    const lista = document.querySelector('#menu-principal .menu-lista'); if (!lista) return;
    for (const n of lista.querySelectorAll('[data-ce]')) n.remove();
    if (!estado) return;
    const ancla = lista.firstElementChild;   // siempre en el mismo lugar (después del primer botón), sea cual sea la pantalla
    const nuevos = [];
    const item = (clase, texto, fn, id) => { const a = h('button', 'btn nav-ico ' + clase, texto); a.dataset.ce = id || '1'; a.type = 'button'; a.addEventListener('click', fn); a.title = texto; nuevos.push(a); };
    const P = window.CocinaPantallas || {};
    if (estado.activo && estado.preparar) item('i-platillos', 'Preparar', abrirPreparar, 'preparar');
    if (estado.activo && estado.resurtir) item('i-inventario', 'Resurtir', abrirResurtir, 'resurtir');
    if (estado.mermas) item('i-inventario', 'Mermas', abrirMermas, 'mermas');
    if (estado.agotados && P.agotados) item('i-agotado', 'Agotados', () => P.agotados(), 'agotados');
    if (estado.pendiente && P.pendiente) item('i-lista', 'Pendiente por preparar', () => P.pendiente(), 'pendiente');
    if (estado.entregadas && P.entregadas) item('i-entregada', 'Entregadas', () => P.entregadas(), 'entregadas');
    if (estado.activo && estado.jornada) item('i-reloj', 'Apertura y cierre', abrirJornada, 'jornada');
    ancla.after(...nuevos);
    marcarAgotados();
  }
  /** Globito con el número de agotados por indicar, junto a «Agotados». */
  function marcarAgotados() {
    const b = document.querySelector('#menu-principal [data-ce="agotados"]'); if (!b) return;
    let g = b.querySelector('.ce-globo'); const n = (estado && estado.agotados_pendientes) || 0;
    if (!n) { if (g) g.remove(); return; }
    if (!g) { g = h('span', 'ce-globo'); b.append(g); }
    g.textContent = String(n);
  }
  async function iniciar() {
    try { const e = await pedir(API + 'admin/resurtido/estado.php'); estado = e; } catch { estado = null; }
    montar();
  }
  /** Cada 30 s: si llegaron agotados nuevos por indicar, avisa y actualiza el globo. */
  let vistos = null;
  async function sondear() {
    if (!estado || !estado.agotados || document.hidden) return;
    try {
      const e = await pedir(API + 'admin/resurtido/estado.php');
      const antes = vistos === null ? (estado.agotados_pendientes || 0) : vistos; estado = e; vistos = e.agotados_pendientes || 0;
      marcarAgotados();
      if (vistos > antes && typeof avisar === 'function') avisar('Hay ' + (vistos - antes) + ' agotado' + (vistos - antes === 1 ? '' : 's') + ' nuevo' + (vistos - antes === 1 ? '' : 's') + ': indica qué se acabó (Agotados).');
    } catch { /* sin red: se intenta en el siguiente ciclo */ }
  }
  setInterval(sondear, 30000);
  window.recargarEstadoCocina = async () => { await iniciar(); vistos = estado ? estado.agotados_pendientes || 0 : null; };
  window.iniciarCocinaMenu = iniciar;
  const login = document.getElementById('vista-login');
  if (login) new MutationObserver(() => { if (login.hidden) iniciar(); }).observe(login, { attributes: true, attributeFilter: ['hidden'] });
  if (!login || login.hidden) iniciar();
  yaMontado = true; void yaMontado;
})();
