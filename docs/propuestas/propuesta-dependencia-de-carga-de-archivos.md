# Propuesta de dependencia de carga de archivos y almacenamiento de comprobantes (TSK-165)

**Estado: PROPUESTA para decisión del propietario. No se instaló nada, no se tocó `package.json` ni el código.** Objetivo: comprobantes de banca móvil con almacenamiento **privado** en el servidor Backend, referencia en `comprobantes_pago` y acceso autorizado. La **conservación** de comprobantes sigue pendiente. **Marcas:** **D** decisión aprobada; **P** propuesta; **[IMPL]** lo hace el código leído; **[FALTA]** no existe.

## 1. Punto de partida (leído)

- `package.json` (`Backend-TSK-081`): `dependencies` `argon2` 0.45.2, `jose` 6.2.19 y `mysql2` 3.24.6, con **versiones exactas**; `devDependencies` `express` 5.3.0 y `sequelize` 6.37.8 (Express autorizado solo para desarrollo local, no aprobado para producción). Scripts `test` únicamente. **No hay ninguna dependencia ni código de carga multipart** (`src` sin coincidencias de `multer` ni `multipart`) [FALTA].
- El esquema ya tiene `comprobantes_pago` (`id_comprobante`, `id_pago` FK, `archivo_url VARCHAR(500) NOT NULL`, `tipo_archivo VARCHAR(50)`, `fecha_carga`): **no hace falta cambiar el esquema**. Hoy E1 acepta solo JSON (8 kb) y rechaza todo método de pago distinto de efectivo con 422 `metodo_pago_no_habilitado` (`pedidoService.js:211`).

## 2. Opciones de carga multipart para Express

Datos del registro npm consultados en solo lectura (`npm view`) el 2026-12-24; no se instaló nada. Las capacidades de seguridad son las de su documentación pública y **no se verificaron aquí**.

| Opción | Versión | Licencia | Última publicación | Tamaño desempaquetado | Dependencias directas | Notas de seguridad |
|---|---|---|---|---|---|---|
| **multer** | 2.5.0 | MIT | 2026-10-22 | 55 KB | `busboy`, `type-is`, `append-field` | Límites de tamaño, número de archivos, campos y partes; filtro de archivos; almacenamiento en memoria o disco; **no** valida el tipo real |
| busboy | 1.6.0 | La consulta no devolvió licencia: **verificar** | 2026-04-24 | 124 KB | `streamsearch` | Analizador de bajo nivel por flujos con límites; todo lo demás (filtros, nombres, errores) lo escribe el proyecto |
| formidable | 3.5.4 | MIT | 2026-03-15 | 204 KB | `once`, `dezalgo`, `@paralleldrive/cuid2` | Límites de tamaño, número de archivos y campos; escribe a disco por defecto |

**Recomendación (P): `multer`**, con almacenamiento **en memoria** y límites estrictos: pocas líneas de integración, reutiliza `busboy`, y como el comprobante es pequeño (un archivo de hasta 5 MB) se **valida el contenido antes de escribir** nada a disco, sin archivos temporales parciales. Se fijaría una **versión exacta**, con `package-lock.json` y sin ejecutar scripts de instalación (`--ignore-scripts`), como las demás dependencias. Antes de incorporarla: `npm audit`, revisión de licencia y de las dependencias transitivas, y **comprobar su compatibilidad con Express 5** (no verificada). Express hoy es solo de desarrollo: usarlo en producción es una decisión aparte. La validación de tipo por firma se escribe en el proyecto (JPEG, PNG y PDF: pocos bytes iniciales), sin añadir `file-type` 22.4.0 (cuatro dependencias propias) salvo que el propietario prefiera la librería.

## 3. Seguridad de la carga (P)

- **Límites:** 1 archivo, 5 MB, sin otros campos de archivo, 6 campos de texto, tamaño de campo de 8 kb (la cotización firmada) y número de partes acotado. Archivo vacío, ausente o repetido, o parte desconocida → rechazo antes de tocar la base: 400 `entrada_invalida`, 413 `archivo_demasiado_grande`.
- **Tipo real:** se decide por la **firma de bytes** (JPEG, PNG o PDF) y no por la extensión, el nombre ni el `Content-Type` del cliente; si no coincide con la lista → 415 `tipo_archivo_no_permitido`. `tipo_archivo` guarda el tipo detectado.
- **Nombre aleatorio:** `randomBytes(16)` en hexadecimal más la extensión derivada del tipo detectado; el nombre original se **descarta**. Escritura con `flag: 'wx'` (falla si existe).
- **Sin ejecución ni exposición:** directorio privado **fuera de la raíz pública y del repositorio**, sin servirlo con `express.static`, sin permisos de ejecución y con acceso solo del proceso del Backend.
- **Acceso solo por endpoint autorizado:** sesión, titularidad (el titular de su pedido) o Administrador con permiso; un comprobante ajeno responde 404 como los pedidos ajenos. La respuesta lleva `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` y un `Content-Type` fijo; nunca se entrega una URL ni una ruta. Los endpoints concretos están **pendientes** de decisión.

## 4. Diseño del almacenamiento privado (P)

| Aspecto | Propuesta |
|---|---|
| Ruta base | Variable de entorno `COMPROBANTES_DIR` (ruta absoluta, **sin secretos**, fuera del repositorio y de la raíz pública). Ausente, relativa, dentro del repositorio o no escribible → el Backend no habilita banca móvil (falla cerrada, mensaje fijo sin la ruta) |
| Estructura | `<COMPROBANTES_DIR>/AAAA/MM/<nombre-aleatorio>.<ext>` (año y mes de la carga), carpetas creadas bajo demanda, permisos mínimos del sistema operativo |
| Referencia | `comprobantes_pago.archivo_url` = ruta **relativa** `AAAA/MM/<nombre>` (no URL, no ruta absoluta; cabe en 500 caracteres); `tipo_archivo` = tipo detectado; `fecha_carga` = instante de la solicitud |
| Fallo de transacción | Orden: validar en memoria → escribir el archivo → abrir la transacción (pedido, pago, comprobante, historial, auditoría y notificaciones) → confirmar. Si la transacción **falla**, se borra el archivo recién escrito (reintento del borrado y registro del error sin datos). Se prefiere un archivo huérfano limpiable a una fila que apunte a un archivo inexistente. Un barrido de archivos sin fila de más de 1 hora queda como tarea de mantenimiento pendiente |
| Reemplazo | **Lógico:** subir otro comprobante crea **otra fila** en `comprobantes_pago` para el mismo pago; el vigente es el de mayor `id_comprobante`. No se hace `UPDATE` de `archivo_url` ni se borra el anterior: la política de conservación sigue pendiente. Cuándo se permite reemplazar (pago `rechazado` o `en_verificacion`) depende de M5 y queda pendiente |
| Datos mínimos | No se guarda el nombre original, ni datos del titular en el nombre o la ruta; el comprobante no sale por registros ni auditoría |

## 5. «Comprar productos» con banca móvil: operación atómica (P)

**Una sola solicitud** `POST /api/pedidos` con `multipart/form-data` (E1 ampliada para banca móvil; efectivo sigue como JSON y no admite archivo):

1. Se autentica al Usuario **antes** de leer el cuerpo; después `multer` aplica los límites de §3.
2. Partes de texto de lista cerrada: `cotizacion`, `total_cotizado`, `metodo_pago` (`banca_movil`), `observaciones` y `id_direccion` (solo domicilio); parte de archivo `comprobante` (obligatoria; si falta → 422 `comprobante_requerido`). Cualquier otra parte → 400.
3. Se verifican firma y vigencia de la cotización, el total aceptado y el tipo real del archivo, **sin tocar la base** (como hoy en E1).
4. **Resolución temprana:** si el `codigo` derivado de la cotización ya existe, se responde el pedido existente (idempotencia) y el archivo recibido **se descarta sin guardarse**.
5. Si no, se escribe el archivo y se abre **una transacción** que registra pedido, líneas, **pago** (`banca_movil`, con el estado inicial que fije M5; no se confirma automáticamente), **comprobante**, historial, auditoría y notificaciones. Todo o nada: ante cualquier error se revierte y se borra el archivo, de modo que no queda pedido sin comprobante, comprobante sin pago, ni archivo sin fila.
6. Respuesta 201 como E1, sin ruta ni URL del archivo. El stock no se reserva ni se descuenta (solo la confirmación, E8); la verificación administrativa del comprobante no confirma el pago por sí sola.
7. Concurrencia: el bloqueo y los reintentos 1213 y 1205 de E1 se mantienen; un reintento del cliente con la misma cotización devuelve el pedido existente, no crea un segundo archivo.

## 6. Decisiones que el propietario debe aprobar

1. Incorporar `multer` (versión exacta) como dependencia **de producción**, o elegir `busboy` o `formidable`; y qué se hace con Express, hoy solo de desarrollo.
2. Límites (5 MB, un archivo) y tipos permitidos (JPEG, PNG y PDF), y si la firma se valida con código propio o con `file-type`.
3. Valor y ubicación de `COMPROBANTES_DIR`, permisos y copia de seguridad del directorio.
4. Endpoints y permisos de acceso al comprobante (titular y Administrador).
5. **Conservación**: plazo, borrado definitivo y barrido de huérfanos (pendiente; hoy no se borra nada salvo el archivo de una transacción fallida).
6. Estado inicial del pago de banca móvil y cuándo se permite reemplazar el comprobante (M5 5.1.1, sin modificar aquí).
7. Cambio del contrato de E1 (4.1.3) a multipart para banca móvil y habilitación de banca móvil (DP-03).
