# Propuesta de ampliación mínima del esquema: costos, IVA, pérdidas y gastos (TSK-165)

**Estado: PROPUESTA para decisión del propietario. No se modificó el SQL, el DERCAS ni el código; no hay migración.** El DDL de abajo es solo texto del documento y no se ejecuta ni autoriza nada. El DERCAS §6.7.5 exige revisar y autorizar estas adaptaciones (RF-257, 259, 260 y 267) antes de tocar el modelo; el propietario autorizó **presentar** campos y relaciones exactos antes de modificar nada.

**Marcas:** **L** literal del DERCAS v3.2; **D** decisión ya tomada por el propietario; **P** propuesta de este documento. Fuente: SQL de referencia §7.4.3 (`productos`, `pedidos`, `pedido_detalles`, `ventas`, `venta_detalles`, `movimientos_inventario`, `configuracion_negocio`, `auditorias`) y §6.7.5. Código leído: `pedidoRepository.js:226` (columnas que hoy escribe `crearDetalles`). Dos roles, sin secretos.

## 1. Decisiones ya tomadas (D) y fórmulas

- Los **precios finales incluyen IVA**; la tarifa **no es universal** y debe registrarse **por fecha**. Descuento de stock **una sola vez** (confirmación). Domicilio **fijo de 5.00 por pedido** con historial individual (usuario, dirección, cobro); **combustible y transporte** se registran por período y **separados** de la utilidad de productos. El costo de productos **no incluye luz ni refrigeración**.
- **Por línea:** `iva_monto = ROUND(subtotal × tarifa / (100 + tarifa), 2)`; `base = subtotal − iva_monto` (no se almacena: se deriva, y el cliente no paga dos veces); `costo_linea = cantidad × costo_unitario`; `utilidad_linea = base − costo_linea`.
- **Utilidad bruta del período** = Σ `base` − Σ `costo_linea` de las líneas de ventas elegibles (sin entrega, sin pérdidas y sin gastos). **Domicilios del período** = Σ `pedidos.costo_entrega` (domicilio) − Σ gastos de combustible y transporte del período, aparte.
- **Ejemplo (ilustrativo, tarifa 15 %):** costo 0.80 sin IVA, venta 1.75 con IVA, 1 unidad: `iva_monto = 0.23` (exacto 0.2283), `base = 1.52` (exacto 1.5217), `utilidad = 1.52 − 0.80 = 0.72` (exacto 0.7217: «aproximada 0.72»). La tarifa 15 % es solo el ejemplo; se lee de `tarifas_iva`.

## 2. Resumen del cambio

| Cambio | Tipo | Efecto en el conteo |
|---|---|---|
| `tarifas_iva` | Tabla nueva | 21 → 22 tablas |
| `perdidas_inventario` | Tabla nueva | 22 → 23 tablas |
| `gastos_operativos` | Tabla nueva | 23 → **24 tablas** |
| `productos`, `pedido_detalles`, `venta_detalles` | `ALTER TABLE` (columnas nulables y CHECK) | Sin cambio |
| ENUM | Ninguno nuevo ni modificado: se usa `VARCHAR` con `CHECK` | **8 ENUM** (sin cambio) |

Mínimo indispensable: las tres tablas nuevas guardan información que no cabe en las existentes (tarifa por fecha, pérdida valorada y gasto por período); el resto son columnas nulables. Un `ALTER TABLE ... ADD COLUMN` nulable no reescribe datos antiguos.

## 3. Propuesta 1 — Costo de adquisición y procedencia (RF-257)

```sql
ALTER TABLE productos
  ADD COLUMN costo_adquisicion DECIMAL(12,2) NULL,
  ADD COLUMN procedencia VARCHAR(100) NULL,
  ADD CONSTRAINT ck_producto_costo CHECK (costo_adquisicion IS NULL OR costo_adquisicion >= 0);
```
`costo_adquisicion` es el costo unitario **sin IVA** vigente; `procedencia` es texto libre de origen o proveedor (minimizar datos personales). Sin clave nueva. **Migración:** filas existentes en `NULL`; el propietario carga los costos reales (no se inventan). **Impacto:** administración de productos (alta y edición), RF-257 y RF-258 (el cambio de costo se registra en `auditorias` como hoy el de precio). **Descartado:** tabla de compras o lotes (costo promedio o PEPS): excede lo mínimo y no fue pedida.

## 4. Propuesta 2 — IVA histórico y costo histórico por línea (RF-259, 261 y 267)

```sql
CREATE TABLE tarifas_iva (
  id_tarifa_iva BIGINT AUTO_INCREMENT PRIMARY KEY,
  tarifa DECIMAL(5,2) NOT NULL,
  vigente_desde DATE NOT NULL,
  descripcion VARCHAR(150) NULL,
  created_at DATETIME, updated_at DATETIME,
  CONSTRAINT uq_tarifa_iva_desde UNIQUE (vigente_desde),
  CONSTRAINT ck_tarifa_iva CHECK (tarifa >= 0 AND tarifa <= 100)
) ENGINE=InnoDB;

ALTER TABLE pedido_detalles
  ADD COLUMN costo_unitario DECIMAL(12,2) NULL,
  ADD COLUMN iva_tarifa DECIMAL(5,2) NULL,
  ADD COLUMN iva_monto DECIMAL(12,2) NULL,
  ADD CONSTRAINT ck_pd_costo_iva CHECK ((costo_unitario IS NULL OR costo_unitario >= 0)
    AND ((iva_tarifa IS NULL) = (iva_monto IS NULL))
    AND (iva_tarifa IS NULL OR (iva_tarifa BETWEEN 0 AND 100 AND iva_monto BETWEEN 0 AND subtotal)));

ALTER TABLE venta_detalles
  ADD COLUMN costo_unitario DECIMAL(12,2) NULL,
  ADD COLUMN iva_tarifa DECIMAL(5,2) NULL,
  ADD COLUMN iva_monto DECIMAL(12,2) NULL,
  ADD CONSTRAINT ck_vd_costo_iva CHECK ((costo_unitario IS NULL OR costo_unitario >= 0)
    AND ((iva_tarifa IS NULL) = (iva_monto IS NULL))
    AND (iva_tarifa IS NULL OR (iva_tarifa BETWEEN 0 AND 100 AND iva_monto BETWEEN 0 AND subtotal)));
```
- **Tarifa por fecha:** la vigente en la fecha `F` es la fila con mayor `vigente_desde <= F`; sin `vigente_hasta`, no hay solapes. La fecha de referencia propuesta es `pedidos.fecha_pedido` (día de Ecuador); la zona sigue pendiente (12.1.1).
- **Precio con IVA incluido:** `precio_unitario` y `subtotal` **no cambian**; `iva_monto` es la parte del `subtotal` que corresponde a IVA, congelada con su `iva_tarifa` (RNF-051). `base` no se guarda.
- **Cuándo se fija (P):** IVA en el **registro** del pedido (E1), junto al precio cotizado; `costo_unitario` en la **confirmación** (E8), en la misma transacción que descuenta el stock, porque es cuando salen las unidades. `venta_detalles` copia los tres valores de `pedido_detalles` (venta asociada) o los fija con los vigentes a la fecha de la venta (venta presencial). Si el producto no tiene costo, queda `NULL` y la utilidad de esa línea se muestra «sin costo»: **no** se bloquea la confirmación.
- **Migración:** las líneas ya registradas quedan en `NULL`. Opcional, solo con decisión: rellenar `iva_tarifa` e `iva_monto` con la tarifa vigente a su fecha una vez cargada `tarifas_iva`; el costo histórico no se reconstruye (no hay dato) salvo que el propietario lo entregue.
- **Impacto:** `pedidoService.js` y `pedidoRepository.js` (`fields` de `crearDetalles` y modelos Sequelize), `pedidoConfirmacionService.js` (actualizar el costo de cada línea al confirmar), venta (M9), E17 sin cambio (sigue mostrando precios finales), reportes 12.1.2 (nuevo reporte de utilidad), RF-194 a 198, RF-259, RF-261 y RF-267. **ICE** (RF-260): no se proponen campos; se supone incluido en el precio final, pendiente de decisión.
- **Descartado:** guardar el costo y el IVA en `auditorias.detalle` (JSON): no permite CHECK ni sumas fiables por período ni claves, y mezcla auditoría con datos contables; `configuracion_negocio` (una sola fila, JSON): no guarda historial por fecha; precio sin IVA en las columnas existentes: contradice la decisión de precios finales con IVA incluido.

## 5. Propuesta 3 — Pérdidas económicas de inventario

```sql
CREATE TABLE perdidas_inventario (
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
```
- **Relación:** cada pérdida está ligada **1:1** a un movimiento de inventario (`UNIQUE id_movimiento`) de tipo `salida` que descuenta las unidades con el bloqueo y el `UPDATE` condicionado de 8.1.3; así el stock baja una sola vez y **no es una venta** (no toca `ventas` ni `venta_detalles`). Se distingue de una salida manual por la existencia de la fila de pérdida; no se añade valor al ENUM `tipo`.
- **Valoración:** `costo_unitario` es el `productos.costo_adquisicion` vigente al registrar (si es `NULL`, no se registra la pérdida: 409 en la operación futura); `valor_perdida` queda fijo. **Migración:** tabla vacía; sin datos antiguos. **Impacto:** nueva operación de inventario (fuera de 8.1.3 vigente), reportes de pérdidas, RF-132 y RF-139.
- **Descartado:** tipo nuevo `perdida` en el ENUM (modifica un ENUM aprobado); registrar solo en `auditorias` o con `motivo` libre (sin valor consultable ni integridad); registrar como `ajuste` sin tabla (no separa la causa ni el valor).

## 6. Propuesta 4 — Gastos de combustible y transporte; domicilios

```sql
CREATE TABLE gastos_operativos (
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
```
- **Relación con los cobros:** **no** hay clave hacia `pedidos`: un gasto es de un período, no de un pedido. El cobro de cada domicilio ya está en `pedidos` (`id_usuario`, `id_direccion`, `costo_entrega`, `fecha_pedido`, `modalidad_entrega = 'domicilio'`); el resultado de domicilios del período se obtiene comparando Σ `costo_entrega` con Σ `monto` de `gastos_operativos` cuyo período cubre las mismas fechas. Los 5.00 fijos no son columna: el valor sigue en la configuración de cotización actual (E17); no hay cambio. Los gastos **no** entran en la utilidad bruta de productos.
- **Migración:** tabla vacía. **Impacto:** nueva administración de gastos, reportes de domicilios, RF-194 a 197. **Descartado:** gasto por pedido (no hay dato por pedido); columnas en `configuracion_negocio` (JSON, sin historial); `auditorias` (sin integridad ni suma por período).

## 7. Compatibilidad y riesgos

Los modelos Sequelize y las pruebas deben ajustarse **solo tras** aprobar el SQL: AGENTS prohíbe crear migraciones que cambien el esquema sin aprobación. Las columnas nulables mantienen compatibles los inserts actuales (que no las citan) hasta actualizar los servicios. `ALTER TABLE` y `CHECK` requieren MySQL con CHECK activo (8.0.16 o superior; **no verificado** en el destino). Riesgos: líneas antiguas sin costo ni IVA (utilidad no calculable), períodos de gasto superpuestos (no hay restricción SQL), y 24 tablas frente a las 21 del DERCAS y de AGENTS (cambia la regla de «21 tablas»).

## 8. Decisiones que el propietario debe aprobar

1. Autorizar el **cambio del modelo** (24 tablas, 8 ENUM) y la forma de aplicarlo (migración controlada); sin aprobación no se toca el SQL.
2. Las tres tablas nuevas, o una alternativa más pequeña (por ejemplo, gastos fuera del sistema).
3. Costo = **un costo vigente por producto** (sin lotes) y su **precisión** (`DECIMAL(12,2)` frente a 4 decimales).
4. **Momento** de fijar el costo (confirmación, propuesto) y el IVA (registro, propuesto).
5. **Redondeo** del IVA (por línea, propuesto, o por comprobante) y fecha de referencia de la tarifa.
6. Tarifa única por fecha frente a tarifas por producto (0 %), y tratamiento de **ICE** (RF-260).
7. **Relleno** de IVA y costo de líneas ya registradas, y quién entrega los costos.
8. **Pérdidas:** causas (`danado`, `roto`, `caducado`), quién las registra, permiso y si exige motivo.
9. **Gastos:** períodos (mes calendario o libre), solapes, IVA de los gastos y quién los registra.
10. Si el **historial individual del domicilio** exige guardar una copia de la dirección en el pedido (hoy `id_direccion` apunta a una dirección editable) y dónde reside el valor 5.00.
11. Revisiones de AG-001, AG-002, AG-004, AG-006 y AG-007.
