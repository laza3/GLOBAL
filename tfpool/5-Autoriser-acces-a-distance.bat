@echo off
chcp 65001 >nul
title TF POOL - Autoriser l'acces a distance (Tailscale)
net session >nul 2>&1
if errorlevel 1 goto needadmin
netsh advfirewall firewall delete rule name="TF POOL acces distant (Tailscale)" >nul 2>&1
netsh advfirewall firewall add rule name="TF POOL acces distant (Tailscale)" dir=in action=allow protocol=TCP localport=3000 remoteip=100.64.0.0/10 profile=any
if errorlevel 1 goto fail
echo.
echo ============================================================
echo   C'est fait. Le reseau prive Tailscale peut maintenant
echo   joindre TF POOL (port 3000) sur ce PC.
echo   Lisez ACCES-A-DISTANCE.txt pour la suite.
echo ============================================================
pause
exit /b 0

:needadmin
echo Ce fichier doit etre lance EN ADMINISTRATEUR.
echo.
echo  Fermez cette fenetre, faites un CLIC DROIT sur
echo  "5-Autoriser-acces-a-distance.bat" puis choisissez
echo  "Executer en tant qu'administrateur".
echo.
pause
exit /b 1

:fail
echo.
echo *** La regle n'a pas pu etre creee. Envoyez une photo de cette fenetre.
pause
exit /b 1
