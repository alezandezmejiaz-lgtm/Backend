# Arranque local oficial (TSK-219)

`scripts/arranqueLocal.js` inicia el Backend contra la única base oficial `licoreria_junin_currinchero_v32` (MySQL local, 24 tablas tras las migraciones 001 y 002 y la semilla) para Backend, Android, Web y AdminWeb. La copia `licoreria_prueba_copia` queda solo para pruebas aisladas. No sustituye a `arranqueServidor.js` ni a `arranqueIntegracion.js`.

## Guardas antes de escuchar

- `NODE_ENV=local` exacto; base exactamente `licoreria_junin_currinchero_v32` (se niega con la copia o cualquier nombre con prueba, copia o test); usuario exactamente `licoreria_app`; host solo `localhost` o `127.0.0.1`; puertos enteros válidos.
- Tras conectar comprueba `DATABASE()`, `CURRENT_USER()` y `@@port`; si no coinciden, cierra y aborta con un mensaje fijo.
- Solo lectura: las 24 tablas exactas, la columna `usuarios.nota_administrativa` (migración 002) y una fila de `configuracion_negocio`. Resumen sin secretos.
- No lee `.env` ni variables de OpenAI, no pide la clave por teclado y nunca imprime credenciales.

## Procedimiento (PowerShell)

1. Cree **fuera del repositorio** un archivo de conexión que asigne en la sesión `$env:NODE_ENV`, `$env:LICORERIA_MYSQL_USUARIO`, `$env:LICORERIA_MYSQL_CLAVE`, `$env:LICORERIA_MYSQL_BASE` y `$env:LICORERIA_MYSQL_PUERTO`; opcional `$env:LICORERIA_PUERTO_HTTP` (3000 por defecto, de 1024 a 65535). No lo suba a git ni pegue sus valores en chats o documentos.
2. Cárguelo con dot-source (`. 'C:\ruta\privada\local.ps1'`) y ejecute `npm run iniciar` desde `Backend`. Escucha solo en `127.0.0.1`.
3. Al terminar, elimine las variables de la sesión.

## Composición, CORS y límites

- Solo pasan a la composición `JWT_CLAVE_USUARIO`, `JWT_CLAVE_ADMIN`, `REVOCACION_CLAVE`, `RESTABLECIMIENTO_CLAVE`, `COMPROBANTES_DIR`, `PUSHER_BEAMS_*`, `COTIZACION_*`, `PEDIDOS_CLAVE_CODIGO`, `COBERTURA_GEOJSON`, `CONFIAR_CLOUDFLARE` y `CLOUDFLARE_RANGOS`. Las claves JWT presentes deben ser válidas o el arranque se niega; las ausentes se generan aleatorias por proceso (las sesiones no sobreviven a un reinicio).
- CORS sin comodines: `http://localhost:8100` (Web), `http://localhost:4200` y `:4201` (AdminWeb), `https://localhost` y `capacitor://localhost` (Android). `/api/admin/*` no lleva CORS (AdminWeb usa mismo origen por proxy). Pool de 5 conexiones.
- Sin verificador de edad los pedidos reales siguen bloqueados (422 `edad_no_verificada`); sin claves de OpenAI los asistentes responden 503 `asistente_no_configurado`.
- Un emulador Android alcanza el equipo por `10.0.2.2`, no por `127.0.0.1`: use `adb reverse tcp:3000 tcp:3000`.
