/**
 * Promociones automáticas (opcional, apagado por defecto). El administrador las define (2x1, 3x2, % en ciertos platillos, con horario);
 * al levantar o editar un pedido se recalculan solas: no hay nada que «aplicar» a mano.
 *
 * El descuento se guarda POR RENGLÓN (orden_items.desc_promo) para que, al dividir la cuenta por platillo, cada quien pague lo que le tocó.
 */
import type { Cx } from './ordenes.js';
import { redondear } from './ordenes.js';
import { contenidoEn, leerConjuntos, leerMods, listaIds } from './conjuntos.js';

export type TipoPromo = 'nxm' | 'pct' | 'fijo' | 'paquete' | 'pesos' | 'nesima' | 'monto' | 'regalo';
export const TIPOS_PROMO: TipoPromo[] = ['nxm', 'pct', 'fijo', 'paquete', 'pesos', 'nesima', 'monto', 'regalo'];
export interface Promo {
  id: number; nombre: string; tipo: TipoPromo; n: number; m: number; pct: number;
  valor: number; minimo: number; modo: string;   // precio fijo / precio del paquete / pesos · monto mínimo del pedido · variante (nesima: solo|enadelante · monto: pct|pesos)
  productos: number[]; categorias: number[];
  modificadores?: Record<number, number[]>;   // platillos propios de la promoción que solo cuentan con ciertos modificadores
  restr: Record<number, number[]>;   // platillo → modificadores que lo limitan (vienen de los conjuntos): solo cuenta si el renglón lleva alguno
  conjuntos: number[];       // conjuntos cuyo contenido (en la sucursal del pedido) se suma a productos y categorías
  dias: number[];            // 0 = domingo … 6 = sábado; vacío = todos
  hora_ini: string | null; hora_fin: string | null;   // 'HH:MM'; sin horario = todo el día
  sucursales: number[];      // vacío = todas
  modalidades: string[];     // vacío = todas
  prioridad: number; activa: boolean;
  exclusiva?: boolean;   // nunca se combina con otras en el mismo pedido
}
export interface Unidad { item_id: number; producto_id: number | null; categoria_id: number | null; precio: number; extras?: number[] }
export interface Reparto { promo_id: number; nombre: string; item_id: number; ahorro: number }

const aplicaA = (p: Promo, u: Unidad): boolean =>
  (u.producto_id !== null && p.productos.includes(u.producto_id)) || (u.categoria_id !== null && p.categorias.includes(u.categoria_id))
  || (u.producto_id !== null && (p.restr[u.producto_id] ?? []).some((e) => (u.extras ?? []).includes(e)));

/**
 * Cálculo puro (sin base de datos). Cada pieza entra a lo más en UNA promoción: se elige la que más ahorra al cliente
 * (empata la de mayor prioridad) y se repite con las piezas que sobran.
 *  · NxM: las piezas elegibles se ordenan de mayor a menor precio y se forman grupos de N; en cada grupo completo salen gratis las (N−M) más baratas.
 *  · %: ese porcentaje sobre cada pieza elegible.
 *  · fijo / pesos / paquete / N-ésima con % / monto del pedido / regalo: ver cada rama.
 */
export function calcularPromos(unidades: Unidad[], promos: Promo[]): Reparto[] {
  let libres = unidades.map((u) => ({ ...u }));
  const salida: Reparto[] = [];
  const pendientes = promos.filter((p) => p.activa);
  for (;;) {
    let mejor: { p: Promo; ahorro: number; usadas: Set<number>; partes: { i: number; a: number }[] } | null = null;
    for (const p of pendientes) {
      const el = libres.map((u, i) => ({ u, i })).filter((x) => aplicaA(p, x.u)).sort((a, b) => b.u.precio - a.u.precio);
      const usadas = new Set<number>(); const partes: { i: number; a: number }[] = [];
      const sinDestino = p.productos.length === 0 && p.categorias.length === 0 && Object.keys(p.restr).length === 0;
      if (p.tipo === 'nxm') {
        if (p.n < 2 || p.m < 1 || p.m >= p.n) continue;
        for (let g = 0; g + p.n <= el.length; g += p.n) {
          for (let k = 0; k < p.n; k++) {
            const x = el[g + k]!; usadas.add(x.i);
            if (k >= p.m) partes.push({ i: x.i, a: x.u.precio });
          }
        }
      } else if (p.tipo === 'fijo') {
        // Precio fijo por pieza (ej. tacos a $14; el lunes otra promoción a $10 y gana la que más le ahorra al cliente)
        if (!(p.valor > 0)) continue;
        for (const x of el) { usadas.add(x.i); if (x.u.precio > p.valor) partes.push({ i: x.i, a: redondear(x.u.precio - p.valor) }); }
      } else if (p.tipo === 'pesos') {
        if (!(p.valor > 0)) continue;
        for (const x of el) { usadas.add(x.i); partes.push({ i: x.i, a: redondear(Math.min(p.valor, x.u.precio)) }); }
      } else if (p.tipo === 'paquete') {
        // N piezas por $valor: se arman grupos de N (las más caras primero); el ahorro del grupo se reparte en proporción al precio
        if (p.n < 2 || !(p.valor > 0)) continue;
        for (let g = 0; g + p.n <= el.length; g += p.n) {
          const grupo = el.slice(g, g + p.n); const suma = grupo.reduce((s, x) => s + x.u.precio, 0);
          for (const x of grupo) usadas.add(x.i);
          if (suma <= p.valor) continue;
          let resto = redondear(suma - p.valor);
          grupo.forEach((x, k) => { const a = k === grupo.length - 1 ? resto : redondear(((suma - p.valor) * x.u.precio) / suma); resto = redondear(resto - a); partes.push({ i: x.i, a }); });
        }
      } else if (p.tipo === 'nesima') {
        // La pieza N con un % de descuento (ej. el 3.º taco al 25 %). 'solo' = la N de cada grupo de N; 'enadelante' = de la N en adelante
        if (p.n < 2 || !(p.pct > 0)) continue;
        const desc = (x: { u: Unidad; i: number }): void => { partes.push({ i: x.i, a: redondear((x.u.precio * Math.min(100, p.pct)) / 100) }); };
        if (p.modo === 'enadelante') el.forEach((x, k) => { usadas.add(x.i); if (k >= p.n - 1) desc(x); });
        else for (let g = 0; g + p.n <= el.length; g += p.n) { for (let k = 0; k < p.n; k++) usadas.add(el[g + k]!.i); desc(el[g + p.n - 1]!); }
      } else if (p.tipo === 'monto') {
        // Descuento si el pedido (o lo elegido) llega al monto mínimo: % o pesos, repartido entre las piezas
        const base = sinDestino ? libres.map((u, i) => ({ u, i })) : el; const suma = base.reduce((s, x) => s + x.u.precio, 0);
        if (suma <= 0 || suma < p.minimo) continue;
        const total = p.modo === 'pesos' ? Math.min(p.valor, suma) : (suma * Math.min(100, p.pct)) / 100;
        if (!(total > 0)) continue;
        let resto = redondear(total);
        base.forEach((x, k) => { usadas.add(x.i); const a = k === base.length - 1 ? resto : redondear((total * x.u.precio) / suma); resto = redondear(resto - a); partes.push({ i: x.i, a }); });
      } else if (p.tipo === 'regalo') {
        // Al llegar al monto mínimo, la pieza más barata de lo elegido (el regalo que el cliente agregó) sale gratis
        if (el.length === 0) continue;
        const resto = libres.filter((u) => !aplicaA(p, u)).reduce((s, u) => s + u.precio, 0);
        if (resto < p.minimo) continue;
        const x = el[el.length - 1]!; usadas.add(x.i); partes.push({ i: x.i, a: x.u.precio });
      } else {
        if (!(p.pct > 0)) continue;
        for (const x of el) { usadas.add(x.i); partes.push({ i: x.i, a: redondear((x.u.precio * Math.min(100, p.pct)) / 100) }); }
      }
      const ahorro = partes.reduce((s, x) => s + x.a, 0);
      if (ahorro <= 0.004) continue;
      if (!mejor || ahorro > mejor.ahorro + 0.004 || (Math.abs(ahorro - mejor.ahorro) <= 0.004 && p.prioridad > mejor.p.prioridad)) mejor = { p, ahorro, usadas, partes };
    }
    if (!mejor) break;
    for (const x of mejor.partes) {
      const u = libres[x.i]!;
      salida.push({ promo_id: mejor.p.id, nombre: mejor.p.nombre, item_id: u.item_id, ahorro: redondear(Math.min(x.a, u.precio)) });
    }
    libres = libres.filter((_, i) => !mejor!.usadas.has(i));
    const idx = pendientes.indexOf(mejor.p); if (idx >= 0) pendientes.splice(idx, 1);   // una promoción se aplica en una sola pasada
  }
  return salida;
}

/**
 * Cómo se escoge cuando varias promociones aplican al mismo pedido.
 *  · auto:   pieza por pieza gana la que más ahorra; las promociones «exclusivas» compiten solas contra el conjunto de las demás.
 *  · una:    una sola promoción en todo el pedido (la que más ahorra).
 *  · elegir: igual que «una», pero el personal o el cliente puede escoger cuál (o ninguna); sin elección se aplica la mejor.
 * `elegida`: null/undefined = la mejor · 0 = ninguna · id = esa promoción.
 */
export type ModoPromos = 'auto' | 'una' | 'elegir';
export interface OpcionPromo { promo_id: number; nombre: string; ahorro: number }
const suma = (r: Reparto[]): number => redondear(r.reduce((s, x) => s + x.ahorro, 0));
export function calcularPromosModo(unidades: Unidad[], promos: Promo[], modo: ModoPromos, elegida?: number | null): { reparto: Reparto[]; opciones: OpcionPromo[]; elegida: number | null } {
  const activas = promos.filter((p) => p.activa);
  const solas = activas.map((p) => ({ p, rep: calcularPromos(unidades, [p]) })).filter((x) => suma(x.rep) > 0.004);
  const opciones = solas.map((x) => ({ promo_id: x.p.id, nombre: x.p.nombre, ahorro: suma(x.rep) })).sort((a, b) => b.ahorro - a.ahorro);
  const mejorSola = (): { p: Promo; rep: Reparto[] } | null => {
    let m: { p: Promo; rep: Reparto[] } | null = null;
    for (const x of solas) if (!m || suma(x.rep) > suma(m.rep) + 0.004 || (Math.abs(suma(x.rep) - suma(m.rep)) <= 0.004 && x.p.prioridad > m.p.prioridad)) m = x;
    return m;
  };
  if (modo === 'elegir' && elegida === 0) return { reparto: [], opciones, elegida: 0 };
  if (modo === 'elegir' && elegida) {
    const x = solas.find((y) => y.p.id === elegida);
    if (x) return { reparto: x.rep, opciones, elegida };
  }
  if (modo === 'una' || modo === 'elegir') { const m = mejorSola(); return { reparto: m ? m.rep : [], opciones, elegida: m ? m.p.id : null }; }
  // auto: las no exclusivas se combinan entre sí; cada exclusiva compite sola
  const combinado = calcularPromos(unidades, activas.filter((p) => !p.exclusiva));
  let mejor = combinado;
  for (const x of solas) if (x.p.exclusiva && suma(x.rep) > suma(mejor) + 0.004) mejor = x.rep;
  return { reparto: mejor, opciones, elegida: null };
}

// ------------------------------------------------------------------ base de datos

const lista = (v: unknown): number[] => {
  try { const a = JSON.parse(String(v ?? '[]')); return Array.isArray(a) ? a.map(Number).filter((x) => Number.isFinite(x)) : []; } catch { return []; }
};
const csv = (v: unknown): string[] => String(v ?? '').split(',').map((x) => x.trim()).filter((x) => x !== '');

export function filaAPromo(f: Record<string, unknown>): Promo {
  return {
    id: Number(f['id']), nombre: String(f['nombre']), tipo: (TIPOS_PROMO as string[]).includes(String(f['tipo'])) ? (f['tipo'] as TipoPromo) : 'nxm', n: Number(f['n']), m: Number(f['m']), pct: Number(f['pct']),
    valor: Number(f['valor'] ?? 0), minimo: Number(f['minimo'] ?? 0), modo: String(f['modo'] ?? ''),
    productos: lista(f['productos']), categorias: lista(f['categorias']), conjuntos: lista(f['conjuntos']), restr: {}, modificadores: leerMods(f['modificadores']), dias: csv(f['dias']).map(Number).filter((x) => x >= 0 && x <= 6),
    hora_ini: f['hora_ini'] ? String(f['hora_ini']) : null, hora_fin: f['hora_fin'] ? String(f['hora_fin']) : null,
    sucursales: lista(f['sucursales']), modalidades: csv(f['modalidades']), prioridad: Number(f['prioridad']), activa: Number(f['activa']) === 1, exclusiva: Number(f['exclusiva'] ?? 0) === 1,
  };
}

/** Configuración de promociones del negocio: encendidas (apagadas por defecto) y modo cuando varias aplican (por defecto, automático). */
export async function promosCfg(c: Cx): Promise<{ activo: boolean; modo: ModoPromos }> {
  const f = (await c.filas("SELECT valor FROM ajustes WHERE negocio_id = ? AND clave = 'promos_cfg'", [c.nid]))[0];
  if (!f) return { activo: false, modo: 'auto' };
  try { const o = JSON.parse(String(f['valor'])); return { activo: o?.activo === true, modo: o?.modo === 'una' || o?.modo === 'elegir' ? o.modo : 'auto' }; } catch { return { activo: false, modo: 'auto' }; }
}

/** ¿El negocio tiene las promociones encendidas? (apagadas por defecto) */
export async function promosEncendidas(c: Cx): Promise<boolean> {
  const f = (await c.filas("SELECT valor FROM ajustes WHERE negocio_id = ? AND clave = 'promos_cfg'", [c.nid]))[0];
  if (!f) return false;
  try { return JSON.parse(String(f['valor']))?.activo === true; } catch { return false; }
}

/** Promociones que valen para este pedido: encendidas, activas, de esta sucursal y tipo de pedido, y dentro de su día y horario. `cuando` = 'AAAA-MM-DD HH:MM:SS'. */
export async function promosVigentes(c: Cx, sucursal: number, modalidad: string, cuando: string): Promise<Promo[]> {
  if (!(await promosEncendidas(c))) return [];
  const fs = await c.filas('SELECT * FROM promociones WHERE negocio_id = ? AND activa = 1', [c.nid]);
  const [fecha, hora] = [cuando.slice(0, 10), cuando.slice(11, 16)];
  const dia = new Date(Number(fecha.slice(0, 4)), Number(fecha.slice(5, 7)) - 1, Number(fecha.slice(8, 10))).getDay();
  let promos = fs.map(filaAPromo);
  // Ajustes de esta sucursal: pausada ahí, o con su propio descuento
  const propios = new Map((await c.filas('SELECT promo_id, activa, pct, n, m, valor FROM promo_sucursales WHERE sucursal_id = ?', [sucursal])).map((f) => [Number(f['promo_id']), f]));
  promos = promos.filter((p) => propios.get(p.id)?.['activa'] !== 0 && propios.get(p.id)?.['activa'] !== false).map((p) => {
    const o = propios.get(p.id); if (!o) return p;
    return { ...p, pct: o['pct'] === null ? p.pct : Number(o['pct']), n: o['n'] === null ? p.n : Number(o['n']), m: o['m'] === null ? p.m : Number(o['m']), valor: o['valor'] === null || o['valor'] === undefined ? p.valor : Number(o['valor']) };
  });
  // Un platillo propio de la promoción limitado a ciertos modificadores no entra completo: solo cuenta cuando el renglón lleva alguno de ellos
  for (const p of promos) {
    const lim = p.modificadores ?? {};
    p.productos = p.productos.filter((x) => !(lim[x] ?? []).length);
    for (const [pid, l] of Object.entries(lim)) p.restr[Number(pid)] = [...new Set([...(p.restr[Number(pid)] ?? []), ...l])];
  }
  // Se suma lo de cada conjunto (en esta sucursal) a los platillos y categorías de la promoción
  const usados = [...new Set(promos.flatMap((p) => p.conjuntos))];
  if (usados.length) {
    const porId = new Map((await leerConjuntos(c, usados)).map((k) => [k.id, k]));
    for (const p of promos) {
      for (const id of p.conjuntos) {
        const k = porId.get(id); if (!k) continue;
        const cont = contenidoEn(k, sucursal);
        // un platillo limitado a ciertos modificadores no entra completo: solo cuenta cuando el renglón lleva alguno de ellos
        const libres = cont.productos.filter((x) => !(cont.modificadores[x] ?? []).length);
        p.productos = [...new Set([...p.productos, ...libres])]; p.categorias = [...new Set([...p.categorias, ...cont.categorias])];
        for (const [pid, lista] of Object.entries(cont.modificadores)) p.restr[Number(pid)] = [...new Set([...(p.restr[Number(pid)] ?? []), ...lista])];
      }
    }
  }
  return promos.filter((p) => {
    if (p.sucursales.length && !p.sucursales.includes(sucursal)) return false;
    if (p.modalidades.length && !p.modalidades.includes(modalidad)) return false;
    if (p.dias.length && !p.dias.includes(dia)) return false;
    if (p.hora_ini && p.hora_fin) {
      // Horario que cruza la medianoche (ej. 22:00–02:00) también vale
      const dentro = p.hora_ini <= p.hora_fin ? hora >= p.hora_ini && hora <= p.hora_fin : hora >= p.hora_ini || hora <= p.hora_fin;
      if (!dentro) return false;
    }
    return true;
  });
}

/**
 * Recalcula las promociones de un pedido: reescribe el descuento de cada renglón y el detalle (orden_promos). Devuelve el ahorro total.
 * Se llama desde recalcularTotal, así que cualquier cambio del pedido (agregar, quitar, cantidad) las ajusta solo.
 */
export async function aplicarPromos(c: Cx, ordenId: number): Promise<number> {
  const o = (await c.filas('SELECT sucursal_id, modalidad, creado_en, promo_elegida FROM ordenes WHERE id = ? AND negocio_id = ?', [ordenId, c.nid]))[0];
  if (!o) return 0;
  const promos = await promosVigentes(c, Number(o['sucursal_id']), String(o['modalidad']), String(o['creado_en'] instanceof Date ? isoLocal(o['creado_en']) : o['creado_en']));
  const items = await c.filas(
    `SELECT i.id, i.producto_id, i.cantidad, i.precio_unitario, i.extras_precio, i.desc_promo, p.categoria_id
       FROM orden_items i LEFT JOIN productos p ON p.id = i.producto_id WHERE i.orden_id = ? AND i.combo_grupo IS NULL`, [ordenId]);   // lo que va dentro de un combo no entra a promociones
  const extrasDe = new Map<number, number[]>();
  if (items.length) for (const f of await c.filas(`SELECT item_id, extra_id FROM orden_item_extras WHERE extra_id IS NOT NULL AND item_id IN (${items.map(() => '?').join(',')})`, items.map((i) => Number(i['id'])))) {
    const k = Number(f['item_id']); extrasDe.set(k, [...(extrasDe.get(k) ?? []), Number(f['extra_id'])]);
  }
  const unidades: Unidad[] = [];
  for (const i of items) {
    for (let k = 0; k < Number(i['cantidad']); k++) {
      unidades.push({ extras: extrasDe.get(Number(i['id'])) ?? [], item_id: Number(i['id']), producto_id: i['producto_id'] === null ? null : Number(i['producto_id']), categoria_id: i['categoria_id'] === null ? null : Number(i['categoria_id']), precio: Number(i['precio_unitario']) + Number(i['extras_precio']) });
    }
  }
  const cfg = await promosCfg(c);
  const reparto = promos.length ? calcularPromosModo(unidades, promos, cfg.modo, o['promo_elegida'] === null || o['promo_elegida'] === undefined ? null : Number(o['promo_elegida'])).reparto : [];
  const porItem = new Map<number, number>();
  for (const r of reparto) porItem.set(r.item_id, redondear((porItem.get(r.item_id) ?? 0) + r.ahorro));
  for (const i of items) {
    const nuevo = porItem.get(Number(i['id'])) ?? 0;
    if (Math.abs(nuevo - Number(i['desc_promo'])) > 0.004) await c.ejecutar('UPDATE orden_items SET desc_promo = ? WHERE id = ?', [nuevo.toFixed(2), i['id']]);
  }
  await c.ejecutar('DELETE FROM orden_promos WHERE orden_id = ?', [ordenId]);
  // Un renglón con la misma promoción varias veces se anota una sola vez (con la suma)
  const agrup = new Map<string, Reparto>();
  for (const r of reparto) { const k = `${r.item_id}:${r.promo_id}`; const x = agrup.get(k); if (x) x.ahorro = redondear(x.ahorro + r.ahorro); else agrup.set(k, { ...r }); }
  for (const r of agrup.values()) await c.ejecutar('INSERT INTO orden_promos (orden_id, item_id, promo_id, nombre, ahorro) VALUES (?,?,?,?,?)', [ordenId, r.item_id, r.promo_id, r.nombre, r.ahorro.toFixed(2)]);
  const total = redondear([...porItem.values()].reduce((s, v) => s + v, 0));
  await c.ejecutar('UPDATE ordenes SET desc_promo = ? WHERE id = ?', [total.toFixed(2), ordenId]);
  return total;
}

const dos = (v: number): string => String(v).padStart(2, '0');
const isoLocal = (d: Date): string => `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())} ${dos(d.getHours())}:${dos(d.getMinutes())}:${dos(d.getSeconds())}`;

/** Cotiza un carrito que todavía no es pedido (para mostrar el ahorro mientras se arma). */
export async function cotizarPromos(c: Cx, modalidad: string, lineas: { productoId: number; cantidad: number; precio: number; extras?: number[] }[], elegida?: number | null): Promise<{ ahorro: number; promos: { nombre: string; ahorro: number }[]; modo: ModoPromos; opciones: OpcionPromo[]; elegida: number | null }> {
  const ahora = (await c.filas('SELECT NOW() AS f'))[0]?.['f'];
  const cuando = String(ahora instanceof Date ? isoLocal(ahora) : ahora);
  const promos = await promosVigentes(c, c.sid, modalidad, cuando);
  const modo = (await promosCfg(c)).modo;
  if (!promos.length || !lineas.length) return { ahorro: 0, promos: [], modo, opciones: [], elegida: null };
  const ids = [...new Set(lineas.map((l) => l.productoId))];
  const cats = new Map<number, number>();
  for (const f of await c.filas(`SELECT id, categoria_id FROM productos WHERE negocio_id = ? AND id IN (${ids.map(() => '?').join(',')})`, [c.nid, ...ids])) cats.set(Number(f['id']), Number(f['categoria_id']));
  const unidades: Unidad[] = [];
  lineas.forEach((l, idx) => { for (let k = 0; k < l.cantidad; k++) unidades.push({ extras: l.extras ?? [], item_id: idx, producto_id: l.productoId, categoria_id: cats.get(l.productoId) ?? null, precio: l.precio }); });
  const r = calcularPromosModo(unidades, promos, modo, elegida);
  const por = new Map<string, number>();
  for (const x of r.reparto) por.set(x.nombre, redondear((por.get(x.nombre) ?? 0) + x.ahorro));
  const lst = [...por.entries()].map(([nombre, ahorro]) => ({ nombre, ahorro }));
  return { ahorro: redondear(lst.reduce((s, x) => s + x.ahorro, 0)), promos: lst, modo, opciones: modo === 'elegir' ? r.opciones : [], elegida: r.elegida };
}

/** Lee la promoción elegida que manda el carrito: ausente = la mejor (null), 0 = ninguna, número = esa promoción. */
export const leerEleccionPromo = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Math.trunc(Number(v)); return Number.isFinite(n) && n >= 0 ? n : null;
};

/** Cambia la promoción elegida de un pedido ya levantado (modo «elige el personal») y recalcula su total. Devuelve las opciones vigentes. */
export async function opcionesDeOrden(c: Cx, ordenId: number): Promise<{ modo: ModoPromos; elegida: number | null; opciones: OpcionPromo[] }> {
  const o = (await c.filas('SELECT sucursal_id, modalidad, creado_en, promo_elegida FROM ordenes WHERE id = ? AND negocio_id = ?', [ordenId, c.nid]))[0];
  const cfg = await promosCfg(c);
  if (!o || !cfg.activo || cfg.modo !== 'elegir') return { modo: cfg.modo, elegida: null, opciones: [] };
  const promos = await promosVigentes(c, Number(o['sucursal_id']), String(o['modalidad']), String(o['creado_en'] instanceof Date ? isoLocal(o['creado_en']) : o['creado_en']));
  const items = await c.filas(`SELECT i.id, i.producto_id, i.cantidad, i.precio_unitario, i.extras_precio, p.categoria_id FROM orden_items i LEFT JOIN productos p ON p.id = i.producto_id WHERE i.orden_id = ? AND i.combo_grupo IS NULL`, [ordenId]);
  const extrasDe = new Map<number, number[]>();
  if (items.length) for (const f of await c.filas(`SELECT item_id, extra_id FROM orden_item_extras WHERE extra_id IS NOT NULL AND item_id IN (${items.map(() => '?').join(',')})`, items.map((i) => Number(i['id'])))) {
    const k = Number(f['item_id']); extrasDe.set(k, [...(extrasDe.get(k) ?? []), Number(f['extra_id'])]);
  }
  const unidades: Unidad[] = [];
  for (const i of items) for (let k = 0; k < Number(i['cantidad']); k++) unidades.push({ extras: extrasDe.get(Number(i['id'])) ?? [], item_id: Number(i['id']), producto_id: i['producto_id'] === null ? null : Number(i['producto_id']), categoria_id: i['categoria_id'] === null ? null : Number(i['categoria_id']), precio: Number(i['precio_unitario']) + Number(i['extras_precio']) });
  const r = calcularPromosModo(unidades, promos, 'elegir', o['promo_elegida'] === null ? null : Number(o['promo_elegida']));
  return { modo: 'elegir', elegida: r.elegida, opciones: r.opciones };
}
