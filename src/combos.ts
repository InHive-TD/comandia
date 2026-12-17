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
import { CARTA_AGOTADO, cartaUnir } from './carta.js';

export interface ComboOpcion { producto_id: number; extra: number; extras: number[] }
export interface ComboEspacio { id: number; nombre: string; cantidad: number; opciones: ComboOpcion[]; conjuntos: number[] }
export interface ComboSuc { sucursal_id: number; precio: number | null; activo: boolean; agotado: boolean }
export interface Combo {
  id: number; nombre: string; descripcion: string; precio: number; dias: number[]; hora_ini: string | null; hora_fin: string | null;
  modalidades: string[]; activo: boolean; foto: string | null; auto: boolean; espacios: ComboEspacio[]; sucursales: ComboSuc[];
  /** Solo en combosVigentes: agotado hoy en la sucursal (directo, o porque a un espacio se le acabaron todas sus opciones) y por qué. */
  agotado?: boolean; motivo?: string;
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
  const opc = esp.length ? await c.filas(`SELECT espacio_id, producto_id, extra, extras FROM combo_opciones WHERE espacio_id IN (${esp.map(() => '?').join(',')}) ORDER BY id`, esp.map((e) => Number(e['id']))) : [];
  const suc = await c.filas(`SELECT combo_id, sucursal_id, precio, activo, (agotado_fecha = CURDATE()) AS agotado_hoy FROM combo_sucursales WHERE combo_id IN (${marcas})`, ids);
  return base.map((b) => ({
    id: Number(b['id']), nombre: String(b['nombre']), descripcion: b['descripcion'] === null ? '' : String(b['descripcion']), precio: redondear(Number(b['precio'])),
    dias: String(b['dias'] ?? '').split(',').filter((x) => x !== '').map(Number),
    hora_ini: b['hora_ini'] === null ? null : String(b['hora_ini']), hora_fin: b['hora_fin'] === null ? null : String(b['hora_fin']),
    modalidades: String(b['modalidades'] ?? '').split(',').filter((x) => x !== ''), activo: Number(b['activo']) === 1,
    foto: b['foto'] === null || b['foto'] === undefined ? null : String(b['foto']), auto: Number(b['auto']) === 1,
    espacios: esp.filter((e) => Number(e['combo_id']) === Number(b['id'])).map((e) => ({
      id: Number(e['id']), nombre: String(e['nombre']), cantidad: Number(e['cantidad']), conjuntos: listaIds(e['conjuntos']),
      opciones: opc.filter((o) => Number(o['espacio_id']) === Number(e['id'])).map((o) => ({ producto_id: Number(o['producto_id']), extra: redondear(Number(o['extra'])), extras: listaIds(o['extras']) })),
    })),
    sucursales: suc.filter((s) => Number(s['combo_id']) === Number(b['id'])).map((s) => ({ sucursal_id: Number(s['sucursal_id']), precio: s['precio'] === null ? null : redondear(Number(s['precio'])), activo: Number(s['activo']) === 1, agotado: Number(s['agotado_hoy']) === 1 })),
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
  return marcarAgotados(c, await resolverConjuntos(c, vigentes, sucursal), sucursal);
}

/**
 * Agotado hoy en la sucursal: lo marcaron directamente, o a un espacio se le acabaron TODAS sus opciones
 * (si todavía queda otra opción por elegir, el combo sigue a la venta y la agotada sale deshabilitada).
 */
async function marcarAgotados(c: Cx, combos: Combo[], sucursal: number): Promise<Combo[]> {
  if (!combos.length) return combos;
  const agot = new Map((await c.filas(`SELECT p.id, p.nombre FROM productos p${cartaUnir(sucursal)} WHERE p.negocio_id = ? AND ${CARTA_AGOTADO}`, [c.nid])).map((f) => [Number(f['id']), String(f['nombre'])]));
  return combos.map((k) => {
    if (k.sucursales.find((x) => x.sucursal_id === sucursal)?.agotado) return { ...k, agotado: true, motivo: 'Agotado directamente' };
    for (const e of k.espacios) {
      if (!e.opciones.length || !e.opciones.every((o) => agot.has(o.producto_id))) continue;
      return { ...k, agotado: true, motivo: 'Falta: ' + e.opciones.map((o) => agot.get(o.producto_id)).join(', ') };
    }
    return { ...k, agotado: false };
  });
}

/**
 * A las opciones de cada espacio se suman los platillos de sus conjuntos (con la lista que ese conjunto tenga en esta sucursal; las categorías
 * se abren en sus platillos). Lo que ya estaba elegido a mano conserva su cargo extra; lo que viene del conjunto no lleva cargo.
 */
async function resolverConjuntos(c: Cx, combos: Combo[], sucursal: number): Promise<Combo[]> {
  const usados = [...new Set(combos.flatMap((k) => k.espacios.flatMap((e) => e.conjuntos)))];
  if (!usados.length) return combos;
  const porId = new Map((await leerConjuntos(c, usados)).map((k) => [k.id, k]));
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
          if (opciones.some((o) => o.producto_id === pid)) continue;
          opciones.push({ producto_id: pid, extra: 0, extras: [] });
        }
      }
      return { ...e, opciones };
    }),
  }));
}


const NOMBRES_MODALIDAD: Record<string, string> = { aqui: 'para comer aquí', llevar: 'para llevar', recoger: 'para recoger', domicilio: 'a domicilio' };
const NOMBRES_DIA = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];

/** Para el editor: dónde se vende AHORA el combo y, si no, por qué (interruptor, pausa, horario, día, sucursales). */
export function estadoCombo(k: Combo, encendidos: boolean, cuando: string, sucursales: { id: number; nombre: string }[]): { vende: string[]; motivos: string[]; nota: string } {
  const motivos: string[] = [];
  if (!encendidos) motivos.push('los combos están apagados (Ofertas → Ajustes)');
  if (!k.activo) motivos.push('el combo está en pausa');
  const [fecha, hora] = [cuando.slice(0, 10), cuando.slice(11, 16)];
  const dia = new Date(Number(fecha.slice(0, 4)), Number(fecha.slice(5, 7)) - 1, Number(fecha.slice(8, 10))).getDay();
  if (k.dias.length && !k.dias.includes(dia)) motivos.push(`hoy (${NOMBRES_DIA[dia]}) no es día del combo`);
  if (k.hora_ini && k.hora_fin) {
    const dentro = k.hora_ini <= k.hora_fin ? hora >= k.hora_ini && hora <= k.hora_fin : hora >= k.hora_ini || hora <= k.hora_fin;
    if (!dentro) motivos.push(`ahora (${hora}) está fuera de su horario (${k.hora_ini}–${k.hora_fin})`);
  }
  const asignadas = sucursales.filter((s) => k.sucursales.some((x) => x.sucursal_id === s.id));
  if (!asignadas.length) motivos.push('no tiene sucursales marcadas');
  const activas = asignadas.filter((s) => k.sucursales.find((x) => x.sucursal_id === s.id)?.activo);
  if (asignadas.length && !activas.length) motivos.push('está pausado en todas sus sucursales');
  const nota = k.modalidades.length ? `Solo ${k.modalidades.map((m) => NOMBRES_MODALIDAD[m] ?? m).join(', ')}.` : '';
  return { vende: motivos.length ? [] : activas.map((s) => s.nombre), motivos, nota };
}
