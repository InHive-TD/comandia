/* Carga completa (libro único): menú, modificadores, insumos y recetas + fotos. Lógica en src/cargaCompleta.ts. */
(() => {
  const dlg = $('dlg-carga-completa');
  const SECCIONES_ETQ = { todo: 'todo el libro', menu: 'el Menú', modificadores: 'los Modificadores', insumos: 'los Insumos', recetas: 'las Recetas' };

  function enviar(confirmar) {
    const d = new FormData();
    d.append('planilla', $('cc-planilla').files[0]);
    if ($('cc-zip').files[0]) d.append('fotos', $('cc-zip').files[0]);
    d.append('seccion', $('cc-seccion').value);
    d.append('confirmar', confirmar ? '1' : '0');
    d.append('crear_insumos', $('cc-crear-insumos').checked ? '1' : '0');
    if (!esGerente && $('cc-destino').value) d.append('sucursal', $('cc-destino').value);
    return pedir(API + 'admin/carga-completa.php', { method: 'POST', body: d });
  }

  function bloque(titulo, clase, lineas) {
    const caja = el('div', 'cm-fila ' + clase);
    caja.append(el('div', 'cm-cab', titulo));
    for (const l of lineas) caja.append(el('div', 'cm-msg ' + (clase === 'cm-error' ? 'cm-msg-error' : 'cm-msg-aviso'), l));
    return caja;
  }

  function pintar(r) {
    $('cc-resultado').hidden = false;
    const ok = r.errores.length === 0;
    $('cc-titulo').textContent = r.confirmado ? '✅ Carga terminada' : 'Vista previa (todavía no se guardó nada)';
    const chips = [];
    const n = (x, t, clase = 'cm-ok') => chips.push(el('span', 'cm-chip ' + clase, `${x} ${t}`));
    if (r.confirmado && r.resultado) {
      const q = r.resultado;
      if (q.platillos_nuevos + q.platillos_actualizados) n(q.platillos_nuevos, 'platillos nuevos'), n(q.platillos_actualizados, 'actualizados');
      if (q.extras_nuevos + q.extras_actualizados) n(q.extras_nuevos + q.extras_actualizados, 'modificadores');
      if (q.fotos) n(q.fotos, 'fotos');
      if (q.insumos_creados + q.insumos_actualizados) n(q.insumos_creados + q.insumos_actualizados, 'insumos');
      if (q.recetas_platillos + q.recetas_modificadores) n(q.recetas_platillos + q.recetas_modificadores, 'recetas');
    } else {
      const nuevos = r.menu.filter((m) => m.accion === 'crear').length;
      if (r.menu.length) n(nuevos, 'platillos nuevos'), n(r.menu.length - nuevos, 'se actualizan');
      if (r.modificadores.total) n(r.modificadores.total, 'modificadores'), n(r.modificadores.vinculos, 'ligas a platillos');
      if (r.insumos) n(r.insumos.crear, 'insumos nuevos'), n(r.insumos.actualizar, 'insumos se actualizan');
      if (r.recetas.platillos) n(r.recetas.platillos, 'platillos con receta');
      if (r.fotos.casadas) n(r.fotos.casadas, 'fotos casadas');
    }
    chips.push(el('span', 'cm-chip ' + (ok ? 'cm-ok' : 'cm-mal'), ok ? 'Sin errores' : `${r.errores.length} error${r.errores.length === 1 ? '' : 'es'} por corregir`));
    $('cc-resumen').replaceChildren(...chips);

    const det = $('cc-detalle');
    det.replaceChildren();
    const porHoja = new Map();
    for (const e of r.errores) porHoja.set(e.hoja, [...(porHoja.get(e.hoja) || []), e]);
    for (const [hoja, es] of porHoja) det.append(bloque(`⛔ Hoja «${hoja}»`, 'cm-error', es.map((e) => (e.fila ? `Fila ${e.fila}: ` : '') + e.mensaje)));
    if (r.avisos.length) det.append(bloque('⚠️ Avisos', 'cm-aviso', r.avisos.map((a) => `${a.hoja}${a.fila ? ' fila ' + a.fila : ''}: ${a.mensaje}`)));
    const f = r.fotos;
    const lf = [];
    if (f.casadas) lf.push(`${f.casadas} foto(s) ligadas a su platillo por nombre.`);
    for (const x of f.sugeridas) lf.push(`Parece ser de «${x.platillo}» (${x.confianza} % de parecido): ${x.archivo}. Descarga el ZIP corregido para ligarla.`);
    if (f.huerfanas.length) lf.push(`Sin platillo (no se usan): ${f.huerfanas.slice(0, 12).join(', ')}${f.huerfanas.length > 12 ? ` y ${f.huerfanas.length - 12} más` : ''}.`);
    if (f.sin_foto.length) lf.push(`Platillos sin foto: ${f.sin_foto.slice(0, 12).join(', ')}${f.sin_foto.length > 12 ? ` y ${f.sin_foto.length - 12} más` : ''}.`);
    for (const x of f.repetidas) lf.push('Dos fotos para un platillo: ' + x);
    for (const x of f.baja_calidad) lf.push('Baja resolución: ' + x);
    for (const x of f.no_imagen) lf.push('No es una imagen válida: ' + x);
    if (lf.length) det.append(bloque('🖼 Fotos', 'cm-aviso', lf));
    $('cc-corregir').hidden = r.confirmado || !$('cc-zip').files[0] || (f.sugeridas.length === 0 && f.casadas === 0);
    if (r.insumos_auto && r.insumos_auto.length) det.append(bloque(`➕ ${r.insumos_auto.length} insumo(s) que las recetas usan y no existían (se crean solo con nombre y unidad)`, 'cm-aviso', r.insumos_auto.map((i) => `${i.nombre} (${i.unidad})${i.parecidos.length ? ' · ¿es el mismo que ' + i.parecidos.join(', ') + '?' : ''}`)));
    if (r.categorias_nuevas.length) det.append(bloque('➕ Categorías que se crearán', 'cm-aviso', [r.categorias_nuevas.join(', ')]));
    for (const m of r.menu) {
      const fila = el('div', 'cm-fila cm-' + m.accion);
      const cab = el('div', 'cm-cab');
      cab.append(el('span', 'cm-est', m.accion === 'crear' ? '➕ Nuevo' : '✏️ Actualiza'), el('strong', 'cm-nombre', m.nombre), el('span', 'cm-fn', `fila ${m.fila}`));
      fila.append(cab, el('div', 'cm-det', [m.categoria, dinero.format(m.precio), m.foto === 'ninguna' ? 'Sin foto' : m.foto === 'conserva' ? '🖼 conserva su foto' : '🖼 ' + m.foto].join(' · ')));
      det.append(fila);
    }
    $('cc-importar').hidden = r.confirmado || !ok;
    $('cc-importar').textContent = `Importar ${SECCIONES_ETQ[r.seccion]}`;
    $('cc-resultado').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  $('btn-carga-completa').addEventListener('click', async () => {
    $('cc-error').textContent = '';
    if (!esGerente) {
      try {
        const r = await pedir(API + 'admin/sucursales.php');
        const sel = $('cc-destino');
        sel.replaceChildren(new Option('Carta general de la empresa', ''));
        for (const s of r.sucursales.filter((x) => x.activa)) sel.append(new Option('Solo en la sucursal: ' + s.nombre, String(s.id)));
        $('cc-destino-caja').hidden = r.sucursales.length < 2;
      } catch { $('cc-destino-caja').hidden = true; }
    }
    abrirPagina(dlg, 'btn-carga-completa');
  });
  $('cc-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    $('cc-error').textContent = '';
    const b = $('cc-revisar');
    b.disabled = true; b.textContent = 'Revisando…';
    try { pintar(await enviar(false)); }
    catch (err) { $('cc-error').textContent = err.message; $('cc-resultado').hidden = true; }
    finally { b.disabled = false; b.textContent = 'Revisar libro'; }
  });
  for (const id of ['cc-planilla', 'cc-zip', 'cc-destino', 'cc-seccion', 'cc-crear-insumos']) $(id).addEventListener('change', () => { $('cc-resultado').hidden = true; });
  $('cc-importar').addEventListener('click', async () => {
    $('cc-error').textContent = '';
    const b = $('cc-importar');
    b.disabled = true; b.textContent = 'Importando… (puede tardar con muchas fotos)';
    try {
      const r = await enviar(true);
      pintar(r);
      await cargarCatalogo();
      avisar('Carga completa terminada');
    } catch (err) { $('cc-error').textContent = err.message; }
    finally { b.disabled = false; }
  });
  $('cc-corregir').addEventListener('click', async () => {
    $('cc-error').textContent = '';
    const b = $('cc-corregir'); b.disabled = true;
    try {
      const d = new FormData();
      d.append('planilla', $('cc-planilla').files[0]); d.append('fotos', $('cc-zip').files[0]);
      const resp = await fetch(API + 'admin/carga-completa-fotos-corregir.php', { method: 'POST', body: d, credentials: 'same-origin', headers: { 'X-CSRF-Token': tokenCsrf || '' } });
      if (!resp.ok) throw new Error((await resp.json().catch(() => ({}))).mensaje || 'No se pudo corregir el ZIP.');
      const url = URL.createObjectURL(await resp.blob());
      const a = document.createElement('a'); a.href = url; a.download = 'fotos_con_nombres_corregidos.zip'; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      avisar('ZIP corregido descargado: súbelo en lugar del original');
    } catch (err) { $('cc-error').textContent = err.message; }
    finally { b.disabled = false; }
  });
  $('cc-cerrar').addEventListener('click', () => dlg.close());
})();
