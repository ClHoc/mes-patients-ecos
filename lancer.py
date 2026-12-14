"""Démarre Mes Patients ECOS sur cet ordinateur et ouvre le navigateur.

Sert aussi de point d'entrée au programme autonome (PyInstaller) : Windows .exe et Mac .app.
"""
import os
import socket
import subprocess
import sys
import threading
import webbrowser

PORT = int(os.environ.get("ECOS_PORT", "8000"))
URL = f"http://localhost:{PORT}"
AUTONOME = getattr(sys, "frozen", False)

# Programme Mac sans fenêtre : pas de console, on écrit dans le vide.
if sys.stdout is None or sys.stderr is None:
    sys.stdout = sys.stderr = open(os.devnull, "w", encoding="utf-8")


def deja_lance() -> bool:
    with socket.socket() as s:
        return s.connect_ex(("127.0.0.1", PORT)) == 0


RACCOURCI_PS = r"""
$d = $env:ECOS_RACCOURCI_DOSSIER
if (-not $d) { $d = [Environment]::GetFolderPath('Desktop') }
$s = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $d 'Mes Patients ECOS.lnk'))
$s.TargetPath = $env:ECOS_CIBLE
$s.WorkingDirectory = $env:ECOS_DOSSIER
$s.IconLocation = $env:ECOS_ICONE + ',0'
$s.Description = "Entraînement aux ECOS avec un patient joué par l'IA"
$s.Save()
"""


def raccourci_bureau(cible: str, icone: str, repere: str) -> None:
    """Windows : crée sur le Bureau un raccourci « Mes Patients ECOS » avec le logo.

    Créé une fois, puis recréé seulement si l'application a changé de place
    (si l'étudiant le supprime, il ne revient pas).
    """
    if os.name != "nt" or os.environ.get("ECOS_SANS_RACCOURCI"):
        return
    if not (os.path.exists(cible) and os.path.exists(icone)):
        return
    try:
        if open(repere, encoding="utf-8").read() == cible:
            return
    except OSError:
        pass
    env = dict(os.environ, ECOS_CIBLE=cible, ECOS_DOSSIER=os.path.dirname(cible), ECOS_ICONE=icone)
    try:
        r = subprocess.run(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", RACCOURCI_PS],
                           env=env, capture_output=True, timeout=30,
                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        if r.returncode == 0:
            os.makedirs(os.path.dirname(repere), exist_ok=True)
            open(repere, "w", encoding="utf-8").write(cible)
            print("Raccourci « Mes Patients ECOS » ajouté sur le Bureau.", flush=True)
    except (OSError, subprocess.SubprocessError):
        pass  # pas grave : l'application fonctionne sans raccourci


def main() -> None:
    if not AUTONOME:
        os.chdir(os.path.dirname(os.path.abspath(__file__)))
    if deja_lance():
        print("Mes Patients ECOS tourne déjà : ouverture du navigateur.", flush=True)
        if not os.environ.get("ECOS_SANS_NAVIGATEUR"):
            webbrowser.open(URL)
        return

    import uvicorn
    from app import DATA, app

    if AUTONOME:  # le .exe porte déjà le logo
        raccourci_bureau(sys.executable, sys.executable, str(DATA / "raccourci.txt"))
    else:
        dossier = os.getcwd()
        raccourci_bureau(os.path.join(dossier, "Mes Patients ECOS.bat"), os.path.join(dossier, "static", "logo.ico"),
                         os.path.join(dossier, ".venv", "raccourci.txt"))

    print("=" * 60)
    print(" Mes Patients ECOS est lancé :", URL)
    print(" Utilise Chrome ou Edge (nécessaire pour le micro).")
    print(" Laisse cette fenêtre ouverte. Ferme-la (ou clique sur Quitter) pour arrêter.")
    print("=" * 60, flush=True)
    if not os.environ.get("ECOS_SANS_NAVIGATEUR"):
        threading.Timer(2.0, lambda: webbrowser.open(URL)).start()
    # 127.0.0.1 : l'application n'est accessible que depuis cet ordinateur.
    uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="warning", log_config=None)


if __name__ == "__main__":
    main()
