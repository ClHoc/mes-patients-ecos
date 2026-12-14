#!/bin/bash
# Lanceur pour Mac : double-clic. La première fois, macOS peut demander d'autoriser l'ouverture
# dans Réglages Système > Confidentialité et sécurité > Ouvrir quand même.
cd "$(dirname "$0")" || exit 1

if ! command -v python3 >/dev/null 2>&1; then
  echo "Python 3 n'est pas installé. Télécharge-le sur https://www.python.org/downloads/ puis relance."
  open "https://www.python.org/downloads/"
  read -r -p "Appuie sur Entrée pour fermer."
  exit 1
fi

if [ ! -x .venv/bin/python ]; then
  echo "Première installation, cela prend une à deux minutes..."
  python3 -m venv .venv || exit 1
fi
if ! cmp -s requirements.txt .venv/installe.txt; then
  echo "Installation des composants..."
  .venv/bin/python -m pip install --quiet --disable-pip-version-check -r requirements.txt || exit 1
  cp requirements.txt .venv/installe.txt
fi

.venv/bin/python lancer.py
