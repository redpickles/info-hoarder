@echo off
setlocal
title Info Hoarder launcher
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 goto :nonode

rem Read the port from config.json (falls back to 8787)
set "PORT="
for /f "delims=" %%p in ('node -p "require('./config.json').port" 2^>nul') do set "PORT=%%p"
if not defined PORT set "PORT=8787"

rem Already running? Just open the page.
powershell -NoProfile -Command "if (Get-NetTCPConnection -LocalPort %PORT% -State Listen -ErrorAction SilentlyContinue) { exit 0 } else { exit 1 }"
if not errorlevel 1 goto :open

echo Starting Info Hoarder on port %PORT% ...
start "Info Hoarder" cmd /c "node server.js --port %PORT% & if errorlevel 1 pause"

ping -n 3 127.0.0.1 >nul
:open
echo Opening http://localhost:%PORT%/
start "" "http://localhost:%PORT%/"
exit /b 0

:nonode
echo.
echo  Node.js was not found on PATH.
echo  Install Node 22.5 or newer from https://nodejs.org and run this again.
echo.
pause
exit /b 1
