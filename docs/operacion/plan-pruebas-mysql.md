# Plan de pruebas con MySQL real (NO EJECUTADO)

Estado: plan concreto, sin ejecutar. Cubre TSK-114 (revocación de sesión), TSK-116 (verificación de edad presencial) y TSK-118 (recuperación asistida) y la composición real de TSK-119.

## 0. Autorización previa obligatoria

Nada de este plan se ejecuta sin autorización expresa del propietario. Antes de empezar se necesita su confirmación escrita sobre cada punto:

| # | Autorización | Confirmada |
|---|---|---|
| 1 | Encender Laragon/MySQL en el equipo de pruebas | Pendiente |
| 2 | Crear la base de prueba NUEVA y desechable indicada en 2.2 | Pendiente |
| 3 | Cargar en ella el esquema aprobado v3.2 mediante el procedimiento seguro de 2.2 (copia temporal fuera del repositorio sin las sentencias `CREATE DATABASE` y `USE`) | Pendiente |
| 4 | Crear el usuario de BD dedicado de mínimos privilegios de 2.3 | Pendiente |
| 5 | Ejecutar los casos de las secciones 4 a 6 y la carga de volumen de 4.9 | Pendiente |
| 6 | Eliminar la base de prueba al terminar (sección 8) | Pendiente |

Mientras no estén las seis, ningún agente enciende el motor, crea bases ni usuarios, ni abre conexiones. Las pruebas automáticas del repositorio (`npm test`) no usan MySQL y no se modifican por este plan.

## 1. Objetivo y alcance

Comprobar contra un MySQL real lo que los dobles de las pruebas actuales no demuestran:

- bloqueo `FOR UPDATE` y serialización en la verificación de edad y en el canje;
- `UPDATE` condicionado y uso único del código;
- lectura de la última emisión con `ORDER BY id_auditoria DESC` y reemisión dentro del mismo segundo;
- consulta del `jti` dentro del JSON de `auditorias` y su plan de ejecución;
- escaneo de `auditorias` por `id_registro` en la verificación de edad;
- rendimiento, zona horaria y precisión de fechas;
- claves JWT y de restablecimiento estables tras reiniciar el proceso.

Fuera de alcance: cambios de esquema (cualquier índice nuevo sería una propuesta al propietario, nunca se crea durante las pruebas), pruebas de AdminWeb/Frontend/Android y pruebas contra la base real.

## 2. Requisitos

### 2.1 Entorno

- Equipo local con Laragon y MySQL encendido SOLO tras la autorización 1. Anotar versión de MySQL, motor (InnoDB) y `transaction_isolation` (esperado `REPEATABLE-READ`), `innodb_lock_wait_timeout`, `time_zone` y `sql_mode`.
- Node y las dependencias ya instaladas del repositorio; sin dependencias nuevas.
- Las pruebas con MySQL viven fuera de `npm test`: se activan con una variable explícita (propuesta: `MYSQL_PRUEBAS=SI_BASE_DESECHABLE`) y se rechazan si el nombre de la base no es el de 2.2 o si el servidor no responde `@@port`, `DATABASE()` y `CURRENT_USER()` esperados (misma defensa de dos capas de `scripts/arranqueServidor.js`). Estos archivos de prueba se crean en una tarea posterior autorizada; este plan no los incluye.

### 2.2 Base de prueba nueva y desechable

- Nombre propuesto: `currinchero_prueba_tsk119` (distinto de la base real y de `licoreria_junin_currinchero_v32`, que usa el modo de pruebas aisladas).
- Se crea vacía con el mismo juego de caracteres y la misma colación del SQL oficial (`CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`) y se carga con el esquema aprobado v3.2 (21 tablas y 8 ENUM) mediante el procedimiento seguro de 2.2.1. Tras cargarlo se comprueba con el verificador de lectura existente (`scripts/verificarLecturaMysql.js`) o con consultas a `information_schema` que las 21 tablas y los 8 ENUM coinciden.
- Nunca se reutiliza ni se apunta a la base real; si hay duda sobre el destino, se detiene la ejecución.

#### 2.2.1 Procedimiento seguro de carga del SQL oficial (PENDIENTE de aprobación expresa del propietario; no ejecutado)

Hecho comprobado en solo lectura: el SQL oficial (DERCAS 7.4.3, líneas 3423 a 3425 de `docs/DERCAS.md`) comienza con dos sentencias que apuntan a la base OFICIAL:

```
CREATE DATABASE IF NOT EXISTS licoreria_junin_currinchero_v32 CHARACTER SET utf8mb4
COLLATE utf8mb4_0900_ai_ci;
USE licoreria_junin_currinchero_v32;
```

Ejecutar el script tal cual crearía o seleccionaría la base oficial `licoreria_junin_currinchero_v32` y cargaría las tablas en ella. Por eso el script NO se ejecuta tal cual. El resto del script (las 21 sentencias `CREATE TABLE IF NOT EXISTS`, los dos `INSERT ... WHERE NOT EXISTS` de los roles `Administrador` y `Usuario`, la consulta de verificación con `DATABASE()` y `SHOW TABLES`) no nombra ninguna base y actúa solo sobre la base seleccionada.

Procedimiento, que solo se ejecuta tras la aprobación expresa del propietario y el orden de la sección 0:

1. Verificación previa del servidor, antes de crear nada: conectarse con la cuenta administrativa del propietario (nunca con el usuario dedicado de 2.3) y ejecutar `SHOW DATABASES`, que solo permite comprobar la presencia o ausencia de bases POR NOMBRE; anotar si existe `licoreria_junin_currinchero_v32` y qué otras bases hay. Si la base oficial existe en el servidor, el plan se DETIENE y se pide al propietario una decisión expresa: aportar evidencia autorizada de no afectación o proporcionar un servidor o puerto de pruebas sin esa base; mientras no la tome, no se crea nada. Si `currinchero_prueba_tsk119` ya existe, se detiene la ejecución (no se reutiliza una base de origen desconocido).
2. Crear la base desechable vacía: `CREATE DATABASE currinchero_prueba_tsk119 CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;`. No se ejecuta ninguna otra sentencia de creación.
3. Copiar el SQL oficial a un archivo temporal FUERA del repositorio y del árbol de trabajo (por ejemplo en una carpeta temporal del sistema, con un nombre como `esquema_v32_prueba.sql`). El archivo del DERCAS y cualquier SQL versionado en el repositorio no se modifican, no se mueven y no se reescriben.
4. Retirar de ESA COPIA exactamente estas tres líneas físicas, y ninguna más: la sentencia `CREATE DATABASE IF NOT EXISTS licoreria_junin_currinchero_v32 CHARACTER SET utf8mb4` (línea 3423), su continuación `COLLATE utf8mb4_0900_ai_ci;` (línea 3424) y la sentencia `USE licoreria_junin_currinchero_v32;` (línea 3425). Comprobar que la copia ya no contiene el texto `licoreria_junin_currinchero_v32` en ninguna sentencia ejecutable (los comentarios que lo mencionen no se ejecutan) y que no contiene ninguna otra sentencia `CREATE DATABASE`, `CREATE SCHEMA`, `USE`, `DROP` ni `GRANT`; si aparece alguna, se detiene la ejecución.
5. Conectarse a la base desechable con la cuenta administrativa del propietario seleccionándola de forma explícita en la conexión (parámetro de base de datos del cliente, no mediante una sentencia dentro del archivo), y ANTES de cargar nada ejecutar `SELECT DATABASE();`. Debe devolver exactamente `currinchero_prueba_tsk119`. Ejecutar también `SHOW DATABASES;` y confirmar que la base oficial sigue ausente, igual que en el paso 1. `SHOW DATABASES` solo comprueba presencia o ausencia por nombre; no demuestra nada sobre el contenido de ninguna base. Si la base oficial aparece en la lista, el plan se detiene y se pide la decisión del propietario descrita en el paso 1.
6. Criterio de parada: si `SELECT DATABASE()` devuelve cualquier otro valor (incluido `NULL` o la base oficial), si la base oficial existe en el servidor antes de empezar o aparece en cualquier momento, si la copia conserva las sentencias retiradas, si algún paso falla o ante cualquier duda, se detiene la ejecución, no se reintenta con otros parámetros y se informa al propietario.
7. Cargar la copia en esa conexión (por ejemplo con el comando `source` del cliente de MySQL o con la importación de MySQL Workbench sobre la base seleccionada). Con las 21 tablas creadas, la consulta de verificación del propio script (`information_schema.tables WHERE table_schema = DATABASE()`) debe devolver 21.
8. Verificación posterior: `SHOW DATABASES;` vuelve a mostrar que la base oficial sigue ausente (comprobación solo por nombre; si apareciera, el plan se detiene según el paso 6); `SHOW TABLES;` sobre la base desechable lista las 21 tablas; y las comprobaciones de M-01 y M-02 (esquema y ENUM) coinciden con el modelo aprobado.
9. Eliminar la copia temporal al terminar la carga (sección 8) y no guardarla en el repositorio.

Este procedimiento solo cambia la copia temporal; no modifica el SQL oficial del DERCAS ni ningún archivo del repositorio, y no autoriza por sí mismo ninguna de las acciones descritas.

### 2.3 Usuario de BD dedicado

- Usuario nuevo (propuesta: `currinchero_prueba`) con acceso solo desde `127.0.0.1` y solo sobre la base de 2.2.
- Privilegios mínimos: `SELECT`, `INSERT`, `UPDATE` sobre las tablas que ejercitan los casos (`usuarios`, `roles`, `permisos`, `rol_permisos`, `auditorias` y las de catálogo/pedidos que use la prueba de extremo a extremo). Sin `DELETE`, sin `DROP`, sin `ALTER`, sin `CREATE`, sin `GRANT`, sin `SUPER`.
- La clave se genera al crearlo, se guarda solo en la sesión del propietario y se introduce por teclado como en `arrancarServidor` (`leerContrasenaOculta`). No se escribe en archivos, informes ni registros.
- La carga del esquema (procedimiento seguro de 2.2.1) y la creación de la base y del usuario las hace el propietario (o un agente con su autorización expresa) con una cuenta administrativa distinta, que no se entrega a las pruebas.

### 2.4 Variables de entorno de la prueba

`REVOCACION_CLAVE`, `JWT_CLAVE_USUARIO`, `JWT_CLAVE_ADMIN` y `RESTABLECIMIENTO_CLAVE`: valores ficticios generados al inicio de cada ejecución (por ejemplo 24 bytes aleatorios en hexadecimal), distintos entre sí, de al menos 32 caracteres y nunca impresos ni registrados. En el caso 4.10 se conservan entre procesos, pasándolas al proceso hijo por entorno, las cuatro claves, cada una por su función: `REVOCACION_CLAVE` (de ella depende la huella `ph` que liga cada credencial al `password_hash`; si cambia, TODAS las sesiones dejan de valer aunque `JWT_CLAVE_USUARIO` y `JWT_CLAVE_ADMIN` se conserven), `JWT_CLAVE_USUARIO` y `JWT_CLAVE_ADMIN` (firma de las credenciales de Usuario y de Administrador) y `RESTABLECIMIENTO_CLAVE` (firma de los códigos de restablecimiento). Para conservar sesiones tras un reinicio hacen falta `REVOCACION_CLAVE` y la clave JWT del rol correspondiente; para conservar un código pendiente hace falta `RESTABLECIMIENTO_CLAVE` y, porque el MAC cubre la huella del `password_hash`, que ese hash no haya cambiado. Los casos que cambian las claves deliberadamente (M-41 y M-43) se declaran como tales: cambiar la clave JWT o `REVOCACION_CLAVE` invalida las sesiones, y cambiar `RESTABLECIMIENTO_CLAVE` invalida los códigos.

## 3. Datos ficticios

- Correos `*@example.test`, nombres genéricos, teléfonos de ejemplo, contraseñas ficticias generadas por la prueba; hashes Argon2id creados por la propia prueba con `generarHash`.
- Cuentas mínimas: 3 Administradores activos con permiso `cuentas.acceso.restablecer` (los tres emisores de M-15, que reparten sus emisiones sin superar 10 por Administrador en 15 minutos; M-35 y la prueba de saturación de M-15 usan Administradores o reinicios de proceso propios para no mezclar presupuestos, y la cuenta ajena que no puede ser destinataria es una de ellas), 3 Usuarios activos adultos, 1 Usuario menor, 1 Usuario inactivo, 1 cuenta con rol sin permisos. Una fecha de nacimiento exacta en el límite de 18 años.
- Permisos de prueba insertados SOLO en la base de prueba: los de carga, `edad.verificar` y `cuentas.acceso.restablecer` asignados al rol `Administrador`. En la base real, el alta de estas filas la decide y registra el propietario.
- Volumen para 4.9: filas de `auditorias` generadas por script con ids de usuario ficticios y acciones variadas, marcadas con `detalle` que contenga `{"datoPrueba": true}`.
- Nada de datos personales reales, imágenes ni documentos.

## 4. Casos mínimos por funcionalidad

Cada caso registra: versión de MySQL, resultado, tiempos y, cuando se indica, el plan de `EXPLAIN` (formato texto y `EXPLAIN ANALYZE` si la versión lo permite). Los criterios numéricos son propuestas de partida que el propietario puede ajustar antes de ejecutar.

### 4.1 Esquema y conexión

| Caso | Pasos | Criterio |
|---|---|---|
| M-01 | Conectar con el usuario dedicado, leer `@@port`, `DATABASE()` y `CURRENT_USER()` | Coinciden con la base y la cuenta de la prueba; falla cerrada en otro destino |
| M-02 | Comparar tablas y ENUM con el modelo aprobado | 21 tablas y 8 ENUM sin diferencias; ningún DDL ejecutado por la aplicación |
| M-03 | Intentar `CREATE`, `ALTER` y `DELETE` con el usuario dedicado | Todos rechazados por privilegios |
| M-04 | Leer un `id_usuario` mayor que 2^53 con la conexión de la aplicación | Llega como texto sin pérdida de cifras (`supportBigNumbers`, `bigNumberStrings`) |

### 4.2 Verificación de edad: `FOR UPDATE` y serialización (TSK-116)

| Caso | Pasos | Criterio |
|---|---|---|
| M-05 | Dos solicitudes simultáneas de `registrarPresencial` para el mismo Usuario (dos conexiones reales, 20 repeticiones) | Exactamente una fila `verificacion_edad_presencial`; una respuesta `nueva:true` y otra `nueva:false`; sin fila duplicada |
| M-06 | Mantener abierta una transacción con `SELECT ... FOR UPDATE` sobre el Usuario y lanzar otra verificación | La segunda espera; con `innodb_lock_wait_timeout` corto responde 503 `no_disponible` y no deja fila |
| M-07 | Dos verificaciones simultáneas de Usuarios distintos | No se bloquean entre sí |
| M-08 | Menor, inactivo, Administrador e inexistente | 409 `edad_no_permitida`, 409 `cuenta_no_activa`, 404 y 404 sin filas nuevas |
| M-09 | Límite de 18 años en la zona de Ecuador (UTC-5) con reloj controlado en la aplicación | Cumple el día del aniversario según el cálculo de `registroService`; coincide con la fecha `DATE` leída de MySQL |

### 4.3 Verificación de edad: escaneo por `id_registro` (TSK-116)

| Caso | Pasos | Criterio |
|---|---|---|
| M-10 | `EXPLAIN` de `existeVerificacionPresencial` (accion, entidad e `id_registro` enlazado) con la tabla vacía y con volumen creciente: 1 000, 10 000, 100 000 y 1 000 000 filas ficticias | Documentar tipo de acceso, filas examinadas y si usa índice; confirmar o descartar el escaneo completo que asume el diseño |
| M-11 | Medir latencia p50 y p95 de `verificarEdad` (con cuenta leída por clave primaria) en cada volumen, con y sin la caché positiva | Propuesta: p95 menor de 50 ms hasta 100 000 filas; la caché positiva evita la segunda consulta |
| M-12 | Si el p95 supera el criterio | Registrar la evidencia y elevar al propietario la propuesta de un índice (decisión de esquema; no se crea durante la prueba) |

### 4.4 Recuperación asistida: emisión y reemisión (TSK-118)

| Caso | Pasos | Criterio |
|---|---|---|
| M-13 | Emitir un código y leer la última emisión con `ORDER BY id_auditoria DESC` por `id_usuario` enlazado | Devuelve la fila recién escrita; `EXPLAIN` indica el índice de la clave foránea `id_usuario` y el coste del orden |
| M-14 | Dos emisiones para el mismo titular dentro del mismo segundo (reloj de la aplicación congelado, filas con la misma `fecha`) | Cada una tiene `id_auditoria` distinto; la última lectura es la segunda; el primer código da 400 `codigo_no_valido` y el segundo canjea |
| M-15 | Emisiones concurrentes para el mismo titular, sin desactivar ningún control. Precondiciones: el limitador de emisión admite 10 emisiones por Administrador en 15 minutos y como máximo 4 emisiones en curso a la vez en todo el proceso (la quinta simultánea recibe 429 `demasiadas_solicitudes`); la reautenticación admite 5 fallos por Administrador. Se usan 3 Administradores ficticios con permiso `cuentas.acceso.restablecer`, cada uno con su sesión y su contraseña correcta, y lotes de 4 emisiones simultáneas desde 4 conexiones, de modo que ningún Administrador supere 10 emisiones en la ventana (por ejemplo 2 lotes de 4 repartidos entre ellos, 8 emisiones en total) | Todas las emisiones del lote responden 201 con códigos distintos; serializadas por `FOR UPDATE` sobre la fila del titular; una fila `codigo_restablecimiento_emitido` por emisión con `id_usuario` del titular, huellas de nonce distintas y sin código ni nonce; tras el último lote solo el código de la fila de `id_auditoria` mayor canjea (200) y los demás dan 400 `codigo_no_valido`. Una prueba aparte, fuera de este caso, observa el 429 de saturación con una sincronización determinista y sin desactivar ni modificar ningún limitador: en la capa de aplicación de la composición de prueba se envuelve el repositorio de restablecimiento con una barrera (o un doble de latencia) que retiene dentro de la transacción las cuatro primeras emisiones en curso hasta que la prueba lanza la quinta; esa quinta, con Administrador y contraseña correctos, recibe 429 `demasiadas_solicitudes` sin llegar al repositorio, y solo después se libera la barrera para que las cuatro retenidas terminen con 201. Observables: la quinta no escribe fila ni consume presupuesto de emisión, el contador de trabajos activos del limitador llegó a 4 y las cuatro primeras dejan su fila |
| M-16 | Fallo de la auditoría de emisión simulado SIN cambiar el esquema ni los privilegios: un doble de fallo en la capa de la aplicación que lanza al escribir la fila de emisión (el repositorio de altas se envuelve en la composición de prueba, nunca en el código de producción), o una violación real de una restricción existente con datos ficticios, provocada por un envoltorio de prueba del repositorio de altas que cambia el `id_usuario` de la fila de emisión por uno inexistente, de modo que MySQL rechaza la inserción por `fk_auditoria_usuario` (el flujo de producción nunca escribe un `id_usuario` inexistente, porque lo lee antes con bloqueo). Cualquier alternativa que cambie el esquema o los privilegios (triggers, revocar o conceder `INSERT`, alterar tablas) queda fuera de este plan y exigiría autorización expresa del propietario y un procedimiento de restauración documentado antes de ejecutarse | 503 `no_disponible`, respuesta sin código, transacción revertida y sin fila de emisión |
| M-17 | `EXPLAIN` de la lectura de la última emisión con 1 000 000 de filas de `auditorias` y 100 000 filas del mismo titular | Documentar si hay `filesort` y el tiempo; p95 propuesto menor de 20 ms |

### 4.5 Recuperación asistida: canje y uso único (TSK-118)

| Caso | Pasos | Criterio |
|---|---|---|
| M-18 | Dos canjes simultáneos del mismo código desde dos conexiones y el mismo origen (20 repeticiones, cada una con un código nuevo). Precondiciones: el limitador del canje admite como máximo 4 canjes en curso a la vez y 5 fallos por correo y origen en 15 minutos, así que cada repetición usa un correo y un titular distintos (o reinicia el proceso) para que el fallo del segundo canje no acumule más de 5 fallos por correo | Observables funcionales, no un `affectedRows` concreto: exactamente un 200 `{restablecido:true}` y el otro 400 `codigo_no_valido`; el `password_hash` cambia una sola vez; una sola fila `restablecimiento_canjeado` y una fila `restablecimiento_rechazado` (sin datos personales). El perdedor se rechaza al releer la cuenta bloqueada (hash distinto) y no llega a ejecutar el `UPDATE`; solo el canje ganador lo ejecuta, y su `affectedRows` es 1 |
| M-19 | Canje con la cuenta desactivada entre la lectura previa por correo y la transacción (el titular se desactiva con una conexión de prueba mientras el canje espera el bloqueo de la fila) | 400 `codigo_no_valido` uniforme; el canje se rechaza al releer la cuenta bloqueada (estado distinto de `activo`) antes de ejecutar el `UPDATE`; el hash no cambia, no hay fila `restablecimiento_canjeado` y sí una `restablecimiento_rechazado`. La condición `AND estado = 'activo'` del `UPDATE` es una segunda defensa que en este flujo no se alcanza y su efecto de 0 filas solo puede comprobarse con una prueba del repositorio que llame al `UPDATE` directamente con la cuenta ya inactiva |
| M-20 | Fallo de la auditoría del canje dentro de la transacción, simulado como en M-16 (doble de fallo en la capa de la aplicación o violación real de `fk_auditoria_usuario` con datos ficticios), sin cambiar esquema ni privilegios | Reversión completa: el hash vuelve al anterior; 503; el mismo código sigue siendo válido hasta su vigencia |
| M-21 | Canje correcto | Hash Argon2id nuevo (forma aprobada); `updated_at` actualizado; la contraseña anterior ya no inicia sesión y la nueva sí |
| M-22 | Interbloqueo o espera agotada provocados entre un canje y una emisión del mismo titular, con dos conexiones que bloquean filas en orden contrario o con `innodb_lock_wait_timeout` reducido solo en la sesión de prueba (sin cambiar el esquema ni los privilegios) | Una de las dos transacciones aborta; respuesta 503 sin cambios parciales (el servicio no reintenta por sí mismo); el reintento manual procede |
| M-23 | Rechazo uniforme: correo inexistente, MAC alterado, nonce no vigente, cuenta inactiva y huella distinta. Precondición: el limitador admite 5 fallos por correo y origen en 15 minutos y 20 por origen, así que cada rama usa un correo distinto o se reinicia el proceso entre ramas, y no se superan 20 intentos fallidos desde el mismo origen | Mismo estado, cuerpo y cabeceras; sin escritura de hash; una fila `restablecimiento_rechazado` por intento sin datos personales |

### 4.6 Revocación de sesión y consulta JSON del `jti` (TSK-114)

| Caso | Pasos | Criterio |
|---|---|---|
| M-24 | Cerrar sesión y consultar `existeSesionCerrada` | Devuelve true para ese `jti` desde su emisión y false para otro `jti` o un cierre anterior a la credencial |
| M-25 | `EXPLAIN` de `existeSesionCerrada` (`id_usuario` enlazado, accion, entidad, `fecha >= desde`, JSON `detalle.jti`) con volumen creciente de `auditorias` | Documentar la expresión generada por Sequelize para el JSON, si usa el índice de `id_usuario` y filas examinadas; criterio propuesto p95 menor de 20 ms con 100 000 filas del mismo titular |
| M-26 | Un `jti` con comillas o caracteres especiales no llega a la consulta | Rechazado por el formato UUID v4 antes de consultar |
| M-27 | Cambiar `password_hash` (canje o cambio de contraseña) | Todas las credenciales emitidas antes dejan de ser válidas (401 `sesion_no_valida`) en la solicitud siguiente |
| M-28 | Registro de cierre cuando falla la escritura de auditoría, simulado con un doble de fallo en la capa de la aplicación (sin cambiar esquema ni privilegios) | El cierre no se confirma y la respuesta es 503 |

### 4.7 Zona horaria y precisión de fechas

| Caso | Pasos | Criterio |
|---|---|---|
| M-29 | Escribir y leer `fecha`, `created_at` y `updated_at` con `time_zone` de la sesión en `+00:00` y en `-05:00` | Documentar el desplazamiento; la aplicación compara siempre contra instantes UTC consistentes |
| M-30 | Fecha de emisión y expiración de 900 s con fracciones de segundo (`DATETIME` sin fracción), con el reloj de la aplicación controlado mediante la opción `restablecimiento.ahoraSegundos` de la composición de prueba | La vigencia del código la decide el reloj de la aplicación, no MySQL; sin diferencia de un segundo en 14 min 59 s y 15 min 01 s (válido a 899 s, rechazado a 900 s y 901 s) |
| M-31 | `fecha_nacimiento` como `DATE` | Se lee como texto `AAAA-MM-DD` sin corrimiento de día en ninguna zona |
| M-32 | `existeSesionCerrada` con `fecha >= desde` en el borde de un segundo | El cierre ocurrido en el mismo segundo de emisión se considera posterior (comportamiento documentado) |

### 4.8 Extremo a extremo con servidor local

Con el usuario dedicado y la base de prueba, arrancar un servidor local solo en `127.0.0.1` mediante una composición de prueba (no el launcher real ni el aislado). La composición necesita además de las cuatro claves de 2.4 la configuración de cotizaciones y pedidos que lee `src/config/cotizacionConfiguracion.js`, con valores ficticios generados para la prueba. Los límites del servicio son reales y no se desactivan: 10 emisiones y 5 fallos de reautenticación por Administrador en 15 minutos, 5 fallos de canje por correo y origen y 20 por origen en 15 minutos, 4 trabajos simultáneos por limitador y 300 solicitudes por minuto por origen:

| Caso | Pasos | Criterio |
|---|---|---|
| M-33 | Verificar edad por la ruta de edad y registrar un pedido real | Antes de verificar: 422 `edad_no_verificada`; después: 201 |
| M-34 | Emitir código (OP7), canjear (OP8), iniciar sesión con la contraseña nueva | 201, 200, 200; la sesión previa responde 401 |
| M-35 | Límites, cada uno con su propio Administrador o titular ficticio (o reiniciando el proceso entre subcasos) para que no se mezclen: (a) 5 reautenticaciones incorrectas de un Administrador y una sexta solicitud, aunque su contraseña sea correcta; (b) 10 emisiones correctas de otro Administrador y una undécima en 15 minutos; (c) 5 canjes fallidos de un correo desde el mismo origen y un sexto, incluso con un código válido | (a) y (b) 429 `demasiadas_solicitudes`; (c) 429 `demasiados_intentos`; los éxitos y los fallos de infraestructura no cuentan contra los presupuestos de fallos, y un 429 no escribe fila de emisión ni de canje |
| M-36 | Revisar `auditorias` y los registros del servidor tras M-33 a M-35 | Ni código, ni nonce, ni contraseñas, ni hashes, ni claves; solo resultado, vigencia, actor y cuenta |

### 4.9 Rendimiento y volumen

| Caso | Pasos | Criterio |
|---|---|---|
| M-37 | Cargar `auditorias` con 1 000, 10 000, 100 000 y 1 000 000 filas ficticias y repetir M-10, M-17 y M-25 | Tabla comparativa de tiempos y planes por volumen |
| M-38 | 50 solicitudes concurrentes de canje (varios correos y orígenes ficticios) y de inicio de sesión, con los limitadores activos y sin cambiar sus parámetros. Precondición: cada limitador admite como máximo 4 trabajos en curso a la vez, de modo que parte de la ráfaga se rechaza por diseño | Sin errores 5xx inesperados; las solicitudes que superan los 4 trabajos simultáneos o el presupuesto de fallos reciben 429 `demasiados_intentos` (canje e inicios de sesión), y las que superan los 300 por minuto por origen reciben 429 `demasiados_intentos` bajo `/api/usuarios/` y 429 `demasiadas_solicitudes` en el resto; nunca hay más de 4 operaciones Argon2id en curso por limitador (medido con el contador de trabajos activos del limitador en la composición de prueba) y las admitidas responden con su resultado funcional normal |
| M-39 | Tamaño del pool de conexiones frente a transacciones con `FOR UPDATE` | Sin agotamiento ni esperas superiores a `innodb_lock_wait_timeout` |

### 4.10 Claves estables tras reinicio real del proceso

| Caso | Pasos | Criterio |
|---|---|---|
| M-40 | Iniciar sesión (Usuario y Administrador) con `REVOCACION_CLAVE`, `JWT_CLAVE_USUARIO` y `JWT_CLAVE_ADMIN` definidas, reiniciar el proceso con las MISMAS tres claves (y la misma `RESTABLECIMIENTO_CLAVE`) y sin cambiar el `password_hash` de las cuentas | Las credenciales siguen siendo válidas |
| M-41 | Cambio deliberado de claves tras el reinicio, un subcaso por clave: (a) otra `REVOCACION_CLAVE` con las JWT iguales, (b) otras claves JWT con la misma `REVOCACION_CLAVE`, (c) sin claves JWT (aleatorias por proceso) | En los tres subcasos las credenciales anteriores dan 401 `sesion_no_valida` (huella `ph` distinta en (a), firma distinta en (b) y (c)); es el comportamiento esperado, no una regresión |
| M-42 | Emitir un código de restablecimiento, reiniciar con la misma `RESTABLECIMIENTO_CLAVE` (y sin cambiar el `password_hash` del titular) y canjear | El código sigue siendo válido dentro de su vigencia |
| M-43 | Cambio deliberado de la clave: emitir un código y reiniciar con otra `RESTABLECIMIENTO_CLAVE` | 400 `codigo_no_valido`; el hash no cambia; es el comportamiento esperado |
| M-44 | Arrancar sin `RESTABLECIMIENTO_CLAVE`, con una corta o repetida de otra clave | El arranque se rechaza con mensaje fijo antes de pedir la clave de MySQL; ningún valor aparece en pantalla ni en archivos |

## 5. Criterios de aceptación

- Todos los casos de las secciones 4.1 a 4.10 ejecutados con resultado documentado; los de seguridad (M-05, M-14, M-15, M-18, M-19, M-20, M-23, M-27, M-36, M-44) sin ninguna desviación.
- Sin filas duplicadas de verificación o canje, sin código ni secretos en `auditorias` ni en registros y sin cambios de esquema.
- Los tiempos de 4.3, 4.4 y 4.6 dentro de los criterios propuestos o, si no, evidencia entregada al propietario con una propuesta de decisión (sin crear índices en la ejecución).
- Un informe único con: versión de MySQL, parámetros relevantes del servidor, resultado por caso, planes `EXPLAIN` y tablas de volumen.
- Ningún valor de clave, contraseña de BD, código, nonce ni hash en el informe.

## 6. Orden de ejecución propuesto

1. Autorizaciones 1 a 4 y preparación de 2.2 (incluido el procedimiento seguro de 2.2.1, con su verificación previa y su criterio de parada) y 2.3.
2. Casos 4.1 y la comprobación del destino.
3. Casos funcionales y de concurrencia (4.2, 4.4 a 4.6).
4. Fechas y zona horaria (4.7).
5. Extremo a extremo (4.8).
6. Volumen y rendimiento (4.3, 4.9) con la autorización 5.
7. Reinicios de proceso (4.10).
8. Informe y limpieza (sección 8).

## 7. Riesgos

| Riesgo | Mitigación |
|---|---|
| Tocar la base real por un destino mal configurado | Base y usuario nuevos; comprobación de `@@port`, `DATABASE()` y `CURRENT_USER()` antes de cualquier consulta; sin cuentas administrativas en las pruebas |
| Cargar un esquema distinto del aprobado | Usar únicamente el SQL oficial v3.2 (copia temporal solo sin las sentencias `CREATE DATABASE` y `USE`, 2.2.1) y verificar tablas y ENUM (M-02) |
| Que el SQL oficial cree o seleccione la base oficial `licoreria_junin_currinchero_v32` al cargarse | No ejecutarlo tal cual; procedimiento seguro de 2.2.1 con `SELECT DATABASE()` y `SHOW DATABASES` (que solo comprueba presencia o ausencia por nombre) antes y después; si la base oficial existe en el servidor, el plan se detiene y espera la decisión del propietario; pendiente de aprobación expresa del propietario |
| Una simulación de fallo que cambie esquema o privilegios | Solo dobles de fallo en la aplicación o violaciones de restricciones existentes con datos ficticios (M-16, M-20, M-28); cualquier otra alternativa exige autorización expresa y un procedimiento de restauración previo |
| Datos personales reales en la base de prueba | Solo datos ficticios generados por la prueba |
| Filtración de claves o contraseñas | Claves generadas por ejecución, introducidas por teclado o por entorno del proceso hijo, nunca registradas |
| Carga de 1 000 000 de filas que sature el equipo | Volumen escalonado y detención al primer síntoma; ejecución solo con autorización 5 |
| Resultados de rendimiento no representativos (equipo local, un solo proceso, limitadores en memoria) | Declarar el entorno en el informe; no acreditan RNF-014 ni RNF-080 |
| Concurrencia no reproducible | Repeticiones (20 por caso) y registro de la semilla y del orden observado |
| Dejar residuos | Limpieza obligatoria de la sección 8 |

## 8. Limpieza

Con la autorización 6, al terminar: eliminar el usuario dedicado y la base `currinchero_prueba_tsk119`, borrar la copia temporal del SQL de 2.2.1, los scripts de volumen y las evidencias que contengan datos de prueba, apagar Laragon/MySQL si se encendió para esta prueba y entregar el informe. No se toca ninguna otra base. Si la ejecución se interrumpe, la base y el usuario se consideran desechables y se eliminan igualmente con esa autorización.

## 9. Pendiente de decisión del propietario

- Confirmar nombres de la base y del usuario de 2.2 y 2.3 y el puerto del MySQL de pruebas.
- Aprobar expresamente el procedimiento seguro de carga de 2.2.1 (copia temporal del SQL oficial fuera del repositorio sin las sentencias `CREATE DATABASE` y `USE`). Si la base oficial existe en el servidor de pruebas, decidir entre aportar evidencia autorizada de no afectación o proporcionar un servidor o puerto de pruebas sin esa base; hasta esa decisión el plan permanece detenido.
- Aprobar o ajustar los criterios numéricos de rendimiento.
- Decidir, a la vista de la evidencia de M-12 y M-17, si procede proponer un índice sobre `auditorias` (decisión de esquema fuera de este plan).
- Autorizar la creación posterior, en una tarea aparte, de los archivos de prueba con MySQL fuera de `npm test`.
