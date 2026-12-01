@echo off
chcp 65001 >nul
title TF POOL - Annuler la derniere mise a jour
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 goto nonode
if not exist "outils\annuler-mise-a-jour.mjs" goto notready
node "outils\annuler-mise-a-jour.mjs"
echo.
pause
exit /b 0

:nonode
echo Node.js est introuvable sur ce PC.
pause
exit /b 1

:notready
echo Aucune mise a jour a annuler (fichier d'annulation absent).
pause
exit /b 1
