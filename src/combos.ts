/**
 * Combos (opcional, apagado por defecto): un precio fijo con espacios a elegir («3 tacos de pastor o suadero + 1 refresco»).
 * El administrador los crea, les pone un precio base y los asigna a sucursales; cada sucursal puede tener su propio precio.
 *
 * Datos: combos → combo_espacios (cuántas piezas se eligen) → combo_opciones (qué platillos pueden elegirse, con cargo extra opcional);
 * combo_sucursales dice dónde se vende (fila = asignado) con precio propio opcional y un interruptor por sucursal.
 */
import type { Cx } from './ordenes.js';
import { redondear } from './ordenes.js';
import { contenidoEn, leerConjuntos, listaIds } from './conjuntos.js';

export interface ComboOpcion { producto_id: number; extra: number }
export interface ComboEspacio { id: number; nombre: string; cantidad: number; opciones: ComboOpcion[]; conjuntos: number[] }
export interface ComboSuc { sucursal_id: number; precio: number | null; activo: boolean }
export interface Combo {
  id: number; nombre: string; descripcion: string; precio: number; dias: number[]; hora_ini: string | null; hora_fin: string | null;
  modalidades: string[]; activo: boolean; espacios: ComboEspacio[]; sucursales: ComboSuc[];
}

export async function combosEncendidos(c: Cx): Promise<boolean> {
  const f = (await c.filas("SELECT valor FROM ajustes WHERE negocio_id = ? AND clave = 'combos_cfg'", [c.nid]))[0];
  if (!f) return false;
  try { return JSON.parse(String(f['valor']))?.activo === true; } catch { return false; }
}

/** Todos los combos del negocio con sus espacios, opciones y sucursales (para el panel y para armar la carta). */
export async function leerCombos(c: Cx, soloId?: number): Promise<Combo[]> {
  const base = await c.filas(`SELECT * FROM combos WHERE negocio_id = ?${soloId ? ' AND id = ?' : ''} ORDER BY activo DESC, id DESC`, soloId ? [c.nid, soloId] : [c.nid]);
  if (base.length === 0) return [];
  const ids = base.map((b) => Number(b['id']));
  const marcas = ids.map(() => '?').join(',');
  const esp = await c.filas(`SELECT id, combo_id, nombre, cantidad, conjuntos FROM combo_espacios WHERE combo_id IN (${marcas}) ORDER BY orden, id`, ids);
  const opc = esp.length ? await c.filas(`SELECT espacio_id, producto_id, extra FROM combo_opciones WHERE espacio_id IN (${esp.map(() => '?').join(',')}) ORDER BY id`, esp.map((e) => Number(e['id']))) : [];
  const suc = await c.filas(`SELECT combo_id, sucursal_id, precio, activo FROM combo_sucursales WHERE combo_id IN (${marcas})`, ids);
  return base.map((b) => ({
    id: Number(b['id']), nombre: String(b['nombre']), descripcion: b['descripcion'] === null ? '' : String(b['descripcion']), precio: redondear(Number(b['precio'])),
    dias: String(b['dias'] ?? '').split(',').filter((x) => x !== '').map(Number),
    hora_ini: b['hora_ini'] === null ? null : String(b['hora_ini']), hora_fin: b['hora_fin'] === null ? null : String(b['hora_fin']),
    modalidades: String(b['modalidades'] ?? '').split(',').filter((x) => x !== ''), activo: Number(b['activo']) === 1,
    espacios: esp.filter((e) => Number(e['combo_id']) === Number(b['id'])).map((e) => ({
      id: Number(e['id']), nombre: String(e['nombre']), cantidad: Number(e['cantidad']), conjuntos: listaIds(e['conjuntos']),
      opciones: opc.filter((o) => Number(o['espacio_id']) === Number(e['id'])).map((o) => ({ producto_id: Number(o['producto_id']), extra: redondear(Number(o['extra'])) })),
    })),
    sucursales: suc.filter((s) => Number(s['combo_id']) === Number(b['id'])).map((s) => ({ sucursal_id: Number(s['sucursal_id']), precio: s['precio'] === null ? null : redondear(Number(s['precio'])), activo: Number(s['activo']) === 1 })),
  }));
}

/** Precio del combo en una sucursal: el suyo si lo tiene; si no, el precio base. */
export const precioEnSucursal = (combo: Combo, sucursal: number): number => combo.sucursales.find((s) => s.sucursal_id === sucursal)?.precio ?? combo.precio;

/**
 * Combos que se pueden vender ahora en esta sucursal y tipo de pedido: encendidos, activos, asignados y activos ahí,
 * y dentro de su día y horario. `cuando` = 'AAAA-MM-DD HH:MM:SS'.
 */
export async function combosVigentes(c: Cx, sucursal: number, modalidad: string, cuando: string): Promise<Combo[]> {
  if (!(await combosEncendidos(c))) return [];
  const [fecha, hora] = [cuando.slice(0, 10), cuando.slice(11, 16)];
  const dia = new Date(Number(fecha.slice(0, 4)), Number(fecha.slice(5, 7)) - 1, Number(fecha.slice(8, 10))).getDay();
  const vigentes = (await leerCombos(c)).filter((k) => {
    if (!k.activo) return false;
    const s = k.sucursales.find((x) => x.sucursal_id === sucursal);
    if (!s || !s.activo) return false;
    if (modalidad !== '' && k.modalidades.length && !k.modalidades.includes(modalidad)) return false;   // '' = no filtrar por tipo de pedido (para el menú)
    if (k.dias.length && !k.dias.includes(dia)) return false;
    if (k.hora_ini && k.hora_fin) {
      const dentro = k.hora_ini <= k.hora_fin ? hora >= k.hora_ini && hora <= k.hora_fin : hora >= k.hora_ini || hora <= k.hora_fin;
      if (!dentro) return false;
    }
    return true;
  });
  return resolverConjuntos(c, vigentes, sucursal);
}

/**
 * A las opciones de cada espacio se suman los platillos de sus conjuntos (con la lista que ese conjunto tenga en esta sucursal; las categorías
 * se abren en sus platillos). Lo que ya estaba elegido a mano conserva su cargo extra; lo que viene del conjunto no lleva cargo.
 * Los platillos que exigen elegir opciones no pueden ir en un combo y se omiten.
 */
async function resolverConjuntos(c: Cx, combos: Combo[], sucursal: number): Promise<Combo[]> {
  const usados = [...new Set(combos.flatMap((k) => k.espacios.flatMap((e) => e.conjuntos)))];
  if (!usados.length) return combos;
  const porId = new Map((await leerConjuntos(c, usados)).map((k) => [k.id, k]));
  const conObl = new Set((await c.filas('SELECT id FROM productos WHERE negocio_id = ? AND opciones_obligatorias = 1', [c.nid])).map((f) => Number(f['id'])));
  const deCategoria = new Map<number, number[]>();
  const cats = [...new Set([...porId.values()].flatMap((k) => contenidoEn(k, sucursal).categorias))];
  if (cats.length) for (const f of await c.filas(`SELECT id, categoria_id FROM productos WHERE negocio_id = ? AND categoria_id IN (${cats.map(() => '?').join(',')}) ORDER BY id`, [c.nid, ...cats])) {
    const k = Number(f['categoria_id']); deCategoria.set(k, [...(deCategoria.get(k) ?? []), Number(f['id'])]);
  }
  return combos.map((k) => ({
    ...k,
    espacios: k.espacios.map((e) => {
      const opciones = [...e.opciones];
      for (const id of e.conjuntos) {
        const cj = porId.get(id); if (!cj) continue;
        const cont = contenidoEn(cj, sucursal);
        for (const pid of [...cont.productos, ...cont.categorias.flatMap((ct) => deCategoria.get(ct) ?? [])]) {
          if (conObl.has(pid) || opciones.some((o) => o.producto_id === pid)) continue;
          opciones.push({ producto_id: pid, extra: 0 });
        }
      }
      return { ...e, opciones };
    }),
  }));
}

