# TF POOL - cree le raccourci "TF POOL Manager" (logo TF POOL) dans le dossier du logiciel ET sur le Bureau.
# Un fichier .bat ne peut pas avoir de logo ; un raccourci, si. Lance par 1-Installer-TFPOOL.bat et par les mises a jour.
param([string]$Install = (Split-Path -Parent $PSScriptRoot))
$ErrorActionPreference = 'Stop'
try {
  $ws = New-Object -ComObject WScript.Shell
  $target = Join-Path $Install '2-Demarrer-TFPOOL.bat'
  $icon = Join-Path $Install 'outils\tfpool.ico'
  if (-not (Test-Path $target)) { throw "Introuvable : $target" }

  function New-TfLink([string]$path) {
    $s = $ws.CreateShortcut($path)
    $s.TargetPath = $target
    $s.WorkingDirectory = $Install
    $s.Description = 'TF POOL Manager - ouvrir le logiciel de gestion'
    $s.WindowStyle = 1
    if (Test-Path $icon) { $s.IconLocation = "$icon,0" }
    $s.Save()
  }

  New-TfLink (Join-Path $Install 'TF POOL Manager.lnk')
  $desktop = [Environment]::GetFolderPath('Desktop')
  if ($desktop -and (Test-Path $desktop)) {
    New-TfLink (Join-Path $desktop 'TF POOL Manager.lnk')
    # ancien raccourci "TF POOL" cree par une version precedente : remplace par le nouveau
    $old = Join-Path $desktop 'TF POOL.lnk'
    if (Test-Path $old) {
      try { if ($ws.CreateShortcut($old).TargetPath -like '*2-Demarrer-TFPOOL.bat') { Remove-Item $old -Force } } catch { }
    }
  }
  Write-Output 'Raccourci "TF POOL Manager" cree (dossier du logiciel et Bureau).'
} catch {
  Write-Output ("Raccourci non cree : " + $_.Exception.Message)
  exit 1
}
