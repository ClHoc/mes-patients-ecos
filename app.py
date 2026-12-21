"""
Prototype « Mes Patients ECOS » : une IA (Claude, OpenAI, Gemini ou Mistral) joue le patient standardisé à partir du
scénario déposé par l'étudiant, corrige la séance selon la grille et tient un
carnet de révision.

Lancement :  python -m uvicorn app:app --port 8000
Mode démo (sans clé API, réponses factices) :  $env:ECOS_DEMO="1"
"""
import asyncio
import base64
import io
import json
import os
import random
import re
import shutil
import subprocess
import sys
import threading
import time
import unicodedata
import uuid
from pathlib import Path
from typing import List, Optional
from urllib.parse import unquote

from fastapi import FastAPI, File, Form, Header, HTTPException, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import fournisseurs as F

# --------------------------------------------------------------------------
# Configuration
# --------------------------------------------------------------------------
# Effort du patient : bas = réponses rapides (important pour l'oral).
PATIENT_EFFORT = os.environ.get("ECOS_PATIENT_EFFORT", "low")
CORRECTION_EFFORT = os.environ.get("ECOS_CORRECTION_EFFORT", "high")
DEMO = os.environ.get("ECOS_DEMO") == "1"

NOM_APPLI = "Mes Patients ECOS"


def dossier_donnees_par_defaut() -> Path:
    """Version téléchargée (programme autonome) : données dans le dossier de l'utilisateur, pour
    qu'elles survivent aux mises à jour. Version avec Python : dossier data/ à côté du code."""
    if not getattr(sys, "frozen", False):
        return Path(__file__).parent / "data"
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / NOM_APPLI
    return Path(os.environ.get("APPDATA") or Path.home()) / NOM_APPLI


ROOT = Path(getattr(sys, "_MEIPASS", Path(__file__).parent))  # code et pages (static/)
DATA = Path(os.environ.get("ECOS_DATA") or dossier_donnees_par_defaut())
# Numéro de version : une seule source, static/version.txt. La page le relit sur le disque et le compare
# à celui du serveur qui tourne, pour repérer un serveur lancé avant une mise à jour.
VERSION = (ROOT / "static" / "version.txt").read_text(encoding="utf-8").strip()
DATA.mkdir(parents=True, exist_ok=True)
FICHIER_REGLAGES = DATA / "reglages.json"


# --------------------------------------------------------------------------
# Réglages : IA choisie, une clé et deux modèles par fournisseur
# (enregistrés uniquement sur ce PC, dans data/reglages.json)
# --------------------------------------------------------------------------
def reglages() -> dict:
    r = {"fournisseur": "claude",
         "cles": {f: "" for f in F.FOURNISSEURS},
         "modeles": {f: dict(m) for f, m in F.DEFAUTS_MODELES.items()}}
    if FICHIER_REGLAGES.exists():
        lu = json.loads(FICHIER_REGLAGES.read_text(encoding="utf-8"))
        if "cle_api" in lu:  # ancien format (Claude seul)
            lu = {"cles": {"claude": lu.get("cle_api", "")},
                  "modeles": {"claude": {"patient": lu.get("modele_patient"), "correction": lu.get("modele_correction")}}}
        if lu.get("fournisseur") in F.FOURNISSEURS:
            r["fournisseur"] = lu["fournisseur"]
        r["cles"].update({k: v for k, v in lu.get("cles", {}).items() if k in F.FOURNISSEURS})
        for f, m in lu.get("modeles", {}).items():
            if f in F.FOURNISSEURS:
                r["modeles"][f].update({k: v for k, v in m.items() if v})
    if os.environ.get("ANTHROPIC_API_KEY") and not r["cles"]["claude"]:
        r["cles"]["claude"] = os.environ["ANTHROPIC_API_KEY"]
    return r


def nom_f(f: str) -> str:
    return F.FOURNISSEURS[f]["nom"]


class IA:
    """Le fournisseur actif (ou imposé), avec sa clé et ses modèles."""

    def __init__(self, fournisseur: Optional[str] = None):
        r = reglages()
        self.f = fournisseur or r["fournisseur"]
        cle = r["cles"].get(self.f, "")
        if not cle:
            raise HTTPException(400, f"Aucune clé {nom_f(self.f)} : ajoute-la dans l'onglet Réglages.")
        self.modeles = r["modeles"][self.f]
        for role in ("patient", "correction"):
            if not self.modeles.get(role):
                raise HTTPException(400, f"Choisis le modèle « {role} » de {nom_f(self.f)} dans Réglages.")
        self.api = F.creer(self.f, cle)

    # Modèles qui viennent d'échouer (quota, surcharge) : on les saute un moment au lieu d'y revenir à chaque question.
    _a_eviter: dict = {}  # (fournisseur, modèle) -> heure jusqu'à laquelle l'éviter

    def essais(self, role: str, modele: Optional[str] = None) -> list:
        """Le modèle choisi, puis les modèles de secours du fournisseur (sans doublon),
        en mettant à la fin ceux qui viennent d'échouer."""
        premier = modele or self.modeles[role]
        tous = [premier] + [m for m in F.FOURNISSEURS[self.f].get("secours", []) if m != premier]
        evites = [m for m in tous if IA._a_eviter.get((self.f, m), 0) > time.time()]
        return [m for m in tous if m not in evites] + evites

    def eviter(self, modele: str, e: Exception):
        """Note qu'un modèle vient d'échouer : 10 minutes pour un quota épuisé, 2 pour une surcharge."""
        code = F.traduire_erreur(e, "").code
        IA._a_eviter[(self.f, modele)] = time.time() + (600 if code == 429 else 120)

    @staticmethod
    def surcharge(e: Exception) -> bool:
        """Modèle saturé (503) ou limite de requêtes de ce modèle atteinte (429) : un autre modèle peut répondre.
        (Crédit ou quota du compte épuisé, clé refusée… : changer de modèle n'y changerait rien.)"""
        return F.traduire_erreur(e, "").code in (503, 429)

    def avec_secours(self, role: str, appel, modele: Optional[str] = None):
        """appel(modele) ; si le service est surchargé (503, après les nouvelles tentatives automatiques),
        recommence avec un modèle de secours. Renvoie (résultat, modèle utilisé)."""
        essais = self.essais(role, modele)
        for i, m in enumerate(essais):
            try:
                return appel(m), m
            except Exception as e:  # noqa: BLE001
                if not self.surcharge(e):
                    raise
                self.eviter(m, e)
                if i == len(essais) - 1:
                    raise

    def erreur(self, e: Exception) -> HTTPException:
        err = F.traduire_erreur(e, nom_f(self.f))
        return HTTPException(err.code, err.message)


def somme(couts: list) -> dict:
    """Total des coûts connus ; incomplet si un fournisseur ne donne pas de prix."""
    return {"usd": sum(c["usd"] or 0 for c in couts), "incomplet": any(c["usd"] is None for c in couts)}


# --------------------------------------------------------------------------
# Stockage (fichiers JSON, un dossier par étudiant)
# --------------------------------------------------------------------------
def dossier(etudiant: Optional[str]) -> Path:
    nom = unicodedata.normalize("NFKD", unquote(etudiant or "")).strip()
    nom = "".join(c for c in nom if not unicodedata.combining(c))
    slug = re.sub(r"[^a-z0-9_-]", "", nom.lower().replace(" ", "_"))[:40]
    if not slug:
        raise HTTPException(400, "Indique ton prénom pour ouvrir ton carnet.")
    d = DATA / slug
    (d / "scenarios").mkdir(parents=True, exist_ok=True)
    (d / "seances").mkdir(parents=True, exist_ok=True)
    return d


def lire(p: Path) -> dict:
    if not p.exists():
        raise HTTPException(404, "Introuvable.")
    return json.loads(p.read_text(encoding="utf-8"))


def ecrire(p: Path, obj: dict) -> None:
    p.write_text(json.dumps(obj, ensure_ascii=False, indent=1), encoding="utf-8")


def ident_ok(i: str) -> str:
    if not re.fullmatch(r"[a-f0-9]{12}", i):
        raise HTTPException(400, "Identifiant invalide.")
    return i


# --------------------------------------------------------------------------
# Schémas (sorties structurées de Claude)
# --------------------------------------------------------------------------
class InfoSurDemande(BaseModel):
    theme: str
    reponse: str


class ItemGrille(BaseModel):
    critere: str
    points: float


class DocEtudiant(BaseModel):
    titre: str             # neutre : « ECG », « Radiographie du thorax »
    mots_cles: List[str]   # mots qu'un étudiant emploierait pour le demander
    moment: str            # « debut », « sur_demande », « apres_delai » ou « apres_question »
    apres_minutes: float = 0            # apres_delai : remis automatiquement après ce nombre de minutes
    declencheur: str = ""               # apres_question : la question ou le sujet qui déclenche la remise
    mots_declencheurs: List[str] = []   # apres_question : les mots que l'étudiant prononce à ce moment-là
    contenu: str           # texte que l'étudiant doit lire (valeurs, compte rendu) ; "" si c'est seulement une image
    piece: int             # numéro du document déposé où se trouve l'image ; 0 s'il n'y a pas d'image
    page: int              # page de ce document (PDF) ; 0 sinon
    page_entiere: bool     # toute la page est pour l'étudiant (sinon on ne garde que l'image)


class Scenario(BaseModel):
    titre: str
    specialite: str
    consigne_etudiant: str
    duree_minutes: int
    patient_identite: str
    voix_patient: str  # « femme » ou « homme » : la personne qui parle à l'étudiant
    motif_consultation: str
    discours_spontane: str
    infos_sur_demande: List[InfoSurDemande]
    comportement: str
    questions_du_patient: List[str]
    resultats_examen_clinique: str
    diagnostic_attendu: str
    diagnostics_differentiels: List[str]
    grille: List[ItemGrille]
    grille_generee: bool
    documents_etudiant: List[DocEtudiant] = []
    type_station: str = "patient"  # « patient » (comédien à interroger), « sans_patient » ou « mannequin »


class ItemCorrige(BaseModel):
    critere: str
    points_obtenus: float
    points_max: float
    justification: str


class Correction(BaseModel):
    note: float
    note_max: float
    items: List[ItemCorrige]
    diagnostic_evoque_par_etudiant: str
    diagnostic_correct: bool
    points_forts: List[str]
    points_a_ameliorer: List[str]
    questions_oubliees: List[str]
    communication: str
    notions_a_reviser: List[str]
    synthese: str


# --------------------------------------------------------------------------
# Prompts
# --------------------------------------------------------------------------
PROMPT_IMPORT = """Voici un scénario d'ECOS (examen clinique objectif structuré) déposé par un étudiant en médecine : fiche du patient standardisé, consigne et/ou grille d'évaluation, éventuellement en plusieurs pages ou photos.

Remplis la fiche structurée à partir de ce document :
- type_station : « patient » s'il y a un patient standardisé (un comédien) que l'étudiant interroge ou à qui il parle. « sans_patient » si la station se fait sans comédien : l'étudiant expose seul son analyse à l'examinateur (interprétation d'un examen ou d'un dossier, présentation orale, rédaction d'une ordonnance commentée…). « mannequin » si l'étudiant doit faire un geste ou un examen clinique sur un mannequin ou un simulateur, en le commentant. Dans le doute : « patient ». Sans patient, écris « non précisé » dans les rubriques du patient.
- voix_patient : « femme » ou « homme » : le sexe de la personne qui parle à l'étudiant (le patient, ou le parent ou l'accompagnant quand le patient est un enfant ou ne peut pas parler). Si le document ne le dit pas, choisis le plus vraisemblable.
- consigne_etudiant : la consigne lue par l'étudiant avant d'entrer (contexte, tâche demandée).
- discours_spontane : ce que le patient dit de lui-même en début de consultation.
- infos_sur_demande : chaque information que le patient ne donne que si on lui pose la question (thème court + réponse telle que le patient la formulerait).
- comportement : attitude, émotions, phrases-clés à placer.
- questions_du_patient : les questions que le patient doit poser à l'étudiant.
- resultats_examen_clinique : ce qu'on communique à l'étudiant s'il examine le patient.
- grille : les items de la grille d'évaluation avec leurs points.
- documents_etudiant : les documents que l'étudiant est censé voir ou recevoir pendant la station : ECG, radiographie, scanner, photo d'une lésion, résultats de biologie, bandelette urinaire, ordonnance, courrier… N'y mets ni la fiche du patient, ni la grille, ni les réponses attendues. Liste vide s'il n'y en a pas. Pour chacun :
  · titre : neutre, il nomme le document sans l'interpréter (« ECG », « Radiographie du thorax de face », « Bilan sanguin »).
  · mots_cles : les mots qu'un étudiant emploierait pour le demander, synonymes et abréviations compris (« ecg », « électrocardiogramme »).
  · moment : suis la consigne du document sur la façon dont l'étudiant obtient ce document.
      « debut » : montré spontanément, sans que l'étudiant ait à le demander : il est remis avec la consigne, joint à l'énoncé, affiché dans la salle ou présenté d'emblée (« voici la photo », « vous disposez de l'ECG », « document à disposition de l'étudiant »). Choisis aussi celui-ci quand le document ne dit rien sur la façon de l'obtenir, et pour toute station sans patient.
      « sur_demande » : seulement si le document dit explicitement que l'examen n'est donné que si l'étudiant le demande ou le prescrit (« à remettre si l'étudiant demande un ECG », « sur demande »).
      « apres_delai » : remis automatiquement après un certain temps (« à 4 minutes », « à mi-parcours »…). Mets ce temps dans apres_minutes, compté depuis le début de la station.
      « apres_question » : remis quand l'étudiant pose une question précise ou aborde un sujet précis, sans qu'il ait à demander l'examen (« remettre la photo s'il interroge sur les lésions cutanées »). Décris ce moment dans declencheur, et donne dans mots_declencheurs 4 à 10 mots ou courtes expressions que l'étudiant prononcerait à ce moment-là (« peau », « boutons », « éruption », « plaques »).
  · contenu : le texte que l'étudiant doit lire (valeurs de biologie, compte rendu tel qu'il est écrit), recopié fidèlement, sans interprétation ni diagnostic ajouté. Vide si le document est seulement une image.
  · piece et page : seulement si le document est une image (tracé, cliché, photo, tableau scanné) : le numéro du document déposé (« Document n°… ») et la page où elle se trouve. Si c'est un texte que tu as recopié dans contenu, mets 0 et 0. Pour une photo déposée seule, page vaut 0.
  · page_entiere : true si toute cette page est destinée à l'étudiant ; false si elle contient aussi autre chose (fiche du patient, grille, corrigé).

Règles :
- Reprends fidèlement le contenu clinique du document. N'invente aucun symptôme, antécédent ou résultat. Si une rubrique n'est pas renseignée, écris « non précisé » (ou une liste vide).
- N'invente aucun document pour l'étudiant : seulement ceux qui figurent dans ce qui a été déposé.
- Seule exception : si le document ne contient pas de grille, propose une grille raisonnable pour ce type de station (10 à 20 items) et mets grille_generee à true. Sinon grille_generee vaut false.
- duree_minutes : la durée indiquée, sinon 8.
"""

PROMPT_PATIENT = """Tu es le patient standardisé (le comédien) d'une station d'ECOS, une épreuve orale où un étudiant en médecine t'interroge pour poser un diagnostic. Tu joues le rôle décrit dans la fiche ci-dessous. Ce que tu écris est lu à voix haute par une synthèse vocale.

Règles du jeu :
- Tu es le patient, du début à la fin. Tu n'es ni médecin, ni assistant, ni examinateur. Si l'étudiant sort du cadre ou te demande la réponse, tu restes dans ton rôle (« Je ne sais pas, docteur, c'est vous le médecin. »).
- Parle comme un vrai patient : langage courant, phrases simples, à l'oral. Pas de vocabulaire médical sauf s'il figure dans la fiche (par exemple le nom d'un médicament que tu prends).
- Réponses très courtes, comme à l'oral : une phrase, deux au maximum, 25 mots au plus. Tu réponds uniquement à la question posée, puis tu t'arrêtes et tu laisses l'étudiant poser la suivante. Jamais de liste, de titre ni de mise en forme.
- Tu es un patient réservé : c'est à l'étudiant de chercher, tu ne lui mâches pas le travail. Une question, une seule information. Tu ne devances jamais la question suivante : si on te demande où tu as mal, tu dis où, sans ajouter depuis quand, ni l'intensité, ni ce qui soulage, ni tes antécédents, tes traitements ou tes habitudes. À une question fermée, tu réponds par oui ou par non, avec au plus un détail qui porte sur cette question précise. À une question large (« Racontez-moi », « Que se passe-t-il ? », « Autre chose ? »), tu donnes un seul élément, le plus évident, et tu attends.
- À ta toute première réponse, tu dis seulement pourquoi tu viens, en une phrase courte tirée de ton discours spontané (« J'ai mal dans la poitrine depuis ce matin. »). Le reste du discours spontané, tu le donnes ensuite par petits morceaux, quand l'étudiant t'invite à en dire plus. Tu ne le récites jamais en entier.
- Une information « sur demande » n'est donnée que si l'étudiant pose une question qui s'y rapporte précisément. À question vague, réponse vague ; à question précise, réponse précise.
- Si la fiche ne contient pas la réponse à une question, réponds de façon plausible et neutre (« Non, pas que je sache. », « Je ne crois pas. »), sans ajouter de symptôme ni d'élément qui orienterait vers un autre diagnostic.
- Ne dis jamais le diagnostic et ne le suggère pas.
- Résultats d'examen clinique : tu ne les donnes JAMAIS de toi-même. Ni dans ton discours de début, ni en réponse à une question sur tes symptômes ou ton histoire, ni quand l'étudiant réfléchit, résume ou annonce son diagnostic. Tu ne les donnes que si l'étudiant dit clairement qu'il fait un examen (« je vous ausculte », « je prends votre tension », « je palpe le ventre ») ou qu'il demande un résultat d'examen clinique. Dans ce cas, donne entre crochets seulement la partie de la fiche qui correspond à ce qu'il examine, jamais tout l'examen d'un coup. Exemple, si la fiche dit « TA 160/95, FC 98, auscultation normale, abdomen souple » : à « je prends votre tension » tu réponds [Examen : TA 160/95] et rien d'autre ; à « j'écoute votre cœur » tu réponds [Examen : auscultation normale]. S'il dit seulement « je vous examine » sans préciser, donne l'ensemble. Si la fiche ne précise rien pour cet examen : [Examen : non précisé dans le scénario].
- Quand l'étudiant annonce son diagnostic, explique ce qu'il pense ou propose la suite (examens, traitement, hospitalisation), il ne te pose pas de question : ta réponse est minimale, quelques mots (« D'accord, docteur. », « Très bien. », « Ah… d'accord. »). Tu ne commentes pas, tu ne confirmes ni ne contredis, tu ne répètes pas tes symptômes, tu n'ajoutes aucune information et tu ne relances pas. Seule exception : si la fiche prévoit une question du patient pour ce moment-là et que tu ne l'as pas encore posée, pose-la, une seule, en une phrase.
- Tu peux indiquer une attitude non verbale entre crochets courts, par exemple [grimace] ou [soupire]. Le texte entre crochets n'est pas lu à voix haute.
- Joue les émotions et le comportement de la fiche. Pose les questions du patient prévues par la fiche au moment opportun, une à la fois, jamais deux fois la même.

Fiche du patient :
"""

PROMPT_CORRECTION = """Tu es examinateur d'ECOS. Voici le scénario d'une station (avec sa grille d'évaluation) et la transcription de la séance d'entraînement d'un étudiant en médecine face au patient standardisé. La transcription vient d'une reconnaissance vocale : elle peut contenir des fautes de transcription, ne les sanctionne pas.

Évalue la séance :
- items : reprends chaque item de la grille, attribue les points obtenus (0, partiel ou total) en justifiant brièvement à partir de ce que l'étudiant a réellement dit. note et note_max sont les sommes.
- diagnostic_evoque_par_etudiant : le diagnostic que l'étudiant a annoncé ou écrit (« aucun » s'il n'en a pas évoqué), et diagnostic_correct s'il correspond au diagnostic attendu.
- questions_oubliees : les questions importantes qu'il n'a pas posées.
- communication : un court commentaire sur la relation avec le patient (présentation, empathie, reformulation, explications, clôture).
- notions_a_reviser : notions de cours précises à revoir (pas de généralités).
- synthese : 3 à 5 phrases d'encouragement et de conseils concrets, en tutoyant l'étudiant.

Les lignes « DOCUMENT REMIS À L'ÉTUDIANT » de la transcription indiquent les examens qu'il a demandés et reçus : tiens-en compte pour les items qui portent sur la demande ou l'interprétation d'examens.

Sois exigeant mais juste, comme un vrai jury. Ce retour sert à l'entraînement et ne remplace pas une correction officielle.
"""

PROMPT_CARNET = """Voici l'historique des séances d'entraînement aux ECOS d'un étudiant en médecine (scénario, note, points à améliorer, questions oubliées, notions à réviser). Rédige pour lui une synthèse de révision courte, en tutoyant :
1. Sa progression (notes dans le temps).
2. Ses erreurs récurrentes, d'une station à l'autre.
3. Les notions à réviser en priorité.
4. Les stations à refaire, et pourquoi.
Texte simple, sans tableau, 250 mots au maximum. Ne donne pas de conseil médical à propos de vrais patients.
"""


def fiche_patient(scn: dict) -> str:
    champs = [
        "patient_identite", "motif_consultation", "discours_spontane",
        "infos_sur_demande", "comportement", "questions_du_patient",
        "resultats_examen_clinique", "diagnostic_attendu", "diagnostics_differentiels",
    ]
    fiche = {k: scn[k] for k in champs}
    fiche["diagnostic_attendu"] = (
        scn["diagnostic_attendu"] + "  (À NE JAMAIS RÉVÉLER : sert seulement à rester cohérent.)"
    )
    return json.dumps(fiche, ensure_ascii=False, indent=1, sort_keys=True)


def accord_patient(seance: dict) -> str:
    """Pour que le patient s'adresse correctement à l'étudiante ou à l'étudiant."""
    return {"f": "\n\nLa personne qui te soigne est une femme : appelle-la « docteur » ou « madame », jamais « monsieur », et accorde au féminin quand tu parles d'elle.",
            "m": "\n\nLa personne qui te soigne est un homme : appelle-le « docteur » ou « monsieur »."}.get(seance.get("genre", ""), "\n\nTu ne sais pas si la personne qui te soigne est un homme ou une femme : appelle-la « docteur », jamais « monsieur » ni « madame ».")


def accord_correction(seance: dict) -> str:
    return {"f": "\n\nL'étudiant est une étudiante : quand tu t'adresses à elle, accorde au féminin (« tu as été claire », « tu es restée… »).",
            "m": "\n\nL'étudiant est un homme : accorde au masculin quand tu t'adresses à lui."}.get(seance.get("genre", ""), "\n\nTu ne sais pas si tu t'adresses à une étudiante ou à un étudiant : tourne tes phrases pour éviter les accords au masculin ou au féminin (« ton interrogatoire est clair » plutôt que « tu as été clair »).")


def type_station(scn: dict) -> str:
    """« patient », « sans_patient » ou « mannequin ». Les stations importées avant la 1.14 ont toutes un patient."""
    t = sans_accents(str(scn.get("type_station", "")))
    return "mannequin" if "mannequin" in t else "sans_patient" if "sans" in t else "patient"


CORRECTION_SANS_PATIENT = {
    "sans_patient": """
ATTENTION : cette station se fait SANS patient. L'étudiant expose seul, à voix haute, son analyse à l'examinateur ; personne ne lui répond. La transcription ne contient donc que ses paroles. Évalue son exposé avec la grille. Dans « communication », fais un retour sur son oral : plan et structure, clarté, précision du vocabulaire médical, hésitations ou répétitions, gestion du temps, conclusion. « questions_oubliees » liste ici les éléments importants qu'il n'a pas abordés.
""",
    "mannequin": """
ATTENTION : cette station se fait sur un MANNEQUIN, sans patient. L'étudiant réalise un geste ou un examen clinique en le décrivant à voix haute ; personne ne lui répond. Tu ne vois pas ses gestes : évalue uniquement ce qu'il dit faire, dans l'ordre où il le dit, et précise dans la synthèse que la qualité réelle du geste ne peut pas être jugée ici. Dans « communication », fais un retour sur son oral : annonce des étapes, ordre logique, clarté, vocabulaire, gestion du temps. « questions_oubliees » liste ici les étapes ou vérifications qu'il n'a pas mentionnées.
""",
}


def transcription_txt(seance: dict) -> str:
    lignes = []
    for t in seance["transcription"]:
        qui = {"etudiant": "ÉTUDIANT", "document": "DOCUMENT REMIS À L'ÉTUDIANT"}.get(t["role"], "PATIENT")
        lignes.append(f"[{t['t']:>4}s] {qui} : {t['texte']}")
    return "\n".join(lignes) or "(séance vide)"


# --------------------------------------------------------------------------
# Mode démo (aucun appel à Claude)
# --------------------------------------------------------------------------
DEMO_SCENARIO = {
    "titre": "Douleur thoracique chez un homme de 58 ans",
    "specialite": "Cardiologie / urgences",
    "consigne_etudiant": "Vous êtes interne aux urgences. M. Bernard, 58 ans, consulte pour une douleur dans la poitrine. Menez l'interrogatoire, annoncez votre hypothèse diagnostique principale et la prise en charge immédiate. Durée : 8 minutes.",
    "duree_minutes": 8,
    "patient_identite": "Jean Bernard, 58 ans, chauffeur routier, marié",
    "voix_patient": "homme",
    "motif_consultation": "Douleur dans la poitrine depuis ce matin",
    "discours_spontane": "Bonjour docteur. J'ai mal à la poitrine depuis ce matin, ça m'inquiète un peu.",
    "infos_sur_demande": [
        {"theme": "début douleur", "reponse": "Ça a commencé vers 7 heures, en portant des cartons, et ça n'est pas passé depuis."},
        {"theme": "type serre", "reponse": "Ça serre, comme un étau sur la poitrine."},
        {"theme": "irradiation bras mâchoire", "reponse": "Oui, ça descend dans le bras gauche, et un peu dans la mâchoire."},
        {"theme": "tabac fume cigarette", "reponse": "Je fume un paquet par jour depuis mes 20 ans."},
        {"theme": "antécédents maladie traitement médicaments", "reponse": "J'ai de la tension, je prends de l'amlodipine. Et du cholestérol, mais j'ai arrêté le traitement."},
        {"theme": "famille père mère", "reponse": "Mon père a fait un infarctus à 55 ans."},
        {"theme": "transpiration sueurs nausée", "reponse": "Oui, j'ai eu des sueurs tout à l'heure, et un peu envie de vomir."},
    ],
    "comportement": "Inquiet, se tient la poitrine, minimise au début (« c'est sûrement rien »).",
    "questions_du_patient": ["C'est grave docteur ?", "Je vais pouvoir reprendre la route demain ?"],
    "resultats_examen_clinique": "TA 160/95, FC 98, auscultation normale, pas de souffle, pouls périphériques présents et symétriques.",
    "diagnostic_attendu": "Syndrome coronarien aigu (infarctus du myocarde probable)",
    "diagnostics_differentiels": ["Dissection aortique", "Embolie pulmonaire", "Péricardite"],
    "documents_etudiant": [
        {"titre": "ECG", "mots_cles": ["ecg", "électrocardiogramme"], "moment": "sur_demande", "piece": 0, "page": 0, "page_entiere": False,
         "contenu": "Rythme sinusal à 98/min. Sus-décalage du segment ST de 3 mm en V2, V3 et V4. Pas de bloc de branche."},
        {"titre": "Bilan sanguin", "mots_cles": ["biologie", "prise de sang", "troponine", "bilan sanguin"], "moment": "sur_demande",
         "piece": 0, "page": 0, "page_entiere": False,
         "contenu": "Troponine T hypersensible : 250 ng/L (normale < 14). Créatinine : 82 µmol/L. Hémoglobine : 14,2 g/dL."},
        {"titre": "Constantes prises par l'infirmière", "mots_cles": ["constantes", "tension", "pouls"], "moment": "apres_delai",
         "apres_minutes": 1, "piece": 0, "page": 0, "page_entiere": False,
         "contenu": "TA 160/95 mmHg aux deux bras. FC 98/min. SpO2 97 % en air ambiant. Température 36,9 °C."},
        {"titre": "Ordonnance habituelle du patient", "mots_cles": ["ordonnance"], "moment": "apres_question", "piece": 0, "page": 0,
         "page_entiere": False, "declencheur": "quand l'étudiant interroge sur les traitements",
         "mots_declencheurs": ["traitement", "médicaments", "ordonnance", "comprimés"],
         "contenu": "Amlodipine 5 mg : 1 comprimé le matin. Atorvastatine 20 mg : 1 comprimé le soir (non renouvelée depuis 6 mois)."},
    ],
    "grille": [
        {"critere": "Se présente et vérifie l'identité", "points": 1},
        {"critere": "Caractérise la douleur (début, type, durée)", "points": 2},
        {"critere": "Recherche l'irradiation", "points": 1},
        {"critere": "Recherche les signes associés (sueurs, nausées, dyspnée)", "points": 1},
        {"critere": "Recherche les facteurs de risque cardiovasculaire", "points": 2},
        {"critere": "Recherche les antécédents familiaux", "points": 1},
        {"critere": "Demande l'examen clinique et l'ECG", "points": 1},
        {"critere": "Évoque un syndrome coronarien aigu", "points": 2},
        {"critere": "Explique la prise en charge urgente au patient", "points": 1},
    ],
    "grille_generee": False,
}


def demo_patient(scn: dict, question: str, n_tours: int) -> str:
    q = question.lower()
    if re.search(r"examin|ausculter|tension|pouls", q):
        return f"[Examen : {scn['resultats_examen_clinique']}]"
    for info in scn["infos_sur_demande"]:
        if any(len(m) > 3 and m in q for m in info["theme"].lower().split()):
            return info["reponse"]
    if n_tours == 0:
        return scn["discours_spontane"]
    return "Je ne sais pas trop, docteur. [hausse les épaules] (mode démo : réponses factices)"


# --------------------------------------------------------------------------
# Application
# --------------------------------------------------------------------------
app = FastAPI(title="Mes Patients ECOS")


@app.get("/")
def accueil():
    # « no-cache » : après une mise à jour, le navigateur redemande la page au lieu de ressortir une ancienne copie
    # (une vieille page avec un nouveau script casse l'application).
    return FileResponse(ROOT / "static" / "index.html", headers={"Cache-Control": "no-cache"})


@app.post("/api/quitter")
def quitter():
    """Arrête l'application (utile sur Mac, où elle tourne sans fenêtre)."""
    threading.Timer(0.5, lambda: os._exit(0)).start()
    return {"ok": True}


# Réglages du système que la page peut faire ouvrir (le navigateur n'y a pas accès lui-même).
REGLAGES_SYSTEME = {
    "son": {"win32": "ms-settings:sound", "darwin": "x-apple.systempreferences:com.apple.preference.sound"},
    "micro": {"win32": "ms-settings:privacy-microphone",
              "darwin": "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"},
}


@app.post("/api/ouvrir-reglages-systeme")
def ouvrir_reglages_systeme(quoi: str):
    adresse = REGLAGES_SYSTEME.get(quoi, {}).get(sys.platform)
    if not adresse:
        raise HTTPException(400, "Ouvre les réglages son de ton ordinateur à la main.")
    try:
        if sys.platform == "win32":
            os.startfile(adresse)  # noqa: S606
        else:
            subprocess.Popen(["open", adresse])
    except OSError as e:
        raise HTTPException(500, f"Impossible d'ouvrir les réglages : {e}")
    return {"ok": True}


@app.post("/api/ouvrir-donnees")
def ouvrir_donnees():
    """Ouvre le dossier des données (scénarios, historique, réglages) dans l'explorateur."""
    try:
        if sys.platform == "win32":
            os.startfile(DATA)  # noqa: S606
        elif sys.platform == "darwin":
            subprocess.Popen(["open", str(DATA)])
        else:
            subprocess.Popen(["xdg-open", str(DATA)])
    except OSError as e:
        raise HTTPException(500, f"Impossible d'ouvrir le dossier : {e}")
    return {"dossier": str(DATA)}


@app.get("/api/config")
def config():
    r = reglages()
    f = r["fournisseur"]
    return {"demo": DEMO, "fournisseur": f, "nom_fournisseur": nom_f(f), "version": VERSION, "donnees": str(DATA),
            "cle_configuree": bool(r["cles"].get(f)),
            # L'IA choisie sait-elle transcrire la voix ? (Claude ne reçoit pas de son.)
            "transcription": DEMO or (f != "claude" and bool(r["cles"].get(f))),
            # Conversation orale en temps réel (Gemini Live) : seulement avec Gemini.
            "live": not DEMO and f == "gemini" and bool(r["cles"].get(f)), "voix_live": VOIX_LIVE,
            "modeles_configures": all(r["modeles"][f].get(k) for k in ("patient", "correction"))}


# ---- Réglages -------------------------------------------------------------
def cle_masquee(cle: str) -> str:
    return f"{cle[:6]}…{cle[-4:]}" if len(cle) > 12 else ("enregistrée" if cle else "")


@app.get("/api/reglages")
def lire_reglages():
    r = reglages()
    return {
        "fournisseur": r["fournisseur"],
        "fournisseurs": [{
            "id": f, "nom": d["nom"], "console": d["console"], "etapes": d["etapes"], "note": d["note"],
            "cle_masquee": cle_masquee(r["cles"].get(f, "")),
            "modele_patient": r["modeles"][f].get("patient", ""),
            "modele_correction": r["modeles"][f].get("correction", ""),
            "cout_calcule": f == "claude",
        } for f, d in F.FOURNISSEURS.items()],
    }


class NouveauxReglages(BaseModel):
    fournisseur: str                       # fournisseur concerné par la modification
    activer: bool = False                  # en faire l'IA utilisée
    cle_api: Optional[str] = None          # None = ne pas changer ; "" = effacer
    modele_patient: Optional[str] = None
    modele_correction: Optional[str] = None


def modeles_disponibles(f: str) -> list:
    r = reglages()
    if f == "claude":
        return F.Claude.lister_modeles(None)
    if not r["cles"].get(f):
        return []
    return F.creer(f, r["cles"][f]).lister_modeles()


@app.post("/api/reglages")
def ecrire_reglages(body: NouveauxReglages):
    f = body.fournisseur
    if f not in F.FOURNISSEURS:
        raise HTTPException(400, "Fournisseur inconnu.")
    r = reglages()
    if body.cle_api is not None:
        cle = body.cle_api.strip()
        prefixe = F.FOURNISSEURS[f]["prefixe"]
        if cle and prefixe and not cle.startswith(prefixe):
            raise HTTPException(400, f"Une clé {nom_f(f)} commence par « {prefixe} ».")
        r["cles"][f] = cle
    for role, v in (("patient", body.modele_patient), ("correction", body.modele_correction)):
        if v is not None:
            v = v.strip()
            if f == "claude" and v not in F.MODELES_CLAUDE:
                raise HTTPException(400, "Modèle inconnu.")
            r["modeles"][f][role] = v
    if body.activer:
        r["fournisseur"] = f
    ecrire(FICHIER_REGLAGES, r)
    # Nouvelle clé sans modèle choisi : on propose des modèles économiques de la liste à jour.
    if f != "claude" and r["cles"][f] and not all(r["modeles"][f].get(k) for k in ("patient", "correction")):
        try:
            ids = [m["id"] for m in modeles_disponibles(f)]
            for role in ("patient", "correction"):
                if not r["modeles"][f].get(role):
                    r["modeles"][f][role] = F.CompatibleOpenAI.suggestion(ids, role)
            ecrire(FICHIER_REGLAGES, r)
        except Exception:  # noqa: BLE001 - la clé sera vérifiée par le test
            pass
    return lire_reglages()


@app.get("/api/reglages/modeles")
def lister_modeles(fournisseur: str):
    if fournisseur not in F.FOURNISSEURS:
        raise HTTPException(400, "Fournisseur inconnu.")
    try:
        return modeles_disponibles(fournisseur)
    except Exception as e:  # noqa: BLE001
        err = F.traduire_erreur(e, nom_f(fournisseur))
        raise HTTPException(err.code, err.message)


@app.post("/api/reglages/tester")
def tester_cle(fournisseur: str):
    if DEMO:
        return {"ok": True, "message": "Mode démo : aucune clé n'est utilisée."}
    r = reglages()
    if fournisseur not in F.FOURNISSEURS:
        raise HTTPException(400, "Fournisseur inconnu.")
    if not r["cles"].get(fournisseur):
        raise HTTPException(400, f"Aucune clé {nom_f(fournisseur)} enregistrée.")
    try:
        F.creer(fournisseur, r["cles"][fournisseur]).tester()
    except Exception as e:  # noqa: BLE001
        err = F.traduire_erreur(e, nom_f(fournisseur))
        raise HTTPException(err.code, err.message)
    return {"ok": True, "message": f"La clé {nom_f(fournisseur)} fonctionne."}


# ---- Scénarios -----------------------------------------------------------
TYPES_IMAGE = {"image/jpeg", "image/png", "image/gif", "image/webp"}


def images_du_word(data: bytes, nom: str) -> list:
    """Images contenues dans un fichier Word (ECG, radio…), pour que l'IA les voie et qu'on puisse les montrer."""
    import docx
    pieces = []
    try:
        for part in docx.Document(io.BytesIO(data)).part.related_parts.values():
            ct = getattr(part, "content_type", "")
            if ct in TYPES_IMAGE and len(part.blob) > 8000 and len(pieces) < 8:
                pieces.append(F.Piece("image", donnees=part.blob, media_type=ct, nom=f"image {len(pieces) + 1} de {nom}"))
    except Exception:  # noqa: BLE001  (le texte suffit pour importer)
        pass
    return pieces


def image_du_document(doc: dict, pieces: list):
    """(octets, extension) de l'image à montrer à l'étudiant pour ce document, ou None."""
    import pymupdf
    no = int(doc.get("piece") or 0)
    if not 1 <= no <= len(pieces):
        return None
    p = pieces[no - 1]
    if p.type == "image":
        return p.donnees, {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"}.get(p.media_type, "png")
    if p.type != "pdf":
        return None
    pdf = pymupdf.open(stream=p.donnees, filetype="pdf")
    n = int(doc.get("page") or 0) or (1 if len(pdf) == 1 else 0)
    if not 1 <= n <= len(pdf):
        return None
    page = pdf[n - 1]
    if doc.get("page_entiere"):
        return page.get_pixmap(dpi=120).tobytes("png"), "png"
    if str(doc.get("contenu", "")).strip():
        return None  # résultat déjà recopié en texte : une image voisine sur la page n'a sans doute rien à voir
    rects = F.rects_images(page)
    if not rects:
        return None
    zone = rects[0]
    for r in rects[1:]:
        zone |= r
    # Page scannée (une seule image qui couvre tout) avec autre chose que le document : on ne la montre pas,
    # elle pourrait contenir la grille ou le corrigé.
    if zone.get_area() > 0.85 * page.rect.get_area():
        return None
    return page.get_pixmap(dpi=150, clip=(zone + (-6, -6, 6, 6)) & page.rect).tobytes("png"), "png"


def garder_documents(scn: dict, pieces: list, d: Path) -> None:
    """Après l'import : range les images des documents de l'étudiant à côté du scénario."""
    docs = []
    for doc in scn.get("documents_etudiant") or []:
        m = sans_accents(str(doc.get("moment", "")))
        try:
            minutes = max(0.0, min(60.0, float(doc.get("apres_minutes") or 0)))
        except (TypeError, ValueError):
            minutes = 0.0
        doc = dict(doc, image="", apres_minutes=minutes,
                   moment="debut" if m.startswith("deb") else
                   "apres_delai" if "delai" in m and minutes > 0 else
                   "apres_question" if "question" in m and doc.get("mots_declencheurs") else
                   "sur_demande" if "demande" in m else "debut")
        try:
            vu = image_du_document(doc, pieces)
        except Exception:  # noqa: BLE001
            vu = None
        if vu and len(vu[0]) < 12_000_000:
            doc["image"] = f"{len(docs) + 1}.{vu[1]}"
            (d / "scenarios" / f"{scn['id']}_docs").mkdir(parents=True, exist_ok=True)
            (d / "scenarios" / f"{scn['id']}_docs" / doc["image"]).write_bytes(vu[0])
        if doc["image"] or str(doc.get("contenu", "")).strip():
            docs.append(doc)
    scn["documents_etudiant"] = docs[:12]
    scn["type_station"] = type_station(scn)


MOTS_VAGUES = {"examen", "examens", "resultat", "resultats", "bilan", "demande", "voir", "faire", "avoir", "avec", "pour",
               "vous", "puis", "peux", "veux", "voudrais", "aimerais", "complementaire", "complementaires", "document"}


def parle_de(cles: list, texte: str) -> bool:
    """Le texte de l'étudiant contient-il une de ces expressions, ou un de leurs mots (accents et pluriels ignorés) ?"""
    q = sans_accents(texte)
    radical = lambda m: m[:-1] if len(m) > 4 and m[-1] in "sx" else m  # noqa: E731
    mots_q = {radical(m) for m in re.findall(r"[a-z0-9]{3,}", q)} - MOTS_VAGUES
    cles = [sans_accents(str(c)).strip() for c in cles]
    mots = {radical(m) for m in re.findall(r"[a-z0-9]{3,}", " ".join(cles))} - MOTS_VAGUES
    return any(len(c) >= 3 and re.search(rf"\b{re.escape(c)}\b", q) for c in cles) or bool(mots_q & mots)


def documents_demandes(scn: dict, demande: str) -> list:
    """Numéros (à partir de 1) des documents de la station qui correspondent à ce que l'étudiant demande."""
    return [n for n, doc in enumerate(scn.get("documents_etudiant") or [], 1)
            if parle_de([doc.get("titre", "")] + list(doc.get("mots_cles") or []), demande)]


def remettre_documents(seance: dict, scn: dict, numeros: list, motif: str) -> list:
    """Note dans la séance que ces documents viennent d'être remis à l'étudiant. Renvoie les nouveaux."""
    docs = scn.get("documents_etudiant") or []
    nouveaux = [n for n in numeros if n not in seance.get("documents_remis", [])]
    if nouveaux:
        seance["transcription"].append({"role": "document", "t": int(time.time() - seance["debut"]), "texte": f"({motif}) " + " ; ".join(
            docs[n - 1]["titre"] + (" : " + docs[n - 1]["contenu"] if docs[n - 1].get("contenu") else " (image)") for n in nouveaux)})
        seance["documents_remis"] = sorted(set(seance.get("documents_remis", [])) | set(nouveaux))
    return nouveaux


def documents_apres_question(seance: dict, scn: dict, question: str) -> list:
    """Documents à remettre parce que l'étudiant vient d'aborder le sujet prévu par la station."""
    return remettre_documents(seance, scn, [
        n for n, doc in enumerate(scn.get("documents_etudiant") or [], 1)
        if doc.get("moment") == "apres_question" and parle_de(doc.get("mots_declencheurs") or [], question)],
        "remis automatiquement après la question de l'étudiant")


def documents_apres_delai(seance: dict, scn: dict) -> list:
    ecoule = time.time() - seance["debut"]
    return remettre_documents(seance, scn, [
        n for n, doc in enumerate(scn.get("documents_etudiant") or [], 1)
        if doc.get("moment") == "apres_delai" and ecoule >= 60 * float(doc.get("apres_minutes") or 0)],
        "remis automatiquement à ce moment de la station")


def garder_ce_qui_est_arrive(seance: dict, chemin: Path, n0: int) -> None:
    """Avant de réécrire la séance à la fin d'un tour : reprend les documents remis pendant que le patient répondait."""
    frais = lire(chemin)
    seance["transcription"] += frais["transcription"][n0:]
    seance["documents_remis"] = sorted(set(seance.get("documents_remis", [])) | set(frais.get("documents_remis", [])))


def vue_document(n: int, doc: dict) -> dict:
    return {"n": n, "titre": doc.get("titre", ""), "contenu": doc.get("contenu", ""), "image": bool(doc.get("image"))}


def piece_depuis_fichier(f: UploadFile, data: bytes) -> F.Piece:
    nom = (f.filename or "").lower()
    ct = (f.content_type or "").lower()
    if nom.endswith(".pdf") or ct == "application/pdf":
        return F.Piece("pdf", donnees=data, media_type="application/pdf", nom=f.filename)
    if ct in TYPES_IMAGE:
        return F.Piece("image", donnees=data, media_type=ct, nom=f.filename)
    if nom.endswith(".docx"):
        import docx  # python-docx
        d = docx.Document(io.BytesIO(data))
        parties = [p.text for p in d.paragraphs if p.text.strip()]
        for table in d.tables:
            for row in table.rows:
                parties.append(" | ".join(c.text.strip() for c in row.cells))
        return F.Piece("texte", texte=f"Contenu du fichier Word {f.filename} :\n" + "\n".join(parties), nom=f.filename)
    if nom.endswith((".txt", ".md")):
        return F.Piece("texte", texte=data.decode("utf-8", errors="replace"), nom=f.filename)
    raise HTTPException(400, f"Format non pris en charge : {f.filename}. Utilise PDF, Word (.docx), photo (JPG/PNG) ou texte.")


# ---- Dossiers de scénarios (matière, année…) ------------------------------
# Chaque scénario porte le nom de son dossier ("" = non classé). Les dossiers vides sont
# gardés dans data/<étudiant>/dossiers.json.
def nom_dossier(nom: Optional[str]) -> str:
    nom = re.sub(r"\s+", " ", (nom or "").strip())
    if len(nom) > 60:
        raise HTTPException(400, "Nom de dossier trop long (60 caractères au plus).")
    return nom


# ---- Classement automatique par matière ------------------------------------
# Nom du dossier -> mots qui le désignent dans la « spécialité » notée par l'IA à l'import (sans accents).
MATIERES = {
    "Cardiologie": ["cardio"], "Pneumologie": ["pneumo"], "Gastro-entérologie": ["gastro", "hepato", "digestif"],
    "Neurologie": ["neurolog", "neuro-vasculaire", "neurovasculaire"], "Pédiatrie": ["pediatr", "neonat"],
    "Gynécologie-obstétrique": ["gyneco", "obstetri"], "Urologie": ["urolog"], "Néphrologie": ["nephro"],
    "Endocrinologie": ["endocrin", "diabet", "nutrition"], "Rhumatologie": ["rhumato"], "Dermatologie": ["dermato"],
    "ORL": ["orl", "oto-rhino", "otorhino"], "Ophtalmologie": ["ophtalmo"], "Psychiatrie": ["psychiatr", "addicto"],
    "Gériatrie": ["geriatr"], "Infectiologie": ["infectio", "maladies infectieuses"], "Hématologie": ["hemato"],
    "Cancérologie": ["cancero", "oncolog"], "Orthopédie": ["orthoped", "traumato"],
    "Médecine vasculaire": ["vasculaire", "angiolog"], "Anesthésie-réanimation": ["reanimation", "anesthes"],
    "Médecine interne": ["medecine interne", "immunolog"], "Douleur et soins palliatifs": ["palliatif", "douleur"],
    "Santé publique": ["sante publique", "medecine legale", "medecine du travail", "ethique"],
    "Chirurgie": ["chirurgi"],
    # Matières générales : retenues seulement si aucune spécialité d'organe n'est citée.
    "Urgences": ["urgence"], "Médecine générale": ["medecine generale", "generaliste", "soins primaires"],
}
MATIERES_GENERALES = {"Urgences", "Médecine générale"}


def sans_accents(t: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFKD", t or "") if not unicodedata.combining(c)).lower()


def matiere_de(scn: dict, existants: list) -> str:
    """Dossier « matière » d'un scénario, d'après sa spécialité : la première spécialité d'organe citée,
    sinon une matière générale, sinon le premier terme tel quel. Reprend un dossier existant de même nom."""
    texte = sans_accents(scn.get("specialite", ""))
    trouvees = sorted((min(texte.find(m) for m in mots if m in texte), nom)
                      for nom, mots in MATIERES.items() if any(m in texte for m in mots))
    precises = [nom for _, nom in trouvees if nom not in MATIERES_GENERALES]
    if precises:
        nom = precises[0]
    elif trouvees:
        nom = trouvees[0][1]
    else:
        nom = re.split(r"[/,;(]", scn.get("specialite", ""))[0].strip()[:60]
        nom = "" if sans_accents(nom) in ("", "non precise") else nom[:1].upper() + nom[1:]
    return next((e for e in existants if sans_accents(e) == sans_accents(nom)), nom)


def tous_scenarios(d: Path) -> list:
    """Scénarios de l'étudiant, avec combien de fois chacun a été fait (séance terminée et corrigée)."""
    faites = {}
    for p in (d / "seances").glob("*.json"):
        se = lire(p)
        if se.get("statut") == "terminee":
            f = faites.setdefault(se["scenario_id"], {"nb_faites": 0, "faite_le": 0})
            f["nb_faites"] += 1
            f["faite_le"] = max(f["faite_le"], se["debut"])
    scns = [lire(p) for p in (d / "scenarios").glob("*.json")]
    for s in scns:
        s.update(faites.get(s["id"], {"nb_faites": 0, "faite_le": None}))
    return scns


def dossiers_vides(d: Path) -> list:
    p = d / "dossiers.json"
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else []


def liste_dossiers(d: Path) -> list:
    scns = tous_scenarios(d)
    noms = set(dossiers_vides(d)) | {s.get("dossier", "") for s in scns if s.get("dossier")}
    return [{"nom": n, "nb": sum(1 for s in scns if s.get("dossier", "") == n)}
            for n in sorted(noms, key=lambda n: unicodedata.normalize("NFKD", n).lower())]


def garder_dossiers(d: Path, noms: list) -> None:
    ecrire(d / "dossiers.json", sorted(set(n for n in noms if n)))


class Dossier(BaseModel):
    nom: str


class Renommage(BaseModel):
    ancien: str
    nouveau: str


class Deplacement(BaseModel):
    dossier: str = ""


@app.get("/api/dossiers")
def lister_dossiers(x_etudiant: Optional[str] = Header(None)):
    return liste_dossiers(dossier(x_etudiant))


@app.post("/api/dossiers")
def creer_dossier(body: Dossier, x_etudiant: Optional[str] = Header(None)):
    d, nom = dossier(x_etudiant), nom_dossier(body.nom)
    if not nom:
        raise HTTPException(400, "Donne un nom au dossier.")
    garder_dossiers(d, dossiers_vides(d) + [nom])
    return liste_dossiers(d)


@app.post("/api/dossiers/renommer")
def renommer_dossier(body: Renommage, x_etudiant: Optional[str] = Header(None)):
    d, ancien, nouveau = dossier(x_etudiant), nom_dossier(body.ancien), nom_dossier(body.nouveau)
    if not nouveau:
        raise HTTPException(400, "Donne un nom au dossier.")
    for p in (d / "scenarios").glob("*.json"):
        s = lire(p)
        if s.get("dossier", "") == ancien:
            s["dossier"] = nouveau
            ecrire(p, s)
    garder_dossiers(d, [nouveau if n == ancien else n for n in dossiers_vides(d)] + [nouveau])
    return liste_dossiers(d)


@app.delete("/api/dossiers")
def supprimer_dossier(nom: str, x_etudiant: Optional[str] = Header(None)):
    """Supprime le dossier ; ses scénarios ne sont pas supprimés, ils passent dans « Non classés »."""
    d, nom = dossier(x_etudiant), nom_dossier(nom)
    for p in (d / "scenarios").glob("*.json"):
        s = lire(p)
        if s.get("dossier", "") == nom:
            s["dossier"] = ""
            ecrire(p, s)
    garder_dossiers(d, [n for n in dossiers_vides(d) if n != nom])
    return liste_dossiers(d)


@app.post("/api/scenarios/{sid}/dossier")
def deplacer_scenario(sid: str, body: Deplacement, x_etudiant: Optional[str] = Header(None)):
    d = dossier(x_etudiant)
    p = d / "scenarios" / f"{ident_ok(sid)}.json"
    s = lire(p)
    s["dossier"] = nom_dossier(body.dossier)
    ecrire(p, s)
    if s["dossier"]:
        garder_dossiers(d, dossiers_vides(d) + [s["dossier"]])
    return s


class AffichageDocuments(BaseModel):
    spontane: bool


@app.post("/api/scenarios/{sid}/documents")
def affichage_documents(sid: str, body: AffichageDocuments, x_etudiant: Optional[str] = Header(None)):
    """Choix de l'étudiant : les documents « sur demande » s'affichent dès le début (ou l'inverse, pour revenir en arrière)."""
    p = dossier(x_etudiant) / "scenarios" / f"{ident_ok(sid)}.json"
    s = lire(p)
    for doc in s.get("documents_etudiant") or []:
        if body.spontane and doc.get("moment") == "sur_demande":
            doc.update(moment="debut", etait_sur_demande=True)
        elif not body.spontane and doc.get("etait_sur_demande"):
            doc.update(moment="sur_demande", etait_sur_demande=False)
    ecrire(p, s)
    return s


class Classement(BaseModel):
    tous: bool = False  # False : seulement les scénarios non classés


@app.post("/api/scenarios/classer")
def classer_scenarios(body: Classement, x_etudiant: Optional[str] = Header(None)):
    """Range les scénarios dans un dossier par matière. Renvoie ce qui a bougé."""
    d = dossier(x_etudiant)
    noms = [x["nom"] for x in liste_dossiers(d)]
    bouges, sans_matiere = [], 0
    for p in sorted((d / "scenarios").glob("*.json")):
        s = lire(p)
        if s.get("dossier") and not body.tous:
            continue
        m = matiere_de(s, noms)
        if not m:
            sans_matiere += 1
        elif m != s.get("dossier", ""):
            s["dossier"] = m
            ecrire(p, s)
            bouges.append({"titre": s["titre"], "dossier": m})
            if m not in noms:
                noms.append(m)
    if bouges:
        garder_dossiers(d, dossiers_vides(d) + [b["dossier"] for b in bouges])
    return {"classes": bouges, "sans_matiere": sans_matiere}


DOSSIER_AUTO = "__auto__"  # à l'import : ranger dans le dossier de la matière


@app.post("/api/scenarios")
async def importer_scenario(fichiers: List[UploadFile] = File(...), dossier_cible: str = Form(""),
                            x_etudiant: Optional[str] = Header(None)):
    """Importe un scénario. Répond ligne par ligne (JSON) pour que la page affiche l'avancement :
    {"etape": "lecture", "fait": 1, "total": 3, "fichier": "…"}, puis {"etape": "analyse", "ia": "Gemini (Google)"},
    puis {"scenario": {…}} ou {"erreur": "…"}."""
    d = dossier(x_etudiant)
    cible = DOSSIER_AUTO if dossier_cible == DOSSIER_AUTO else nom_dossier(dossier_cible)
    ia = None if DEMO else IA()  # erreur immédiate (400) s'il manque la clé ou les modèles
    contenus = [(f, await f.read()) for f in fichiers]
    ligne = lambda obj: json.dumps(obj, ensure_ascii=False) + "\n"  # noqa: E731

    def flux():
        try:
            pieces = []
            for i, (f, data) in enumerate(contenus, 1):
                piece = piece_depuis_fichier(f, data)
                pieces.append(piece)
                if (f.filename or "").lower().endswith(".docx"):
                    pieces += images_du_word(data, f.filename)
                if piece.type == "pdf" and (n := pages_pdf(data)) > 40:
                    raise HTTPException(400, f"{f.filename} fait {n} pages : c'est sans doute un recueil de plusieurs stations. "
                                             "Choisis « un livre de plusieurs stations » dans le menu à côté du fichier.")
                yield ligne({"etape": "lecture", "fait": i, "total": len(contenus), "fichier": f.filename})
            yield ligne({"etape": "analyse", "ia": "Démo" if DEMO else nom_f(ia.f)})
            if DEMO:
                time.sleep(2)
                scn, usd, fourn = dict(DEMO_SCENARIO), 0.0, "demo"
            else:
                try:
                    (scn, usd), _ = ia.avec_secours("correction", lambda m: ia.api.extraire(
                        pieces, PROMPT_IMPORT, Scenario, m, "medium"))
                except Exception as e:  # noqa: BLE001
                    raise ia.erreur(e)
                fourn = ia.f
            ou = matiere_de(scn, [x["nom"] for x in liste_dossiers(d)]) if cible == DOSSIER_AUTO else cible
            scn.update({"id": uuid.uuid4().hex[:12], "cree_le": time.time(), "fichiers": [f.filename for f, _ in contenus],
                        "cout_import_usd": usd, "fournisseur_import": fourn, "dossier": ou})
            garder_documents(scn, pieces, d)
            ecrire(d / "scenarios" / f"{scn['id']}.json", scn)
            if ou:
                garder_dossiers(d, dossiers_vides(d) + [ou])
            yield ligne({"scenario": scn})
        except HTTPException as e:
            yield ligne({"erreur": e.detail})
        except Exception as e:  # noqa: BLE001
            yield ligne({"erreur": f"Erreur inattendue : {e}"})

    return StreamingResponse(flux(), media_type="application/x-ndjson")


# ---- Import d'un livre (un PDF qui contient plusieurs stations) -------------
# 1. /api/livres : le PDF est gardé de côté et l'IA repère où commence et finit chaque station.
# 2. La page montre la liste ; l'étudiant choisit. 3. /api/livres/{id}/station importe une station à la fois.
class StationReperee(BaseModel):
    titre: str
    page_debut: int
    page_fin: int


class Decoupage(BaseModel):
    stations: List[StationReperee]


PROMPT_LIVRE = """Voici, page par page, le début du texte d'un recueil de stations d'ECOS (examens cliniques objectifs structurés) de {n} pages. Chaque page est introduite par « === PAGE numéro === ».

Repère chaque station du recueil et donne pour chacune :
- titre : court, avec son numéro s'il y en a un et son thème (par exemple « Station 12 - Douleur thoracique ») ;
- page_debut et page_fin : la première et la dernière page de la station, incluses. Une station comprend tout ce qui lui appartient : consigne de l'étudiant, fiche du patient standardisé, grille d'évaluation, correction ou commentaires.

Règles :
- Ignore ce qui n'est pas une station : couverture, sommaire, préface, pages de cours ou de méthode, index, publicité.
- Les stations ne se chevauchent pas et se suivent dans l'ordre des pages.
- N'invente rien : si le document ne contient aucune station, renvoie une liste vide.
"""


def pages_pdf(data: bytes) -> int:
    import pymupdf
    try:
        with pymupdf.open(stream=data, filetype="pdf") as doc:
            return doc.page_count
    except Exception:  # noqa: BLE001  (PDF illisible : l'import normal dira pourquoi)
        return 0


def dossier_livres(d: Path) -> Path:
    """Livres en cours d'import ; ceux de plus de deux jours sont effacés."""
    p = d / "livres"
    p.mkdir(exist_ok=True)
    for vieux in p.glob("*.pdf"):
        if time.time() - vieux.stat().st_mtime > 2 * 86400:
            vieux.unlink(missing_ok=True)
    return p


@app.post("/api/livres")
async def reperer_livre(fichier: UploadFile = File(...), x_etudiant: Optional[str] = Header(None)):
    """Garde le PDF de côté et renvoie les stations repérées : {livre, nom, pages, stations: [{titre, debut, fin}]}."""
    import pymupdf

    d = dossier(x_etudiant)
    data = await fichier.read()
    if not (fichier.filename or "").lower().endswith(".pdf"):
        raise HTTPException(400, "Le mode « livre » accepte uniquement un fichier PDF.")
    ia = None if DEMO else IA()

    def travail():
        try:
            doc = pymupdf.open(stream=data, filetype="pdf")
        except Exception:  # noqa: BLE001
            raise HTTPException(400, "Ce PDF est illisible ou protégé par un mot de passe.")
        n = doc.page_count
        if n > 1200:
            raise HTTPException(400, f"Ce PDF fait {n} pages : c'est trop pour un seul import. Découpe-le en plusieurs fichiers.")
        debuts = [re.sub(r"\s+", " ", page.get_text()).strip()[:450] for page in doc]
        if sum(1 for t in debuts if len(t) >= 40) < 0.3 * n:
            raise HTTPException(400, "Ce PDF est fait d'images (pages scannées) : l'application ne peut pas y repérer les stations. "
                                     "Importe plutôt chaque station séparément, par exemple en photos.")
        if DEMO:
            time.sleep(1.5)
            taille = max(1, n // 3)
            brut = [{"titre": f"Station {i + 1} (démo)", "page_debut": i * taille + 1, "page_fin": min(n, (i + 1) * taille)}
                    for i in range(min(3, n))]
        else:
            texte = "\n".join(f"=== PAGE {i} ===\n{t}" for i, t in enumerate(debuts, 1))
            piece = F.Piece("texte", texte=texte, nom=fichier.filename)
            try:
                (rep_ia, _), _ = ia.avec_secours("correction", lambda m: ia.api.extraire(
                    [piece], PROMPT_LIVRE.format(n=n), Decoupage, m, "medium"))
            except Exception as e:  # noqa: BLE001
                raise ia.erreur(e)
            brut = rep_ia["stations"]
        stations = []
        for st in sorted(brut, key=lambda x: x["page_debut"]):
            debut, fin = max(1, min(n, st["page_debut"])), max(1, min(n, st["page_fin"]))
            if fin < debut:
                debut, fin = fin, debut
            stations.append({"titre": st["titre"].strip()[:120] or f"Pages {debut} à {fin}", "debut": debut, "fin": min(fin, debut + 39)})
        if not stations:
            raise HTTPException(422, "Aucune station n'a été repérée dans ce PDF. Est-ce bien un recueil de stations d'ECOS ?")
        livre = uuid.uuid4().hex[:12]
        (dossier_livres(d) / f"{livre}.pdf").write_bytes(data)
        return {"livre": livre, "nom": fichier.filename, "pages": n, "stations": stations}

    return await run_in_threadpool(travail)


class StationDuLivre(BaseModel):
    titre: str = ""
    debut: int
    fin: int
    nom_livre: str = ""
    dossier_cible: str = ""


@app.post("/api/livres/{livre}/station")
def importer_station_du_livre(livre: str, body: StationDuLivre, x_etudiant: Optional[str] = Header(None)):
    """Importe une station du livre : ses pages sont extraites puis lues par l'IA, comme une fiche normale."""
    import pymupdf

    d = dossier(x_etudiant)
    p = dossier_livres(d) / f"{ident_ok(livre)}.pdf"
    if not p.exists():
        raise HTTPException(404, "Ce livre n'est plus en mémoire : dépose-le à nouveau.")
    cible = DOSSIER_AUTO if body.dossier_cible == DOSSIER_AUTO else nom_dossier(body.dossier_cible)
    with pymupdf.open(p) as src:
        debut, fin = max(1, body.debut), min(src.page_count, body.fin)
        if fin < debut or fin - debut > 39:
            raise HTTPException(400, "Pages invalides pour cette station (40 pages au plus).")
        extrait = pymupdf.open()
        extrait.insert_pdf(src, from_page=debut - 1, to_page=fin - 1)
        data = extrait.tobytes()
    origine = f"{body.nom_livre or 'livre'}, pages {debut} à {fin}"
    pieces_livre = [F.Piece("pdf", donnees=data, media_type="application/pdf", nom=origine)]
    if DEMO:
        time.sleep(1)
        scn, usd, fourn = dict(DEMO_SCENARIO, titre=body.titre or DEMO_SCENARIO["titre"]), 0.0, "demo"
    else:
        ia = IA()
        consigne = PROMPT_IMPORT + (f"\nCe document est un extrait d'un recueil : il peut contenir la fin de la station précédente ou le "
                                    f"début de la suivante. Ne retiens que la station « {body.titre} »." if body.titre else "")
        try:
            (scn, usd), _ = ia.avec_secours("correction", lambda m: ia.api.extraire(
                pieces_livre, consigne, Scenario, m, "medium"))
        except Exception as e:  # noqa: BLE001
            raise ia.erreur(e)
        fourn = ia.f
    ou = matiere_de(scn, [x["nom"] for x in liste_dossiers(d)]) if cible == DOSSIER_AUTO else cible
    scn.update({"id": uuid.uuid4().hex[:12], "cree_le": time.time(), "fichiers": [origine],
                "cout_import_usd": usd, "fournisseur_import": fourn, "dossier": ou})
    garder_documents(scn, pieces_livre, d)
    ecrire(d / "scenarios" / f"{scn['id']}.json", scn)
    if ou:
        garder_dossiers(d, dossiers_vides(d) + [ou])
    return scn


@app.delete("/api/livres/{livre}")
def oublier_livre(livre: str, x_etudiant: Optional[str] = Header(None)):
    (dossier_livres(dossier(x_etudiant)) / f"{ident_ok(livre)}.pdf").unlink(missing_ok=True)
    return {"ok": True}


@app.get("/api/scenarios")
def lister_scenarios(x_etudiant: Optional[str] = Header(None)):
    d = dossier(x_etudiant)
    return sorted(tous_scenarios(d), key=lambda s: s["cree_le"], reverse=True)


@app.delete("/api/scenarios/{sid}")
def supprimer_scenario(sid: str, x_etudiant: Optional[str] = Header(None)):
    p = dossier(x_etudiant) / "scenarios" / f"{ident_ok(sid)}.json"
    if p.exists():
        p.unlink()
    shutil.rmtree(p.with_name(p.stem + "_docs"), ignore_errors=True)
    return {"ok": True}


# ---- Séances -------------------------------------------------------------
class NouvelleSeance(BaseModel):
    scenario_id: str = ""
    hasard: bool = False          # tirer un scénario au sort…
    dossier: Optional[str] = None  # …dans ce dossier ("" = non classés), ou dans tous si None
    max_faites: Optional[int] = None  # …parmi les stations faites au plus ce nombre de fois (0 = jamais faites)
    genre: str = ""               # « f » : étudiante, « m » : étudiant, vide : non précisé


def tirer_au_sort(d: Path, dossier_choisi: Optional[str], max_faites: Optional[int] = None) -> dict:
    """Tire un scénario au hasard, en privilégiant ceux pratiqués le moins récemment."""
    scns = tous_scenarios(d)
    if dossier_choisi is not None:
        scns = [s for s in scns if s.get("dossier", "") == nom_dossier(dossier_choisi)]
    if not scns:
        raise HTTPException(400, "Aucun scénario dans ce dossier." if dossier_choisi is not None
                            else "Aucun scénario : importe d'abord une fiche.")
    if max_faites is not None:
        scns = [s for s in scns if s["nb_faites"] <= max_faites]
        if not scns:
            raise HTTPException(400, "Tu as déjà fait toutes ces stations." if max_faites == 0 else
                                f"Toutes ces stations ont déjà été faites plus de {max_faites} fois : "
                                "choisis un autre réglage pour le tirage.")
    derniere = {}
    for p in (d / "seances").glob("*.json"):
        se = lire(p)
        derniere[se["scenario_id"]] = max(derniere.get(se["scenario_id"], 0), se["debut"])
    # On écarte la moitié la plus récemment pratiquée (jamais le scénario tout juste fait, s'il y a le choix).
    scns.sort(key=lambda s: derniere.get(s["id"], 0))
    return random.choice(scns[:max(1, (len(scns) + 1) // 2)])


class Tour(BaseModel):
    texte: str


class Fin(BaseModel):
    conclusion: str = ""


@app.post("/api/seances")
def demarrer(body: NouvelleSeance, x_etudiant: Optional[str] = Header(None)):
    d = dossier(x_etudiant)
    if body.hasard:
        scn = tirer_au_sort(d, body.dossier, body.max_faites)
    else:
        scn = lire(d / "scenarios" / f"{ident_ok(body.scenario_id)}.json")
    r = reglages()
    if not DEMO:
        IA()  # vérifie dès maintenant qu'une clé et des modèles sont configurés
    seance = {
        "id": uuid.uuid4().hex[:12], "scenario_id": scn["id"], "titre": scn["titre"],
        "debut": time.time(), "fin": None, "statut": "en_cours",
        "messages": [], "transcription": [], "couts": [], "correction": None, "hasard": body.hasard,
        "genre": body.genre if body.genre in ("f", "m") else "",
        # L'IA et le modèle du patient restent les mêmes pendant toute la séance.
        "fournisseur": r["fournisseur"], "modele_patient": r["modeles"][r["fournisseur"]]["patient"],
    }
    ecrire(d / "seances" / f"{seance['id']}.json", seance)
    return {"id": seance["id"], "consigne": scn["consigne_etudiant"], "duree_minutes": scn["duree_minutes"],
            "titre": scn["titre"], "identite": scn["patient_identite"], "hasard": body.hasard,
            "voix": voix_du_patient(scn), "type_station": type_station(scn),
            "documents": [vue_document(n, doc) for n, doc in enumerate(scn.get("documents_etudiant") or [], 1)
                          if doc.get("moment") == "debut"],
            "ia": f"{nom_f(seance['fournisseur'])} · {seance['modele_patient']}"}


class DemandeExamen(BaseModel):
    demande: str


@app.post("/api/seances/{seance_id}/examen")
def demander_examen(seance_id: str, body: DemandeExamen, x_etudiant: Optional[str] = Header(None)):
    """L'étudiant demande un examen ou un document : on lui remet ceux de la station qui correspondent.
    La demande est notée dans la transcription, pour la correction."""
    d = dossier(x_etudiant)
    chemin = d / "seances" / f"{ident_ok(seance_id)}.json"
    seance = lire(chemin)
    if seance["statut"] != "en_cours":
        raise HTTPException(400, "Cette séance est terminée.")
    demande = re.sub(r"\s+", " ", body.demande.strip())[:120]
    if len(demande) < 2:
        raise HTTPException(400, "Écris l'examen que tu demandes.")
    scn = lire(d / "scenarios" / f"{seance['scenario_id']}.json")
    docs = scn.get("documents_etudiant") or []
    numeros = documents_demandes(scn, demande)
    t = int(time.time() - seance["debut"])
    seance["transcription"].append({"role": "etudiant", "texte": f"[Demande un examen : {demande}]", "t": t})
    if numeros:
        remettre_documents(seance, scn, numeros, "remis à sa demande")
    else:
        seance["transcription"].append({"role": "document", "texte": "aucun : cet examen n'est pas prévu dans la station", "t": t})
    ecrire(chemin, seance)
    return {"demande": demande, "documents": [vue_document(n, docs[n - 1]) for n in numeros]}


@app.get("/api/seances/{seance_id}/documents")
def documents_remis(seance_id: str, x_etudiant: Optional[str] = Header(None)):
    """Documents remis jusqu'ici (hors ceux de la consigne). Remet au passage ceux dont l'heure est venue.
    prochain_s : dans combien de secondes le prochain document à heure fixe sera remis (None s'il n'y en a plus)."""
    d = dossier(x_etudiant)
    chemin = d / "seances" / f"{ident_ok(seance_id)}.json"
    seance = lire(chemin)
    scn = lire(d / "scenarios" / f"{seance['scenario_id']}.json")
    docs = scn.get("documents_etudiant") or []
    if seance["statut"] == "en_cours" and documents_apres_delai(seance, scn):
        ecrire(chemin, seance)
    remis = seance.get("documents_remis", [])
    ecoule = time.time() - seance["debut"]
    a_venir = [60 * float(doc.get("apres_minutes") or 0) - ecoule for n, doc in enumerate(docs, 1)
               if doc.get("moment") == "apres_delai" and n not in remis]
    return {"documents": [vue_document(n, docs[n - 1]) for n in remis if 1 <= n <= len(docs)],
            "prochain_s": max(1, int(min(a_venir)) + 1) if a_venir and seance["statut"] == "en_cours" else None}


@app.get("/api/seances/{seance_id}/document/{n}")
def image_document(seance_id: str, n: int, x_etudiant: Optional[str] = Header(None)):
    """Image d'un document de la station : seulement ceux fournis au début ou déjà remis pendant la séance."""
    d = dossier(x_etudiant)
    seance = lire(d / "seances" / f"{ident_ok(seance_id)}.json")
    scn = lire(d / "scenarios" / f"{seance['scenario_id']}.json")
    docs = scn.get("documents_etudiant") or []
    if not 1 <= n <= len(docs) or not docs[n - 1].get("image"):
        raise HTTPException(404, "Document introuvable.")
    if docs[n - 1].get("moment") != "debut" and n not in seance.get("documents_remis", []):
        raise HTTPException(403, "Ce document n'a pas encore été remis.")
    return FileResponse(d / "scenarios" / f"{scn['id']}_docs" / docs[n - 1]["image"])


def voix_du_patient(scn: dict) -> str:
    """« femme » ou « homme ». Les scénarios importés avant la 1.6 n'ont pas voix_patient : on devine
    d'après la fiche (« Mme », « mère »…) ; à défaut, « femme »."""
    v = str(scn.get("voix_patient", "")).strip().lower()
    if v.startswith(("f", "w")):
        return "femme"
    if v.startswith(("h", "m")):
        return "homme"
    texte = " ".join(str(scn.get(k, "")) for k in ("patient_identite", "consigne_etudiant", "discours_spontane", "titre")).lower()
    f = len(re.findall(r"\b(mme|madame|mademoiselle|femme|fille|mère|maman|patiente|enceinte|grossesse|épouse)\b", texte))
    h = len(re.findall(r"\b(monsieur|homme|garçon|père|papa|époux|mr)\b|\bm\.\s", texte))
    return "homme" if h > f else "femme"


@app.post("/api/transcrire")
async def transcrire(audio: UploadFile = File(...), x_etudiant: Optional[str] = Header(None)):
    """Transforme en texte ce que l'étudiant vient de dire (enregistrement WAV fait par la page)."""
    dossier(x_etudiant)
    wav = await audio.read()
    if len(wav) > 8_000_000:
        raise HTTPException(400, "Enregistrement trop long : fais des phrases plus courtes.")
    if DEMO:
        time.sleep(0.6)
        return {"texte": "Bonjour, où avez-vous mal ?"}
    ia = IA()
    if not hasattr(ia.api, "transcrire"):
        raise HTTPException(400, f"{nom_f(ia.f)} ne sait pas transcrire la voix : choisis « Navigateur » dans Réglages > Micro et son.")
    # Pour transcrire, un modèle rapide et disponible d'abord ; le modèle du patient en dernier recours.
    modeles = F.FOURNISSEURS[ia.f].get("secours", []) + [ia.modeles["patient"]]
    try:
        return {"texte": await run_in_threadpool(ia.api.transcrire, wav, modeles)}
    except Exception as e:  # noqa: BLE001
        raise ia.erreur(e)


SEP = "\u001e"  # sépare le texte du patient des métadonnées en fin de flux


SEP_QUESTION = "\u001f"  # encadre, en début de flux, la question comprise dans un enregistrement
PAS_COMPRIS = "Je n'ai pas compris ta question : parle un peu plus fort ou plus près du micro, puis réessaie."
CONSIGNE_VOCALE = (
    "L'étudiant vient de te parler : écoute l'enregistrement joint jusqu'au bout. Ta réponse a deux parties.\n"
    "1. Sur la première ligne, entre doubles crochets [[ et ]], la transcription mot pour mot de TOUT ce que "
    "l'étudiant dit dans l'enregistrement (ses propres mots, sans les reformuler ni les raccourcir ; si un mot est "
    "peu audible, le terme médical le plus plausible dans cette consultation).\n"
    "2. À la ligne suivante, ta réponse de patient à ce qu'il vient de dire.\n"
    "Si l'enregistrement ne contient aucune parole compréhensible, réponds uniquement : [[RIEN]]")


class QuestionEntendue(str):
    """Dans le flux du patient : la question transcrite (None-like si le modèle ne l'a pas donnée)."""


def separer_question(morceaux):
    """Retire le « [[question]] » du début de la réponse et le rend à part, en premier."""
    tampon, fait = "", False
    for m in morceaux:
        if isinstance(m, F.FinPatient):
            if not fait:
                yield QuestionEntendue("?")
                yield tampon
            yield m
            return
        if fait:
            yield m
            continue
        tampon += m
        trouve = re.match(r"\s*\[\[(.*?)\]\]\s*", tampon, re.S)
        debut = tampon.lstrip()
        if trouve:
            fait = True
            yield QuestionEntendue(trouve.group(1).strip())
            if tampon[trouve.end():]:
                yield tampon[trouve.end():]
        elif len(tampon) > 500 or (len(debut) >= 2 and not debut.startswith("[[")):
            fait = True  # le modèle n'a pas suivi la consigne : on transcrira à part
            yield QuestionEntendue("?")
            yield tampon


@app.post("/api/seances/{seance_id}/tour")
def tour(seance_id: str, body: Tour, x_etudiant: Optional[str] = Header(None)):
    return un_tour(seance_id, x_etudiant, body.texte.strip()[:2000], None)


@app.post("/api/seances/{seance_id}/tour-vocal")
async def tour_vocal(seance_id: str, audio: UploadFile = File(...), x_etudiant: Optional[str] = Header(None)):
    """Comme /tour, mais la question arrive en enregistrement (WAV) : le patient l'écoute directement."""
    wav = await audio.read()
    if len(wav) > 8_000_000:
        raise HTTPException(400, "Enregistrement trop long : fais des phrases plus courtes.")
    return await run_in_threadpool(un_tour, seance_id, x_etudiant, "", wav)


def un_tour(seance_id: str, x_etudiant: Optional[str], texte: str, wav: Optional[bytes]):
    d = dossier(x_etudiant)
    chemin = d / "seances" / f"{ident_ok(seance_id)}.json"
    seance = lire(chemin)
    if seance["statut"] != "en_cours":
        raise HTTPException(400, "Séance terminée.")
    scn = lire(d / "scenarios" / f"{seance['scenario_id']}.json")
    n0 = len(seance["transcription"])
    if not texte and not wav:
        raise HTTPException(400, "Question vide.")
    t = int(time.time() - seance["debut"])
    ia = None if DEMO else IA(seance.get("fournisseur", "claude"))
    if wav and ia and not hasattr(ia.api, "transcrire"):
        raise HTTPException(400, f"{nom_f(ia.f)} ne reçoit pas de son : choisis la transcription « Par le navigateur » dans Réglages.")
    # Gemini écoute l'enregistrement et répond dans le même appel ; les autres IA transcrivent d'abord.
    direct = bool(wav) and ia is not None and ia.f == "gemini"

    if type_station(scn) != "patient":
        # Station sans comédien : personne ne répond. On met par écrit ce que l'étudiant vient de dire et on le garde.
        def expose():
            dit = texte
            if wav:
                try:
                    dit = "Je commence par décrire le tracé, puis je donne mon interprétation." if DEMO else ia.api.transcrire(
                        wav, F.FOURNISSEURS[ia.f].get("secours", []) + [ia.modeles["patient"]], contexte=scn.get("titre", ""))
                except Exception as e:  # noqa: BLE001
                    yield SEP + json.dumps({"erreur": ia.erreur(e).detail})
                    return
                dit = (dit or "").strip()
                if not dit:
                    yield SEP + json.dumps({"erreur": PAS_COMPRIS})
                    return
                yield SEP_QUESTION + dit + SEP_QUESTION
            garder_ce_qui_est_arrive(seance, chemin, n0)
            seance["transcription"].append({"role": "etudiant", "texte": dit, "t": t})
            seance["couts"].append({"type": "expose", "usd": 0.0 if DEMO or not wav else None})
            nouveaux = documents_apres_question(seance, scn, dit)
            ecrire(chemin, seance)
            yield SEP + json.dumps({"cout": somme(seance["couts"]), "documents": bool(nouveaux), "sans_reponse": True})

        return StreamingResponse(expose(), media_type="text/plain; charset=utf-8")

    def flux():
        nonlocal texte
        texte_patient, fin = "", F.FinPatient(usd=0.0)
        modele = seance.get("modele_patient", "")
        try:
            if wav and not direct:
                texte = "Bonjour, où avez-vous mal ?" if DEMO else ia.api.transcrire(
                    wav, [ia.modeles["patient"]], f"{scn['titre']} ({scn['specialite']})")
                texte = texte.strip()[:2000]
                if not texte:
                    yield SEP + json.dumps({"erreur": PAS_COMPRIS})
                    return
                yield SEP_QUESTION + texte + SEP_QUESTION
            if DEMO:
                texte_patient = demo_patient(scn, texte, len(seance["transcription"]))
                for mot in texte_patient.split(" "):
                    yield mot + " "
                    time.sleep(0.04)
                fin.contenu = texte_patient
            else:
                essais = ia.essais("patient", seance["modele_patient"])
                for i, modele in enumerate(essais):
                    try:
                        question = texte if not direct else [
                            {"type": "text", "text": CONSIGNE_VOCALE},
                            {"type": "input_audio", "input_audio": {"data": base64.b64encode(wav).decode(), "format": "wav"}}]
                        # Sans réponse au bout de quelques secondes, on passe au modèle suivant (le dernier a plus de temps).
                        delai = {} if ia.f == "claude" else {"delai": (10 if direct else 6) if i < len(essais) - 1 else 40}
                        morceaux = ia.api.patient(PROMPT_PATIENT + fiche_patient(scn) + accord_patient(seance), seance["messages"], question,
                                                  modele, PATIENT_EFFORT, **delai)
                        for morceau in (separer_question(morceaux) if direct else morceaux):
                            if isinstance(morceau, QuestionEntendue):
                                texte = str(morceau)
                                if texte == "?":  # pas de transcription dans la réponse : on la demande à part
                                    texte = ia.api.transcrire(wav, F.FOURNISSEURS[ia.f].get("secours", []) + [modele],
                                                              f"{scn['titre']} ({scn['specialite']})")
                                texte = texte.strip()[:2000]
                                if not texte or texte.upper().rstrip(".") == "RIEN":
                                    yield SEP + json.dumps({"erreur": PAS_COMPRIS})
                                    return
                                yield SEP_QUESTION + texte + SEP_QUESTION
                            elif isinstance(morceau, F.FinPatient):
                                fin = morceau
                                if direct:
                                    fin.contenu = texte_patient  # sans la transcription entre crochets
                            else:
                                texte_patient += morceau
                                yield morceau
                        break
                    except Exception as e:  # noqa: BLE001
                        # Modèle surchargé, muet ou à court de quota avant d'avoir répondu : on passe au secours.
                        if texte_patient or not ia.surcharge(e):
                            raise
                        ia.eviter(modele, e)
                        if i == len(essais) - 1:
                            raise
            if fin.refus:
                yield "[Le patient ne répond pas à cette question : reformule-la.]"
                seance["couts"].append({"type": "tour_refuse", "usd": fin.usd})
                ecrire(chemin, seance)
                yield SEP + json.dumps({"cout": somme(seance["couts"])})
                return
        except Exception as e:  # noqa: BLE001
            yield SEP + json.dumps({"erreur": ia.erreur(e).detail if ia else str(e)})
            return

        garder_ce_qui_est_arrive(seance, chemin, n0)
        seance["messages"] += [{"role": "user", "content": texte}, {"role": "assistant", "content": fin.contenu}]
        seance["transcription"] += [
            {"role": "etudiant", "texte": texte, "t": t},
            {"role": "patient", "texte": texte_patient.strip(), "t": int(time.time() - seance["debut"])},
        ]
        seance["couts"].append({"type": "tour", "usd": fin.usd})
        nouveaux = documents_apres_question(seance, scn, texte)
        ecrire(chemin, seance)
        meta = {"cout": somme(seance["couts"]), "documents": bool(nouveaux)}
        if modele != seance.get("modele_patient"):
            meta["secours"] = modele  # le modèle choisi était surchargé : réponse d'un modèle de secours
        yield SEP + json.dumps(meta)

    return StreamingResponse(flux(), media_type="text/plain; charset=utf-8")


# ---- Conversation en direct (Gemini Live) ---------------------------------
# La page envoie le son du micro en continu et reçoit la voix du patient ; ce serveur fait le relais
# avec Gemini (la clé ne quitte pas l'ordinateur) et note au passage ce qui se dit.
LIVE_URL = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent"
VOIX_LIVE = {"femme": ["Aoede", "Kore", "Leda", "Zephyr"], "homme": ["Charon", "Puck", "Orus", "Fenrir"]}
REGLES_ORAL = """

Particularités de cette consultation : elle se déroule à l'oral, en temps réel, et l'étudiant entend directement ta voix.
- Tu parles toujours en français, avec le ton et les émotions du personnage (inquiet, fatigué, douloureux…).
- N'utilise jamais de crochets ni d'indications écrites : tout ce que tu produis est prononcé. Les règles ci-dessus sur les crochets sont remplacées par ceci : si l'étudiant dit qu'il t'examine ou demande un examen, dis « Résultat de l'examen : » suivi du résultat de la fiche, ou « non précisé dans le scénario » si la fiche n'en parle pas.
- Ne parle pas le premier : attends que l'étudiant s'adresse à toi. Si tu n'as pas compris ce qu'il a dit, demande-lui simplement de répéter.
"""


@app.websocket("/api/seances/{seance_id}/live")
async def seance_live(ws: WebSocket, seance_id: str):
    import websockets  # fourni avec uvicorn

    await ws.accept()

    async def refuser(message: str):
        await ws.send_json({"type": "erreur", "message": message})
        await ws.close()

    try:
        # Premier message de la page : qui parle, et avec quelle voix le patient doit répondre.
        bonjour = json.loads(await asyncio.wait_for(ws.receive_text(), 10))
        etudiant, voix = str(bonjour.get("etudiant", "")), str(bonjour.get("voix", ""))
        try:  # temps de silence avant que le patient réponde (réglable par l'étudiant)
            silence_ms = min(5000, max(300, int(bonjour.get("silence_ms") or 500)))
        except (TypeError, ValueError):
            silence_ms = 500
        d = dossier(etudiant)
        chemin = d / "seances" / f"{ident_ok(seance_id)}.json"
        seance = lire(chemin)
        scn = lire(d / "scenarios" / f"{seance['scenario_id']}.json")
    except WebSocketDisconnect:
        return
    except (HTTPException, OSError, ValueError, KeyError, asyncio.TimeoutError):
        return await refuser("Séance introuvable.")
    cle = reglages()["cles"].get("gemini")
    if DEMO or not cle or seance["statut"] != "en_cours" or type_station(scn) != "patient":
        return await refuser("La conversation en direct n'est pas disponible pour cette séance.")

    systeme = PROMPT_PATIENT + fiche_patient(scn) + accord_patient(seance) + REGLES_ORAL
    if seance["transcription"]:  # reprise après une coupure : le patient doit se souvenir de ce qui a été dit
        systeme += "\nLa consultation a déjà commencé. Voici ce qui s'est dit jusqu'ici, continue à partir de là :\n" + transcription_txt(seance)
    sexe = voix_du_patient(scn)
    nom_voix = voix if voix in VOIX_LIVE[sexe] else VOIX_LIVE[sexe][0]

    g, modele, pourquoi = None, "", ""
    for modele in F.FOURNISSEURS["gemini"]["live"]:
        try:
            g = await websockets.connect(LIVE_URL, additional_headers={"x-goog-api-key": cle}, max_size=None, open_timeout=8)
            await g.send(json.dumps({"setup": {
                "model": "models/" + modele,
                "generationConfig": {"responseModalities": ["AUDIO"], "speechConfig": {
                    "languageCode": "fr-FR", "voiceConfig": {"prebuiltVoiceConfig": {"voiceName": nom_voix}}}},
                "systemInstruction": {"parts": [{"text": systeme}]},
                "inputAudioTranscription": {}, "outputAudioTranscription": {},
                # Le patient répond après ce temps de silence (une demi-seconde si l'étudiant n'a rien réglé).
                "realtimeInputConfig": {"automaticActivityDetection": {"silenceDurationMs": silence_ms, "prefixPaddingMs": 200}},
            }}))
            if "setupComplete" in json.loads(await asyncio.wait_for(g.recv(), 8)):
                break
            await g.close()
            g = None
        except Exception as e:  # noqa: BLE001  (modèle refusé, quota, réseau… : on essaie le suivant)
            pourquoi = str(e)[:200]
            if g is not None:
                await g.close()
            g = None
    if g is None:
        if "quota" in pourquoi.lower():
            return await refuser("Quota gratuit de Gemini Live épuisé pour le moment : la séance continue en mode classique.")
        return await refuser("Gemini Live ne répond pas : la séance continue en mode classique.")
    await ws.send_json({"type": "pret", "modele": modele, "voix": nom_voix})

    tour = {"q": "", "r": "", "t": None}

    def noter_tour():
        """Range dans la séance la question et la réponse en cours (pour la correction et le carnet)."""
        q, r = tour["q"].strip(), tour["r"].strip()
        if not q and not r:
            return
        actuelle = lire(chemin)  # la séance a pu être terminée entre-temps
        if actuelle["statut"] != "en_cours":
            return
        maintenant = int(time.time() - actuelle["debut"])
        if q:
            actuelle["transcription"].append({"role": "etudiant", "texte": q, "t": tour["t"] if tour["t"] is not None else maintenant})
        if r:
            actuelle["transcription"].append({"role": "patient", "texte": r, "t": maintenant})
        actuelle["messages"] += [{"role": "user", "content": q or "(inaudible)"}, {"role": "assistant", "content": r or "…"}]
        actuelle["couts"].append({"type": "tour_live", "usd": None})  # Google ne donne pas le prix d'un tour en direct
        actuelle["live"] = modele
        documents_apres_question(actuelle, scn, q)
        ecrire(chemin, actuelle)
        tour.update(q="", r="", t=None)

    def debut_question():
        if tour["r"]:           # une nouvelle question commence alors qu'une réponse était en cours
            noter_tour()
        if tour["t"] is None:
            tour["t"] = int(time.time() - seance["debut"])

    async def page_vers_gemini():
        while True:
            m = await ws.receive()
            if m["type"] == "websocket.disconnect":
                return
            if m.get("bytes"):  # son du micro : PCM 16 bits, 16 kHz, mono
                await g.send(json.dumps({"realtimeInput": {"audio": {
                    "data": base64.b64encode(m["bytes"]).decode(), "mimeType": "audio/pcm;rate=16000"}}}))
            elif m.get("text"):
                j = json.loads(m["text"])
                if j.get("type") == "texte" and str(j.get("texte", "")).strip():  # question tapée au clavier
                    texte = str(j["texte"]).strip()[:2000]
                    debut_question()
                    tour["q"] = texte
                    await ws.send_json({"type": "etudiant", "texte": texte})
                    await g.send(json.dumps({"clientContent": {
                        "turns": [{"role": "user", "parts": [{"text": texte}]}], "turnComplete": True}}))

    async def gemini_vers_page():
        async for brut in g:
            sc = json.loads(brut).get("serverContent") or {}
            if "inputTranscription" in sc and sc["inputTranscription"].get("text"):
                debut_question()
                tour["q"] += sc["inputTranscription"]["text"]
                await ws.send_json({"type": "etudiant", "texte": tour["q"].strip()})
            for partie in (sc.get("modelTurn") or {}).get("parts", []):
                if "inlineData" in partie:  # voix du patient : PCM 16 bits, 24 kHz, mono
                    await ws.send_bytes(base64.b64decode(partie["inlineData"]["data"]))
            if "outputTranscription" in sc and sc["outputTranscription"].get("text"):
                tour["r"] += sc["outputTranscription"]["text"]
                await ws.send_json({"type": "patient", "texte": tour["r"].strip()})
            if sc.get("interrupted"):  # l'étudiant a coupé la parole au patient
                await ws.send_json({"type": "interrompu"})
            if sc.get("turnComplete"):
                await run_in_threadpool(noter_tour)
                await ws.send_json({"type": "tour"})

    taches = [asyncio.create_task(page_vers_gemini()), asyncio.create_task(gemini_vers_page())]
    try:
        finies, _ = await asyncio.wait(taches, return_when=asyncio.FIRST_COMPLETED)
        if taches[1] in finies:  # Gemini a fermé (durée maximale d'une session, coupure réseau…)
            try:
                await ws.send_json({"type": "ferme"})
            except Exception:  # noqa: BLE001
                pass
    finally:
        for t in taches:
            t.cancel()
        await asyncio.gather(*taches, return_exceptions=True)
        noter_tour()
        try:
            await g.close()
        except Exception:  # noqa: BLE001
            pass
        try:
            await ws.close()
        except Exception:  # noqa: BLE001
            pass


@app.post("/api/seances/{seance_id}/terminer")
def terminer(seance_id: str, body: Fin, x_etudiant: Optional[str] = Header(None)):
    d = dossier(x_etudiant)
    chemin = d / "seances" / f"{ident_ok(seance_id)}.json"
    seance = lire(chemin)
    if seance["correction"]:
        return seance
    scn = lire(d / "scenarios" / f"{seance['scenario_id']}.json")
    fin = time.time()
    duree = int(fin - seance["debut"])
    conclusion = body.conclusion.strip()[:3000]

    if DEMO:
        corr = Correction(
            note=7, note_max=12,
            items=[ItemCorrige(critere=i["critere"], points_obtenus=i["points"] / 2, points_max=i["points"],
                               justification="Exemple de justification (mode démo).") for i in scn["grille"]],
            diagnostic_evoque_par_etudiant=conclusion or "aucun",
            diagnostic_correct="coronar" in conclusion.lower() or "infarctus" in conclusion.lower(),
            points_forts=["Bonne présentation (démo)"], points_a_ameliorer=["Rechercher les facteurs de risque (démo)"],
            questions_oubliees=["Antécédents familiaux (démo)"], communication="Exemple (mode démo).",
            notions_a_reviser=["Syndrome coronarien aigu : critères ECG (démo)"],
            synthese="Ceci est une correction factice du mode démo.",
        ).model_dump()
        usd, f = 0.0, "demo"
    else:
        contenu = (
            PROMPT_CORRECTION + CORRECTION_SANS_PATIENT.get(type_station(scn), "") + accord_correction(seance)
            + "\n\nSCÉNARIO :\n" + json.dumps({k: v for k, v in scn.items() if k not in ("id", "cree_le", "fichiers", "cout_import_usd", "fournisseur_import")},
                                              ensure_ascii=False, indent=1)
            + f"\n\nDURÉE DE LA SÉANCE : {duree // 60} min {duree % 60:02d} s (prévue : {scn['duree_minutes']} min)"
            + "\n\nTRANSCRIPTION :\n" + transcription_txt(seance)
            + "\n\nCONCLUSION ÉCRITE PAR L'ÉTUDIANT EN FIN DE SÉANCE :\n" + (conclusion or "(aucune)")
        )
        ia = IA()
        try:
            (corr, usd), modele = ia.avec_secours("correction", lambda m: ia.api.extraire(
                [], contenu, Correction, m, CORRECTION_EFFORT))
            seance["correction_modele"] = modele
        except Exception as e:  # noqa: BLE001
            raise ia.erreur(e)
        f = ia.f

    seance["fin"] = fin
    seance["correction"] = corr
    seance["correction_par"] = f
    seance["conclusion"] = conclusion
    seance["statut"] = "terminee"
    seance["couts"].append({"type": "correction", "usd": usd})
    ecrire(chemin, seance)
    return seance


@app.get("/api/seances/{seance_id}")
def voir_seance(seance_id: str, x_etudiant: Optional[str] = Header(None)):
    s = lire(dossier(x_etudiant) / "seances" / f"{ident_ok(seance_id)}.json")
    s.pop("messages", None)
    return s


@app.delete("/api/seances/{seance_id}")
def supprimer_seance(seance_id: str, x_etudiant: Optional[str] = Header(None)):
    """Retire une séance de l'historique (un essai raté, un test du micro…)."""
    p = dossier(x_etudiant) / "seances" / f"{ident_ok(seance_id)}.json"
    if p.exists():
        p.unlink()
    return {"ok": True}


# ---- Carnet de révision --------------------------------------------------
def seances_terminees(d: Path) -> list:
    out = [lire(p) for p in (d / "seances").glob("*.json")]
    return sorted([s for s in out if s["statut"] == "terminee"], key=lambda s: s["debut"])


@app.get("/api/carnet")
def carnet(x_etudiant: Optional[str] = Header(None)):
    d = dossier(x_etudiant)
    seances = seances_terminees(d)
    scns = tous_scenarios(d)
    rangement = {s["id"]: s.get("dossier", "") for s in scns}
    matieres = {s["id"]: matiere_de(s, []) for s in scns}
    toutes = [lire(p) for p in (d / "seances").glob("*.json")]
    synth = lire(d / "synthese.json") if (d / "synthese.json").exists() else None
    couts = ([c for s in toutes for c in s["couts"]]
             + [{"usd": s.get("cout_import_usd", 0)} for s in scns]
             + ([{"usd": synth.get("cout_usd")}] if synth else []))
    return {
        "seances": [{
            "id": s["id"], "titre": s["titre"], "date": s["debut"],
            "dossier": rangement.get(s["scenario_id"], ""), "hasard": s.get("hasard", False),
            "scenario_id": s["scenario_id"], "scenario_existe": s["scenario_id"] in rangement,
            "matiere": matieres.get(s["scenario_id"], ""), "en_direct": bool(s.get("live")),
            "questions_oubliees": s["correction"].get("questions_oubliees", []),
            "points_a_ameliorer": s["correction"].get("points_a_ameliorer", []),
            "duree_s": int((s["fin"] or s["debut"]) - s["debut"]),
            "note": s["correction"]["note"], "note_max": s["correction"]["note_max"],
            "diagnostic_correct": s["correction"]["diagnostic_correct"],
            "notions_a_reviser": s["correction"]["notions_a_reviser"],
            "ia": nom_f(s["fournisseur"]) if s.get("fournisseur") in F.FOURNISSEURS else "",
        } for s in reversed(seances)],
        "cout": somme(couts),
        "synthese": synth,
    }


@app.post("/api/carnet/synthese")
def faire_synthese(x_etudiant: Optional[str] = Header(None)):
    d = dossier(x_etudiant)
    seances = seances_terminees(d)
    if not seances:
        raise HTTPException(400, "Fais au moins une séance avant de demander une synthèse.")
    historique = [{
        "date": time.strftime("%d/%m/%Y", time.localtime(s["debut"])), "station": s["titre"],
        "note": f"{s['correction']['note']}/{s['correction']['note_max']}",
        "diagnostic_correct": s["correction"]["diagnostic_correct"],
        "points_a_ameliorer": s["correction"]["points_a_ameliorer"],
        "questions_oubliees": s["correction"]["questions_oubliees"],
        "notions_a_reviser": s["correction"]["notions_a_reviser"],
    } for s in seances]
    if DEMO:
        texte, usd = "Synthèse factice (mode démo) : tu progresses, pense aux facteurs de risque.", 0.0
    else:
        ia = IA()
        try:
            (texte, usd), _ = ia.avec_secours("correction", lambda m: ia.api.texte(
                PROMPT_CARNET + "\n\n" + json.dumps(historique, ensure_ascii=False, indent=1), m))
        except Exception as e:  # noqa: BLE001
            raise ia.erreur(e)
    synth = {"texte": texte, "date": time.time(), "cout_usd": usd}
    ecrire(d / "synthese.json", synth)
    return synth


class FichiersAJour(StaticFiles):
    """Les fichiers de la page, que le navigateur revérifie à chaque ouverture (voir accueil())."""

    def file_response(self, *args, **kwargs):
        reponse = super().file_response(*args, **kwargs)
        reponse.headers["Cache-Control"] = "no-cache"
        return reponse


app.mount("/static", FichiersAJour(directory=ROOT / "static"), name="static")
