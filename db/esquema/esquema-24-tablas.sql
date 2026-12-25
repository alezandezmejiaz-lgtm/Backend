-- NO EJECUTADO. Esquema completo de 24 tablas y 8 ENUM (TSK-185); copia del esquema propuesto aprobado en diseno por el propietario.
-- Requiere autorizacion expresa del propietario antes de ejecutarse en MySQL; este archivo no se aplica desde el codigo ni desde las pruebas.

-- PROPUESTA NO EJECUTADA. No forma parte del DERCAS ni del SQL aprobado de 21 tablas.
-- Requiere autorizacion expresa del propietario antes de ejecutarse en MySQL.
-- Requiere MySQL 8.0.16 o superior para aplicar las restricciones CHECK (el DERCAS declara MySQL 8.4+).
-- Base: DERCAS v3.2, seccion 7.4.3 (21 tablas, 8 ENUM). Cambios propuestos: 3 tablas nuevas y columnas nulables en productos, pedido_detalles y venta_detalles.
-- Referencia: docs/propuestas/propuesta-ampliacion-de-esquema-costos-iva-gastos.md (TSK-165).

CREATE DATABASE IF NOT EXISTS licoreria_junin_currinchero_v32 CHARACTER SET utf8mb4
COLLATE utf8mb4_0900_ai_ci;
USE licoreria_junin_currinchero_v32;

CREATE TABLE IF NOT EXISTS roles (
id_rol BIGINT AUTO_INCREMENT PRIMARY KEY, nombre VARCHAR(50) NOT NULL UNIQUE,
descripcion VARCHAR(255), created_at DATETIME, updated_at DATETIME
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS usuarios (
id_usuario BIGINT AUTO_INCREMENT PRIMARY KEY, id_rol BIGINT NOT NULL,
nombre_completo VARCHAR(150) NOT NULL, correo VARCHAR(150) NOT NULL UNIQUE,
telefono VARCHAR(20),
password_hash VARCHAR(255) NOT NULL, fecha_nacimiento DATE,
estado ENUM( 'activo', 'inactivo', 'bloqueado'
) NOT NULL DEFAULT 'activo',
nota_administrativa TEXT NULL,
created_at DATETIME, updated_at DATETIME,
CONSTRAINT fk_usuarios_roles FOREIGN KEY (id_rol) REFERENCES roles(id_rol)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS permisos (
id_permiso BIGINT AUTO_INCREMENT PRIMARY KEY, codigo VARCHAR(100) NOT NULL UNIQUE,
descripcion VARCHAR(255), created_at DATETIME, updated_at DATETIME
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS rol_permisos ( id_rol BIGINT NOT NULL,
id_permiso BIGINT NOT NULL,
PRIMARY KEY (id_rol, id_permiso),
CONSTRAINT fk_rp_roles FOREIGN KEY (id_rol) REFERENCES roles(id_rol),
CONSTRAINT fk_rp_permisos FOREIGN KEY (id_permiso) REFERENCES permisos(id_permiso)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS categorias (
id_categoria BIGINT AUTO_INCREMENT PRIMARY KEY, nombre VARCHAR(100) NOT NULL UNIQUE,
descripcion TEXT, imagen_url VARCHAR(500),
activo BOOLEAN NOT NULL DEFAULT TRUE,
created_at DATETIME, updated_at DATETIME
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS productos (
id_producto BIGINT AUTO_INCREMENT PRIMARY KEY,
id_categoria BIGINT NOT NULL, nombre VARCHAR(150) NOT NULL,
descripcion TEXT, marca VARCHAR(100),
presentacion VARCHAR(100), precio DECIMAL(12,2) NOT NULL,
imagen_url VARCHAR(500),
activo BOOLEAN NOT NULL DEFAULT TRUE,
costo_adquisicion DECIMAL(12,2) NULL,
procedencia VARCHAR(100) NULL,
created_at DATETIME, updated_at DATETIME,
CONSTRAINT ck_producto_precio CHECK (precio >= 0),
CONSTRAINT ck_producto_costo CHECK (costo_adquisicion IS NULL OR costo_adquisicion >= 0),
CONSTRAINT fk_productos_categorias FOREIGN KEY (id_categoria) REFERENCES categorias(id_categoria)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS inventarios (
id_inventario BIGINT AUTO_INCREMENT PRIMARY KEY, id_producto BIGINT NOT NULL UNIQUE,
stock_actual INT NOT NULL DEFAULT 0, stock_minimo INT NOT NULL DEFAULT 0, created_at DATETIME,
updated_at DATETIME,
CONSTRAINT ck_inventario_stock CHECK (
stock_actual >= 0
AND stock_minimo >= 0
),
CONSTRAINT fk_inventarios_productos FOREIGN KEY (id_producto) REFERENCES productos(id_producto)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS movimientos_inventario ( id_movimiento BIGINT AUTO_INCREMENT PRIMARY KEY, id_producto BIGINT NOT NULL,
id_usuario BIGINT NULL, tipo ENUM(
'entrada', 'salida',
'ajuste',
'venta', 'reversion'
) NOT NULL,
cantidad_cambio INT NOT NULL, motivo VARCHAR(255), referencia_tipo VARCHAR(40), referencia_id BIGINT,
fecha DATETIME NOT NULL,
created_at DATETIME, updated_at DATETIME,
CONSTRAINT ck_movimiento_cantidad CHECK (cantidad_cambio <> 0),
CONSTRAINT fk_mov_producto FOREIGN KEY (id_producto) REFERENCES productos(id_producto),
CONSTRAINT fk_mov_usuario FOREIGN KEY (id_usuario) REFERENCES usuarios(id_usuario)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS direcciones (
id_direccion BIGINT AUTO_INCREMENT PRIMARY KEY, id_usuario BIGINT NOT NULL,
direccion VARCHAR(255) NOT NULL, referencia VARCHAR(255),
latitud DECIMAL(10,8) NULL,
longitud DECIMAL(11,8) NULL,
principal BOOLEAN NOT NULL DEFAULT FALSE,
created_at DATETIME, updated_at DATETIME,
CONSTRAINT ck_direcciones_coordenadas CHECK (
    (latitud IS NULL AND longitud IS NULL)
    OR (latitud IS NOT NULL AND longitud IS NOT NULL
        AND latitud BETWEEN -90 AND 90
        AND longitud BETWEEN -180 AND 180)
),
CONSTRAINT fk_direcciones_usuario FOREIGN KEY (id_usuario) REFERENCES usuarios(id_usuario)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS pedidos (
id_pedido BIGINT AUTO_INCREMENT PRIMARY KEY,
id_usuario BIGINT NOT NULL, id_direccion BIGINT NULL,
codigo VARCHAR(40) NOT NULL UNIQUE,
estado ENUM( 'pendiente', 'confirmado',
'en_preparacion', 'preparado', 'entregado', 'cancelado'
) NOT NULL DEFAULT 'pendiente', modalidad_entrega ENUM(
'retiro', 'domicilio'
) NOT NULL,
subtotal DECIMAL(12,2) NOT NULL,
costo_entrega DECIMAL(12,2) NOT NULL DEFAULT 0, total DECIMAL(12,2) NOT NULL,
observaciones TEXT,
fecha_pedido DATETIME NOT NULL, created_at DATETIME,
updated_at DATETIME,
CONSTRAINT ck_pedidos_montos CHECK (
subtotal >= 0
AND costo_entrega >= 0 AND total >= 0
),
CONSTRAINT fk_pedidos_usuario FOREIGN KEY (id_usuario) REFERENCES usuarios(id_usuario),
CONSTRAINT fk_pedidos_direccion
FOREIGN KEY (id_direccion) REFERENCES direcciones(id_direccion)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS pedido_detalles ( id_detalle_pedido BIGINT AUTO_INCREMENT PRIMARY KEY, id_pedido BIGINT NOT NULL,
id_producto BIGINT NOT NULL, cantidad INT NOT NULL,
precio_unitario DECIMAL(12,2) NOT NULL, subtotal DECIMAL(12,2) NOT NULL,
costo_unitario DECIMAL(12,2) NULL,
iva_tarifa DECIMAL(5,2) NULL,
iva_monto DECIMAL(12,2) NULL,
created_at DATETIME, updated_at DATETIME,
CONSTRAINT ck_pedido_detalle CHECK (
cantidad > 0
AND precio_unitario >= 0 AND subtotal >= 0
),
CONSTRAINT ck_pd_costo_iva CHECK (
(costo_unitario IS NULL OR costo_unitario >= 0)
AND ((iva_tarifa IS NULL) = (iva_monto IS NULL))
AND (iva_tarifa IS NULL OR (iva_tarifa BETWEEN 0 AND 100 AND iva_monto BETWEEN 0 AND subtotal))
),
CONSTRAINT fk_pd_pedido FOREIGN KEY (id_pedido) REFERENCES pedidos(id_pedido),
CONSTRAINT fk_pd_producto FOREIGN KEY (id_producto)
REFERENCES productos(id_producto)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS ventas (
id_venta BIGINT AUTO_INCREMENT PRIMARY KEY,
id_pedido BIGINT NULL UNIQUE, id_usuario_registro BIGINT NOT NULL, numero_venta VARCHAR(40) NOT NULL UNIQUE, fecha DATETIME NOT NULL,
total DECIMAL(12,2) NOT NULL,
estado ENUM( 'registrada', 'anulada'
) NOT NULL DEFAULT 'registrada', created_at DATETIME, updated_at DATETIME,
CONSTRAINT ck_venta_total CHECK (total >= 0),
CONSTRAINT fk_ventas_pedido
FOREIGN KEY (id_pedido) REFERENCES pedidos(id_pedido),
CONSTRAINT fk_ventas_usuario FOREIGN KEY (id_usuario_registro) REFERENCES usuarios(id_usuario)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS venta_detalles ( id_detalle_venta BIGINT AUTO_INCREMENT PRIMARY KEY, id_venta BIGINT NOT NULL,
id_producto BIGINT NOT NULL, cantidad INT NOT NULL,
precio_unitario DECIMAL(12,2) NOT NULL, subtotal DECIMAL(12,2) NOT NULL,
costo_unitario DECIMAL(12,2) NULL,
iva_tarifa DECIMAL(5,2) NULL,
iva_monto DECIMAL(12,2) NULL,
created_at DATETIME, updated_at DATETIME,
CONSTRAINT ck_venta_detalle CHECK (
cantidad > 0
AND precio_unitario >= 0 AND subtotal >= 0
),
CONSTRAINT ck_vd_costo_iva CHECK (
(costo_unitario IS NULL OR costo_unitario >= 0)
AND ((iva_tarifa IS NULL) = (iva_monto IS NULL))
AND (iva_tarifa IS NULL OR (iva_tarifa BETWEEN 0 AND 100 AND iva_monto BETWEEN 0 AND subtotal))
),
CONSTRAINT fk_vd_venta FOREIGN KEY (id_venta) REFERENCES ventas(id_venta),
CONSTRAINT fk_vd_producto FOREIGN KEY (id_producto)
REFERENCES productos(id_producto)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS pagos (
id_pago BIGINT AUTO_INCREMENT PRIMARY KEY,
id_pedido BIGINT NULL, id_venta BIGINT NULL, metodo ENUM(
'efectivo', 'banca_movil'
) NOT NULL,
monto DECIMAL(12,2) NOT NULL,
estado ENUM( 'pendiente', 'en_verificacion', 'confirmado', 'rechazado'
) NOT NULL DEFAULT 'pendiente', referencia VARCHAR(100), fecha_pago DATETIME, id_verificador BIGINT NULL, created_at DATETIME, updated_at DATETIME,
CONSTRAINT ck_pago_monto CHECK (monto > 0),
CONSTRAINT ck_pago_xor CHECK (
(
id_pedido IS NOT NULL AND id_venta IS NULL
)
OR (
id_pedido IS NULL
AND id_venta IS NOT NULL
)
),
CONSTRAINT fk_pago_pedido FOREIGN KEY (id_pedido) REFERENCES pedidos(id_pedido),
CONSTRAINT fk_pago_venta FOREIGN KEY (id_venta)
REFERENCES ventas(id_venta),
CONSTRAINT fk_pago_verificador FOREIGN KEY (id_verificador) REFERENCES usuarios(id_usuario)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS comprobantes_pago ( id_comprobante BIGINT AUTO_INCREMENT PRIMARY KEY, id_pago BIGINT NOT NULL,
archivo_url VARCHAR(500) NOT NULL, tipo_archivo VARCHAR(50), fecha_carga DATETIME NOT NULL, created_at DATETIME,
updated_at DATETIME,
CONSTRAINT fk_comprobante_pago FOREIGN KEY (id_pago) REFERENCES pagos(id_pago)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS historial_estados_pedido ( id_historial BIGINT AUTO_INCREMENT PRIMARY KEY, id_pedido BIGINT NOT NULL,
id_usuario BIGINT NULL, estado_anterior VARCHAR(40), estado_nuevo VARCHAR(40) NOT NULL, motivo TEXT,
fecha_cambio DATETIME NOT NULL, created_at DATETIME,
updated_at DATETIME,
CONSTRAINT fk_historial_pedido FOREIGN KEY (id_pedido) REFERENCES pedidos(id_pedido),
CONSTRAINT fk_historial_usuario FOREIGN KEY (id_usuario) REFERENCES usuarios(id_usuario)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS notificaciones ( id_notificacion BIGINT AUTO_INCREMENT PRIMARY KEY,
id_usuario BIGINT NOT NULL, titulo VARCHAR(150) NOT NULL,
mensaje TEXT NOT NULL, tipo VARCHAR(50),
leida BOOLEAN NOT NULL DEFAULT FALSE, fecha DATETIME NOT NULL,
created_at DATETIME, updated_at DATETIME,
CONSTRAINT fk_notif_usuario FOREIGN KEY (id_usuario) REFERENCES usuarios(id_usuario)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS solicitudes_soporte ( id_solicitud BIGINT AUTO_INCREMENT PRIMARY KEY, id_usuario BIGINT NOT NULL,
id_pedido BIGINT NULL,
asunto VARCHAR(150) NOT NULL,
descripcion TEXT NOT NULL, estado ENUM(
'pendiente', 'en_atencion', 'resuelta'
) NOT NULL DEFAULT 'pendiente', id_asignado BIGINT NULL, created_at DATETIME, updated_at DATETIME,
CONSTRAINT fk_soporte_usuario FOREIGN KEY (id_usuario) REFERENCES usuarios(id_usuario),
CONSTRAINT fk_soporte_pedido FOREIGN KEY (id_pedido) REFERENCES pedidos(id_pedido),
CONSTRAINT fk_soporte_asignado FOREIGN KEY (id_asignado) REFERENCES usuarios(id_usuario)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS respuestas_soporte ( id_respuesta BIGINT AUTO_INCREMENT PRIMARY KEY, id_solicitud BIGINT NOT NULL,
id_usuario BIGINT NOT NULL, mensaje TEXT NOT NULL, fecha DATETIME NOT NULL,
created_at DATETIME, updated_at DATETIME,
CONSTRAINT fk_respuesta_solicitud FOREIGN KEY (id_solicitud)
REFERENCES solicitudes_soporte(id_solicitud),
CONSTRAINT fk_respuesta_usuario FOREIGN KEY (id_usuario) REFERENCES usuarios(id_usuario)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS configuracion_negocio ( id_configuracion BIGINT AUTO_INCREMENT PRIMARY KEY, nombre_comercial VARCHAR(150) NOT NULL,
direccion VARCHAR(255), telefono VARCHAR(20), horarios_json JSON, modalidades_json JSON, metodos_pago_json JSON, datos_bancarios_json JSON, stock_minimo_default INT, created_at DATETIME, updated_at DATETIME,
CONSTRAINT ck_config_stock CHECK (
stock_minimo_default IS NULL OR stock_minimo_default >= 0
)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS auditorias (
id_auditoria BIGINT AUTO_INCREMENT PRIMARY KEY, id_usuario BIGINT NULL,
accion VARCHAR(100) NOT NULL, entidad VARCHAR(100) NOT NULL,
id_registro BIGINT,
fecha DATETIME NOT NULL,
detalle JSON, created_at DATETIME, updated_at DATETIME,
CONSTRAINT fk_auditoria_usuario FOREIGN KEY (id_usuario) REFERENCES usuarios(id_usuario)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS tarifas_iva (
id_tarifa_iva BIGINT AUTO_INCREMENT PRIMARY KEY,
tarifa DECIMAL(5,2) NOT NULL,
vigente_desde DATE NOT NULL,
descripcion VARCHAR(150) NULL,
created_at DATETIME, updated_at DATETIME,
CONSTRAINT uq_tarifa_iva_desde UNIQUE (vigente_desde),
CONSTRAINT ck_tarifa_iva CHECK (tarifa >= 0 AND tarifa <= 100)
) ENGINE=InnoDB;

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

SELECT COUNT(*) AS total_tablas
FROM information_schema.tables WHERE table_schema = DATABASE()
AND table_type = 'BASE TABLE';
