@echo off
rem Opens a console window that probes the Reasoning budget slider (see probe-reason.js).
rem The probe runs against the active LLM connection set in Settings.
title Info Hoarder - Reasoning probe
cd /d "%~dp0"
echo Info Hoarder - Reasoning probe: the same puzzle at reasoning 0 and at the slider value.
node probe-reason.js
echo.
echo Done. Close this window (or press Ctrl+C above) when finished.
pause
