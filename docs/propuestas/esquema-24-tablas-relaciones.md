# Relaciones del esquema propuesto de 24 tablas (TSK-172)

**Propuesta no ejecutada.** Las 21 tablas del DERCAS v3.2 se mantienen sin cambios de relación; se añaden columnas nulables en `productos`, `pedido_detalles` y `venta_detalles` y tres tablas nuevas (`tarifas_iva`, `perdidas_inventario`, `gastos_operativos`). Los 8 ENUM no cambian. DDL: `esquema-24-tablas-propuesto.sql` y `migracion-21-a-24.sql`.

```mermaid
erDiagram
    roles ||--o{ usuarios : "id_rol"
    roles ||--o{ rol_permisos : "id_rol"
    permisos ||--o{ rol_permisos : "id_permiso"
    categorias ||--o{ productos : "id_categoria"
    productos ||--|| inventarios : "id_producto"
    productos ||--o{ movimientos_inventario : "id_producto"
    usuarios ||--o{ movimientos_inventario : "id_usuario"
    usuarios ||--o{ direcciones : "id_usuario"
    usuarios ||--o{ pedidos : "id_usuario"
    direcciones ||--o{ pedidos : "id_direccion"
    pedidos ||--o{ pedido_detalles : "id_pedido"
    productos ||--o{ pedido_detalles : "id_producto"
    pedidos ||--o| ventas : "id_pedido"
    usuarios ||--o{ ventas : "id_usuario_registro"
    ventas ||--o{ venta_detalles : "id_venta"
    productos ||--o{ venta_detalles : "id_producto"
    pedidos ||--o{ pagos : "id_pedido"
    ventas ||--o{ pagos : "id_venta"
    usuarios ||--o{ pagos : "id_verificador"
    pagos ||--o{ comprobantes_pago : "id_pago"
    pedidos ||--o{ historial_estados_pedido : "id_pedido"
    usuarios ||--o{ historial_estados_pedido : "id_usuario"
    usuarios ||--o{ notificaciones : "id_usuario"
    usuarios ||--o{ solicitudes_soporte : "id_usuario"
    pedidos ||--o{ solicitudes_soporte : "id_pedido"
    usuarios ||--o{ solicitudes_soporte : "id_asignado"
    solicitudes_soporte ||--o{ respuestas_soporte : "id_solicitud"
    usuarios ||--o{ respuestas_soporte : "id_usuario"
    usuarios ||--o{ auditorias : "id_usuario"
    movimientos_inventario ||--o| perdidas_inventario : "id_movimiento"
    productos ||--o{ perdidas_inventario : "id_producto"
    usuarios ||--o{ perdidas_inventario : "id_usuario"
    usuarios ||--o{ gastos_operativos : "id_usuario"
    configuracion_negocio {
        BIGINT id_configuracion
    }
    tarifas_iva {
        BIGINT id_tarifa_iva
        DECIMAL tarifa
        DATE vigente_desde
    }
    gastos_operativos {
        BIGINT id_gasto
        VARCHAR tipo
        DATE periodo_inicio
        DATE periodo_fin
        DECIMAL monto
    }
```

## Notas de diseño

- `tarifas_iva` no tiene clave foránea: la tarifa vigente se resuelve por fecha (`vigente_desde` más reciente anterior o igual a la fecha de la operación) y se congela por línea en `iva_tarifa` e `iva_monto`.
- `perdidas_inventario` se liga 1:1 a un movimiento (`UNIQUE id_movimiento`) de tipo `salida`; que el tipo sea `salida` lo garantiza el servicio, no el SQL.
- `gastos_operativos` es por período y no se relaciona con `pedidos`: el cobro de cada domicilio sigue en `pedidos.costo_entrega`, con usuario y dirección. El solapamiento de períodos no se restringe en SQL.
- `configuracion_negocio` no tiene relaciones; guarda los datos bancarios de la cuenta única en `datos_bancarios_json`.
- Los nombres de columna y restricciones coinciden con la propuesta TSK-165. Hallazgos: el DERCAS declara MySQL 8.4 o superior, por lo que los `CHECK` no suponen riesgo de versión; la unicidad de la referencia de pago y el solapamiento de gastos quedan a cargo de la aplicación.
