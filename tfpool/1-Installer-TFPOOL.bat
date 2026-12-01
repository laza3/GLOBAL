@echo off
chcp 65001 >nul
title Installation de TF POOL
cd /d "%~dp0"
echo ============================================================
echo   TF POOL - Installation (une seule fois)
echo ============================================================
echo.
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js n'est pas installe sur ce PC.
  echo.
  echo  1. Une page va s'ouvrir : telechargez la version LTS et installez-la
  echo     en cliquant "Suivant" partout.
  echo  2. REDEMARREZ le PC.
  echo  3. Double-cliquez de nouveau sur ce fichier.
  echo.
  start "" https://nodejs.org
  pause
  exit /b 1
)
echo Node.js detecte :
node -v
echo.
echo Installation des composants (connexion Internet necessaire, quelques minutes)...
call npm install --no-audit --no-fund
if errorlevel 1 (
  echo.
  echo *** L'installation a echoue. Verifiez la connexion Internet puis relancez.
  echo *** Si le probleme continue, envoyez une photo de cette fenetre.
  pause
  exit /b 1
)
if not exist "dist\server.js" (
  echo Preparation du logiciel...
  call npm run build
  if errorlevel 1 (
    echo *** La preparation a echoue. Envoyez une photo de cette fenetre.
    pause
    exit /b 1
  )
)
rem Raccourci sur le Bureau (sans importance si cela echoue)
powershell -NoProfile -Command "$s=(New-Object -ComObject WScript.Shell).CreateShortcut([Environment]::GetFolderPath('Desktop')+'\TF POOL.lnk'); $s.TargetPath='%~dp02-Demarrer-TFPOOL.bat'; $s.WorkingDirectory='%~dp0'; $s.Save()" >nul 2>nul
echo.
echo ============================================================
echo   Installation terminee.
echo   Pour utiliser le logiciel : double-cliquez sur
echo   "2-Demarrer-TFPOOL.bat" (ou sur le raccourci "TF POOL" du Bureau).
echo ============================================================
pause
