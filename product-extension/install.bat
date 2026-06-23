@echo off
setlocal EnableExtensions
cd /d "%~dp0"

echo.
echo ========================================
echo  Eruri Lecture Downloader - Windows
echo  Native helper installer
echo ========================================
echo.

if not exist "%~dp0manifest.json" (
  echo [ERROR] manifest.json not found.
  echo Run this file from the unzipped release folder.
  exit /b 1
)

if not exist "%~dp0native\install-helper-windows.ps1" (
  echo [ERROR] native\install-helper-windows.ps1 not found.
  exit /b 1
)

echo Before continuing:
echo   1. Open chrome://extensions
echo   2. Enable Developer mode
echo   3. Load unpacked -^> select THIS folder:
echo      %~dp0
echo   4. Copy the Extension ID shown on the card
echo.

set "EXTENSION_ID="
set /p EXTENSION_ID=Paste Chrome Extension ID: 
if "%EXTENSION_ID%"=="" (
  echo [ERROR] Extension ID is required.
  exit /b 1
)

echo.
echo Installing native helper...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0native\install-helper-windows.ps1" -ExtensionId "%EXTENSION_ID%"
if errorlevel 1 (
  echo.
  echo [ERROR] Install failed.
  exit /b 1
)

echo.
echo Verifying install...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0native\verify-install-windows.ps1" -ExtensionId "%EXTENSION_ID%"
if errorlevel 1 (
  echo.
  echo [ERROR] Verify failed.
  exit /b 1
)

echo.
echo ========================================
echo  Install complete
echo ========================================
echo.
echo Next:
echo   1. Quit Chrome completely ^(all windows^)
echo   2. Reopen Chrome and reload the extension
echo   3. Log in to https://eruri.kangwon.ac.kr/
echo   4. On the course home page, click "Download list"
echo.
echo See INSTALL-WINDOWS.md for troubleshooting.
echo.
pause
