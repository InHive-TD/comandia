/**
 * «Faltantes» de una importación: cosas que la planilla nombra y todavía no existen en el sistema (un modificador, una
 * parrilla…). La validación las junta (sin repetir) y desde la pantalla se pueden crear ahí mismo.
 *
 * REGISTRO: cada tipo declara aquí sus campos y cómo se crea. La ventana de confirmación se arma sola con esa
 * declaración; si más adelante un tipo pide otro campo obligatorio, se agrega una línea en `campos` y se usa la misma
 * validación que el formulario normal (no hay una versión aparte).
 */
import { ejecutar, fila } from './db.js';
import { fallo } from './errores.js';
import { largo } from './util.js';
import { grupoUsable, leerCodigo, leerGrupo, leerNombre, leerNombreGrupo, leerPrecio, listarGruposExtras } from './rutas/admin/extras.js';

export type TipoFaltante = 'modificador' | 'parrilla';

export interface CampoFaltante {
  clave: string; etiqueta: string; obligatorio: boolean;
  tipo: 'texto' | 'precio' | 'catalogo';
  ayuda?: string;
  opciones?: string[];          // catálogo: lo que ya existe
  crearOpcion?: string;         // catálogo: texto de «＋ Agregar…»
  alta?: string;                // catálogo: tipo de registro cuyo formulario completo se abre al elegir «＋ Agregar…» (ver ALTAS en comun.js)
  porDefecto?: string;
}
export interface DefFaltante { tipo: TipoFaltante; etiqueta: string; plural: string; puede: boolean; porque?: string; campos: CampoFaltante[] }
export interface Faltante { tipo: TipoFaltante; nombre: string; filas: number; parecido?: string; seccion?: string }
export interface Ctx { nid: number; alcance: number | null }

/** Distancia de edición (para avisar «¿quisiste decir…?»). */
function distancia(a: string, b: string): number {
  const m = a.length, n = b.length; if (Math.abs(m - n) > 2) return 9;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) { const cur = [i]; for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; }
  return prev[n]!;
}
export function parecidoA(nombre: string, existentes: string[], norm: (s: string) => string): string | undefined {
  const x = norm(nombre); if (x.length < 4) return undefined;
  let mejor: string | undefined, d = 3;
  for (const e of existentes) { const k = distancia(x, norm(e)); if (k < d && k > 0) { d = k; mejor = e; } }
  return mejor;
}

export async function definiciones(ctx: Ctx): Promise<Record<TipoFaltante, DefFaltante>> {
  const grupos = (await listarGruposExtras(ctx.nid, ctx.alcance)).map((g) => g.nombre);
  return {
    modificador: {
      tipo: 'modificador', etiqueta: 'modificador', plural: 'modificadores', puede: true,
      campos: [
        { clave: 'nombre', etiqueta: 'Nombre', obligatorio: true, tipo: 'texto' },
        { clave: 'grupo', etiqueta: 'Tipo', obligatorio: true, tipo: 'catalogo', opciones: grupos, crearOpcion: '＋ Agregar tipo…', alta: 'tipo_modificador', ayuda: 'La sección donde aparece: Con, Sin, Quitar…' },
        { clave: 'precio', etiqueta: 'Cobro extra', obligatorio: true, tipo: 'precio', porDefecto: '0', ayuda: '0 = sin costo. Lo demás se completa después en Modificadores.' },
      ],
    },
    parrilla: {
      tipo: 'parrilla', etiqueta: 'parrilla', plural: 'parrillas', puede: ctx.alcance === null,
      porque: ctx.alcance === null ? undefined : 'Solo el administrador de la empresa puede crear parrillas.',
      campos: [{ clave: 'nombre', etiqueta: 'Nombre', obligatorio: true, tipo: 'texto', ayuda: 'Qué ve y cómo se avisa se configura después en Parrillas.' }],
    },
  };
}

/** Crea una cosa faltante con las mismas reglas del formulario normal. Devuelve el id. */
async function crearUna(ctx: Ctx, tipo: TipoFaltante, d: Record<string, unknown>): Promise<number> {
  const { nid, alcance } = ctx;
  if (tipo === 'modificador') {
    const nombre = leerNombre(d);
    const precio = leerPrecio(d);
    const grupo = leerGrupo(d);
    if (d['grupo_nuevo'] === true && grupo !== null) {
      const g = leerNombreGrupo(grupo);
      await listarGruposExtras(nid);
      const sig = await fila('SELECT COALESCE(MAX(orden), 0) + 1 AS n FROM extra_grupos WHERE negocio_id = ?', [nid]);
      await ejecutar('INSERT IGNORE INTO extra_grupos (negocio_id, nombre, orden, sucursal_id) VALUES (?, ?, ?, ?)', [nid, g, Number(sig?.['n']), alcance]);
    }
    await grupoUsable(nid, alcance, grupo);
    if (await fila('SELECT id FROM extras WHERE negocio_id = ? AND LOWER(nombre) = LOWER(?)', [nid, nombre])) throw fallo(`Ya existe un modificador llamado «${nombre}».`);
    const sig = await fila('SELECT COALESCE(MAX(orden), 0) + 1 AS n FROM extras WHERE negocio_id = ?', [nid]);
    const r = await ejecutar('INSERT INTO extras (negocio_id, sucursal_id, nombre, precio, orden, codigo, grupo) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [nid, alcance, nombre, precio, Number(sig?.['n']), await leerCodigo(nid, d, 0, alcance), grupo]);
    return r.insertId;
  }
  if (alcance !== null) throw fallo('Solo el administrador de la empresa puede crear parrillas.');
  const nombre = String(d['nombre'] ?? '').trim();
  if (nombre === '' || largo(nombre) > 40) throw fallo('El nombre de la parrilla es obligatorio (máximo 40 letras).');
  if (await fila('SELECT id FROM estaciones WHERE negocio_id = ? AND LOWER(nombre) = LOWER(?)', [nid, nombre])) throw fallo(`Ya hay una parrilla llamada «${nombre}».`);
  const sig = await fila('SELECT COALESCE(MAX(orden), 0) + 1 AS n FROM estaciones WHERE negocio_id = ?', [nid]);
  return (await ejecutar('INSERT INTO estaciones (negocio_id, nombre, orden) VALUES (?, ?, ?)', [nid, nombre, Number(sig?.['n'])])).insertId;
}

/** Crea todo lo pedido; si algo no cumple, devuelve el error de esa fila y no crea nada de las siguientes. */
export async function crearFaltantes(ctx: Ctx, items: unknown): Promise<{ creados: number; errores: { indice: number; mensaje: string }[] }> {
  const lista = Array.isArray(items) ? items.slice(0, 100) as Record<string, unknown>[] : [];
  if (!lista.length) throw fallo('No hay nada que crear.');
  const errores: { indice: number; mensaje: string }[] = [];
  let creados = 0;
  for (let i = 0; i < lista.length; i++) {
    const it = lista[i]!;
    const tipo = String(it['tipo']) as TipoFaltante;
    if (tipo !== 'modificador' && tipo !== 'parrilla') { errores.push({ indice: i, mensaje: 'Tipo no reconocido.' }); continue; }
    try { await crearUna(ctx, tipo, (it['datos'] ?? {}) as Record<string, unknown>); creados++; }
    catch (e) { errores.push({ indice: i, mensaje: e instanceof Error ? e.message : 'No se pudo crear.' }); }
  }
  return { creados, errores };
}
