/**
 * Existencias por Excel (dueño y gerente; el gerente solo en su sucursal).
 *   GET  /admin/existencias-plantilla?sucursal=ID&modo=conteo|entrada[&datos=1: la cantidad viene con la existencia actual]  → Excel con los insumos de esa sucursal y su existencia actual
 *   POST /admin/existencias-importar    → multipart: planilla (.xlsx), sucursal, modo, confirmar ("1" guarda; otro valor solo vista previa)
 * La lógica está en src/existenciasExcel.ts.
 */
import type { FastifyInstance } from 'fastify';
import { exigirMetodo, requerirGestion } from '../../auth.js';
import { fila } from '../../db.js';
import { ErrorHttp, fallo } from '../../errores.js';
import { aplicarExistencias, plantillaExistencias, vistaPreviaExistencias } from '../../existenciasExcel.js';

export async function rutasAdminExistenciasExcel(app: FastifyInstance): Promise<void> {
  const entrada = async (req: Parameters<typeof requerirGestion>[0]) => {
    const yo = await requerirGestion(req);
    const a = await fila("SELECT valor FROM ajustes WHERE negocio_id = ? AND clave = 'inventario_activo'", [req.negocio.id]);
    if (!a || String(a['valor']) !== '1') throw new ErrorHttp(403, 'modulo_apagado', 'El inventario no está activado para esta empresa.');
    return yo;
  };
  app.get('/admin/existencias-plantilla', async (req, reply) => {
    const yo = await entrada(req);
    const q = req.query as Record<string, string>;
    const { buffer, nombre } = await plantillaExistencias(req.negocio.id, yo.alcance, q['sucursal'], q['datos'] === '1' ? 'conteo' : q['modo'], q['datos'] === '1');
    return reply
      .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('Content-Disposition', `attachment; filename="${nombre}"`)
      .header('Cache-Control', 'no-store')
      .send(buffer);
  });
  app.post('/admin/existencias-importar', async (req) => {
    const yo = await entrada(req);
    exigirMetodo(req, 'POST');
    if (!req.isMultipart()) throw fallo('Sube el archivo de Excel.');
    let planilla: Buffer | null = null, confirmar = false, sucursal = '', modo = '';
    try {
      for await (const parte of req.parts({ limits: { fileSize: 20 * 1024 * 1024, files: 1, fields: 6 } })) {
        if (parte.type === 'file') {
          const buf = await parte.toBuffer();
          if (parte.file.truncated) throw fallo('El archivo es demasiado pesado (máximo 20 MB).');
          if (buf.length) planilla = buf;
        } else if (parte.fieldname === 'confirmar') confirmar = String(parte.value) === '1';
        else if (parte.fieldname === 'sucursal') sucursal = String(parte.value);
        else if (parte.fieldname === 'modo') modo = String(parte.value);
      }
    } catch (e) {
      if (e instanceof ErrorHttp) throw e;
      throw new ErrorHttp(413, 'validacion', 'El archivo es demasiado pesado para enviarlo.');
    }
    if (!planilla) throw fallo('Elige el archivo de Excel (.xlsx).');
    if (!confirmar) return { ok: true, confirmado: false, ...(await vistaPreviaExistencias(req.negocio.id, yo.alcance, sucursal, modo, planilla)) };
    return { ok: true, confirmado: true, ...(await aplicarExistencias(req.negocio.id, yo.alcance, yo.id, sucursal, modo, planilla)) };
  });
}
