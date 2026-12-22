# Contratos REST — Backend (propuesta pendiente de aprobación por AG-007)

**Nota (2026-12-22):** de la sección «Autenticación» (rutas /auth/*) quedan SUPERADOS únicamente las rutas y métodos contradictorios, a favor de las rutas reales /api/usuarios/* y /api/admin/sesion adoptadas por docs/modulos/M1/1.1.3-contratos-de-identidad.md. Los demás aspectos de esa sección (nombres de campos, respuestas, errores, límites, vigencia y revocación) no se deciden aquí y siguen pendientes según la sección 4 de ese documento. El resto de este archivo no se modifica.

Base: `/api`. Cuerpos y respuestas en JSON. Las rutas protegidas requieren `Authorization: Bearer <token>`.
Las respuestas de `/auth`, `/catalogo` y `/admin` llevan `Cache-Control: no-store`.

## Integración local (Frontend y AdminWeb)

**URL base:** `http://localhost:3000/api` (`PORT` en `.env`). Comprobación: `GET /health`.

**CORS:** solo estos orígenes, salvo que `CORS_ORIGINS` (orígenes exactos separados por comas, sin barra
final) reemplace la lista:
`http://localhost:4200`, `http://localhost:4201`, `http://127.0.0.1:4200`, `http://127.0.0.1:4201`,
`http://localhost:8100` y `https://localhost` (Capacitor en Android).
Sin `CORS_ORIGINS` y fuera del entorno local autorizado no se permite ningún origen. Métodos: `GET`, `POST`,
`PATCH`, `DELETE`. Cabeceras: `Authorization`, `Content-Type`; el cliente puede leer `Retry-After`.
No se usan cookies: no enviar `withCredentials`. Si se usa otro puerto, hay que añadirlo en `CORS_ORIGINS`.

**Android:** desde `https://localhost`, el WebView puede bloquear llamadas a una API `http://`. El emulador ve
el equipo como `10.0.2.2`. Esa configuración pertenece a Frontend y no está probada.

**Límites que afectan al desarrollo:** el login cuenta también los intentos correctos (5 por IP y correo, 30
por IP cada 15 min) y el registro admite 10 por IP. Reiniciar el Backend reinicia los contadores.

**Durante la demostración:** no cambiar estados de cuentas (`usuarios.estado`) en MySQL; un cambio directo
puede dejar vigentes tokens anteriores. La revocación de sesiones es provisional y funciona solo en el entorno
local de prueba. No borrar filas de `auditorias`.

## Errores

```json
{ "error": { "codigo": "VALIDACION", "mensaje": "...", "detalles": [{ "campo": "...", "mensaje": "..." }] } }
```

| HTTP | Códigos |
|---|---|
| 400 | `VALIDACION`, `SOLICITUD_NO_VALIDA` |
| 401 | `NO_AUTENTICADO`, `CREDENCIALES_INVALIDAS` |
| 403 | `SIN_PERMISO`, `CUENTA_NO_HABILITADA` |
| 404 | `NO_ENCONTRADO` |
| 409 | `CORREO_REGISTRADO`, `CATEGORIA_DUPLICADA`, `CATEGORIA_CON_PRODUCTOS`, `STOCK_INSUFICIENTE`, `STOCK_FUERA_DE_RANGO` |
| 413 | `SOLICITUD_NO_VALIDA` |
| 422 | `EDAD_NO_PERMITIDA` |
| 429 | `DEMASIADAS_SOLICITUDES` (con `Retry-After`) |
| 500 | `ERROR_INTERNO` |
| 503 | `AUTENTICACION_NO_CONFIGURADA` |

No se admiten campos ni parámetros de consulta no documentados.

## Autenticación

| Método y ruta | Permiso | Entrada | Salida |
|---|---|---|---|
| `POST /auth/registro` | Público; 10 por IP cada 15 min | `nombreCompleto` (3–150), `correo` (≤150), `telefono` (≤20, mínimo 7 dígitos), `password` (mínimo 8, máximo 72 bytes), `fechaNacimiento` (`AAAA-MM-DD`, 18 años o más), `aceptaTerminos: true` | 201 `{usuario}`; no inicia sesión |
| `POST /auth/login` | Público; 30 por IP y 5 por IP y correo cada 15 min | `correo`, `password` | 200 `{token, tipo, expiraEnSegundos, usuario}` |
| `GET /auth/yo` | Autenticado | — | 200 `{usuario}` |

| `POST /auth/logout` | Autenticado | Sin cuerpo | 204; el token usado queda revocado |

`usuario`: `{id, nombreCompleto, correo, telefono, rol}`; `rol` es `Usuario` o `Administrador`.

**Cierre de sesión (RF-011, RF-089):** revoca solo el token presentado; las demás sesiones del usuario siguen activas.
Después, ese token responde 401 `NO_AUTENTICADO`, también en `/auth/logout`. Si la respuesta no es 204 ni 401,
el cliente no debe dar la sesión por cerrada en el servidor. Los tokens sin `jti` o sin versión de sesión
se rechazan.

**Mecanismo provisional, autorizado solo en un entorno local de prueba.** La autenticación se habilita
únicamente si se cumplen a la vez, con coincidencia exacta:

- `NODE_ENV`: `test` o `development`.
- `DB_HOST`: `localhost`, `127.0.0.1` o `::1`.
- `JWT_SECRET`: al menos 32 bytes.

En cualquier otro caso (incluido un valor omitido, `staging` o `production`) no se emiten ni se aceptan
tokens: el login y toda ruta autenticada que reciba un token responden 503 `AUTENTICACION_NO_CONFIGURADA`.
La guardia confía en esas variables: no puede distinguir un servidor que se declare `development` y use una
base en el mismo equipo. `npm run provision:prueba` exige las mismas dos primeras condiciones.

Se guarda en
`auditorias` con `entidad: sesiones`. `sesion_cerrada` revoca un `jti`; `sesiones_invalidadas` cambia la versión
de sesión de la cuenta. No borrar esas filas mientras pueda quedar vigente un token anterior (máximo 24 h).

**Cambio de estado de cuentas (RF-012, RF-189, RF-190):** debe hacerse con `usuarioService.changeStatus`, que
cambia el estado e invalida las sesiones anteriores en una transacción. Todavía no tiene ruta HTTP.
Si el estado se cambia directamente en MySQL, los tokens anteriores solo quedan invalidados cuando, estando la
cuenta deshabilitada, llega una petición con uno de ellos o un inicio de sesión con la contraseña correcta.
**Sin esa petición, reactivar la cuenta revive los tokens no vencidos.**

**No disponibles:** recuperación y cambio de contraseña (RF-010), ni desvinculación de Pusher Beams (RF-294).

## Catálogo (Usuario o Administrador)

| Método y ruta | Parámetros | Salida |
|---|---|---|
| `GET /catalogo/categorias` | — | `{datos: [{id, nombre, descripcion, imagenUrl}]}` |
| `GET /catalogo/productos` | `busqueda`, `categoria`, `disponible` (`true`/`false`), `orden` (`nombre`, `precio_asc`, `precio_desc`), `pagina`, `limite` (≤100) | `{datos: [Producto], paginacion: {pagina, limite, total}}` |
| `GET /catalogo/productos/:id` | — | `{producto}` |

`Producto`: `{id, nombre, descripcion, marca, presentacion, precio, imagenUrl, categoria: {id, nombre}, disponible}`.
`precio` es texto con dos decimales. Solo aparecen productos activos de categorías activas.
Cada palabra de `busqueda` (máximo 5) debe aparecer en nombre, descripción, marca o presentación.

## Administración (solo Administrador)

Cada ruta exige el rol `Administrador` **y** el permiso de la operación registrado en `rol_permisos`; si no,
responde 403 `SIN_PERMISO`. `gestionar` no incluye `consultar`.

| Permiso | Operaciones |
|---|---|
| `categorias.consultar` | `GET /admin/categorias` |
| `categorias.gestionar` | `POST`, `PATCH`, `DELETE` de categorías |
| `productos.consultar` | `GET /admin/productos`, `GET /admin/productos/:id` |
| `productos.gestionar` | `POST`, `PATCH`, `DELETE` de productos |
| `inventario.consultar` | `GET /admin/inventario`, `GET .../movimientos` |
| `inventario.gestionar` | `PATCH /admin/inventario/:idProducto`, `POST .../movimientos` |
| `usuarios.consultar` | `GET /admin/usuarios` |

`GET /admin/usuarios`: parámetros `pagina`, `limite` (≤100); responde
`{datos: [{id, nombreCompleto, correo, telefono, rol, estado}], paginacion: {pagina, limite, total}}`,
ordenado por `id`. Contiene datos personales: `Cache-Control: no-store`.

**Entorno de prueba local:** `npm run provision:prueba` agrega lo que falte (`JWT_SECRET` en `.env`, los
permisos y el primer Administrador). La contraseña generada queda solo en `.env.admin-prueba` (ignorado por Git).
`npm run provision:prueba -- --revisar` solo consulta. Ambos exigen `NODE_ENV` `test` o `development`, `DB_HOST`
local y la base `licoreria_junin_currinchero_v32`. No es un procedimiento de producción.

| Método y ruta | Entrada | Salida |
|---|---|---|
| `GET /admin/categorias` | — | `{datos}` con `activo` y `totalProductos` |
| `POST /admin/categorias` | `nombre`, `descripcion?`, `imagenUrl?` (https), `activo?` | 201 `{categoria}` |
| `PATCH /admin/categorias/:id` | Uno o más de los campos anteriores | `{categoria}` |
| `DELETE /admin/categorias/:id` | — | 204; 409 si tiene productos |
| `GET /admin/productos` | `busqueda`, `categoria`, `estado` (`activo`/`inactivo`), `orden`, `pagina`, `limite` | `{datos, paginacion}` con `activo`, `stockActual`, `stockMinimo` |
| `GET /admin/productos/:id` | — | `{producto}` |
| `POST /admin/productos` | `idCategoria`, `nombre`, `precio`, `descripcion?`, `marca?`, `presentacion?`, `imagenUrl?`, `activo?`, `stockMinimo?` | 201 `{producto}` con existencias en 0 |
| `PATCH /admin/productos/:id` | Los mismos campos, salvo `stockMinimo` | `{producto}` |
| `DELETE /admin/productos/:id` | — | `{resultado: "eliminado" \| "desactivado"}` |
| `GET /admin/inventario` | `estado` (`bajo`/`agotado`), `pagina`, `limite` | `{datos, paginacion}` |
| `PATCH /admin/inventario/:idProducto` | `stockMinimo` | `{inventario}` |
| `GET /admin/inventario/:idProducto/movimientos` | `pagina`, `limite` | `{datos, paginacion}` |
| `POST /admin/inventario/:idProducto/movimientos` | `tipo` (`entrada`, `salida`, `ajuste`), `cantidad`, `motivo` (obligatorio en ajuste) | 201 `{inventario, movimiento}` |

`cantidad` es un entero positivo en entradas y salidas, y con signo en ajustes.
`bajo` significa `stockActual <= stockMinimo`.

**Objetos de respuesta:**

- `inventario`: `{idProducto, stockActual, stockMinimo, stockBajo, agotado}`; en el listado añade
  `producto: {id, nombre, presentacion, activo}`.
- `movimiento`: `{id, idProducto, idUsuario, tipo, cantidadCambio, motivo, fecha}`. La solicitud usa `cantidad`,
  pero la respuesta devuelve **`cantidadCambio`**, siempre con signo (las salidas son negativas).

**Longitudes máximas:** categoría `nombre` 100; producto `nombre` 150, `marca` y `presentacion` 100;
`descripcion` 2000; `imagenUrl` 500 (https). En los campos opcionales de texto y en `imagenUrl`, `""` o `null`
dejan el valor vacío.

**Clientes con ruta relativa `/api`:** `ng serve` necesita un proxy de `/api` hacia `http://localhost:3000`;
se configura en cada cliente.

**Aviso para AdminWeb:** el registro de movimientos **no es idempotente**; repetir la solicitud repite el movimiento.
