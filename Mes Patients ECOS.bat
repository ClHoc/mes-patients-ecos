@echo off
chcp 65001 >nul
title Mes Patients ECOS
cd /d "%~dp0"

rem --- Trouver Python -------------------------------------------------------
set "PY="
py -3 --version >nul 2>nul && set "PY=py -3"
if not defined PY python --version >nul 2>nul && set "PY=python"
if not defined PY (
  echo.
  echo  Python n'est pas installé sur ce PC.
  echo  1. Télécharge-le sur la page qui va s'ouvrir ^(bouton "Download Python"^).
  echo  2. Pendant l'installation, coche "Add python.exe to PATH".
  echo  3. Relance ensuite ce fichier.
  echo.
  start "" https://www.python.org/downloads/
  pause
  exit /b 1
)

rem --- Première installation (ou mise à jour des dépendances) ----------------
if not exist ".venv\Scripts\python.exe" (
  echo Première installation, cela prend une à deux minutes...
  %PY% -m venv .venv || goto erreur
)
fc /b requirements.txt ".venv\installe.txt" >nul 2>nul
if errorlevel 1 (
  echo Installation des composants...
  ".venv\Scripts\python.exe" -m pip install --quiet --disable-pip-version-check -r requirements.txt || goto erreur
  copy /y requirements.txt ".venv\installe.txt" >nul
)

rem --- Lancement --------------------------------------------------------------
".venv\Scripts\python.exe" lancer.py
if errorlevel 1 goto erreur
exit /b 0

:erreur
echo.
echo  Une erreur est survenue. Vérifie ta connexion Internet puis relance.
echo  Si le problème continue, supprime le dossier ".venv" et relance.
pause
exit /b 1
