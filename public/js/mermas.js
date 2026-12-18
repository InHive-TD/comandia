/* Registrar mermas: lista de insumos a la izquierda y panel de captura a la derecha. Lo usan Administración (Inventario → Mermas) y Cocina, Caja y Tomar pedidos. */
(function () {
  const h = (t, c, x) => { const n = document.createElement(t); if (c) n.className = c; if (x !== undefined) n.textContent = x; return n; };
  const num = (n) => Number(n).toLocaleString('es-MX', { maximumFractionDigits: 3 });
  const dinero = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });
  const U = (u) => (u === 'l' ? 'L' : u);
  const PASO = { pza: 1, docena: 1, kg: 0.5, l: 0.5, lb: 0.5, g: 50, ml: 50, mg: 100, oz: 1, cl: 10, taza: 1, cda: 1, cdta: 1 };

  /** o = { insumos:[{id,nombre,categoria,unidad,existencia,costo?}], motivos:[{id,nombre}], registrar:async({insumo_id,cantidad,motivo,nota}) } */
  function crear(o) {
    const S = { q: '', cat: '', sel: null, motivo: o.motivos[0] ? o.motivos[0].id : '' };
    const raiz = h('div', 'mm-cols');
    const izq = h('div', 'mm-izq'), der = h('div', 'mm-der');
    raiz.append(izq, der);
    // Búsqueda + categoría
    const busca = h('div', 'mm-busca'); busca.append(h('span', 'mm-lupa', '🔍'));
    const q = h('input'); q.type = 'search'; q.placeholder = 'Buscar insumo…'; q.setAttribute('aria-label', 'Buscar insumo'); busca.append(q);
    const cats = [...new Set(o.insumos.map((i) => i.categoria || 'Otros'))].sort((a, b) => a.localeCompare(b, 'es'));
    const sc = h('select'); sc.setAttribute('aria-label', 'Categoría'); sc.append(new Option('Todas', ''));
    for (const k of cats) sc.append(new Option(k, k));
    const fila = h('div', 'mm-filtro'); fila.append(busca, sc);
    const lista = h('div', 'mm-lista');
    izq.append(fila, lista);
    const pintarLista = () => {
      lista.replaceChildren(); const t = S.q.trim().toLowerCase();
      const ok = o.insumos.filter((i) => (!S.cat || (i.categoria || 'Otros') === S.cat) && (!t || i.nombre.toLowerCase().includes(t)));
      for (const i of ok) {
        const b = h('button', 'mm-ins' + (S.sel === i.id ? ' on' : '')); b.type = 'button';
        const n = h('span', 'mm-nom'); n.append(h('b', '', i.nombre), h('small', '', i.categoria || 'Otros'));
        const p = h('span', 'mm-pil' + (i.existencia <= 0 ? ' cero' : ''), num(i.existencia) + ' ' + U(i.unidad));
        b.append(n, p); b.addEventListener('click', () => { S.sel = i.id; S.cant = ''; pintarLista(); pintarPanel(); }); lista.append(b);
      }
      if (!ok.length) lista.append(h('p', 'ayuda', 'Sin resultados.'));
    };
    q.addEventListener('input', () => { S.q = q.value; pintarLista(); });
    sc.addEventListener('change', () => { S.cat = sc.value; pintarLista(); });

    const pintarPanel = () => {
      der.replaceChildren();
      const i = o.insumos.find((x) => x.id === S.sel);
      if (!i) { der.append(h('p', 'ayuda mm-vacio', 'Elige un insumo de la lista para registrar su merma.')); return; }
      const tit = h('div', 'mm-tit'); tit.append(h('b', '', i.nombre), h('small', '', 'Hay ' + num(i.existencia) + ' ' + U(i.unidad))); der.append(tit);
      const paso = PASO[i.unidad] || 1;
      const cant = h('input', 'mm-cant'); cant.type = 'number'; cant.min = '0'; cant.step = 'any'; cant.inputMode = 'decimal'; cant.placeholder = '0'; cant.value = S.cant || ''; cant.setAttribute('aria-label', 'Cantidad perdida');
      const menos = h('button', 'mm-paso', '−'); menos.type = 'button'; menos.setAttribute('aria-label', 'Menos');
      const mas = h('button', 'mm-paso', '+'); mas.type = 'button'; mas.setAttribute('aria-label', 'Más');
      const calc = h('div', 'mm-calc');
      const act = () => { S.cant = cant.value; const v = Number(cant.value) || 0; calc.textContent = v > 0 ? (v > i.existencia ? 'Es más de lo que hay (' + num(i.existencia) + ' ' + U(i.unidad) + ').' : 'Quedarán ' + num(Math.round((i.existencia - v) * 1000) / 1000) + ' ' + U(i.unidad) + (i.costo !== undefined ? ' · pérdida estimada ' + dinero.format(v * i.costo) : '')) : ''; calc.classList.toggle('mal', v > i.existencia); };
      menos.addEventListener('click', () => { cant.value = String(Math.max(0, Math.round(((Number(cant.value) || 0) - paso) * 1000) / 1000)); act(); });
      mas.addEventListener('click', () => { cant.value = String(Math.round(((Number(cant.value) || 0) + paso) * 1000) / 1000); act(); });
      cant.addEventListener('input', act);
      const step = h('div', 'mm-step'); step.append(menos, cant, h('span', 'mm-uni', U(i.unidad)), mas);
      const lc = h('div', 'mm-campo'); lc.append(h('label', '', 'Cantidad perdida'), step, calc);
      const chips = h('div', 'mm-chips');
      const nota = h('input'); nota.type = 'text'; nota.maxLength = 255; nota.placeholder = 'Opcional'; nota.value = S.nota || '';
      const ln = h('div', 'mm-campo'); const lbn = h('label', '', 'Nota'); ln.append(lbn, nota);
      const pintaChips = () => { chips.replaceChildren(); for (const m of o.motivos) { const b = h('button', 'mm-chip' + (S.motivo === m.id ? ' on' : ''), m.nombre); b.type = 'button'; b.addEventListener('click', () => { S.motivo = m.id; pintaChips(); lbn.textContent = S.motivo === 'otro' ? 'Nota (obligatoria con «Otro»)' : 'Nota'; }); chips.append(b); } };
      pintaChips(); lbn.textContent = S.motivo === 'otro' ? 'Nota (obligatoria con «Otro»)' : 'Nota';
      const lm = h('div', 'mm-campo'); lm.append(h('label', '', 'Motivo'), chips);
      nota.addEventListener('input', () => { S.nota = nota.value; });
      const err = h('p', 'msg-error'); err.setAttribute('role', 'alert');
      const bt = h('button', 'btn principal mm-reg', 'Registrar merma'); bt.type = 'button';
      bt.addEventListener('click', async () => {
        err.textContent = '';
        if (!(Number(cant.value) > 0)) { err.textContent = 'Escribe cuánto se perdió.'; return; }
        if (S.motivo === 'otro' && !nota.value.trim()) { err.textContent = 'Con el motivo «Otro» escribe una nota.'; return; }
        bt.disabled = true;
        try { await o.registrar({ insumo_id: i.id, cantidad: cant.value, motivo: S.motivo, nota: nota.value }); S.sel = null; S.cant = ''; S.nota = ''; }
        catch (e) { err.textContent = e.message || 'No se pudo registrar.'; bt.disabled = false; }
      });
      der.append(lc, lm, ln, err, bt);
      act();
    };
    pintarLista(); pintarPanel();
    return raiz;
  }
  window.MermasUI = { crear };
})();
