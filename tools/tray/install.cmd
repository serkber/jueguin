@echo off
setlocal

for %%I in ("%~dp0JueguinTray.exe") do set "EXE=%%~fI"

if exist "%EXE%" (
  echo Stopping existing JueguinTray instance if running...
  "%EXE%" --quit
  ping -n 2 127.0.0.1 >nul
)

call "%~dp0build.cmd"
if errorlevel 1 exit /b 1

echo Registering Start with Windows...
reg add "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v "JueguinTray" /t REG_SZ /d "\"%EXE%\"" /f
if errorlevel 1 (
  echo Error: Failed to register startup entry in HKCU\Software\Microsoft\Windows\CurrentVersion\Run.
  exit /b 1
)

echo Starting JueguinTray...
start "" "%EXE%"
echo Done.
exit /b 0
