/**
 * Insumos por Excel (dueño y gerente; el gerente solo lo de su sucursal).
 *   GET  /admin/insumos-plantilla            → plantilla en blanco (?datos=1 → con los insumos actuales, para editar y volver a subir)
 *   POST /admin/insumos-importar             → multipart: planilla (.xlsx), confirmar ("1" guarda; otro valor solo vista previa)
 * Las columnas salen de COLUMNAS en src/insumosExcel.ts.
 */
import type { FastifyInstance } from 'fastify';
import { exigirMetodo, requerirGestion } from '../../auth.js';
import { fila } from '../../db.js';
import { ErrorHttp, fallo } from '../../errores.js';
import { aplicarInsumos, plantillaInsumos, vistaPreviaInsumos } from '../../insumosExcel.js';

export async function rutasAdminInsumosExcel(app: FastifyInstance): Promise<void> {
  const entrada = async (req: Parameters<typeof requerirGestion>[0]) => {
    const yo = await requerirGestion(req);
    const a = await fila("SELECT valor FROM ajustes WHERE negocio_id = ? AND clave = 'inventario_activo'", [req.negocio.id]);
    if (!a || String(a['valor']) !== '1') throw new ErrorHttp(403, 'modulo_apagado', 'El inventario no está activado para esta empresa.');
    return yo;
  };
  app.get('/admin/insumos-plantilla', async (req, reply) => {
    const yo = await entrada(req);
    const datos = (req.query as Record<string, string>)['datos'] === '1';
    return reply
      .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('Content-Disposition', `attachment; filename="${datos ? 'mis-insumos' : 'plantilla-insumos'}.xlsx"`)
      .header('Cache-Control', 'no-store')
      .send(await plantillaInsumos(req.negocio.id, yo.alcance, datos));
  });
  app.post('/admin/insumos-importar', async (req) => {
    const yo = await entrada(req);
    exigirMetodo(req, 'POST');
    if (!req.isMultipart()) throw fallo('Sube la planilla de Excel.');
    let planilla: Buffer | null = null, confirmar = false;
    try {
      for await (const parte of req.parts({ limits: { fileSize: 50 * 1024 * 1024, files: 1, fields: 3 } })) {
        if (parte.type === 'file') {
          const buf = await parte.toBuffer();
          if (parte.file.truncated) throw fallo('La planilla es demasiado pesada (máximo 50 MB).');
          if (buf.length) planilla = buf;
        } else if (parte.fieldname === 'confirmar') confirmar = String(parte.value) === '1';
      }
    } catch (e) {
      if (e instanceof ErrorHttp) throw e;
      throw new ErrorHttp(413, 'validacion', 'La planilla es demasiado pesada para enviarla.');
    }
    if (!planilla) throw fallo('Elige la planilla de Excel (.xlsx).');
    if (!confirmar) return { ok: true, confirmado: false, ...(await vistaPreviaInsumos(req.negocio.id, yo.alcance, planilla)) };
    return { ok: true, confirmado: true, ...(await aplicarInsumos(req.negocio.id, yo.alcance, yo.id, planilla)) };
  });
}
