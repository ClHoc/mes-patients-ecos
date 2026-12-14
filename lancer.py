"""Démarre Mes Patients ECOS sur ce PC et ouvre le navigateur."""
import os
import socket
import subprocess
import sys
import threading
import webbrowser

PORT = int(os.environ.get("ECOS_PORT", "8000"))
URL = f"http://localhost:{PORT}"


def deja_lance() -> bool:
    with socket.socket() as s:
        return s.connect_ex(("127.0.0.1", PORT)) == 0


RACCOURCI_PS = r"""
$d = $env:ECOS_RACCOURCI_DOSSIER
if (-not $d) { $d = [Environment]::GetFolderPath('Desktop') }
$s = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $d 'Mes Patients ECOS.lnk'))
$s.TargetPath = $env:ECOS_BAT
$s.WorkingDirectory = $env:ECOS_DOSSIER
$s.IconLocation = $env:ECOS_ICONE + ',0'
$s.Description = "Entraînement aux ECOS avec un patient joué par l'IA"
$s.Save()
"""


def raccourci_bureau(dossier: str) -> None:
    """Windows : crée sur le Bureau un raccourci « Mes Patients ECOS » avec le logo.

    Un fichier .bat ne peut pas avoir sa propre icône, d'où le raccourci. Il est créé une fois,
    puis recréé seulement si le dossier de l'application a changé de place.
    """
    if os.name != "nt" or os.environ.get("ECOS_SANS_RACCOURCI"):
        return
    bat = os.path.join(dossier, "Mes Patients ECOS.bat")
    icone = os.path.join(dossier, "static", "logo.ico")
    repere = os.path.join(dossier, ".venv", "raccourci.txt")
    if not (os.path.exists(bat) and os.path.exists(icone)):
        return
    try:
        if open(repere, encoding="utf-8").read() == bat:
            return
    except OSError:
        pass
    env = dict(os.environ, ECOS_BAT=bat, ECOS_DOSSIER=dossier, ECOS_ICONE=icone)
    try:
        r = subprocess.run(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", RACCOURCI_PS],
                           env=env, capture_output=True, timeout=30)
        if r.returncode == 0:
            os.makedirs(os.path.dirname(repere), exist_ok=True)
            open(repere, "w", encoding="utf-8").write(bat)
            print("Raccourci « Mes Patients ECOS » ajouté sur le Bureau.", flush=True)
    except (OSError, subprocess.SubprocessError):
        pass  # pas grave : le lanceur fonctionne sans raccourci


if __name__ == "__main__":
    dossier = os.path.dirname(os.path.abspath(__file__))
    os.chdir(dossier)
    raccourci_bureau(dossier)
    if deja_lance():
        print("Mes Patients ECOS tourne déjà : ouverture du navigateur.", flush=True)
        if not os.environ.get("ECOS_SANS_NAVIGATEUR"):
            webbrowser.open(URL)
        sys.exit(0)

    import uvicorn

    print("=" * 60)
    print(" Mes Patients ECOS est lancé :", URL)
    print(" Utilise Chrome ou Edge (nécessaire pour le micro).")
    print(" Laisse cette fenêtre ouverte. Ferme-la pour arrêter.")
    print("=" * 60, flush=True)
    if not os.environ.get("ECOS_SANS_NAVIGATEUR"):
        threading.Timer(2.0, lambda: webbrowser.open(URL)).start()
    # 127.0.0.1 : l'application n'est accessible que depuis ce PC.
    uvicorn.run("app:app", host="127.0.0.1", port=PORT, log_level="warning")
