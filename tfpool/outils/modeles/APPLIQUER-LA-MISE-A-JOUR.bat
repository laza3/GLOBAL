@echo off
chcp 65001 >nul
title Mise a jour de TF POOL
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 goto nonode
if not exist "outils\appliquer-mise-a-jour.mjs" goto incomplete
node "outils\appliquer-mise-a-jour.mjs"
echo.
pause
exit /b 0

:nonode
echo Node.js est introuvable sur ce PC : la mise a jour ne peut pas etre appliquee.
pause
exit /b 1

:incomplete
echo Les fichiers de la mise a jour sont incomplets.
echo Faites un clic droit sur le ZIP puis "Extraire tout", ouvrez le dossier obtenu et relancez ce fichier.
pause
exit /b 1
