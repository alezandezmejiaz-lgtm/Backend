# Integración con la copia de prueba (TSK-214)

Arranque **separado** `scripts/arranqueIntegracion.js` para integrar Frontend y AdminWeb con la copia `licoreria_prueba_copia` (MySQL local, 24 tablas, migraciones 001 y 002 y semilla 002 aplicadas solo a la copia). No sustituye ni modifica `scripts/arranqueServidor.js` (modo «pruebas aisladas»). Sin conexión real en las pruebas automáticas.

## Qué exige antes de escuchar

- `NODE_ENV=integracion` exacto; base exactamente `licoreria_prueba_copia` (se niega con la original o cualquier nombre con `v32`); usuario exactamente `licoreria_integracion`; host solo `localhost` o `127.0.0.1`; puertos enteros válidos.
- Tras conectar comprueba `DATABASE()`, `CURRENT_USER()` y `@@port`; si no coinciden, cierra y aborta con un mensaje fijo sin datos.
- Consultas de solo lectura: las 24 tablas exactas y al menos una fila en `configuracion_negocio`. Resumen sin secretos: base, tablas, filas de configuración y número de orígenes CORS.
- No lee archivos `.env` ni variables de OpenAI, no pide la clave por teclado y nunca imprime credenciales ni errores del controlador.

## Procedimiento (PowerShell)

1. Cree **fuera del repositorio** un archivo de conexión, por ejemplo `C:\ruta\privada\integracion.ps1`, que solo asigne variables de entorno de la sesión: `$env:NODE_ENV`, `$env:INTEGRACION_MYSQL_USUARIO`, `$env:INTEGRACION_MYSQL_CLAVE`, `$env:INTEGRACION_MYSQL_BASE` y `$env:INTEGRACION_MYSQL_PUERTO`. Opcional: `$env:INTEGRACION_PUERTO_HTTP` (3100 por defecto, de 1024 a 65535). No lo suba a git ni pegue sus valores en chats o documentos.
2. Cárguelo con dot-source: `. 'C:\ruta\privada\integracion.ps1'`.
3. Desde `Backend`, ejecute `npm run integracion`. Escucha solo en `127.0.0.1`.
4. Al terminar, cierre la ventana o elimine las variables de la sesión (`Remove-Item Env:INTEGRACION_MYSQL_CLAVE`).

## Variables de la composición (opcionales)

`JWT_CLAVE_USUARIO`, `JWT_CLAVE_ADMIN`, `REVOCACION_CLAVE`, `RESTABLECIMIENTO_CLAVE`, `COMPROBANTES_DIR`, `PUSHER_BEAMS_INSTANCE_ID`, `PUSHER_BEAMS_SECRET_KEY`, `COTIZACION_*`, `PEDIDOS_CLAVE_CODIGO`, `COBERTURA_GEOJSON`, `CONFIAR_CLOUDFLARE` y `CLOUDFLARE_RANGOS`. Solo estas pasan a la composición. Sin `REVOCACION_CLAVE`, `RESTABLECIMIENTO_CLAVE` o las claves JWT, se usan claves aleatorias por proceso (las sesiones no sobreviven a un reinicio); sin Pusher no hay avisos push.

## CORS y límites

- Orígenes permitidos, sin comodines: `http://localhost:8100`, `http://localhost:4200` y `http://localhost:4201`, con los métodos y cabeceras que ya usa la composición. `/api/admin/*` sigue sin CORS (mismo origen por proxy).
- Sin verificador de edad, los pedidos reales siguen bloqueados con 422 `edad_no_verificada`. No hay claves de OpenAI: los asistentes responden 503 `asistente_no_configurado` cuando requieren IA.
