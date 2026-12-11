/**
 * «Solo fotos»: subir un ZIP de fotos SIN planilla y ligarlas a los platillos que YA existen.
 *   · Encaja exacto: el nombre del archivo es el del platillo (o su código).
 *   · Encaja por parecido: nombre incompleto, con faltas, con «IMG»… (≥ 60 %, y solo si no hay otro casi igual de probable).
 *   · No encaja: no se parece a ningún platillo (queda fuera, no se guarda).
 * Siempre hay vista previa; nada se guarda hasta confirmar. Una foto nueva reemplaza la anterior del platillo.
 */
import { zipSync } from 'fflate';
import { filas, ejecutar } from './db.js';
import { ErrorHttp } from './errores.js';
import { borrarFoto, procesarFoto } from './fotos.js';
import { cargarSharp } from './sharpPerezoso.js';
import { leerZip } from './importacion.js';
import { nombreArchivoDe, parecidoNombre } from './cargaCompleta.js';
import { exigirProductoEditable } from './rutas/admin/productos.js';

export interface Ctx { nid: number; alcance: number | null }
export type TipoFoto = 'exacta' | 'parecida' | 'sin_platillo' | 'no_imagen' | 'repetida';
export interface FilaFoto { archivo: string; tipo: TipoFoto; platillo?: string; platillo_id?: number; confianza?: number; tenia_foto?: boolean; aviso?: string; aplicada?: boolean }
export interface ResultadoFotos { confirmado: boolean; filas: FilaFoto[]; sin_foto: string[]; encajan: number; no_encajan: number; aplicadas: number }
interface Plat { id: number; nombre: string; codigo: string | null; foto: string | null; clave: string }

async function platillos(ctx: Ctx): Promise<Plat[]> {
  // El gerente solo toca los platillos propios de su sucursal; el dueño, todos
  const donde = ctx.alcance === null ? '' : ' AND sucursal_id = ' + Number(ctx.alcance);
  return (await filas(`SELECT id, nombre, codigo, foto FROM productos WHERE negocio_id = ?${donde} ORDER BY id`, [ctx.nid]))
    .map((r) => ({ id: Number(r['id']), nombre: String(r['nombre']), codigo: (r['codigo'] as string | null) ?? null, foto: (r['foto'] as string | null) ?? null, clave: nombreArchivoDe(String(r['nombre'])) }));
}

export async function analizarFotos(ctx: Ctx, zip: Buffer): Promise<{ resultado: ResultadoFotos; bytes: Map<string, Uint8Array> }> {
  const archivos = leerZip(zip);
  if (archivos.size === 0) throw new ErrorHttp(400, 'validacion', 'El ZIP no trae fotos (JPG, PNG o WebP).');
  const plats = await platillos(ctx);
  if (plats.length === 0) throw new ErrorHttp(400, 'validacion', 'Todavía no hay platillos a los que ligar fotos. Primero importa o crea tus platillos.');
  const porClave = new Map<string, Plat[]>();
  for (const p of plats) { const l = porClave.get(p.clave) ?? []; l.push(p); porClave.set(p.clave, l); }
  const porCodigo = new Map<string, Plat>();
  for (const p of plats) if (p.codigo) porCodigo.set(p.codigo.toLowerCase(), p);

  const base = (k: string): string => (k.split('/').pop() ?? k).replace(/\.[^.]+$/, '');
  const filasF: FilaFoto[] = [];
  const bytes = new Map<string, Uint8Array>();
  const usados = new Set<number>();
  const pendientes: string[] = [];

  /* 1) exactas (nombre o código) */
  for (const [k, b] of archivos) {
    try { const m = await (await cargarSharp())(b, { limitInputPixels: 40_000_000 }).metadata(); if (!m.width || !m.height) throw new Error('x'); }
    catch { filasF.push({ archivo: k, tipo: 'no_imagen', aviso: 'No es una imagen válida.' }); continue; }
    bytes.set(k, b);
    const nom = base(k);
    const p = porCodigo.get(nom.toLowerCase()) ?? (porClave.get(nombreArchivoDe(nom)) ?? [])[0];
    const hay = (porClave.get(nombreArchivoDe(nom)) ?? []).length;
    if (p && (porCodigo.has(nom.toLowerCase()) || hay === 1)) {
      if (usados.has(p.id)) { filasF.push({ archivo: k, tipo: 'repetida', platillo: p.nombre, aviso: 'Ya hay otra foto para este platillo en el ZIP.' }); continue; }
      usados.add(p.id);
      filasF.push({ archivo: k, tipo: 'exacta', platillo: p.nombre, platillo_id: p.id, confianza: 100, tenia_foto: !!p.foto });
    } else pendientes.push(k);
  }
  /* 2) por parecido (con los platillos que siguen sin foto asignada) */
  const libres = plats.filter((p) => !usados.has(p.id));
  const pares: { k: string; p: Plat; puntos: number }[] = [];
  for (const k of pendientes) for (const p of libres) pares.push({ k, p, puntos: parecidoNombre(base(k), p.nombre) });
  pares.sort((a, b) => b.puntos - a.puntos);
  const kUsado = new Set<string>(), pUsado = new Set<number>();
  for (const q of pares) {
    if (q.puntos < 0.6 || kUsado.has(q.k) || pUsado.has(q.p.id)) continue;
    const rivales = pares.filter((o) => o.k === q.k && o.p.id !== q.p.id).map((o) => o.puntos);
    if (rivales.some((r) => r > q.puntos - 0.1)) continue;   // ambiguo: no se adivina
    kUsado.add(q.k); pUsado.add(q.p.id); usados.add(q.p.id);
    filasF.push({ archivo: q.k, tipo: 'parecida', platillo: q.p.nombre, platillo_id: q.p.id, confianza: Math.round(q.puntos * 100), tenia_foto: !!q.p.foto });
  }
  for (const k of pendientes) if (!kUsado.has(k)) filasF.push({ archivo: k, tipo: 'sin_platillo', aviso: 'No se parece a ningún platillo que ya exista.' });

  const orden: Record<TipoFoto, number> = { exacta: 0, parecida: 1, repetida: 2, sin_platillo: 3, no_imagen: 4 };
  filasF.sort((a, b) => orden[a.tipo] - orden[b.tipo] || a.archivo.localeCompare(b.archivo));
  const encajan = filasF.filter((f) => f.tipo === 'exacta' || f.tipo === 'parecida').length;
  return {
    bytes,
    resultado: {
      confirmado: false, filas: filasF, encajan, no_encajan: filasF.length - encajan, aplicadas: 0,
      sin_foto: plats.filter((p) => !p.foto && !usados.has(p.id)).map((p) => p.nombre),
    },
  };
}

export async function aplicarFotos(ctx: Ctx, a: { resultado: ResultadoFotos; bytes: Map<string, Uint8Array> }): Promise<ResultadoFotos> {
  let aplicadas = 0;
  for (const f of a.resultado.filas) {
    if ((f.tipo !== 'exacta' && f.tipo !== 'parecida') || !f.platillo_id) continue;
    const b = a.bytes.get(f.archivo); if (!b) continue;
    try {
      await exigirProductoEditable(ctx.nid, ctx.alcance, f.platillo_id);
      const nueva = await procesarFoto(Buffer.from(b), ctx.nid);
      const previo = (await filas('SELECT foto FROM productos WHERE id = ? AND negocio_id = ?', [f.platillo_id, ctx.nid]))[0]?.['foto'] as string | null | undefined;
      await ejecutar('UPDATE productos SET foto = ? WHERE id = ? AND negocio_id = ?', [nueva, f.platillo_id, ctx.nid]);
      if (previo) await borrarFoto(previo, ctx.nid);
      f.aplicada = true; aplicadas++;
    } catch (e) { f.aviso = e instanceof ErrorHttp ? e.message : 'No se pudo guardar esta foto.'; f.aplicada = false; }
  }
  return { ...a.resultado, confirmado: true, aplicadas };
}

/** ZIP con las fotos renombradas como se llama su platillo (las que encajaron); las demás quedan igual. */
export async function zipFotosCorregido(ctx: Ctx, zip: Buffer): Promise<{ zip: Buffer; cambios: number }> {
  const a = await analizarFotos(ctx, zip);
  const salida: Record<string, Uint8Array> = {};
  const usados = new Set<string>();
  let cambios = 0;
  for (const f of a.resultado.filas) {
    const b = a.bytes.get(f.archivo); if (!b) continue;
    const ext = (f.archivo.match(/\.([a-z0-9]+)$/i)?.[1] ?? 'jpg').toLowerCase().replace('jpeg', 'jpg');
    let nombre = (f.tipo === 'exacta' || f.tipo === 'parecida') && f.platillo ? `${nombreArchivoDe(f.platillo)}.${ext}` : f.archivo;
    if (usados.has(nombre)) nombre = nombre.replace(/(\.[^.]+)$/, `-${usados.size}$1`);
    usados.add(nombre); salida[nombre] = b;
    if (nombre !== f.archivo) cambios++;
  }
  return { zip: Buffer.from(zipSync(salida)), cambios };
}
