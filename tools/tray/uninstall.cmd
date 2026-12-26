@echo off
setlocal

for %%I in ("%~dp0JueguinTray.exe") do set "EXE=%%~fI"

if exist "%EXE%" (
  echo Stopping JueguinTray if running...
  "%EXE%" --quit
)

echo Removing Start with Windows entry...
reg delete "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v "JueguinTray" /f >nul 2>&1

echo Uninstalled JueguinTray.
exit /b 0
