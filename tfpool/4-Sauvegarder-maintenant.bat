@echo off
chcp 65001 >nul
title TF POOL - Sauvegarde
cd /d "%~dp0"
echo Sauvegarde de la base TF POOL...
call npm run backup
echo.
echo Les sauvegardes sont dans le dossier : %~dp0data\backups
pause
