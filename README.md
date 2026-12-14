# Mes Patients ECOS

Entraînement aux ECOS avec un patient joué par l'IA.

Une IA joue le patient standardisé à partir du scénario que tu déposes (PDF, Word, photos ou texte). Tu l'interroges à voix haute. À la fin, l'IA corrige la séance selon la grille, et ton carnet de révision garde l'historique.

Tout tourne **sur ton PC**, dans ton navigateur. Tes scénarios, ton historique et ta clé restent dans le dossier de l'application.

## Télécharger

| Windows | Mac |
|---|---|
| [**MesPatientsECOS-Windows.zip**](https://github.com/ClHoc/mes-patients-ecos/releases/latest/download/MesPatientsECOS-Windows.zip) | [**MesPatientsECOS-Mac.zip**](https://github.com/ClHoc/mes-patients-ecos/releases/latest/download/MesPatientsECOS-Mac.zip) |

C'est gratuit. Il faut seulement une clé API d'une IA, payée à l'usage (voir plus bas).

## Installation (une seule fois)

1. **Installer Python** depuis https://www.python.org/downloads/ (bouton « Download Python »).
   Sous Windows, coche **« Add python.exe to PATH »** au début de l'installation.
2. **Décompresser le zip** : clic droit > Extraire tout (Windows) ou double-clic (Mac). Range le dossier **Mes Patients ECOS** où tu veux, par exemple dans Documents.
3. **Lancer l'application** :
   - Windows : double-clic sur **`Mes Patients ECOS.bat`**. Si Windows affiche « Windows a protégé votre ordinateur », clique sur **Informations complémentaires** puis **Exécuter quand même**. Au premier lancement, un raccourci **Mes Patients ECOS** avec le logo apparaît sur le Bureau : la fois suivante, lance l'application depuis ce raccourci.
   - Mac : double-clic sur **`Mes Patients ECOS.command`**. Si macOS refuse de l'ouvrir, va dans **Réglages Système > Confidentialité et sécurité**, puis clique sur **Ouvrir quand même** (la première fois seulement).

   Au premier lancement, l'installation des composants prend une à deux minutes. Ensuite, le navigateur s'ouvre tout seul sur http://localhost:8000. **Laisse la fenêtre noire ouverte** pendant que tu t'entraînes ; ferme-la pour arrêter.
4. **Choisir ton IA et ajouter ta clé API** dans l'onglet **Réglages** (voir plus bas).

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

Tout est dans le dossier `data/`. Copie-le pour le sauvegarder, ou pour le transférer sur un autre ordinateur (place-le dans le dossier de l'application).

Pour installer une nouvelle version : télécharge le nouveau zip, décompresse-le, puis copie ton ancien dossier `data/` dedans.

## Limites du prototype

- **Ce n'est pas une correction officielle** : la correction par IA sert à l'entraînement.
- **Formats** : les photos HEIC d'iPhone doivent être converties en JPG. Les anciens `.doc` ne sont pas pris en charge (enregistrer en `.docx` ou PDF).
- **Modèles autres que Claude** : la qualité varie. Certains sortent du rôle ou révèlent trop vite le diagnostic ; teste avant de te fier à une correction.
- **Voix** : c'est la synthèse vocale du système. On choisit la voix pendant la séance (Windows propose en général Hortense, Julie et Paul).

## Pour les développeurs

Mode démo sans clé (réponses factices) : variable `ECOS_DEMO=1`. Port : `ECOS_PORT` (par défaut 8000).
Lancement manuel : `python -m uvicorn app:app --port 8000`.
Fabriquer les zips Windows et Mac : `python outils/faire_paquets.py` (dans `dist/`).
