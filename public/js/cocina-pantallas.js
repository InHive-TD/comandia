/* Cocina: «Agotados» (marcar y decir qué se acabó), «Pendiente por preparar» (total por platillo), «Entregadas» (reabrir) (la velocidad está en Inicio).
   Se carga después de cocina-equipo.js, que pone las entradas del menú y trae las ayudas (window.CE). */
(() => {
  const { h, dialogo, cuerpo, fallo, abrir } = window.CE;
  const num = (n) => Number(n).toLocaleString('es-MX', { maximumFractionDigits: 1 });
  const pastillas = (cont, opciones, actual, fn) => {
    cont.replaceChildren();
    for (const [v, t] of opciones) { const b = h('button', 'btn chico' + (String(v) === String(actual) ? ' principal' : ''), t); b.type = 'button'; b.addEventListener('click', () => fn(v)); cont.append(b); }
  };
  const aviso = (t, mal) => { if (typeof avisar === 'function') avisar(t, !!mal); };

  /* ---------------- Agotados ---------------- */
  let agot = { cat: 'todos', q: '' };
  async function agotados(alCerrar) {
    const d = dialogo('dlg-cp-agotados', 'Agotados de hoy', 'agotados'); fallo(d, null);
    d.onclose = () => { if (typeof window.recargarEstadoCocina === 'function') window.recargarEstadoCocina(); if (typeof alCerrar === 'function') alCerrar(); };
    const c = cuerpo(d); if (!d.open) { c.replaceChildren(h('p', 'ayuda', 'Cargando…')); abrir(d); }
    let r;
    try { r = await pedir(API + 'admin/agotados.php'); } catch (e) { c.replaceChildren(); fallo(d, e); return; }
    const pintar = () => {
      c.replaceChildren();
      c.append(h('p', 'ayuda', 'Lo que agotes sale al instante del menú del cliente y de Tomar pedidos. Mañana vuelve solo.'));
      const cols = h('div', 'ag-cols'); c.append(cols);
      const izq = h('div', 'ag-izq'), der = h('div', 'ag-der'); cols.append(izq, der);
      const cambiar = async (tipo, x, agotar, boton) => {
        boton.disabled = true;
        try { await enviarJson(API + 'admin/agotados.php', { accion: 'agotar', tipo, id: x.id, disponible: !agotar }); aviso(x.nombre + (agotar ? ' agotado' : ' habilitado')); agotados(alCerrar); }
        catch (e) { fallo(d, e); boton.disabled = false; }
      };
      /* ---- Izquierda: lo disponible ---- */
      const q = h('input'); q.type = 'search'; q.placeholder = 'Buscar platillo…'; q.value = agot.q; izq.append(q);
      const cats = [...new Set(r.productos.map((p) => p.categoria))];
      const cp = h('div', 'ce-pastillas'); izq.append(cp);
      const opciones = [['todos', 'Todos'], ...(r.combos.length ? [['@combos', 'Combos']] : []), ...cats.map((x) => [x, x])];
      if (!opciones.some(([v]) => v === agot.cat)) agot.cat = 'todos';
      const lista = h('div', 'ce-lista cp-lista'); izq.append(lista);
      const lleno = () => {
        pastillas(cp, opciones, agot.cat, (v) => { agot.cat = v; lleno(); });
        lista.replaceChildren(); const t = agot.q.trim().toLowerCase();
        const fila = (tipo, x, sub) => {
          if (x.agotado || (t && !x.nombre.toLowerCase().includes(t))) return;
          const f = h('div', 'ce-fila'); const n = h('div', 'ce-nom'); n.append(h('b', '', x.nombre), h('small', 'ayuda', sub));
          const b = h('button', 'btn chico', 'Agotar →'); b.type = 'button'; b.addEventListener('click', () => cambiar(tipo, x, true, b));
          f.append(n, b); lista.append(f);
        };
        if (agot.cat === 'todos' || agot.cat === '@combos') for (const k of r.combos) fila('combo', k, 'Combo');
        if (agot.cat !== '@combos') for (const p of r.productos) { if (agot.cat !== 'todos' && p.categoria !== agot.cat) continue; fila('producto', p, p.categoria); }
        if (!lista.children.length) lista.append(h('p', 'ayuda', t ? 'Sin resultados.' : 'No queda nada por agotar aquí.'));
      };
      q.addEventListener('input', () => { agot.q = q.value; lleno(); });
      lleno();
      /* ---- Derecha: agotados de hoy ---- */
      const ago = [...r.combos.filter((k) => k.agotado).map((x) => ['combo', x]), ...r.productos.filter((p) => p.agotado).map((x) => ['producto', x])];
      const reg = (x, tipo) => r.registro.find((g) => g.nombre === x.nombre && (g.tipo === 'combo') === (tipo === 'combo') && !g.habilitado);
      der.append(h('h3', 'ag-tit', 'Agotados hoy (' + ago.length + ')'));
      const pend = r.registro.filter((x) => x.pendiente);
      if (pend.length) der.append(h('p', 'ag-aviso', 'Falta indicar qué se acabó en ' + pend.length + (pend.length === 1 ? ' platillo.' : ' platillos.')));
      for (const [tipo, x] of ago) {
        const g = reg(x, tipo);
        const f = h('div', 'ce-fila ag-fila'); const n = h('div', 'ce-nom'); n.append(h('b', '', x.nombre + (tipo === 'combo' ? ' (combo)' : '')));
        const porPlatillo = tipo === 'combo' && !x.directo;
        if (g && g.pendiente) n.append(h('small', 'ag-falta', 'Falta indicar qué se acabó'));
        else if (g && g.causa === 'insumos') n.append(h('small', 'ayuda', 'Se acabó: ' + (g.insumos || []).join(', ')));
        else if (g && g.causa === 'solo_platillo') n.append(h('small', 'ayuda', 'Solo se acabó el platillo'));
        if (porPlatillo) n.append(h('small', 'ayuda', x.motivo || 'Agotado por un platillo'));
        else if (g && !g.pendiente) n.append(h('small', 'ayuda', 'Marcó ' + (g.marcado_por || 'alguien') + ' · ' + g.hora));
        const acc = h('div', 'ag-acc');
        if (g && g.pendiente) { const bi = h('button', 'btn principal chico', 'Indicar'); bi.type = 'button'; bi.addEventListener('click', () => indicar(d, r, g, () => agotados(alCerrar))); acc.append(bi); }
        if (!porPlatillo) { const bh = h('button', 'btn chico', 'Habilitar'); bh.type = 'button'; bh.addEventListener('click', () => cambiar(tipo, x, false, bh)); acc.append(bh); }
        f.append(n, acc); der.append(f);
      }
      if (!ago.length) der.append(h('p', 'ayuda', 'Nada agotado por ahora. 🎉'));
      const hoy = r.registro.filter((x) => !x.pendiente);
      if (hoy.length) {
        const det = h('details', 'ia-sel'); det.append(h('summary', '', 'Registro de hoy (' + hoy.length + ')'));
        const l = h('div', 'ce-lista');
        for (const x of hoy) {
          const f = h('div', 'ce-fila'); const n = h('div', 'ce-nom');
          const que = x.causa === 'insumos' ? 'Se acabó: ' + (x.insumos || []).join(', ') : x.causa === 'solo_platillo' ? 'Solo se acabó el platillo' : '';
          n.append(h('b', '', x.nombre), h('small', 'ayuda', 'Marcó ' + (x.marcado_por || 'alguien') + ' · ' + x.hora + (x.habilitado ? ' · habilitado de nuevo' : '')), ...(que ? [h('small', 'ayuda', que + (x.indicado_por ? ' (' + x.indicado_por + ')' : ''))] : []));
          f.append(n); l.append(f);
        }
        det.append(l); der.append(det);
      }
    };
    pintar();
  }

  /* Elegir qué se acabó (llega a Resurtir y a «Por comprar») */
  function indicar(d, r, x, despues) {
    const c = cuerpo(d); fallo(d, null); c.replaceChildren();
    c.append(h('h3', '', x.nombre), h('p', 'ayuda', '¿Qué se acabó? Marca los insumos; le llegarán a quien hace las compras.'));
    const sel = new Set();
    const q = h('input'); q.type = 'search'; q.placeholder = 'Buscar insumo…'; c.append(q);
    const todos = h('label', 'ia-sel-fila'); const ct = h('input'); ct.type = 'checkbox'; todos.append(ct, document.createTextNode(' Seleccionar todo lo de la lista')); c.append(todos);
    const lista = h('div', 'ce-lista'); c.append(lista);
    const sug = new Set(x.sugeridos || []);
    const visibles = () => { const t = q.value.trim().toLowerCase(); return [...r.insumos].filter((i) => !t || i.nombre.toLowerCase().includes(t)).sort((a, b) => (sug.has(b.id) - sug.has(a.id)) || a.nombre.localeCompare(b.nombre)); };
    const pinta = () => {
      lista.replaceChildren();
      for (const i of visibles()) {
        const l = h('label', 'ia-sel-fila'); const ck = h('input'); ck.type = 'checkbox'; ck.checked = sel.has(i.id);
        ck.addEventListener('change', () => { ck.checked ? sel.add(i.id) : sel.delete(i.id); ok.disabled = !sel.size; ok.textContent = sel.size ? 'Indicar (' + sel.size + ')' : 'Indicar'; });
        l.append(ck, document.createTextNode(' ' + i.nombre)); if (sug.has(i.id)) l.append(h('small', 'ayuda', ' · de la receta'));
        lista.append(l);
      }
      if (!lista.children.length) lista.append(h('p', 'ayuda', 'Sin resultados.'));
    };
    ct.addEventListener('change', () => { for (const i of visibles()) ct.checked ? sel.add(i.id) : sel.delete(i.id); ok.disabled = !sel.size; ok.textContent = sel.size ? 'Indicar (' + sel.size + ')' : 'Indicar'; pinta(); });
    q.addEventListener('input', pinta);
    const ac = h('div', 'acciones-dialogo');
    const atras = h('button', 'btn', 'Atrás'); atras.type = 'button'; atras.addEventListener('click', despues);
    const solo = h('button', 'btn', 'Solo se acabó el platillo'); solo.type = 'button';
    const ok = h('button', 'btn principal', 'Indicar'); ok.type = 'button'; ok.disabled = true;
    const enviar = async (cuerpoEnvio) => {
      ok.disabled = solo.disabled = true; fallo(d, null);
      try { await enviarJson(API + 'admin/agotados.php', { accion: 'indicar', registro_id: x.id, ...cuerpoEnvio }); aviso('Listo: ' + x.nombre); despues(); }
      catch (e) { fallo(d, e); ok.disabled = !sel.size; solo.disabled = false; }
    };
    ok.addEventListener('click', () => enviar({ insumos: [...sel] }));
    solo.addEventListener('click', () => enviar({ solo_platillo: true }));
    ac.append(atras, solo, ok); c.append(ac); pinta();
  }

  /* ---------------- Pendiente por preparar ---------------- */
  let pen = { parrilla: 0 };
  async function pendiente() {
    const d = dialogo('dlg-cp-pendiente', 'Pendiente por preparar', 'pendiente'); fallo(d, null);
    const c = cuerpo(d); if (!d.open) { c.replaceChildren(h('p', 'ayuda', 'Cargando…')); abrir(d); }
    clearTimeout(d._t); d.onclose = () => clearTimeout(d._t);
    try {
      const r = await pedir(API + 'cocina/pendiente.php' + (pen.parrilla ? '?parrilla=' + pen.parrilla : ''));
      c.replaceChildren(h('p', 'ayuda', 'Total de cada platillo entre todas las órdenes abiertas. Se actualiza solo.'));
      if (r.parrillas.length) { const cp = h('div', 'ce-pastillas'); pastillas(cp, [[0, 'Toda la cocina'], ...r.parrillas.map((p) => [p.id, p.nombre])], pen.parrilla, (v) => { pen.parrilla = Number(v); pendiente(); }); c.append(cp); }
      const l = h('div', 'ce-lista cp-lista');
      for (const p of r.platillos) {
        const f = h('div', 'ce-fila'); const n = h('div', 'ce-nom'); n.append(h('b', '', p.nombre), h('small', 'ayuda', (p.parrilla ? p.parrilla + ' · ' : '') + p.ordenes + (p.ordenes === 1 ? ' orden' : ' órdenes')));
        f.append(n, h('span', 'cp-cant', String(p.cantidad))); l.append(f);
      }
      if (!r.platillos.length) l.append(h('p', 'ayuda', 'No hay nada pendiente. 🎉'));
      c.append(l, h('p', 'ayuda', 'Total: ' + r.total + ' pieza' + (r.total === 1 ? '' : 's')));
      d._t = setTimeout(() => { if (d.open) pendiente(); }, 15000);
    } catch (e) { c.replaceChildren(); fallo(d, e); }
  }

  /* ---------------- Entregadas ---------------- */
  let entQ = '';
  async function entregadas() {
    const d = dialogo('dlg-cp-entregadas', 'Entregadas', 'entregadas'); fallo(d, null);
    const c = cuerpo(d); if (!d.open) { c.replaceChildren(h('p', 'ayuda', 'Cargando…')); abrir(d); }
    try {
      const r = await pedir(API + 'cocina/entregadas.php' + (entQ ? '?q=' + encodeURIComponent(entQ) : ''));
      c.replaceChildren(h('p', 'ayuda', 'Las últimas órdenes entregadas. ' + (r.puede_reabrir ? 'Reábrela si hubo un error o una queja: vuelve a Cocina con prioridad y su tiempo de entrega original no cambia.' : '')));
      const q = h('input'); q.type = 'search'; q.placeholder = 'Buscar por turno, cliente o mesa'; q.value = entQ; c.append(q);
      let t = 0; q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { entQ = q.value.trim(); entregadas(); }, 350); });
      const l = h('div', 'ce-lista cp-lista');
      const MOD = { aqui: 'Comer aquí', llevar: 'Para llevar', recoger: 'Recoger', domicilio: 'Domicilio' };
      for (const o of r.ordenes) {
        const f = h('div', 'ce-fila'); const n = h('div', 'ce-nom');
        n.append(h('b', '', '#' + o.turno.split('-').pop() + (o.cliente ? ' · ' + o.cliente : '') + (o.mesa ? ' · Mesa ' + o.mesa : '')), h('small', 'ayuda', (MOD[o.modalidad] || o.modalidad) + ' · ' + o.unidades + ' pza' + (o.hora ? ' · entregada ' + o.hora : '')));
        const der = h('div', 'ce-op');
        if (o.minutos !== null) { const tt = h('span', 'cp-min' + (o.minutos > r.meta_min ? ' mal' : ''), num(o.minutos) + ' min'); der.append(tt); }
        const b = h('button', 'btn chico', 'Reabrir'); b.type = 'button'; b.hidden = !r.puede_reabrir;
        b.addEventListener('click', async () => {
          if (typeof confirmar === 'function' && !(await confirmar('¿Reabrir la orden #' + o.turno.split('-').pop() + '? Vuelve a Cocina con prioridad.', { si: 'Reabrir' }))) return;
          b.disabled = true;
          try { await enviarJson(API + 'cocina.php', { accion: 'reabrir_entregada', orden_id: o.id }); aviso('Orden reabierta'); entregadas(); if (typeof cargar === 'function') try { cargar(); } catch { /* el tablero se actualiza solo */ } }
          catch (e) { fallo(d, e); b.disabled = false; }
        });
        der.append(b); f.append(n, der); l.append(f);
      }
      if (!r.ordenes.length) l.append(h('p', 'ayuda', 'No hay órdenes entregadas en las últimas 24 horas.'));
      c.append(l);
    } catch (e) { c.replaceChildren(); fallo(d, e); }
  }

  window.CocinaPantallas = { agotados, pendiente, entregadas };
  if (typeof window.iniciarCocinaMenu === 'function') window.iniciarCocinaMenu();   // ya cargó este archivo: que el menú incluya las entradas nuevas
})();
