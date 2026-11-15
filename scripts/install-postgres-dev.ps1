# Local development only: install PostgreSQL 17 using the password stored in .env
# Usage (from the workspace folder):  powershell -ExecutionPolicy Bypass -File scripts\install-postgres-dev.ps1
$ErrorActionPreference = 'Stop'
$envFile = Join-Path $PSScriptRoot '..\.env'
$line = Get-Content $envFile | Where-Object { $_ -like 'PG_SUPERUSER_PASSWORD=*' }
if (-not $line) { throw 'PG_SUPERUSER_PASSWORD not found in .env' }
$pw = ($line -replace '^PG_SUPERUSER_PASSWORD=', '').Trim()
winget install --id PostgreSQL.PostgreSQL.17 --exact --silent --accept-package-agreements --accept-source-agreements `
  --override "--mode unattended --unattendedmodeui none --superpassword $pw --serverport 5432 --disable-components stackbuilder"
if ($LASTEXITCODE -eq 0) { Write-Host 'PostgreSQL 17 installed.' } else { Write-Host "winget exit code: $LASTEXITCODE" }
