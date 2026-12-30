/**
 * Pedido a un proveedor en PDF (Inventario → Resurtir → Enviar → Descargar PDF).
 *   GET /admin/inventario/pedido-pdf?proveedor=ID&sucursal=ID&items=INSUMO:CANTIDAD,INSUMO:CANTIDAD
 * Solo lleva cantidades (los precios los pone el proveedor). El gerente solo puede pedir de su sucursal.
 */
import type { FastifyInstance } from 'fastify';
import PDFDocument from 'pdfkit';
import { requerirGestion } from '../../auth.js';
import { fila, filas } from '../../db.js';
import { ErrorHttp, fallo } from '../../errores.js';

const UNIDAD: Record<string, string> = { g: 'g', kg: 'kg', ml: 'ml', l: 'L', pza: 'pza', docena: 'docena', oz: 'oz', lb: 'lb', cda: 'cda', cdta: 'cdta', taza: 'taza', mg: 'mg', cl: 'cl' };
const num = (n: number): string => (Math.round(n * 1000) / 1000).toLocaleString('es-MX', { maximumFractionDigits: 3 });

export async function rutasAdminPedidoProveedor(app: FastifyInstance): Promise<void> {
  app.get('/admin/inventario/pedido-pdf', async (req, reply) => {
    const yo = await requerirGestion(req);
    const nid = req.negocio.id;
    const a = await fila("SELECT valor FROM ajustes WHERE negocio_id = ? AND clave = 'inventario_activo'", [nid]);
    if (!a || String(a['valor']) !== '1') throw new ErrorHttp(403, 'modulo_apagado', 'El inventario no está activado para esta empresa.');
    const q = req.query as Record<string, string>;
    const sid = yo.alcance ?? (Number(q['sucursal']) || 0);
    const suc = await fila('SELECT nombre FROM sucursales WHERE id = ? AND negocio_id = ?', [sid, nid]);
    if (!suc) throw new ErrorHttp(404, 'validacion', 'Esa sucursal no existe.');
    const pid = Number(q['proveedor']) || 0;
    const prov = pid ? await fila('SELECT nombre, contacto, telefono, correo FROM inv_proveedores WHERE id = ? AND negocio_id = ?', [pid, nid]) : null;
    if (pid && !prov) throw new ErrorHttp(404, 'validacion', 'Ese proveedor no existe.');
    const pares = String(q['items'] ?? '').split(',').map((x) => x.split(':')).map(([i, c]) => ({ id: Number(i) || 0, cantidad: Number(c) || 0 })).filter((x) => x.id > 0 && x.cantidad > 0).slice(0, 300);
    if (!pares.length) throw fallo('No hay insumos para pedir.');
    const ins = await filas(`SELECT id, nombre, unidad FROM inv_insumos WHERE negocio_id = ? AND id IN (${pares.map(() => '?').join(',')})`, [nid, ...pares.map((x) => x.id)]);
    const porId = new Map(ins.map((i) => [Number(i['id']), i]));
    const lineas = pares.map((p) => ({ ...p, i: porId.get(p.id) })).filter((x) => x.i).map((x) => ({ nombre: String(x.i!['nombre']), unidad: UNIDAD[String(x.i!['unidad'])] ?? String(x.i!['unidad']), cantidad: x.cantidad }))
      .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
    if (!lineas.length) throw fallo('No encontré esos insumos.');

    const doc = new PDFDocument({ size: 'LETTER', margin: 50, info: { Title: `Pedido ${req.negocio.nombre}` } });
    const trozos: Buffer[] = [];
    doc.on('data', (b: Buffer) => trozos.push(b));
    const listo = new Promise<Buffer>((ok) => doc.on('end', () => ok(Buffer.concat(trozos))));
    const hoy = new Date().toLocaleDateString('es-MX', { day: '2-digit', month: 'long', year: 'numeric', timeZone: 'America/Mexico_City' });
    const MARRON = '#7A1F2B', GRIS = '#6F5F52';
    doc.fillColor(MARRON).font('Helvetica-Bold').fontSize(20).text('Pedido a proveedor', 50, 50);
    doc.fillColor('#000').font('Helvetica').fontSize(11).moveDown(0.6);
    doc.font('Helvetica-Bold').text(req.negocio.nombre, { continued: true }).font('Helvetica').text(`  ·  ${String(suc['nombre'])}`);
    doc.fillColor(GRIS).text(`Fecha: ${hoy}`);
    if (prov) { doc.text(`Para: ${String(prov['nombre'])}${prov['contacto'] ? ` (${String(prov['contacto'])})` : ''}`); }
    doc.moveDown(1);
    const x0 = 50, w = 512;
    let y = doc.y;
    doc.rect(x0, y, w, 22).fill(MARRON);
    doc.fillColor('#fff').font('Helvetica-Bold').fontSize(10.5).text('Insumo', x0 + 8, y + 6).text('Cantidad', x0 + 330, y + 6, { width: 80, align: 'right' }).text('Unidad', x0 + 420, y + 6, { width: 80 });
    y += 22;
    doc.font('Helvetica').fillColor('#000');
    lineas.forEach((l, n) => {
      if (y > 700) { doc.addPage(); y = 50; }
      if (n % 2 === 0) doc.rect(x0, y, w, 22).fill('#F7F2EC');
      doc.fillColor('#000').fontSize(11).text(l.nombre, x0 + 8, y + 6, { width: 310, lineBreak: false }).text(num(l.cantidad), x0 + 330, y + 6, { width: 80, align: 'right' }).text(l.unidad, x0 + 420, y + 6, { width: 80 });
      y += 22;
    });
    doc.moveTo(x0, y).lineTo(x0 + w, y).strokeColor('#D9CFC4').stroke();
    doc.fillColor(GRIS).fontSize(10).text('Favor de confirmar disponibilidad y fecha de entrega. Gracias.', x0, y + 14, { width: w });
    doc.end();
    const buffer = await listo;
    const limpio = String(prov?.['nombre'] ?? 'pedido').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'pedido';
    return reply
      .header('Content-Type', 'application/pdf')
      .header('Content-Disposition', `attachment; filename="pedido-${limpio}.pdf"`)
      .header('Cache-Control', 'no-store')
      .send(buffer);
  });
}
