@echo off
setlocal

set "CSC=C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%CSC%" set "CSC=C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe"
if not exist "%CSC%" (
  echo Error: .NET Framework 4.x csc.exe was not found.
  exit /b 1
)

set "SRC=%~dp0JueguinTray.cs"
set "OUT=%~dp0JueguinTray.exe"

"%CSC%" /nologo /target:winexe /optimize+ /out:"%OUT%" /r:System.dll /r:System.Core.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll "%SRC%"
if errorlevel 1 (
  echo Error: Failed to compile JueguinTray.exe.
  exit /b 1
)

echo Built: %OUT%
exit /b 0
