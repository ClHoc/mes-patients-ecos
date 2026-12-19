"""
Les fournisseurs d'IA possibles : Claude (Anthropic), OpenAI, Gemini (Google), Mistral.

OpenAI, Gemini et Mistral acceptent le même format d'API (« compatible OpenAI ») :
un seul code les gère, avec l'adresse propre à chacun.

Chaque fournisseur sait :
  - extraire()        lire des fichiers et renvoyer un objet structuré (fiche, correction)
  - patient()         faire parler le patient en flux (texte au fur et à mesure)
  - texte()           produire un texte libre (synthèse du carnet)
  - tester()          vérifier la clé
  - lister_modeles()  donner les modèles disponibles avec cette clé
"""
import base64
import json
import re
from dataclasses import dataclass, field
from typing import Iterator, List, Optional, Type

import anthropic
import openai
from pydantic import BaseModel, ValidationError


class ErreurIA(Exception):
    """Erreur à montrer telle quelle à l'étudiant (avec un code HTTP)."""

    def __init__(self, code: int, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


# --------------------------------------------------------------------------
# Catalogue
# --------------------------------------------------------------------------
FOURNISSEURS = {
    "claude": {
        "nom": "Claude (Anthropic)",
        "console": "https://platform.claude.com",
        "prefixe": "sk-ant-",
        "etapes": [
            "Va sur platform.claude.com et crée un compte (ce n'est pas le même que claude.ai).",
            "Dans Billing, ajoute un peu de crédit (5 $ suffisent pour commencer). Tu peux fixer une limite de dépense.",
            "Dans API Keys, clique sur Create Key, copie la clé (elle commence par sk-ant-) et colle-la ici.",
        ],
        "note": "",
    },
    "openai": {
        "nom": "ChatGPT (OpenAI)",
        "console": "https://platform.openai.com/api-keys",
        "base_url": None,
        "prefixe": "sk-",
        "etapes": [
            "Va sur platform.openai.com et connecte-toi (l'abonnement ChatGPT Plus ne suffit pas : l'API est payée à part).",
            "Dans Billing, ajoute du crédit. Tu peux fixer une limite de dépense.",
            "Dans API keys, clique sur Create new secret key, copie la clé et colle-la ici.",
        ],
        "note": "",
    },
    "gemini": {
        "nom": "Gemini (Google)",
        "console": "https://aistudio.google.com/apikey",
        "base_url": "https://generativelanguage.googleapis.com/v1beta/openai/",
        "prefixe": "",
        "etapes": [
            "Va sur aistudio.google.com avec ton compte Google.",
            "Clique sur Get API key, puis Create API key, copie la clé et colle-la ici.",
        ],
        # Alias stables, très disponibles : utilisés automatiquement si le modèle choisi est surchargé (503).
        # Chaque modèle a son propre quota chez Google : plusieurs secours valent mieux qu'un.
        "secours": ["gemini-flash-latest", "gemini-flash-lite-latest", "gemini-3.5-flash-lite", "gemini-2.5-flash-lite"],
        # Conversation orale en temps réel (API Live), du plus récent au plus ancien.
        "live": ["gemini-4-live", "gemini-3.8-live", "gemini-3.1-flash-live-preview", "gemini-2.5-flash-native-audio-latest"],
        "note": "Google propose en général une offre gratuite limitée (nombre de requêtes par jour). "
                "Les modèles les plus récents ou en préversion sont souvent surchargés (erreur 503) : "
                "« gemini-flash-latest » est le choix le plus fiable. "
                "Sur l'offre gratuite, Google peut utiliser les échanges pour améliorer ses produits : "
                "n'y mets jamais de données de vrais patients.",
    },
    "mistral": {
        "nom": "Mistral (France)",
        "console": "https://console.mistral.ai/api-keys",
        "base_url": "https://api.mistral.ai/v1",
        "prefixe": "",
        "etapes": [
            "Va sur console.mistral.ai et crée un compte.",
            "Choisis une offre (une offre d'essai gratuite peut exister, avec des limites).",
            "Dans API Keys, crée une clé, copie-la et colle-la ici.",
        ],
        "note": "Entreprise française. Sur une offre gratuite, les échanges peuvent servir à améliorer leurs modèles.",
    },
}

# Prix connus (dollars par million de tokens : entrée, sortie, lecture du cache).
# Pour les autres fournisseurs, les prix changent souvent : le coût n'est pas calculé.
MODELES_CLAUDE = {
    "claude-haiku-5-5": {"nom": "Haiku 5.5 (économique, rapide)", "prix": (0.10, 0.50, 0.01)},
    "claude-sonnet-5-5": {"nom": "Sonnet 5.5 (intermédiaire)", "prix": (2.00, 10.00, 0.10)},
    "claude-opus-5-5": {"nom": "Opus 5.5 (le plus fin, plus cher)", "prix": (4.00, 20.00, 0.20)},
}
# Modèles de secours des autres fournisseurs (Gemini : voir FOURNISSEURS ci-dessus).
FOURNISSEURS["mistral"]["secours"] = ["mistral-small-latest", "mistral-medium-latest"]

DEFAUTS_MODELES = {
    "claude": {"patient": "claude-haiku-5-5", "correction": "claude-sonnet-5-5"},
    # Alias stables de Mistral ; pour OpenAI et Gemini, choisis dans la liste à jour.
    "mistral": {"patient": "mistral-small-latest", "correction": "mistral-large-latest"},
    "openai": {"patient": "", "correction": ""},
    "gemini": {"patient": "", "correction": ""},
}


# --------------------------------------------------------------------------
# Pièces jointes (scénarios) dans un format neutre
# --------------------------------------------------------------------------
@dataclass
class Piece:
    type: str              # "pdf", "image" ou "texte"
    donnees: bytes = b""
    media_type: str = ""
    texte: str = ""
    nom: str = ""


@dataclass
class FinPatient:
    contenu: object = None      # ce qu'on renverra aux tours suivants
    usd: Optional[float] = None  # None = coût non calculé
    refus: bool = False


def rects_images(page) -> list:
    """Zones des vraies images d'une page de PDF (on ignore les logos et les filets)."""
    import pymupdf
    larg, haut = page.rect.width, page.rect.height
    rects = [pymupdf.Rect(i["bbox"]) & page.rect for i in page.get_image_info()]
    return [r for r in rects if r.width > 0.18 * larg and r.height > 0.06 * haut]


def nb_images(page) -> int:
    return len(rects_images(page))


def _b64(b: bytes) -> str:
    return base64.standard_b64encode(b).decode()


def _json_depuis_texte(t: str) -> str:
    """Récupère l'objet JSON d'une réponse, même entouré de texte ou de ```."""
    debut, fin = t.find("{"), t.rfind("}")
    return t[debut:fin + 1] if debut >= 0 and fin > debut else t


# --------------------------------------------------------------------------
# Claude
# --------------------------------------------------------------------------
class Claude:
    AVEC_REPLI = {"claude-sonnet-5-5", "claude-opus-5-5"}

    def __init__(self, cle: str):
        self.c = anthropic.Anthropic(api_key=cle, max_retries=4)  # réessaie seul si le service est surchargé

    @staticmethod
    def cout(usage, modele: str) -> float:
        m = MODELES_CLAUDE.get(modele) or next(
            (v for k, v in MODELES_CLAUDE.items() if modele and modele.startswith(k)), MODELES_CLAUDE["claude-opus-5-5"])
        p = m["prix"]
        g = lambda k: getattr(usage, k, 0) or 0  # noqa: E731
        return (g("input_tokens") * p[0] + g("cache_creation_input_tokens") * p[0] * 1.25
                + g("cache_read_input_tokens") * p[2] + g("output_tokens") * p[1]) / 1_000_000

    @staticmethod
    def _bloc(p: Piece) -> dict:
        if p.type == "pdf":
            return {"type": "document", "source": {"type": "base64", "media_type": "application/pdf", "data": _b64(p.donnees)}}
        if p.type == "image":
            return {"type": "image", "source": {"type": "base64", "media_type": p.media_type, "data": _b64(p.donnees)}}
        return {"type": "text", "text": p.texte}

    def extraire(self, pieces: List[Piece], consigne: str, schema: Type[BaseModel], modele: str, effort: str):
        rep = self.c.messages.parse(
            model=modele,
            max_tokens=16000,
            output_config={"effort": effort},
            messages=[{"role": "user", "content": [b for no, p in enumerate(pieces, 1) for b in (
                {"type": "text", "text": f"Document n°{no} ({p.nom or p.type}) :"}, self._bloc(p))] + [{"type": "text", "text": consigne}]}],
            output_format=schema,
        )
        if rep.stop_reason == "refusal" or rep.parsed_output is None:
            raise ErreurIA(422, "L'IA n'a pas pu traiter cette demande. Réessaie ou change de format.")
        return rep.parsed_output.model_dump(), self.cout(rep.usage, rep.model)

    def patient(self, systeme: str, historique: list, question: str, modele: str, effort: str) -> Iterator:
        params = dict(
            model=modele, max_tokens=4000, system=systeme,
            messages=historique + [{"role": "user", "content": question}],
            output_config={"effort": effort}, cache_control={"type": "ephemeral"},
        )
        if modele in self.AVEC_REPLI:
            flux = self.c.beta.messages.stream(**params, betas=["server-side-fallback-2026-07-01"], fallbacks="default")
        else:
            flux = self.c.messages.stream(**params)
        with flux as stream:
            for morceau in stream.text_stream:
                yield morceau
            final = stream.get_final_message()
        # Le contenu complet (blocs de réflexion compris) est renvoyé tel quel aux tours suivants.
        yield FinPatient(contenu=final.to_dict()["content"], usd=self.cout(final.usage, final.model),
                         refus=final.stop_reason == "refusal")

    def texte(self, consigne: str, modele: str):
        rep = self.c.messages.create(model=modele, max_tokens=8000, output_config={"effort": "medium"},
                                     messages=[{"role": "user", "content": consigne}])
        if rep.stop_reason == "refusal":
            raise ErreurIA(422, "L'IA n'a pas pu produire ce texte.")
        return "".join(b.text for b in rep.content if b.type == "text"), self.cout(rep.usage, rep.model)

    def tester(self):
        self.c.messages.create(model="claude-haiku-5-5", max_tokens=200, output_config={"effort": "low"},
                               messages=[{"role": "user", "content": "Réponds juste : OK"}])

    def lister_modeles(self):
        return [{"id": k, "nom": v["nom"]} for k, v in MODELES_CLAUDE.items()]


# --------------------------------------------------------------------------
# OpenAI, Gemini, Mistral (API compatible OpenAI)
# --------------------------------------------------------------------------
EXCLUS = ("audio", "realtime", "tts", "transcribe", "image", "embed", "moderation", "search", "instruct",
          "dall-e", "whisper", "davinci", "babbage", "live", "ocr", "aqa", "veo", "imagen", "learnlm")


class CompatibleOpenAI:
    def __init__(self, fournisseur: str, cle: str):
        self.f = fournisseur
        self.c = openai.OpenAI(api_key=cle, base_url=FOURNISSEURS[fournisseur]["base_url"], max_retries=4)

    # -- appels avec options facultatives : si le modèle refuse une option, on réessaie sans,
    #    et on s'en souvient pour ne plus l'envoyer à ce modèle.
    _refusees: dict = {}

    _efforts: dict = {}  # (fournisseur, modèle) -> niveau de réflexion le plus bas accepté

    def _appel(self, nouvelles_tentatives: Optional[int] = None, delai: Optional[float] = None,
               efforts: Optional[List[str]] = None, **kw):
        """efforts : niveaux de réflexion à essayer dans l'ordre (le premier accepté est retenu pour ce modèle)."""
        client = self.c
        if nouvelles_tentatives is not None or delai is not None:
            client = self.c.with_options(**({"max_retries": nouvelles_tentatives} if nouvelles_tentatives is not None else {}),
                                         **({"timeout": delai} if delai is not None else {}))
        if efforts:
            cle = (self.f, kw.get("model"))
            connus = [CompatibleOpenAI._efforts[cle]] if cle in CompatibleOpenAI._efforts else efforts
            for i, effort in enumerate(connus):
                try:
                    rep = client.chat.completions.create(**kw, **({"reasoning_effort": effort} if effort else {}))
                    CompatibleOpenAI._efforts[cle] = effort
                    return rep
                except openai.BadRequestError:
                    if i == len(connus) - 1:
                        raise
        options = ["reasoning_effort", "response_format", "stream_options"]
        cle_cache = (self.f, kw.get("model"))
        refusees = CompatibleOpenAI._refusees.setdefault(cle_cache, set())
        for o in refusees:
            kw.pop(o, None)
        while True:
            try:
                return client.chat.completions.create(**kw)
            except openai.BadRequestError as e:
                msg = str(e).lower()
                retiree = next((o for o in options if o in kw and (o in msg or o.split("_")[0] in msg)), None)
                if retiree is None:
                    retiree = next((o for o in options if o in kw), None) if "unsupported" in msg or "not supported" in msg else None
                if retiree is None:
                    raise
                kw.pop(retiree)
                refusees.add(retiree)

    def _effort(self, effort: str) -> dict:
        # Modèles « qui réfléchissent » d'OpenAI et Gemini : effort bas pour répondre vite.
        if self.f in ("openai", "gemini"):
            return {"reasoning_effort": {"low": "low", "medium": "medium"}.get(effort, "high")}
        return {}

    def _image(self, media_type: str, donnees: bytes) -> dict:
        url = f"data:{media_type};base64,{_b64(donnees)}"
        if self.f == "mistral":
            return {"type": "image_url", "image_url": url}
        return {"type": "image_url", "image_url": {"url": url}}

    def _parties(self, pieces: List[Piece]) -> list:
        parties = []
        for no, p in enumerate(pieces, 1):
            parties.append({"type": "text", "text": f"Document n°{no} ({p.nom or p.type}) :"})
            if p.type == "texte":
                parties.append({"type": "text", "text": p.texte})
            elif p.type == "image":
                parties.append(self._image(p.media_type, p.donnees))
            elif p.type == "pdf":
                import pymupdf
                doc = pymupdf.open(stream=p.donnees, filetype="pdf")
                # Le texte seul ne montre pas les images : on signale les pages qui en contiennent.
                texte = "\n".join(
                    f"--- page {i} ---" + (f" [cette page contient {n} image(s)]" if (n := nb_images(page)) else "") + "\n" + page.get_text()
                    for i, page in enumerate(doc, 1))
                if len("".join(page.get_text() for page in doc).strip()) > 200:
                    parties.append({"type": "text", "text": f"Contenu du PDF {p.nom} :\n{texte}"})
                else:  # PDF scanné : on envoie les pages comme images
                    for page in list(doc)[:10]:
                        parties.append(self._image("image/png", page.get_pixmap(dpi=130).tobytes("png")))
        return parties

    def extraire(self, pieces: List[Piece], consigne: str, schema: Type[BaseModel], modele: str, effort: str):
        format_json = (
            "\n\nRéponds UNIQUEMENT avec un objet JSON valide (sans texte autour) conforme à ce schéma JSON :\n"
            + json.dumps(schema.model_json_schema(), ensure_ascii=False)
        )
        messages = [{"role": "user", "content": self._parties(pieces) + [{"type": "text", "text": consigne + format_json}]}]
        for essai in range(2):
            rep = self._appel(model=modele, messages=messages, response_format={"type": "json_object"}, **self._effort(effort))
            brut = rep.choices[0].message.content or ""
            if rep.choices[0].finish_reason == "content_filter":
                raise ErreurIA(422, "L'IA a refusé de traiter ce contenu.")
            try:
                return schema.model_validate_json(_json_depuis_texte(brut)).model_dump(), None
            except ValidationError as e:
                if essai == 1:
                    raise ErreurIA(502, "L'IA a renvoyé une réponse mal formée. Réessaie, ou choisis un modèle plus puissant.")
                messages += [{"role": "assistant", "content": brut},
                             {"role": "user", "content": f"Ce JSON n'est pas conforme au schéma ({e.errors()[:3]}). Renvoie l'objet JSON complet et corrigé, sans texte autour."}]

    def patient(self, systeme: str, historique: list, question, modele: str, effort: str,
                delai: Optional[float] = None) -> Iterator:
        """question : texte, ou liste de parties (texte + enregistrement). delai : secondes d'attente
        maximum sans rien recevoir (ensuite on passe au modèle de secours)."""
        kw = dict(model=modele, stream=True,
                  messages=[{"role": "system", "content": systeme}] + historique + [{"role": "user", "content": question}])
        # Le patient répond en une phrase : pas besoin de réflexion, elle ne fait qu'ajouter des secondes d'attente.
        # « none » ou « minimal » selon ce que le modèle accepte, « low » sinon.
        if self.f == "gemini":
            efforts = ["none", "minimal", "low", ""]
        else:
            efforts = None
            kw.update(self._effort(effort))
        if self.f == "openai":
            kw["stream_options"] = {"include_usage": True}
        texte, refus = "", False
        # Pendant l'oral, on n'insiste pas : si le modèle est surchargé ou muet, on passe tout de suite au secours.
        for morceau in self._appel(nouvelles_tentatives=0, delai=delai, efforts=efforts, **kw):
            for choix in morceau.choices or []:
                if choix.delta and choix.delta.content:
                    texte += choix.delta.content
                    yield choix.delta.content
                if choix.finish_reason == "content_filter":
                    refus = True
        yield FinPatient(contenu=texte, usd=None, refus=refus)

    def texte(self, consigne: str, modele: str):
        rep = self._appel(model=modele, messages=[{"role": "user", "content": consigne}], **self._effort("medium"))
        return rep.choices[0].message.content or "", None

    # -- transcription de la voix de l'étudiant (fichier WAV) --
    MODELES_TRANSCRIPTION = {
        "openai": ["gpt-4o-mini-transcribe", "whisper-1"],
        "mistral": ["voxtral-mini-latest"],
    }
    CONSIGNE_TRANSCRIPTION = (
        "Transcris mot pour mot, en français, ce que dit la personne dans cet enregistrement (un étudiant en médecine "
        "qui interroge un patient). Réponds uniquement par la transcription, sans guillemets ni commentaire. "
        "Garde les mots tels qu'ils sont dits, sans les reformuler ; si un mot est peu audible, choisis le terme "
        "médical le plus plausible dans ce contexte. "
        "S'il n'y a aucune parole compréhensible, réponds par le seul mot : RIEN")

    def transcrire(self, wav: bytes, modeles_chat: List[str], contexte: str = "") -> str:
        """Texte prononcé dans un enregistrement WAV. modeles_chat : modèles à essayer (Gemini).
        contexte : sujet de la consultation, pour mieux reconnaître le vocabulaire."""
        sujet = f"Consultation médicale en français. Sujet : {contexte}." if contexte else "Consultation médicale en français."
        client = self.c.with_options(max_retries=1, timeout=30)
        if self.f == "gemini":  # le plus rapide d'abord
            modeles_chat = sorted(modeles_chat, key=lambda m: "lite" not in m)
        if self.f in self.MODELES_TRANSCRIPTION:
            derniere = None
            for modele in self.MODELES_TRANSCRIPTION[self.f]:
                try:
                    rep = client.audio.transcriptions.create(model=modele, file=("question.wav", wav, "audio/wav"),
                                                             language="fr", **({"prompt": sujet} if self.f == "openai" else {}))
                    return (rep.text or "").strip()
                except (openai.NotFoundError, openai.BadRequestError, openai.PermissionDeniedError) as e:
                    derniere = e
            raise derniere
        # Gemini : l'enregistrement est joint à un message.
        audio = {"type": "input_audio", "input_audio": {"data": base64.b64encode(wav).decode(), "format": "wav"}}
        derniere = None
        for modele in modeles_chat:
            try:
                rep = self._appel(nouvelles_tentatives=1, model=modele, reasoning_effort="low", messages=[
                    {"role": "user", "content": [{"type": "text", "text": self.CONSIGNE_TRANSCRIPTION + "\n" + sujet}, audio]}])
                texte = (rep.choices[0].message.content or "").strip().strip("«»\" ").strip()
                return "" if texte.upper().rstrip(".") == "RIEN" else texte
            except (openai.APIStatusError, openai.APIConnectionError) as e:
                derniere = e
        raise derniere

    def tester(self):
        self.c.models.list()

    def lister_modeles(self):
        ids = []
        for m in self.c.models.list():
            i = m.id.removeprefix("models/")
            bas = i.lower()
            if any(x in bas for x in EXCLUS):
                continue
            if self.f == "openai" and not re.match(r"^(gpt-|o\d|chatgpt)", bas):
                continue
            if self.f == "gemini" and "gemini" not in bas:
                continue
            ids.append(i)
        return [{"id": i, "nom": i} for i in sorted(set(ids))]

    @staticmethod
    def suggestion(ids: List[str], role: str) -> str:
        """Choisit un modèle raisonnable dans la liste (économique pour le patient)."""
        prefs = (["nano", "flash-lite", "mini", "small", "flash"] if role == "patient"
                 else ["mini", "flash", "large", "medium", "small"])
        stables = [i for i in ids if not re.search(r"\d{4}-?\d{2}-?\d{2}|preview|exp|banana|image|omni", i)] or ids
        # Les alias « …-latest » (Gemini, Mistral) suivent la dernière version stable : à privilégier.
        alias = [i for i in stables if i.endswith("-latest")]
        if alias:
            stables = alias
        for mot in prefs:
            choix = [i for i in stables if mot in i.lower() and not (mot == "flash" and "lite" in i.lower())]
            if choix:
                return sorted(choix)[-1]  # en général la version la plus récente
        return stables[0] if stables else ""


def creer(fournisseur: str, cle: str):
    if fournisseur == "claude":
        return Claude(cle)
    return CompatibleOpenAI(fournisseur, cle)


def traduire_erreur(e: Exception, nom_fournisseur: str) -> ErreurIA:
    """Transforme les erreurs des différentes API en message clair."""
    if isinstance(e, ErreurIA):
        return e
    auth = (anthropic.AuthenticationError, openai.AuthenticationError)
    interdit = (anthropic.PermissionDeniedError, openai.PermissionDeniedError)
    limite = (anthropic.RateLimitError, openai.RateLimitError)
    introuvable = (anthropic.NotFoundError, openai.NotFoundError)
    statut = (anthropic.APIStatusError, openai.APIStatusError)
    connexion = (anthropic.APIConnectionError, openai.APIConnectionError)
    msg = str(getattr(e, "message", e))
    if isinstance(e, auth) or (isinstance(e, statut) and "api key" in msg.lower()):
        return ErreurIA(401, f"Clé {nom_fournisseur} refusée : vérifie-la dans Réglages.")
    if isinstance(e, interdit):
        return ErreurIA(403, f"Ta clé {nom_fournisseur} n'a pas accès à ce modèle.")
    if isinstance(e, introuvable):
        return ErreurIA(404, f"Modèle introuvable chez {nom_fournisseur} : choisis-en un autre dans Réglages.")
    if isinstance(e, (anthropic.APITimeoutError, openai.APITimeoutError)):
        return ErreurIA(503, f"{nom_fournisseur} ne répond pas (délai dépassé). Réessaie dans un instant.")
    if isinstance(e, limite) and "free_tier" in msg.lower():
        # Offre gratuite de Google : un petit quota par modèle. Un autre modèle peut encore répondre.
        return ErreurIA(429, f"Quota gratuit de {nom_fournisseur} épuisé pour ce modèle. Attends un peu, choisis un autre "
                             "modèle dans Réglages (par exemple « flash-lite »), ou active la facturation sur "
                             "aistudio.google.com : une station coûte alors quelques centimes et n'est plus limitée.")
    if isinstance(e, limite):
        if "quota" in msg.lower() or "credit" in msg.lower() or "billing" in msg.lower():
            return ErreurIA(402, f"Crédit ou quota épuisé sur ton compte {nom_fournisseur}.")
        return ErreurIA(429, f"Trop de requêtes vers {nom_fournisseur} : attends un instant et réessaie.")
    if isinstance(e, statut):
        if "credit" in msg.lower() or "quota" in msg.lower() or "billing" in msg.lower():
            return ErreurIA(402, f"Crédit ou quota épuisé sur ton compte {nom_fournisseur}.")
        code = getattr(e, "status_code", 0)
        if code in (500, 502, 503, 504, 529) or "overloaded" in msg.lower() or "unavailable" in msg.lower():
            return ErreurIA(503, f"{nom_fournisseur} est surchargé en ce moment (erreur {code or 503}) : le problème vient "
                                 "de ses serveurs, pas de ta clé. Réessaie dans une minute ou deux. Si cela continue, "
                                 "choisis un modèle plus léger dans Réglages (par exemple « flash » chez Gemini).")
        return ErreurIA(502, f"Erreur de {nom_fournisseur} : {msg[:300]}")
    if isinstance(e, connexion):
        return ErreurIA(502, f"Impossible de joindre {nom_fournisseur} (connexion Internet ?).")
    return ErreurIA(500, f"Erreur : {e}")
