# Configuración para el funcionamiento real de Banca móvil y permisos

Estado: preparado, NO ejecutado. Nada de esto se ha aplicado en MySQL ni en el servidor.

## Orden de activación (con autorización del propietario)

1. Respaldo de la base y copia de prueba.
2. Migración `db/migraciones/001-ampliacion-21-a-24.sql` (24 tablas, 8 ENUM sin cambios).
3. Semilla `db/semillas/002-configuracion-banca-movil-y-permisos.sql`: fila de `configuracion_negocio` (horario oficial de lunes a sábado de 00:00 a 24:00 y domingo cerrado (decisión del 2026-12-25; si la semilla aún trae apertura 14:00, queda más estrecho que el oficial hasta actualizarla o corregirlo con `PATCH /api/admin/configuracion`), retiro y domicilio habilitados, efectivo habilitado y Banca móvil en `false`), datos bancarios (Banco Pichincha, Delgado Mejía Luis Alexander, número de cuenta en la semilla, sin tipo de cuenta) y los 47 permisos del rol Administrador. No inventa dirección ni teléfono del negocio: quedan sin valor.
4. Directorio privado de comprobantes: crear una carpeta con ruta absoluta, escribible solo por el servicio y fuera de cualquier ruta pública, y definir la variable de entorno `COMPROBANTES_DIR` del servidor (no se guarda en el repositorio).
5. Activar Banca móvil con `PATCH /api/admin/configuracion` y `{"metodos_pago":{"efectivo":true,"banca_movil":true}}`. El servidor solo lo acepta si hay datos bancarios interpretables y el directorio de comprobantes está disponible; si no, responde 409 `metodo_pago_no_habilitado`.

## Variables de entorno del servidor (solo nombres; los valores los carga el propietario)

- `COMPROBANTES_DIR`: directorio privado de comprobantes.
- `PUSHER_BEAMS_INSTANCE_ID` y `PUSHER_BEAMS_SECRET_KEY`: avisos push (pendientes; sin ellas todo queda desactivado).
- Asistentes de M16: sin variables ni clientes hasta que el propietario autorice las llamadas a la API y elija modelos.

## Flujo vigente de Banca móvil

El usuario ve y copia la cuenta, transfiere fuera de la aplicación, selecciona y revisa el comprobante, y pulsa «Comprar productos»: una sola solicitud registra pedido, pago (`en_verificacion`) y comprobante. En AdminWeb el Administrador revisa la fotografía original, el importe y la cuenta, comprueba el ingreso efectivo, el importe, la cuenta de destino y la ausencia de duplicidad, y aprueba o rechaza. Tras aprobar, el pedido sigue su flujo (confirmación con descuento único de stock). La conservación de comprobantes sigue pendiente: no se borra ningún archivo.
