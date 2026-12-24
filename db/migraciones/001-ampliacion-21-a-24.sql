-- NO EJECUTADO. Migracion versionada 001 del esquema aprobado de 21 tablas al de 24 tablas (TSK-185).
-- Requiere autorizacion expresa del propietario antes de ejecutarse en MySQL; este archivo no se aplica desde el codigo ni desde las pruebas.

-- PROPUESTA NO EJECUTADA. Migracion incremental del esquema aprobado (21 tablas) a la propuesta de 24 tablas.
-- Requiere autorizacion expresa del propietario y MySQL 8.0.16 o superior (CHECK). Ejecutar primero en una copia, nunca en la base real sin respaldo.
-- MySQL no admite ADD COLUMN IF NOT EXISTS: antes de cada bloque se comprueba con la consulta de verificacion indicada; si devuelve filas, el bloque ya esta aplicado.
-- Referencia: docs/propuestas/esquema-24-tablas-propuesto.sql y propuesta-ampliacion-de-esquema-costos-iva-gastos.md (TSK-165).

USE licoreria_junin_currinchero_v32;

-- Verificacion previa: debe devolver 21.
SELECT COUNT(*) AS total_tablas FROM information_schema.tables
WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE';

-- Bloque 1: productos (costo de adquisicion y procedencia).
-- Verificacion: SELECT column_name FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'productos' AND column_name IN ('costo_adquisicion','procedencia');
ALTER TABLE productos
  ADD COLUMN costo_adquisicion DECIMAL(12,2) NULL,
  ADD COLUMN procedencia VARCHAR(100) NULL,
  ADD CONSTRAINT ck_producto_costo CHECK (costo_adquisicion IS NULL OR costo_adquisicion >= 0);
-- Reversion: ALTER TABLE productos DROP CHECK ck_producto_costo, DROP COLUMN procedencia, DROP COLUMN costo_adquisicion;

-- Bloque 2: tarifas_iva.
CREATE TABLE IF NOT EXISTS tarifas_iva (
id_tarifa_iva BIGINT AUTO_INCREMENT PRIMARY KEY,
tarifa DECIMAL(5,2) NOT NULL,
vigente_desde DATE NOT NULL,
descripcion VARCHAR(150) NULL,
created_at DATETIME, updated_at DATETIME,
CONSTRAINT uq_tarifa_iva_desde UNIQUE (vigente_desde),
CONSTRAINT ck_tarifa_iva CHECK (tarifa >= 0 AND tarifa <= 100)
) ENGINE=InnoDB;
-- Reversion: DROP TABLE tarifas_iva;

-- Bloque 3: pedido_detalles (costo e IVA historicos por linea).
-- Verificacion: SELECT column_name FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'pedido_detalles' AND column_name IN ('costo_unitario','iva_tarifa','iva_monto');
ALTER TABLE pedido_detalles
  ADD COLUMN costo_unitario DECIMAL(12,2) NULL,
  ADD COLUMN iva_tarifa DECIMAL(5,2) NULL,
  ADD COLUMN iva_monto DECIMAL(12,2) NULL,
  ADD CONSTRAINT ck_pd_costo_iva CHECK ((costo_unitario IS NULL OR costo_unitario >= 0)
    AND ((iva_tarifa IS NULL) = (iva_monto IS NULL))
    AND (iva_tarifa IS NULL OR (iva_tarifa BETWEEN 0 AND 100 AND iva_monto BETWEEN 0 AND subtotal)));
-- Reversion: ALTER TABLE pedido_detalles DROP CHECK ck_pd_costo_iva, DROP COLUMN iva_monto, DROP COLUMN iva_tarifa, DROP COLUMN costo_unitario;

-- Bloque 4: venta_detalles (costo e IVA historicos por linea).
-- Verificacion: SELECT column_name FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'venta_detalles' AND column_name IN ('costo_unitario','iva_tarifa','iva_monto');
ALTER TABLE venta_detalles
  ADD COLUMN costo_unitario DECIMAL(12,2) NULL,
  ADD COLUMN iva_tarifa DECIMAL(5,2) NULL,
  ADD COLUMN iva_monto DECIMAL(12,2) NULL,
  ADD CONSTRAINT ck_vd_costo_iva CHECK ((costo_unitario IS NULL OR costo_unitario >= 0)
    AND ((iva_tarifa IS NULL) = (iva_monto IS NULL))
    AND (iva_tarifa IS NULL OR (iva_tarifa BETWEEN 0 AND 100 AND iva_monto BETWEEN 0 AND subtotal)));
-- Reversion: ALTER TABLE venta_detalles DROP CHECK ck_vd_costo_iva, DROP COLUMN iva_monto, DROP COLUMN iva_tarifa, DROP COLUMN costo_unitario;

-- Bloque 5: perdidas_inventario.
CREATE TABLE IF NOT EXISTS perdidas_inventario (
id_perdida BIGINT AUTO_INCREMENT PRIMARY KEY,
id_movimiento BIGINT NOT NULL,
id_producto BIGINT NOT NULL,
id_usuario BIGINT NOT NULL,
causa VARCHAR(20) NOT NULL,
cantidad INT NOT NULL,
costo_unitario DECIMAL(12,2) NOT NULL,
valor_perdida DECIMAL(12,2) NOT NULL,
observacion VARCHAR(255) NULL,
fecha DATETIME NOT NULL,
created_at DATETIME, updated_at DATETIME,
CONSTRAINT uq_perdida_movimiento UNIQUE (id_movimiento),
CONSTRAINT ck_perdida CHECK (causa IN ('danado','roto','caducado') AND cantidad > 0
AND costo_unitario >= 0 AND valor_perdida = ROUND(cantidad * costo_unitario, 2)),
CONSTRAINT fk_perdida_movimiento FOREIGN KEY (id_movimiento) REFERENCES movimientos_inventario(id_movimiento),
CONSTRAINT fk_perdida_producto FOREIGN KEY (id_producto) REFERENCES productos(id_producto),
CONSTRAINT fk_perdida_usuario FOREIGN KEY (id_usuario) REFERENCES usuarios(id_usuario)
) ENGINE=InnoDB;
-- Reversion: DROP TABLE perdidas_inventario;

-- Bloque 6: gastos_operativos.
CREATE TABLE IF NOT EXISTS gastos_operativos (
id_gasto BIGINT AUTO_INCREMENT PRIMARY KEY,
tipo VARCHAR(20) NOT NULL,
periodo_inicio DATE NOT NULL,
periodo_fin DATE NOT NULL,
monto DECIMAL(12,2) NOT NULL,
descripcion VARCHAR(255) NULL,
id_usuario BIGINT NOT NULL,
fecha_registro DATETIME NOT NULL,
created_at DATETIME, updated_at DATETIME,
CONSTRAINT ck_gasto CHECK (tipo IN ('combustible','transporte') AND monto > 0 AND periodo_fin >= periodo_inicio),
CONSTRAINT fk_gasto_usuario FOREIGN KEY (id_usuario) REFERENCES usuarios(id_usuario)
) ENGINE=InnoDB;
-- Reversion: DROP TABLE gastos_operativos;

-- Verificacion final: debe devolver 24.
SELECT COUNT(*) AS total_tablas FROM information_schema.tables
WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE';

-- Reversion completa: ejecutar las reversiones en orden inverso (bloque 6 a bloque 1). Las columnas nuevas son nulables y las tablas nuevas empiezan vacias, por lo que la reversion no pierde datos del esquema aprobado.
