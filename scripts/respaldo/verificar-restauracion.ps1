param(
  [Parameter(Mandatory = $true)][string]$Archivo,
  [string]$BaseOrigen = 'licoreria_junin_currinchero_v32',
  [string]$BaseTemporal = 'licoreria_verificacion_respaldo_tmp',
  [string]$LoginPath = 'licoreria'
)
$ErrorActionPreference = 'Stop'
if ($BaseTemporal -notmatch '_tmp$' -or $BaseTemporal -eq $BaseOrigen) { throw 'La base temporal debe terminar en _tmp y ser distinta de la base de origen.' }
$bin = 'C:\laragon\bin\mysql\mysql-8.4.3-winx64\bin'
$mysql = "$bin\mysql.exe"
$esperado = (Get-Content "$Archivo.sha256" -ErrorAction Stop).Split(' ')[0]
$real = (Get-FileHash $Archivo -Algorithm SHA256).Hash
if ($esperado -ne $real) { throw 'La suma SHA256 del respaldo no coincide.' }
& $mysql "--login-path=$LoginPath" -e "DROP DATABASE IF EXISTS ``$BaseTemporal``; CREATE DATABASE ``$BaseTemporal`` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;"
Get-Content $Archivo -Raw -Encoding UTF8 | & $mysql "--login-path=$LoginPath" --default-character-set=utf8mb4 $BaseTemporal
if ($LASTEXITCODE -ne 0) { throw 'La restauración falló.' }
$consulta = "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='{0}' AND table_type='BASE TABLE'"
$tablasOrigen = [int](& $mysql "--login-path=$LoginPath" -N -B -e ($consulta -f $BaseOrigen))
$tablasTemporal = [int](& $mysql "--login-path=$LoginPath" -N -B -e ($consulta -f $BaseTemporal))
if ($tablasOrigen -ne $tablasTemporal) { throw "Tablas distintas: origen $tablasOrigen, restauradas $tablasTemporal" }
$tablas = & $mysql "--login-path=$LoginPath" -N -B -e "SELECT table_name FROM information_schema.tables WHERE table_schema='$BaseOrigen' AND table_type='BASE TABLE' ORDER BY 1"
$diferencias = @()
foreach ($t in $tablas) {
  $a = [long](& $mysql "--login-path=$LoginPath" -N -B -e "SELECT COUNT(*) FROM ``$BaseOrigen``.``$t``")
  $b = [long](& $mysql "--login-path=$LoginPath" -N -B -e "SELECT COUNT(*) FROM ``$BaseTemporal``.``$t``")
  if ($a -ne $b) { $diferencias += "$t origen=$a restaurada=$b" }
}
& $mysql "--login-path=$LoginPath" -e "DROP DATABASE ``$BaseTemporal``;"
if ($diferencias.Count -gt 0) { throw ('Filas distintas: ' + ($diferencias -join '; ')) }
"RESTAURACION VERIFICADA: $tablasTemporal tablas y todas las filas coinciden con $BaseOrigen; base temporal eliminada."
