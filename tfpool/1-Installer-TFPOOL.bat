@echo off
chcp 65001 >nul
title Installation de TF POOL
cd /d "%~dp0"
echo ============================================================
echo   TF POOL - Installation (une seule fois)
echo ============================================================
echo.
where node >nul 2>nul
if errorlevel 1 goto nonode
node -e "process.exit(parseInt(process.versions.node)>=22?0:1)"
if errorlevel 1 goto oldnode
echo Node.js detecte :
node -v
echo.

rem --- Composants : deja inclus dans le dossier (aucun Internet, aucune compilation).
if exist "node_modules\better-sqlite3" goto testdb
echo Les composants ne sont pas dans ce dossier : telechargement (Internet necessaire)...
call npm install --omit=dev --ignore-scripts --no-audit --no-fund
if errorlevel 1 goto npmfail

:testdb
echo Verification de la base de donnees...
node -e "new (require('better-sqlite3'))(':memory:').close()"
if errorlevel 1 goto dbfail

rem --- Logiciel : deja prepare dans le dossier "dist" ; sinon on le construit.
if exist "dist\server.js" goto shortcut
echo Preparation du logiciel (quelques minutes)...
call npm install --ignore-scripts --no-audit --no-fund
if errorlevel 1 goto npmfail
call npm run build
if errorlevel 1 goto npmfail

:shortcut
rem Raccourci sur le Bureau (sans importance si cela echoue)
powershell -NoProfile -Command "$s=(New-Object -ComObject WScript.Shell).CreateShortcut([Environment]::GetFolderPath('Desktop')+'\TF POOL.lnk'); $s.TargetPath='%~dp02-Demarrer-TFPOOL.bat'; $s.WorkingDirectory='%~dp0'; $s.Save()" >nul 2>nul
echo.
echo ============================================================
echo   Installation terminee.
echo   Pour utiliser le logiciel : double-cliquez sur
echo   "2-Demarrer-TFPOOL.bat" (ou sur le raccourci "TF POOL" du Bureau).
echo ============================================================
pause
exit /b 0

:nonode
echo Node.js n'est pas installe sur ce PC.
echo.
echo  1. Une page va s'ouvrir : telechargez Node.js et installez-le
echo     en cliquant "Suivant" partout.
echo  2. REDEMARREZ le PC.
echo  3. Double-cliquez de nouveau sur ce fichier.
echo.
start "" https://nodejs.org
pause
exit /b 1

:oldnode
echo Votre version de Node.js est trop ancienne :
node -v
echo Il faut la version 22 ou plus recente.
echo.
echo  1. Une page va s'ouvrir : telechargez et installez la nouvelle version.
echo  2. REDEMARREZ le PC.
echo  3. Double-cliquez de nouveau sur ce fichier.
echo.
start "" https://nodejs.org
pause
exit /b 1

:npmfail
echo.
echo *** L'installation a echoue. Verifiez la connexion Internet puis relancez.
echo *** Si le probleme continue, envoyez une photo de cette fenetre.
pause
exit /b 1

:dbfail
echo.
echo *** Le composant de base de donnees ne se charge pas sur ce PC.
echo *** Envoyez une photo de cette fenetre (avec le message ci-dessus).
pause
exit /b 1
