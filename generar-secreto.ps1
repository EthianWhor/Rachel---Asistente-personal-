<#
    Rachel · genera el secreto del webhook de Telegram

    El "webhook secret" no se obtiene de ningun servicio: se inventa. Es una
    contrasena compartida entre Telegram y nuestra Edge Function, para que la
    funcion pueda distinguir una peticion legitima de un impostor que haya
    descubierto la URL.

    Este script:
      1. Genera una cadena aleatoria de 48 caracteres
      2. La copia al portapapeles (para pegarla en Supabase)
      3. La guarda en .env.local junto al token del bot

    .env.local esta en .gitignore: nunca se sube al repositorio.
#>

$ErrorActionPreference = 'Stop'
$raiz = $PSScriptRoot
$envFile = Join-Path $raiz '.env.local'

# 48 caracteres alfanumericos
$secreto = -join ((48..57) + (65..90) + (97..122) |
                  Get-Random -Count 48 |
                  ForEach-Object { [char]$_ })

# Guardar en .env.local sin duplicar la clave si ya existia
$lineas = @()
if (Test-Path $envFile) {
  $lineas = Get-Content $envFile -Encoding utf8 | Where-Object { $_ -notmatch '^TELEGRAM_WEBHOOK_SECRET=' }
}
$lineas += "TELEGRAM_WEBHOOK_SECRET=$secreto"
# WriteAllLines en vez de Set-Content: en PowerShell 5.1, -Encoding utf8
# escribe con BOM, y eso rompe la primera variable de algunos lectores .env
[System.IO.File]::WriteAllLines($envFile, $lineas, (New-Object System.Text.UTF8Encoding($false)))

Set-Clipboard -Value $secreto

Write-Host ""
Write-Host "  Secreto generado y COPIADO AL PORTAPAPELES:" -ForegroundColor Cyan
Write-Host "  $secreto"
Write-Host ""
Write-Host "  Guardado en .env.local" -ForegroundColor DarkGray
Write-Host ""
Write-Host "  Ahora en Supabase:  Edge Functions -> Secrets -> Add new secret" -ForegroundColor Yellow
Write-Host "     Name:  TELEGRAM_WEBHOOK_SECRET"
Write-Host "     Value: Ctrl+V"
Write-Host ""
