/**
 * Pantalla «lista a la izquierda + editor a la derecha» (la de Inventario → Insumos), reutilizable.
 * Se carga después de comun.js; usa `el`, `entrada` y `boton` (globales de la aplicación).
 */

let menusFlotantesListo = false;

/** Botón con menú desplegable chico. `itemsFn` devuelve [{texto, fn|href, marcado, extra, titulo}] o 'sep'; se evalúa al abrir. */
function menuFlotante(btn, itemsFn) {
  if (!menusFlotantesListo) { menusFlotantesListo = true; document.addEventListener('click', () => document.querySelectorAll('.ins-menu').forEach((m) => { m.hidden = true; })); }
  const env = el('span', 'ins-rel'); const caja = el('div', 'ins-menu'); caja.hidden = true;
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const abrir = caja.hidden;
    document.querySelectorAll('.ins-menu').forEach((m) => { m.hidden = true; });
    if (!abrir) return;
    caja.replaceChildren();
    for (const it of itemsFn()) {
      if (it === 'sep') { caja.append(el('hr')); continue; }
      if (it.cabecera) { caja.append(el('div', 'ins-menu-cab', it.cabecera)); continue; }
      const f = it.href ? el('a', 'ins-menu-it') : el('button', 'ins-menu-it');
      if (it.sangria) f.classList.add('ins-menu-sub');
      if (it.href) { f.href = it.href; f.download = ''; } else f.type = 'button';
      if (it.titulo) f.title = it.titulo;
      if (it.oculto) f.hidden = true;
      f.append(el('span', '', (it.marcado ? '✓ ' : '') + it.texto));
      if (it.extra !== undefined) f.append(el('small', '', String(it.extra)));
      f.addEventListener('click', () => { caja.hidden = true; if (it.fn) it.fn(); });
      caja.append(f);
    }
    caja.hidden = false;
  });
  env.append(btn, caja);
  return env;
}

const MAESTRO_EMBUDO = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M2 3h12l-4.5 5.5V13l-3 1.5V8.5z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>';
const maestroFlechas = (arriba) => `<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="${arriba ? 'M4 7l4-4 4 4M4 13l4-4 4 4' : 'M4 3l4 4 4-4M4 9l4 4 4-4'}"/></svg>`;

/**
 * Columna izquierda estándar: buscador + «＋ Nuevo» + filtro (embudo), expandir/colapsar todo y la lista (por grupos o plana).
 * Opciones:
 *  S            estado que persiste la pantalla: { q, f, ab:{clave:true} } (se rellena solo)
 *  nuevo        { texto:'＋ Platillo', tit, fn() } o null (sin permiso)
 *  filtros      [[clave, texto]] y pasa(item, clave); sin filtros no se dibuja el embudo
 *  filtroExtra  (opcional) segundo filtro dentro del embudo: { titulo, etiqueta, opciones:[[valor,texto]], def, valor(), poner(v) }
 *  grupos()     [{ k, nombre, items, acc:[{txt, tit, fn}] }]; con { plano:true } una sola lista sin encabezados (k = null)
 *  busqueda(it) texto donde se busca
 *  fila(it)     { n: nombre, c: texto o nodo a la derecha, off: apagado }
 *  accFila(it)  acciones chicas que aparecen en la fila elegida: [{txt, tit, fn, apagado}]
 *  sel(it)      ¿es el elegido?     elegir(it)  al tocarlo
 *  vacio        texto cuando no hay nada;  placeholder / titBusca del buscador
 *  alCambiar()  se llama al abrir o cerrar grupos (para recordarlo)
 * Devuelve { el, pintar }.
 */
function listaMaestra(o) {
  const S = o.S; S.q = S.q || ''; S.f = S.f || 'todos'; S.ab = S.ab || {};
  const filtros = o.filtros || null;
  const izq = el('div', 'ins-izq');
  const busca = entrada('search', S.q, { placeholder: o.placeholder || 'Buscar…' }); busca.className = 'ins-busca'; if (o.titBusca) busca.title = o.titBusca;
  busca.addEventListener('input', () => { S.q = busca.value; pintar(); });
  const fila = el('div', 'ins-fila-busca'); fila.append(busca);
  if (o.nuevo) { const b = boton(o.nuevo.texto, () => o.nuevo.fn(null), 'principal chico'); if (o.nuevo.tit) b.title = o.nuevo.tit; fila.append(b); }
  let bFil = null;
  const fxs = [].concat(o.filtroExtra || []).filter(Boolean);   // filtros extra (uno o varios) (una opción de varias): { titulo, opciones: [[valor, texto]], valor(), poner(v), def }
  if (filtros || fxs.length) {
    bFil = boton('', () => {}, 'chico ins-fbtn'); bFil.innerHTML = MAESTRO_EMBUDO; bFil.title = 'Filtrar'; bFil.setAttribute('aria-label', 'Filtrar');
    fila.append(menuFlotante(bFil, () => {
      const todos = o.grupos().flatMap((g) => g.items);
      const base = (filtros || []).map(([k, t]) => ({ texto: t, marcado: S.f === k, extra: todos.filter((i) => o.pasa(i, k)).length, fn: () => { S.f = k; pintar(); } }));
      if (!fxs.length) return base;
      const secciones = fxs.map((fx) => [{ cabecera: fx.titulo }, ...fx.opciones.map(([v, t]) => ({ texto: t, sangria: true, marcado: fx.valor() === v, fn: () => fx.poner(v) }))]);
      if (filtros) secciones.push([{ cabecera: 'Estado' }, ...base.map((b) => ({ ...b, sangria: true }))]);
      return secciones.flatMap((sec, n) => (n ? ['sep', ...sec] : sec));
    }));
  }
  const sub = el('div', 'ins-sub'); const etq = el('span'); const relleno = el('span', 'ins-sp');
  const bExp = el('button', 'ins-mini2'); bExp.type = 'button'; bExp.innerHTML = maestroFlechas(false); bExp.title = 'Expandir todo'; bExp.setAttribute('aria-label', 'Expandir todo');
  const bCol = el('button', 'ins-mini2'); bCol.type = 'button'; bCol.innerHTML = maestroFlechas(true); bCol.title = 'Colapsar todo'; bCol.setAttribute('aria-label', 'Colapsar todo');
  const claves = () => o.grupos().filter((g) => g.k !== null).map((g) => g.k);
  bExp.addEventListener('click', () => { for (const k of claves()) S.ab[k] = true; if (o.alCambiar) o.alCambiar(); pintar(); });
  bCol.addEventListener('click', () => { for (const k of claves()) S.ab[k] = false; if (o.alCambiar) o.alCambiar(); pintar(); });
  sub.append(etq, relleno, bExp, bCol);
  const arbol = el('div', 'ins-arbol');
  izq.append(fila, sub, arbol);

  function pintar() {
    const grupos = o.grupos();
    const agrupado = grupos.some((g) => g.k !== null);
    const q = sinAcentos(S.q.trim());
    const filtrando = q !== '' || S.f !== 'todos';
    if (bFil) bFil.classList.toggle('act', S.f !== 'todos' || fxs.some((fx) => fx.valor() !== fx.def));
    etq.replaceChildren();
    if (filtros && S.f !== 'todos') {
      const t = el('button', 'ins-etq'); t.type = 'button'; t.title = 'Quitar el filtro';
      t.append(filtros.find((x) => x[0] === S.f)[1] + ' ×'); t.addEventListener('click', () => { S.f = 'todos'; pintar(); });
      etq.append(t);
    }
    for (const fx of fxs) {
      if (!(fx.siempre || fx.valor() !== fx.def)) continue;
      const t = el('button', 'ins-etq'); t.type = 'button'; t.title = fx.siempre ? 'Cámbialo desde el icono de filtros' : 'Quitar el filtro';
      t.append(fx.etiqueta + ': ' + (fx.opciones.find((x) => x[0] === fx.valor()) || ['', ''])[1] + (fx.siempre ? '' : ' ×')); if (!fx.siempre) t.addEventListener('click', () => fx.poner(fx.def)); else t.style.cursor = 'default';
      etq.append(t);
    }
    sub.hidden = !agrupado && !(filtros && S.f !== 'todos') && !fxs.some((fx) => fx.siempre || fx.valor() !== fx.def);
    bExp.hidden = bCol.hidden = !agrupado || filtrando;
    if (agrupado) { const ks = claves(); bExp.disabled = ks.every((k) => S.ab[k]); bCol.disabled = !ks.some((k) => S.ab[k]); }
    arbol.replaceChildren();
    let hay = false;
    for (const g of grupos) {
      const lista = g.items.filter((i) => (!filtros || o.pasa(i, S.f)) && (!q || sinAcentos(o.busqueda(i)).includes(q)));
      if (filtrando && !lista.length) continue;
      hay = true;
      const abierta = g.k === null || filtrando || !!S.ab[g.k];
      if (g.k !== null) {
        const cab = el('div', 'ins-grp'); cab.tabIndex = 0; cab.setAttribute('role', 'button'); cab.setAttribute('aria-expanded', String(abierta));
        const alt = () => { S.ab[g.k] = !S.ab[g.k]; if (o.alCambiar) o.alCambiar(); pintar(); };
        cab.addEventListener('click', alt);
        cab.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); alt(); } });
        cab.append(el('span', 'ins-chev', abierta ? '▾' : '▸'), el('b', '', g.nombre), el('span', 'ins-pill', String(lista.length)));
        const acc = el('span', 'ins-grp-acc');
        for (const a of g.acc || []) {
          const b = el('button', 'ins-mini', a.txt); b.type = 'button'; b.title = a.tit; b.setAttribute('aria-label', a.tit);
          b.addEventListener('click', (e) => { e.stopPropagation(); a.fn(); });
          acc.append(b);
        }
        cab.append(acc); arbol.append(cab);
      }
      if (!abierta) continue;
      for (const i of lista) {
        const d = o.fila(i); const esSel = o.sel(i);
        const f = el('div', 'ins-it' + (g.k === null ? ' plano' : '') + (esSel ? ' on' : '') + (d.off ? ' off' : '')); f.tabIndex = 0; f.setAttribute('role', 'button');
        const ir = () => o.elegir(i);
        f.addEventListener('click', ir); f.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ir(); } });
        f.append(el('span', 'ins-it-n', d.n));
        if (esSel && o.accFila) {
          const acc = el('span', 'ins-grp-acc');
          for (const a of o.accFila(i)) {
            const b = el('button', 'ins-mini', a.txt); b.type = 'button'; b.title = a.tit; b.setAttribute('aria-label', a.tit); b.disabled = !!a.apagado;
            b.addEventListener('click', (e) => { e.stopPropagation(); a.fn(); });
            acc.append(b);
          }
          f.append(acc);
        }
        if (d.c !== undefined && d.c !== null && d.c !== '') f.append(d.c instanceof Node ? d.c : el('span', 'ins-it-c', d.c));
        arbol.append(f);
      }
      if (!lista.length && agrupado) arbol.append(el('p', 'ayuda ins-vacio-cat', o.vacioGrupo || 'Sin elementos. Usa ＋ para crear el primero.'));
    }
    if (!hay) arbol.append(el('p', 'ayuda', filtrando ? 'Nada coincide con la búsqueda o el filtro.' : (o.vacio || 'Todavía no hay nada.')));
  }
  return { el: izq, pintar };
}

/** Encabezado del editor: título, aviso de cambios, menú ⋯ (opcional), Descartar y Guardar. Devuelve el nodo con `.pend` y `.marcar()`. */
function cabEditor({ titulo, menu = null, descartar, guardar, txtGuardar = 'Guardar', extra = null }) {
  const cab = el('div', 'ins-ed-cab');
  cab.append(el('strong', 'ins-ed-tit', titulo));
  const pend = el('span', 'ins-pend', 'Cambios sin guardar'); pend.hidden = true; cab.append(pend);
  if (extra) cab.append(extra);
  if (menu && menu.length) { const bm = boton('⋯', () => {}, 'chico'); bm.title = 'Más acciones'; bm.setAttribute('aria-label', 'Más acciones'); cab.append(menuFlotante(bm, () => menu)); }
  if (descartar) cab.append(boton('Descartar', descartar, 'chico'));
  if (guardar) { const g = boton(txtGuardar, guardar, 'principal chico'); g.dataset.rol = 'guardar'; cab.append(g); }
  cab.pend = pend; cab.marcar = (si = true) => { pend.hidden = !si; };
  return cab;
}
