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
  let agot = { cat: 'todos', q: '', modo: 'platillo', qi: '', cati: 'todos' };
  async function agotados(alCerrar) {
    const d = dialogo('dlg-cp-agotados', 'Agotados de hoy', 'agotados'); fallo(d, null);
    d.onclose = () => { if (typeof window.recargarEstadoCocina === 'function') window.recargarEstadoCocina(); if (typeof alCerrar === 'function') alCerrar(); };
    const c = cuerpo(d); if (!d.open) { c.replaceChildren(h('p', 'ayuda', 'Cargando…')); abrir(d); }
    let r;
    try { r = await pedir(API + 'admin/agotados.php'); } catch (e) { c.replaceChildren(); fallo(d, e); return; }
    const pintar = () => {
      c.replaceChildren();
      c.append(h('p', 'ayuda', 'Lo que agotes sale al instante del menú del cliente y de Tomar pedidos, solo por hoy. Mañana vuelve solo.'));
      const cols = h('div', 'ag-cols'); c.append(cols);
      const izq = h('div', 'ag-izq'), der = h('div', 'ag-der'); cols.append(izq, der);
      const cambiar = async (tipo, x, agotar, boton) => {
        boton.disabled = true;
        try { await enviarJson(API + 'admin/agotados.php', { accion: 'agotar', tipo, id: x.id, disponible: !agotar }); aviso(x.nombre + (agotar ? ' agotado' : ' habilitado')); agotados(alCerrar); }
        catch (e) { fallo(d, e); boton.disabled = false; }
      };
      /* Ventanita al agotar un platillo: agotar uno o varios insumos de su receta, o el platillo completo. */
      const modalAgotar = (x, ins) => {
        const m = document.createElement('dialog'); m.className = 'dlg-agotar';
        const cab = h('div', 'ga-cab'); const tt = h('div', ''); tt.append(h('h3', '', 'Agotar'), h('small', '', x.nombre + ' · hoy'));
        const cierra = h('button', 'ga-x', '×'); cierra.type = 'button'; cierra.setAttribute('aria-label', 'Cerrar'); cab.append(tt, cierra);
        const tip = (t) => { const i = h('span', 'tip', 'i'); i.tabIndex = 0; i.dataset.tip = t; return i; };
        let modo = ''; const sel = new Map(ins.map((i) => [i.id, false]));
        const opI = h('label', 'ga-op'), opP = h('label', 'ga-op');
        const rI = h('input'); rI.type = 'radio'; rI.name = 'ga-modo'; const rP = h('input'); rP.type = 'radio'; rP.name = 'ga-modo';
        const tI = h('div', 'ga-txt'), tP = h('div', 'ga-txt'); const bI = h('b', '', 'Agotar un insumo'); bI.append(tip('Se ocultan hoy todos los platillos que llevan ese insumo en su receta. Mañana vuelven solos.'));
        tI.append(bI, h('small', '', 'Elige qué se acabó de su receta'));
        const bP = h('b', '', 'Agotar el platillo completo'); bP.append(tip('Solo este platillo sale del menú del cliente y de Tomar pedidos hoy. Mañana vuelve solo.'));
        tP.append(bP, h('small', '', 'Sale del menú del cliente y de Tomar pedidos'));
        opI.append(rI, tI); opP.append(rP, tP);
        const zona = h('div', 'ga-insumos'); zona.hidden = true; const efecto = h('p', 'ga-efecto'); zona.append(efecto);
        const grupos = ins.map((i) => ({ id: i.id, nombre: i.nombre, propio: true, marcado: false, hijos: [] }));
        const arbol = arbolSel({ raiz: 'Insumos de la receta', abierto: true, grupos, alCambiar: () => {
          for (const g of grupos) sel.set(g.id, !!g.marcado);
          actualiza();
        } });
        zona.prepend(arbol.nodo);
        const err = h('p', 'msg-error ga-err'); err.setAttribute('role', 'alert');
        const no = h('button', 'btn', 'Cancelar'); no.type = 'button'; const si = h('button', 'btn principal', 'Agotar'); si.type = 'button';
        const pie = h('div', 'ga-pie'); pie.append(err, no, si);
        const marcados = () => ins.filter((i) => sel.get(i.id));
        function actualiza() {
          opI.classList.toggle('on', modo === 'i'); opP.classList.toggle('on', modo === 'p'); zona.hidden = modo !== 'i';
          const mk = marcados(), otros = [...new Set(mk.flatMap((i) => i.platillos).filter((n) => n !== x.nombre))];
          efecto.textContent = !mk.length ? '' : otros.length ? 'También se ocultarán hoy: ' + otros.slice(0, 6).join(', ') + (otros.length > 6 ? ' y ' + (otros.length - 6) + ' más' : '') : 'No afecta a otros platillos.';
          si.textContent = modo === 'p' ? 'Agotar platillo' : modo === 'i' && mk.length ? (mk.length === 1 ? 'Agotar 1 insumo' : 'Agotar ' + mk.length + ' insumos') : 'Agotar';
          err.textContent = '';
        }
        rI.addEventListener('change', () => { modo = 'i'; actualiza(); }); rP.addEventListener('change', () => { modo = 'p'; actualiza(); });
        no.addEventListener('click', () => m.close()); cierra.addEventListener('click', () => m.close());
        m.addEventListener('click', (ev) => { if (ev.target === m) m.close(); });
        m.addEventListener('close', () => m.remove());
        si.addEventListener('click', async () => {
          if (!modo) { err.textContent = 'Elige una opción.'; return; }
          const mk = marcados(); if (modo === 'i' && !mk.length) { err.textContent = 'Marca al menos un insumo.'; return; }
          si.disabled = no.disabled = true; err.textContent = '';
          try {
            if (modo === 'p') { await enviarJson(API + 'admin/agotados.php', { accion: 'agotar', tipo: 'producto', id: x.id, disponible: false }); aviso(x.nombre + ' agotado'); }
            else {
              const ocultos = new Set();
              for (const i of mk) { const res = await enviarJson(API + 'admin/agotados.php', { accion: 'agotar_insumo', id: i.id, disponible: false }); for (const n of res.platillos || []) ocultos.add(n); }
              aviso(mk.map((i) => i.nombre).join(', ') + ' agotado' + (mk.length === 1 ? '' : 's') + (ocultos.size ? ' · ' + ocultos.size + ' platillo' + (ocultos.size === 1 ? '' : 's') + ' oculto' + (ocultos.size === 1 ? '' : 's') : ''));
            }
            m.close(); agotados(alCerrar);
          } catch (e) { err.textContent = e.message || 'No se pudo agotar.'; si.disabled = no.disabled = false; }
        });
        m.append(cab, opI, zona, opP, pie); document.body.append(m); m.showModal(); actualiza();
      };
      /* Ventanita al agotar un combo: un platillo suyo (completo) o insumos de sus platillos, o el combo completo. */
      const modalCombo = (k) => {
        const m = document.createElement('dialog'); m.className = 'dlg-agotar';
        const cab = h('div', 'ga-cab'); const tt = h('div', ''); tt.append(h('h3', '', 'Agotar'), h('small', '', k.nombre + ' · hoy'));
        const cierra = h('button', 'ga-x', '×'); cierra.type = 'button'; cierra.setAttribute('aria-label', 'Cerrar'); cab.append(tt, cierra);
        const tip = (t) => { const i = h('span', 'tip', 'i'); i.tabIndex = 0; i.dataset.tip = t; return i; };
        // Platillos distintos del combo (de todos sus espacios), con los insumos de su receta que aún no están agotados
        const porId = new Map(r.productos.map((p) => [p.id, p]));
        const vistos = new Set(), platillos = [];
        for (const e of k.espacios || []) for (const pid of e.productos) {
          const p = porId.get(pid); if (!p || vistos.has(pid)) continue; vistos.add(pid);
          platillos.push({ p, esp: e.nombre, insumos: r.por_insumo ? (r.insumos_dia || []).filter((i) => !i.agotado && (i.platillos || []).includes(p.nombre)) : [] });
        }
        let modo = ''; const insSel = new Set();
        const grupos = platillos.map((q) => ({ id: q.p.id, nombre: q.p.nombre, propio: true, marcado: false, disabled: q.p.agotado, razon: 'Ya está agotado hoy', nota: q.p.agotado ? 'ya agotado' : '',
          hijos: q.insumos.map((i) => ({ id: i.id, nombre: i.nombre, marcado: false })) }));
        const opI = h('label', 'ga-op'), opC = h('label', 'ga-op');
        const rI = h('input'); rI.type = 'radio'; rI.name = 'ga-modo'; const rC = h('input'); rC.type = 'radio'; rC.name = 'ga-modo';
        const tI = h('div', 'ga-txt'), tC = h('div', 'ga-txt');
        const bI = h('b', '', 'Agotar algo del combo'); bI.append(tip('Elige un platillo del combo o los insumos que se acabaron. El combo se oculta hoy solo si a un espacio se le acaban todas sus opciones.'));
        tI.append(bI, h('small', '', r.por_insumo ? 'Elige el platillo y lo que se acabó' : 'Elige el platillo que se acabó'));
        const bC = h('b', '', 'Agotar el combo completo'); bC.append(tip('Solo este combo sale del menú hoy. Sus platillos siguen disponibles por separado.'));
        tC.append(bC, h('small', '', 'Sale del menú del cliente y de Tomar pedidos'));
        opI.append(rI, tI); opC.append(rC, tC);
        const zona = h('div', 'ga-insumos'); zona.hidden = true; const efecto = h('p', 'ga-efecto');
        let arbol = null;
        const alCambiar = () => {
          // Un mismo insumo en varios platillos se marca (o desmarca) en todos a la vez
          const ids = new Set(grupos.flatMap((g) => g.hijos.map((x) => x.id)));
          for (const id of ids) {
            const hs = grupos.filter((g) => !g.marcado).flatMap((g) => g.hijos.filter((x) => x.id === id));
            const antes = insSel.has(id), ahora = antes ? hs.every((x) => x.marcado) : hs.some((x) => x.marcado);
            for (const g of grupos) for (const x of g.hijos) if (x.id === id) x.marcado = ahora;
            ahora ? insSel.add(id) : insSel.delete(id);
          }
          arbol.refrescar(); actualiza();
        };
        arbol = arbolSel({ raiz: 'Platillos del combo', abierto: true, grupos, alCambiar });
        zona.append(arbol.nodo, efecto);
        const err = h('p', 'msg-error ga-err'); err.setAttribute('role', 'alert');
        const no = h('button', 'btn', 'Cancelar'); no.type = 'button'; const si = h('button', 'btn principal', 'Agotar'); si.type = 'button';
        const pie = h('div', 'ga-pie'); pie.append(err, no, si);
        const enteros = () => grupos.filter((g) => g.marcado && !g.disabled);
        function actualiza() {
          opI.classList.toggle('on', modo === 'i'); opC.classList.toggle('on', modo === 'c'); zona.hidden = modo !== 'i';
          const pl = enteros(), nI = insSel.size;
          // ¿Se ocultará el combo? Sí si algún espacio se queda sin opciones disponibles
          const fuera = new Set(r.productos.filter((p) => p.agotado).map((p) => p.id));
          for (const g of pl) fuera.add(g.id);
          for (const q of platillos) if (q.insumos.some((i) => insSel.has(i.id))) fuera.add(q.p.id);
          const oculta = (k.espacios || []).some((e) => e.productos.length && e.productos.every((id) => fuera.has(id)));
          const otros = [...new Set([...insSel].flatMap((id) => ((r.insumos_dia || []).find((i) => i.id === id) || {}).platillos || []).filter((n) => !platillos.some((q) => q.p.nombre === n)))];
          efecto.textContent = !pl.length && !nI ? '' : (oculta ? 'Hoy se ocultará el combo' : 'El combo sigue a la venta: a cada espacio le quedan otras opciones') + (otros.length ? ' · También se ocultarán: ' + otros.slice(0, 5).join(', ') + (otros.length > 5 ? ' y ' + (otros.length - 5) + ' más' : '') : '');
          const pt = pl.length ? pl.length + (pl.length === 1 ? ' platillo' : ' platillos') : '', it = nI ? nI + (nI === 1 ? ' insumo' : ' insumos') : '';
          si.textContent = modo === 'c' ? 'Agotar combo' : modo === 'i' && (pt || it) ? 'Agotar ' + [pt, it].filter(Boolean).join(' y ') : 'Agotar';
          err.textContent = '';
        }
        rI.addEventListener('change', () => { modo = 'i'; actualiza(); }); rC.addEventListener('change', () => { modo = 'c'; actualiza(); });
        no.addEventListener('click', () => m.close()); cierra.addEventListener('click', () => m.close());
        m.addEventListener('click', (ev) => { if (ev.target === m) m.close(); });
        m.addEventListener('close', () => m.remove());
        si.addEventListener('click', async () => {
          if (!modo) { err.textContent = 'Elige una opción.'; return; }
          const pl = enteros(); if (modo === 'i' && !pl.length && !insSel.size) { err.textContent = 'Marca un platillo o al menos un insumo.'; return; }
          si.disabled = no.disabled = true; err.textContent = '';
          try {
            if (modo === 'c') { await enviarJson(API + 'admin/agotados.php', { accion: 'agotar', tipo: 'combo', id: k.id, disponible: false }); aviso(k.nombre + ' agotado'); }
            else {
              for (const g of pl) await enviarJson(API + 'admin/agotados.php', { accion: 'agotar', tipo: 'producto', id: g.id, disponible: false });
              for (const id of insSel) await enviarJson(API + 'admin/agotados.php', { accion: 'agotar_insumo', id, disponible: false });
              aviso('Agotado: ' + [...pl.map((g) => g.nombre), ...[...insSel].map((id) => (r.insumos_dia.find((i) => i.id === id) || {}).nombre)].filter(Boolean).join(', '));
            }
            m.close(); agotados(alCerrar);
          } catch (e) { err.textContent = e.message || 'No se pudo agotar.'; si.disabled = no.disabled = false; }
        });
        m.append(cab, opI, zona, opC, pie); document.body.append(m); m.showModal(); actualiza();
      };
      /* ---- Izquierda: lo disponible (por platillo o por insumo) ---- */
      if (!r.por_insumo) agot.modo = 'platillo';
      if (r.por_insumo) {
        const seg = h('div', 'ag-modo'); seg.setAttribute('role', 'tablist');
        for (const [v, t, s] of [['platillo', 'Por platillo', r.productos.length + r.combos.length], ['insumo', 'Por insumo', r.insumos_dia.length]]) {
          const b = h('button', 'ag-modo-b' + (agot.modo === v ? ' on' : ''), ''); b.type = 'button'; b.append(h('span', '', t), h('em', '', String(s)));
          b.addEventListener('click', () => { agot.modo = v; pintar(); }); seg.append(b);
        }
        izq.append(seg);
      }
      const accionInsumo = async (x, agotar, boton) => {
        boton.disabled = true;
        try { const res = await enviarJson(API + 'admin/agotados.php', { accion: 'agotar_insumo', id: x.id, disponible: !agotar }); aviso(agotar ? x.nombre + ' agotado' + (res.platillos && res.platillos.length ? ' · ' + res.platillos.length + ' platillo' + (res.platillos.length === 1 ? '' : 's') + ' oculto' + (res.platillos.length === 1 ? '' : 's') : '') : x.nombre + ' habilitado' + (res.platillos && res.platillos.length ? ' · volvieron ' + res.platillos.length : '')); agotados(alCerrar); }
        catch (e) { fallo(d, e); boton.disabled = false; }
      };
      if (agot.modo === 'insumo') {
        const busca = h('div', 'ag-busca'); busca.append(h('span', 'ag-lupa', '🔍'));
        const q = h('input'); q.type = 'search'; q.placeholder = 'Buscar insumo…'; q.value = agot.qi; q.setAttribute('aria-label', 'Buscar insumo'); busca.append(q);
        const cats = [...new Set(r.insumos_dia.map((i) => i.categoria || 'Otros'))].sort((x, y) => x.localeCompare(y, 'es'));
        if (agot.cati !== 'todos' && !cats.includes(agot.cati)) agot.cati = 'todos';
        const cp = h('select', 'ag-sel'); cp.setAttribute('aria-label', 'Categoría'); const fil = h('div', 'ag-filtro'); fil.append(busca, cp); izq.append(fil);
        cp.addEventListener('change', () => { agot.cati = cp.value; lleno(); });
        const lista = h('div', 'ag-tarjetas'); izq.append(lista);
        izq.append(h('p', 'ayuda ag-nota', 'Al agotar un insumo se ocultan, solo por hoy, todos los platillos que lo llevan en su receta. Mañana vuelven solos.'));
        const lleno = () => {
          cp.replaceChildren();
          for (const [v, t] of [['todos', 'Todas las categorías'], ...cats.map((x) => [x, x])]) {
            const del = r.insumos_dia.filter((i) => v === 'todos' || (i.categoria || 'Otros') === v);
            const off = del.filter((i) => i.agotado).length;
            cp.append(new Option(t + ' (' + (del.length - off) + ')' + (off ? ' · ' + off + ' agotado' + (off === 1 ? '' : 's') : ''), v));
          }
          cp.value = agot.cati;
          lista.replaceChildren(); const t = agot.qi.trim().toLowerCase();
          for (const x of r.insumos_dia) {
            if (x.agotado || (t && !x.nombre.toLowerCase().includes(t))) continue;
            if (agot.cati !== 'todos' && (x.categoria || 'Otros') !== agot.cati) continue;
            const f = h('div', 'ag-tarj'); const n = h('div', 'ag-nom');
            const sub = h('small', '', (x.categoria || 'Otros') + ' · ' + (x.platillos.length ? 'Lo llevan ' + x.platillos.length + ' platillo' + (x.platillos.length === 1 ? '' : 's') : 'Sin platillos con receta')); sub.title = x.platillos.join(', ');
            n.append(h('b', '', x.nombre), sub);
            const b = h('button', 'btn ag-agotar', 'Agotar insumo'); b.type = 'button';
            b.addEventListener('click', () => {
              f.replaceChildren(); f.classList.add('confirma');
              const m = h('div', 'ag-nom'); m.append(h('b', '', '¿Agotar ' + x.nombre + '?'), h('small', '', x.platillos.length ? 'Hoy se ocultarán: ' + x.platillos.slice(0, 6).join(', ') + (x.platillos.length > 6 ? ' y ' + (x.platillos.length - 6) + ' más' : '') + '.' : 'No hay platillos con receta; solo avisará a Resurtir y a «Por comprar».'));
              const ac = h('div', 'ag-acc'); const si = h('button', 'btn principal chico', 'Sí, agotar'); si.type = 'button'; si.addEventListener('click', () => accionInsumo(x, true, si));
              const no = h('button', 'btn chico', 'No'); no.type = 'button'; no.addEventListener('click', lleno); ac.append(si, no); f.append(m, ac);
            });
            f.append(n, b); lista.append(f);
          }
          if (!lista.children.length) lista.append(h('p', 'ayuda', t ? 'Sin resultados.' : 'No queda ningún insumo por agotar aquí.'));
        };
        q.addEventListener('input', () => { agot.qi = q.value; lleno(); });
        lleno();
      } else {
      const busca = h('div', 'ag-busca'); busca.append(h('span', 'ag-lupa', '🔍'));
      const q = h('input'); q.type = 'search'; q.placeholder = 'Buscar platillo o combo…'; q.value = agot.q; q.setAttribute('aria-label', 'Buscar platillo'); busca.append(q);
      const todos = [...r.combos.map((x) => ({ tipo: 'combo', cat: '@combos', x })), ...r.productos.map((x) => ({ tipo: 'producto', cat: x.categoria, x }))];
      const cats = [...new Set(r.productos.map((p) => p.categoria))];
      const opciones = [['todos', 'Todos'], ...(r.combos.length ? [['@combos', 'Combos']] : []), ...cats.map((x) => [x, x])];
      if (!opciones.some(([v]) => v === agot.cat)) agot.cat = 'todos';
      const cp = h('select', 'ag-sel'); cp.setAttribute('aria-label', 'Categoría'); const fil = h('div', 'ag-filtro'); fil.append(busca, cp); izq.append(fil);
      cp.addEventListener('change', () => { agot.cat = cp.value; lleno(); });
      const lista = h('div', 'ag-tarjetas'); izq.append(lista);
      const lleno = () => {
        cp.replaceChildren();
        for (const [v, t] of opciones) {
          const del = v === 'todos' ? todos : todos.filter((e) => e.cat === v);
          const libres = del.filter((e) => !e.x.agotado).length, off = del.length - libres;
          cp.append(new Option((v === 'todos' ? 'Todas las categorías' : t) + ' (' + libres + ')' + (off ? ' · ' + off + ' agotado' + (off === 1 ? '' : 's') : ''), v));
        }
        cp.value = agot.cat;
        lista.replaceChildren(); const t = agot.q.trim().toLowerCase();
        for (const { tipo, cat, x } of todos) {
          if (x.agotado || (t && !x.nombre.toLowerCase().includes(t))) continue;
          if (agot.cat !== 'todos' && cat !== agot.cat) continue;
          const f = h('div', 'ag-tarj'); const n = h('div', 'ag-nom'); n.append(h('b', '', x.nombre), h('small', '', tipo === 'combo' ? 'Combo' : x.categoria));
          const b = h('button', 'btn ag-agotar', 'Agotar'); b.type = 'button';
          b.addEventListener('click', () => {
            if (tipo === 'combo') { const ps = new Set((x.espacios || []).flatMap((e) => e.productos)); if (r.productos.some((p) => ps.has(p.id))) { modalCombo(x); return; } cambiar(tipo, x, true, b); return; }
            const ins = tipo === 'producto' && r.por_insumo ? (r.insumos_dia || []).filter((i) => !i.agotado && (i.platillos || []).includes(x.nombre)) : [];
            if (ins.length) modalAgotar(x, ins); else cambiar(tipo, x, true, b);   // sin receta (o sin inventario) se agota directo, como antes
          });
          f.append(n, b); lista.append(f);
        }
        if (!lista.children.length) lista.append(h('p', 'ayuda', t ? 'Sin resultados.' : 'No queda nada por agotar aquí.'));
      };
      q.addEventListener('input', () => { agot.q = q.value; lleno(); });
      lleno();
      }
      /* ---- Derecha: agotados de hoy, con quién lo marcó y qué se acabó ---- */
      const ago = [...r.combos.filter((k) => k.agotado).map((x) => ['combo', x]), ...r.productos.filter((p) => p.agotado).map((x) => ['producto', x])];
      const reg = (x, tipo) => r.registro.find((g) => g.nombre === x.nombre && (g.tipo === 'combo') === (tipo === 'combo') && !g.habilitado);
      const insAgot = (r.insumos_dia || []).filter((i) => i.agotado);
      const cab = h('div', 'ag-der-cab'); cab.append(h('h3', 'ag-tit', 'Agotados hoy'), h('span', 'ag-cuenta', String(ago.length + insAgot.length))); der.append(cab);
      if (insAgot.length) {
        der.append(h('div', 'ag-sub', 'Insumos (' + insAgot.length + ')'));
        for (const x of insAgot) {
          const f = h('div', 'ag-ficha insumo'); const n = h('div', 'ag-nom'); n.append(h('b', '', x.nombre), h('small', '', 'Lo marcó ' + (x.marcado_por || 'alguien') + ' · ' + x.hora));
          const ocultos = r.productos.filter((p) => p.agotado && x.platillos.includes(p.nombre)).map((p) => p.nombre);
          if (ocultos.length) { const ch = h('span', 'ag-insumos'); ch.append(h('small', '', 'Ocultos hoy:')); for (const nm of ocultos) ch.append(h('span', 'ag-ins', nm)); n.append(ch); }
          else n.append(h('small', '', x.platillos.length ? 'Sus platillos ya estaban agotados.' : 'Sin platillos con receta.'));
          const acc = h('div', 'ag-acc'); const bh = h('button', 'btn chico', 'Habilitar insumo'); bh.type = 'button'; bh.addEventListener('click', () => accionInsumo(x, false, bh)); acc.append(bh);
          f.append(n, acc); der.append(f);
        }
        if (ago.length) der.append(h('div', 'ag-sub', 'Platillos y combos (' + ago.length + ')'));
      }
      const pend = r.registro.filter((x) => x.pendiente);
      if (pend.length) der.append(h('p', 'ag-aviso', '⚠ Falta indicar qué se acabó en ' + pend.length + (pend.length === 1 ? ' platillo.' : ' platillos.')));
      for (const [tipo, x] of ago) {
        const g = reg(x, tipo);
        const f = h('div', 'ag-ficha' + (g && g.pendiente ? ' pendiente' : '')); const n = h('div', 'ag-nom'); n.append(h('b', '', x.nombre + (tipo === 'combo' ? ' (combo)' : '')));
        const porPlatillo = tipo === 'combo' && !x.directo;
        if (g) n.append(h('small', '', 'Lo marcó ' + (g.marcado_por || 'alguien') + ' · ' + g.hora));
        if (porPlatillo) n.append(h('small', '', x.motivo || 'Agotado por un platillo'));
        if (g && g.pendiente) n.append(h('span', 'ag-falta', 'Falta indicar qué se acabó'));
        else if (g && g.causa === 'insumos') { const ins = h('span', 'ag-insumos'); ins.append(h('small', '', 'Se acabó:')); for (const nom of g.insumos || []) ins.append(h('span', 'ag-ins', nom)); n.append(ins); if (g.indicado_por) n.append(h('small', '', 'Lo indicó ' + g.indicado_por)); }
        else if (g && g.causa === 'solo_platillo') n.append(h('small', '', 'Solo se acabó el platillo' + (g.indicado_por ? ' · lo indicó ' + g.indicado_por : '')));
        else if (g && !g.causa) n.append(h('small', '', 'No se indicó qué se acabó'));
        const acc = h('div', 'ag-acc');
        if (g && g.pendiente) { const bi = h('button', 'btn principal chico', 'Indicar qué se acabó'); bi.type = 'button'; bi.addEventListener('click', () => indicar(d, r, g, () => agotados(alCerrar))); acc.append(bi); }
        if (!porPlatillo) { const bh = h('button', 'btn chico', 'Habilitar'); bh.type = 'button'; bh.addEventListener('click', () => cambiar(tipo, x, false, bh)); acc.append(bh); }
        f.append(n, acc); der.append(f);
      }
      if (!ago.length && !insAgot.length) der.append(h('p', 'ayuda', 'Nada agotado por ahora. 🎉'));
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
