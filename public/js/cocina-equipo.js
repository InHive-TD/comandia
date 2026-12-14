/* Cocina: «Preparar» (registrar lo que se preparó) y «Resurtir» (avisar qué se acaba). Solo aparecen si la empresa encendió la función
   (Inventario → Ajustes → Cocina) y la persona tiene el permiso. Sin costos, proveedores ni recetas. Se carga después de cocina.js. */
(() => {
  const h = (tag, clase, texto) => { const n = document.createElement(tag); if (clase) n.className = clase; if (texto !== undefined) n.textContent = texto; return n; };
  const num = (n) => Number(n).toLocaleString('es-MX', { maximumFractionDigits: 3 });
  const UN = { g: 'g', kg: 'kg', ml: 'ml', l: 'L', pza: 'pza', pieza: 'pza', porcion: 'porc.', porción: 'porc.' };
  const u = (x) => UN[x] || x;
  let yaMontado = false, estado = null;

  function dialogo(id, titulo) {
    let d = document.getElementById(id);
    if (!d) {
      d = h('dialog', 'pagina'); d.id = id;
      const f = h('div', 'formulario dialogo'); f.append(h('h2', '', titulo), h('div', 'ce-cuerpo'), h('p', 'msg-error ce-error'));
      const ac = h('div', 'acciones-dialogo'); const c = h('button', 'btn', 'Cerrar'); c.type = 'button'; c.addEventListener('click', () => d.close()); ac.append(c);
      f.append(ac); d.append(f); document.body.append(d);
    }
    return d;
  }
  const cuerpo = (d) => d.querySelector('.ce-cuerpo');
  const fallo = (d, e) => { d.querySelector('.ce-error').textContent = e ? e.message : ''; };

  /* ---------- Preparar ---------- */
  async function abrirPreparar() {
    const d = dialogo('dlg-ce-preparar', 'Preparar'); fallo(d, null);
    const c = cuerpo(d); c.replaceChildren(h('p', 'ayuda', 'Cargando…')); if (!d.open) d.showModal();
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
    const d = dialogo('dlg-ce-resurtir', 'Resurtir'); fallo(d, null);
    const c = cuerpo(d); c.replaceChildren(h('p', 'ayuda', 'Cargando…')); if (!d.open) d.showModal();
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

  /* ---------- Menú lateral ---------- */
  function montar() {
    const lista = document.querySelector('#menu-principal .menu-lista'); if (!lista) return;
    for (const n of lista.querySelectorAll('[data-ce]')) n.remove();
    if (!estado || !estado.activo) return;
    const ancla = [...lista.children].find((n) => n.getAttribute && n.getAttribute('aria-current') === 'page') || lista.firstChild;
    const nuevos = [];
    const item = (clase, texto, fn, href) => { const a = h(href ? 'a' : 'button', 'btn nav-ico ' + clase, texto); a.dataset.ce = '1'; if (href) a.href = href; else { a.type = 'button'; a.addEventListener('click', fn); } a.title = texto; nuevos.push(a); };
    if (estado.preparar) item('i-platillos', 'Preparar', abrirPreparar);
    if (estado.resurtir) item('i-inventario', 'Resurtir', abrirResurtir);
    if (estado.jornada && estado.gestion) item('i-reloj', 'Apertura y cierre', null, '../admin/jornada');
    ancla.after(...nuevos);
  }
  async function iniciar() {
    try { const e = await pedir(API + 'admin/resurtido/estado.php'); const s = await pedir(API + 'sesion.php'); estado = { ...e, gestion: !!(s.usuario && (s.usuario.rol === 'admin' || s.usuario.rol === 'gerente')) }; } catch { estado = null; }
    montar();
  }
  window.iniciarCocinaMenu = iniciar;
  const login = document.getElementById('vista-login');
  if (login) new MutationObserver(() => { if (login.hidden) iniciar(); }).observe(login, { attributes: true, attributeFilter: ['hidden'] });
  if (!login || login.hidden) iniciar();
  yaMontado = true; void yaMontado;
})();
