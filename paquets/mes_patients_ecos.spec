# Recette PyInstaller : programme autonome (Python inclus) pour Windows (.exe) et Mac (.app).
# Fabrication : pyinstaller --noconfirm paquets/mes_patients_ecos.spec
# (fait automatiquement par GitHub à chaque nouvelle version : .github/workflows/paquets.yml)
import os
import sys

from PyInstaller.utils.hooks import collect_data_files, collect_submodules

RACINE = os.path.abspath(os.path.join(SPECPATH, ".."))
NOM = "Mes Patients ECOS"
MAC = sys.platform == "darwin"
VERSION = os.environ.get("ECOS_VERSION") or open(os.path.join(RACINE, "static", "version.txt")).read()
VERSION = VERSION.strip().lstrip("v")

a = Analysis(
    [os.path.join(RACINE, "lancer.py")],
    pathex=[RACINE],
    datas=[(os.path.join(RACINE, "static"), "static")] + collect_data_files("docx"),
    hiddenimports=collect_submodules("uvicorn") + collect_submodules("websockets") + ["app", "fournisseurs"],
    excludes=["tkinter", "numpy", "pymupdf.layout"],
)
# Allège le paquet : pièces optionnelles jamais utilisées ici (mise en page par IA de PyMuPDF,
# fichiers de développement, numpy).
INUTILES = ("pymupdf/layout", "pymupdf/mupdf-devel", "numpy")
garder = lambda dest: not dest.replace("\\", "/").startswith(INUTILES)
a.datas = [x for x in a.datas if garder(x[0])]
a.binaries = [x for x in a.binaries if garder(x[0])]
pyz = PYZ(a.pure)
exe = EXE(
    pyz, a.scripts, [],
    exclude_binaries=True,
    name=NOM,
    console=not MAC,  # Windows : fenêtre noire (la fermer arrête l'application). Mac : sans fenêtre.
    icon=os.path.join(RACINE, "paquets", "logo.icns") if MAC else os.path.join(RACINE, "static", "logo.ico"),
)
coll = COLLECT(exe, a.binaries, a.datas, name=NOM)
if MAC:
    app = BUNDLE(
        coll,
        name=f"{NOM}.app",
        icon=os.path.join(RACINE, "paquets", "logo.icns"),
        bundle_identifier="io.github.clhoc.mespatientsecos",
        info_plist={
            "CFBundleShortVersionString": VERSION,
            "LSUIElement": True,  # pas d'icône dans le Dock : l'application vit dans le navigateur
        },
    )
