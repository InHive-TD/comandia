/**
 * Funciones compartidas por todas las pantallas.
 * Se carga ANTES del script propio de cada pantalla.
 */

const dinero = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });

/** Crea un elemento HTML con texto. Usar textContent evita inyección de código (XSS). */
function el(etiqueta, clase, texto) {
  const nodo = document.createElement(etiqueta);
  if (clase) nodo.className = clase;
  if (texto !== undefined) nodo.textContent = texto;
  return nodo;
}

/* Código secreto anti-CSRF: lo entrega api/sesion.php y se envía en cada POST. */
let tokenCsrf = null;
function fijarCsrf(token) {
  tokenCsrf = token;
}

/**
 * Pide datos a un archivo PHP y devuelve el JSON.
 * Lanza un Error con mensaje legible si algo falla.
 */
/**
 * «Ver como»: el administrador general puede ver todo el panel como lo vería el gerente de una sucursal. La sucursal elegida se guarda en
 * esta pestaña (al cerrarla vuelve a «Todas las sucursales») y se manda en cada petición; el servidor hace el resto.
 */
const VISTA_CLAVE = 'cmd_vista:' + (location.pathname.split('/')[1] || '');
function vistaSucursal() { try { return Number(sessionStorage.getItem(VISTA_CLAVE)) || 0; } catch { return 0; } }
function vistaPoner(id) { try { if (id) sessionStorage.setItem(VISTA_CLAVE, String(id)); else sessionStorage.removeItem(VISTA_CLAVE); } catch { /* sin almacenamiento: vale solo en esta carga */ } }
/** Encabezados de toda petición del panel (CSRF + sucursal de la vista), para los `fetch` que no pasan por pedir(). */
function encabezadosPanel(extra = {}) {
  const h = { ...extra };
  if (typeof tokenCsrf !== 'undefined' && tokenCsrf) h['X-CSRF-Token'] = tokenCsrf;
  const v = vistaSucursal(); if (v) h['X-Vista-Sucursal'] = String(v);
  return h;
}

async function pedir(ruta, opciones = {}) {
  const metodo = (opciones.method || 'GET').toUpperCase();
  const encabezados = { ...(opciones.headers || {}) };
  if (sucursalPublica) encabezados['X-Sucursal'] = String(sucursalPublica);
  { const v = vistaSucursal(); if (v) encabezados['X-Vista-Sucursal'] = String(v); }
  if (metodo !== 'GET' && tokenCsrf) {
    encabezados['X-CSRF-Token'] = tokenCsrf;
  }

  let respuesta;
  try {
    respuesta = await fetch(ruta, { ...opciones, method: metodo, headers: encabezados, credentials: 'same-origin' });
  } catch {
    throw new Error('No hay conexión con el servidor. Revisa tu internet.');
  }

  const texto = await respuesta.text();
  let datos;
  try {
    datos = JSON.parse(texto);
  } catch {
    // PHP mostró un aviso/error en vez de JSON: lo enseñamos para poder corregirlo.
    const limpio = texto.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
    const error = new Error('Respuesta inesperada del servidor: ' + (limpio || '(vacía)'));
    error.estado = respuesta.status;
    throw error;
  }
  if (!respuesta.ok || datos.ok === false) {
    const error = new Error(datos.mensaje || 'Error al comunicarse con el servidor.');
    error.estado = respuesta.status;
    error.codigo = datos.error;
    // Pantalla que quedó abierta mucho tiempo: el código anti-CSRF de su sesión ya caducó. Se pide uno nuevo y se
    // reintenta una vez, sin que la persona tenga que recargar (p. ej. al volver a iniciar sesión al día siguiente).
    if (datos.error === 'csrf' && !opciones._reintento && typeof API !== 'undefined') {
      try {
        const s = await pedir(API + 'sesion.php');
        fijarCsrf(s.csrf);
        return await pedir(ruta, { ...opciones, _reintento: true });
      } catch { /* si tampoco se pudo, se muestra el error original */ }
    }
    throw error;
  }
  if (datos.negocio && datos.negocio.nombre) aplicarNegocio(datos.negocio.nombre);
  return datos;
}

/* Sucursal del cliente: la fija la dirección del QR (/lavale/centro/); el personal usa la de su sesión */
let sucursalPublica = null;

/* Negocio (empresa) al que pertenece esta pantalla: se aprende de la respuesta del servidor */
let nombreNegocio = '';
function aplicarNegocio(nombre) {
  nombreNegocio = nombre;
  document.title = document.title.replace(/ · [^·]*$/, '') + ' · ' + nombre;
  document.querySelectorAll('.nombre-negocio').forEach((n) => { n.textContent = nombre; });
  document.querySelectorAll('img.logo').forEach((i) => { i.alt = nombre; });
}

/* Slug de la empresa según la dirección (/lavale/admin/, /lavale/): sirve para no mezclar lo guardado en el navegador */
function slugActual() {
  const partes = location.pathname.split('/').filter(Boolean).filter((p) => !/\.html?$/i.test(p));
  if (sucursalDeLaDireccion()) partes.pop();   // /lavale/centro/ → la empresa es "lavale"; "centro" es la sucursal
  // /lavale/admin/usuarios → la empresa es lo que va antes de la pantalla (admin|pedidos|cocina|caja)
  const i = partes.findIndex((p) => ['admin', 'pedidos', 'cocina', 'caja', 'reparto'].includes(p));
  if (i > 0) return partes[i - 1];
  return partes[partes.length - 1] || 'comandia';
}
/* Sucursal que trae la dirección de la pantalla del cliente (/lavale/centro/); '' si no trae (ej. /lavale/ o el personal). */
function sucursalDeLaDireccion() {
  const m = document.querySelector('meta[name="comandia-sucursal"]');
  return m ? m.content : '';
}
/* Lo guardado en el navegador (pedidos, contacto) se separa por empresa Y por sucursal: un pedido de una sucursal no se mezcla con otra. */
const claveLS = (k) => `${slugActual()}${sucursalDeLaDireccion() ? '/' + sucursalDeLaDireccion() : ''}:${k}`;

/** Envía un objeto como JSON por POST. */
async function enviarJson(ruta, objeto) {
  const enviar = (o) => pedir(ruta, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });
  try {
    return await enviar(objeto);
  } catch (err) {
    // Contraseña temporal puesta por el administrador: se pide crear la propia antes de entrar (sirve a todas las pantallas de acceso).
    if (err && err.codigo === 'cambiar_clave' && /login\.php$/.test(ruta)) return pedirClaveNueva(err, (nueva) => enviar({ ...objeto, nueva }));
    throw err;
  }
}

/** Ventana «Crea tu contraseña»: se queda abierta hasta que el servidor la acepte; «Cancelar» devuelve el aviso original. */
function pedirClaveNueva(errorOriginal, enviar) {
  return new Promise((resolver, rechazar) => {
    const d = document.createElement('dialog');
    d.style.cssText = 'width:min(92vw,420px);padding:22px 20px 18px;border:0;border-top:6px solid var(--color-principal,#0f6b4b);border-radius:12px';
    const mk = (tag, css, txt) => { const e = document.createElement(tag); if (css) e.style.cssText = css; if (txt) e.textContent = txt; return e; };
    const campo = (txt) => { const l = mk('label', 'display:block;margin:0 0 10px;font-weight:600', txt); const i = mk('input', 'display:block;width:100%;margin-top:4px;padding:9px;font:inherit;box-sizing:border-box'); i.type = 'password'; i.autocomplete = 'new-password'; i.minLength = 10; i.maxLength = 200; i.required = true; l.append(i); return [l, i]; };
    const [l1, i1] = campo('Nueva contraseña (mínimo 10 caracteres)');
    const [l2, i2] = campo('Repite la nueva contraseña');
    const err = mk('p', 'color:#a32d2d;min-height:1.2em;margin:0 0 8px'); err.setAttribute('role', 'alert');
    const fila = mk('div', 'display:flex;gap:10px');
    const no = mk('button', 'flex:1;padding:10px;font:inherit;cursor:pointer', 'Cancelar'); no.type = 'button';
    const si = mk('button', 'flex:1;padding:10px;font:inherit;cursor:pointer;font-weight:700', 'Guardar y entrar'); si.type = 'submit';
    fila.append(no, si);
    const f = mk('form'); f.append(l1, l2, err, fila);
    d.append(mk('p', 'margin:0 0 6px;font-size:1.1rem;font-weight:700', 'Crea tu contraseña'), mk('p', 'margin:0 0 14px;color:#555', errorOriginal.message), f);
    document.body.append(d); d.showModal(); i1.focus();
    const cerrar = () => { d.close(); d.remove(); };
    no.addEventListener('click', () => { cerrar(); rechazar(errorOriginal); });
    d.addEventListener('cancel', (ev) => { ev.preventDefault(); no.click(); });
    f.addEventListener('submit', async (ev) => {
      ev.preventDefault(); err.textContent = '';
      if (i1.value !== i2.value) { err.textContent = 'Las dos contraseñas no coinciden.'; return; }
      si.disabled = true;
      try { const r = await enviar(i1.value); cerrar(); resolver(r); }
      catch (e) { err.textContent = e.message; si.disabled = false; }
    });
  });
}

/**
 * "Agendar pedido": por defecto el pedido es para ahora. Si abren "Agendar" y eligen un tiempo
 * (15 min, 1 h…) u "Otra hora", el pedido queda agendado y llega a la comanda de cocina poco antes.
 * Devuelve { datos(), fijar(null), incompleto(), onChange }.
 * datos() → {} (ahora), { para_en_min: 30 } o { para_hora: "19:30" }; el servidor calcula la hora real.
 */
/* Tiempo que FALTA para un pedido (segundos): texto y color. Compartido por Cocina y Preparando. */
let UMBRAL_AMARILLO = 300, UMBRAL_NARANJA = 120;   // segundos; los configura el administrador (Ajustes de cocina → Prioridad y tiempos)
/** Aplica los minutos de los colores que manda el servidor ({ amarillo_min, naranja_min }). */
function fijarUmbralesRestante(p) {
  if (!p) return;
  if (Number(p.amarillo_min) > 0) UMBRAL_AMARILLO = Number(p.amarillo_min) * 60;
  if (Number(p.naranja_min) >= 0) UMBRAL_NARANJA = Math.min(UMBRAL_AMARILLO, Number(p.naranja_min) * 60);
}
function infoRestante(seg) {
  if (seg > UMBRAL_AMARILLO) return { clase: 'rest-ok', min: `${Math.ceil(seg / 60)} min`, lbl: 'faltan' };
  if (seg > UMBRAL_NARANJA) return { clase: 'rest-pronto', min: `${Math.ceil(seg / 60)} min`, lbl: 'ya casi' };
  if (seg > 0) return { clase: 'rest-ya', min: `${Math.max(1, Math.ceil(seg / 60))} min`, lbl: '¡entregar!' };
  return { clase: 'rest-tarde', min: `−${Math.max(1, Math.ceil(-seg / 60))} min`, lbl: 'atrasado' };
}
/** Pinta el recuadro de espera (con .min y .lbl dentro) según los segundos que faltan */
function pintarRestante(caja, seg, sMin, sLbl) {
  const r = infoRestante(seg);
  caja.classList.remove('rest-ok', 'rest-pronto', 'rest-ya', 'rest-tarde');
  caja.classList.add(r.clase);
  const a = caja.querySelector(sMin), b = caja.querySelector(sLbl);
  if (a) a.textContent = r.min;
  if (b) b.textContent = r.lbl;
}

function montarCuando(caja, { abierto = false } = {}) {
  const detalles = document.createElement('details');
  detalles.className = 'agendar';
  detalles.open = abierto;
  const resumen = el('summary', '', '📅 Agendar pedido para más tarde');
  const etiqueta = el('div', 'cuando-etiqueta', '¿A qué hora lo necesitan?');
  const fila = el('div', 'cuando-selector');
  const pad = (n) => String(n).padStart(2, '0');
  function lista(clase, rotulo, opciones) {
    const sel = document.createElement('select');
    sel.className = 'cuando-sel ' + clase;
    sel.setAttribute('aria-label', rotulo);
    const vacio = document.createElement('option');
    vacio.value = ''; vacio.textContent = rotulo;
    sel.append(vacio);
    for (const [v, t] of opciones) { const o = document.createElement('option'); o.value = v; o.textContent = t; sel.append(o); }
    return sel;
  }
  const selH = lista('cs-hora', 'Hora', Array.from({ length: 12 }, (_, i) => [String(i + 1), String(i + 1)]));
  const selM = lista('cs-min', 'Min', Array.from({ length: 12 }, (_, i) => [pad(i * 5), pad(i * 5)]));
  const selA = lista('cs-ampm', 'AM/PM', [['AM', 'AM'], ['PM', 'PM']]);
  const sep = el('span', 'cuando-sep', ':');
  const quitar = el('button', 'btn cuando-quitar', '✕ Quitar');
  quitar.type = 'button';
  fila.append(selH, sep, selM, selA, quitar);
  const nota = el('p', 'ayuda', '');

  /** "HH:MM" en 24 h si ya eligió los tres campos; '' si falta alguno */
  function valor24() {
    if (!selH.value || selM.value === '' || !selA.value) return '';
    let h = Number(selH.value) % 12;
    if (selA.value === 'PM') h += 12;
    return `${pad(h)}:${selM.value}`;
  }
  function poner(hhmm) {
    if (!hhmm) { selH.value = ''; selM.value = ''; selA.value = ''; return; }
    const [h, m] = hhmm.split(':').map(Number);
    selH.value = String(h % 12 === 0 ? 12 : h % 12);
    selM.value = pad(Math.round(m / 5) * 5 % 60);
    selA.value = h >= 12 ? 'PM' : 'AM';
  }
  /** Próximo cuarto de hora, al menos 30 min adelante: punto de partida sugerido */
  function sugerida() {
    const d = new Date(Date.now() + 30 * 60000);
    const m = Math.min(23 * 60 + 45, Math.ceil((d.getHours() * 60 + d.getMinutes()) / 15) * 15);
    return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
  }
  const algo = () => !!(selH.value || selM.value !== '' || selA.value);
  function refrescar() {
    quitar.hidden = !algo();
    const v = valor24();
    nota.textContent = v
      ? `Queda agendado para las ${selH.value}:${selM.value} ${selA.value}: cocina lo ve como “Agendado” y entra a la fila a tiempo, antes si hay muchos pedidos.`
      : (algo() ? 'Falta completar la hora (hora, minutos y AM/PM).' : 'Sin elegir hora, el pedido va a cocina de inmediato.');
    if (api.onChange) api.onChange();
  }
  for (const sel of [selH, selM, selA]) sel.addEventListener('change', refrescar);
  quitar.addEventListener('click', () => { poner(''); refrescar(); });
  detalles.addEventListener('toggle', () => {
    if (detalles.open && !algo() && !abierto) { poner(sugerida()); refrescar(); }
    if (!detalles.open && algo()) { poner(''); refrescar(); }
  });
  const api = {
    onChange: null,
    /** fijar(null) borra la hora; fijar('19:30') la pone */
    fijar(v) {
      poner(typeof v === 'string' ? v : '');
      if (v === null && !abierto) detalles.open = false;
      if (typeof v === 'string' && v) detalles.open = true;
      refrescar();
    },
    datos() { const v = valor24(); return v ? { para_hora: v } : {}; },
    /** true si empezó a elegir la hora pero no la completó */
    incompleto() { return algo() && !valor24(); },
  };
  detalles.append(resumen, etiqueta, fila, nota);
  caja.replaceChildren(detalles);
  refrescar();
  return api;
}

/**
 * Muestra "Tiempo de espera estimado" mientras se arma un pedido (según los pedidos que ya hay en cocina).
 * datosFn() → { modalidad, unidades, agendado, oculto }. Devuelve una función "actualizar()" para llamar
 * cada vez que cambie el pedido (se agrupan los avisos para no saturar al servidor).
 */
function montarEspera(caja, ruta, datosFn, { detalle = false } = {}) {
  let t = null;
  let n = 0;
  return function actualizar() {
    clearTimeout(t);
    t = setTimeout(async () => {
      const d = datosFn();
      if (!d.unidades || d.oculto) { caja.hidden = true; return; }
      if (d.agendado) { caja.hidden = false; caja.textContent = '📅 Pedido agendado: entra a la fila de cocina a tiempo para la hora que pidieron.'; return; }
      const mi = ++n;
      try {
        const r = await pedir(`${ruta}?modalidad=${encodeURIComponent(d.modalidad)}&unidades=${d.unidades}` + (detalle ? '&detalle=1' : ''));
        if (mi !== n) return;
        caja.hidden = false;
        caja.textContent = `⏱ Tiempo de espera estimado: ${r.estimado} min` + (r.delante > 0 ? ` · ${r.delante} ${r.delante === 1 ? 'pedido' : 'pedidos'} por delante` : '');
      } catch { caja.hidden = true; }
    }, 250);
  };
}

/** Banner rojo fijo con el texto centrado (sin animación): "★ PRIORIDAD · REABIERTO". */
function cintaPrioridad(texto = '★ PRIORIDAD · REABIERTO', clase = '') {
  const cinta = document.createElement('div');
  cinta.className = 'cinta-agregado' + (clase ? ' ' + clase : '');
  cinta.setAttribute('aria-label', texto.replace(/^[^\wÁ-ú]+/, ''));
  const pista = document.createElement('div');
  pista.className = 'cinta-pista';
  const t = document.createElement('span');
  t.textContent = texto;
  t.setAttribute('aria-hidden', 'true');
  pista.append(t);
  cinta.append(pista);
  return cinta;
}


/* Menú ☰ del encabezado en celular (páginas con header.con-menu) */
document.addEventListener('DOMContentLoaded', () => {
  const btn = document.getElementById('btn-menu'), panel = document.querySelector('.con-menu .barra-botones');
  if (!btn || !panel) return;
  const cerrar = () => { panel.classList.remove('abierto'); btn.setAttribute('aria-expanded', 'false'); };
  btn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    const abre = !panel.classList.contains('abierto');
    panel.classList.toggle('abierto', abre);
    btn.setAttribute('aria-expanded', String(abre));
  });
  panel.addEventListener('click', cerrar);
  document.addEventListener('click', (ev) => { if (!panel.contains(ev.target) && ev.target !== btn) cerrar(); });
});


/* Celular (≤640 px): el encabezado se esconde al bajar y reaparece al subir un poco (Pedidos, Caja y Cocina).
   Expone la clase body.encab-oculto y la variable --alto-encab (la usan las franjas fijas). */
(() => {
  const encab = document.querySelector('.encabezado.barra');
  if (!encab) return;
  const celu = window.matchMedia('(max-width: 640px)');
  const cls = document.body.classList;
  const enCocina = !!document.getElementById('barra-cocina');
  let ultimo = window.scrollY, ticking = false;
  const medir = () => document.documentElement.style.setProperty('--alto-encab', encab.offsetHeight + 'px');
  medir(); window.addEventListener('resize', medir); window.addEventListener('load', medir);
  const alCambiar = () => {
    ticking = false;
    const y = window.scrollY, dy = y - ultimo;
    if (!celu.matches) { cls.remove('encab-oculto'); ultimo = y; return; }
    const baja = y >= 20 && dy > 8 && y > 90, sube = y < 20 || dy < -4;
    if (enCocina) {   // el tablero ya esconde su barra; aquí solo se muestra/oculta con el scroll
      if (cls.contains('barra-auto') && typeof mostrarBarra === 'function') { if (baja) mostrarBarra(false); else if (sube && y >= 20) mostrarBarra(true); }
    } else if (baja) {
      if (!cls.contains('encab-oculto')) { cls.add('encab-oculto'); document.querySelector('.con-menu .barra-botones')?.classList.remove('abierto'); }
    } else if (sube) cls.remove('encab-oculto');
    if (Math.abs(dy) > 4) ultimo = y;
  };
  window.addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(alCambiar); } }, { passive: true });
})();


/* Tipos de pedido: 'aqui' (comer aquí), 'llevar' (para llevar) y 'recoger' (pasan por él; el teléfono es obligatorio al pedir por QR) */
const MODALIDADES = {
  aqui:    { clase: 'aqui',    chip: '🍽 AQUÍ',    largo: '🍽 Comer aquí',  corto: '🍽 Aquí' },
  llevar:  { clase: 'llevar',  chip: '🥡 LLEVAR',  largo: '🥡 Para llevar', corto: '🥡 Para llevar' },
  recoger: { clase: 'recoger', chip: '🛍 RECOGER', largo: '🛍 Recoger',     corto: '🛍 Recoger' },
  domicilio: { clase: 'domicilio', chip: '🛵 A DOMICILIO', largo: '🛵 A domicilio', corto: '🛵 A domicilio' },
};
const infoMod = (m) => MODALIDADES[m] || MODALIDADES.aqui;

/** Tipo de pedido agrupado: fila 1 «Aquí | Para llevar»; fila 2 «Llevar | Recoger | A domicilio» (solo con «Para llevar» y si hay 2 o más).
 *  `visible(m)`: si el tipo se muestra. `razon(m)`: texto si está deshabilitado ('' = se puede usar); un tipo apagado por el
 *  administrador sigue apareciendo, deshabilitado y con ese texto al pasar el cursor. Devuelve true si el bloque tiene algo que mostrar. */
const RAZON_TIPO_APAGADO = 'Deshabilitado por el administrador';
function pintarTipoAgrupado(bloque, tipo, visible, razon) {
  const [fTop, fSub] = bloque.querySelectorAll('.modalidad');
  const bAqui = fTop.querySelector('[data-mod="aqui"]');
  const bGrupo = fTop.querySelector('[data-grupo]');
  const subs = [...fSub.querySelectorAll('[data-mod]')];
  const subVis = subs.filter((b) => visible(b.dataset.mod));
  const aqui = visible('aqui');
  const grupo = subVis.length > 0;
  const marca = (b, m, texto) => { const r = texto === undefined ? razon(m) : texto; b.disabled = !!r; b.title = r || ''; };
  bAqui.hidden = !aqui; bGrupo.hidden = !grupo;
  marca(bAqui, 'aqui');
  marca(bGrupo, null, subVis.every((b) => razon(b.dataset.mod)) ? (subVis.map((b) => razon(b.dataset.mod))[0] || '') : '');
  bAqui.setAttribute('aria-pressed', String(tipo === 'aqui'));
  bGrupo.setAttribute('aria-pressed', String(tipo !== 'aqui'));
  const topN = (aqui ? 1 : 0) + (grupo ? 1 : 0);
  fTop.hidden = topN < 2;
  fTop.style.gridTemplateColumns = `repeat(${Math.max(1, topN)}, minmax(0, 1fr))`;
  for (const b of subs) { b.hidden = !subVis.includes(b); marca(b, b.dataset.mod); b.setAttribute('aria-pressed', String(b.dataset.mod === tipo)); }
  fSub.hidden = !(subVis.length > 1 && (tipo !== 'aqui' || !aqui));
  fSub.style.gridTemplateColumns = `repeat(${Math.max(1, subVis.length)}, minmax(0, 1fr))`;
  return !fTop.hidden || !fSub.hidden;
}

/** Limita las carnes que se pueden marcar (p.max_carnes) y avisa cuántas caben. */
function limitarCarnes(caja, p, extras) {
  const max = p.max_carnes;
  if (!max) return;
  const cajas = [...caja.querySelectorAll('input[type=checkbox]')].filter((c) => {
    const x = extras.find((e) => String(e.id) === c.value);
    return x && x.grupo === 'Carne a elegir';
  });
  const titulo = [...caja.querySelectorAll('.grupo-titulo')].find((t) => t.textContent.startsWith('Carne a elegir'));
  if (titulo) titulo.textContent = `Carne a elegir (hasta ${max})`;
  const ajustar = () => {
    const n = cajas.filter((c) => c.checked).length;
    for (const c of cajas) c.disabled = !c.checked && n >= max;
  };
  for (const c of cajas) c.addEventListener('change', ajustar);
  ajustar();
}

/* Ventanas emergentes: "Cerrar" (rojo) arriba a la izquierda y la acción principal (Agregar, Guardar, Cobrar…) arriba a la
   derecha, en una barra fija: el contenido se desplaza debajo y no hay que bajar para cerrar o confirmar. */
document.addEventListener('DOMContentLoaded', () => {
  for (const d of document.querySelectorAll('dialog')) {
    if (d.classList.contains('pagina')) continue;   // las secciones del portal son páginas: sin barra ni ✕ (se navega con el menú lateral)
    const acc = d.querySelector('.acciones-dialogo');
    const cerrar = acc && acc.querySelector('button[id$="-cancelar"], button[id$="-cerrar"]');
    if (!cerrar) continue;                       // ventanas de aviso (solo "Entendido", "Nuevo pedido"…) se quedan como están
    const principal = [...acc.children].find((x) => x !== cerrar && x.matches('.principal, [type="submit"]'));
    const padre = acc.closest('.dialogo') || acc.parentElement;
    const barra = document.createElement('div');
    barra.className = 'dlg-barra' + (padre.classList.contains('dialogo') ? ' en-dialogo' : '');
    cerrar.textContent = '✕'; cerrar.setAttribute('aria-label','Cerrar'); cerrar.title = 'Cerrar';
    cerrar.classList.remove('principal', 'grande', 'peligro');
    cerrar.classList.add('dlg-cerrar');
    // Botones auxiliares (clase dlg-extra), como el micrófono de la voz: van primero, antes de la acción principal
    for (const x of acc.querySelectorAll('.dlg-extra')) barra.append(x);
        if (principal) {
      principal.classList.remove('grande');
      principal.classList.add('dlg-ok');
      barra.append(principal);
    }
    for (const x of acc.querySelectorAll('.dlg-agotar')) barra.append(x);   // interruptor junto a la ✕
    barra.append(cerrar);
    padre.prepend(barra);
    if (!acc.children.length) acc.remove();
  }
});

/* Confirmación propia de la app (reemplaza confirm() del navegador). Devuelve una promesa: true = aceptó, false = canceló.
   opciones: { si: 'texto del botón', no: 'texto', peligro: true (botón rojo) } */
function confirmar(mensaje, { si = 'Sí', no = 'Cancelar', peligro = false } = {}) {
  return new Promise((resolver) => {
    const d = document.createElement('dialog');
    d.className = 'dlg-confirmar';
    const p = document.createElement('p');
    p.className = 'confirmar-texto';
    p.textContent = mensaje;
    const fila = document.createElement('div');
    fila.className = 'confirmar-botones';
    const bNo = document.createElement('button');
    bNo.type = 'button'; bNo.className = 'btn'; bNo.textContent = no;
    const bSi = document.createElement('button');
    bSi.type = 'button'; bSi.className = 'btn ' + (peligro ? 'peligro' : 'principal'); bSi.textContent = si;
    fila.append(bNo, bSi);
    d.append(p, fila);
    let respuesta = false;
    bSi.addEventListener('click', () => { respuesta = true; d.close(); });
    bNo.addEventListener('click', () => d.close());
    d.addEventListener('click', (ev) => { if (ev.target === d) d.close(); });
    d.addEventListener('close', () => { d.remove(); resolver(respuesta); });
    document.body.append(d);
    d.showModal();
    bNo.focus();
  });
}

/** Mesa de un pedido con su zona (si la tiene): «9 · Patio Centro». */
const etiquetaMesa = (o) => (o.mesa ? o.mesa + (o.mesa_zona ? ' · ' + o.mesa_zona : '') : '');

/** A quién pertenece un pedido: «Mesa 9 · Patio Centro» (si se llama por la mesa) o «Juan · 🪑 9 · Patio Centro». */
function quienDe(o) {
  const nombre = o.cliente || o.nombre_cliente || '';
  if (!o.mesa) return nombre;
  const auto = nombre === o.mesa || nombre.toLowerCase() === ('mesa ' + o.mesa).toLowerCase();
  return auto ? nombre + (o.mesa_zona ? ' · ' + o.mesa_zona : '') : `${nombre} · 🪑 ${etiquetaMesa(o)}`;
}

/* Pedir un texto con ventana propia (reemplaza prompt()). Devuelve el texto o null si cancela. */
function pedirTexto(mensaje, { si = 'Aceptar', no = 'Cancelar', tipo = 'text', minimo = 0, valor = '' } = {}) {
  return new Promise((resolver) => {
    const d = document.createElement('dialog');
    d.className = 'dlg-confirmar';
    const p = document.createElement('p');
    p.className = 'confirmar-texto'; p.textContent = mensaje;
    const campo = document.createElement('input');
    campo.type = tipo; campo.autocomplete = 'new-password'; campo.className = 'confirmar-campo'; campo.value = valor;
    const err = document.createElement('p');
    err.className = 'confirmar-error';
    const fila = document.createElement('div');
    fila.className = 'confirmar-botones';
    const bNo = document.createElement('button'); bNo.type = 'button'; bNo.className = 'btn'; bNo.textContent = no;
    const bSi = document.createElement('button'); bSi.type = 'button'; bSi.className = 'btn principal'; bSi.textContent = si;
    fila.append(bNo, bSi);
    d.append(p, campo, err, fila);
    let respuesta = null;
    const aceptar = () => {
      if (campo.value.length < minimo) { err.textContent = `Mínimo ${minimo} caracteres.`; campo.focus(); return; }
      respuesta = campo.value; d.close();
    };
    bSi.addEventListener('click', aceptar);
    campo.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); aceptar(); } });
    bNo.addEventListener('click', () => d.close());
    d.addEventListener('close', () => { d.remove(); resolver(respuesta); });
    document.body.append(d);
    d.showModal();
    campo.focus();
  });
}

/* Comisión de la terminal al pagar con tarjeta: $3 + 3.7 % del monto, redondeada al peso (misma regla que Caja) */
let COMISION_CFG = { activa: false, fija: 0, pct: 0 };   // la define cada proveedor de terminales (Ajustes de caja); el servidor manda la vigente
const comisionTarjeta = (monto, cfg = COMISION_CFG) => (cfg.activa ? Math.round(monto * cfg.pct / 100 + cfg.fija) : 0);

/**
 * Sucursal en el encabezado (cocina, caja y pedidos).
 * El administrador con varias sucursales ve un selector; el personal ve el nombre de la suya.
 * Al cambiar de sucursal se recarga la pantalla para mostrar sus pedidos.
 */
async function montarSucursal() {
  const quien = document.getElementById('quien');
  if (!quien || document.getElementById('sel-sucursal')) return;
  try {
    const r = await pedir(API + 'sucursal.php');
    if (!r.sucursales.length) return;
    if (r.sucursales.length === 1) {
      quien.append(document.createTextNode((document.body.dataset.shell ? '' : ' · ') + 'Sucursal ' + r.sucursales[0].nombre));
      return;
    }
    const sel = document.createElement('select');
    sel.id = 'sel-sucursal';
    sel.className = 'sel-sucursal';
    sel.setAttribute('aria-label', 'Sucursal');
    for (const s of r.sucursales) {
      const o = document.createElement('option');
      o.value = String(s.id); o.textContent = s.nombre;   // solo el nombre; la palabra "Sucursal" va fuera, como texto (no se alarga el selector)
      sel.append(o);
    }
    sel.value = String(r.actual);
    sel.addEventListener('change', async () => {
      try { await enviarJson(API + 'sucursal.php', { sucursal_id: Number(sel.value) }); location.reload(); }
      catch (err) { alert(err.message); }
    });
    const fila = document.createElement('div');
    fila.className = 'fila-sucursal';
    const etq = document.createElement('span');
    etq.textContent = 'Sucursal';
    fila.append(etq, sel);
    // Va en la MISMA línea que el rol ("Administrador · Sucursal [Centro ▾]"), no debajo, para que el encabezado no se ensanche
    quien.classList.add('quien-linea');
    quien.append(fila);
  } catch { /* sin sucursal no se muestra nada */ }
}

/* Mantener presionado un elemento (≈0.7 s) ejecuta `accion`; el toque corto sigue siendo un clic normal.
   Tras el presionado largo se ignora el clic que el navegador dispara al soltar (`ignorarClic`). */
let ignorarClic = false;
function mantenerPresionado(nodo, accion, ms = 700) {
  let t = null;
  const cancelar = () => { clearTimeout(t); t = null; };
  nodo.addEventListener('pointerdown', (ev) => {
    if (ev.pointerType === 'mouse' && ev.button !== 0) return;
    cancelar();
    t = setTimeout(() => { t = null; ignorarClic = true; setTimeout(() => { ignorarClic = false; }, 400); accion(); }, ms);
  });
  for (const e of ['pointerup', 'pointerleave', 'pointercancel']) nodo.addEventListener(e, cancelar);
  nodo.addEventListener('contextmenu', (ev) => ev.preventDefault());
}


/**
 * Regla de diseño: el texto de ayuda entre paréntesis en un formulario se muestra como un signo de información (ⓘ)
 * y el texto aparece al pasar el cursor o tocarlo. "(opcional)" y "(recomendado)" se quedan a la vista.
 * Se aplica solo dentro de formularios y ventanas, y también a lo que se pinta después.
 */
function convertirParentesis(raiz) {
  for (const sm of (raiz.querySelectorAll ? raiz.querySelectorAll('dialog small, .formulario small') : [])) {
    if (sm.dataset.tipListo || sm.children.length) continue;
    const t = sm.textContent.trim();
    const m = /^\(([^()]{6,})\)$/.exec(t);
    if (!m || /^(opcional|recomendado)$/i.test(m[1].trim())) continue;
    sm.dataset.tipListo = '1';
    const tip = document.createElement('span');
    tip.className = 'tip'; tip.tabIndex = 0; tip.textContent = 'i';
    tip.dataset.tip = m[1].trim().charAt(0).toUpperCase() + m[1].trim().slice(1);
    sm.replaceWith(tip);
  }
}
document.addEventListener('DOMContentLoaded', () => {
  convertirParentesis(document);
  new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1) convertirParentesis(n); }).observe(document.body, { childList: true, subtree: true });
});

/** Nombre con que se lee un modificador junto a su tipo: «Con» + «queso» = «Con queso». */
function nombreExtra(x) {
  const n = String((x && x.nombre) || '');
  const g = x && x.grupo ? String(x.grupo) : '';
  return g && !n.toLowerCase().startsWith(g.toLowerCase()) ? `${g} ${n}` : n;
}

/* Modificadores que «vienen marcados» (por ejemplo «Con todo»): se quitan solos al elegir otra opción de otro tipo. */
const extrasPorDefecto = (p) => p.extras.filter((x) => x.defecto);
function marcarDefectos(caja, p) {
  const defs = new Set(extrasPorDefecto(p).map((x) => String(x.id)));
  for (const c of caja.querySelectorAll('input[type=checkbox]')) if (defs.has(c.value)) c.checked = true;
}
function prepararDefectos(caja, p, marcar) {
  const defs = new Set(extrasPorDefecto(p).map((x) => String(x.id)));
  if (!defs.size) { caja.onchange = null; return; }
  const cajas = [...caja.querySelectorAll('input[type=checkbox]')];
  if (marcar) marcarDefectos(caja, p);
  caja.onchange = (ev) => {
    const c = ev.target;
    if (!c || defs.has(c.value)) return;
    const hayOtras = cajas.some((k) => !defs.has(k.value) && k.checked);
    for (const k of cajas) if (defs.has(k.value)) k.checked = !hayOtras;
  };
  const nota = el('p', 'nota-defecto', 'Lo marcado de fábrica se quita solo si eliges otra opción de cualquier otro tipo.');
  nota.style.cssText = 'font-size:.72rem;color:#777;margin:.4rem 0 0;line-height:1.25';
  caja.append(nota);
}

/* Foto del platillo en grande: clic en la foto del detalle; ✕ o clic en cualquier parte para minimizarla. */
document.addEventListener('DOMContentLoaded', () => {
  const dlg = document.getElementById('dlg-foto-grande'), foto = document.getElementById('dt-foto');
  if (!dlg || !foto) return;
  foto.addEventListener('click', () => { if (!foto.getAttribute('src')) return; document.getElementById('fg-img').src = foto.src; dlg.showModal(); });
  dlg.addEventListener('click', () => dlg.close());
});


/**
 * Control de cancelaciones: si el negocio lo encendió (`control` viene del tablero), pide el motivo antes de cancelar o quitar
 * un platillo. Devuelve los campos extra que se mandan al servidor, `{}` si el control está apagado, o null si la persona se arrepintió.
 * Lanza un Error si su rol no puede cancelar.
 */
async function pedirMotivoControl(control, titulo) {
  if (!control || !control.activo) return {};
  if (!control.puede_cancelar) throw new Error('Tu rol no tiene permiso para cancelar. Pídele a un encargado que lo autorice.');
  return new Promise((resolver) => {
    const d = document.createElement('dialog');
    d.className = 'dlg-confirmar dlg-motivo';
    const h = document.createElement('p'); h.className = 'confirmar-texto'; h.textContent = titulo;
    const campo = (txt, nodo) => { const l = document.createElement('label'); l.textContent = txt; l.append(nodo); return l; };
    const sel = document.createElement('select');
    const o0 = document.createElement('option'); o0.value = ''; o0.textContent = 'Elige el motivo…'; sel.append(o0);
    for (const [k, t] of Object.entries(control.motivos)) { const o = document.createElement('option'); o.value = k; o.textContent = t; sel.append(o); }
    const pidio = document.createElement('input'); pidio.type = 'text'; pidio.maxLength = 60; pidio.autocomplete = 'off';
    const nota = document.createElement('input'); nota.type = 'text'; nota.maxLength = 200; nota.autocomplete = 'off';
    const err = document.createElement('p'); err.className = 'msg-error'; err.setAttribute('role', 'alert');
    const fila = document.createElement('div'); fila.className = 'confirmar-botones';
    const bNo = document.createElement('button'); bNo.type = 'button'; bNo.className = 'btn'; bNo.textContent = 'Volver';
    const bSi = document.createElement('button'); bSi.type = 'button'; bSi.className = 'btn peligro'; bSi.textContent = 'Confirmar';
    fila.append(bNo, bSi);
    d.append(h, campo('Motivo', sel), campo('Quién lo pidió (cliente, mesero…)', pidio), campo('Nota (obligatoria con «Otro»)', nota), err, fila);
    let respuesta = null;
    bSi.addEventListener('click', () => {
      if (!sel.value) { err.textContent = 'Elige el motivo.'; return; }
      if (sel.value === 'otro' && !nota.value.trim()) { err.textContent = 'Explica el motivo en la nota.'; return; }
      respuesta = { motivo: sel.value, nota: nota.value.trim(), pidio: pidio.value.trim() };
      d.close();
    });
    bNo.addEventListener('click', () => d.close());
    d.addEventListener('close', () => { d.remove(); resolver(respuesta); });
    document.body.append(d);
    d.showModal();
    sel.focus();
  });
}

/**
 * ALTA COMPLETA (estándar de todo «＋ Agregar…»): al elegir esa opción en cualquier desplegable de catálogo se abre el
 * formulario COMPLETO del registro (no solo el nombre) y se crea ahí mismo, sin salir de la pantalla.
 * Cada tipo de registro se declara una vez en ALTAS (campos + cómo se guarda); si el registro gana un campo, se agrega
 * una línea aquí y todos los lugares que lo usan lo muestran. Solo los registros que de verdad únicamente tienen
 * nombre (categoría de insumo, ubicación…) conservan el campo corto.
 *   abrirAlta('proveedor', { nombre: 'Lo escrito' }) → Promise<{ id, nombre, ... } | null>
 */
const ALTAS = {
  tipo_modificador: {
    titulo: 'Nuevo tipo de modificador', si: 'Crear tipo',
    campos: [
      { clave: 'nombre', etiqueta: 'Nombre', obligatorio: true, max: 40, placeholder: 'Ej. Con, Sin, Extra, Salsas' },
      { clave: 'codigo', etiqueta: 'Código', max: 20, mayus: true, placeholder: 'Ej. S', ayuda: 'Opcional. Único en la empresa; sirve para escribir rápido.' },
      { clave: 'descripcion', etiqueta: 'Descripción', largo: true, max: 200, placeholder: 'Qué significa este tipo. Ej. «Sin»: ingredientes que el cliente pide quitar.' },
    ],
    guardar: async (d) => { await enviarJson(API + 'admin/extras.php', { accion: 'grupo_crear', ...d }); return { nombre: d.nombre }; },
  },
  proveedor: {
    titulo: 'Nuevo proveedor', si: 'Crear proveedor',
    campos: [
      { clave: 'nombre', etiqueta: 'Nombre', obligatorio: true, max: 80 },
      { clave: 'contacto', etiqueta: 'Contacto', max: 80 },
      { clave: 'telefono', etiqueta: 'Teléfono', max: 30 },
      { clave: 'correo', etiqueta: 'Correo', max: 150 },
      { clave: 'dias_entrega', etiqueta: 'Días de entrega', numero: true, ayuda: 'Cuántos días tarda en entregar, normalmente.' },
      { clave: 'minimo_compra', etiqueta: 'Compra mínima ($)', numero: true },
      { clave: 'notas', etiqueta: 'Notas', largo: true, max: 300 },
    ],
    guardar: async (d) => { const r = await enviarJson(API + 'admin/inventario.php', { accion: 'proveedor_crear', ...d }); return { id: String(r.id), nombre: d.nombre }; },
  },
};

function abrirAlta(tipo, inicial = {}) {
  const def = ALTAS[tipo];
  return new Promise((resolver) => {
    const d = document.createElement('dialog'); d.className = 'dlg-confirmar dlg-alta';
    const h = document.createElement('h3'); h.textContent = def.titulo; d.append(h);
    const cuerpo = document.createElement('div'); cuerpo.className = 'alta-campos'; d.append(cuerpo);
    const ent = {};
    for (const c of def.campos) {
      const l = document.createElement('label'); l.className = 'alta-campo' + (c.largo ? ' alta-ancho' : '');
      const t = document.createElement('span'); t.textContent = c.etiqueta + (c.obligatorio ? ' *' : '');
      if (c.ayuda) { const i = document.createElement('span'); i.className = 'info-i'; i.textContent = 'ⓘ'; i.title = c.ayuda; t.append(' ', i); }
      const inp = document.createElement(c.largo ? 'textarea' : 'input');
      if (c.largo) inp.rows = 2; else inp.type = c.numero ? 'number' : 'text';
      if (c.numero) { inp.min = '0'; inp.step = 'any'; inp.inputMode = 'decimal'; }
      if (c.max) inp.maxLength = c.max;
      if (c.placeholder) inp.placeholder = c.placeholder;
      inp.autocomplete = 'off'; inp.value = inicial[c.clave] ?? '';
      if (c.mayus) inp.addEventListener('input', () => { inp.value = inp.value.toLocaleUpperCase('es-MX'); });
      l.append(t, inp); cuerpo.append(l); ent[c.clave] = inp;
    }
    const err = document.createElement('p'); err.className = 'confirmar-error'; d.append(err);
    const fila = document.createElement('div'); fila.className = 'confirmar-botones';
    const no = document.createElement('button'); no.type = 'button'; no.className = 'btn'; no.textContent = 'Cancelar';
    const si = document.createElement('button'); si.type = 'button'; si.className = 'btn principal'; si.textContent = def.si || 'Crear';
    fila.append(no, si); d.append(fila);
    let respuesta = null;
    const guardar = async () => {
      err.textContent = '';
      const datos = {};
      for (const c of def.campos) {
        const v = ent[c.clave].value.trim();
        ent[c.clave].classList.toggle('mal', !!c.obligatorio && v === '');
        if (c.obligatorio && v === '') { err.textContent = 'Completa los campos marcados con *.'; ent[c.clave].focus(); return; }
        datos[c.clave] = v;
      }
      si.disabled = true;
      try { respuesta = await def.guardar(datos); d.close(); }
      catch (e) { err.textContent = e.message; si.disabled = false; }
    };
    si.addEventListener('click', guardar);
    no.addEventListener('click', () => d.close());
    d.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && ev.target.tagName !== 'TEXTAREA') { ev.preventDefault(); guardar(); } });
    d.addEventListener('close', () => { d.remove(); resolver(respuesta); });
    document.body.append(d); d.showModal();
    (ent[def.campos[0].clave]).focus();
  });
}

/**
 * Selector desplegable estándar del sistema: grupos que se pueden expandir/colapsar, búsqueda y, al final, una opción «＋ Nuevo…»
 * para crear lo que falta sin salir de la pantalla. Se comporta como un <select>: `.value` y el evento 'change'.
 *   grupos: [{ etiqueta, items: [[valor, texto], ...] }] o una función que los devuelve (se evalúa al abrir; etiqueta null = sin grupo)
 *   crear:  { texto: '＋ Nueva unidad…', fn: async (textoBuscado) => valor nuevo | null }
 */
function selectorColapsable({ grupos, valor = '', vacio = 'Elegir…', buscar = true, crear = null, etiqueta = null } = {}) {
  const caja = document.createElement('div'); caja.className = 'sc';
  const boton = document.createElement('button'); boton.type = 'button'; boton.className = 'sc-btn'; boton.setAttribute('aria-haspopup', 'listbox');
  caja.append(boton);
  const lista = () => (typeof grupos === 'function' ? grupos() : grupos) || [];
  const textoDe = (v) => { for (const g of lista()) for (const [x, t] of g.items) if (String(x) === String(v)) return t; return null; };
  let actual = '';
  const poner = (v) => {
    actual = v === null || v === undefined ? '' : String(v);
    const t = actual === '' ? null : (etiqueta ? etiqueta(actual) : (textoDe(actual) ?? actual));
    boton.textContent = t ?? vacio; boton.classList.toggle('vacio', t === null);
  };
  Object.defineProperty(caja, 'value', { get: () => actual, set: poner });
  Object.defineProperty(caja, 'disabled', { get: () => boton.disabled, set: (v) => { boton.disabled = !!v; } });
  caja.refrescar = () => poner(actual);
  const elegir = (v) => { poner(v); caja.dispatchEvent(new Event('change', { bubbles: true })); };
  let panel = null;
  const fuera = (e) => { if (panel && !panel.contains(e.target) && !caja.contains(e.target)) cerrar(); };
  const cerrar = () => { if (panel) { panel.remove(); panel = null; document.removeEventListener('mousedown', fuera, true); } };
  const abrir = () => {
    cerrar();
    panel = document.createElement('div'); panel.className = 'sc-panel';
    let busca = null;
    if (buscar) { busca = document.createElement('input'); busca.type = 'search'; busca.placeholder = 'Buscar…'; busca.setAttribute('aria-label', 'Buscar'); panel.append(busca); }
    const cuerpo = document.createElement('div'); cuerpo.className = 'sc-lista';
    const pinta = () => {
      cuerpo.replaceChildren();
      const q = busca ? busca.value.trim().toLowerCase() : '';
      const gs = lista().map((g) => ({ ...g, items: g.items.filter(([, t]) => !q || String(t).toLowerCase().includes(q)) })).filter((g) => g.items.length);
      const op = (v, t) => { const o = document.createElement('button'); o.type = 'button'; o.className = 'sc-op' + (String(v) === actual ? ' sel' : ''); o.textContent = t; o.addEventListener('click', () => { elegir(v); cerrar(); }); return o; };
      for (const g of gs) {
        if (!g.etiqueta) { for (const [v, t] of g.items) cuerpo.append(op(v, t)); continue; }
        const d = document.createElement('details'); d.className = 'sc-grupo';
        d.open = !!q || gs.length === 1 || g.items.some(([v]) => String(v) === actual);   // colapsados; se abre el del valor elegido o al buscar
        const sm = document.createElement('summary'); sm.textContent = `${g.etiqueta} (${g.items.length})`; d.append(sm);
        for (const [v, t] of g.items) { const o = op(v, t); o.classList.add('en-grupo'); d.append(o); }
        cuerpo.append(d);
      }
      if (!gs.length) { const p = document.createElement('p'); p.className = 'ayuda'; p.textContent = 'Nada coincide.'; cuerpo.append(p); }
    };
    if (busca) busca.addEventListener('input', pinta);
    pinta(); panel.append(cuerpo);
    if (crear) {
      const nuevo = document.createElement('button'); nuevo.type = 'button'; nuevo.className = 'sc-nuevo'; nuevo.textContent = crear.texto || '＋ Nuevo…';
      nuevo.addEventListener('click', async () => { const q = busca ? busca.value.trim() : ''; cerrar(); const v = await crear.fn(q); if (v !== null && v !== undefined && v !== '') elegir(v); });
      panel.append(nuevo);
    }
    (caja.closest('dialog') || document.body).append(panel);
    const r = boton.getBoundingClientRect();
    panel.style.left = Math.max(8, r.left) + 'px'; panel.style.width = Math.max(240, r.width) + 'px';
    const abajo = window.innerHeight - r.bottom;
    if (abajo < 300 && r.top > abajo) { panel.style.bottom = (window.innerHeight - r.top + 4) + 'px'; panel.style.maxHeight = Math.min(380, r.top - 12) + 'px'; }
    else { panel.style.top = (r.bottom + 4) + 'px'; panel.style.maxHeight = Math.min(380, abajo - 12) + 'px'; }
    document.addEventListener('mousedown', fuera, true);
    if (busca) busca.focus();
  };
  boton.addEventListener('click', () => (panel ? cerrar() : abrir()));
  poner(valor);
  return caja;
}


/* ------------------------------------------------------------------ */
/*  Hoja «Agregar al pedido» (compartida por Tomar pedidos y la pantalla del cliente)               */
/*  Cantidad en la fila del nombre (número tocable), extras en secciones plegables con resumen,    */
/*  «Limpiar extras», «Expandir/Colapsar todo» y el total en el botón de arriba.                    */
/* ------------------------------------------------------------------ */

/** Pinta los extras de `p` en `caja` como secciones plegables. `marcados` = ids ya elegidos (al editar una línea) o null. */
function pintarExtrasPlegables(caja, p, marcados, conCodigo) {
  caja.replaceChildren();
  const grupos = new Map();
  for (const x of p.extras) { const g = x.grupo || 'Otros'; if (!grupos.has(g)) grupos.set(g, []); grupos.get(g).push(x); }
  const obligatorias = p.obligatorias ? new Set(typeof gruposObligatorios === 'function' ? gruposObligatorios(p) : []) : new Set();
  const cualquiera = !!p.obligatorias && obligatorias.size === 0;   // «Cualquier opción»: todas las secciones valen
  for (const [g, lista] of grupos) {
    const sec = el('details', 'op-sec');
    const esOblig = !!p.obligatorias && (cualquiera || obligatorias.has(g));
    sec.dataset.oblig = esOblig ? '1' : '';
    sec.open = esOblig || grupos.size === 1;
    const cab = el('summary', '');
    cab.append(el('span', 'grupo-titulo', g));
    if (esOblig) { const d = el('span', 'op-dot', ''); d.title = 'Obligatoria: hay que elegir una opción'; cab.append(d); }
    cab.append(el('span', 'op-res', ''));
    sec.append(cab);
    const cuerpo = el('div', 'op-cuerpo');
    for (const x of lista) {
      const f = el('label', 'opcion');
      const c = document.createElement('input');
      c.type = 'checkbox'; c.value = String(x.id);
      c.checked = !!marcados && marcados.some((e) => (e.id ?? e) === x.id);
      f.append(c, el('span', '', x.nombre));
      if (conCodigo && x.codigo) f.append(el('span', 'cod-extra', x.codigo));
      f.append(el('span', 'precio-extra', x.precio > 0 ? `+${dinero.format(x.precio)}` : ''));
      cuerpo.append(f);
    }
    sec.append(cuerpo); caja.append(sec);
  }
}

/** Pone al día el resumen de cada sección, el contador de extras y el total del botón «Agregar». */
function refrescarHoja() {
  if (typeof opProducto === 'undefined' || !opProducto) return;
  const caja = document.getElementById('op-extras');
  const elegidos = new Set([...caja.querySelectorAll('input:checked')].map((c) => Number(c.value)));
  const por = new Map(opProducto.extras.map((x) => [x.id, x]));
  for (const sec of caja.querySelectorAll('.op-sec')) {
    const nombres = [...sec.querySelectorAll('input:checked')].map((c) => (por.get(Number(c.value)) || {}).nombre).filter(Boolean);
    sec.querySelector('.op-res').textContent = nombres.join(', ');
    sec.classList.toggle('con-elegidos', nombres.length > 0);
  }
  const n = elegidos.size;
  const cnt = document.getElementById('op-n'); if (cnt) cnt.textContent = n ? `${n} elegido${n === 1 ? '' : 's'}` : 'Sin extras';
  const suma = [...elegidos].reduce((t, id) => t + ((por.get(id) || {}).precio || 0), 0);
  const btn = document.getElementById('op-agregar');
  if (btn) { if (!btn.dataset.base) btn.dataset.base = btn.textContent; btn.textContent = `${btn.dataset.base} · ${dinero.format((opProducto.precio + suma) * opCantidad)}`; }
  const ex = document.getElementById('op-expandir'), secs = [...caja.querySelectorAll('.op-sec')];
  if (ex) ex.textContent = secs.length && secs.every((d) => d.open) ? 'Colapsar todo' : 'Expandir todo';
}
/** Abre las secciones obligatorias (cuando falta elegir una opción). */
function abrirSeccionesObligatorias() { for (const d of document.querySelectorAll('#op-extras .op-sec')) if (d.dataset.oblig) d.open = true; refrescarHoja(); }

document.addEventListener('DOMContentLoaded', () => {
  const caja = document.getElementById('op-extras'); if (!caja) return;
  caja.addEventListener('change', () => queueMicrotask(refrescarHoja));   // después de que las opciones «de fábrica» se acomoden
  caja.addEventListener('toggle', () => refrescarHoja(), true);
  document.getElementById('op-expandir').addEventListener('click', () => {
    const secs = [...caja.querySelectorAll('.op-sec')];
    const abrir = !secs.every((d) => d.open);
    for (const d of secs) d.open = abrir;
    refrescarHoja();
  });
  document.getElementById('op-limpiar').addEventListener('click', () => {
    for (const c of caja.querySelectorAll('input[type=checkbox]')) { c.checked = false; c.disabled = false; }
    document.getElementById('op-error').textContent = '';
    refrescarHoja();
  });
  // Cantidad: el número se toca y se escribe (1 a 50)
  const cant = document.getElementById('op-cantidad');
  cant.addEventListener('focus', () => { const r = document.createRange(); r.selectNodeContents(cant); const s = getSelection(); s.removeAllRanges(); s.addRange(r); });
  cant.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') { ev.preventDefault(); cant.blur(); return; }
    if (ev.key.length === 1 && !/\d/.test(ev.key) && !ev.ctrlKey && !ev.metaKey) ev.preventDefault();
  });
  cant.addEventListener('input', () => {
    const t = cant.textContent.replace(/\D/g, '').slice(0, 2);
    const n = parseInt(t, 10);
    if (cant.textContent !== t) cant.textContent = t;
    if (n >= 1) { opCantidad = Math.min(50, n); if (n > 50) cant.textContent = '50'; refrescarHoja(); }
  });
  cant.addEventListener('blur', () => { cant.textContent = String(opCantidad); refrescarHoja(); });
});


/** Selector «Promoción» del carrito (solo en el modo «la elige el personal o el cliente» y cuando hay más de una opción). */
function pintarSelectorPromo(caja, cot, elegida, alCambiar) {
  if (!cot || cot.modo !== 'elegir' || (cot.opciones || []).length < 2) return;
  const f = document.createElement('label'); f.className = 'promo-selector';
  const t = document.createElement('span'); t.textContent = '🎁 Promoción'; f.append(t);
  const sel = document.createElement('select');
  const op = (v, txt) => { const o = document.createElement('option'); o.value = v; o.textContent = txt; sel.append(o); };
  op('', 'La que más ahorra');
  for (const o of cot.opciones) op(String(o.promo_id), `${o.nombre} (−${dinero.format(o.ahorro)})`);
  op('0', 'Ninguna');
  sel.value = elegida === null || elegida === undefined ? '' : String(elegida);
  sel.addEventListener('change', () => alCambiar(sel.value === '' ? null : Number(sel.value)));
  f.append(sel); caja.append(f);
}

/* ------------------------------------------------------------------ */
/*  Combos: cada pieza lleva su platillo y sus modificadores           */
/*  (lo comparten Tomar pedidos y el menú del cliente)                 */
/* ------------------------------------------------------------------ */

/** Piezas de un espacio en el formato nuevo ({producto_id, extras}); acepta el formato anterior (solo platillos). */
function cmbPiezasDe(dado) {
  if (!dado) return [];
  if (Array.isArray(dado.piezas)) return dado.piezas.map((x) => ({ producto_id: x.producto_id, extras: [...(x.extras || [])] }));
  return (dado.productos || []).map((pid) => ({ producto_id: pid, extras: [] }));
}
/** Modificadores que se pueden elegir en una opción del combo (los marcados por defecto siempre entran). */
function cmbExtrasPermitidos(o, p) {
  const todos = p.extras || [];
  if (!o.extras || !o.extras.length) return todos;
  return todos.filter((x) => o.extras.includes(x.id) || x.defecto);
}
/** Estado inicial: una pieza vacía por cada pieza del espacio (si solo hay un platillo posible, ya viene elegido con sus modificadores por defecto). */
function cmbEstadoInicial(k, prod) {
  const m = new Map();
  for (const e of k.espacios) {
    const lista = [];
    for (let i = 0; i < e.cantidad; i++) {
      if (e.opciones.length === 1) { const p = prod(e.opciones[0].producto_id); lista.push({ producto_id: e.opciones[0].producto_id, extras: p ? (p.extras || []).filter((x) => x.defecto).map((x) => x.id) : [] }); }
      else lista.push({ producto_id: null, extras: [] });
    }
    m.set(e.id, lista);
  }
  return m;
}
const cmbEleccionesDe = (k, estado) => k.espacios.map((e) => ({ espacio_id: e.id, piezas: (estado.get(e.id) || []).filter((x) => x.producto_id).map((x) => ({ producto_id: x.producto_id, extras: [...x.extras] })) }));
const cmbCobroPieza = (e, pz, prod) => {
  const o = e.opciones.find((x) => x.producto_id === pz.producto_id), p = prod(pz.producto_id);
  if (!o || !p) return 0;
  return o.extra + (p.extras || []).filter((x) => pz.extras.includes(x.id)).reduce((s, x) => s + x.precio, 0);
};
const cmbExtraTotal = (k, estado, prod) => k.espacios.reduce((s, e) => s + (estado.get(e.id) || []).reduce((t, pz) => t + (pz.producto_id ? cmbCobroPieza(e, pz, prod) : 0), 0), 0);

/** Lo que falta por elegir en una pieza («» si está completa). */
function cmbFalta(p, pz) {
  if (!p) return 'Platillo no disponible.';
  if (p.obligatorias) {
    const grupos = (p.grupo_obligatorio || '').split('|').filter(Boolean);
    const falta = faltaOpcion({ obligatorias: 1, grupo_obligatorio: p.grupo_obligatorio, extras: p.extras || [] }, pz.extras);
    if (falta) return grupos.length ? `${falta.replace(/\.$/, '')} para ${p.nombre}.` : `Elige una opción para ${p.nombre}.`;
  }
  for (const [g, max] of Object.entries(limitesDe(p))) {
    const n = (p.extras || []).filter((x) => pz.extras.includes(x.id) && (x.grupo || 'Otros') === g).length;
    if (n > Number(max)) return `${p.nombre} permite elegir hasta ${max} de «${g}».`;
  }
  if (p.max_carnes !== null && p.max_carnes !== undefined) {
    const n = (p.extras || []).filter((x) => pz.extras.includes(x.id) && x.grupo === 'Carne a elegir').length;
    if (n > p.max_carnes) return `${p.nombre} lleva máximo ${p.max_carnes} carne${p.max_carnes === 1 ? '' : 's'}.`;
  }
  return '';
}
/** Primer problema de lo elegido en todo el combo («» si todo está completo). */
function cmbValidar(k, estado, prod) {
  for (const e of k.espacios) {
    const lista = estado.get(e.id) || [];
    if (lista.some((x) => !x.producto_id)) return `Elige ${e.cantidad === 1 ? 'el platillo' : 'los ' + e.cantidad + ' platillos'} de «${e.nombre}».`;
    for (const pz of lista) { const f = cmbFalta(prod(pz.producto_id), pz); if (f) return f; }
  }
  return '';
}
const cmbNombrePieza = (p, pz) => p.nombre + ((p.extras || []).filter((x) => pz.extras.includes(x.id) && !x.defecto).length ? ' (' + (p.extras || []).filter((x) => pz.extras.includes(x.id) && !x.defecto).map((x) => x.nombre).join(', ') + ')' : '');

/** Línea del carrito de un combo (o null si lo elegido ya no cuadra con el combo o con el menú). */
function cmbLinea(k, elecciones, cantidad, notas, plato, prod) {
  let unitario = k.precio; const partes = [];
  for (const e of k.espacios) {
    const piezas = cmbPiezasDe((elecciones || []).find((x) => x.espacio_id === e.id));
    if (piezas.length !== e.cantidad) return null;
    const cuenta = new Map();
    for (const pz of piezas) {
      const o = e.opciones.find((x) => x.producto_id === pz.producto_id), p = prod(pz.producto_id);
      if (!o || !p || p.agotado) return null;
      const validos = new Set((p.extras || []).map((x) => x.id));
      if (pz.extras.some((id) => !validos.has(id)) || cmbFalta(p, pz)) return null;
      unitario += cmbCobroPieza(e, pz, prod);
      const nombre = cmbNombrePieza(p, pz); cuenta.set(nombre, (cuenta.get(nombre) || 0) + 1);
    }
    partes.push([...cuenta].map(([nom, n]) => `${n > 1 ? n + '× ' : ''}${nom}`).join(', '));
  }
  return { combo: k, elecciones, producto: { id: -k.id, nombre: k.nombre, precio: unitario, extras: [] }, extras: [], resumen: partes.join(' + '), cantidad, notas: notas || '', plato: plato || 1 };
}

/** Firma de los modificadores de una pieza (para juntar las piezas iguales en una sola fila). */
const cmbFirma = (pz) => [...pz.extras].sort((a, b) => a - b).join(',');
/** Piezas elegidas de una opción, juntadas en filas: las iguales van juntas, salvo las que se «separaron». */
function cmbGrupos(o, lista) {
  const gs = [];
  for (const pz of lista.filter((x) => x.producto_id === o.producto_id)) {
    const g = pz.sep ? null : gs.find((x) => !x.piezas[0].sep && cmbFirma(x.piezas[0]) === cmbFirma(pz));
    if (g) g.piezas.push(pz); else gs.push({ piezas: [pz] });
  }
  return gs;
}

/** Lo que falta para poder agregar el combo: [{ espacio, texto }]. */
function cmbPendientes(k, estado, prod) {
  const r = [];
  for (const e of k.espacios) {
    const lista = estado.get(e.id) || [];
    const vacias = lista.filter((x) => !x.producto_id).length;
    if (vacias) { r.push({ espacio: e, texto: `${vacias} ${vacias === 1 ? 'platillo' : 'platillos'} de «${e.nombre}»` }); continue; }
    const vistos = new Set();
    for (const pz of lista) { const m = cmbFalta(prod(pz.producto_id), pz); if (m && !vistos.has(m)) { vistos.add(m); r.push({ espacio: e, texto: m.replace(/\.$/, '') }); } }
  }
  return r;
}
/** Lleva a la sección del espacio (la abre y la deja a la vista). */
function cmbIrA(espacio, estado) {
  const lista = estado.get(espacio.id); if (lista) lista.cerrada = false;
  const sec = document.querySelector(`#cmb-espacios [data-espacio="${espacio.id}"]`);
  if (sec) { sec.open = true; sec.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
}
/** Aviso fijo arriba de la ventana: qué falta (con botones que llevan ahí) o «Combo completo». */
function cmbPintarEstado(k, estado, prod) {
  const caja = document.getElementById('cmb-estado'); if (!caja) return;
  const falta = cmbPendientes(k, estado, prod);
  caja.replaceChildren();
  caja.className = 'cmb-estado ' + (falta.length ? 'falta' : 'listo');
  const barra = caja.closest('dialog') && caja.closest('dialog').querySelector('.dlg-barra');
  if (barra) { caja.style.top = barra.offsetHeight + 'px'; requestAnimationFrame(() => { caja.style.top = barra.offsetHeight + 'px'; }); }
  if (!falta.length) { caja.append(el('span', 'cmb-estado-ic', '✓'), el('span', 'cmb-estado-tx', 'Combo completo, listo para agregar')); return; }
  caja.append(el('span', 'cmb-estado-ic', '!'));
  const tx = el('div', 'cmb-estado-tx'); tx.append(el('strong', 'cmb-estado-tit', 'Falta elegir'));
  const lis = el('div', 'cmb-estado-lista');
  for (const x of falta) {
    const b = el('button', 'cmb-estado-chip', x.texto); b.type = 'button';
    b.addEventListener('click', () => cmbIrA(x.espacio, estado));
    lis.append(b);
  }
  tx.append(lis); caja.append(tx);
}
/** Al intentar agregar sin completar: sacude el aviso y lleva a lo primero que falta. */
function cmbAvisar(k, estado, prod) {
  const caja = document.getElementById('cmb-estado'); const falta = cmbPendientes(k, estado, prod);
  if (caja) { caja.classList.remove('sacude'); void caja.offsetWidth; caja.classList.add('sacude'); }
  if (falta.length) cmbIrA(falta[0].espacio, estado);
}

/** Ruta de la foto de un platillo (cada pantalla la ajusta si hace falta). */
let cmbRutaFoto = (f) => f;
/** Pinta los espacios del combo como un mini «Tomar pedidos»: una sección plegable por espacio, una fila por platillo (− n ＋) y sus modificadores en píldoras. */
function cmbPintarEspacios(caja, k, estado, prod, repintar) {
  caja.replaceChildren();
  for (const e of k.espacios) {
    const lista = estado.get(e.id) || []; estado.set(e.id, lista);
    const elegidas = lista.filter((x) => x.producto_id).length;
    const sec = el('details', 'op-sec cmb-espacio'); sec.open = !lista.cerrada; sec.dataset.espacio = String(e.id);
    sec.addEventListener('toggle', () => { lista.cerrada = !sec.open; });
    const resumen = [];
    for (const o of e.opciones) { const n = lista.filter((x) => x.producto_id === o.producto_id).length; const pp = prod(o.producto_id); if (n && pp) resumen.push((n > 1 ? n + '× ' : '') + pp.nombre); }
    const sum = el('summary', '');
    sum.append(el('strong', 'cmb-sec-nom', e.nombre), el('span', 'ayuda' + (elegidas === e.cantidad ? ' cmb-ok' : ''), `${elegidas} de ${e.cantidad}`));
    if (elegidas < e.cantidad) sum.append(el('span', 'op-dot'));
    sum.append(el('span', 'op-res', resumen.join(', ')));
    const bot = el('span', 'cmb-sec-bot');
    const bExp = el('button', 'btn chico', 'Expandir todo'); bExp.type = 'button';
    bExp.addEventListener('click', (ev) => { ev.preventDefault(); const abrir = lista.some((x) => x.producto_id && !x.abierto); lista.forEach((x) => { if (x.producto_id) x.abierto = abrir; }); repintar(); });
    const bLim = el('button', 'btn chico', 'Limpiar'); bLim.type = 'button';
    bLim.addEventListener('click', (ev) => { ev.preventDefault(); estado.set(e.id, cmbEstadoInicial({ espacios: [e] }, prod).get(e.id)); repintar(); });
    bot.append(bExp, bLim); sum.append(bot);
    sec.append(sum);
    const cuerpo0 = el('div', 'op-cuerpo');

    for (const o of e.opciones) {
      const p = prod(o.producto_id);
      const grupos = cmbGrupos(o, lista);
      for (const g of (grupos.length ? grupos : [null])) {
        const piezas = g ? g.piezas : [], n = piezas.length, pz0 = piezas[0];
        const fila = el('div', 'cmb-fila-op' + (!p || p.agotado ? ' agotado' : ''));
        const cab = el('div', 'cmb-fila-cab');
        const mini = el('div', 'cmb-mini');
        if (p && p.foto) { const im = document.createElement('img'); im.src = cmbRutaFoto(p.foto); im.alt = ''; im.loading = 'lazy'; mini.append(im); } else mini.textContent = '🍽';
        cab.append(mini);
        const nom = el('div', 'cmb-fila-nombre');
        nom.append(el('span', '', p ? p.nombre : 'No disponible'));
        const detalle = [];
        if (o.extra) detalle.push('+' + dinero.format(o.extra) + ' c/u');
        if (p && p.agotado) detalle.push('agotado hoy');
        if (pz0 && pz0.sep) detalle.push('pieza aparte');
        if (pz0 && p) { const t2 = (p.extras || []).filter((x) => pz0.extras.includes(x.id) && !x.defecto).map((x) => x.nombre); if (t2.length) detalle.push(t2.join(' · ')); }
        if (!detalle.length && p) detalle.push('incluido');
        nom.append(el('small', '', detalle.join(' · ')));
        cab.append(nom);
        const posibles = p ? cmbExtrasPermitidos(o, p) : [];
        if (n > 1 && posibles.length && !pz0.sep) {
          const sp = el('button', 'cmb-enlace cmb-separar', 'Separar por pieza'); sp.type = 'button';
          sp.title = `Dar modificadores distintos a cada una de las ${n} piezas`;
          sp.addEventListener('click', () => { piezas.forEach((x) => { x.sep = true; x.abierto = true; }); repintar(); });
          nom.append(sp);
        }
        const falta = pz0 && p ? cmbFalta(p, pz0) : '';
        if (n && posibles.length) {
          const abierto = piezas.some((x) => x.abierto);
          const en = el('button', 'cmb-enlace', (abierto ? 'Ocultar' : 'Modificadores') + (falta ? ' ●' : '')); en.type = 'button';
          en.addEventListener('click', () => { piezas.forEach((x) => { x.abierto = !abierto; }); repintar(); });
          cab.append(en);
        }
        const paso = el('div', 'cmb-paso');
        const menos = el('button', 'btn paso', '−'); menos.type = 'button'; menos.setAttribute('aria-label', 'Menos ' + (p ? p.nombre : ''));
        const mas = el('button', 'btn paso', '＋'); mas.type = 'button'; mas.setAttribute('aria-label', 'Más ' + (p ? p.nombre : ''));
        menos.disabled = n === 0;
        menos.addEventListener('click', () => { const x = piezas[piezas.length - 1]; if (x) { x.producto_id = null; x.extras = []; x.sep = false; x.abierto = false; repintar(); } });
        mas.disabled = !p || p.agotado || elegidas >= e.cantidad;
        mas.addEventListener('click', () => {
          const libre = lista.find((x) => !x.producto_id); if (!libre || !p) return;
          libre.producto_id = o.producto_id;
          libre.extras = pz0 ? [...pz0.extras] : (p.extras || []).filter((x) => x.defecto).map((x) => x.id);
          libre.sep = pz0 ? !!pz0.sep : false;
          if (!pz0 && cmbFalta(p, libre)) libre.abierto = true;   // si hay una opción obligatoria, se abre sola para elegirla
          repintar();
        });
        paso.append(menos, el('output', '', String(n)), mas);
        cab.append(paso);
        fila.append(cab);

        if (n && posibles.length && piezas.some((x) => x.abierto)) {
          const cuerpo = el('div', 'cmb-fila-cuerpo');
          if (pz0.sep) {
            const j = el('button', 'cmb-enlace', 'Juntar las iguales'); j.type = 'button';
            j.addEventListener('click', () => { lista.forEach((x) => { if (x.producto_id === o.producto_id) x.sep = false; }); repintar(); });
            const l = el('div', 'cmb-aplica'); l.append('Esta pieza lleva sus propios modificadores. ', j); cuerpo.append(l);
          } else if (n > 1) {
            const s2 = el('button', 'cmb-enlace', 'Separar por pieza'); s2.type = 'button';
            s2.addEventListener('click', () => { piezas.forEach((x) => { x.sep = true; x.abierto = true; }); repintar(); });
            const l = el('div', 'cmb-aplica'); l.append(`Aplica a las ${n} piezas. `, s2); cuerpo.append(l);
          }
          const grupos2 = new Map(); for (const x of posibles) grupos2.set(x.grupo || 'Otros', [...(grupos2.get(x.grupo || 'Otros') || []), x]);
          const oblig = (p.grupo_obligatorio || '').split('|').filter(Boolean);
          for (const [gn, xs] of grupos2) {
            const esOb = !!p.obligatorias && (oblig.length === 0 || oblig.includes(gn));
            cuerpo.append(el('div', 'cmb-etq', gn + (esOb ? ' *' : '') + (Number(limitesDe(p)[gn]) ? ` (hasta ${Number(limitesDe(p)[gn])})` : '')));
            const chips = el('div', 'cmb-chips');
            for (const x of xs) {
              const on = pz0.extras.includes(x.id);
              const l = el('label', 'cmb-chip' + (on ? ' on' : '')); const c = document.createElement('input'); c.type = 'checkbox'; c.checked = on;
              const maxG = Number(limitesDe(p)[gn]) || 0;
              if (maxG > 1 && !on && xs.filter((y) => pz0.extras.includes(y.id)).length >= maxG) c.disabled = true;
              c.addEventListener('change', () => {
                const otros = xs.filter((y) => y.id !== x.id).map((y) => y.id);
                for (const q of piezas) {
                  let ex = c.checked ? [...new Set([...q.extras, x.id])] : q.extras.filter((id) => id !== x.id);
                  if (c.checked && maxG === 1) ex = ex.filter((id) => !otros.includes(id));   // máximo 1: elegir otra cambia la opción
                  q.extras = ex;
                }
                repintar();
              });
              l.append(c, el('span', '', x.nombre + (x.defecto ? ' ★' : '')));
              if (x.precio > 0) l.append(el('span', 'cmb-extra', '+' + dinero.format(x.precio)));
              chips.append(l);
            }
            cuerpo.append(chips);
          }
          if (falta) cuerpo.append(el('p', 'ayuda cmb-falta', falta));
          fila.append(cuerpo);
        }
        cuerpo0.append(fila);
      }
    }
    sec.append(cuerpo0);
    caja.append(sec);
  }
  cmbPintarEstado(k, estado, prod);
}

/** Quien entra a una pantalla que no es la de su rol va solo a la suya (igual que desde /login/). Devuelve true si redirigió. */
function irAMiPantalla(rol) {
  const destino = { admin: 'admin/', gerente: 'admin/', caja: 'caja/', mesero: 'pedidos/', taquero: 'cocina/', repartidor: 'reparto/' }[rol];
  if (!destino) return false;
  location.replace('../' + destino);
  return true;
}

/**
 * Selección en cascada (ESTÁNDAR de toda la aplicación para elegir uno o varios elementos que pertenecen a un grupo:
 * sucursales, puestos con sus personas, categorías con sus platillos…). Sin botones de «Seleccionar todo» ni «Expandir todo»:
 * una fila raíz («Todos los roles») hace de seleccionar todo y se abre para mostrar los grupos; cada grupo se abre para mostrar lo suyo.
 *
 *   const a = arbolSel({ raiz: 'Todos los roles', grupos: [{ id, nombre, propio, marcado, disabled, razon, hijos: [{ id, nombre, nota, marcado, disabled, razon }] }], alCambiar: () => {} });
 *   contenedor.append(a.nodo);   a.refrescar() vuelve a pintar las casillas si cambias los datos por código.
 *
 * Dos modos de grupo: normal (la casilla del grupo se deduce de sus hijos) y `propio: true` (la casilla del grupo es un valor
 * suyo —por ejemplo «todo el puesto, incluye a quien entre después»— y mientras esté marcada sus hijos se ven marcados y fijos).
 * Sin `raiz` no hay fila superior. Con `plano: true` no hay raíz y los grupos se muestran abiertos.
 */
function arbolSel({ raiz = '', grupos, alCambiar = () => {}, abierto = false, dato = '', porGrupoTxt = 'por puesto' }) {
  const nodo = el('div', 'as-arbol');
  const filas = [];
  const lleno = (g) => (g.propio ? !!g.marcado : g.hijos.length > 0 && g.hijos.every((h) => h.marcado));
  const parcial = (g) => !lleno(g) && g.hijos.some((h) => h.marcado);
  const cuenta = (g) => (g.propio && g.marcado ? g.hijos.length : g.hijos.filter((h) => h.marcado).length);
  const chip = (tx, on) => { const c = el('span', 'as-chip' + (on ? ' on' : ''), tx); return c; };
  const fila = (clase, flecha, cb, texto, nota) => {
    const f = el('div', 'as-fila ' + clase);
    const fl = el('span', 'as-flecha', flecha ? '▸' : ''); if (flecha) fl.setAttribute('role', 'button');
    f.append(fl, cb, el('span', 'as-nom', texto)); if (nota) f.append(el('small', 'ayuda', nota));
    return { f, fl };
  };
  const caja = (esGrupo) => { const x = document.createElement('input'); x.type = 'checkbox'; if (esGrupo) x.dataset.grupo = '1'; return x; };
  const abrirCerrar = (fl, cuerpo, v) => { const a = v === undefined ? cuerpo.hidden : v; cuerpo.hidden = !a; fl.textContent = a ? '▾' : '▸'; };

  const cuerpoRaiz = el('div', 'as-cuerpo');
  let cbRaiz = null, chipRaiz = null;
  if (raiz) {
    cbRaiz = caja(true);
    const r = fila('as-raiz', true, cbRaiz, raiz); chipRaiz = chip('', false); r.f.append(chipRaiz);
    cuerpoRaiz.hidden = true; r.fl.textContent = '▸';   // estándar: la jerarquía mayor (raíz) siempre arranca colapsada, se pase lo que se pase en «abierto»
    r.f.addEventListener('click', (ev) => { if (ev.target === cbRaiz) return; abrirCerrar(r.fl, cuerpoRaiz); });
    cbRaiz.addEventListener('change', () => {
      for (const g of grupos) {
        if (g.disabled) continue;
        if (g.propio) g.marcado = cbRaiz.checked; else for (const h of g.hijos) if (!h.disabled) h.marcado = cbRaiz.checked;
        if (g.propio && !cbRaiz.checked) for (const h of g.hijos) if (!h.disabled) h.marcado = false;
      }
      propagar(); refrescar(); alCambiar();
    });
    nodo.append(r.f);
  }
  nodo.append(cuerpoRaiz);

  for (const g of grupos) {
    const bloque = el('div', 'as-grupo');
    const cb = caja(true); cb.disabled = !!g.disabled; if (g.disabled && g.razon) bloque.title = g.razon;
    const tieneHijos = g.hijos.length > 0;
    const r = fila('as-g', tieneHijos, cb, g.nombre, g.nota); const ch = chip('', false); r.f.append(ch);
    const cuerpo = el('div', 'as-cuerpo'); cuerpo.hidden = raiz ? true : !abierto; if (!raiz) r.fl.textContent = tieneHijos ? (abierto ? '▾' : '▸') : '';
    r.f.addEventListener('click', (ev) => { if (ev.target === cb || !tieneHijos) return; abrirCerrar(r.fl, cuerpo); });
    cb.addEventListener('change', () => {
      if (g.propio) { g.marcado = cb.checked; if (!cb.checked) for (const h of g.hijos) if (!h.disabled) h.marcado = false; }
      else for (const h of g.hijos) if (!h.disabled) h.marcado = cb.checked;
      propagar(); refrescar(); alCambiar();
    });
    const filasH = [];
    for (const h of g.hijos) {
      const hc = caja(); hc.disabled = !!h.disabled; if (dato) { hc.dataset[dato] = h.id; hc.dataset.nombre = h.nombre; }
      const hr = fila('as-h', false, hc, h.nombre, h.nota); if (h.disabled && h.razon) hr.f.title = h.razon;
      hc.addEventListener('change', () => { h.marcado = hc.checked; refrescar(); alCambiar(); if (dato) setTimeout(() => { if (hc.checked !== !!h.marcado) { h.marcado = hc.checked; refrescar(); } }, 0); });
      cuerpo.append(hr.f); filasH.push({ h, hc, hr });
    }
    bloque.append(r.f, cuerpo); cuerpoRaiz.append(bloque);
    filas.push({ g, cb, ch, filasH });
  }
  if (!raiz) for (const x of filas) { /* sin raíz, los grupos cuelgan directo del nodo */ nodo.append(x.cb.closest('.as-grupo')); }

  /** Con `dato`, cada casilla de hijo avisa con un «change» real (otras partes de la pantalla escuchan esas casillas) y se relee por si alguien revirtió el cambio. */
  function propagar() {
    if (!dato) return;
    const antes = new Map();
    for (const { filasH } of filas) for (const { hc } of filasH) antes.set(hc, hc.checked);
    refrescar();
    for (const { filasH } of filas) for (const { hc } of filasH) {
      if (hc.checked !== antes.get(hc) && !hc.disabled) hc.dispatchEvent(new Event('change', { bubbles: true }));
    }
    for (const { g, filasH } of filas) if (!(g.propio && g.marcado)) for (const { h, hc } of filasH) h.marcado = hc.checked;
  }
  function refrescar() {
    let llenos = 0;
    for (const { g, cb, ch, filasH } of filas) {
      const l = lleno(g), p = parcial(g); if (l) llenos++;
      cb.checked = l; cb.indeterminate = p;
      const n = cuenta(g);
      ch.textContent = !g.hijos.length ? '' : l ? 'Todos' : n ? `${n} de ${g.hijos.length}` : 'Ninguno'; ch.className = 'as-chip' + (n || l ? ' on' : '');
      for (const { h, hc, hr } of filasH) {
        const porGrupo = g.propio && g.marcado;
        hc.checked = porGrupo || !!h.marcado; hc.disabled = !!h.disabled || porGrupo;
        const sm = hr.f.querySelector('.as-por'); if (porGrupo && !sm) hr.f.append(el('small', 'ayuda as-por', porGrupoTxt)); else if (!porGrupo && sm) sm.remove();
      }
    }
    if (cbRaiz) {
      const libres = filas.filter((x) => !x.g.disabled);
      const todos = libres.length > 0 && libres.every((x) => lleno(x.g)), alguno = filas.some((x) => lleno(x.g) || parcial(x.g));
      cbRaiz.checked = todos; cbRaiz.indeterminate = !todos && alguno;
      chipRaiz.textContent = todos ? 'Todos' : alguno ? 'Algunos' : 'Ninguno'; chipRaiz.className = 'as-chip' + (alguno ? ' on' : '');
    }
  }
  refrescar();
  return { nodo, refrescar };
}

/**
 * Dirección de entrega por campos (calle, número, colonia y municipio, todos obligatorios) y el botón «Usar mi ubicación»,
 * que pide el GPS del propio celular (sin servicios externos) y guarda las coordenadas para que el mapa lleve al punto exacto.
 *   const dir = campoDireccion(contenedor);  dir.leer() → { calle, numero, colonia, municipio, lat, lng }  ·  dir.poner(obj)  ·  dir.validar() → texto del error o ''  ·  dir.limpiar()
 */
function campoDireccion(cont, opciones = {}) {
  cont.classList.add('dir-bloque');
  cont.replaceChildren();
  let lat = null, lng = null;
  const campos = {};
  const campo = (id, etq, ph, ac, clase) => {
    const l = el('label', 'dir-f ' + clase), s = el('span', '', etq), i = document.createElement('input');
    i.type = 'text'; i.maxLength = id === 'numero' ? 20 : 80; i.placeholder = ph; i.autocomplete = ac; campos[id] = i;
    l.append(s, i); return l;
  };
  const btn = el('button', 'btn dir-ubic', '📍 Usar mi ubicación actual');
  btn.type = 'button'; btn.hidden = !opciones.ubicacion;
  const estado = el('p', 'ayuda dir-estado'); estado.hidden = true;
  const fila = el('div', 'dir-grid');
  fila.append(campo('calle', 'Calle', 'Av. Constitución', 'address-line1', 'dir-calle'), campo('numero', 'Número', '1450', 'off', 'dir-num'),
    campo('colonia', 'Colonia', 'Centro', 'address-level3', 'dir-ancho'), campo('municipio', 'Municipio', 'Monterrey', 'address-level2', 'dir-ancho'));
  cont.append(btn, estado, fila);

  function pintarEstado(texto, ok = true) {
    estado.hidden = !texto; estado.textContent = texto || ''; estado.classList.toggle('dir-ok', ok && !!texto);
    btn.classList.toggle('hecho', lat !== null);
    btn.textContent = lat !== null ? '✔ Ubicación guardada · volver a tomarla' : '📍 Usar mi ubicación actual';
  }
  btn.addEventListener('click', () => {
    if (!navigator.geolocation) { pintarEstado('Este navegador no permite usar la ubicación. Escribe la dirección.', false); return; }
    btn.disabled = true; btn.textContent = 'Buscando tu ubicación…';
    navigator.geolocation.getCurrentPosition((p) => {
      lat = Math.round(p.coords.latitude * 1e6) / 1e6; lng = Math.round(p.coords.longitude * 1e6) / 1e6; btn.disabled = false;
      pintarEstado(`Ubicación guardada (precisión ±${Math.max(1, Math.round(p.coords.accuracy))} m). Escribe la calle, el número, la colonia y el municipio.`);
    }, (err) => {
      btn.disabled = false; lat = null; lng = null;
      pintarEstado(err.code === 1 ? 'No diste permiso para usar la ubicación. Actívalo en tu navegador o escribe la dirección.' : 'No se pudo obtener la ubicación. Escribe la dirección.', false);
    }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
  });
  const api = {
    mostrarUbicacion(si) { btn.hidden = !si; if (!si) { lat = null; lng = null; pintarEstado(''); } },
    leer: () => ({ calle: campos.calle.value.trim(), numero: campos.numero.value.trim(), colonia: campos.colonia.value.trim(), municipio: campos.municipio.value.trim(), lat, lng }),
    poner(o) {
      o = o || {};
      campos.calle.value = o.calle || ''; campos.numero.value = o.numero || ''; campos.colonia.value = o.colonia || ''; campos.municipio.value = o.municipio || '';
      lat = o.lat === undefined || o.lat === null ? null : Number(o.lat); lng = o.lng === undefined || o.lng === null ? null : Number(o.lng);
      pintarEstado(lat !== null ? 'Ubicación guardada.' : '');
    },
    limpiar() { api.poner(null); },
    validar() {
      const d = api.leer();
      if (d.calle.length < 2) { campos.calle.focus(); return 'Escribe la calle de entrega.'; }
      if (!d.numero) { campos.numero.focus(); return 'Escribe el número (si no tiene, pon S/N).'; }
      if (d.colonia.length < 2) { campos.colonia.focus(); return 'Escribe la colonia de entrega.'; }
      if (d.municipio.length < 2) { campos.municipio.focus(); return 'Escribe el municipio de entrega.'; }
      return '';
    },
  };
  return api;
}

/** Enlace de Google Maps a un domicilio: con coordenadas lleva al punto exacto; si no, busca la dirección escrita. */
function enlaceMapa(o) {
  const q = o.lat !== null && o.lat !== undefined && o.lng !== null && o.lng !== undefined ? `${o.lat},${o.lng}` : o.direccion || '';
  return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q);
}

/**
 * Globo de ayuda (ⓘ) flotante: un solo elemento en <body>, por encima de todo (no lo recortan tarjetas ni diálogos),
 * que se coloca arriba o abajo del icono según el espacio y no se sale de la pantalla. Funciona con cualquier `.tip[data-tip]`.
 */
(() => {
  document.documentElement.classList.add('tip-js');
  let globo = null, actual = null;
  const crear = () => {
    globo = document.createElement('div');
    globo.className = 'tip-globo';
    globo.setAttribute('role', 'tooltip');
    globo.innerHTML = '<span class="tip-globo-txt"></span><i class="tip-globo-flecha"></i>';
    document.body.append(globo);
  };
  function mostrar(t) {
    if (!t.dataset.tip) return;
    if (!globo) crear();
    actual = t;
    globo.firstChild.textContent = t.dataset.tip;
    globo.style.visibility = 'hidden';
    globo.classList.add('visible');
    const r = t.getBoundingClientRect(), g = globo.getBoundingClientRect(), m = 8;
    const arriba = r.top - g.height - 10 >= m;
    const y = arriba ? r.top - g.height - 10 : r.bottom + 10;
    const x = Math.max(m, Math.min(r.left + r.width / 2 - g.width / 2, window.innerWidth - g.width - m));
    globo.style.left = Math.round(x) + 'px';
    globo.style.top = Math.round(y) + 'px';
    globo.classList.toggle('abajo', !arriba);
    globo.style.setProperty('--flecha', Math.round(Math.max(12, Math.min(r.left + r.width / 2 - x, g.width - 12))) + 'px');
    globo.style.visibility = '';
  }
  function ocultar() { if (globo) globo.classList.remove('visible'); actual = null; }
  const buscar = (ev) => (ev.target instanceof Element ? ev.target.closest('.tip[data-tip]') : null);
  document.addEventListener('mouseover', (ev) => { const t = buscar(ev); if (t && t !== actual) mostrar(t); });
  document.addEventListener('mouseout', (ev) => { const t = buscar(ev); if (t && !t.contains(ev.relatedTarget)) ocultar(); });
  document.addEventListener('focusin', (ev) => { const t = buscar(ev); if (t) mostrar(t); });
  document.addEventListener('focusout', (ev) => { if (buscar(ev)) ocultar(); });
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') ocultar(); });
  window.addEventListener('scroll', ocultar, true);
  window.addEventListener('resize', ocultar);
})();

/* ===== Carrito: compartido por la pantalla del cliente (cliente.js) y la de tomar pedidos (pedidos.js). Un arreglo aquí se refleja en las dos pantallas. ===== */

function gruposObligatorios(p) { return String(p.grupo_obligatorio || '').split('|').filter(Boolean); }

/** Obligatorio: sin secciones indicadas (platillos antiguos) basta cualquier opción; con secciones, hay que elegir al menos una de CADA una. */
function faltaOpcion(p, ids) {
  if (!p.obligatorias || !p.extras.length) return '';
  const gs = gruposObligatorios(p);
  if (!gs.length) return ids.some((id) => p.extras.some((x) => x.id === id)) ? '' : 'Elige una opción.';
  for (const g of gs) {
    const validas = p.extras.filter((x) => (x.grupo || 'Otros') === g);
    if (validas.length && !ids.some((id) => validas.some((x) => x.id === id))) return `Elige una opción de «${g}».`;
  }
  return '';
}

/** Máximo por sección que definió el dueño en el platillo ({sección: n}); vacío si no hay. */
function limitesDe(p) { return (p && p.limites && typeof p.limites === 'object') ? p.limites : {}; }

/** Pone en la hoja de opciones el máximo por sección: con máximo 1 funciona como selección única; con más, bloquea el resto al llegar al tope. */
function limitarSecciones(caja, p) {
  const lim = limitesDe(p);
  const por = new Map(p.extras.map((x) => [String(x.id), x]));
  for (const sec of caja.querySelectorAll('.op-sec')) {
    const titulo = sec.querySelector('.grupo-titulo'); if (!titulo) continue;
    const g = titulo.textContent.replace(/ \(hasta \d+\)$/, '');
    const max = Number(lim[g]);
    if (!(max >= 1)) continue;
    const cajas = [...sec.querySelectorAll('input[type=checkbox]')].filter((c) => { const x = por.get(c.value); return x && (x.grupo || 'Otros') === g; });
    titulo.textContent = max === 1 ? `${g} (elige 1)` : `${g} (hasta ${max})`;
    const ajustar = () => { const n = cajas.filter((c) => c.checked).length; for (const c of cajas) c.disabled = !c.checked && n >= max && max > 1; };
    for (const c of cajas) c.addEventListener('change', () => {
      if (max === 1 && c.checked) for (const o of cajas) if (o !== c) o.checked = false;
      ajustar();
    });
    ajustar();
  }
}

function pintarRequisito(p) {
  const r = $('op-requisito');
  r.textContent = p.obligatorias && p.extras.length ? (gruposObligatorios(p).length ? `Obligatorio: elige una opción de ${gruposObligatorios(p).map((g) => `«${g}»`).join(' y de ')}.` : 'Obligatorio: elige una opción.') : '';
  r.hidden = !r.textContent;
  $('op-error').textContent = '';
}

function aplicarRespuestaCupon(r) {
  cuponesActivos = !!r.cupones;
  cuponInfo = r.cupon || null;
  cuponError = r.cupon_error || '';
  if (r.cupon_error) cuponCodigo = '';   // un código que no sirve no se manda con el pedido
}

function pintarNotaEnvio() {
  const n = $('dom-envio');
  n.hidden = modalidad !== 'domicilio' || !(envioDom > 0);
  const gratis = envioGratisDesde > 0 && subtotalCarrito() >= envioGratisDesde;
  n.textContent = gratis ? '¡Envío gratis!' : `Se suma ${dinero.format(envioDom)} de envío al total.` + (envioGratisDesde > 0 ? ` Gratis desde ${dinero.format(envioGratisDesde)}.` : '');
}


/* ===== Caja y reparto: diálogos de turno y propina (compartido por caja.js y reparto.js). Un arreglo aquí se refleja en las dos pantallas. ===== */

function campoTurno(texto, tipo, attrs = {}) {
  const f = el('label', '', texto);
  const i = el('input'); i.type = tipo;
  for (const [k, v] of Object.entries(attrs)) i.setAttribute(k, v);
  f.append(i);
  return { fila: f, input: i };
}

function dialogoTurno(titulo, nodos, textoOk, enviar) {
  $('tn-titulo').textContent = titulo;
  $('tn-cuerpo').replaceChildren(...nodos);
  $('tn-error').textContent = '';
  $('tn-ok').textContent = textoOk;
  $('tn-ok').disabled = false;
  $('tn-cancelar').hidden = false;
  accionTurno = enviar;
  if (!$('dlg-turno').open) $('dlg-turno').showModal();
}

function propinaActual() {
  if (!propinaOn()) return 0;
  const p = cobro.prop;
  if (typeof p.sel === 'number') return redondear(montoActual() * p.sel / 100);
  if (p.sel !== 'otra') return 0;
  const v = parseFloat($('cb-propina').value);
  if (!Number.isFinite(v) || v <= 0) return 0;
  return p.tipo === 'pct' ? redondear(montoActual() * v / 100) : redondear(v);
}

/* ------------------------------------------------------------------ */
/*  Selector de hora: botón que se abre con tres columnas (hora, min, a. m./p. m.) y «Otra hora…» para escribirla  */
/* ------------------------------------------------------------------ */
const horaTexto = (v) => {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(v || '')); if (!m) return '';
  const h = Number(m[1]); return `${h % 12 || 12}:${m[2]} ${h < 12 ? 'a. m.' : 'p. m.'}`;
};
/** Entiende «7», «7:30», «19:30», «7pm», «7:20 p. m.»… y devuelve «HH:MM» (o null si no se entiende). */
function horaLeer(txt) {
  const s = String(txt || '').trim().toLowerCase().replace(/\./g, '').replace(/\s+/g, '');
  const r = /^(\d{1,2})(?::?(\d{2}))?(am|pm|a|p)?m?$/.exec(s); if (!r) return null;
  let h = Number(r[1]); const n = Number(r[2] || 0), ap = r[3];
  if (n > 59 || h > 24) return null;
  if (ap) { if (h > 12 || h === 0) return null; if (ap[0] === 'p' && h < 12) h += 12; if (ap[0] === 'a' && h === 12) h = 0; }
  return `${String(h % 24).padStart(2, '0')}:${String(n).padStart(2, '0')}`;
}
let horaAbierta = null;   // el selector que está abierto (solo uno a la vez)
/**
 * Devuelve un botón que se comporta como un campo de hora: `.value` es «HH:MM» (24 h) o «», dispara «input» y «change» al cambiar
 * y respeta `.disabled`. Se usa en lugar de <input type="time">.
 */
function horaSel(valor = '', { titulo = '' } = {}) {
  const b = document.createElement('button'); b.type = 'button'; b.className = 'hora-sel'; if (titulo) b.title = titulo;
  let v = /^\d{2}:\d{2}$/.test(valor) ? valor : '';
  const pinta = () => { b.textContent = horaTexto(v) || '--:--'; b.classList.toggle('vacio', !v); };
  Object.defineProperty(b, 'value', { get: () => v, set: (x) => { v = /^\d{2}:\d{2}/.test(String(x || '')) ? String(x).slice(0, 5) : ''; pinta(); } });
  const poner = (x) => { if (x === v) return; v = x; pinta(); b.dispatchEvent(new Event('input', { bubbles: true })); b.dispatchEvent(new Event('change', { bubbles: true })); };
  pinta();
  b.addEventListener('click', () => {
    if (b.disabled) return;
    if (horaAbierta) { const era = horaAbierta.dueno; horaAbierta.cerrar(); if (era === b) return; }
    const pop = el('div', 'hora-pop');
    const hh = v ? Number(v.slice(0, 2)) : 8, mm = v ? Number(v.slice(3, 5)) : 0;
    let h12 = hh % 12 || 12, min = mm, pm = hh >= 12 ? 1 : 0;
    const col = (cab) => { const c = el('div', 'hora-col'); const w = el('div', 'hora-colw'); w.append(el('div', 'hora-cab', cab), c); return [w, c]; };
    const [wh, ch] = col('Hora'), [wm, cm] = col('Min'), [wp, cp] = col('');
    for (let i = 1; i <= 12; i++) { const x = el('button', '', String(i)); x.type = 'button'; x.dataset.v = String(i); ch.append(x); }
    for (let i = 0; i < 60; i += 5) { const x = el('button', '', String(i).padStart(2, '0')); x.type = 'button'; x.dataset.v = String(i); cm.append(x); }
    for (const [i, t] of [[0, 'a. m.'], [1, 'p. m.']]) { const x = el('button', '', t); x.type = 'button'; x.dataset.v = String(i); cp.append(x); }
    const cols = el('div', 'hora-cols'); cols.append(wh, wm, wp);
    const pie = el('div', 'hora-pie'); const otra = el('button', 'btn chico', 'Otra hora…'); otra.type = 'button'; const listo = el('button', 'btn chico principal', 'Listo'); listo.type = 'button';
    const limpiar = el('button', 'btn chico', 'Borrar'); limpiar.type = 'button'; limpiar.hidden = !v;
    pie.append(otra, limpiar, el('span', 'hora-sp'), listo);
    const libre = el('div', 'hora-libre'); libre.hidden = true;
    const campo = document.createElement('input'); campo.type = 'text'; campo.placeholder = 'Ej. 7:20 pm o 19:20'; campo.setAttribute('aria-label', 'Escribe la hora');
    const err = el('span', 'campo-msg', 'No entendí esa hora.'); err.hidden = true;
    libre.append(campo, err);
    pop.append(cols, libre, pie);
    const aplicar = () => poner(`${String((h12 % 12) + (pm ? 12 : 0)).padStart(2, '0')}:${String(min).padStart(2, '0')}`);
    const pintaSel = () => {
      for (const [c, val] of [[ch, h12], [cm, min], [cp, pm]]) for (const x of c.children) x.classList.toggle('on', Number(x.dataset.v) === val);
    };
    pintaSel();
    for (const [c, set] of [[ch, (n) => { h12 = n; }], [cm, (n) => { min = n; }], [cp, (n) => { pm = n; }]]) c.addEventListener('click', (e) => { const x = e.target.closest('button'); if (!x) return; set(Number(x.dataset.v)); pintaSel(); aplicar(); });
    otra.addEventListener('click', () => { libre.hidden = !libre.hidden; if (!libre.hidden) { campo.value = horaTexto(v); campo.focus(); campo.select(); } });
    const aceptaLibre = () => { const r = horaLeer(campo.value); if (!r) { err.hidden = false; return false; } err.hidden = true; poner(r); return true; };
    campo.addEventListener('input', () => { err.hidden = true; });
    campo.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); if (aceptaLibre()) cerrar(); } });
    limpiar.addEventListener('click', () => { poner(''); cerrar(); });
    listo.addEventListener('click', () => { if (!libre.hidden && campo.value.trim() && !aceptaLibre()) return; cerrar(); });
    const dentro = b.closest('dialog') || document.body;
    dentro.append(pop);
    const r = b.getBoundingClientRect();
    pop.style.left = Math.max(8, Math.min(r.left, window.innerWidth - pop.offsetWidth - 8)) + 'px';
    const abajo = r.bottom + 6; pop.style.top = (abajo + pop.offsetHeight > window.innerHeight ? Math.max(8, r.top - pop.offsetHeight - 6) : abajo) + 'px';
    for (const c of [ch, cm]) { const on = c.querySelector('.on'); if (on) c.scrollTop = on.offsetTop - c.clientHeight / 2 + 16; }
    b.classList.add('abierto');
    const fuera = (e) => { if (!pop.contains(e.target) && e.target !== b) cerrar(); };
    const tecla = (e) => { if (e.key === 'Escape') { e.stopPropagation(); cerrar(); b.focus(); } };
    function cerrar() { document.removeEventListener('mousedown', fuera, true); document.removeEventListener('keydown', tecla, true); pop.remove(); b.classList.remove('abierto'); if (horaAbierta && horaAbierta.dueno === b) horaAbierta = null; }
    document.addEventListener('mousedown', fuera, true); document.addEventListener('keydown', tecla, true);
    horaAbierta = { dueno: b, cerrar };
  });
  return b;
}

/* ── Dependencias entre ajustes ──────────────────────────────────────────────────────────────────
 * Regla: si una opción solo tiene sentido con otra encendida, y esa otra está apagada, la opción NO se esconde:
 * se ve opaca y bloqueada, y al pasar el cursor dice qué hay que activar primero. Se conserva lo que estaba elegido
 * (al encender la principal vuelve todo como estaba). Uso: dependeDe(elemento o id, id del interruptor principal, 'Nombre de la opción principal'). */
const _dependencias = [];
function dependeDe(destino, principalId, nombre, texto) {
  _dependencias.push({ destino, principalId, texto: texto || `Para activar esta opción, primero activa «${nombre}».` });
  dependenciasAplicar();
}
function dependenciasAplicar() {
  for (const d of _dependencias) {
    const caja = typeof d.destino === 'string' ? document.getElementById(d.destino) : d.destino;
    const prin = document.getElementById(d.principalId);
    if (!caja || !prin) continue;
    const bloquear = !prin.checked;
    if (bloquear) {
      caja.classList.add('dep-bloq'); caja.title = d.texto;
      for (const c of caja.querySelectorAll('input, select, textarea, button')) if (!c.disabled) { c.disabled = true; c.dataset.depOff = '1'; }
    } else if (caja.classList.contains('dep-bloq')) {
      caja.classList.remove('dep-bloq'); if (caja.title === d.texto) caja.removeAttribute('title');
      for (const c of caja.querySelectorAll('[data-dep-off]')) { c.disabled = false; delete c.dataset.depOff; }
    }
  }
}
setInterval(dependenciasAplicar, 300);
document.addEventListener('change', () => setTimeout(dependenciasAplicar, 0));
