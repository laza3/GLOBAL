@echo off
chcp 65001 >nul
title TF POOL Manager - Serveur (NE PAS FERMER cette fenetre)
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js est introuvable. Double-cliquez d'abord sur "1-Installer-TFPOOL.bat".
  pause
  exit /b 1
)
if not exist "node_modules" (
  echo Le logiciel n'est pas encore installe.
  echo Double-cliquez d'abord sur "1-Installer-TFPOOL.bat".
  pause
  exit /b 1
)
if not exist "dist\server.js" (
  echo Fichiers manquants. Double-cliquez d'abord sur "1-Installer-TFPOOL.bat".
  pause
  exit /b 1
)
set NODE_ENV=production
echo ============================================================
echo   TF POOL Manager - serveur en marche
echo   Adresse sur CE PC : http://localhost:3000
echo   NE FERMEZ PAS cette fenetre pendant que la salle travaille.
echo   Pour arreter proprement : appuyez sur Ctrl+C
echo ============================================================
echo.
start "" cmd /c "timeout /t 4 >nul & start http://localhost:3000"
node dist\server.js
echo.
echo Le serveur s'est arrete.
pause
