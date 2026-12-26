param(
  [string]$Base = 'licoreria_junin_currinchero_v32',
  [string]$Destino = 'C:\Users\aleza\Downloads\respaldos_mysql_licoreria\diarios',
  [string]$LoginPath = 'licoreria',
  [int]$DiasDeRetencion = 14
)
$ErrorActionPreference = 'Stop'
$bin = 'C:\laragon\bin\mysql\mysql-8.4.3-winx64\bin'
New-Item -ItemType Directory -Force $Destino | Out-Null
icacls $Destino /inheritance:r | Out-Null
icacls $Destino /grant:r "$($env:USERNAME):(OI)(CI)F" 'SYSTEM:(OI)(CI)F' 'Administrators:(OI)(CI)F' | Out-Null
$marca = Get-Date -Format 'yyyyMMdd_HHmmss'
$archivo = Join-Path $Destino "${Base}_$marca.sql"
& "$bin\mysqldump.exe" "--login-path=$LoginPath" --single-transaction --routines --triggers --events --default-character-set=utf8mb4 --result-file=$archivo $Base
if ($LASTEXITCODE -ne 0) { throw "mysqldump falló con código $LASTEXITCODE" }
if (-not (Test-Path $archivo) -or (Get-Item $archivo).Length -lt 1024) { throw 'El respaldo está vacío o no se creó.' }
$hash = (Get-FileHash $archivo -Algorithm SHA256).Hash
Set-Content -Path "$archivo.sha256" -Value "$hash  $(Split-Path $archivo -Leaf)" -Encoding ascii
Get-ChildItem $Destino -Filter "${Base}_*.sql*" | Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-$DiasDeRetencion) } | Remove-Item -Force
"RESPALDO OK: $archivo ($([math]::Round((Get-Item $archivo).Length / 1KB)) KB) SHA256 $hash"
