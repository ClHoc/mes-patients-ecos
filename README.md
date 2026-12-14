# Mes Patients ECOS

Entraînement aux ECOS avec un patient joué par l'IA.

Une IA joue le patient standardisé à partir du scénario que tu déposes (PDF, Word, photos ou texte). Tu l'interroges à voix haute. À la fin, l'IA corrige la séance selon la grille, et ton carnet de révision garde l'historique.

Tout tourne **sur ton PC**, dans ton navigateur. Tes scénarios, ton historique et ta clé restent dans le dossier de l'application.

## Télécharger

Rien d'autre à installer : Python est inclus.

| Windows | Mac (puce Apple : M1, M2, M3…) | Mac Intel (avant 2021) |
|---|---|---|
| [**MesPatientsECOS-Windows.zip**](https://github.com/ClHoc/mes-patients-ecos/releases/latest/download/MesPatientsECOS-Windows.zip) | [**MesPatientsECOS-Mac.zip**](https://github.com/ClHoc/mes-patients-ecos/releases/latest/download/MesPatientsECOS-Mac.zip) | [**MesPatientsECOS-Mac-Intel.zip**](https://github.com/ClHoc/mes-patients-ecos/releases/latest/download/MesPatientsECOS-Mac-Intel.zip) |

Sur Mac, pour savoir quelle version prendre : menu  > À propos de ce Mac, ligne « Puce » (Apple) ou « Processeur » (Intel).

L'application est gratuite. Il faut seulement une clé API d'une IA, payée à l'usage (voir plus bas).

## Installation

**Windows**
1. Fais un clic droit sur le zip téléchargé > **Extraire tout**. Range le dossier **Mes Patients ECOS** où tu veux, par exemple dans Documents.
2. Ouvre ce dossier et double-clique sur **Mes Patients ECOS** (l'icône avec le logo).
   Si Windows affiche « Windows a protégé votre ordinateur », clique sur **Informations complémentaires** puis **Exécuter quand même** (la première fois seulement).
3. Un raccourci **Mes Patients ECOS** apparaît sur le Bureau : la fois suivante, lance l'application depuis ce raccourci.

Une fenêtre noire s'ouvre, puis le navigateur. **Laisse la fenêtre noire ouverte** pendant que tu t'entraînes ; ferme-la, ou clique sur **Quitter** dans l'application, pour arrêter.

**Mac**
1. Double-clique sur le zip téléchargé, puis glisse **Mes Patients ECOS** dans le dossier **Applications**.
2. Double-clique dessus. La première fois, macOS refuse de l'ouvrir car l'application n'est pas vérifiée par Apple : va dans **Réglages Système > Confidentialité et sécurité**, descends et clique sur **Ouvrir quand même**, puis confirme.
3. Le navigateur s'ouvre. L'application n'a pas de fenêtre à elle : pour l'arrêter, clique sur **Quitter** dans l'application.

Ensuite, **choisis ton IA et ajoute ta clé API** dans l'onglet **Réglages** (voir plus bas).

Utilise **Chrome ou Edge** : la reconnaissance vocale ne fonctionne pas dans Firefox ni Safari.

## Choisir son IA et sa clé API

Dans **Réglages**, choisis l'IA qui joue le patient et corrige tes séances :

| IA | Où créer la clé | À savoir |
|---|---|---|
| **Claude** (Anthropic) | platform.claude.com → Billing (crédit) → API Keys | Réglage conseillé. Coût calculé par l'application. |
| **ChatGPT** (OpenAI) | platform.openai.com → Billing → API keys | L'abonnement ChatGPT Plus ne suffit pas. |
| **Gemini** (Google) | aistudio.google.com → Get API key | Offre gratuite limitée en général ; sur l'offre gratuite, Google peut utiliser les échanges. |
| **Mistral** (France) | console.mistral.ai → API Keys | Offre d'essai possible ; mêmes réserves sur l'offre gratuite. |

Une clé API n'est **pas** un abonnement (claude.ai, ChatGPT Plus…) : c'est un compte séparé, payé à l'usage. Chaque site explique comment ajouter du crédit et fixer une limite de dépense.

Colle la clé dans Réglages puis clique sur Enregistrer : l'application vérifie qu'elle fonctionne. Pour ChatGPT et Gemini, elle va ensuite chercher la liste à jour des modèles et en présélectionne deux ; choisis un modèle rapide et économique pour le patient (« mini », « small », « flash »…) et un plus solide pour la correction.

Les clés sont enregistrées en clair dans `data/reglages.json`, sur ton PC uniquement. Ne les partage pas et ne partage pas ce fichier. Les scénarios d'entraînement ne contiennent pas de données de vrais patients : garde-le ainsi, surtout avec une offre gratuite.

## Parler avec le patient

Deux modes, à choisir dans **Réglages > Conversation avec le patient** :

- **En direct** (avec une clé Gemini) : le micro reste ouvert et tu parles comme dans une vraie consultation. Le patient t'entend et commence à répondre environ une seconde après la fin de ta phrase, avec une voix féminine ou masculine selon le scénario. Ce qui se dit s'affiche au fur et à mesure et sert à la correction. Avec un casque, tu peux cocher l'option qui permet de lui couper la parole. Le coût de la séance n'est pas affiché dans ce mode. Si la connexion en direct échoue, la séance continue en mode classique.
- **Classique** (toutes les IA) : tu cliques sur « Parler », tu poses ta question, le patient répond. La voix est celle de l'ordinateur ; dans Microsoft Edge, les voix « Natural » (Denise, Henri) sont les plus réalistes, et l'application choisit seule une voix de femme ou d'homme.

Dans **Réglages > Micro et son**, tu choisis ton micro, tu le testes (une barre montre le niveau sonore, puis ta phrase s'affiche) et tu trouves les raccourcis vers les réglages son et les autorisations du micro de l'ordinateur. En mode classique, ta voix est mise par écrit soit par le navigateur (Chrome), soit par l'IA (automatique dans Edge, où la reconnaissance du navigateur marche mal).

**Offre gratuite de Gemini** : Google limite le nombre de requêtes par modèle (par exemple 20). Quand un modèle est à court, l'application passe seule à un autre, mais pour s'entraîner sans limite il faut activer la facturation sur aistudio.google.com ; une station coûte alors quelques centimes.

## Dossiers et station au hasard

- **Dossiers** : dans **Scénarios**, clique sur **Nouveau dossier** (par exemple « Cardiologie » ou « DFASM 2 »). Choisis le dossier au moment d'importer une fiche, ou déplace un scénario avec le menu à côté de « Lancer ». Supprimer un dossier ne supprime pas ses scénarios : ils passent dans « Non classés ».
- **Faites ou non** : chaque scénario indique « Jamais faite » ou « Faite 2 fois », avec la date de la dernière séance. Le menu en haut de « Mes scénarios » les classe : importés récemment, jamais faits d'abord, les plus faits d'abord, ou par ordre alphabétique. Une séance compte quand elle est terminée et corrigée.
- **Station au hasard** : en haut de la page Scénarios, choisis **Tous les dossiers** ou un dossier précis, et si tu veux, les stations **jamais faites** ou faites **1, 2 ou 3 fois au plus**. Clique ensuite sur **Tirer une station**. Comme le jour de l'examen, tu découvres la station avec sa consigne ; son titre n'apparaît qu'à la correction. Le tirage évite aussi les stations que tu as faites le plus récemment.

## Couleurs

Dans **Réglages > Apparence**, choisis les couleurs : Blanc, Gris, Jaune, Menthe, Nuit ou Noir. Le choix est mémorisé dans le navigateur.

## Coût

Avec Claude en version économique (réglage par défaut) :

| Étape | Modèle | Coût estimé |
|---|---|---|
| Patient pendant la séance | Haiku 5.5 | environ 1 à 2 centimes |
| Correction | Sonnet 5.5 | environ 7 centimes |
| Import d'un scénario (une fois) | Sonnet 5.5 | environ 5 centimes |

Soit environ **10 centimes par séance**, affiché en temps réel dans l'application. Pour ChatGPT, Gemini et Mistral, les prix changent souvent : l'application ne calcule pas le coût, suis ta consommation sur le site du fournisseur.

## Fonctionnement

1. **Import** : l'IA lit la fiche et la range dans une fiche structurée (discours spontané, infos données seulement sur demande, examen clinique, diagnostic, grille). S'il n'y a pas de grille, elle en propose une et le signale.
2. **Séance** : consigne, chrono, micro. Une pause de 2 secondes envoie la question. Le patient répond par écrit et à voix haute. Les résultats d'examen et les attitudes non verbales s'affichent entre [crochets] et ne sont pas lus.
3. **Correction** : note item par item avec justification, diagnostic correct ou non, questions oubliées, communication, notions à réviser.
4. **Carnet** : historique des notes, et une synthèse IA des erreurs récurrentes et des stations à refaire.

## Sauvegarder, transférer ou mettre à jour

Tes scénarios, ton historique et tes clés sont dans un dossier de ton ordinateur, indiqué dans **Réglages > Mes données** (bouton **Ouvrir le dossier**). Copie ce dossier pour le sauvegarder ou le transférer sur un autre ordinateur.

**Mettre à jour** : télécharge la nouvelle version et remplace l'ancienne. Tes données ne bougent pas.

**Tu avais la version 1.0** (celle qui demandait d'installer Python) : tes données sont dans le dossier `data` de l'ancienne version. Copie son contenu dans le dossier indiqué par **Réglages > Mes données** de la nouvelle version, puis relance l'application.

## Limites du prototype

- **Ce n'est pas une correction officielle** : la correction par IA sert à l'entraînement.
- **Formats** : les photos HEIC d'iPhone doivent être converties en JPG. Les anciens `.doc` ne sont pas pris en charge (enregistrer en `.docx` ou PDF).
- **Modèles autres que Claude** : la qualité varie. Certains sortent du rôle ou révèlent trop vite le diagnostic ; teste avant de te fier à une correction.
- **Voix** : c'est la synthèse vocale du système. On choisit la voix pendant la séance (Windows propose en général Hortense, Julie et Paul).

## Pour les développeurs

Sans le programme autonome : installer Python 3.10 ou plus récent, puis lancer `Mes Patients ECOS.bat` (Windows) ou `Mes Patients ECOS.command` (Mac) ; les données sont alors dans `data/`.

Mode démo sans clé (réponses factices) : variable `ECOS_DEMO=1`. Port : `ECOS_PORT` (par défaut 8000). Dossier des données : `ECOS_DATA`.
Lancement manuel : `python -m uvicorn app:app --port 8000`.

Programmes autonomes : `pyinstaller --noconfirm paquets/mes_patients_ecos.spec`. Publier une version dans « Releases » lance leur fabrication sur GitHub (Windows, Mac puce Apple, Mac Intel) et les ajoute à la version (`.github/workflows/paquets.yml`).
