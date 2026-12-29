/**
 * Pruebas de humo SIN base de datos: arranca la app en memoria (fastify.inject) y revisa lo que no debe romperse nunca.
 *   npm run humo
 * Revisa: páginas estáticas, caché de .js/.css versionados, que las rutas de la API protegidas respondan 401/403/404 (nunca 500)
 * y que todos los .js del cliente tengan sintaxis válida. El flujo completo con datos (pedido → cocina → cobro) se prueba contra
 * staging con deploy/prueba-flujo.mjs (necesita MySQL).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { crearApp } from '../src/app.ts';
import { sucursalDeVista } from '../src/auth.ts';

let fallos = 0;
const ok = (c: boolean, m: string) => { console.log(`${c ? '  ✔' : '  ✘'} ${m}`); if (!c) fallos++; };

console.log('Sintaxis de los .js del cliente');
const dir = new URL('../public/js/', import.meta.url).pathname;
for (const f of readdirSync(dir).filter((n) => n.endsWith('.js'))) {
  try { execFileSync('node', ['--check', join(dir, f)], { stdio: 'pipe' }); } catch { ok(false, `sintaxis ${f}`); }
}
ok(fallos === 0, 'todos los .js son válidos');

console.log('Versiones de .js/.css en los HTML');
try { execFileSync('node', ['deploy/versionar.mjs', '--revisar'], { stdio: 'pipe' }); ok(true, 'al día'); }
catch { ok(false, 'desactualizadas: ejecuta npm run versionar'); }

console.log('Aplicación en memoria');
const app = await crearApp();
const pedir = (url: string) => app.inject({ method: 'GET', url, headers: { 'accept-encoding': 'identity' } });

for (const p of ['/admin/index.html', '/login/index.html', '/pedidos/index.html', '/caja/index.html', '/cocina/index.html']) {
  const r = await pedir(p);
  ok(r.statusCode === 200 && /text\/html/.test(String(r.headers['content-type'])), `${p} responde 200 HTML`);
  ok(r.headers['cache-control'] === 'no-cache', `${p} no se queda en caché`);
}

const html = readFileSync(new URL('../public/admin/index.html', import.meta.url), 'utf8');
const activos = [...html.matchAll(/(?:src|href)="\.\.\/((?:js|css)\/[^"?]+)\?v=([0-9a-f]+)"/g)];
ok(activos.length > 5, `admin referencia ${activos.length} archivos versionados`);
for (const [, ruta, v] of activos.slice(0, 4)) {
  const r = await pedir(`/${ruta}?v=${v}`);
  ok(r.statusCode === 200 && /immutable/.test(String(r.headers['cache-control'])), `/${ruta}?v=… se guarda un año`);
  const sin = await pedir(`/${ruta}`);
  ok(sin.headers['cache-control'] === 'no-cache', `/${ruta} sin versión no se guarda`);
}

for (const u of ['/api/', '/api/inexistente']) {
  const r = await pedir(u);
  ok(r.statusCode < 500, `${u} no da error 500 (dio ${r.statusCode})`);
}
const api = await pedir('/api/inexistente');
ok(api.headers['cache-control'] === 'no-store', 'la API nunca se guarda en caché');

// «Ver como»: solo el administrador, y solo con una sucursal activa de la empresa
ok(sucursalDeVista('admin', '2', [1, 2]) === 2, 'vista: el administrador puede ver como una sucursal activa');
ok(sucursalDeVista('admin', '9', [1, 2]) === null, 'vista: una sucursal que no existe se ignora');
ok(sucursalDeVista('admin', '', [1, 2]) === null && sucursalDeVista('admin', undefined, [1, 2]) === null, 'vista: sin sucursal = todas');
ok(sucursalDeVista('gerente', '2', [1, 2]) === null && sucursalDeVista('caja', '1', [1, 2]) === null, 'vista: otros roles no pueden cambiar de vista');
await app.close();
console.log(fallos ? `\n${fallos} fallo(s)` : '\nTodo en orden.');
process.exit(fallos ? 1 : 0);
