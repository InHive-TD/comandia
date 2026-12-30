/* Carga completa (libro único): menú, modificadores, insumos y recetas + fotos. Lógica en src/cargaCompleta.ts. */
(() => {
  const dlg = $('dlg-carga-completa');
  const SECCIONES_ETQ = { todo: 'todo el libro', menu: 'el Menú', modificadores: 'los Modificadores', insumos: 'los Insumos', recetas: 'las Recetas' };

  /* Controles propios de esta carga (van arriba de la zona de archivos) */
  const lDestino = el('label', '', 'Cargar en '); const destino = el('select'); lDestino.append(destino); lDestino.hidden = true;
  const lSeccion = el('label', '', 'Qué cargar '); const seccion = el('select');
  for (const [v, t] of [['todo', 'Todo el libro (Menú → Modificadores → Insumos → Recetas)'], ['menu', 'Solo Menú (y fotos)'], ['modificadores', 'Solo Modificadores'], ['insumos', 'Solo Insumos'], ['recetas', 'Solo Recetas y preparaciones']]) seccion.append(new Option(t, v));
  lSeccion.append(seccion);
  const lCrear = el('label', 'casilla'); const crear = el('input'); crear.type = 'checkbox'; crear.checked = true;
  const tCrear = el('span', '', 'Crear insumos que falten '); const iCrear = el('span', 'info-i', 'ⓘ'); iCrear.title = 'Si una receta usa un insumo que no existe, se crea solo con nombre y unidad base (g, ml o pza); precio y presentación los completas después.';
  tCrear.append(iCrear); lCrear.append(crear, tCrear);
  for (const c of [destino, seccion, crear]) c.addEventListener('change', () => imp.invalidar());

  function enviar(a, confirmar) {
    const d = new FormData();
    d.append('planilla', a.planilla);
    if (a.fotos) d.append('fotos', a.fotos);
    d.append('seccion', seccion.value);
    d.append('confirmar', confirmar ? '1' : '0');
    d.append('crear_insumos', crear.checked ? '1' : '0');
    if (!esGerente && destino.value) d.append('sucursal', destino.value);
    return pedir(API + 'admin/carga-completa.php', { method: 'POST', body: d });
  }

  function pintar(r, cuerpo) {
    const ok = r.errores.length === 0;
    const chips = [];
    const n = (x, t, k = 'ok') => chips.push([`${x} ${t}`, k]);
    if (r.confirmado && r.resultado) {
      const q = r.resultado;
      if (q.platillos_nuevos + q.platillos_actualizados) n(q.platillos_nuevos, 'platillos nuevos'), n(q.platillos_actualizados, 'actualizados', '');
      if (q.extras_nuevos + q.extras_actualizados) n(q.extras_nuevos + q.extras_actualizados, 'modificadores');
      if (q.fotos) n(q.fotos, 'fotos');
      if (q.insumos_creados + q.insumos_actualizados) n(q.insumos_creados + q.insumos_actualizados, 'insumos');
      if (q.recetas_platillos + q.recetas_modificadores) n(q.recetas_platillos + q.recetas_modificadores, 'recetas');
    } else {
      const nuevos = r.menu.filter((m) => m.accion === 'crear').length;
      if (r.menu.length) n(nuevos, 'platillos nuevos'), n(r.menu.length - nuevos, 'se actualizan', '');
      if (r.modificadores.total) n(r.modificadores.total, 'modificadores'), n(r.modificadores.vinculos, 'ligas a platillos', '');
      if (r.insumos) n(r.insumos.crear, 'insumos nuevos'), n(r.insumos.actualizar, 'insumos se actualizan', '');
      if (r.recetas.platillos) n(r.recetas.platillos, 'platillos con receta');
      if (r.fotos.casadas) n(r.fotos.casadas, 'fotos casadas');
    }
    chips.push([ok ? 'Sin errores' : `${r.errores.length} error${r.errores.length === 1 ? '' : 'es'} por corregir`, ok ? 'ok' : 'err']);
    cuerpo.append(impResumen(chips));

    const porHoja = new Map();
    for (const e of r.errores) porHoja.set(e.hoja, [...(porHoja.get(e.hoja) || []), e]);
    // Por hoja: todos los errores de las primeras 10 filas con problema; del resto solo se cuenta cuántas son
    for (const [hoja, es] of porHoja) {
      const filas = [...new Set(es.filter((e) => e.fila).map((e) => e.fila))];
      const visibles = new Set(filas.slice(0, 10));
      const lineas = es.filter((e) => !e.fila || visibles.has(e.fila)).map((e) => (e.fila ? `Fila ${e.fila}: ` : '') + e.mensaje);
      if (filas.length > 10) lineas.push(`… y ${filas.length - 10} fila(s) más con errores. Corrige estas, vuelve a validar y aparecerán las siguientes.`);
      cuerpo.append(impBloque(`Hoja «${hoja}»: ${filas.length || es.length} con errores`, 'error', lineas));
    }
    if (r.avisos.length) cuerpo.append(impBloque('Avisos', 'aviso', r.avisos.map((a) => `${a.hoja}${a.fila ? ' fila ' + a.fila : ''}: ${a.mensaje}`)));
    const f = r.fotos;
    const lf = [];
    if (f.casadas) lf.push(`${f.casadas} foto(s) ligadas a su platillo por nombre.`);
    for (const x of f.sugeridas) lf.push(`Parece ser de «${x.platillo}» (${x.confianza} % de parecido): ${x.archivo}. Descarga el ZIP corregido para ligarla.`);
    if (f.huerfanas.length) lf.push(`Sin platillo (no se usan): ${f.huerfanas.slice(0, 12).join(', ')}${f.huerfanas.length > 12 ? ` y ${f.huerfanas.length - 12} más` : ''}.`);
    if (f.sin_foto.length) lf.push(`Platillos sin foto: ${f.sin_foto.slice(0, 12).join(', ')}${f.sin_foto.length > 12 ? ` y ${f.sin_foto.length - 12} más` : ''}.`);
    for (const x of f.repetidas) lf.push('Dos fotos para un platillo: ' + x);
    for (const x of f.baja_calidad) lf.push('Baja resolución: ' + x);
    for (const x of f.no_imagen) lf.push('No es una imagen válida: ' + x);
    if (lf.length) cuerpo.append(impBloque('Fotos', 'aviso', lf));
    if (!r.confirmado && r.insumos_auto && r.insumos_auto.length) cuerpo.append(impBloque(`${r.insumos_auto.length} insumo(s) que las recetas usan y no existían (se crean solo con nombre y unidad)`, 'aviso', r.insumos_auto.map((i) => `${i.nombre} (${i.unidad})`)));
    if (!r.confirmado && r.categorias_nuevas.length) cuerpo.append(impBloque('Categorías que se crearán', 'aviso', [r.categorias_nuevas.join(', ')]));
    if (r.menu.length && r.confirmado) {
      if ((r.modificadores_detalle || []).length) cuerpo.append(el('h3', 'res-bloque-titulo', 'Platillos'));
      impResultadoFinal(cuerpo, {
        unidad: ['platillo', 'platillos'], sub: 'platillos del menú importados',
        acciones: { crear: { etq: 'Nuevo', chip: 'ok', kpi: 'Platillos creados', leyenda: 'creados' }, actualizar: { etq: 'Actualizado', chip: 'info', kpi: 'Platillos actualizados', leyenda: 'actualizados' } },
        items: r.menu.map((m) => ({ nombre: m.nombre, grupo: m.categoria || 'Sin categoría', accion: m.accion, meta: `fila ${m.fila} · ${dinero.format(m.precio)}` })),
        tab2: { titulo: 'Creados', secciones: [
          { titulo: 'Platillos creados', nombres: r.menu.filter((m) => m.accion === 'crear').map((m) => m.nombre), chip: 'ok' },
          { titulo: 'Categorías creadas', nombres: r.categorias_nuevas },
          { titulo: 'Insumos creados desde las recetas', nombres: (r.insumos_auto || []).map((i) => i.nombre) },
        ], vacio: 'No se creó nada nuevo: solo se actualizó lo que ya existía.' },
        csv: { nombre: 'reporte-importacion-inicial.csv', cabecera: ['Fila', 'Platillo', 'Categoría', 'Resultado'], fila: (i) => [i.meta.split(' · ')[0].replace('fila ', ''), i.nombre, i.grupo, i.accion] },
      });
    } else if (r.menu.length) {
      cuerpo.append(impTabla(['Fila', 'Platillo', 'Categoría', 'Precio', 'Foto', 'Resultado'], r.menu.map((m) => {
        const res = el('span', ''); res.append(impChip(m.accion === 'crear' ? 'Nuevo' : 'Se actualiza', m.accion === 'crear' ? 'ok' : ''));
        return [String(m.fila), m.nombre, m.categoria || '—', dinero.format(m.precio), m.foto === 'ninguna' ? 'Sin foto' : m.foto === 'conserva' ? 'Conserva su foto' : String(m.foto), res];
      }), 200));
    }
    const mods = r.modificadores_detalle || [];
    if (mods.length) {
      const pesos = (v) => (v === null || v === undefined ? 'Sin cargo' : dinero.format(v));
      const meta = (m) => [m.precio ? '+' + dinero.format(m.precio) : 'Sin cargo', m.platillos ? `en ${m.platillos} platillo${m.platillos === 1 ? '' : 's'}` : 'sin platillo ligado', m.recetas ? `${m.recetas} insumo${m.recetas === 1 ? '' : 's'} en su receta` : '', m.codigo ? 'código ' + m.codigo : ''].filter(Boolean).join(' · ');
      if (r.confirmado) {
        if (r.menu.length) cuerpo.append(el('h3', 'res-bloque-titulo', 'Modificadores'));
        const porSeccion = new Map();
        for (const m of mods) porSeccion.set(m.seccion, [...(porSeccion.get(m.seccion) || []), m]);
        const seccionesNuevas = [...porSeccion].filter(([, l]) => l.every((m) => m.accion === 'crear')).map(([s]) => s);
        impResultadoFinal(cuerpo, {
          unidad: ['modificador', 'modificadores'], sub: 'modificadores importados',
          acciones: { crear: { etq: 'Nuevo', chip: 'ok', kpi: 'Modificadores creados', leyenda: 'creados' }, actualizar: { etq: 'Actualizado', chip: 'info', kpi: 'Modificadores actualizados', leyenda: 'actualizados' } },
          items: mods.map((m) => ({ nombre: m.nombre, grupo: m.seccion || 'Sin sección', accion: m.accion, meta: meta(m), _m: m })),
          tab2: { titulo: 'Creados', secciones: [
            { titulo: 'Modificadores creados', nombres: mods.filter((m) => m.accion === 'crear').map((m) => m.nombre), chip: 'ok' },
            { titulo: 'Secciones creadas', nombres: seccionesNuevas },
          ], vacio: 'No se creó nada nuevo: solo se actualizó lo que ya existía.' },
          csv: { nombre: 'reporte-modificadores.csv', cabecera: ['Sección', 'Modificador', 'Precio extra', 'Código', 'Platillos ligados', 'Insumos en receta', 'Resultado'], fila: (i) => [i.grupo, i.nombre, i._m.precio ?? 0, i._m.codigo, i._m.platillos, i._m.recetas, i.accion] },
        });
      } else {
        cuerpo.append(el('h3', 'res-bloque-titulo', 'Modificadores'));
        cuerpo.append(impTabla(['Sección', 'Modificador', 'Precio extra', 'Platillos', 'Receta', 'Resultado'], mods.map((m) => {
          const res = el('span', ''); res.append(impChip(m.accion === 'crear' ? 'Nuevo' : 'Se actualiza', m.accion === 'crear' ? 'ok' : ''));
          return [m.seccion || '—', m.nombre, pesos(m.precio), String(m.platillos), m.recetas ? m.recetas + ' insumo(s)' : '—', res];
        }), 200));
      }
    }
    const botones = [];
    if (!r.confirmado && imp.archivos().fotos && (f.sugeridas.length > 0 || f.casadas > 0)) {
      const b = el('button', 'btn', 'ZIP con nombres corregidos'); b.type = 'button'; b.title = 'Descarga el ZIP con las fotos renombradas como las espera el importador';
      b.addEventListener('click', corregirZip); botones.push(b);
    }
    return { n: ok ? 1 : 0, bloquea: !ok, etiqueta: `Importar ${SECCIONES_ETQ[r.seccion]}`, botones };
  }

  const imp = montarImportador($('imp-completa'), {
    titulo: 'Importación inicial',
    subtitulo: 'Un solo libro de Excel con Menú, Modificadores, Insumos y Recetas (y un ZIP con las fotos). Puedes cargar todo de golpe o una sección a la vez. Siempre verás una vista previa: no se guarda nada hasta que confirmes.',
    plantillas: [
      { texto: 'Plantilla vacía', href: '../api/admin/carga-completa-plantilla.php?modo=vacia' },
      { texto: 'Libro de ejemplo', href: '../api/admin/carga-completa-plantilla.php?modo=ejemplo' },
      { texto: 'Fotos de ejemplo (ZIP)', href: '../api/admin/carga-completa-fotos-ejemplo.php' },
      { texto: 'Exportar mis datos', href: '../api/admin/carga-completa-plantilla.php?modo=exportar' },
    ],
    archivos: [{ clave: 'planilla', etiqueta: 'tu libro (.xlsx)', aceptar: '.xlsx' }, { clave: 'fotos', etiqueta: 'el ZIP de fotos', aceptar: '.zip', opcional: true }],
    ayuda: ['Los encabezados en rojo con <b>*</b> son obligatorios: si falta alguno se te dice la hoja, la fila y el campo.'],
    opciones: [lDestino, lSeccion, lCrear],
    textoValidar: 'Validar libro',
    validar: (a) => enviar(a, false),
    pintar,
    importar: (a) => enviar(a, true),
    pintarFinal: (r, cuerpo) => { pintar(r, cuerpo); },
    alImportar: async () => { await cargarCatalogo(); avisar('Importación inicial terminada'); },
  });

  window.importacionInicialSeccion = (v) => { $('btn-carga-completa').click(); setTimeout(() => { if ([...seccion.options].some((o) => o.value === v)) { seccion.value = v; imp.invalidar(); } }, 0); };
  $('btn-carga-completa').addEventListener('click', async () => {
    imp.reiniciar();
    if (!esGerente) {
      try {
        const r = await pedir(API + 'admin/sucursales.php');
        destino.replaceChildren(new Option('Carta general de la empresa', ''));
        for (const s of r.sucursales.filter((x) => x.activa)) destino.append(new Option('Solo en la sucursal: ' + s.nombre, String(s.id)));
        lDestino.hidden = r.sucursales.length < 2;
      } catch { lDestino.hidden = true; }
    }
    abrirPagina(dlg, 'btn-carga-completa');
  });
  async function corregirZip(ev) {
    imp.error('');
    const b = ev.currentTarget; b.disabled = true;
    try {
      const a = imp.archivos();
      const d = new FormData();
      d.append('planilla', a.planilla); d.append('fotos', a.fotos);
      const resp = await fetch(API + 'admin/carga-completa-fotos-corregir.php', { method: 'POST', body: d, credentials: 'same-origin', headers: encabezadosPanel() });
      if (!resp.ok) throw new Error((await resp.json().catch(() => ({}))).mensaje || 'No se pudo corregir el ZIP.');
      const url = URL.createObjectURL(await resp.blob());
      const x = document.createElement('a'); x.href = url; x.download = 'fotos_con_nombres_corregidos.zip'; x.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      avisar('ZIP corregido descargado: súbelo en lugar del original');
    } catch (err) { imp.error(err.message); }
    finally { b.disabled = false; }
  }
  $('cc-cerrar').addEventListener('click', () => dlg.close());
})();
