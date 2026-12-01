@echo off
chcp 65001 >nul
title TF POOL - MODE DEMONSTRATION (donnees fictives)
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 goto nonode
if not exist "node_modules" goto notinstalled
if not exist "dist\server.js" goto notinstalled
set NODE_ENV=production
set TFPOOL_DB=%~dp0data\demo\tfpool-demo.db
set TFPOOL_BACKUP_DIR=%~dp0data\demo\backups
set PORT=3001
if exist "%TFPOOL_DB%" goto run
echo Creation des donnees de demonstration FICTIVES...
node dist\cli-seed-demo.js
if errorlevel 1 goto seedfail

:run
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
exit /b 0

:nonode
echo Node.js n'est pas installe. Double-cliquez d'abord sur "1-Installer-TFPOOL.bat".
pause
exit /b 1

:notinstalled
echo Le logiciel n'est pas pret. Double-cliquez d'abord sur "1-Installer-TFPOOL.bat".
pause
exit /b 1

:seedfail
echo *** Echec de la creation de la demo. Envoyez une photo de cette fenetre.
pause
exit /b 1
