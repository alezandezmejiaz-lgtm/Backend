-- NO EJECUTADO. Requiere autorizacion expresa del propietario, respaldo previo y que la migracion 001 (24 tablas) ya este aplicada.
-- Carga la fila de configuracion_negocio (horario oficial, modalidades, metodos de pago y datos bancarios de Banca movil) y los permisos del rol Administrador.
-- No inventa datos: direccion, telefono y tipo de cuenta quedan sin valor hasta que el propietario los proporcione.
-- Banca movil queda en false: se activa despues con PATCH /api/admin/configuracion cuando exista COMPROBANTES_DIR.


INSERT INTO configuracion_negocio (nombre_comercial, direccion, telefono, horarios_json, modalidades_json, metodos_pago_json, datos_bancarios_json, stock_minimo_default, created_at, updated_at)
SELECT
  'Licorería Junín Currinchero',
  NULL,
  NULL,
  JSON_OBJECT('zona', 'America/Guayaquil', 'dias', JSON_ARRAY(
    JSON_OBJECT('dia', 1, 'abre', '00:00', 'cierra', '24:00'),
    JSON_OBJECT('dia', 2, 'abre', '00:00', 'cierra', '24:00'),
    JSON_OBJECT('dia', 3, 'abre', '00:00', 'cierra', '24:00'),
    JSON_OBJECT('dia', 4, 'abre', '00:00', 'cierra', '24:00'),
    JSON_OBJECT('dia', 5, 'abre', '00:00', 'cierra', '24:00'),
    JSON_OBJECT('dia', 6, 'abre', '00:00', 'cierra', '24:00')
  )),
  JSON_OBJECT('retiro', TRUE, 'domicilio', TRUE),
  JSON_OBJECT('efectivo', TRUE, 'banca_movil', FALSE),
  JSON_OBJECT('banco', 'Banco Pichincha', 'titular', 'Delgado Mejía Luis Alexander', 'numero_cuenta', '2211123606'),
  NULL,
  NOW(),
  NOW()
WHERE NOT EXISTS (SELECT 1 FROM configuracion_negocio);

UPDATE configuracion_negocio
SET datos_bancarios_json = JSON_OBJECT('banco', 'Banco Pichincha', 'titular', 'Delgado Mejía Luis Alexander', 'numero_cuenta', '2211123606'),
    updated_at = NOW()
WHERE id_configuracion = (SELECT id_configuracion FROM (SELECT MIN(id_configuracion) AS id_configuracion FROM configuracion_negocio) AS primera);

INSERT INTO permisos (codigo, descripcion, created_at, updated_at)
SELECT p.codigo, p.descripcion, NOW(), NOW()
FROM (
  SELECT 'asistentes.consumo.consultar' AS codigo, 'Consultar el consumo mensual de los asistentes' AS descripcion
  UNION ALL SELECT 'categorias.crear', 'Crear categorías'
  UNION ALL SELECT 'clientes.consultar', 'Consultar clientes'
  UNION ALL SELECT 'clientes.datos_contacto', 'Ver correo y teléfono de clientes'
  UNION ALL SELECT 'clientes.modificar', 'Modificar nombre y teléfono de clientes'
  UNION ALL SELECT 'clientes.nota.consultar', 'Consultar la nota administrativa del cliente'
  UNION ALL SELECT 'clientes.nota.modificar', 'Registrar la nota administrativa del cliente'
  UNION ALL SELECT 'configuracion.consultar', 'Consultar la configuración del negocio'
  UNION ALL SELECT 'configuracion.modificar', 'Modificar la configuración del negocio'
  UNION ALL SELECT 'cuentas.acceso.restablecer', 'Emitir códigos de restablecimiento de acceso'
  UNION ALL SELECT 'cuentas.activar', 'Activar cuentas'
  UNION ALL SELECT 'cuentas.administrativas.crear', 'Crear cuentas administrativas'
  UNION ALL SELECT 'cuentas.consultar', 'Consultar cuentas'
  UNION ALL SELECT 'cuentas.datos_personales.consultar', 'Ver datos personales de cuentas'
  UNION ALL SELECT 'cuentas.desactivar', 'Desactivar cuentas'
  UNION ALL SELECT 'cuentas.rol.asignar', 'Asignar roles a cuentas'
  UNION ALL SELECT 'dashboard.consultar', 'Consultar el dashboard'
  UNION ALL SELECT 'edad.verificar', 'Registrar la verificación presencial de edad'
  UNION ALL SELECT 'gastos.consultar', 'Consultar gastos operativos'
  UNION ALL SELECT 'gastos.gestionar', 'Registrar gastos operativos'
  UNION ALL SELECT 'inventario.ajustar', 'Ajustar inventario'
  UNION ALL SELECT 'inventario.consultar', 'Consultar inventario'
  UNION ALL SELECT 'inventario.entrada', 'Registrar entradas de inventario'
  UNION ALL SELECT 'inventario.minimo', 'Definir el stock mínimo'
  UNION ALL SELECT 'inventario.perdidas', 'Registrar y consultar pérdidas de inventario'
  UNION ALL SELECT 'inventario.registrar', 'Registrar inventario inicial'
  UNION ALL SELECT 'inventario.salida', 'Registrar salidas de inventario'
  UNION ALL SELECT 'iva.tarifas.consultar', 'Consultar tarifas de IVA'
  UNION ALL SELECT 'iva.tarifas.gestionar', 'Registrar tarifas de IVA'
  UNION ALL SELECT 'pagos.consultar', 'Consultar pagos por verificar'
  UNION ALL SELECT 'pagos.datos_cliente', 'Ver el nombre del cliente en los pagos'
  UNION ALL SELECT 'pagos.verificar', 'Aprobar o rechazar pagos por banca móvil'
  UNION ALL SELECT 'pedidos.cancelar', 'Cancelar pedidos'
  UNION ALL SELECT 'pedidos.confirmar', 'Confirmar pedidos'
  UNION ALL SELECT 'pedidos.consultar', 'Consultar pedidos'
  UNION ALL SELECT 'pedidos.entregar', 'Entregar pedidos y registrar incidencias'
  UNION ALL SELECT 'pedidos.preparar', 'Preparar pedidos'
  UNION ALL SELECT 'productos.costo.modificar', 'Registrar el costo de adquisición de productos'
  UNION ALL SELECT 'productos.crear', 'Crear productos'
  UNION ALL SELECT 'reportes.consultar', 'Consultar reportes'
  UNION ALL SELECT 'reportes.exportar', 'Exportar reportes'
  UNION ALL SELECT 'roles.permisos.configurar', 'Consultar los permisos de roles'
  UNION ALL SELECT 'roles.permisos.modificar', 'Retirar permisos de roles'
  UNION ALL SELECT 'soporte.asignar', 'Asignar solicitudes de soporte a personal autorizado'
  UNION ALL SELECT 'soporte.atender', 'Responder y resolver solicitudes de soporte'
  UNION ALL SELECT 'soporte.consultar', 'Consultar solicitudes de soporte'
  UNION ALL SELECT 'soporte.datos_cliente', 'Ver el nombre del cliente en soporte'
  UNION ALL SELECT 'ventas.anular', 'Anular ventas'
  UNION ALL SELECT 'ventas.consultar', 'Consultar ventas'
  UNION ALL SELECT 'ventas.costos.consultar', 'Ver costos en el detalle de ventas'
  UNION ALL SELECT 'ventas.registrar', 'Registrar ventas presenciales'
) AS p
WHERE NOT EXISTS (SELECT 1 FROM permisos WHERE permisos.codigo = p.codigo);

INSERT INTO rol_permisos (id_rol, id_permiso)
SELECT r.id_rol, p.id_permiso
FROM roles r
JOIN permisos p ON p.codigo IN (
  'asistentes.consumo.consultar','categorias.crear','clientes.consultar','clientes.datos_contacto','clientes.modificar','clientes.nota.consultar','clientes.nota.modificar',
  'configuracion.consultar','configuracion.modificar','cuentas.acceso.restablecer','cuentas.activar','cuentas.administrativas.crear',
  'cuentas.consultar','cuentas.datos_personales.consultar','cuentas.desactivar','cuentas.rol.asignar','dashboard.consultar',
  'edad.verificar','gastos.consultar','gastos.gestionar','inventario.ajustar','inventario.consultar','inventario.entrada',
  'inventario.minimo','inventario.perdidas','inventario.registrar','inventario.salida','iva.tarifas.consultar','iva.tarifas.gestionar',
  'pagos.consultar','pagos.datos_cliente','pagos.verificar','pedidos.cancelar','pedidos.confirmar','pedidos.consultar',
  'pedidos.entregar','pedidos.preparar','productos.costo.modificar','productos.crear','reportes.consultar','reportes.exportar',
  'roles.permisos.configurar','roles.permisos.modificar','soporte.asignar','soporte.atender','soporte.consultar','soporte.datos_cliente',
  'ventas.anular','ventas.consultar','ventas.costos.consultar','ventas.registrar'
)
WHERE r.nombre = 'Administrador'
  AND NOT EXISTS (SELECT 1 FROM rol_permisos rp WHERE rp.id_rol = r.id_rol AND rp.id_permiso = p.id_permiso);
