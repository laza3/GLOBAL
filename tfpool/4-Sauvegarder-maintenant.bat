@echo off
chcp 65001 >nul
title TF POOL - Sauvegarde
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 goto nonode
if not exist "dist\cli-backup.js" goto notinstalled
echo Sauvegarde de la base TF POOL...
node dist\cli-backup.js
echo.
echo Les sauvegardes sont dans le dossier : %~dp0data\backups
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
