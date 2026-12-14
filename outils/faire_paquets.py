"""Fabrique les deux téléchargements publiés sur GitHub (Releases) :
dist/MesPatientsECOS-Windows.zip et dist/MesPatientsECOS-Mac.zip.

Usage : python outils/faire_paquets.py
"""
import os
import zipfile

RACINE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DOSSIER = "Mes Patients ECOS"  # nom du dossier une fois le zip décompressé
COMMUNS = ["app.py", "fournisseurs.py", "lancer.py", "requirements.txt", "README.md", "static"]
PAQUETS = {
    "MesPatientsECOS-Windows.zip": ["Mes Patients ECOS.bat"],
    "MesPatientsECOS-Mac.zip": ["Mes Patients ECOS.command"],
}


def fichiers(chemins):
    for c in chemins:
        p = os.path.join(RACINE, c)
        if os.path.isdir(p):
            for d, _, noms in os.walk(p):
                for n in sorted(noms):
                    yield os.path.relpath(os.path.join(d, n), RACINE)
        else:
            yield c


def main():
    os.makedirs(os.path.join(RACINE, "dist"), exist_ok=True)
    for nom, propres in PAQUETS.items():
        sortie = os.path.join(RACINE, "dist", nom)
        with zipfile.ZipFile(sortie, "w", zipfile.ZIP_DEFLATED) as z:
            for rel in fichiers(COMMUNS + propres):
                info = zipfile.ZipInfo(f"{DOSSIER}/{rel.replace(os.sep, '/')}", (2026, 1, 1, 0, 0, 0))
                info.compress_type = zipfile.ZIP_DEFLATED
                executable = rel.endswith(".command")
                info.create_system = 3  # Unix : garde les droits (lanceur Mac exécutable)
                info.external_attr = (0o100755 if executable else 0o100644) << 16
                data = open(os.path.join(RACINE, rel), "rb").read()
                if executable:
                    data = data.replace(b"\r\n", b"\n")
                z.writestr(info, data)
        print(sortie, os.path.getsize(sortie) // 1024, "Ko")


if __name__ == "__main__":
    main()
