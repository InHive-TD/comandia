/*
 * Vista previa de los tickets (Ajustes de caja → «Vista previa de tickets»).
 * Se dibujan como saldrían en una impresora térmica de 58 u 80 mm (texto de ancho fijo). Los datos son de ejemplo;
 * en el ticket de cobro la propina, la terminal y la comisión salen de la configuración real de la caja.
 */
(function () {
  'use strict';
  const COLS = { 58: 32, 80: 42 };
  const ESTADO = { tipo: 'cobro', papel: 80, metodo: 'tarjeta', terminal: '', propina: 10 };
  const PLATOS = [
    { n: 2, nombre: 'Taco de asada', pu: 28, mods: [] },
    { n: 1, nombre: 'Quesadilla de arrachera', pu: 65, mods: ['Sin cebolla', 'Salsa aparte'] },
    { n: 1, nombre: 'Refresco', pu: 25, mods: [] },
  ];
  const sub = () => PLATOS.reduce((a, p) => a + p.n * p.pu, 0);
  const m2 = (n) => '$' + Number(n).toFixed(2);

  // ---- utilidades de texto de ancho fijo
  const centrar = (t, c) => { t = String(t); if (t.length >= c) return t.slice(0, c); const l = Math.floor((c - t.length) / 2); return ' '.repeat(l) + t; };
  const par = (a, b, c) => { a = String(a); b = String(b); const sp = c - a.length - b.length; return sp >= 1 ? a + ' '.repeat(sp) + b : a.slice(0, Math.max(1, c - b.length - 1)) + ' ' + b; };
  const raya = (c, ch) => (ch || '-').repeat(c);
  const envolver = (t, c, sangria) => { const out = []; let lin = ''; for (const w of String(t).split(' ')) { if ((lin + ' ' + w).trim().length > c - sangria) { out.push(lin); lin = w; } else lin = (lin + ' ' + w).trim(); } if (lin) out.push(lin); return out.map((l) => ' '.repeat(sangria) + l); };

  function comisionDe(terminal, monto) {
    // Misma regla que el cobro real: round(monto × % + fijo) si el proveedor de la terminal tiene comisión activa; si no, 0.
    if (!terminal) return { monto: 0, texto: '' };
    let com = null;
    if (terminal.tipo === 'conectada') com = datosMp && datosMp.proveedores && datosMp.proveedores[terminal.pasarela || 'mercadopago'] ? datosMp.proveedores[terminal.pasarela || 'mercadopago'].comision : null;
    else { const p = (datosCaja.proveedores || []).find((x) => x.nombre === terminal.proveedor); com = p ? p.comision : null; }
    if (!com || !com.activa) return { monto: 0, texto: '' };
    return { monto: Math.round(monto * com.pct / 100 + com.fija), texto: `${com.pct}%${com.fija ? ' + ' + m2(com.fija) : ''}` };
  }
  const terminales = () => {
    const s = (datosCaja && datosCaja.sucursales && datosCaja.sucursales[0]) || null;
    return s ? s.terminales.filter((t) => t.activa) : [];
  };
  const nombreNegocio = () => ($('menu-negocio') && $('menu-negocio').textContent.trim()) || 'Tu negocio';
  const proveedorTexto = (t) => (t.tipo === 'conectada' ? ({ mercadopago: 'Mercado Pago', stripe: 'Stripe Terminal', clip: 'Clip' }[t.pasarela || 'mercadopago']) : (t.proveedor || ''));

  // ---- los tickets
  function cobro(c) {
    const L = [];
    const subt = sub();
    const prop = ESTADO.propina > 0 ? Math.round(subt * ESTADO.propina) / 100 : 0;
    const t = ESTADO.metodo === 'tarjeta' ? (terminales().find((x) => String(x.id) === ESTADO.terminal) || terminales()[0] || null) : null;
    const com = ESTADO.metodo === 'tarjeta' ? comisionDe(t, subt) : { monto: 0, texto: '' };
    const total = subt + prop + com.monto;
    L.push(centrar(nombreNegocio().toUpperCase(), c), centrar('Sucursal Centro', c), centrar('RECIBO DE PAGO', c), raya(c));
    L.push(par('Folio: A-0042', 'Pedido #128', c), par('Fecha: 30/11/2026', '14:32', c), par('Atendió: Marta', 'Mesa 4', c), par('Cobró: Luis', 'Caja 1', c), raya(c));
    for (const p of PLATOS) {
      L.push(par(`${p.n} ${p.nombre}`, m2(p.n * p.pu), c));
      for (const m of p.mods) L.push(...envolver('· ' + m, c, 3));
    }
    L.push(raya(c), par('Subtotal', m2(subt), c));
    if (prop > 0) L.push(par(`Propina ${ESTADO.propina}%`, m2(prop), c));
    if (com.monto > 0) { L.push(par('Comisión por tarjeta', m2(com.monto), c)); L.push(` (${com.texto} sobre ${m2(subt)})`); }
    L.push(raya(c, '='), par('TOTAL', m2(total), c), raya(c, '='));
    if (ESTADO.metodo === 'efectivo') {
      const recibido = Math.ceil(total / 100) * 100;
      L.push(par('Método de pago', 'Efectivo', c), par('Recibido', m2(recibido), c), par('Cambio', m2(recibido - total), c));
    } else {
      L.push(par('Método de pago', 'Tarjeta', c));
      if (t) { L.push(par('Terminal', t.nombre, c)); const pv = proveedorTexto(t); if (pv) L.push(par('Proveedor', pv, c)); }
      L.push(par('Últimos dígitos', '4821', c));
    }
    L.push(raya(c), centrar('¡Gracias por tu visita!', c));
    if (prop === 0) L.push(centrar('¿Nos dejas una propina?', c));
    return L;
  }
  function cuenta(c) {
    const L = [centrar(nombreNegocio().toUpperCase(), c), centrar('CUENTA (aún sin pagar)', c), raya(c), par('Pedido #128', 'Mesa 4', c), par('Fecha: 30/11/2026', '14:20', c), raya(c)];
    for (const p of PLATOS) { L.push(par(`${p.n} ${p.nombre}`, m2(p.n * p.pu), c)); for (const m of p.mods) L.push(...envolver('· ' + m, c, 3)); }
    const s = sub();
    L.push(raya(c), par('TOTAL', m2(s), c), raya(c), centrar('Propina sugerida', c));
    for (const pct of [10, 15]) L.push(par(`  ${pct}%`, m2(Math.round(s * pct) / 100), c));
    L.push(raya(c), centrar('Este ticket no es un comprobante de pago', c));
    return L;
  }
  function comanda(c) {
    const L = [centrar('COMANDA · COCINA', c), raya(c, '='), centrar('PEDIDO #128', c), centrar('MESA 4 · PARA COMER AQUÍ', c), par('14:20', 'Mesera: Marta', c), raya(c, '=')];
    for (const p of PLATOS) { L.push(`${p.n} x ${p.nombre.toUpperCase()}`); for (const m of p.mods) L.push(...envolver('>> ' + m, c, 3)); L.push(''); }
    L.push(raya(c), 'Nota: la quesadilla sin cebolla,', 'por favor.', raya(c), centrar('Imprimido 14:20', c));
    return L;
  }
  function corte(c) {
    return [centrar(nombreNegocio().toUpperCase(), c), centrar('CORTE DE CAJA', c), raya(c), par('Caja 1', 'Turno #17', c), par('Abrió: Luis', '08:00', c), par('Cerró: Luis', '16:05', c), raya(c),
      par('Fondo inicial', m2(500), c), raya(c), 'VENTAS POR MÉTODO',
      par('  Efectivo', m2(2430), c), par('  Tarjeta', m2(3180), c), par('  Transferencia', m2(640), c),
      par('Ventas', m2(6250), c), par('Propinas', m2(412), c), par('Comisiones por tarjeta', m2(96), c), raya(c),
      par('Efectivo esperado', m2(2930), c), par('Efectivo contado', m2(2925), c), par('Diferencia', '-' + m2(5), c), raya(c, '='), '', centrar('________________', c), centrar('Firma', c)];
  }
  const TIPOS = { cobro: ['🧾 Cobro', cobro], cuenta: ['📋 Cuenta', cuenta], comanda: ['🍳 Comanda', comanda], corte: ['🔒 Corte', corte] };

  // ---- pantalla
  function pintar() {
    const cont = $('tk-cont');
    if (!cont) return;
    const c = COLS[ESTADO.papel];
    cont.replaceChildren();
    const barra = el('div', 'tk-barra');
    for (const [k, [txt]] of Object.entries(TIPOS)) { const b = el('button', 'btn chico' + (ESTADO.tipo === k ? ' principal' : ''), txt); b.type = 'button'; b.addEventListener('click', () => { ESTADO.tipo = k; pintar(); }); barra.append(b); }
    const pap = el('select'); for (const a of [58, 80]) { const o = el('option', '', `Papel ${a} mm`); o.value = a; pap.append(o); } pap.value = ESTADO.papel; pap.addEventListener('change', () => { ESTADO.papel = Number(pap.value); pintar(); });
    barra.append(pap);
    cont.append(barra);
    if (ESTADO.tipo === 'cobro') {
      const op = el('div', 'tk-opciones');
      const met = el('select'); for (const [v, t] of [['tarjeta', 'Pago con tarjeta'], ['efectivo', 'Pago en efectivo']]) { const o = el('option', '', t); o.value = v; met.append(o); } met.value = ESTADO.metodo;
      met.addEventListener('change', () => { ESTADO.metodo = met.value; pintar(); });
      op.append(met);
      if (ESTADO.metodo === 'tarjeta') {
        const ts = el('select'); for (const t of terminales()) { const o = el('option', '', `${t.nombre}${proveedorTexto(t) ? ' · ' + proveedorTexto(t) : ''}`); o.value = t.id; ts.append(o); }
        if (!ts.options.length) { const o = el('option', '', 'Sin terminales activas'); o.value = ''; ts.append(o); }
        ts.value = ESTADO.terminal || (ts.options[0] && ts.options[0].value); ESTADO.terminal = ts.value;
        ts.addEventListener('change', () => { ESTADO.terminal = ts.value; pintar(); });
        op.append(ts);
      }
      const pr = el('select'); for (const v of [0, 5, 10, 15]) { const o = el('option', '', v ? `Propina ${v}%` : 'Sin propina'); o.value = v; pr.append(o); } pr.value = ESTADO.propina;
      pr.addEventListener('change', () => { ESTADO.propina = Number(pr.value); pintar(); });
      op.append(pr);
      cont.append(op);
    }
    const papel = el('pre', 'tk-papel');
    papel.style.width = `calc(${c}ch + 2.4rem)`;
    papel.textContent = TIPOS[ESTADO.tipo][1](c).join('\n');
    const marco = el('div', 'tk-marco'); marco.append(papel); cont.append(marco);
    const pie = el('div', 'tk-pie');
    const imp = el('button', 'btn chico', '🖨 Imprimir prueba'); imp.type = 'button';
    imp.addEventListener('click', () => imprimir(papel.textContent, ESTADO.papel));
    pie.append(imp, el('span', 'ayuda', 'Datos de ejemplo. Propina, terminal y comisión del ticket de cobro salen de tu configuración.'));
    cont.append(pie);
  }
  function imprimir(texto, mm) {
    const w = window.open('', '_blank', 'width=420,height=640');
    if (!w) { avisar('Permite las ventanas emergentes para imprimir la prueba.', true); return; }
    const pre = w.document.createElement('pre'); pre.textContent = texto;
    pre.style.cssText = `font: 12px/1.35 "Courier New", monospace; width: ${mm}mm; margin: 0; white-space: pre;`;
    w.document.title = 'Ticket de prueba'; w.document.body.style.margin = '0'; w.document.body.append(pre);
    w.focus(); w.print();
  }
  document.addEventListener('DOMContentLoaded', () => { const d = $('tk-desp'); if (d) d.addEventListener('toggle', () => { if (d.open) pintar(); }); });
  window.tkPintar = pintar;
})();
