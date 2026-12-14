# Mes Patients ECOS 💙

Entraîne-toi aux ECOS avec un patient joué par une IA. 🩺

Tu déposes la fiche d'une station (PDF, Word, photos ou texte). L'IA joue le patient, tu l'interroges à voix haute, puis elle corrige ta séance avec la grille. Ton carnet garde tes notes et te montre ce qu'il faut revoir.

L'application est **gratuite** et tourne **sur ton ordinateur**, dans ton navigateur.

## 🤗 Quatre petits mots avant de te lancer

Rien de grave, juste de quoi partir du bon pied. 😉

**🤖 Ton correcteur est une IA, pas un PU-PH.**
Elle fait de son mieux, mais il lui arrive de se tromper, sur ta note comme sur la médecine. Prends sa correction comme l'avis d'un ami de promo très motivé : précieux pour repérer tes oublis, mais ce n'est pas lui qui te mettra ta note le jour J. 😄 En cas de doute, tes cours et tes enseignants gardent le dernier mot.

**🔒 L'IA a une bonne mémoire… et des patrons curieux.**
Tes fiches, tes questions et ta voix voyagent jusqu'à l'IA que tu as choisie (Google, OpenAI, Anthropic ou Mistral), et elles peuvent y rester, surtout avec les offres gratuites. Alors on garde les bons réflexes : pas de données de vrais patients, et rien de trop personnel. Le secret médical, ça commence dès maintenant. 😉

**📚 Merci aux auteurs des stations.**
Derrière chaque station et chaque annale, il y a des enseignants et des éditeurs. Un grand merci à eux ! 🙏 Dépose seulement des documents que tu as le droit d'utiliser, et garde-les pour toi. Là-dessus, c'est toi le ou la chef : l'application te fait confiance, et la responsabilité t'appartient. 🤝

**🌍 La planète révise avec toi.**
Chaque question consomme un peu d'énergie : on s'en sert pour réviser, pas pour jouer. 🌱

Voilà, c'est tout. Bonnes révisions, et bon courage ! 💪

## ⬇️ Télécharger

Rien d'autre à installer.

| Windows | Mac (puce Apple : M1, M2, M3…) | Mac Intel (avant 2021) |
|---|---|---|
| [**MesPatientsECOS-Windows.zip**](https://github.com/ClHoc/mes-patients-ecos/releases/latest/download/MesPatientsECOS-Windows.zip) | [**MesPatientsECOS-Mac.zip**](https://github.com/ClHoc/mes-patients-ecos/releases/latest/download/MesPatientsECOS-Mac.zip) | [**MesPatientsECOS-Mac-Intel.zip**](https://github.com/ClHoc/mes-patients-ecos/releases/latest/download/MesPatientsECOS-Mac-Intel.zip) |

Sur Mac, pour savoir quelle version prendre : menu  > À propos de ce Mac, ligne « Puce » (Apple) ou « Processeur » (Intel). Si le lien « puce Apple » ne marche pas, prends la version Mac Intel : elle fonctionne aussi.

## 🚀 Installer

**Windows**
1. Clic droit sur le zip > **Extraire tout**, puis range le dossier **Mes Patients ECOS** où tu veux.
2. Double-clique sur **Mes Patients ECOS** (l'icône avec le logo). Si Windows affiche « Windows a protégé votre ordinateur », clique sur **Informations complémentaires** puis **Exécuter quand même**. C'est normal la première fois.
3. Une fenêtre noire s'ouvre, puis ton navigateur. **Laisse la fenêtre noire ouverte** pendant que tu travailles. Un raccourci apparaît sur le Bureau pour les fois suivantes.

**Mac**
1. Double-clique sur le zip, puis glisse **Mes Patients ECOS** dans **Applications**.
2. Double-clique dessus. La première fois, macOS refuse : va dans **Réglages Système > Confidentialité et sécurité** et clique sur **Ouvrir quand même**.
3. Ton navigateur s'ouvre.

Pour arrêter l'application, clique sur **Quitter** en haut de la page.

Utilise **Chrome ou Edge**. Firefox et Safari ne gèrent pas bien le micro.

## 🔑 Choisir ton IA

L'application a besoin d'une « clé API » : un code qui te donne accès à une IA. Tu la colles une fois dans l'onglet **Réglages**, et c'est tout.

**Pour utiliser l'application gratuitement, choisis Google (Gemini).**
1. Connecte-toi avec ton compte Google sur [aistudio.google.com/api-keys](https://aistudio.google.com/api-keys).
2. Crée une clé et copie-la.
3. Dans l'application : **Réglages**, choisis **Gemini**, colle la clé, **Enregistrer**.

**Réglages conseillés en mode gratuit avec Google :** modèle du patient « gemini-3.8-flash », modèle de correction « gemini-4-hydrogen ».

L'offre gratuite de Google limite le nombre de questions par jour. Si un modèle est à court, l'application en essaie un autre toute seule.

**Les autres IA sont payantes**, quelques centimes par station :

| IA | Où créer la clé |
|---|---|
| Claude (Anthropic) | platform.claude.com |
| ChatGPT (OpenAI) | platform.openai.com |
| Mistral (France) | console.mistral.ai |

Un abonnement (ChatGPT Plus, claude.ai…) ne suffit pas : la clé API est un compte à part. Ta clé reste sur ton ordinateur. Ne la partage jamais. 🤫

## 🩺 S'entraîner

1. **Ajoute une station** dans l'onglet **Scénarios** : dépose la fiche, l'IA la lit et la prépare. Tu peux déposer plusieurs fiches d'un coup. Tu as un recueil de stations en un seul PDF ? Choisis « un livre de plusieurs stations » : l'IA repère les stations et tu coches celles que tu veux.
2. **Lance la station** : lis la consigne, puis parle au patient comme le jour de l'examen. Le chrono tourne.
3. **Termine** : l'IA te donne ta note item par item, tes oublis et les notions à réviser.

**Parler avec le patient**
- **En direct** (avec Gemini) : le micro reste ouvert et le patient te répond en une seconde, comme dans une vraie consultation.
- **Classique** (toutes les IA) : tu cliques sur « Parler », tu poses ta question, le patient répond.

Tu choisis le mode dans **Réglages**. Tu y trouves aussi le test du micro, s'il ne marche pas du premier coup.

**Ranger et tirer au sort**
- Range tes stations dans des **dossiers**, à la main ou avec **Classer par matière**.
- **Station au hasard** : tu découvres la station avec sa consigne, comme à l'examen. Tu peux tirer parmi celles que tu n'as jamais faites.

**Ton carnet**
Toutes tes séances, avec des filtres (dossier, période, note, diagnostic), ta progression et les notions qui reviennent le plus. Un clic sur une séance rouvre sa correction.

## 💾 Bon à savoir

- **Tes données** (stations, séances, clé) sont sur ton ordinateur. Le dossier est indiqué dans **Réglages > Mes données** : copie-le pour faire une sauvegarde.
- **Mettre à jour** : télécharge la nouvelle version et remplace l'ancienne. Tes données ne bougent pas.
- **Photos d'iPhone** : convertis les fichiers HEIC en JPG. Les vieux fichiers `.doc` sont à enregistrer en `.docx` ou en PDF.
- **Couleurs** : six thèmes au choix dans **Réglages > Apparence**. 🎨

## ✍️ Auteur

Mes Patients ECOS est un projet collaboratif. 🤝

Une idée, un bug ? Écris-moi : [clement.hocquet.pro@gmail.com](mailto:clement.hocquet.pro@gmail.com) 📬

Tes retours aident à améliorer l'application pour tout le monde. 🙌

Clément Hocquet

## 🛠️ Pour les développeurs

Sans le programme autonome : installer Python 3.10 ou plus récent, puis lancer `Mes Patients ECOS.bat` (Windows) ou `Mes Patients ECOS.command` (Mac). Les données sont alors dans `data/`.

- Mode démo sans clé (réponses factices) : variable `ECOS_DEMO=1`. Port : `ECOS_PORT` (8000 par défaut). Dossier des données : `ECOS_DATA`.
- Lancement manuel : `python -m uvicorn app:app --port 8000`.
- Programmes autonomes : `pyinstaller --noconfirm paquets/mes_patients_ecos.spec`. Publier une version dans « Releases » lance leur fabrication sur GitHub (`.github/workflows/paquets.yml`).
