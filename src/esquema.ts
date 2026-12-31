/**
 * Preparación de la base de datos al arrancar. No crea el esquema completo (eso lo hace database/schema.sql):
 * solo comprueba que exista y agrega lo que la versión TypeScript necesita (tabla de sesiones y dos columnas
 * que la versión PHP creaba sola). Es seguro correrlo muchas veces.
 */
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { bd, ejecutar, fila } from './db.js';
import { aplicarTopeCajaUnaVez, compactarCajaUnaVez } from './cajaCfg.js';

/** Corre cambios de esquema en una conexión que espera pocos segundos por candados; si falla, avisa y sigue (no tumba el servidor). */
async function esquemaSuave(paso: (c: PoolConnection) => Promise<void>): Promise<void> {
  const c = await bd().getConnection();
  try {
    await c.query('SET SESSION lock_wait_timeout = 8');
    await paso(c);
  } catch (e) {
    console.warn('Cambio de esquema omitido (se reintentará al reiniciar):', (e as Error).message);
  } finally {
    c.release();
  }
}

/**
 * Tablas propias de la versión TypeScript. Se crean solas (es idempotente).
 * Las demás tablas vienen de database/schema.sql (o de una base que ya usó la versión PHP).
 */
/**
 * Un ALTER que quedó a medias de un arranque anterior (o consultas esperando su candado) deja la tabla bloqueada
 * y toda la app se cuelga, incluso al leer information_schema. Se cancelan los de esta misma base y usuario ANTES de todo.
 */
async function liberarCandados(): Promise<void> {
  try {
    const c = await bd().getConnection();
    try {
      const [lista] = await c.query<RowDataPacket[]>('SHOW FULL PROCESSLIST');
      const [yo] = await c.query<RowDataPacket[]>('SELECT CONNECTION_ID() AS id, DATABASE() AS bd');
      const miId = Number(yo[0]?.['id']);
      const miBd = String(yo[0]?.['bd']);
      for (const p of lista) {
        const id = Number(p['Id']);
        if (id === miId || String(p['db']) !== miBd) continue;
        const info = String(p['Info'] ?? '');
        const estado = String(p['State'] ?? '');
        if (/^\s*ALTER TABLE/i.test(info) || /metadata lock/i.test(estado)) {
          console.warn(`Cancelando proceso colgado ${id}: ${estado} ${info.slice(0, 80)}`);
          try { await c.query(`KILL ${id}`); } catch { /* ya terminó */ }
        }
      }
    } finally {
      c.release();
    }
  } catch (e) {
    console.warn('No se pudo revisar procesos colgados:', (e as Error).message);
  }
}

export async function asegurarEsquema(): Promise<void> {
  await liberarCandados();
  const base = await fila(`SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'negocios'`);
  if (!base || Number(base['n']) === 0) {
    throw new Error('La base de datos no tiene las tablas de Comandia. Importa database/schema.sql primero.');
  }
  // La base debe ser multiempresa (con negocio_id). Una base de un solo negocio primero se migra (Fase 5).
  if ((await tipoColumna('usuarios', 'negocio_id')) === null) {
    throw new Error('Esta base de datos es de un solo negocio (sin negocio_id). Hay que migrarla a multiempresa antes de usarla.');
  }
  await actualizarV2();
  await asegurarColumna('sucursales', 'slug', 'VARCHAR(60) NULL');
  // 1 = la sucursal NO muestra la carta general: solo sus platillos propios (copiados de la general o cargados por ella)
  await asegurarColumna('sucursales', 'carta_propia', 'TINYINT(1) NOT NULL DEFAULT 0');
  await asegurarColumna('orden_items', 'llevar', 'TINYINT(1) NOT NULL DEFAULT 0');
  await asegurarColumna('ordenes', 'pago_previsto', 'VARCHAR(15) NULL');
  // Precio propio de un extra en un platillo concreto (NULL = precio general del extra)
  await asegurarColumna('producto_extras', 'precio', 'DECIMAL(10,2) NULL');
  await asegurarColumna('pagos', 'comision', 'DECIMAL(10,2) NOT NULL DEFAULT 0');
  // Caja: a qué turno pertenece cada pago, y quién lo anuló y por qué (turno_id vacío = pago sin turno o anterior a los turnos)
  await asegurarColumna('pagos', 'turno_id', 'INT UNSIGNED NULL');
  await asegurarColumna('pagos', 'anulado_por', 'INT UNSIGNED NULL');
  await asegurarColumna('pagos', 'anulado_motivo', 'VARCHAR(120) NULL');
  await asegurarColumna('caja_terminales', 'predeterminada', 'TINYINT(1) NOT NULL DEFAULT 0');   // la que viene elegida al cobrar (una por sucursal)
  await asegurarColumna('caja_terminales', 'pasarela', 'VARCHAR(12) NULL');   // proveedor de las terminales conectadas: mercadopago · stripe · clip
  await asegurarColumna('caja_terminales', 'mp_terminal_id', 'VARCHAR(80) NULL');   // id de la terminal en Mercado Pago (terminales conectadas)
  await asegurarColumna('pagos', 'mp_order_id', 'VARCHAR(40) NULL');
  await asegurarColumna('caja_terminales', 'tipo', "VARCHAR(12) NOT NULL DEFAULT 'manual'");   // manual (Bluetooth/celular: se capturan los dígitos) · conectada (por API, próximamente)
  await ejecutar("UPDATE caja_terminales SET pasarela = 'mercadopago' WHERE tipo = 'conectada' AND pasarela IS NULL");
  await asegurarColumna('pagos', 'ref_tarjeta', 'VARCHAR(8) NULL');   // últimos dígitos de la transacción con tarjeta (los captura quien cobra)
  await asegurarColumna('pagos', 'terminal_id', 'INT UNSIGNED NULL');   // terminal de tarjeta con la que se cobró
  await asegurarColumna('pagos', 'caja_id', 'INT UNSIGNED NULL');   // caja con nombre en la que se cobró (copia del turno, para reportes)
  // Platillos con opción obligatoria (ej. el burrito: hay que elegir de qué). grupo_obligatorio: NULL = cualquier opción; con nombre = una de esa sección.
  await asegurarColumna('productos', 'opciones_obligatorias', 'TINYINT(1) NOT NULL DEFAULT 0');
  await asegurarColumna('productos', 'grupo_obligatorio', 'VARCHAR(40) NULL');
  // Límite de opciones por sección de modificadores en este platillo: JSON {"Sabor": 1}. Vacío = sin límite.
  await asegurarColumna('productos', 'limites_extras', 'VARCHAR(500) NULL');
  // Combos: modificadores que se pueden elegir en cada platillo del combo (ids separados por coma; vacío = todos los del platillo)
  await asegurarColumna('sucursales', 'principal', 'TINYINT(1) NOT NULL DEFAULT 0');
  await asegurarColumna('sucursales', 'telefono', 'VARCHAR(30) NULL');
  // Cada empresa tiene una sucursal principal (viene marcada por defecto al asignar sucursales): si no hay, la primera activa
  await ejecutar(`UPDATE sucursales s JOIN (SELECT negocio_id, SUBSTRING_INDEX(GROUP_CONCAT(id ORDER BY activa DESC, orden, id), ',', 1) AS pid FROM sucursales GROUP BY negocio_id) x ON x.negocio_id = s.negocio_id AND s.id = x.pid
                    SET s.principal = 1 WHERE NOT EXISTS (SELECT 1 FROM (SELECT negocio_id FROM sucursales WHERE principal = 1) y WHERE y.negocio_id = s.negocio_id)`);
  await asegurarColumna('combos', 'foto', 'VARCHAR(60) NULL');
  await asegurarColumna('combos', 'auto', 'TINYINT(1) NOT NULL DEFAULT 0');   // aplicar solo cuando piden los platillos sueltos
  await asegurarColumna('combo_opciones', 'extras', "VARCHAR(500) NOT NULL DEFAULT ''");
  // Varias secciones obligatorias separadas por «|» (basta elegir una opción de cualquiera de ellas)
  await ejecutar('ALTER TABLE productos MODIFY grupo_obligatorio VARCHAR(255) NULL').catch(() => undefined);
  // Foto de perfil de cada usuario (nombre del archivo en uploads, igual que las fotos de platillos)
  await asegurarColumna('usuarios', 'foto', 'VARCHAR(80) NULL');
  // Contraseña temporal puesta por el administrador: en el primer acceso la persona debe crear la suya.
  await asegurarColumna('usuarios', 'cambiar_clave', 'TINYINT(1) NOT NULL DEFAULT 0');
  // Lo mismo para el administrador de la plataforma (se guarda en uploads/0/)
  await asegurarColumna('plataforma_admins', 'foto', 'VARCHAR(80) NULL');
  // Acceso con correo: el admin invita, la persona confirma el correo y crea su propia contraseña.
  // Estos pasos no esperan candados: si la base está ocupada, avisan y el servidor arranca igual (se reintentan al siguiente arranque).
  await esquemaSuave(async (c) => {
    const hay = async (sql: string, p: unknown[]): Promise<boolean> => Number(((await c.query<RowDataPacket[]>(sql, p))[0][0] as RowDataPacket)['n']) > 0;
    const col = `SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'usuarios' AND COLUMN_NAME = ?`;
    if (!(await hay(col, ['correo']))) await c.query('ALTER TABLE usuarios ADD COLUMN correo VARCHAR(150) NULL');
    if (!(await hay(col, ['clave_pendiente']))) await c.query('ALTER TABLE usuarios ADD COLUMN clave_pendiente TINYINT(1) NOT NULL DEFAULT 0');
    if (!(await hay(col, ['fallos_login']))) {
      await c.query('ALTER TABLE usuarios ADD COLUMN fallos_login TINYINT UNSIGNED NOT NULL DEFAULT 0, ADD COLUMN nivel_bloqueo TINYINT UNSIGNED NOT NULL DEFAULT 0, ADD COLUMN bloqueo_hasta DATETIME NULL, ADD COLUMN bloqueado TINYINT(1) NOT NULL DEFAULT 0');
    }
    if (!(await hay(`SELECT COUNT(*) AS n FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'usuarios' AND INDEX_NAME = 'uq_usuario_correo'`, []))) {
      await c.query('ALTER TABLE usuarios ADD UNIQUE KEY uq_usuario_correo (negocio_id, correo)');
    }
    await c.query(`CREATE TABLE IF NOT EXISTS tokens_usuario (
      id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      negocio_id INT UNSIGNED NOT NULL,
      usuario_id INT UNSIGNED NOT NULL,
      tipo ENUM('invitacion','restablecer') NOT NULL,
      token_hash CHAR(64) NOT NULL,
      expira_en DATETIME NOT NULL,
      usado_en DATETIME NULL,
      creado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_token (token_hash),
      INDEX idx_token_usuario (usuario_id)
    ) ENGINE=InnoDB`);
  });
  // Pago por transferencia: lo nuevo llega apagado. Los negocios que ya existían (y ya tenían la página de pago) conservan el pago ENCENDIDO:
  // se les guarda el valor explícito una sola vez (si el dueño ya lo había guardado, no se toca).
  await ejecutar(`INSERT INTO ajustes (negocio_id, clave, valor)
    SELECT n.id, 'cliente_transferencia', '1' FROM negocios n
     WHERE n.creado_en < '2026-11-27'
       AND NOT EXISTS (SELECT 1 FROM ajustes a WHERE a.negocio_id = n.id AND a.clave = 'cliente_transferencia')`).catch((e) => console.warn('No se pudo fijar transferencia de negocios existentes:', (e as Error).message));
  // Plano de mesas: zonas de una sucursal (Piso 1, Patio…) y la posición de cada mesa dentro de su zona (en % del lienzo)
  await ejecutar(`CREATE TABLE IF NOT EXISTS zonas (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    negocio_id INT UNSIGNED NOT NULL,
    sucursal_id INT UNSIGNED NOT NULL,
    nombre VARCHAR(40) NOT NULL,
    orden INT NOT NULL DEFAULT 0,
    UNIQUE KEY uq_zona (sucursal_id, nombre)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await asegurarColumna('mesas', 'zona_id', 'INT UNSIGNED NULL');
  await asegurarColumna('mesas', 'pos_x', 'DECIMAL(5,2) NULL');
  await asegurarColumna('mesas', 'pos_y', 'DECIMAL(5,2) NULL');
  await asegurarColumna('mesas', 'forma', "VARCHAR(12) NOT NULL DEFAULT 'cuadrada'");
  // El nombre de una mesa es único POR ZONA (puede haber «9» en el Patio y «9» en el Piso 1); sin zona, único entre las no ubicadas.
  try {
    await asegurarColumna('mesas', 'zona_clave', 'INT UNSIGNED AS (COALESCE(zona_id, 0)) STORED');
    const idx = async (nombre: string) => Number((await fila('SELECT COUNT(*) AS n FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?', ['mesas', nombre]))?.['n']) > 0;
    if (!(await idx('uq_mesa_zona'))) await ejecutar('ALTER TABLE mesas ADD UNIQUE KEY uq_mesa_zona (sucursal_id, zona_clave, nombre)');
    if (await idx('uq_mesa')) await ejecutar('ALTER TABLE mesas DROP INDEX uq_mesa');
  } catch (e) {
    console.error('No se pudo pasar el nombre único de mesa a «por zona»:', e);
  }
  await asegurarColumna('ordenes', 'mesa_zona', 'VARCHAR(40) NULL');   // zona de la mesa (Piso 1, Patio…) al levantar el pedido
  // Pedidos a domicilio: tipo nuevo, dirección, referencias y costo de envío (que se suma al total)
  for (const tabla of ['ordenes', 'tiempos_pedido']) {
    const t = await tipoColumna(tabla, 'modalidad');
    if (t !== null && !t.includes('domicilio')) await ejecutar(`ALTER TABLE ${tabla} MODIFY modalidad ENUM('aqui','llevar','recoger','domicilio') NOT NULL${tabla === 'ordenes' ? " DEFAULT 'aqui'" : ''}`);
  }
  await asegurarColumna('ordenes', 'direccion', 'VARCHAR(255) NULL');
  await asegurarColumna('ordenes', 'referencias', 'VARCHAR(255) NULL');
  await asegurarColumna('ordenes', 'costo_envio', 'DECIMAL(10,2) NOT NULL DEFAULT 0');
  // Reparto a domicilio: quién lo lleva, cuándo salió, cuándo se avisó al cliente y cuándo se entregó
  // Dirección por campos y ubicación del celular (para que el repartidor llegue al punto exacto)
  for (const [col, tipo] of [['dom_calle', 'VARCHAR(80)'], ['dom_numero', 'VARCHAR(20)'], ['dom_colonia', 'VARCHAR(80)'], ['dom_municipio', 'VARCHAR(80)'], ['dom_lat', 'DECIMAL(9,6)'], ['dom_lng', 'DECIMAL(9,6)']] as const) {
    await asegurarColumna('ordenes', col, `${tipo} NULL`);
  }
  await asegurarColumna('ordenes', 'repartidor_id', 'INT UNSIGNED NULL');
  await asegurarColumna('ordenes', 'reparto_salida_en', 'DATETIME NULL');
  await asegurarColumna('ordenes', 'reparto_aviso_en', 'DATETIME NULL');
  await asegurarColumna('ordenes', 'reparto_entrega_en', 'DATETIME NULL');
  await asegurarColumna('mesas', 'ancho_cm', 'SMALLINT UNSIGNED NULL');   // medidas reales de la mesa (cm); NULL = las de su forma
  await asegurarColumna('mesas', 'rotacion', 'SMALLINT NOT NULL DEFAULT 0');   // giro de la mesa en el plano (grados)
  await asegurarColumna('mesas', 'alto_cm', 'SMALLINT UNSIGNED NULL');
  await asegurarColumna('zonas', 'alto_m', 'DECIMAL(5,1) NULL');   // alto real del espacio (m); vacío = proporción 16:10 del ancho
  await asegurarColumna('zonas', 'ancho_m', 'DECIMAL(5,1) NOT NULL DEFAULT 10.0');   // ancho real del espacio que muestra el plano (m)
  await asegurarColumna('mesas', 'escala', 'DECIMAL(3,2) NOT NULL DEFAULT 1.00');   // tamaño de la mesa en el plano (0.5 a 2.5)
  await asegurarColumna('zonas', 'poligono', 'TEXT NULL');   // forma irregular de la zona: JSON [[x,y],…] en % del lienzo (NULL = rectángulo)
  await ejecutar(`CREATE TABLE IF NOT EXISTS sesiones (
    id CHAR(64) NOT NULL PRIMARY KEY,
    contexto VARCHAR(60) NOT NULL,
    datos JSON NOT NULL,
    expira_en DATETIME NOT NULL,
    INDEX idx_sesiones_expira (expira_en)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await aplicarTopeCajaUnaVez();
  await compactarCajaUnaVez();   // lo que un gerente encendió sin que la empresa lo tuviera encendido se apaga (una sola vez)
}

/** Agrega una columna si falta (bases creadas con una versión anterior de schema.sql). */
async function asegurarColumna(tabla: string, columna: string, definicion: string): Promise<void> {
  const f = await fila(
    'SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
    [tabla, columna],
  );
  if (Number(f?.['n']) === 0) await ejecutar(`ALTER TABLE ${tabla} ADD COLUMN ${columna} ${definicion}`);
}

/** Tipo de una columna ("enum('a','b')", "int unsigned"…) o null si no existe. */
async function tipoColumna(tabla: string, columna: string): Promise<string | null> {
  const f = await fila(
    'SELECT COLUMN_TYPE AS t FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
    [tabla, columna],
  );
  return f ? String(f['t']) : null;
}

/**
 * Versión 2 del esquema (igual que `api/esquema.php` de la versión PHP): gerente de sucursal y carta por sucursal.
 * Las bases creadas antes de esto no tienen el rol "gerente", productos.sucursal_id ni la tabla producto_sucursal.
 * Es seguro repetirlo: cada paso solo actúa si falta.
 */
async function actualizarV2(): Promise<void> {
  const rol = await tipoColumna('usuarios', 'rol');
  if (rol !== null && !rol.includes("'gerente'")) {
    await ejecutar("ALTER TABLE usuarios MODIFY rol ENUM('taquero','caja','admin','mesero','gerente') NOT NULL DEFAULT 'taquero'");
  }
  // Repartidor: rol del portal de reparto a domicilio (se ofrece en Usuarios solo si el negocio activa el reparto)
  if (rol !== null && !rol.includes("'repartidor'")) {
    await ejecutar("ALTER TABLE usuarios MODIFY rol ENUM('taquero','caja','admin','mesero','gerente','repartidor') NOT NULL DEFAULT 'taquero'");
  }
  if ((await tipoColumna('productos', 'sucursal_id')) === null) {
    await ejecutar('ALTER TABLE productos ADD COLUMN sucursal_id INT UNSIGNED NULL, ADD INDEX idx_producto_sucursal (sucursal_id)');
  }
  await ejecutar(`CREATE TABLE IF NOT EXISTS producto_sucursal (
    producto_id   INT UNSIGNED NOT NULL,
    sucursal_id   INT UNSIGNED NOT NULL,
    negocio_id    INT UNSIGNED NOT NULL,
    oculto        TINYINT(1) NOT NULL DEFAULT 0,
    precio        DECIMAL(10,2) NULL,
    agotado_fecha DATE NULL,
    PRIMARY KEY (producto_id, sucursal_id),
    INDEX idx_ps_sucursal (sucursal_id),
    CONSTRAINT fk_ps_producto FOREIGN KEY (producto_id) REFERENCES productos(id) ON DELETE CASCADE,
    CONSTRAINT fk_ps_sucursal FOREIGN KEY (sucursal_id) REFERENCES sucursales(id) ON DELETE CASCADE
  ) ENGINE=InnoDB`);
  // Secciones (grupos) de extras: "Quitar", "Aparte", "Solo"... El dueño las crea, renombra, ordena y elimina.
  // extras.grupo guarda el NOMBRE de la sección; esta tabla guarda cuáles existen y en qué orden (incluso vacías).
  await ejecutar(`CREATE TABLE IF NOT EXISTS extra_grupos (
    id         INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    negocio_id INT UNSIGNED NOT NULL,
    nombre     VARCHAR(40) NOT NULL,
    orden      INT NOT NULL DEFAULT 0,
    UNIQUE KEY uq_extra_grupo (negocio_id, nombre)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  // Modificadores: sucursal_id NULL = general (lo creó el administrador de la empresa); con valor = lo creó el gerente de esa
  // sucursal y solo existe ahí. "todos" = se pone solo en cada platillo (incluidos los nuevos). Las sucursales pueden
  // deshabilitar los generales (extra_sucursal_off) pero no editarlos ni borrarlos.
  await asegurarColumna('extras', 'sucursal_id', 'INT UNSIGNED NULL');
  await asegurarColumna('extras', 'todos', 'TINYINT(1) NOT NULL DEFAULT 0');
  await asegurarColumna('extra_grupos', 'sucursal_id', 'INT UNSIGNED NULL');
  // Modificador «viene marcado»: defecto = 1 en todos los platillos donde aparece; o solo en los de extra_defecto_platillo.
  await asegurarColumna('extras', 'defecto', 'TINYINT(1) NOT NULL DEFAULT 0');
  await ejecutar(`CREATE TABLE IF NOT EXISTS extra_defecto_platillo (
    extra_id    INT UNSIGNED NOT NULL,
    producto_id INT UNSIGNED NOT NULL,
    PRIMARY KEY (extra_id, producto_id),
    CONSTRAINT fk_edp_extra FOREIGN KEY (extra_id) REFERENCES extras(id) ON DELETE CASCADE,
    CONSTRAINT fk_edp_prod FOREIGN KEY (producto_id) REFERENCES productos(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  // Código de la sección (S = Sin, X = Extra...) y si se lee junto al nombre del modificador ("Sin" + "cebolla" = "Sin cebolla").
  await asegurarColumna('extra_grupos', 'codigo', 'VARCHAR(20) NULL');
  await asegurarColumna('extra_grupos', 'prefijo', 'TINYINT(1) NOT NULL DEFAULT 0');
  await asegurarColumna('extra_grupos', 'descripcion', 'VARCHAR(200) NULL');
  await ejecutar(`CREATE TABLE IF NOT EXISTS extra_sucursal_off (
    extra_id    INT UNSIGNED NOT NULL,
    sucursal_id INT UNSIGNED NOT NULL,
    PRIMARY KEY (extra_id, sucursal_id),
    CONSTRAINT fk_eso_extra FOREIGN KEY (extra_id) REFERENCES extras(id) ON DELETE CASCADE,
    CONSTRAINT fk_eso_suc FOREIGN KEY (sucursal_id) REFERENCES sucursales(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  // Sucursales ADICIONALES de un usuario (además de usuarios.sucursal_id, que es la principal). Sin filas = una sola sucursal.
  await ejecutar(`CREATE TABLE IF NOT EXISTS usuario_sucursales (
    usuario_id  INT UNSIGNED NOT NULL,
    sucursal_id INT UNSIGNED NOT NULL,
    negocio_id  INT UNSIGNED NOT NULL,
    PRIMARY KEY (usuario_id, sucursal_id),
    INDEX idx_us_sucursal (sucursal_id),
    CONSTRAINT fk_us_usuario FOREIGN KEY (usuario_id) REFERENCES usuarios(id) ON DELETE CASCADE,
    CONSTRAINT fk_us_sucursal FOREIGN KEY (sucursal_id) REFERENCES sucursales(id) ON DELETE CASCADE
  ) ENGINE=InnoDB`);
  // Ajustes de integraciones de toda la plataforma (llave de OpenRouter cifrada, modelos, límite de voz). Solo los ve el panel de plataforma.
  await ejecutar(`CREATE TABLE IF NOT EXISTS plataforma_config (
    clave VARCHAR(40) NOT NULL PRIMARY KEY,
    valor TEXT NOT NULL,
    actualizado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  // Consumo de la voz con IA por empresa y por día (para el límite de tokens y para saber cuánto cuesta)
  await ejecutar(`CREATE TABLE IF NOT EXISTS voz_uso (
    negocio_id INT UNSIGNED NOT NULL,
    dia DATE NOT NULL,
    tokens INT UNSIGNED NOT NULL DEFAULT 0,
    audio_seg INT UNSIGNED NOT NULL DEFAULT 0,
    peticiones INT UNSIGNED NOT NULL DEFAULT 0,
    costo DECIMAL(12,6) NOT NULL DEFAULT 0,
    PRIMARY KEY (negocio_id, dia)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  // Qué platillos (y cuántas piezas) cubrió cada pago: cuenta dividida por plato o por platillo. Un pago anulado libera sus piezas.
  await ejecutar(`CREATE TABLE IF NOT EXISTS pago_items (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    pago_id INT UNSIGNED NOT NULL,
    item_id INT UNSIGNED NOT NULL,
    unidades INT UNSIGNED NOT NULL,
    monto DECIMAL(10,2) NOT NULL DEFAULT 0,
    INDEX idx_pi_item (item_id),
    INDEX idx_pi_pago (pago_id),
    CONSTRAINT fk_pi_pago FOREIGN KEY (pago_id) REFERENCES pagos(id) ON DELETE CASCADE,
    CONSTRAINT fk_pi_item FOREIGN KEY (item_id) REFERENCES orden_items(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

  // ---- Caja: cajas con nombre, turnos (apertura / cierre con conteo) y movimientos de efectivo (módulo opcional) ----
  await ejecutar(`CREATE TABLE IF NOT EXISTS caja_cajas (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    negocio_id INT UNSIGNED NOT NULL,
    sucursal_id INT UNSIGNED NOT NULL,
    nombre VARCHAR(40) NOT NULL,
    activa TINYINT(1) NOT NULL DEFAULT 1,
    orden INT NOT NULL DEFAULT 0,
    UNIQUE KEY uq_caja_nombre (negocio_id, sucursal_id, nombre)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  // Terminales de cobro con tarjeta: por sucursal; opcionalmente asignadas a una caja o a una persona (solo preseleccionan, salvo que se restrinja)
  await ejecutar(`CREATE TABLE IF NOT EXISTS caja_terminales (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    negocio_id INT UNSIGNED NOT NULL,
    sucursal_id INT UNSIGNED NOT NULL,
    nombre VARCHAR(40) NOT NULL,
    proveedor VARCHAR(30) NULL,
    caja_id INT UNSIGNED NULL,
    usuario_id INT UNSIGNED NULL,
    activa TINYINT(1) NOT NULL DEFAULT 1,
    orden INT NOT NULL DEFAULT 0,
    UNIQUE KEY uq_terminal_nombre (negocio_id, sucursal_id, nombre)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  // Proveedores de terminales manuales (Clip, Getnet, el banco…): cada uno con su comisión (NULL = usa la general de la caja)
  await ejecutar(`CREATE TABLE IF NOT EXISTS caja_proveedores (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    negocio_id INT UNSIGNED NOT NULL,
    nombre VARCHAR(30) NOT NULL,
    comision_fija DECIMAL(8,2) NULL,
    comision_pct DECIMAL(5,2) NULL,
    UNIQUE KEY uq_proveedor_nombre (negocio_id, nombre)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  // Cobros enviados a una terminal conectada (Mercado Pago): uno por intento; al aprobarse se registra el pago con las mismas reglas de siempre
  await ejecutar(`CREATE TABLE IF NOT EXISTS caja_mp_cobros (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    negocio_id INT UNSIGNED NOT NULL,
    sucursal_id INT UNSIGNED NOT NULL,
    orden_id INT UNSIGNED NOT NULL,
    terminal_id INT UNSIGNED NOT NULL,
    usuario_id INT UNSIGNED NOT NULL,
    idem VARCHAR(40) NOT NULL,
    mp_order_id VARCHAR(40) NULL,
    modo VARCHAR(12) NOT NULL,
    estado VARCHAR(16) NOT NULL DEFAULT 'creado',
    total DECIMAL(10,2) NOT NULL,
    carga TEXT NOT NULL,
    pago_id INT UNSIGNED NULL,
    detalle VARCHAR(240) NULL,
    creado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    actualizado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_mp_idem (idem),
    KEY ix_mp_orden (negocio_id, mp_order_id),
    KEY ix_mp_estado (negocio_id, sucursal_id, estado)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await asegurarColumna('caja_mp_cobros', 'pasarela', "VARCHAR(12) NOT NULL DEFAULT 'mercadopago'");
  // Control de descuentos, cortesías y cancelaciones (opcional, apagado por defecto): el total del pedido ya trae el descuento restado
  await asegurarColumna('ordenes', 'descuento', 'DECIMAL(10,2) NOT NULL DEFAULT 0');
  // Promociones automáticas (opcional, apagado por defecto): el descuento se reparte por renglón y se recalcula con cada cambio del pedido
  await asegurarColumna('ordenes', 'desc_promo', 'DECIMAL(10,2) NOT NULL DEFAULT 0');
  await asegurarColumna('orden_items', 'desc_promo', 'DECIMAL(10,2) NOT NULL DEFAULT 0');
  await asegurarColumna('orden_items', 'combo_id', 'INT UNSIGNED NULL');
  await asegurarColumna('orden_items', 'combo_grupo', 'INT UNSIGNED NULL');
  await asegurarColumna('orden_items', 'combo_nombre', 'VARCHAR(60) NULL');
  await ejecutar(`CREATE TABLE IF NOT EXISTS promociones (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    negocio_id INT UNSIGNED NOT NULL,
    nombre VARCHAR(60) NOT NULL,
    tipo VARCHAR(5) NOT NULL,
    n TINYINT UNSIGNED NOT NULL DEFAULT 2,
    m TINYINT UNSIGNED NOT NULL DEFAULT 1,
    pct DECIMAL(5,2) NOT NULL DEFAULT 0,
    productos TEXT NULL,
    categorias TEXT NULL,
    dias VARCHAR(20) NOT NULL DEFAULT '',
    hora_ini CHAR(5) NULL,
    hora_fin CHAR(5) NULL,
    sucursales TEXT NULL,
    modalidades VARCHAR(60) NOT NULL DEFAULT '',
    prioridad INT NOT NULL DEFAULT 0,
    activa TINYINT(1) NOT NULL DEFAULT 1,
    creado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY ix_promo_negocio (negocio_id, activa)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  // Reservaciones de mesa (opcional, apagado por defecto): capacidad de cada mesa y las reservaciones
  await asegurarColumna('mesas', 'capacidad', 'TINYINT UNSIGNED NOT NULL DEFAULT 4');   // (en desuso: ver cap_personas)
  await asegurarColumna('mesas', 'cap_personas', 'TINYINT UNSIGNED NOT NULL DEFAULT 0');   // personas que caben; 0 = sin límite (por defecto)
  // QR por mesa (opcional, apagado por defecto): código propio de cada mesa para su QR. NULL = aún sin código (se asigna al abrir QR mesas)
  await asegurarColumna('mesas', 'qr_token', 'VARCHAR(16) NULL');
  if (Number((await fila("SELECT COUNT(*) AS n FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mesas' AND INDEX_NAME = 'uq_mesa_qr'"))?.['n']) === 0) {
    await ejecutar('ALTER TABLE mesas ADD UNIQUE KEY uq_mesa_qr (qr_token)').catch(() => undefined);
  }
  await ejecutar(`CREATE TABLE IF NOT EXISTS reservas (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    negocio_id INT UNSIGNED NOT NULL,
    sucursal_id INT UNSIGNED NOT NULL,
    mesa_id INT UNSIGNED NOT NULL,
    codigo CHAR(6) NOT NULL,
    nombre VARCHAR(80) NOT NULL,
    telefono VARCHAR(15) NULL,
    personas TINYINT UNSIGNED NOT NULL,
    inicio DATETIME NOT NULL,
    fin DATETIME NOT NULL,
    notas VARCHAR(255) NULL,
    estado VARCHAR(12) NOT NULL DEFAULT 'activa',
    origen VARCHAR(10) NOT NULL DEFAULT 'qr',
    creado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY ix_reserva_mesa (mesa_id, inicio),
    KEY ix_reserva_suc (negocio_id, sucursal_id, inicio),
    KEY ix_reserva_codigo (negocio_id, codigo)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await asegurarColumna('combo_espacios', 'conjuntos', 'TEXT NULL');   // conjuntos cuyos platillos también se pueden elegir en el espacio
  // Promociones: ajustes propios por sucursal (pausarla ahí o cambiar su descuento); lo que esté vacío usa el valor general de la promoción
  await ejecutar(`CREATE TABLE IF NOT EXISTS promo_sucursales (
    promo_id INT UNSIGNED NOT NULL,
    sucursal_id INT UNSIGNED NOT NULL,
    activa TINYINT(1) NULL,
    pct DECIMAL(5,2) NULL,
    n TINYINT UNSIGNED NULL,
    m TINYINT UNSIGNED NULL,
    PRIMARY KEY (promo_id, sucursal_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  // Conjuntos: listas reutilizables de platillos y categorías (las usan las promociones). Valor global y, opcionalmente, otra lista por sucursal
  await asegurarColumna('promociones', 'conjuntos', 'TEXT NULL');
  // Más tipos de promoción: precio fijo, paquete por precio, descuento en pesos, N-ésima pieza con %, descuento por monto del pedido y producto de regalo
  await ejecutar('ALTER TABLE promociones MODIFY tipo VARCHAR(12) NOT NULL').catch(() => undefined);
  await asegurarColumna('promociones', 'valor', 'DECIMAL(10,2) NOT NULL DEFAULT 0');     // precio fijo / precio del paquete / pesos de descuento
  await asegurarColumna('promociones', 'minimo', 'DECIMAL(10,2) NOT NULL DEFAULT 0');    // monto mínimo del pedido (descuento por monto y regalo)
  await asegurarColumna('promociones', 'modo', "VARCHAR(12) NOT NULL DEFAULT ''");       // nesima: 'solo' | 'enadelante' · monto: 'pct' | 'pesos'
  await asegurarColumna('promo_sucursales', 'valor', 'DECIMAL(10,2) NULL');
  await asegurarColumna('promociones', 'exclusiva', 'TINYINT(1) NOT NULL DEFAULT 0');   // exclusiva = nunca se combina con otras promociones en el mismo pedido
  await asegurarColumna('ordenes', 'promo_elegida', 'INT NULL');   // modo «elige el personal»: NULL = la mejor, 0 = ninguna, id = esa promoción
  await asegurarColumna('promociones', 'modificadores', 'TEXT NULL');   // platillo → modificadores con los que cuenta (como en los conjuntos)
  await ejecutar(`CREATE TABLE IF NOT EXISTS conjuntos (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    negocio_id INT UNSIGNED NOT NULL,
    nombre VARCHAR(60) NOT NULL,
    productos TEXT NULL,
    categorias TEXT NULL,
    creado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY ix_conjunto_negocio (negocio_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await ejecutar(`CREATE TABLE IF NOT EXISTS conjunto_sucursales (
    conjunto_id INT UNSIGNED NOT NULL,
    sucursal_id INT UNSIGNED NOT NULL,
    productos TEXT NULL,
    categorias TEXT NULL,
    PRIMARY KEY (conjunto_id, sucursal_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  // Conjuntos: un platillo del conjunto puede limitarse a ciertos modificadores ({platilloId: [modificadorId]})
  await asegurarColumna('conjuntos', 'modificadores', 'TEXT NULL');
  await asegurarColumna('conjunto_sucursales', 'modificadores', 'TEXT NULL');
  // Combos: precio fijo con espacios a elegir; precio base y, opcionalmente, otro por sucursal
  await ejecutar(`CREATE TABLE IF NOT EXISTS combos (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    negocio_id INT UNSIGNED NOT NULL,
    nombre VARCHAR(60) NOT NULL,
    descripcion VARCHAR(200) NULL,
    precio DECIMAL(10,2) NOT NULL,
    dias VARCHAR(20) NOT NULL DEFAULT '',
    hora_ini CHAR(5) NULL,
    hora_fin CHAR(5) NULL,
    modalidades VARCHAR(60) NOT NULL DEFAULT '',
    activo TINYINT(1) NOT NULL DEFAULT 1,
    creado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY ix_combo_negocio (negocio_id, activo)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await ejecutar(`CREATE TABLE IF NOT EXISTS combo_espacios (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    combo_id INT UNSIGNED NOT NULL,
    nombre VARCHAR(40) NOT NULL,
    cantidad TINYINT UNSIGNED NOT NULL DEFAULT 1,
    orden SMALLINT NOT NULL DEFAULT 0,
    KEY ix_ce_combo (combo_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await ejecutar(`CREATE TABLE IF NOT EXISTS combo_opciones (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    espacio_id INT UNSIGNED NOT NULL,
    producto_id INT UNSIGNED NOT NULL,
    extra DECIMAL(10,2) NOT NULL DEFAULT 0,
    KEY ix_co_espacio (espacio_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await ejecutar(`CREATE TABLE IF NOT EXISTS combo_sucursales (
    combo_id INT UNSIGNED NOT NULL,
    sucursal_id INT UNSIGNED NOT NULL,
    precio DECIMAL(10,2) NULL,
    activo TINYINT(1) NOT NULL DEFAULT 1,
    PRIMARY KEY (combo_id, sucursal_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  // Horarios del menú (opcional): turnos del día (Desayuno, Comida, Cena…) con los platillos y categorías que se sirven en cada uno
  await ejecutar(`CREATE TABLE IF NOT EXISTS menu_horarios (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    negocio_id INT UNSIGNED NOT NULL,
    nombre VARCHAR(40) NOT NULL,
    hora_ini CHAR(5) NOT NULL,
    hora_fin CHAR(5) NOT NULL,
    dias VARCHAR(20) NOT NULL DEFAULT '',
    productos TEXT NULL,
    categorias TEXT NULL,
    activo TINYINT(1) NOT NULL DEFAULT 1,
    orden SMALLINT NOT NULL DEFAULT 0,
    KEY ix_mh_negocio (negocio_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await ejecutar(`CREATE TABLE IF NOT EXISTS menu_horario_sucursales (
    horario_id INT UNSIGNED NOT NULL,
    sucursal_id INT UNSIGNED NOT NULL,
    hora_ini CHAR(5) NULL,
    hora_fin CHAR(5) NULL,
    PRIMARY KEY (horario_id, sucursal_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  // Horarios del menú: modificadores que limitan a un platillo ({platilloId: [modificadorId]}) y lista propia por sucursal (menu_propio = 1: sustituye a la del turno solo ahí)
  await asegurarColumna('menu_horarios', 'modificadores', 'TEXT NULL');
  await asegurarColumna('menu_horario_sucursales', 'menu_propio', 'TINYINT(1) NOT NULL DEFAULT 0');
  await asegurarColumna('menu_horario_sucursales', 'productos', 'TEXT NULL');
  await asegurarColumna('menu_horario_sucursales', 'categorias', 'TEXT NULL');
  await asegurarColumna('menu_horario_sucursales', 'modificadores', 'TEXT NULL');
  await ejecutar(`CREATE TABLE IF NOT EXISTS orden_promos (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    orden_id INT UNSIGNED NOT NULL,
    item_id INT UNSIGNED NOT NULL,
    promo_id INT UNSIGNED NOT NULL,
    nombre VARCHAR(60) NOT NULL,
    ahorro DECIMAL(10,2) NOT NULL,
    KEY ix_op_orden (orden_id),
    KEY ix_op_promo (promo_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await ejecutar(`CREATE TABLE IF NOT EXISTS orden_descuentos (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    negocio_id INT UNSIGNED NOT NULL,
    sucursal_id INT UNSIGNED NOT NULL,
    orden_id INT UNSIGNED NOT NULL,
    item_id INT UNSIGNED NULL,
    tipo VARCHAR(10) NOT NULL,
    valor DECIMAL(10,2) NOT NULL DEFAULT 0,
    monto DECIMAL(10,2) NOT NULL DEFAULT 0,
    motivo VARCHAR(40) NOT NULL,
    nota VARCHAR(200) NULL,
    pidio VARCHAR(60) NULL,
    usuario_id INT UNSIGNED NOT NULL,
    creado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    anulado TINYINT(1) NOT NULL DEFAULT 0,
    anulado_por INT UNSIGNED NULL,
    anulado_en DATETIME NULL,
    KEY ix_desc_orden (orden_id, anulado)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await asegurarColumna('orden_descuentos', 'cupon_id', 'INT UNSIGNED NULL');
  // Cupones (opcional, apagado por defecto): código que da un descuento (porcentaje o monto) con límite de usos, vigencia y alcance
  await ejecutar(`CREATE TABLE IF NOT EXISTS cupones (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    negocio_id INT UNSIGNED NOT NULL,
    codigo VARCHAR(20) NOT NULL,
    nombre VARCHAR(60) NOT NULL,
    tipo VARCHAR(5) NOT NULL,
    valor DECIMAL(10,2) NOT NULL,
    minimo DECIMAL(10,2) NOT NULL DEFAULT 0,
    limite VARCHAR(10) NOT NULL DEFAULT 'ilimitado',
    max_usos INT UNSIGNED NULL,
    desde DATE NULL,
    hasta DATE NULL,
    productos TEXT NULL,
    categorias TEXT NULL,
    conjuntos TEXT NULL,
    sucursales TEXT NULL,
    modalidades VARCHAR(60) NOT NULL DEFAULT '',
    activo TINYINT(1) NOT NULL DEFAULT 1,
    creado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_cupon_codigo (negocio_id, codigo)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await ejecutar(`CREATE TABLE IF NOT EXISTS control_bitacora (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    negocio_id INT UNSIGNED NOT NULL,
    sucursal_id INT UNSIGNED NOT NULL,
    tipo VARCHAR(20) NOT NULL,
    orden_id INT UNSIGNED NOT NULL,
    item_id INT UNSIGNED NULL,
    monto DECIMAL(10,2) NOT NULL DEFAULT 0,
    detalle VARCHAR(120) NULL,
    motivo VARCHAR(40) NOT NULL,
    nota VARCHAR(200) NULL,
    pidio VARCHAR(60) NULL,
    usuario_id INT UNSIGNED NOT NULL,
    rol VARCHAR(12) NOT NULL,
    creado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY ix_bit_fecha (negocio_id, creado_en),
    KEY ix_bit_orden (orden_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await ejecutar(`CREATE TABLE IF NOT EXISTS caja_turnos (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    negocio_id INT UNSIGNED NOT NULL,
    sucursal_id INT UNSIGNED NOT NULL,
    tipo ENUM('general','personal','caja') NOT NULL DEFAULT 'general',
    caja_id INT UNSIGNED NULL,
    usuario_id INT UNSIGNED NOT NULL,
    estado ENUM('abierto','cerrado') NOT NULL DEFAULT 'abierto',
    abierto_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    fondo_inicial DECIMAL(12,2) NOT NULL DEFAULT 0,
    cerrado_en DATETIME NULL,
    cerrado_por INT UNSIGNED NULL,
    esperado DECIMAL(12,2) NULL,
    contado DECIMAL(12,2) NULL,
    diferencia DECIMAL(12,2) NULL,
    nota VARCHAR(200) NULL,
    KEY ix_turno_suc (negocio_id, sucursal_id, estado),
    KEY ix_turno_usr (negocio_id, usuario_id, estado)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await ejecutar(`CREATE TABLE IF NOT EXISTS caja_movimientos (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    negocio_id INT UNSIGNED NOT NULL,
    turno_id INT UNSIGNED NOT NULL,
    tipo ENUM('entrada','salida','retiro','entrega','recepcion','devolucion') NOT NULL,
    monto DECIMAL(12,2) NOT NULL,
    motivo VARCHAR(120) NULL,
    creado_por INT UNSIGNED NULL,
    creado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY ix_mov_turno (turno_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

  // ---- Inventario (módulo opcional, nivel básico): insumos, proveedores, compras, existencias por sucursal y movimientos ----
  await ejecutar(`CREATE TABLE IF NOT EXISTS inv_proveedores (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    negocio_id INT UNSIGNED NOT NULL,
    nombre VARCHAR(80) NOT NULL,
    contacto VARCHAR(80) NULL,
    telefono VARCHAR(30) NULL,
    correo VARCHAR(150) NULL,
    dias_entrega TINYINT UNSIGNED NOT NULL DEFAULT 1,
    minimo_compra DECIMAL(12,2) NOT NULL DEFAULT 0,
    notas VARCHAR(255) NULL,
    activo TINYINT(1) NOT NULL DEFAULT 1,
    UNIQUE KEY uq_invprov (negocio_id, nombre)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await ejecutar(`CREATE TABLE IF NOT EXISTS inv_insumos (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    negocio_id INT UNSIGNED NOT NULL,
    nombre VARCHAR(80) NOT NULL,
    categoria VARCHAR(40) NULL,
    unidad VARCHAR(8) NOT NULL DEFAULT 'pza',
    costo DECIMAL(12,4) NOT NULL DEFAULT 0,
    minimo DECIMAL(14,3) NOT NULL DEFAULT 0,
    proveedor_id INT UNSIGNED NULL,
    activo TINYINT(1) NOT NULL DEFAULT 1,
    UNIQUE KEY uq_invins (negocio_id, nombre),
    INDEX idx_invins_prov (proveedor_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await ejecutar(`CREATE TABLE IF NOT EXISTS inv_existencias (
    insumo_id INT UNSIGNED NOT NULL,
    sucursal_id INT UNSIGNED NOT NULL,
    negocio_id INT UNSIGNED NOT NULL,
    cantidad DECIMAL(14,3) NOT NULL DEFAULT 0,
    PRIMARY KEY (insumo_id, sucursal_id),
    INDEX idx_invex_suc (negocio_id, sucursal_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await ejecutar(`CREATE TABLE IF NOT EXISTS inv_compras (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    negocio_id INT UNSIGNED NOT NULL,
    sucursal_id INT UNSIGNED NOT NULL,
    proveedor_id INT UNSIGNED NULL,
    estado ENUM('pedida','recibida','cancelada') NOT NULL DEFAULT 'recibida',
    referencia VARCHAR(60) NULL,
    nota VARCHAR(255) NULL,
    total DECIMAL(12,2) NOT NULL DEFAULT 0,
    usuario_id INT UNSIGNED NULL,
    creado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    recibida_en DATETIME NULL,
    INDEX idx_invc_suc (negocio_id, sucursal_id, creado_en)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await ejecutar(`CREATE TABLE IF NOT EXISTS inv_compra_items (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    compra_id INT UNSIGNED NOT NULL,
    insumo_id INT UNSIGNED NOT NULL,
    cantidad DECIMAL(14,3) NOT NULL,
    costo DECIMAL(12,4) NOT NULL DEFAULT 0,
    INDEX idx_invci_compra (compra_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await ejecutar(`CREATE TABLE IF NOT EXISTS inv_movimientos (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    negocio_id INT UNSIGNED NOT NULL,
    sucursal_id INT UNSIGNED NOT NULL,
    insumo_id INT UNSIGNED NOT NULL,
    tipo ENUM('compra','merma','conteo','ajuste','traspaso_entra','traspaso_sale','consumo') NOT NULL,
    cantidad DECIMAL(14,3) NOT NULL,
    costo DECIMAL(12,4) NOT NULL DEFAULT 0,
    motivo VARCHAR(30) NULL,
    nota VARCHAR(255) NULL,
    ref_id INT UNSIGNED NULL,
    usuario_id INT UNSIGNED NULL,
    creado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_invm_insumo (negocio_id, sucursal_id, insumo_id, creado_en),
    INDEX idx_invm_tipo (negocio_id, sucursal_id, tipo, creado_en)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  // Los carriles de cocina (con categorías y platillos sueltos) se guardan como JSON en ajustes: necesita más espacio que 100 letras.
  await ejecutar('ALTER TABLE ajustes MODIFY valor TEXT NOT NULL').catch((e) => console.warn('No se pudo ampliar ajustes.valor:', (e as Error).message));
  // Unidades propias de cada empresa (además de las estándar): se registran al guardar un insumo con una unidad nueva.
  await ejecutar('ALTER TABLE inv_insumos MODIFY unidad VARCHAR(20) NOT NULL DEFAULT \'pza\'');
  await ejecutar(`CREATE TABLE IF NOT EXISTS inv_unidades (
    negocio_id INT UNSIGNED NOT NULL,
    nombre VARCHAR(20) NOT NULL,
    PRIMARY KEY (negocio_id, nombre)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await asegurarColumna('inv_unidades', 'familia', "VARCHAR(5) NULL");
  await asegurarColumna('inv_unidades', 'factor', 'DECIMAL(16,6) NULL');
  // Orden propio de los tipos de modificador en un platillo (si no hay filas, se usa el orden estándar de Modificadores).
  await ejecutar(`CREATE TABLE IF NOT EXISTS producto_grupo_orden (
    producto_id INT UNSIGNED NOT NULL,
    grupo VARCHAR(80) NOT NULL,
    orden INT NOT NULL DEFAULT 0,
    PRIMARY KEY (producto_id, grupo)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  // Lo mismo por categoría de platillos: vale para sus platillos que no tengan un orden propio.
  await ejecutar(`CREATE TABLE IF NOT EXISTS categoria_grupo_orden (
    categoria_id INT UNSIGNED NOT NULL,
    grupo VARCHAR(80) NOT NULL,
    orden INT NOT NULL DEFAULT 0,
    PRIMARY KEY (categoria_id, grupo)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  // Alcance del insumo: sucursal_id NULL = general (lo creó el administrador de la empresa y aparece en todas las sucursales);
  // con valor = lo creó el administrador de esa sucursal. `estandar`/`factor_estandar`: la unidad natural compatible (g, ml, pza)
  // y cuántas de ellas vale una unidad madre, para calcular siempre con las mismas unidades.
  await asegurarColumna('inv_insumos', 'sucursal_id', 'INT UNSIGNED NULL');
  await asegurarColumna('inv_insumos', 'creado_por', 'INT UNSIGNED NULL');
  await asegurarColumna('inv_insumos', 'estandar', 'VARCHAR(20) NULL');
  await asegurarColumna('inv_insumos', 'factor_estandar', 'DECIMAL(18,6) NOT NULL DEFAULT 1');
  await ejecutar(`UPDATE inv_insumos SET estandar = CASE
      WHEN unidad IN ('mg','g','kg','oz','lb') THEN 'g' WHEN unidad IN ('ml','cl','l','cdta','cda','taza') THEN 'ml' WHEN unidad IN ('pza','docena') THEN 'pza' ELSE unidad END,
    factor_estandar = CASE unidad WHEN 'mg' THEN 0.001 WHEN 'kg' THEN 1000 WHEN 'oz' THEN 28.3495 WHEN 'lb' THEN 453.592 WHEN 'cl' THEN 10 WHEN 'l' THEN 1000 WHEN 'cdta' THEN 5 WHEN 'cda' THEN 15 WHEN 'taza' THEN 240 WHEN 'docena' THEN 12 ELSE 1 END
    WHERE estandar IS NULL`);
  await ejecutar(`CREATE TABLE IF NOT EXISTS inv_insumo_off (
    insumo_id INT UNSIGNED NOT NULL,
    sucursal_id INT UNSIGNED NOT NULL,
    PRIMARY KEY (insumo_id, sucursal_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  // Categorías de insumos (Carnes, Abarrotes, Lácteos…): el insumo guarda el nombre en inv_insumos.categoria.
  await ejecutar(`CREATE TABLE IF NOT EXISTS inv_categorias (
    negocio_id INT UNSIGNED NOT NULL,
    nombre VARCHAR(40) NOT NULL,
    orden INT NOT NULL DEFAULT 0,
    PRIMARY KEY (negocio_id, nombre)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  // Presentaciones de compra de un insumo (caja, costal, paquete…): `factor` = cuántas unidades madre trae una presentación.
  await ejecutar(`CREATE TABLE IF NOT EXISTS inv_presentaciones (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    negocio_id INT UNSIGNED NOT NULL,
    insumo_id INT UNSIGNED NOT NULL,
    nombre VARCHAR(40) NOT NULL,
    factor DECIMAL(16,4) NOT NULL,
    detalle VARCHAR(80) NULL,
    precio DECIMAL(12,2) NULL,
    INDEX idx_invpres_insumo (insumo_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  // Recetas: insumos que gasta un platillo por porción, y lo que suma o resta un modificador (cantidad en la unidad del insumo).
  await ejecutar(`CREATE TABLE IF NOT EXISTS inv_recetas (
    producto_id INT UNSIGNED NOT NULL,
    insumo_id INT UNSIGNED NOT NULL,
    cantidad DECIMAL(14,3) NOT NULL,
    PRIMARY KEY (producto_id, insumo_id),
    INDEX idx_invrec_insumo (insumo_id),
    CONSTRAINT fk_invrec_prod FOREIGN KEY (producto_id) REFERENCES productos(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await ejecutar(`CREATE TABLE IF NOT EXISTS inv_receta_extras (
    extra_id INT UNSIGNED NOT NULL,
    insumo_id INT UNSIGNED NOT NULL,
    modo ENUM('suma','resta') NOT NULL DEFAULT 'suma',
    cantidad DECIMAL(14,3) NOT NULL,
    PRIMARY KEY (extra_id, insumo_id),
    INDEX idx_invrecx_insumo (insumo_id),
    CONSTRAINT fk_invrecx_extra FOREIGN KEY (extra_id) REFERENCES extras(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  // Recetas v2: unidad y % de merma por ingrediente, receta propia por sucursal, preparaciones (sub-recetas), lotes con caducidad y consumo por pedido
  await asegurarColumna('inv_recetas', 'unidad', 'VARCHAR(20) NULL');
  await asegurarColumna('inv_recetas', 'merma', 'DECIMAL(5,2) NOT NULL DEFAULT 0');
  await asegurarColumna('inv_receta_extras', 'unidad', 'VARCHAR(20) NULL');
  await asegurarColumna('inv_insumos', 'preparacion', 'TINYINT(1) NOT NULL DEFAULT 0');
  // Preparados con existencia propia: se producen desde los crudos (Producción) y al vender se descuentan de lo ya preparado
  await asegurarColumna('inv_insumos', 'con_existencia', 'TINYINT(1) NOT NULL DEFAULT 0');
  const tipoMov = await tipoColumna('inv_movimientos', 'tipo');
  if (tipoMov !== null && !tipoMov.includes('produccion')) {
    await ejecutar("ALTER TABLE inv_movimientos MODIFY tipo ENUM('compra','merma','conteo','ajuste','traspaso_entra','traspaso_sale','consumo','produccion') NOT NULL");
  }
  // Avisos de resurtido que hace el personal desde Cocina («poco» / «se acabó»); se cierran al recibir una compra del insumo
  await ejecutar(`CREATE TABLE IF NOT EXISTS inv_avisos (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    negocio_id INT UNSIGNED NOT NULL,
    sucursal_id INT UNSIGNED NOT NULL,
    insumo_id INT UNSIGNED NOT NULL,
    nivel ENUM('poco','agotado') NOT NULL DEFAULT 'poco',
    usuario_id INT UNSIGNED NULL,
    estado ENUM('abierto','atendido','descartado') NOT NULL DEFAULT 'abierto',
    creado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    cerrado_en DATETIME NULL,
    INDEX idx_invavi_suc (negocio_id, sucursal_id, estado),
    INDEX idx_invavi_ins (insumo_id, sucursal_id, estado)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  // Agotados de cada día: quién lo marcó y qué se acabó (lo indica Cocina). Alimenta Resurtir, «Por comprar» y el cierre de la sucursal.
  await asegurarColumna('inv_avisos', 'motivo', 'VARCHAR(120) NULL');
  await asegurarColumna('combo_sucursales', 'agotado_fecha', 'DATE NULL');
  await ejecutar(`CREATE TABLE IF NOT EXISTS agotados_registro (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    negocio_id INT UNSIGNED NOT NULL,
    sucursal_id INT UNSIGNED NOT NULL,
    tipo ENUM('producto','combo') NOT NULL,
    item_id INT UNSIGNED NOT NULL,
    nombre VARCHAR(100) NOT NULL,
    fecha DATE NOT NULL,
    marcado_por INT UNSIGNED NULL,
    marcado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    reactivado_en DATETIME NULL,
    estado ENUM('pendiente','resuelto') NOT NULL DEFAULT 'pendiente',
    causa ENUM('insumos','solo_platillo') NULL,
    insumos TEXT NULL,
    indicado_por INT UNSIGNED NULL,
    indicado_en DATETIME NULL,
    UNIQUE KEY uq_agotado_dia (sucursal_id, tipo, item_id, fecha),
    INDEX idx_agotado_pend (negocio_id, sucursal_id, estado)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await ejecutar(`CREATE TABLE IF NOT EXISTS agotados_insumos (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    negocio_id INT UNSIGNED NOT NULL,
    sucursal_id INT UNSIGNED NOT NULL,
    insumo_id INT UNSIGNED NOT NULL,
    fecha DATE NOT NULL,
    marcado_por INT UNSIGNED NULL,
    marcado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    reactivado_en DATETIME NULL,
    UNIQUE KEY uq_agot_insumo_dia (sucursal_id, insumo_id, fecha)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await ejecutar(`CREATE TABLE IF NOT EXISTS inv_producciones (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    negocio_id INT UNSIGNED NOT NULL,
    sucursal_id INT UNSIGNED NOT NULL,
    insumo_id INT UNSIGNED NOT NULL,
    cantidad DECIMAL(14,3) NOT NULL,
    tandas DECIMAL(14,4) NOT NULL,
    costo_total DECIMAL(14,4) NOT NULL DEFAULT 0,
    costo_unit DECIMAL(14,4) NOT NULL DEFAULT 0,
    usuario_id INT UNSIGNED NULL,
    nota VARCHAR(255) NULL,
    creado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_invprod_ins (negocio_id, sucursal_id, insumo_id, creado_en),
    INDEX idx_invprod_fecha (negocio_id, sucursal_id, creado_en)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await asegurarColumna('inv_insumos', 'rendimiento', 'DECIMAL(14,3) NULL');
  await asegurarColumna('inv_insumos', 'rend_aprox', 'TINYINT(1) NOT NULL DEFAULT 0');
  await asegurarColumna('inv_insumos', 'vida_util', 'INT UNSIGNED NULL');
  await asegurarColumna('inv_insumos', 'vida_abierto', 'INT UNSIGNED NULL');          // días de vida una vez abierto el envase
  await asegurarColumna('inv_insumos', 'paquete', 'DECIMAL(14,3) NULL');              // contenido de un envase, en la unidad del insumo (lata 400 g → 0.4 kg)
  await asegurarColumna('inv_insumos', 'densidad', 'DECIMAL(10,4) NULL');   // g por ml: une peso con volumen
  await asegurarColumna('inv_insumos', 'equiv', 'TEXT NULL');                // equivalencias propias del insumo: {"caja":["peso",400]}
  await asegurarColumna('inv_insumos', 'pieza_gramos', 'DECIMAL(12,3) NULL');         // peso promedio de una pieza (1 pza ≈ X g)
  await asegurarColumna('inv_compra_items', 'caduca', 'DATE NULL');
  await ejecutar(`CREATE TABLE IF NOT EXISTS inv_receta_sucursal (
    producto_id INT UNSIGNED NOT NULL,
    sucursal_id INT UNSIGNED NOT NULL,
    insumo_id INT UNSIGNED NOT NULL,
    cantidad DECIMAL(14,3) NOT NULL,
    unidad VARCHAR(20) NULL,
    merma DECIMAL(5,2) NOT NULL DEFAULT 0,
    PRIMARY KEY (producto_id, sucursal_id, insumo_id),
    INDEX idx_invrecs_suc (sucursal_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await ejecutar(`CREATE TABLE IF NOT EXISTS inv_prep_lineas (
    prep_id INT UNSIGNED NOT NULL,
    insumo_id INT UNSIGNED NOT NULL,
    cantidad DECIMAL(14,3) NOT NULL,
    unidad VARCHAR(20) NULL,
    merma DECIMAL(5,2) NOT NULL DEFAULT 0,
    PRIMARY KEY (prep_id, insumo_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await ejecutar(`CREATE TABLE IF NOT EXISTS inv_lotes (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    negocio_id INT UNSIGNED NOT NULL,
    sucursal_id INT UNSIGNED NOT NULL,
    insumo_id INT UNSIGNED NOT NULL,
    cantidad_inicial DECIMAL(14,3) NOT NULL,
    cantidad DECIMAL(14,3) NOT NULL,
    costo DECIMAL(12,4) NOT NULL DEFAULT 0,
    caduca DATE NULL,
    compra_id INT UNSIGNED NULL,
    creado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_invlote_ins (negocio_id, sucursal_id, insumo_id, caduca),
    INDEX idx_invlote_cad (negocio_id, sucursal_id, caduca)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await asegurarColumna('inv_lotes', 'abierto_en', 'DATE NULL');   // después del CREATE: en bases sin la tabla fallaba el arranque
  // Inventario v3: SKU, ubicación, temporada, control básico y merma por defecto en el insumo; proveedor/marca/SKU/% útil por presentación; flete, descuento e IVA por compra
  // Control por envase (beta): se activa por insumo. Lo que ya tenía envase y vida «una vez abierto» sigue funcionando, así que se enciende solo la primera vez.
  const yaHabiaEnvases = Number((await fila("SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'inv_insumos' AND COLUMN_NAME = 'envases'", []))?.['n']) > 0;
  await asegurarColumna('inv_insumos', 'envases', 'TINYINT(1) NOT NULL DEFAULT 0');
  if (!yaHabiaEnvases) {
    await ejecutar('UPDATE inv_insumos SET envases = 1 WHERE paquete > 0 AND vida_abierto > 0');
    await ejecutar("INSERT IGNORE INTO ajustes (negocio_id, clave, valor) SELECT DISTINCT negocio_id, 'inventario_envases', '1' FROM inv_insumos WHERE envases = 1");
  }
  await asegurarColumna('inv_insumos', 'sku', 'VARCHAR(40) NULL');
  await asegurarColumna('inv_insumos', 'ubicacion', 'VARCHAR(40) NULL');
  await asegurarColumna('inv_insumos', 'temp_ini', 'TINYINT UNSIGNED NULL');       // mes (1-12) en que empieza la temporada; NULL = todo el año
  await asegurarColumna('inv_insumos', 'temp_fin', 'TINYINT UNSIGNED NULL');
  await asegurarColumna('inv_insumos', 'control', "VARCHAR(10) NOT NULL DEFAULT 'exacto'");   // 'basico' = no se descuenta por receta ni se cuenta (sal, aceite de freír…)
  await asegurarColumna('inv_insumos', 'merma_pct', 'DECIMAL(5,2) NOT NULL DEFAULT 0');       // merma de limpieza por defecto al usarlo en una receta
  await asegurarColumna('inv_presentaciones', 'proveedor_id', 'INT UNSIGNED NULL');
  await asegurarColumna('inv_presentaciones', 'marca', 'VARCHAR(60) NULL');
  await asegurarColumna('inv_presentaciones', 'sku', 'VARCHAR(40) NULL');             // código de barras o clave del proveedor
  await asegurarColumna('inv_presentaciones', 'util_pct', 'DECIMAL(5,2) NULL');       // % aprovechable (lata 250 g con 72 % escurrido)
  await asegurarColumna('inv_compras', 'flete', 'DECIMAL(12,2) NOT NULL DEFAULT 0');
  await asegurarColumna('inv_compras', 'descuento', 'DECIMAL(12,2) NOT NULL DEFAULT 0');
  await asegurarColumna('inv_compras', 'iva_pct', 'DECIMAL(5,2) NOT NULL DEFAULT 0');  // IVA acreditable incluido en los precios capturados
  // Seguimiento del pedido a proveedor: Por enviar (pedida) → Enviado → Confirmado → Recibido (o Cancelado), con su bitácora
  const tipoEstadoCompra = await tipoColumna('inv_compras', 'estado');
  if (tipoEstadoCompra !== null && !tipoEstadoCompra.includes('enviada')) {
    await ejecutar("ALTER TABLE inv_compras MODIFY estado ENUM('pedida','enviada','confirmada','recibida','cancelada') NOT NULL DEFAULT 'recibida'");
  }
  await asegurarColumna('inv_compras', 'canal', 'VARCHAR(20) NULL');                 // whatsapp · pdf · correo · otro
  await asegurarColumna('inv_compras', 'enviada_en', 'DATETIME NULL');
  await asegurarColumna('inv_compras', 'confirmada_en', 'DATETIME NULL');
  await asegurarColumna('inv_compras', 'llegada_estimada', 'DATE NULL');
  await ejecutar(`CREATE TABLE IF NOT EXISTS inv_compra_eventos (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    compra_id INT UNSIGNED NOT NULL,
    tipo VARCHAR(20) NOT NULL,
    detalle VARCHAR(120) NULL,
    usuario_id INT UNSIGNED NULL,
    creado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_invce_compra (compra_id, id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await asegurarColumna('inv_compra_items', 'presentacion_id', 'INT UNSIGNED NULL');
  await asegurarColumna('inv_compra_items', 'costo_real', 'DECIMAL(12,4) NULL');      // costo por unidad ya con flete, descuento e IVA
  await ejecutar(`CREATE TABLE IF NOT EXISTS inv_ubicaciones (
    negocio_id INT UNSIGNED NOT NULL,
    nombre VARCHAR(40) NOT NULL,
    PRIMARY KEY (negocio_id, nombre)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await ejecutar(`CREATE TABLE IF NOT EXISTS inv_consumo (
    orden_id INT UNSIGNED NOT NULL,
    item_id INT UNSIGNED NOT NULL,
    insumo_id INT UNSIGNED NOT NULL,
    sucursal_id INT UNSIGNED NOT NULL,
    cantidad DECIMAL(14,3) NOT NULL,
    PRIMARY KEY (item_id, insumo_id),
    INDEX idx_invcons_ord (orden_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  // Nombres con los que se conocía un insumo que se combinó con otro: las importaciones por Excel los reconocen y no vuelven a crear el duplicado.
  await ejecutar(`CREATE TABLE IF NOT EXISTS inv_insumo_alias (
    negocio_id INT UNSIGNED NOT NULL,
    alias_norm VARCHAR(80) NOT NULL,
    alias VARCHAR(80) NOT NULL,
    insumo_id INT UNSIGNED NOT NULL,
    PRIMARY KEY (negocio_id, alias_norm),
    INDEX idx_invalias_ins (insumo_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await ejecutar(`CREATE TABLE IF NOT EXISTS inv_consumo_firma (
    orden_id INT UNSIGNED NOT NULL PRIMARY KEY,
    firma VARCHAR(2000) NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

  // ---- Apertura y cierre de sucursal (conteo de inventario por jornada) ----
  // ---- Bitácora de actividad: solo se agrega, nunca se edita ni se borra (triggers) y cada registro encadena el código del anterior ----
  await ejecutar(`CREATE TABLE IF NOT EXISTS bitacora (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    negocio_id INT UNSIGNED NOT NULL,
    usuario_id INT UNSIGNED NULL,
    usuario_nombre VARCHAR(80) NULL,
    rol VARCHAR(12) NULL,
    sucursal_id INT UNSIGNED NULL,
    metodo VARCHAR(7) NOT NULL,
    ruta VARCHAR(120) NOT NULL,
    accion VARCHAR(60) NULL,
    entidad_id INT UNSIGNED NULL,
    resumen VARCHAR(255) NULL,
    estado SMALLINT UNSIGNED NOT NULL DEFAULT 200,
    ip VARCHAR(45) NULL,
    creado_en DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    hash_prev CHAR(64) NOT NULL,
    hash CHAR(64) NOT NULL,
    INDEX idx_bit_neg (negocio_id, creado_en),
    INDEX idx_bit_usr (negocio_id, usuario_id, creado_en),
    INDEX idx_bit_suc (negocio_id, sucursal_id, creado_en)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  // Detalle de cada cambio (qué área, qué tipo de cambio, qué se afectó y el antes/después): entra en el código de cada registro cuando existe
  await asegurarColumna('bitacora', 'area', 'VARCHAR(30) NULL');
  await asegurarColumna('bitacora', 'tipo', 'VARCHAR(10) NULL');
  await asegurarColumna('bitacora', 'detalle', 'TEXT NULL');
  for (const [nombre, evento] of [['bitacora_sin_cambios', 'UPDATE'], ['bitacora_sin_borrar', 'DELETE']] as const) {
    const t = await fila('SELECT COUNT(*) AS n FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE() AND TRIGGER_NAME = ?', [nombre]);
    if (Number(t?.['n']) === 0) {
      await ejecutar(`CREATE TRIGGER ${nombre} BEFORE ${evento} ON bitacora FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La bitácora no se puede modificar ni borrar.'`)
        .catch((e) => console.warn('No se pudo proteger la bitácora con triggers (la cadena de códigos sigue vigente):', (e as Error).message));
    }
  }
  await ejecutar(`CREATE TABLE IF NOT EXISTS usuario_permisos (
    usuario_id INT UNSIGNED NOT NULL,
    permiso VARCHAR(40) NOT NULL,
    PRIMARY KEY (usuario_id, permiso)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  // Por sucursal: insumo «crítico» = se cuenta en cada día de conteo; el resto rota por día de la semana (dia 0=domingo…6=sábado; NULL = automático).
  await ejecutar(`CREATE TABLE IF NOT EXISTS inv_jornada_insumo (
    negocio_id INT UNSIGNED NOT NULL,
    sucursal_id INT UNSIGNED NOT NULL,
    insumo_id INT UNSIGNED NOT NULL,
    critico TINYINT(1) NOT NULL DEFAULT 0,
    dia TINYINT NULL,
    PRIMARY KEY (sucursal_id, insumo_id),
    INDEX idx_jins_neg (negocio_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await ejecutar(`CREATE TABLE IF NOT EXISTS inv_jornada_cfg (
    negocio_id INT UNSIGNED NOT NULL,
    sucursal_id INT UNSIGNED NOT NULL,
    activo TINYINT(1) NOT NULL DEFAULT 0,
    frecuencia ENUM('diaria','cada_n','semanal') NOT NULL DEFAULT 'diaria',
    cada_n TINYINT UNSIGNED NOT NULL DEFAULT 2,
    dia_semana TINYINT NOT NULL DEFAULT 0,
    rotativo TINYINT(1) NOT NULL DEFAULT 1,
    ancla DATE NULL,
    PRIMARY KEY (negocio_id, sucursal_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await asegurarColumna('inv_jornada_cfg', 'dias_semana', "VARCHAR(13) NOT NULL DEFAULT ''");   // días de conteo (0-6, separados por coma); vacío = el de dia_semana
  await ejecutar(`CREATE TABLE IF NOT EXISTS inv_jornadas (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    negocio_id INT UNSIGNED NOT NULL,
    sucursal_id INT UNSIGNED NOT NULL,
    fecha DATE NOT NULL,
    apertura_en DATETIME NULL,
    apertura_por INT UNSIGNED NULL,
    apertura_ajustes SMALLINT UNSIGNED NOT NULL DEFAULT 0,
    cierre_en DATETIME NULL,
    cierre_por INT UNSIGNED NULL,
    cierre_contados SMALLINT UNSIGNED NOT NULL DEFAULT 0,
    cierre_difs SMALLINT UNSIGNED NOT NULL DEFAULT 0,
    cierre_valor DECIMAL(12,2) NOT NULL DEFAULT 0,
    UNIQUE KEY uq_jornada (sucursal_id, fecha),
    INDEX idx_jornada_neg (negocio_id, fecha)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
}
