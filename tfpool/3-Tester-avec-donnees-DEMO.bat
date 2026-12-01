@echo off
chcp 65001 >nul
title TF POOL - MODE DEMONSTRATION (donnees fictives)
cd /d "%~dp0"
if not exist "node_modules" (
  echo Double-cliquez d'abord sur "1-Installer-TFPOOL.bat".
  pause
  exit /b 1
)
set NODE_ENV=production
set TFPOOL_DB=%~dp0data\demo\tfpool-demo.db
set TFPOOL_BACKUP_DIR=%~dp0data\demo\backups
set PORT=3001
if not exist "%TFPOOL_DB%" (
  echo Creation des donnees de demonstration FICTIVES...
  call npm run seed:demo
  if errorlevel 1 (
    echo *** Echec de la creation de la demo. Envoyez une photo de cette fenetre.
    pause
    exit /b 1
  )
)
echo ============================================================
echo   MODE DEMONSTRATION - donnees fictives, sans danger.
echo   Adresse : http://localhost:3001
echo   Compte  : demo-gerant      Mot de passe : Demo-2026-Tfpool
echo   (autres comptes : demo-caisse, demo-employe)
echo   Vos vraies donnees ne sont PAS touchees.
echo   Pour recommencer la demo a zero : supprimez le dossier data\demo
echo ============================================================
echo.
start "" cmd /c "timeout /t 4 >nul & start http://localhost:3001"
node dist\server.js
pause
