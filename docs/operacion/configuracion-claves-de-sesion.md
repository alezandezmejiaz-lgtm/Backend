# Configuración de las claves de sesión (TSK-114 y TSK-115)

> **Advertencia.** Este documento **no contiene secretos ni valores reales**. Todos los valores se escriben con marcadores como `<clave-de-al-menos-32-caracteres>`. No copie en este archivo, en el repositorio, en registros, en capturas ni en mensajes de commit ninguna clave real.

**Alcance.** Describe las tres variables de configuración que usa el Backend para firmar y revocar las sesiones de los roles `Usuario` y `Administrador`, qué ocurre con las sesiones en cada escenario y el procedimiento operativo para gestionarlas. No modifica el esquema MySQL ni el modelo de 21 tablas.

**Convención de estado.** Cada afirmación se marca así:

- **VERIFICADO EN CÓDIGO**: se leyó en el código fuente o en las pruebas del repositorio (rutas indicadas), y el comportamiento se comprobó, cuando se indica, con **dobles en memoria y reinicio simulado dentro de un mismo proceso**. Esto **no** equivale a haberlo comprobado con MySQL real, con procesos distintos ni con varias instancias.
- **NO VERIFICADO / PENDIENTE DE VERIFICAR**: no se comprobó con ejecución real ni con lectura de código; debe validarse antes de depender de ello (sección 7), en particular la persistencia con MySQL real, los reinicios reales de proceso y las varias instancias.

Fuentes leídas (solo lectura): `src/utils/credencialJwt.js` (`leerClaveRevocacion`, `leerClavesJwt`, `crearCalculadorHuella`, `huellasIguales`), `src/config/composicionAdministracion.js`, `src/services/sesionAdminService.js`, `src/services/sesionUsuarioService.js`, `src/repositories/datosPruebaRepository.js`, `src/repositories/identidadRepository.js`, `src/utils/origenCliente.js` (variables de TSK-112) y `tests/revocacionSesion.test.js`.

---

## 1. Qué hace cada variable

| Variable | ¿Obligatoria? | Función |
|---|---|---|
| `REVOCACION_CLAVE` | **Sí** | Clave del HMAC-SHA256 con el que se calcula la **huella** del `password_hash` de la cuenta. La huella (32 caracteres hexadecimales) viaja en cada credencial emitida (reclamación `ph`). En cada solicitud se recalcula con el hash vigente y se compara: si la contraseña cambió, la huella difiere y **todas las credenciales previas dejan de valer**. Las credenciales sin huella se rechazan. **VERIFICADO EN CÓDIGO** |
| `JWT_CLAVE_USUARIO` | No | Clave estable de firma HS256 de las credenciales del rol `Usuario` (audiencia `currinchero-usuario`). Sin ella, la clave es aleatoria por proceso. **VERIFICADO EN CÓDIGO** |
| `JWT_CLAVE_ADMIN` | No | Clave estable de firma HS256 de las credenciales del panel `Administrador` (audiencia `currinchero-admin`). Sin ella, la clave es aleatoria por proceso. **VERIFICADO EN CÓDIGO** |

Consecuencias previstas por el diseño (**VERIFICADO EN CÓDIGO** como lectura del código y pruebas con dobles; el efecto con MySQL real, reinicios reales de proceso y varias instancias está **pendiente de verificar**, sección 7):

- El código está diseñado para guardar el cierre de sesión en la tabla `auditorias` (acción `sesion_cerrada`, entidad `sesiones`, `id_registro` nulo, detalle JSON solo con el `jti`), **independientemente de las claves JWT**. Esa escritura y su lectura posterior solo se probaron con dobles en memoria; **no se comprobó** la persistencia real en MySQL. Además, para que una sesión **no cerrada** pueda sobrevivir a un reinicio, la firma debe poder verificarse después de reiniciar, y eso exige `JWT_CLAVE_USUARIO` y `JWT_CLAVE_ADMIN`; la supervivencia a un reinicio real de proceso **no se comprobó**.
- Las dos claves JWT firman con audiencias distintas: una credencial de un rol no sirve en el otro aunque las claves sean estables.
- La clave no se muestra ni se registra: ni en el detalle de auditoría, ni en los mensajes de error, ni en consola.

## 2. Reglas verificadas en el código

Todas **VERIFICADO EN CÓDIGO** (`credencialJwt.js`, `composicionAdministracion.js`) y cubiertas por `tests/revocacionSesion.test.js`.

1. **Longitud mínima: 32 caracteres Unicode** para cada variable. Se cuentan puntos de código (`Array.from(valor).length`), no unidades UTF-16 ni bytes: 16 caracteres fuera del plano básico (por ejemplo, emojis) **no** alcanzan el mínimo; 32 sí.
2. **Deben ser texto.** Un valor propio numérico, un objeto o `null` no es válido y hace fallar la composición. Un valor `undefined` y una propiedad solo heredada del objeto de entorno se tratan como **ausencia** (no como valor inválido).
3. **Distintas entre sí y de `REVOCACION_CLAVE`:** `JWT_CLAVE_USUARIO`, `JWT_CLAVE_ADMIN` y `REVOCACION_CLAVE` deben ser tres valores diferentes.
4. **`REVOCACION_CLAVE` es obligatoria.** Como es obligatoria, su **ausencia** (variable no definida, valor `undefined` o definida solo como propiedad heredada del objeto de entorno) impide componer la aplicación; también la impiden un valor propio vacío, `null`, no textual o con menos de 32 caracteres Unicode. Mensaje fijo: `Configuración de revocación incompleta.`
5. **Las claves JWT son opcionales: la ausencia es válida, pero un valor propio presente debe ser válido.** Se consideran **ausentes** (se usa clave aleatoria por proceso): la variable no definida, el valor `undefined` y la propiedad solo heredada. Se consideran **presentes e inválidas** (la composición falla): el texto vacío, `null`, un valor no textual, un texto de menos de 32 caracteres Unicode, y las claves repetidas entre roles o iguales a `REVOCACION_CLAVE`. Mensaje fijo: `Configuración de claves JWT no válida.`
6. **Falla cerrada en la composición.** Según el código leído (`componerServidorLocal`), la composición lanza el error al validar la configuración, antes de crear los servicios de sesión y antes de que la aplicación llegue a `app.listen`. Esto se probó con dobles llamando directamente a la composición; **no** se probó el arranque completo del proceso (ver sección 7, punto 6). Ningún mensaje contiene el valor recibido.
7. **Cada clave JWT se puede definir de forma independiente.** Si solo se define una, el otro rol sigue con clave aleatoria por proceso.
8. **Sin claves JWT, cada proceso genera una clave aleatoria propia** (`randomBytes(32)`) al componer, solo en memoria. Se prevé que un reinicio invalide **todas** las sesiones de ese rol (observado con un reinicio simulado y dobles; el reinicio real de proceso está pendiente de verificar).
9. **Orden de validación al componer:** primero la configuración de origen del cliente (TSK-112), luego `REVOCACION_CLAVE`, luego las claves JWT.
10. **Fuente del entorno:** la composición lee `process.env` por defecto (el parámetro `entorno` es inyectable en pruebas). Quien arranque con `scripts/arranqueServidor.js` debe tener las variables en `process.env` del proceso. Ese script ejecuta pasos previos a la composición (registros de arranque, lectura de la credencial de MySQL, conexión y consulta a MySQL); el arranque real **sigue pendiente de verificación** (sección 7, punto 6).

## 3. Comportamiento por escenario

Notación: "sesión cerrada" = se llamó a `DELETE /api/usuarios/sesion` o `DELETE /api/admin/sesion` con esa credencial.

**La tabla describe el comportamiento previsto por el código y observado con dobles en memoria** (repositorios simulados y «reinicio» simulado componiendo de nuevo la aplicación dentro del mismo proceso de pruebas). **No es resultado de pruebas con MySQL real, con procesos reiniciados de verdad ni con varias instancias**; eso queda pendiente de verificar (sección 7). Donde la tabla dice «reinicio» o «instancias», léase «reinicio simulado» y «comportamiento previsto».

| Escenario (previsto / observado con dobles) | Con `JWT_CLAVE_USUARIO` y `JWT_CLAVE_ADMIN` | Sin claves JWT (aleatoria por proceso) |
|---|---|---|
| Sesión abierta, sin reinicio | Válida (200). | Válida (200). |
| **Reinicio simulado**, sesión **no cerrada** (reinicio real: pendiente de verificar) | Prevista y observada con dobles como **válida**: la firma se verifica con la misma clave. | Prevista y observada con dobles como **inválida (401)**: la clave cambió, la firma no verifica. |
| **Reinicio simulado**, sesión **cerrada** antes (persistencia real en MySQL: pendiente de verificar) | Prevista y observada con dobles como **rechazada (401)** por la fila `sesion_cerrada` del doble de repositorio (la firma aún sería válida). | Rechazada (401) por firma. |
| **Cierre de sesión** (sin reinicio) | Previsto y observado con dobles: la credencial deja de valer y se escribe la fila `sesion_cerrada` (en el doble). Otras sesiones del mismo titular no se ven afectadas. | Igual. |
| Cerrar una sesión ya cerrada | Probado **solo para cierres secuenciales con dobles**: no escribe una segunda fila. El comportamiento ante **cierres concurrentes** de la misma sesión **no está verificado** (puede escribirse más de una fila; sección 7). | Igual. |
| **Cambio de contraseña** (cambia `password_hash`) | Previsto y observado con dobles: **todas** las credenciales previas del titular dejan de valer (huella distinta); las nuevas, emitidas con la contraseña nueva, sí valen. | Igual. |
| Credencial emitida **antes** de este mecanismo (sin `ph`) | Rechazada (401). | Rechazada (401). |
| **Varias instancias** (pendiente de verificar con instancias reales) | Requisito de diseño: todas las instancias deben compartir **las mismas tres claves**. Con esa condición se **prevé** que una credencial emitida por una instancia verifique en las otras y que un cierre persistido se vea en todas; solo se probó con composiciones sucesivas en un mismo proceso y dobles, **no** con instancias reales. | Cada proceso genera claves distintas, por lo que se **prevé** que una credencial emitida por una instancia no verifique en las demás. No se recomienda para varias instancias. |
| Falla la consulta de cierres o la lectura del hash | Respuesta 503 `no_disponible`; nunca se concede acceso (falla cerrada). | Igual. |
| Error al cerrar la sesión (`DELETE` responde error) | Ante un error, **el cliente no puede afirmar ni que la sesión quedó cerrada ni que sigue vigente: el estado puede ser desconocido**. Solo se probó con un doble el fallo **previo a la escritura** de la fila (la sesión sigue vigente). **No se probó** el fallo **posterior** a persistir: un resultado ambiguo de la transacción o un fallo posterior de la auditoría de cierre pueden dejar la sesión cerrada aunque se devuelva un error (según la lectura del código). Tras un error, compruebe el estado antes de confiar en él (por ejemplo, intentando usar la credencial) y reintente el cierre. | Igual. |
| Cambio de `REVOCACION_CLAVE` | Efecto previsto (no probado explícitamente): todas las sesiones de ambos roles dejarían de valer (huellas distintas). | Igual. |
| Cambio de `JWT_CLAVE_USUARIO` / `JWT_CLAVE_ADMIN` | Efecto previsto (no probado explícitamente): todas las sesiones de ese rol dejarían de valer (firma distinta). | No aplica. |

Nota: este trabajo entrega el **mecanismo**; los endpoints de cambio y recuperación de contraseña pertenecen a otras tareas. El mecanismo se activa automáticamente cuando cambia `password_hash`.

## 4. Procedimiento operativo (sin valores)

### 4.1 Quién provee y custodia las claves

- La provisión y la custodia de las claves corresponden al **procedimiento autorizado del propietario** del despliegue. Este documento no indica herramientas ni comandos ni valores para obtenerlas.
- Se requieren **tres valores independientes**, cada uno de **al menos 32 caracteres Unicode**: `<clave-de-al-menos-32-caracteres>` para `REVOCACION_CLAVE`, otro para `JWT_CLAVE_USUARIO` y otro para `JWT_CLAVE_ADMIN`. No se derivan unos de otros y no se reutilizan entre entornos (desarrollo, pruebas, producción).
- Este repositorio, los agentes de IA y la documentación **no proveen ni conocen** los valores.

### 4.2 Dónde se guardan

- En un **gestor de secretos** o como **variable de entorno del servidor** que ejecuta el Backend, con acceso restringido al proceso y al operador.
- **Nunca** en el repositorio, en `docs/`, en un `.env` versionado, en capturas, en tickets, en registros de consola ni en la tabla `auditorias`.
- Si se usa un archivo `.env` local, debe estar excluido del control de versiones; este procedimiento no requiere abrirlo ni mostrarlo.
- Las copias de seguridad de la configuración del servidor deben tratarse como secretos.

### 4.3 Puesta en marcha

1. Defina `REVOCACION_CLAVE=<clave-de-al-menos-32-caracteres>` en el entorno del proceso (obligatoria).
2. Para que las sesiones no cerradas puedan sobrevivir a los reinicios o para ejecutar varias instancias (ambos casos pendientes de verificar con procesos reales, sección 7), defina también `JWT_CLAVE_USUARIO=<clave-de-al-menos-32-caracteres>` y `JWT_CLAVE_ADMIN=<clave-de-al-menos-32-caracteres>`, distintas entre sí y de la anterior.
3. En despliegues con varias instancias, configure **exactamente los mismos tres valores** en todas.
4. Arranque el Backend. Según el código de la composición, si alguna variable es inválida la composición falla con uno de los mensajes fijos de la sección 2 antes de `app.listen`; corrija la configuración sin imprimir el valor. Tenga en cuenta que `scripts/arranqueServidor.js` ejecuta antes pasos previos (registros de arranque, lectura de la credencial de MySQL, conexión y consulta a MySQL), por lo que un fallo de esos pasos puede ocurrir antes de validar las claves; el arranque real **sigue pendiente de verificación** (sección 7, punto 6).

### 4.4 Rotación

- **Cambiar `JWT_CLAVE_USUARIO` o `JWT_CLAVE_ADMIN`** debe invalidar **todas** las sesiones de ese rol, porque la firma anterior ya no verifica (efecto previsto a partir de la lectura del código; no se probó explícitamente la rotación ni con procesos reales).
- **Cambiar `REVOCACION_CLAVE`** debe invalidar **todas** las sesiones de **ambos** roles, porque todas las huellas cambian (efecto previsto a partir de la lectura del código; no se probó explícitamente la rotación ni con procesos reales).
- No existe rotación sin corte: el código admite una sola clave activa por variable. Planifique una **ventana de mantenimiento** y avise a los usuarios de que deberán iniciar sesión de nuevo.
- Al rotar, reinicie **todas las instancias a la vez** con los nuevos valores para evitar que unas acepten y otras rechacen.
- Rote también ante sospecha de filtración, salida de personal con acceso o exposición accidental en un registro.
- Los valores anteriores deben retirarse del gestor de secretos tras la rotación.

### 4.5 No registrar ni auditar las claves

- No incluya las claves en registros de aplicación, en trazas de errores, en métricas, en `auditorias` ni en mensajes de commit.
- El código no registra las claves ni la huella: la fila `sesion_cerrada` solo lleva el `jti`. **VERIFICADO EN CÓDIGO** (prueba de que token, huella, hash y clave no aparecen en las filas ni en consola).
- Al diagnosticar un fallo de arranque, comparta únicamente el **mensaje fijo**, nunca el valor de la variable.

## 5. Variables relacionadas (TSK-112, origen del cliente)

No forman parte de las claves de sesión, pero se leen del mismo entorno y se validan antes que ellas al componer (**VERIFICADO EN CÓDIGO**, `src/utils/origenCliente.js`):

| Variable | Función |
|---|---|
| `CONFIAR_CLOUDFLARE` | Solo el valor exacto `true` activa la confianza en las cabeceras de Cloudflare para resolver la IP real del cliente; cualquier otro valor la desactiva (se usa la dirección de la conexión directa). |
| `CLOUDFLARE_RANGOS` | Lista de rangos CIDR (IPv4 o IPv6) que se consideran borde de Cloudflare. Ningún rango se incluye de fábrica. Con `CONFIAR_CLOUDFLARE=true`, un valor ausente o con un CIDR inválido hace fallar la composición (`Configuracion de origen invalida…`). |

## 6. Lista de comprobación previa al despliegue

Marque cada punto antes de exponer el servicio:

- [ ] `REVOCACION_CLAVE` definida en el entorno del proceso, de al menos 32 caracteres Unicode.
- [ ] Si se requiere que las sesiones puedan sobrevivir a reinicios o usar varias instancias: `JWT_CLAVE_USUARIO` y `JWT_CLAVE_ADMIN` definidas, de al menos 32 caracteres Unicode.
- [ ] Las tres claves son distintas entre sí.
- [ ] Las tres claves fueron provistas conforme al procedimiento autorizado del propietario y no se reutilizan de otro entorno.
- [ ] Las claves están en el gestor de secretos o en el entorno del servidor, y **no** en el repositorio ni en un `.env` versionado.
- [ ] En despliegues con varias instancias, las tres claves son idénticas en todas.
- [ ] El arranque completo con `scripts/arranqueServidor.js` se probó en un entorno de ensayo (aún pendiente de verificación): con una variable inválida la composición falla con mensaje fijo y sin mostrar el valor; con valores válidos escucha.
- [ ] Se acordó la ventana y el procedimiento de rotación (sección 4.4) y quién la ejecuta.
- [ ] Se informó al equipo de que, en el primer despliegue con este mecanismo, **se prevé que todas las sesiones existentes dejen de valer** (credenciales sin huella, rechazadas según el código y las pruebas con dobles).
- [ ] Se ejecutaron las pruebas del repositorio (`node --test tests/revocacionSesion.test.js` y `npm test`) en el entorno de entrega.
- [ ] Se verificaron los puntos de la sección 7 que apliquen a su despliegue.

## 7. Lo NO verificado

Los siguientes puntos **no se comprobaron** y no deben darse por ciertos:

1. **Consulta JSON de `auditorias` contra MySQL real.** La búsqueda del cierre usa un filtro sobre el campo JSON `detalle` (`jti`) además de titular, acción, entidad y fecha. Solo se probó la forma de la consulta con dobles de Sequelize; **NO VERIFICADO** que el dialecto MySQL la acepte ni el SQL exacto generado. Si el SQL fuera rechazado, el sistema falla cerrado (503) para las solicitudes autenticadas.
2. **Rendimiento e índices.** Se supone que el índice de la clave foránea `id_usuario` acota la búsqueda, pero **NO VERIFICADO** el plan de ejecución ni el costo con volumen real. Cada solicitud autenticada realiza dos lecturas adicionales (cierres y hash); no se midió su impacto.
3. **Crecimiento y retención de filas `sesion_cerrada`.** No hay política de depuración definida; **NO VERIFICADO** su volumen ni su limpieza.
4. **Varias instancias y reinicios reales.** El comportamiento con claves compartidas y con reinicio se probó solo con composiciones sucesivas sobre dobles en un mismo proceso (reinicio simulado); **NO VERIFICADO** con procesos reiniciados de verdad, servidores distintos, balanceador, persistencia real del cierre en MySQL, réplicas de lectura (retardo de replicación entre el cierre y la consulta) ni sincronía de relojes entre instancias.
4b. **Concurrencia y estado tras un error de cierre.** El cierre doble se probó solo de forma secuencial con dobles: **NO VERIFICADO** con cierres concurrentes de la misma sesión (podrían escribirse varias filas). Solo se probó con un doble el fallo **previo a la escritura**; **NO VERIFICADO** el fallo posterior a persistir (resultado ambiguo de la transacción o fallo posterior de la auditoría de cierre), tras el cual la sesión podría haber quedado cerrada aunque el cliente reciba un error.
5. **Precisión de fechas en MySQL.** La ventana del cierre usa `fecha >= instante de emisión`; **NO VERIFICADO** el redondeo de fracciones de segundo ni la zona horaria de la columna `DATETIME` con una base real.
6. **Arranque real con `scripts/arranqueServidor.js`.** El script lee `process.env` y la composición exige `REVOCACION_CLAVE`, pero antes de componer ejecuta pasos previos (registros de arranque, lectura de la credencial de MySQL, conexión y consulta a MySQL). **NO VERIFICADO** el arranque completo contra MySQL real con las variables definidas, ni el orden exacto entre esos pasos y el fallo de configuración; las pruebas del repositorio solo ejercitan la composición con dobles. Hasta verificarlo, «falla cerrado al arrancar» debe entenderse solo como «la composición lanza el error antes de `app.listen`» según la lectura del código.
7. **Gestores de secretos y despliegue concreto.** Este documento no asume ninguno; **NO VERIFICADO** cómo se inyectarán las variables en el servidor de producción ni el comportamiento de Cloudflare u otro proxy respecto a las cabeceras de autorización.
8. **Endpoints de cambio y recuperación de contraseña.** No existen en este alcance; **NO VERIFICADO** el flujo completo de punta a punta, solo que un cambio de `password_hash` invalida las credenciales previas.

## 8. Resumen de mensajes fijos

| Mensaje | Causa |
|---|---|
| `Configuración de revocación incompleta.` | `REVOCACION_CLAVE` ausente, corta (menos de 32 caracteres Unicode) o no textual. |
| `Configuración de claves JWT no válida.` | Alguna `JWT_CLAVE_*` presente pero corta, vacía, no textual, repetida entre roles o igual a `REVOCACION_CLAVE`. |
| `Dependencias de revocación incompletas.` | Error de composición interno: falta alguna operación de revocación en los servicios de sesión (no es un error de configuración del operador). |

Ninguno de estos mensajes incluye el valor de las variables.
