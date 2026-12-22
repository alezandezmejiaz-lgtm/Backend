# Configuración de las claves de sesión y de restablecimiento (TSK-114, TSK-115 y TSK-118)

> **Advertencia.** Este documento **no contiene secretos ni valores reales**. Todos los valores se escriben con marcadores como `<clave-de-al-menos-32-caracteres>`. No copie en este archivo, en el repositorio, en registros, en capturas ni en mensajes de commit ninguna clave real.

**Alcance.** Describe las cuatro variables de configuración que usa el Backend: tres para firmar y revocar las sesiones de los roles `Usuario` y `Administrador` y una (`RESTABLECIMIENTO_CLAVE`, TSK-118) para firmar los códigos de restablecimiento asistido de contraseña (11.1.3 OP7 y OP8). También describe qué ocurre con las sesiones en cada escenario y el procedimiento operativo para gestionarlas. No modifica el esquema MySQL ni el modelo de 21 tablas.

**Convención de estado.** Cada afirmación se marca así:

- **VERIFICADO EN CÓDIGO**: se leyó en el código fuente o en las pruebas del repositorio (rutas indicadas), y el comportamiento se comprobó, cuando se indica, con **dobles en memoria y reinicio simulado dentro de un mismo proceso**. Esto **no** equivale a haberlo comprobado con MySQL real, con procesos distintos ni con varias instancias.
- **NO VERIFICADO / PENDIENTE DE VERIFICAR**: no se comprobó con ejecución real ni con lectura de código; debe validarse antes de depender de ello (sección 7), en particular la persistencia con MySQL real, los reinicios reales de proceso y las varias instancias.

Fuentes leídas (solo lectura): `src/utils/credencialJwt.js` (`leerClaveRevocacion`, `leerClavesJwt`, `leerClaveRestablecimiento`, `crearCalculadorHuella`, `huellasIguales`), `src/utils/codigoRestablecimiento.js`, `src/services/restablecimientoService.js`, `scripts/arranqueServidor.js` (`validarClavesEntorno`), `src/config/composicionAdministracion.js`, `src/services/sesionAdminService.js`, `src/services/sesionUsuarioService.js`, `src/repositories/datosPruebaRepository.js`, `src/repositories/identidadRepository.js`, `src/utils/origenCliente.js` (variables de TSK-112) y `tests/revocacionSesion.test.js`.

---

## 1. Qué hace cada variable

| Variable | ¿Obligatoria? | Función |
|---|---|---|
| `REVOCACION_CLAVE` | **Sí** | Clave del HMAC-SHA256 con el que se calcula la **huella** del `password_hash` de la cuenta. La huella (32 caracteres hexadecimales) viaja en cada credencial emitida (reclamación `ph`). En cada solicitud se recalcula con el hash vigente y se compara: si la contraseña cambió, la huella difiere y **todas las credenciales previas dejan de valer**. Las credenciales sin huella se rechazan. **VERIFICADO EN CÓDIGO** |
| `JWT_CLAVE_USUARIO` | No | Clave estable de firma HS256 de las credenciales del rol `Usuario` (audiencia `currinchero-usuario`). Sin ella, la clave es aleatoria por proceso. **VERIFICADO EN CÓDIGO** |
| `JWT_CLAVE_ADMIN` | No | Clave estable de firma HS256 de las credenciales del panel `Administrador` (audiencia `currinchero-admin`). Sin ella, la clave es aleatoria por proceso. **VERIFICADO EN CÓDIGO** |
| `RESTABLECIMIENTO_CLAVE` | **Sí** para `scripts/arranqueServidor.js` (que la valida siempre); en la composición, solo si se entregan los repositorios de restablecimiento (OP7 y OP8) | Clave del HMAC-SHA256 con el que se firman los **códigos de restablecimiento asistido** de contraseña (RF-010, RF-191; 11.1.3 OP7 y OP8). El código lleva su identificador, su expiración (15 minutos) y un nonce, y su MAC cubre además una huella del `password_hash` vigente: un cambio de contraseña invalida los códigos pendientes. **No es** la clave de firma de las credenciales de sesión ni la de las huellas de sesión. No es aleatoria por proceso: si se configura el mismo valor, un código emitido sigue siendo verificable tras un reinicio dentro de su vigencia. **VERIFICADO EN CÓDIGO** (lectura de `leerClaveRestablecimiento`, `crearCodigoRestablecimiento` y `arranqueServidor.js`); el comportamiento tras un reinicio real o con varias instancias está **pendiente de verificar** (sección 7) |

Consecuencias previstas por el diseño (**VERIFICADO EN CÓDIGO** como lectura del código y pruebas con dobles; el efecto con MySQL real, reinicios reales de proceso y varias instancias está **pendiente de verificar**, sección 7):

- El código está diseñado para guardar el cierre de sesión en la tabla `auditorias` (acción `sesion_cerrada`, entidad `sesiones`, `id_registro` nulo, detalle JSON solo con el `jti`), **independientemente de las claves JWT**. Esa escritura y su lectura posterior solo se probaron con dobles en memoria; **no se comprobó** la persistencia real en MySQL. Además, para que una sesión **no cerrada** pueda sobrevivir a un reinicio, la firma debe poder verificarse después de reiniciar, y eso exige `JWT_CLAVE_USUARIO` y `JWT_CLAVE_ADMIN`; la supervivencia a un reinicio real de proceso **no se comprobó**.
- Las dos claves JWT firman con audiencias distintas: una credencial de un rol no sirve en el otro aunque las claves sean estables.
- La clave no se muestra ni se registra: ni en el detalle de auditoría, ni en los mensajes de error, ni en consola.

## 2. Reglas verificadas en el código

Todas **VERIFICADO EN CÓDIGO** (`credencialJwt.js`, `composicionAdministracion.js`, `scripts/arranqueServidor.js`), es decir, por lectura. **Cobertura por pruebas:** se atribuye a cada regla solo la prueba identificada abajo **por su nombre en el archivo, leído, no ejecutado al redactar este documento**; una regla sin prueba citada no tiene cobertura identificada. Pruebas identificadas: en `tests/revocacionSesion.test.js` — «clave de revocación: ausente, corta o heredada impide componer y no se muestra», «composición: sin REVOCACION_CLAVE válida o sin las lecturas nuevas no se compone», «claves: la longitud mínima cuenta caracteres Unicode, también fuera del plano básico», «claves JWT: ausentes quedan sin definir y las presentes inválidas fallan cerradas sin mostrar valores» y «composición: claves JWT iguales entre roles, iguales a REVOCACION_CLAVE, cortas o no textuales impiden componer»; en `tests/restablecimiento.test.js` — «RESTABLECIMIENTO_CLAVE ausente, corta o repetida falla cerrada con mensaje fijo sin mostrar el valor»; en `tests/composicionReal.test.js` — «sin RESTABLECIMIENTO_CLAVE, con una clave corta o repetida, o sin las claves de revocación o JWT válidas, la composición falla cerrada con mensaje fijo y sin mostrar valores», «validarClavesEntorno acepta el entorno completo y falla cerrada con mensajes fijos», «arrancarServidor sin las claves del entorno falla cerrado antes de crear evidencias, pedir la clave de MySQL o conectar» y «el arranque común valida las claves antes de crear evidencias y de pedir la clave de MySQL, sin imprimir sus valores, y el launcher real no cambia». Ninguna de ellas prueba MySQL real, reinicios reales de proceso ni varias instancias (sección 7). Reglas 1 a 5: las pruebas de claves de `revocacionSesion.test.js` (y, para la regla 3 y la de `RESTABLECIMIENTO_CLAVE`, también las de `restablecimiento.test.js` y `composicionReal.test.js`). Regla 6: «composición: sin REVOCACION_CLAVE válida…», «composición: claves JWT iguales…» y la de `composicionReal.test.js` sobre composición. Regla 7 (cada clave JWT independiente): sin prueba específica identificada. Regla 8: las pruebas con reinicio simulado y dobles («composición real con claves JWT estables…» y «composición real sin claves JWT…», en `revocacionSesion.test.js`). Regla 9 (orden de validación): sin prueba específica identificada. Reglas 10 y 11: las tres pruebas de `composicionReal.test.js` sobre `validarClavesEntorno` y `arrancarServidor`; el arranque completo con MySQL real no se probó.

1. **Longitud mínima: 32 caracteres Unicode** para cada variable. Se cuentan puntos de código (`Array.from(valor).length`), no unidades UTF-16 ni bytes: 16 caracteres fuera del plano básico (por ejemplo, emojis) **no** alcanzan el mínimo; 32 sí.
2. **Deben ser texto.** Un valor propio numérico, un objeto o `null` no es válido y hace fallar la composición. Un valor `undefined` y una propiedad solo heredada del objeto de entorno se tratan como **ausencia** (no como valor inválido).
3. **Distintas entre sí y de `REVOCACION_CLAVE`:** `JWT_CLAVE_USUARIO`, `JWT_CLAVE_ADMIN` y `REVOCACION_CLAVE` deben ser tres valores diferentes. Además, `RESTABLECIMIENTO_CLAVE` debe ser distinta de las otras tres (cuatro valores diferentes): `leerClaveRestablecimiento` compara su valor con cada una de las otras claves que estén definidas.
4. **`REVOCACION_CLAVE` es obligatoria.** Como es obligatoria, su **ausencia** (variable no definida, valor `undefined` o definida solo como propiedad heredada del objeto de entorno) impide componer la aplicación; también la impiden un valor propio vacío, `null`, no textual o con menos de 32 caracteres Unicode. Mensaje fijo: `Configuración de revocación incompleta.`
5. **Las claves JWT son opcionales: la ausencia es válida, pero un valor propio presente debe ser válido.** Se consideran **ausentes** (se usa clave aleatoria por proceso): la variable no definida, el valor `undefined` y la propiedad solo heredada. Se consideran **presentes e inválidas** (la composición falla): el texto vacío, `null`, un valor no textual, un texto de menos de 32 caracteres Unicode, y las claves repetidas entre roles o iguales a `REVOCACION_CLAVE`. Mensaje fijo: `Configuración de claves JWT no válida.`
6. **Falla cerrada en la composición.** Según el código leído (`componerServidorLocal`), la composición lanza el error al validar la configuración, antes de crear los servicios de sesión y antes de que la aplicación llegue a `app.listen`. Esto se probó con dobles llamando directamente a la composición; **no** se probó el arranque completo del proceso (ver sección 7, punto 6). Ningún mensaje contiene el valor recibido.
7. **Cada clave JWT se puede definir de forma independiente.** Si solo se define una, el otro rol sigue con clave aleatoria por proceso.
8. **Sin claves JWT, cada proceso genera una clave aleatoria propia** (`randomBytes(32)`) al componer, solo en memoria. Se prevé que un reinicio invalide **todas** las sesiones de ese rol (observado con un reinicio simulado y dobles; el reinicio real de proceso está pendiente de verificar).
9. **Orden de validación al componer:** primero la configuración de origen del cliente (TSK-112), luego `REVOCACION_CLAVE`, luego las claves JWT y, solo si se entregan los repositorios de restablecimiento, `RESTABLECIMIENTO_CLAVE`.
10. **`RESTABLECIMIENTO_CLAVE` (TSK-118), validada aparte:** debe ser texto de **al menos 32 caracteres Unicode** y distinta de `REVOCACION_CLAVE`, `JWT_CLAVE_USUARIO` y `JWT_CLAVE_ADMIN`. Un valor ausente, `undefined`, no textual, corto o repetido de otra clave lanza `TypeError` con el mensaje fijo `Configuración de restablecimiento no válida.`, sin mostrar el valor. La composición (`componerServidorLocal`) solo la lee si se le entregan `repositorios.restablecimiento`; sin ellos las rutas de restablecimiento no existen y la clave no se exige. `validarClavesEntorno` de `scripts/arranqueServidor.js` (que `arrancarServidor` invoca en la línea 411) la lee siempre, junto con `REVOCACION_CLAVE` y las claves JWT. **VERIFICADO EN CÓDIGO** por lectura; no se ejecutó el arranque real.
11. **Fuente del entorno:** la composición lee `process.env` por defecto (el parámetro `entorno` es inyectable en pruebas). Quien arranque con `scripts/arranqueServidor.js` debe tener las variables en `process.env` del proceso. Ese script ejecuta pasos previos a la composición (registros de arranque, lectura de la credencial de MySQL, conexión y consulta a MySQL); según la lectura de `arrancarServidor`, `validarClavesEntorno` (`REVOCACION_CLAVE`, las claves JWT que estén definidas y `RESTABLECIMIENTO_CLAVE`) se invoca al inicio, antes de crear la carpeta de evidencias y de pedir la credencial de MySQL. El arranque real **sigue pendiente de verificación** (sección 7, punto 6).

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
| **Varias instancias** (pendiente de verificar con instancias reales) | Requisito de diseño: para que una credencial emitida por una instancia **verifique en las otras** deben compartirse `REVOCACION_CLAVE` (la huella `ph`) **y la clave JWT estable del rol correspondiente** (`JWT_CLAVE_USUARIO` para `Usuario` y `JWT_CLAVE_ADMIN` para `Administrador`; la firma depende de ella), además de la persistencia compartida necesaria (la misma base MySQL, donde se guardan los cierres en `auditorias`); para el restablecimiento asistido, también la misma `RESTABLECIMIENTO_CLAVE`. Con esas condiciones se **prevé** que una credencial emitida por una instancia verifique en las otras y que un cierre persistido se vea en todas; solo se probó con composiciones sucesivas en un mismo proceso y dobles, **no** con instancias reales. | Cada proceso genera claves distintas, por lo que se **prevé** que una credencial emitida por una instancia no verifique en las demás. No se recomienda para varias instancias. |
| Falla la consulta de cierres o la lectura del hash | Respuesta 503 `no_disponible`; nunca se concede acceso (falla cerrada). | Igual. |
| Error al cerrar la sesión (`DELETE` responde error) | Ante un error, **el cliente no puede afirmar ni que la sesión quedó cerrada ni que sigue vigente: el estado puede ser desconocido**. Solo se probó con un doble el fallo **previo a la escritura** de la fila (la sesión sigue vigente). **No se probó** el fallo **posterior** a persistir: un resultado ambiguo de la transacción o un fallo posterior de la auditoría de cierre pueden dejar la sesión cerrada aunque se devuelva un error (según la lectura del código). Tras un error, compruebe el estado antes de confiar en él (por ejemplo, intentando usar la credencial) y reintente el cierre. | Igual. |
| Cambio de `REVOCACION_CLAVE` | Efecto previsto (no probado explícitamente): todas las sesiones de ambos roles dejarían de valer (huellas distintas). | Igual. |
| Cambio de `JWT_CLAVE_USUARIO` / `JWT_CLAVE_ADMIN` | Efecto previsto (no probado explícitamente): todas las sesiones de ese rol dejarían de valer (firma distinta). | No aplica. |
| Cambio de `RESTABLECIMIENTO_CLAVE` (TSK-118) | Efecto previsto por lectura del código: todos los **códigos de restablecimiento pendientes** dejarían de verificar (el canje respondería 400 `codigo_no_valido` sin cambiar la contraseña); **no** afecta a las sesiones ya emitidas. No probado con procesos reales. | Igual (la clave no tiene valor aleatorio por proceso: si falta, no se arranca con el script ni se componen las rutas de restablecimiento). |
| **Reinicio** con la **misma** `RESTABLECIMIENTO_CLAVE` y un código emitido (TSK-118) | Previsto por lectura: el código sigue verificable dentro de su vigencia de 15 minutos, porque su MAC depende de la clave configurada, de su propio nonce y del `password_hash`, y porque la comprobación de «último código emitido» lee la fila de auditoría de emisión (`auditorias`), no la memoria del proceso. **Pendiente de verificar con un reinicio real.** | Igual. |

Nota: el mecanismo de revocación se activa automáticamente cuando cambia `password_hash`. Desde TSK-118 existe un camino que lo cambia: el canje del código de restablecimiento (`POST /api/usuarios/restablecimiento`, 11.1.3 OP8), que reemplaza el hash y, por tanto, debería invalidar las credenciales previas del titular (por lectura del código y de este mecanismo; no probado de punta a punta). El endpoint de cambio de contraseña con sesión activa no existe.

## 4. Procedimiento operativo (sin valores)

### 4.1 Quién provee y custodia las claves

- La provisión y la custodia de las claves corresponden al **procedimiento autorizado del propietario** del despliegue. Este documento no indica herramientas ni comandos ni valores para obtenerlas.
- **Claves obligatorias:** `REVOCACION_CLAVE` siempre, y `RESTABLECIMIENTO_CLAVE` cuando se habilita la recuperación asistida (con `scripts/arranqueServidor.js` se valida siempre, porque ese arranque expone OP7 y OP8). **Claves opcionales:** `JWT_CLAVE_USUARIO` y `JWT_CLAVE_ADMIN`; son necesarias solo si las sesiones no cerradas deben sobrevivir a un reinicio o si se ejecutan varias instancias. Cada clave que se defina debe ser un valor independiente de **al menos 32 caracteres Unicode** (`<clave-de-al-menos-32-caracteres>`), distinto de todas las demás definidas. No se derivan unas de otras y no se reutilizan entre entornos (desarrollo, pruebas, producción). No se exigen «cuatro valores» de forma general: el número de valores depende de qué claves opcionales se usen.
- Este repositorio, los agentes de IA y la documentación **no proveen ni conocen** los valores.

### 4.2 Dónde se guardan

- En un **gestor de secretos** o como **variable de entorno del servidor** que ejecuta el Backend, con acceso restringido al proceso y al operador.
- **Nunca** en el repositorio, en `docs/`, en un `.env` versionado, en capturas, en tickets, en registros de consola ni en la tabla `auditorias`.
- Si se usa un archivo `.env` local, debe estar excluido del control de versiones; este procedimiento no requiere abrirlo ni mostrarlo.
- Las copias de seguridad de la configuración del servidor deben tratarse como secretos.

### 4.3 Puesta en marcha

1. Defina `REVOCACION_CLAVE=<clave-de-al-menos-32-caracteres>` en el entorno del proceso (obligatoria).
2. Para que las sesiones no cerradas puedan sobrevivir a los reinicios o para ejecutar varias instancias (ambos casos pendientes de verificar con procesos reales, sección 7), defina también `JWT_CLAVE_USUARIO=<clave-de-al-menos-32-caracteres>` y `JWT_CLAVE_ADMIN=<clave-de-al-menos-32-caracteres>`, distintas entre sí y de la anterior.
3. Defina `RESTABLECIMIENTO_CLAVE=<clave-de-al-menos-32-caracteres>` (TSK-118): obligatoria para arrancar con `scripts/arranqueServidor.js`, que expone el restablecimiento asistido; debe ser distinta de las otras tres y no es la clave de las sesiones.
4. En despliegues con varias instancias, configure **exactamente los mismos valores** de todas las claves definidas en todas las instancias (`REVOCACION_CLAVE`, `RESTABLECIMIENTO_CLAVE` y las claves JWT de cada rol que opere en varias instancias: sin la clave JWT estable de un rol, cada proceso genera una distinta y la credencial de ese rol **no verifica** en otras instancias; ver el paso 2).
5. Arranque el Backend. Según el código de la composición, si alguna variable es inválida la composición falla con uno de los mensajes fijos de la sección 2 antes de `app.listen`; corrija la configuración sin imprimir el valor. Según la lectura de `arrancarServidor`, `validarClavesEntorno` valida `REVOCACION_CLAVE`, las claves JWT definidas y `RESTABLECIMIENTO_CLAVE` al inicio, antes de crear la carpeta de evidencias y de pedir la credencial de MySQL; los demás pasos previos de `scripts/arranqueServidor.js` (registros de arranque, lectura de la credencial de MySQL, conexión y consulta a MySQL) se ejecutan después; el arranque real **sigue pendiente de verificación** (sección 7, punto 6).

### 4.4 Rotación

- **Cambiar `JWT_CLAVE_USUARIO` o `JWT_CLAVE_ADMIN`** debe invalidar **todas** las sesiones de ese rol, porque la firma anterior ya no verifica (efecto previsto a partir de la lectura del código; no se probó explícitamente la rotación ni con procesos reales).
- **Cambiar `REVOCACION_CLAVE`** debe invalidar **todas** las sesiones de **ambos** roles, porque todas las huellas cambian (efecto previsto a partir de la lectura del código; no se probó explícitamente la rotación ni con procesos reales).
- **Cambiar `RESTABLECIMIENTO_CLAVE`** debe invalidar **todos los códigos de restablecimiento pendientes** (el canje respondería 400 `codigo_no_valido`), sin afectar a las sesiones emitidas (efecto previsto por lectura del código; no probado con procesos reales). Conviene rotarla cuando no haya restablecimientos en curso y avisar a los Administradores de que deberán emitir códigos nuevos.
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
- [ ] `RESTABLECIMIENTO_CLAVE` definida en el entorno del proceso, de al menos 32 caracteres Unicode (obligatoria con `scripts/arranqueServidor.js`).
- [ ] Todas las claves que se definan (`REVOCACION_CLAVE`, `RESTABLECIMIENTO_CLAVE` y, si se usan, las dos JWT) son distintas entre sí.
- [ ] Las claves definidas fueron provistas conforme al procedimiento autorizado del propietario y no se reutilizan de otro entorno.
- [ ] Las claves están en el gestor de secretos o en el entorno del servidor, y **no** en el repositorio ni en un `.env` versionado.
- [ ] En despliegues con varias instancias, `REVOCACION_CLAVE`, `RESTABLECIMIENTO_CLAVE` y la clave JWT estable de cada rol (`JWT_CLAVE_USUARIO`, `JWT_CLAVE_ADMIN`; **obligatorias en la práctica** con varias instancias, porque sin ellas cada proceso firma con una clave distinta) son idénticas en todas, y todas usan la misma base MySQL.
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
8. **Cambio y recuperación de contraseña.** No existe un endpoint de cambio con sesión activa. El restablecimiento asistido (TSK-118, OP7 y OP8) existe, pero **NO VERIFICADO** el flujo completo de punta a punta con MySQL real, ni el reinicio real con la misma `RESTABLECIMIENTO_CLAVE` (el plan de pruebas lo prevé como M-42 a M-44 en `docs/operacion/plan-pruebas-mysql.md`), ni el comportamiento con varias instancias que compartan esa clave, solo que un cambio de `password_hash` invalida las credenciales previas según la lectura del código y las pruebas con dobles.

## 8. Resumen de mensajes fijos

| Mensaje | Causa |
|---|---|
| `Configuración de revocación incompleta.` | `REVOCACION_CLAVE` ausente, corta (menos de 32 caracteres Unicode) o no textual. |
| `Configuración de claves JWT no válida.` | Alguna `JWT_CLAVE_*` presente pero corta, vacía, no textual, repetida entre roles o igual a `REVOCACION_CLAVE`. |
| `Configuración de restablecimiento no válida.` | `RESTABLECIMIENTO_CLAVE` ausente, corta (menos de 32 caracteres Unicode), no textual o igual a `REVOCACION_CLAVE`, `JWT_CLAVE_USUARIO` o `JWT_CLAVE_ADMIN` (`leerClaveRestablecimiento`). El mismo mensaje lo lanza `crearCodigoRestablecimiento` si la clave binaria recibida tiene menos de 256 bits. |
| `Dependencias de revocación incompletas.` | Error de composición interno: falta alguna operación de revocación en los servicios de sesión (no es un error de configuración del operador). |

Ninguno de estos mensajes incluye el valor de las variables.
