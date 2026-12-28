#!/usr/bin/env node
/**
 * Pone en cada <script src> y <link href> local de public/**\/*.html el «?v=» calculado con el CONTENIDO del archivo.
 * Así el número cambia solo cuando el archivo cambia (y siempre que cambia), y el servidor puede guardar los .js/.css
 * un año sin riesgo de que alguien vea una versión vieja.
 *   node deploy/versionar.mjs            reescribe los .html
 *   node deploy/versionar.mjs --revisar  no escribe; termina con error si algún «?v=» no corresponde al contenido
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const soloRevisar = process.argv.includes('--revisar');
const hash = (ruta) => createHash('sha1').update(readFileSync(ruta)).digest('hex').slice(0, 10);

function htmls(dir) {
  return readdirSync(dir).flatMap((n) => {
    const r = join(dir, n);
    return statSync(r).isDirectory() ? htmls(r) : n.endsWith('.html') ? [r] : [];
  });
}

const ER = /((?:src|href)=")([^"?#:]+\.(?:js|css))(\?v=[^"]*)?(")/g;
let cambiados = 0, desfasados = [], sinArchivo = [];
for (const pagina of htmls(RAIZ)) {
  const original = readFileSync(pagina, 'utf8');
  const nuevo = original.replace(ER, (todo, ini, ruta, _v, fin) => {
    /* La pantalla del cliente usa <base href="/empresa/">: sus rutas (js/…, css/…) cuelgan de la raíz de public/. */
    let archivo = resolve(dirname(pagina), ruta);
    if (!existsSync(archivo)) archivo = resolve(RAIZ, ruta);
    if (!archivo.startsWith(RAIZ) || !existsSync(archivo)) { sinArchivo.push(`${pagina.slice(RAIZ.length + 1)} → ${ruta}`); return todo; }
    return `${ini}${ruta}?v=${hash(archivo)}${fin}`;
  });
  if (nuevo !== original) {
    cambiados++;
    desfasados.push(pagina.slice(RAIZ.length + 1));
    if (!soloRevisar) writeFileSync(pagina, nuevo);
  }
}
if (sinArchivo.length) console.warn('Referencias a archivos que no existen:\n  ' + sinArchivo.join('\n  '));
if (soloRevisar) {
  if (cambiados) { console.error(`Hay ${cambiados} página(s) con «?v=» desactualizado: ${desfasados.join(', ')}.\nEjecuta: npm run versionar`); process.exit(1); }
  console.log('Versiones de .js/.css al día.');
} else console.log(cambiados ? `Actualicé ${cambiados} página(s): ${desfasados.join(', ')}` : 'Todo estaba al día.');
