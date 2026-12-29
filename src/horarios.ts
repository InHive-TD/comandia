/**
 * Horarios del menú (opcional, apagado por defecto): turnos del día (Desayuno, Comida, Cena…) con nombre, hora de inicio y fin, días,
 * y los platillos y categorías que se sirven en cada uno; cada sucursal puede mover las horas.
 *
 * Reglas: un platillo que no está en ningún turno se vende todo el día. Un platillo que aparece suelto en algún turno solo vale en esos turnos
 * (manda sobre su categoría); si no, vale en los turnos de su categoría. Con el interruptor apagado nada cambia.
 */
import type { Cx } from './ordenes.js';
import { listaIds, leerMods } from './conjuntos.js';

/** Qué se sirve en un turno: platillos sueltos, categorías completas y, por platillo, los modificadores con los que se ofrece (sin entrada = todos). */
export interface MenuTurno { productos: number[]; categorias: number[]; modificadores: Record<number, number[]> }
/** `menu`: lista propia de esa sucursal (sustituye a la del turno solo ahí); null = usa la del turno. */
export interface HorarioSuc { sucursal_id: number; hora_ini: string | null; hora_fin: string | null; menu: MenuTurno | null }
export interface Horario {
  id: number; nombre: string; hora_ini: string; hora_fin: string; dias: number[]; productos: number[]; categorias: number[]; modificadores: Record<number, number[]>; activo: boolean; sucursales: HorarioSuc[];
}
/** Lo que se sirve en el turno en esa sucursal: su lista propia si la tiene; si no, la del turno. */
export const menuEn = (h: Horario, sucursal: number): MenuTurno =>
  h.sucursales.find((s) => s.sucursal_id === sucursal)?.menu ?? { productos: h.productos, categorias: h.categorias, modificadores: h.modificadores };

export async function horariosEncendidos(c: Cx): Promise<boolean> {
  const f = (await c.filas("SELECT valor FROM ajustes WHERE negocio_id = ? AND clave = 'horarios_cfg'", [c.nid]))[0];
  if (!f) return false;
  try { return JSON.parse(String(f['valor']))?.activo === true; } catch { return false; }
}

export async function leerHorarios(c: Cx): Promise<Horario[]> {
  const base = await c.filas('SELECT * FROM menu_horarios WHERE negocio_id = ? ORDER BY orden, hora_ini, id', [c.nid]);
  if (!base.length) return [];
  const ids = base.map((b) => Number(b['id']));
  const suc = await c.filas(`SELECT horario_id, sucursal_id, hora_ini, hora_fin, menu_propio, productos, categorias, modificadores FROM menu_horario_sucursales WHERE horario_id IN (${ids.map(() => '?').join(',')})`, ids);
  return base.map((b) => ({
    id: Number(b['id']), nombre: String(b['nombre']), hora_ini: String(b['hora_ini']), hora_fin: String(b['hora_fin']),
    dias: String(b['dias'] ?? '').split(',').filter((x) => x !== '').map(Number),
    productos: listaIds(b['productos']), categorias: listaIds(b['categorias']), modificadores: leerMods(b['modificadores']), activo: Number(b['activo']) === 1,
    sucursales: suc.filter((s) => Number(s['horario_id']) === Number(b['id'])).map((s) => ({ sucursal_id: Number(s['sucursal_id']), hora_ini: s['hora_ini'] === null ? null : String(s['hora_ini']), hora_fin: s['hora_fin'] === null ? null : String(s['hora_fin']),
      menu: Number(s['menu_propio']) === 1 ? { productos: listaIds(s['productos']), categorias: listaIds(s['categorias']), modificadores: leerMods(s['modificadores']) } : null })),
  }));
}

/** ¿El turno vale ahora en esa sucursal? (día de la semana y hora; si la hora final es menor, cruza la medianoche). */
function vigente(h: Horario, sucursal: number, dia: number, hora: string): boolean {
  const s = h.sucursales.find((x) => x.sucursal_id === sucursal);
  if (!s) return false;
  if (h.dias.length && !h.dias.includes(dia)) return false;
  const ini = s.hora_ini ?? h.hora_ini, fin = s.hora_fin ?? h.hora_fin;
  return ini <= fin ? hora >= ini && hora < fin : hora >= ini || hora < fin;
}

interface Vigencia { fuera: Set<number>; mods: Map<number, Set<number>> }
const cache = new WeakMap<Cx, Map<string, Promise<Vigencia>>>();

/** Qué pasa ahora en la sucursal: platillos que no se sirven y, para los que sí, los modificadores con los que se ofrecen (si el turno los limita). */
async function vigencia(c: Cx, sucursal: number, cuando?: string): Promise<Vigencia> {
  const clave = `${sucursal}|${cuando ?? ''}`;
  const porC = cache.get(c) ?? new Map<string, Promise<Vigencia>>(); cache.set(c, porC);
  const previa = porC.get(clave); if (previa) return previa;
  const calc = (async (): Promise<Vigencia> => {
    const r: Vigencia = { fuera: new Set(), mods: new Map() };
    if (!(await horariosEncendidos(c))) return r;
    const horarios = (await leerHorarios(c)).filter((h) => h.activo && h.sucursales.some((s) => s.sucursal_id === sucursal));
    if (!horarios.length) return r;
    const t = cuando ?? String((await c.filas("SELECT DATE_FORMAT(NOW(), '%Y-%m-%d %H:%i:%s') AS f"))[0]?.['f']);
    const dia = new Date(Number(t.slice(0, 4)), Number(t.slice(5, 7)) - 1, Number(t.slice(8, 10))).getDay();
    const hora = t.slice(11, 16);
    const menus = horarios.map((h) => ({ h, m: menuEn(h, sucursal), ahora: vigente(h, sucursal, dia, hora) }));
    for (const p of await c.filas('SELECT id, categoria_id FROM productos WHERE negocio_id = ?', [c.nid])) {
      const id = Number(p['id']), cat = Number(p['categoria_id']);
      const directos = menus.filter((x) => x.m.productos.includes(id));
      const reglas = directos.length ? directos : menus.filter((x) => x.m.categorias.includes(cat));
      if (!reglas.length) continue;
      const valen = reglas.filter((x) => x.ahora);
      if (!valen.length) { r.fuera.add(id); continue; }
      // modificadores: si algún turno vigente no limita al platillo, vale cualquiera; si todos lo limitan, la unión de sus listas
      if (directos.length && valen.every((x) => (x.m.modificadores[id] ?? []).length > 0)) r.mods.set(id, new Set(valen.flatMap((x) => x.m.modificadores[id] ?? [])));
    }
    return r;
  })();
  porC.set(clave, calc);
  return calc;
}

/** Platillos que NO se sirven en este momento en la sucursal (vacío si los horarios están apagados). */
export async function productosFueraDeHorario(c: Cx, sucursal: number, cuando?: string): Promise<Set<number>> {
  return (await vigencia(c, sucursal, cuando)).fuera;
}

/** Platillos cuyos modificadores están limitados ahora por el turno: platillo → modificadores con los que se ofrece. */
export async function modificadoresDeHorario(c: Cx, sucursal: number, cuando?: string): Promise<Map<number, Set<number>>> {
  return (await vigencia(c, sucursal, cuando)).mods;
}
