@echo off
setlocal
title Info Hoarder stopper
cd /d "%~dp0"

set "PORT="
for /f "delims=" %%p in ('node -p "require('./config.json').port" 2^>nul') do set "PORT=%%p"
if not defined PORT set "PORT=8787"

powershell -NoProfile -Command "$c = Get-NetTCPConnection -LocalPort %PORT% -State Listen -ErrorAction SilentlyContinue; if ($c) { Stop-Process -Id $c.OwningProcess -Force; Write-Host 'Info Hoarder stopped.' } else { Write-Host 'Info Hoarder was not running.' }"
pause
exit /b 0
