// Mes Patients ECOS : interface (voix du navigateur + appels au serveur)
const $ = (s) => document.querySelector(s);
const SEP = "\u001e";
const JSONH = { "Content-Type": "application/json" };
let etudiant = localStorage.getItem("ecos_etudiant") || "";
let seance = null;          // séance en cours
let seanceFinie = false;
let enAttente = false;      // réponse du patient en cours
let chronoTimer = null;

// ---------------------------------------------------------------- utilitaires
const hdr = () => ({ "X-Etudiant": encodeURIComponent(etudiant) });
async function api(chemin, opts = {}) {
  const r = await fetch(chemin, { ...opts, headers: { ...hdr(), ...(opts.headers || {}) } });
  if (!r.ok) {
    let msg = `Erreur ${r.status}`;
    try { msg = (await r.json()).detail || msg; } catch (_) {}
    throw new Error(msg);
  }
  return r.json();
}
const echap = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const avecCrochets = (s) => echap(s).replace(/\[([^\]]*)\]/g, '<span class="nv">[$1]</span>');
const coutTxt = (c) => (c.incomplet && !c.usd ? "non calculé (voir le site du fournisseur)"
  : dollars(c.usd) + (c.incomplet ? " + coûts non calculés d'autres fournisseurs" : ""));
const dollars = (x) => (x || 0).toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: x < 0.1 ? 3 : 2 }) + " $";
const dateFr = (t) => new Date(t * 1000).toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
function etat(sel, msg, erreur = false) { const e = $(sel); e.textContent = msg; e.classList.toggle("erreur", erreur); }

function montrer(vue) {
  document.querySelectorAll(".vue").forEach((v) => (v.hidden = v.id !== "vue-" + vue));
  document.querySelector("nav").style.visibility = vue === "login" ? "hidden" : "visible";
  if (vue === "accueil") chargerScenarios();
  if (vue === "carnet") chargerCarnet();
  if (vue === "reglages") { chargerReglages(); chargerInfosAppli(); }
}

document.querySelectorAll("nav button[data-vue]").forEach((b) =>
  b.addEventListener("click", () => {
    if (seance && !seanceFinie && !confirm("Quitter la séance en cours ?")) return;
    quitterSeance();
    montrer(b.dataset.vue);
  })
);

// ---------------------------------------------------------------- connexion
function majQui() {
  $("#qui").innerHTML = `${echap(etudiant)} · <a href="#" id="changer">changer</a>`;
  $("#changer").onclick = (e) => { e.preventDefault(); etudiant = ""; localStorage.removeItem("ecos_etudiant"); montrer("login"); };
}
$("#form-login").addEventListener("submit", (e) => {
  e.preventDefault();
  etudiant = $("#login-nom").value.trim();
  localStorage.setItem("ecos_etudiant", etudiant);
  majQui();
  montrer("accueil");
});

// ---------------------------------------------------------------- scénarios
const NON_CLASSES = "Non classés";
let hasardChoix = "*";  // « Tirer parmi » : "*" = tous les dossiers
$("#hasard-faites").value = localStorage.getItem("ecos_hasard_faites") || "";
$("#hasard-faites").addEventListener("change", (e) => localStorage.setItem("ecos_hasard_faites", e.target.value));
$("#tri-scenarios").value = localStorage.getItem("ecos_tri") || "recents";
$("#tri-scenarios").addEventListener("change", (e) => { localStorage.setItem("ecos_tri", e.target.value); chargerScenarios(); });
const TRIS = {
  recents: (a, b) => b.cree_le - a.cree_le,
  jamais: (a, b) => a.nb_faites - b.nb_faites || (a.faite_le || 0) - (b.faite_le || 0) || a.titre.localeCompare(b.titre, "fr"),
  plus: (a, b) => b.nb_faites - a.nb_faites || a.titre.localeCompare(b.titre, "fr"),
  titre: (a, b) => a.titre.localeCompare(b.titre, "fr"),
};
const dateCourte = (t) => new Date(t * 1000).toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit" });
const badgeFaites = (s) => s.nb_faites
  ? `<span class="badge fait">Faite ${s.nb_faites} fois</span> <span class="meta">dernière le ${dateCourte(s.faite_le)}</span>`
  : '<span class="badge jamais">Jamais faite</span>';
$("#hasard-dossier").addEventListener("change", (e) => (hasardChoix = e.target.value));
let dossiersOuverts = JSON.parse(localStorage.getItem("ecos_dossiers_fermes") || "[]");  // noms des dossiers repliés
const optionsDossiers = (dossiers, choisi, extra = "") => extra +
  `<option value=""${choisi === "" ? " selected" : ""}>${NON_CLASSES}</option>` +
  dossiers.map((d) => `<option value="${echap(d.nom)}"${choisi === d.nom ? " selected" : ""}>${echap(d.nom)}</option>`).join("");

async function chargerScenarios() {
  const zone = $("#liste-scenarios");
  try {
    const [scns, dossiers] = await Promise.all([api("/api/scenarios"), api("/api/dossiers")]);
    // Menus « Ranger dans » et « Tirer parmi » (on garde le choix en cours)
    const imp = $("#import-dossier").value;
    $("#import-dossier").innerHTML = optionsDossiers(dossiers, dossiers.some((d) => d.nom === imp) ? imp : "");
    const nbNC = scns.filter((s) => !s.dossier).length;
    $("#hasard-dossier").innerHTML = `<option value="*">Tous les dossiers (${scns.length})</option>` +
      dossiers.map((d) => `<option value="${echap(d.nom)}">${echap(d.nom)} (${d.nb})</option>`).join("") +
      (nbNC && dossiers.length ? `<option value="">${NON_CLASSES} (${nbNC})</option>` : "");
    if (![...$("#hasard-dossier").options].some((o) => o.value === hasardChoix)) hasardChoix = "*";
    $("#hasard-dossier").value = hasardChoix;

    if (!scns.length && !dossiers.length) {
      zone.innerHTML = '<p class="aide">Aucun scénario pour l\'instant : importe ta première fiche.</p>';
      return;
    }
    const groupes = dossiers.map((d) => d.nom);
    if (nbNC) groupes.push("");
    zone.innerHTML = "";
    for (const g of groupes) {
      const contenu = scns.filter((s) => (s.dossier || "") === g).sort(TRIS[$("#tri-scenarios").value] || TRIS.recents);
      const det = document.createElement("details");
      det.className = "dossier";
      det.open = !dossiersOuverts.includes(g);
      det.innerHTML = `<summary><span class="dossier-nom">📁 ${echap(g || NON_CLASSES)}</span> <span class="meta">${contenu.length}</span>
        ${g ? '<span class="dossier-actions"><button type="button" data-a="renommer">Renommer</button><button type="button" data-a="supprimer" title="Supprimer le dossier">🗑</button></span>' : ""}</summary>
        <ul class="liste">${contenu.length ? "" : '<li class="aide">Dossier vide : importe un scénario dedans ou déplaces-en un ici.</li>'}</ul>`;
      det.addEventListener("toggle", () => {
        dossiersOuverts = det.open ? dossiersOuverts.filter((n) => n !== g) : [...new Set([...dossiersOuverts, g])];
        localStorage.setItem("ecos_dossiers_fermes", JSON.stringify(dossiersOuverts));
      });
      if (g) {
        det.querySelector('[data-a="renommer"]').onclick = async (e) => {
          e.preventDefault();
          const nouveau = prompt("Nouveau nom du dossier :", g);
          if (!nouveau || nouveau.trim() === g) return;
          try { await api("/api/dossiers/renommer", { method: "POST", headers: JSONH, body: JSON.stringify({ ancien: g, nouveau }) }); } catch (err) { alert(err.message); }
          chargerScenarios();
        };
        det.querySelector('[data-a="supprimer"]').onclick = async (e) => {
          e.preventDefault();
          if (!confirm(`Supprimer le dossier « ${g} » ?` + (contenu.length ? `\nSes ${contenu.length} scénario(s) ne sont pas supprimés : ils passent dans « ${NON_CLASSES} ».` : ""))) return;
          await api("/api/dossiers?nom=" + encodeURIComponent(g), { method: "DELETE" });
          chargerScenarios();
        };
      }
      const ul = det.querySelector("ul");
      for (const s of contenu) {
        const li = document.createElement("li");
        li.innerHTML = `<div><strong>${echap(s.titre)}</strong> ${badgeFaites(s)}<div class="meta">${echap(s.specialite)} · ${s.duree_minutes} min · ${s.grille.length} items de grille${s.grille_generee ? " (grille proposée par l'IA)" : ""}</div></div>
          <div class="actions"><button class="principal">Lancer</button><select title="Ranger dans un dossier" aria-label="Dossier">${optionsDossiers(dossiers, s.dossier || "")}</select><button title="Supprimer">🗑</button></div>`;
        const [lancer, suppr] = li.querySelectorAll("button");
        lancer.onclick = () => lancerSeance(s.id);
        li.querySelector("select").onchange = async (e) => {
          await api(`/api/scenarios/${s.id}/dossier`, { method: "POST", headers: JSONH, body: JSON.stringify({ dossier: e.target.value }) });
          chargerScenarios();
        };
        suppr.onclick = async () => { if (confirm(`Supprimer « ${s.titre} » ?`)) { await api(`/api/scenarios/${s.id}`, { method: "DELETE" }); chargerScenarios(); } };
        ul.appendChild(li);
      }
      zone.appendChild(det);
    }
  } catch (err) { zone.innerHTML = `<p class="etat erreur">${echap(err.message)}</p>`; }
}

$("#btn-nouveau-dossier").onclick = async () => {
  const nom = prompt("Nom du dossier (par exemple « Cardiologie » ou « DFASM 2 ») :");
  if (!nom || !nom.trim()) return;
  try { await api("/api/dossiers", { method: "POST", headers: JSONH, body: JSON.stringify({ nom }) }); } catch (err) { return alert(err.message); }
  $("#import-dossier").value = nom.trim();
  chargerScenarios();
};

$("#form-hasard").addEventListener("submit", (e) => {
  e.preventDefault();
  const v = $("#hasard-dossier").value;
  const f = $("#hasard-faites").value;
  lancerSeance(null, v === "*" ? null : v, f === "" ? null : Number(f));
});

// Import avec avancement : envoi des fichiers (pourcentage réel), lecture fichier par fichier,
// puis analyse par l'IA (durée inconnue : la barre avance doucement en fonction du temps écoulé).
function importerAvecAvancement(fd, suivre) {
  return new Promise((ok, ko) => {
    const xhr = new XMLHttpRequest();
    let lu = 0, resultat = null;
    const lignes = () => {
      const t = xhr.responseText;
      let fin;
      while ((fin = t.indexOf("\n", lu)) >= 0) {
        const l = t.slice(lu, fin).trim();
        lu = fin + 1;
        if (!l) continue;
        const ev = JSON.parse(l);
        if (ev.scenario) resultat = ev.scenario;
        else if (ev.id && ev.titre) resultat = ev;  // ancien serveur (avant la 1.2) : le scénario tel quel
        else if (ev.erreur) return ko(new Error(ev.erreur));
        else suivre(ev);
      }
    };
    xhr.open("POST", "/api/scenarios");
    xhr.setRequestHeader("X-Etudiant", encodeURIComponent(etudiant));
    xhr.upload.onprogress = (e) => e.lengthComputable && suivre({ etape: "envoi", fait: e.loaded, total: e.total });
    xhr.onprogress = () => { if (xhr.status === 200) lignes(); };
    xhr.onerror = () => ko(new Error("Connexion à l'application perdue. Est-elle toujours lancée ?"));
    xhr.onload = () => {
      if (xhr.status !== 200) {
        let msg = `Erreur ${xhr.status}`;
        try { msg = JSON.parse(xhr.responseText).detail || msg; } catch (_) {}
        return ko(new Error(msg));
      }
      try {
        lignes();
        // dernière ligne sans saut de ligne final (ancien serveur, ou réponse coupée)
        if (!resultat && xhr.responseText.length > lu) { const reste = xhr.responseText.slice(lu).trim();
          if (reste) { const ev = JSON.parse(reste); if (ev.erreur) return ko(new Error(ev.erreur)); resultat = ev.scenario || (ev.id && ev.titre ? ev : null); } }
      } catch (err) { return ko(err); }
      resultat ? ok(resultat) : ko(new Error("Import interrompu avant la fin : regarde si le scénario apparaît dans ta liste, sinon réessaie."));
    };
    xhr.send(fd);
  });
}

function barre(zoneSel, etatSel, pc, texte) {
  const z = $(zoneSel);
  z.hidden = false;
  z.querySelector("i").style.width = pc + "%";
  z.querySelector(".barre").setAttribute("aria-valuenow", Math.round(pc));
  z.querySelector(".pourcent").textContent = Math.round(pc) + " %";
  etat(etatSel, texte);
}
const progression = (pc, texte) => barre("#import-progression", "#import-etat", pc, texte);

// Attente d'une réponse de l'IA dont on ne connaît pas la durée : la barre avance vite puis ralentit,
// avec les secondes écoulées. Renvoie une fonction qui arrête la barre (à 100 % si ok).
function barreAttente(zoneSel, etatSel, texte, dureeTypique) {
  const debut = Date.now();
  const tic = () => {
    const sec = Math.round((Date.now() - debut) / 1000);
    barre(zoneSel, etatSel, 95 * (1 - Math.exp(-sec / dureeTypique)), `${texte}… ${sec} s`);
  };
  tic();
  const minuteur = setInterval(tic, 1000);
  return (ok, message) => {
    clearInterval(minuteur);
    if (ok) { barre(zoneSel, etatSel, 100, message || ""); setTimeout(() => ($(zoneSel).hidden = true), 1500); }
    else $(zoneSel).hidden = true;
  };
}

$("#form-import").addEventListener("submit", async (e) => {
  e.preventDefault();
  const fichiers = $("#fichiers").files;
  if (!fichiers.length) return;
  const fd = new FormData();
  for (const f of fichiers) fd.append("fichiers", f);
  fd.append("dossier_cible", $("#import-dossier").value);
  $("#btn-import").disabled = true;
  let minuteur = null;
  const n = fichiers.length, pluriel = n > 1 ? "s" : "";
  progression(0, `Envoi de ${n} fichier${pluriel}…`);
  try {
    const s = await importerAvecAvancement(fd, (ev) => {
      if (ev.etape === "envoi") {
        progression(30 * ev.fait / ev.total, `Envoi de ${n} fichier${pluriel}…`);
      } else if (ev.etape === "lecture") {
        progression(30 + 20 * ev.fait / ev.total, `Lecture des fichiers : ${ev.fait} / ${ev.total} (${ev.fichier})`);
      } else if (ev.etape === "analyse") {
        const debut = Date.now();
        const tic = () => {
          const sec = Math.round((Date.now() - debut) / 1000);
          // 50 % → 95 % : avance vite au début puis ralentit (on ne connaît pas la durée exacte)
          progression(50 + 45 * (1 - Math.exp(-sec / 25)),
            `Analyse du scénario par ${ev.ia}… ${sec} s (en général 10 à 60 secondes${n > 3 ? ", un peu plus avec beaucoup de pages" : ""})`);
        };
        tic();
        minuteur = setInterval(tic, 1000);
      }
    });
    clearInterval(minuteur);
    progression(100, `Scénario importé : ${s.titre}`);
    $("#fichiers").value = "";
    chargerScenarios();
    setTimeout(() => ($("#import-progression").hidden = true), 4000);
  } catch (err) {
    clearInterval(minuteur);
    $("#import-progression").hidden = true;
    etat("#import-etat", err.message, true);
  }
  $("#btn-import").disabled = false;
});

// ---------------------------------------------------------------- voix du patient (synthèse vocale)
let voixFr = [];
let enParole = 0;
const vitesseVoix = () => Number(localStorage.getItem("ecos_voix_vitesse") || 1);
// Voix par défaut : les voix « Natural » de Microsoft Edge (Denise, Henri), sinon une voix connue du bon sexe.
const VOIX_PREFEREES = {
  femme: ["denise", "vivienne", "eloise", "hortense", "julie", "amelie", "amélie", "audrey", "aurelie", "aurélie", "brigitte", "celeste", "coralie", "jacqueline", "josephine", "yvette", "sylvie", "marie", "virginie", "google français"],
  homme: ["henri", "remy", "rémy", "paul", "claude", "jerome", "jérôme", "thomas", "antoine", "alain", "fabrice", "guillaume", "gerard", "gérard", "maurice", "yves", "jean", "nicolas", "daniel"],
};
let sexeSeance = "femme";  // personne qui parle dans la séance en cours
function voixParDefaut(sexe) {
  const nom = (v) => v.name.toLowerCase();
  for (const p of VOIX_PREFEREES[sexe]) {
    const v = voixFr.find((v) => nom(v).includes(p) && /natural|online/.test(nom(v))) || voixFr.find((v) => nom(v).includes(p));
    if (v) return v.name;
  }
  return voixFr[0]?.name || "";
}
function voixDe(sexe) {
  const choisie = localStorage.getItem("ecos_voix_" + sexe);
  return choisie && voixFr.some((v) => v.name === choisie) ? choisie : voixParDefaut(sexe);
}
function chargerVoix() {
  voixFr = speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().startsWith("fr"));
  const options = voixFr.map((v) => `<option>${echap(v.name)}</option>`).join("") || "<option>(voix par défaut)</option>";
  for (const [sel, sexe] of [[$("#reglage-voix-femme"), "femme"], [$("#reglage-voix-homme"), "homme"], [$("#opt-voix-choix"), sexeSeance]]) {
    sel.innerHTML = options;
    if (voixFr.length) sel.value = voixDe(sexe);
  }
}
if ("speechSynthesis" in window) { chargerVoix(); speechSynthesis.onvoiceschanged = chargerVoix; }
$("#reglage-voix-femme").onchange = (e) => { localStorage.setItem("ecos_voix_femme", e.target.value); chargerVoix(); };
$("#reglage-voix-homme").onchange = (e) => { localStorage.setItem("ecos_voix_homme", e.target.value); chargerVoix(); };
// Changer la voix pendant la séance la retient pour ce sexe-là.
$("#opt-voix-choix").onchange = (e) => { localStorage.setItem("ecos_voix_" + sexeSeance, e.target.value); chargerVoix(); };
function voixPourSeance(sexe) {
  sexeSeance = sexe === "homme" ? "homme" : "femme";
  if ("speechSynthesis" in window) chargerVoix();
}
$("#reglage-vitesse").value = vitesseVoix();
$("#vitesse-valeur").textContent = "×" + vitesseVoix().toFixed(2).replace(/0$/, "");
$("#reglage-vitesse").oninput = (e) => {
  localStorage.setItem("ecos_voix_vitesse", e.target.value);
  $("#vitesse-valeur").textContent = "×" + Number(e.target.value).toFixed(2).replace(/0$/, "");
};
$("#reglage-voix-active").checked = localStorage.getItem("ecos_voix_active") !== "0";
$("#opt-voix").checked = $("#reglage-voix-active").checked;
$("#reglage-voix-active").onchange = (e) => { localStorage.setItem("ecos_voix_active", e.target.checked ? "1" : "0"); $("#opt-voix").checked = e.target.checked; };
for (const btn of document.querySelectorAll(".btn-ecouter")) {
  btn.onclick = () => {
    if (!("speechSynthesis" in window)) return alert("Ce navigateur ne sait pas lire à voix haute : utilise Chrome ou Edge.");
    speechSynthesis.cancel();
    const femme = btn.dataset.sexe === "femme";
    const u = new SpeechSynthesisUtterance(femme ? "Bonjour docteur. Je suis venue parce que j'ai mal au ventre depuis hier soir."
      : "Bonjour docteur. J'ai mal à la poitrine depuis ce matin, et ça m'inquiète un peu.");
    u.lang = "fr-FR";
    u.rate = vitesseVoix();
    const v = voixFr.find((v) => v.name === $(`#reglage-voix-${btn.dataset.sexe}`).value);
    if (v) u.voice = v;
    speechSynthesis.speak(u);
  };
}

function dire(texte) {
  const t = texte.replace(/\[[^\]]*\]/g, " ").replace(/\s+/g, " ").trim();
  if (!t || !$("#opt-voix").checked || !("speechSynthesis" in window)) return;
  const u = new SpeechSynthesisUtterance(t);
  u.lang = "fr-FR";
  u.rate = vitesseVoix();
  const v = voixFr.find((v) => v.name === $("#opt-voix-choix").value);
  if (v) u.voice = v;
  enParole++;
  u.onend = u.onerror = () => { enParole = Math.max(0, enParole - 1); apresParole(); };
  speechSynthesis.speak(u);
}
function apresParole() {
  if (enParole === 0 && !enAttente && seance && !seanceFinie && $("#opt-auto").checked) demarrerEcoute();
}

// Découpe le texte en phrases complètes, sans couper à l'intérieur des [crochets].
function finDePhrase(texte, depuis) {
  let prof = 0, dernier = -1;
  for (let i = depuis; i < texte.length; i++) {
    const c = texte[i];
    if (c === "[") prof++;
    else if (c === "]") { prof = Math.max(0, prof - 1); if (prof === 0 && i + 1 < texte.length && /\s/.test(texte[i + 1])) dernier = i; }
    else if (prof === 0 && /[.!?…]/.test(c) && i + 1 < texte.length && /\s/.test(texte[i + 1])) dernier = i;
  }
  return dernier;
}

// ---------------------------------------------------------------- écoute de l'étudiant (reconnaissance vocale)
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let reco = null, ecoute = false, texteFinal = "", silence = null, arretNiveau = null;

const MESSAGES_MICRO = {
  "not-allowed": "Le navigateur bloque le micro : autorise-le (icône à gauche de l'adresse), puis réessaie.",
  "service-not-allowed": "Le navigateur bloque la reconnaissance vocale : autorise le micro pour cette page, ou utilise Chrome ou Edge.",
  "audio-capture": "Aucun micro trouvé : branche un micro ou un casque, puis choisis-le dans Réglages > Micro et son.",
  "no-speech": "Je n'ai rien entendu : vérifie que la barre de niveau bouge quand tu parles (Réglages > Micro et son).",
  "network": "La reconnaissance vocale a besoin d'Internet : vérifie ta connexion.",
  "language-not-supported": "Le français n'est pas disponible pour la reconnaissance vocale dans ce navigateur : utilise Chrome ou Edge.",
  "NotAllowedError": "Le navigateur bloque le micro : autorise-le (icône à gauche de l'adresse), puis réessaie.",
  "NotFoundError": "Aucun micro trouvé : branche un micro ou un casque.",
  "NotReadableError": "Le micro est déjà utilisé par un autre programme (Teams, Zoom…) : ferme-le puis réessaie.",
};
const messageMicro = (code) => MESSAGES_MICRO[code] || `Problème de micro (${code}).`;

// Micro choisi dans Réglages ("" = micro par défaut de l'ordinateur).
const microChoisi = () => localStorage.getItem("ecos_micro") || "";
async function ouvrirMicro() {
  const id = microChoisi();
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: id ? { deviceId: { exact: id } } : true });
  } catch (e) {
    if (id && (e.name === "OverconstrainedError" || e.name === "NotFoundError")) {  // micro débranché
      localStorage.removeItem("ecos_micro");
      return navigator.mediaDevices.getUserMedia({ audio: true });
    }
    throw e;
  }
}
// Barre de niveau sonore. Renvoie une fonction qui arrête tout (barre, micro).
function afficherNiveau(flux, zone) {
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const analyse = ctx.createAnalyser();
  analyse.fftSize = 1024;
  ctx.createMediaStreamSource(flux).connect(analyse);
  const donnees = new Float32Array(analyse.fftSize);
  let lisse = 0, image = 0;
  zone.hidden = false;
  const tic = () => {
    analyse.getFloatTimeDomainData(donnees);
    let somme = 0;
    for (const x of donnees) somme += x * x;
    const db = 20 * Math.log10(Math.sqrt(somme / donnees.length) || 1e-8);
    const pc = Math.max(0, Math.min(100, ((db + 60) / 50) * 100));  // -60 dB = vide, -10 dB = plein
    lisse = Math.max(pc, lisse * 0.85);
    zone.querySelector("i").style.width = lisse + "%";
    zone.classList.toggle("fort", lisse > 15);
    image = requestAnimationFrame(tic);
  };
  tic();
  return () => {
    cancelAnimationFrame(image);
    ctx.close();
    flux.getTracks().forEach((t) => t.stop());
    zone.hidden = true;
  };
}
// Lance la reconnaissance sur le micro choisi quand le navigateur le permet (sinon : micro par défaut).
function demarrerReco(r, flux) {
  const piste = microChoisi() && flux ? flux.getAudioTracks()[0] : null;
  if (piste) { try { return r.start(piste); } catch (_) {} }
  r.start();
}

function majMicro() {
  const b = $("#btn-micro");
  b.classList.toggle("actif", ecoute);
  b.textContent = ecoute ? "⏹ J'ai fini" : enAttente ? "… le patient répond" : "🎤 Parler";
  b.disabled = enAttente;
}
async function demarrerEcoute() {
  if (!SR || ecoute || enAttente || enParole > 0 || seanceFinie) return;
  ecoute = true;
  reco = null;
  majMicro();
  let flux = null;
  try { flux = await ouvrirMicro(); } catch (e) { etat("#micro-aide", messageMicro(e.name), true); }
  if (!ecoute) { flux && flux.getTracks().forEach((t) => t.stop()); return; }
  if (flux) arretNiveau = afficherNiveau(flux, $("#niveau-micro"));
  reco = new SR();
  reco.lang = "fr-FR";
  reco.continuous = true;
  reco.interimResults = true;
  texteFinal = "";
  reco.onresult = (e) => {
    let interim = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) texteFinal += r[0].transcript + " ";
      else interim += r[0].transcript;
    }
    $("#interim").textContent = texteFinal + interim;
    clearTimeout(silence);
    silence = setTimeout(() => reco && reco.stop(), 1800); // 1,8 s de silence = fin de la question
  };
  reco.onerror = (e) => {
    if (e.error !== "aborted") etat("#micro-aide", messageMicro(e.error), true);
  };
  reco.onend = () => {
    clearTimeout(silence);
    if (arretNiveau) arretNiveau(), (arretNiveau = null);
    ecoute = false;
    const t = texteFinal.trim();
    texteFinal = "";
    $("#interim").textContent = "";
    majMicro();
    if (t) envoyer(t);
  };
  etat("#micro-aide", "");
  try { demarrerReco(reco, flux); }
  catch (e) { reco.onend(); etat("#micro-aide", messageMicro(e.name || "inconnu"), true); }
}
function arreterEcoute(envoyerQuandMeme = true) {
  if (!reco) { ecoute = false; return majMicro(); }
  if (!envoyerQuandMeme) texteFinal = "";
  try { reco.stop(); } catch (_) {}
}
$("#btn-micro").onclick = () => {
  if (ecoute) return arreterEcoute(true);
  if (enParole) speechSynthesis.cancel(), (enParole = 0);
  demarrerEcoute();
};
if (!SR) {
  $("#btn-micro").hidden = true;
  $("#opt-auto").closest("label").hidden = true;
  etat("#micro-aide", "La reconnaissance vocale n'est pas disponible dans ce navigateur : utilise Chrome ou Edge, ou tape tes questions.");
}

// ---------------------------------------------------------------- séance
function bulle(role, texte) {
  const d = document.createElement("div");
  d.className = "bulle " + role;
  d.innerHTML = avecCrochets(texte);
  $("#fil").appendChild(d);
  $("#fil").scrollTop = $("#fil").scrollHeight;
  return d;
}

// scenarioId null = tirage au sort, dans le dossier donné (undefined/null = tous, "" = non classés)
async function lancerSeance(scenarioId, dossierHasard, maxFaites) {
  const corps = scenarioId ? { scenario_id: scenarioId } : { hasard: true, dossier: dossierHasard ?? null, max_faites: maxFaites ?? null };
  try {
    seance = await api("/api/seances", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(corps) });
  } catch (err) { alert(err.message); return majBandeauCle(); }
  seanceFinie = false;
  voixPourSeance(seance.voix);
  $("#seance-titre").textContent = seance.hasard ? "🎲 Station tirée au sort" : seance.titre;
  $("#seance-consigne").textContent = seance.consigne;
  $("#seance-ia").textContent = "Patient joué par " + seance.ia;
  $("#fil").innerHTML = "";
  $("#conclusion").value = "";
  $("#cout-seance").textContent = "";
  etat("#fin-etat", "");
  etat("#micro-aide", SR ? "Lis la consigne, puis clique sur « Parler » et commence la consultation. Une pause de 2 secondes envoie ta phrase." : $("#micro-aide").textContent);
  montrer("seance");
  // chrono
  const fin = Date.now() + seance.duree_minutes * 60000;
  clearInterval(chronoTimer);
  const tic = () => {
    const r = Math.round((fin - Date.now()) / 1000), a = Math.abs(r);
    $("#chrono").textContent = (r < 0 ? "+" : "") + Math.floor(a / 60) + ":" + String(a % 60).padStart(2, "0");
    $("#chrono").classList.toggle("alerte", r <= 60);
  };
  tic();
  chronoTimer = setInterval(tic, 1000);
  majMicro();
}

function quitterSeance() {
  seanceFinie = true;
  clearInterval(chronoTimer);
  arreterEcoute(false);
  if ("speechSynthesis" in window) speechSynthesis.cancel();
  enParole = 0;
}

async function envoyer(texte) {
  if (enAttente || !seance || seanceFinie) return;
  enAttente = true;
  majMicro();
  bulle("etudiant", texte);
  const b = bulle("patient", "…");
  let tout = "", dit = 0;
  try {
    const r = await fetch(`/api/seances/${seance.id}/tour`, {
      method: "POST", headers: { ...hdr(), "Content-Type": "application/json" }, body: JSON.stringify({ texte }),
    });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || `Erreur ${r.status}`);
    const lecteur = r.body.getReader(), dec = new TextDecoder();
    for (;;) {
      const { done, value } = await lecteur.read();
      if (done) break;
      tout += dec.decode(value, { stream: true });
      const visible = tout.split(SEP)[0];
      b.innerHTML = avecCrochets(visible) || "…";
      $("#fil").scrollTop = $("#fil").scrollHeight;
      const fin = finDePhrase(visible, dit);
      if (fin >= dit) { dire(visible.slice(dit, fin + 1)); dit = fin + 1; }
    }
    const [visible, meta] = tout.split(SEP);
    dire(visible.slice(dit));
    if (meta) {
      const m = JSON.parse(meta);
      if (m.erreur) throw new Error(m.erreur);
      if (m.cout) $("#cout-seance").textContent = "Coût de la séance : " + coutTxt(m.cout);
      $("#seance-ia").textContent = "Patient joué par " + seance.ia +
        (m.secours ? ` — modèle surchargé, réponse de secours par ${m.secours}` : "");
    }
  } catch (err) {
    b.remove();
    etat("#micro-aide", err.message, true);
  }
  enAttente = false;
  majMicro();
  apresParole();
}

$("#form-texte").addEventListener("submit", (e) => {
  e.preventDefault();
  const t = $("#texte").value.trim();
  if (t) { arreterEcoute(false); envoyer(t); $("#texte").value = ""; }
});

$("#btn-terminer").onclick = async () => {
  if (!seance) return;
  if (!confirm("Terminer la station et lancer la correction ?")) return;
  quitterSeance();
  $("#btn-terminer").disabled = true;
  const nomIA = (seance.ia || "l'IA").split(" · ")[0];
  const fin = barreAttente("#fin-progression", "#fin-etat", `Correction par ${nomIA} (en général 20 à 60 secondes)`, 30);
  try {
    const s = await api(`/api/seances/${seance.id}/terminer`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ conclusion: $("#conclusion").value }),
    });
    fin(true, "Correction prête");
    afficherCorrection(s);
  } catch (err) { fin(false); etat("#fin-etat", err.message + " — tu peux réessayer.", true); seanceFinie = false; }
  $("#btn-terminer").disabled = false;
};

// ---------------------------------------------------------------- correction
function afficherCorrection(s) {
  const c = s.correction;
  seance = null;
  $("#corr-titre").textContent = s.titre;
  $("#corr-note").textContent = `${c.note} / ${c.note_max}`;
  $("#corr-diag").innerHTML = `Diagnostic évoqué : <strong>${echap(c.diagnostic_evoque_par_etudiant)}</strong> <span class="${c.diagnostic_correct ? "ok" : "ko"}">${c.diagnostic_correct ? "✔ correct" : "✘ incorrect ou absent"}</span>`;
  $("#corr-synthese").textContent = c.synthese;
  $("#corr-grille tbody").innerHTML = c.items.map((i) =>
    `<tr><td>${echap(i.critere)}</td><td class="${i.points_obtenus >= i.points_max ? "ok" : i.points_obtenus > 0 ? "" : "ko"}">${i.points_obtenus}/${i.points_max}</td><td>${echap(i.justification)}</td></tr>`).join("");
  const liste = (sel, xs) => ($(sel).innerHTML = (xs || []).map((x) => `<li>${echap(x)}</li>`).join("") || "<li class='aide'>—</li>");
  liste("#corr-forts", c.points_forts);
  liste("#corr-ameliorer", c.points_a_ameliorer);
  liste("#corr-oubliees", c.questions_oubliees);
  liste("#corr-notions", c.notions_a_reviser);
  $("#corr-comm").textContent = c.communication;
  $("#corr-transcription").innerHTML = (s.transcription || []).map((t) =>
    `<div class="bulle ${t.role}">${avecCrochets(t.texte)}</div>`).join("") || "<p class='aide'>Aucun échange.</p>";
  montrer("correction");
}

// ---------------------------------------------------------------- carnet
async function chargerCarnet() {
  try {
    const c = await api("/api/carnet");
    $("#carnet-cout").textContent = "Coût IA cumulé : " + coutTxt(c.cout);
    $("#carnet-synthese").textContent = c.synthese ? c.synthese.texte : "Pas encore de synthèse. Fais quelques séances puis clique sur le bouton.";
    $("#carnet-table tbody").innerHTML = c.seances.map((s) =>
      `<tr data-id="${s.id}" style="cursor:pointer"><td>${dateFr(s.date)}</td><td>${echap(s.titre)}${s.dossier || s.hasard ? `<div class="meta">${[s.dossier && "📁 " + echap(s.dossier), s.hasard && "🎲 au hasard"].filter(Boolean).join(" · ")}</div>` : ""}</td><td>${s.note}/${s.note_max}</td>
       <td class="${s.diagnostic_correct ? "ok" : "ko"}">${s.diagnostic_correct ? "✔" : "✘"}</td><td>${echap(s.notions_a_reviser.slice(0, 2).join(" ; "))}</td></tr>`).join("")
      || "<tr><td colspan='5' class='aide'>Aucune séance terminée.</td></tr>";
    document.querySelectorAll("#carnet-table tbody tr[data-id]").forEach((tr) =>
      (tr.onclick = async () => afficherCorrection(await api(`/api/seances/${tr.dataset.id}`))));
  } catch (err) { $("#carnet-synthese").textContent = err.message; }
}
$("#btn-synthese").onclick = async () => {
  $("#btn-synthese").disabled = true;
  const fin = barreAttente("#synthese-progression", "#synthese-etat", "Analyse de tes séances (en général 10 à 30 secondes)", 15);
  try { await api("/api/carnet/synthese", { method: "POST" }); fin(true, ""); chargerCarnet(); }
  catch (err) { fin(false); etat("#synthese-etat", err.message, true); }
  $("#btn-synthese").disabled = false;
};

// ---------------------------------------------------------------- application
$("#btn-quitter").onclick = async () => {
  if (!confirm("Arrêter Mes Patients ECOS ?" + (seance && !seanceFinie ? "\nLa séance en cours sera perdue." : ""))) return;
  quitterSeance();
  try { await api("/api/quitter", { method: "POST" }); } catch (_) {}
  document.querySelector("nav").style.visibility = "hidden";
  document.querySelectorAll(".vue").forEach((v) => (v.hidden = v.id !== "vue-arret"));
};
$("#btn-ouvrir-donnees").onclick = () => api("/api/ouvrir-donnees", { method: "POST" }).catch((err) => alert(err.message));
async function chargerInfosAppli() {
  try {
    const c = await api("/api/config");
    $("#chemin-donnees").textContent = c.donnees;
    $("#version-appli").textContent = "Version " + c.version;
  } catch (_) {}
}

// ---------------------------------------------------------------- réglages
let regl = null;   // réglages renvoyés par le serveur
const fActif = () => regl.fournisseurs.find((f) => f.id === regl.fournisseur);

async function postReglages(corps) {
  regl = await api("/api/reglages", { method: "POST", headers: JSONH, body: JSON.stringify({ fournisseur: regl.fournisseur, ...corps }) });
  rendreReglages();
  majBandeauCle();
}
async function chargerReglages() {
  try { regl = await api("/api/reglages"); rendreReglages(); chargerListeModeles(); }
  catch (err) { etat("#cle-etat", err.message, true); }
}
function rendreReglages() {
  const f = fActif();
  $("#choix-fournisseurs").innerHTML = regl.fournisseurs.map((x) =>
    `<label class="f-option ${x.id === f.id ? "actif" : ""}"><input type="radio" name="fournisseur" value="${x.id}" ${x.id === f.id ? "checked" : ""}>
      <span><strong>${echap(x.nom)}</strong><br><small>${x.cle_masquee ? "✔ clé enregistrée" : "pas de clé"}</small></span></label>`).join("");
  document.querySelectorAll('input[name="fournisseur"]').forEach((r) => (r.onchange = async () => {
    etat("#cle-etat", ""); etat("#modeles-etat", "");
    await postReglages({ fournisseur: r.value, activer: true });
    chargerListeModeles();
  }));
  $("#f-titre").textContent = "Clé API " + f.nom;
  $("#cle-actuelle").textContent = f.cle_masquee || "aucune";
  $("#f-etapes").innerHTML = f.etapes.map((e) => `<li>${echap(e)}</li>`).join("");
  $("#f-console").href = f.console;
  $("#f-console").textContent = "Ouvrir " + f.console.replace(/^https:\/\//, "");
  $("#f-note").textContent = f.note;
  $("#modeles-aide").textContent = f.cout_calcule
    ? "Version économique conseillée : Haiku pour le patient (environ 1 à 2 centimes la séance) et Sonnet pour la correction (environ 7 centimes). Opus corrige plus finement mais coûte environ deux fois plus que Sonnet."
    : "La liste vient directement du fournisseur. Pour le patient, prends un modèle rapide et économique (« mini », « small », « flash »…) ; pour la correction, un modèle plus solide. L'application ne calcule pas le coût pour ce fournisseur : suis ta consommation sur son site.";
}
async function chargerListeModeles() {
  const f = fActif();
  let liste = [];
  try { liste = await api("/api/reglages/modeles?fournisseur=" + f.id); }
  catch (err) { etat("#modeles-etat", err.message, true); }
  for (const [sel, val] of [["#modele-patient", f.modele_patient], ["#modele-correction", f.modele_correction]]) {
    const ids = liste.map((m) => m.id);
    const options = liste.map((m) => `<option value="${echap(m.id)}">${echap(m.nom)}</option>`);
    if (val && !ids.includes(val)) options.unshift(`<option value="${echap(val)}">${echap(val)}</option>`);
    if (!options.length) options.push(`<option value="">(enregistre ta clé pour voir les modèles)</option>`);
    $(sel).innerHTML = options.join("");
    $(sel).value = val || "";
    $(sel).disabled = !liste.length && !val;
  }
}
async function majBandeauCle() {
  try {
    const cfg = await (await fetch("/api/config")).json();
    $("#bandeau-demo").hidden = !cfg.demo;
    const manque = !cfg.cle_configuree ? `Aucune clé ${cfg.nom_fournisseur} enregistrée.`
      : !cfg.modeles_configures ? `Choisis les modèles ${cfg.nom_fournisseur}.` : "";
    $("#bandeau-cle-texte").textContent = manque;
    $("#bandeau-cle").hidden = cfg.demo || !manque;
  } catch (_) {}
}
async function testerCle() {
  etat("#cle-etat", "Vérification…");
  try { etat("#cle-etat", "✔ " + (await api("/api/reglages/tester?fournisseur=" + regl.fournisseur, { method: "POST" })).message); }
  catch (err) { etat("#cle-etat", err.message, true); }
}
$("#form-cle").addEventListener("submit", async (e) => {
  e.preventDefault();
  const cle = $("#cle").value.trim();
  if (!cle) return etat("#cle-etat", "Colle d'abord ta clé.", true);
  try {
    await postReglages({ cle_api: cle });
    $("#cle").value = "";
    await testerCle();
    chargerListeModeles();
  } catch (err) { etat("#cle-etat", err.message, true); }
});
$("#btn-tester").onclick = testerCle;
$("#btn-effacer-cle").onclick = async () => {
  if (!confirm(`Effacer la clé ${fActif().nom} enregistrée sur ce PC ?`)) return;
  await postReglages({ cle_api: "" });
  etat("#cle-etat", "Clé effacée.");
  chargerListeModeles();
};
$("#btn-actualiser").onclick = () => { etat("#modeles-etat", ""); chargerListeModeles(); };
$("#form-modeles").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    await postReglages({ modele_patient: $("#modele-patient").value, modele_correction: $("#modele-correction").value });
    etat("#modeles-etat", "Modèles enregistrés (appliqués à partir de la prochaine séance).");
  } catch (err) { etat("#modeles-etat", err.message, true); }
});
$("#aller-reglages").onclick = (e) => { e.preventDefault(); if (etudiant) montrer("reglages"); };

// ---------------------------------------------------------------- démarrage
(async () => {
  await majBandeauCle();
  if (etudiant) { majQui(); montrer("accueil"); } else montrer("login");
})();

// ---------------------------------------------------------------- serveur à jour ?
// La page (fichiers sur le disque) et le serveur (lancé plus tôt) peuvent ne pas avoir la même version
// si l'application a été mise à jour sans être relancée.
(async () => {
  try {
    const [page, c] = await Promise.all([fetch("/static/version.txt", { cache: "no-store" }).then((r) => r.text()), fetch("/api/config").then((r) => r.json())]);
    if (page.trim() !== (c.version || "")) $("#bandeau-maj").hidden = false;
  } catch (_) {}
})();

// ---------------------------------------------------------------- Réglages > Micro et son
async function listerMicros() {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  const micros = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audioinput" && d.deviceId && d.deviceId !== "default" && d.deviceId !== "communications");
  const sel = $("#reglage-micro");
  sel.innerHTML = `<option value="">Micro par défaut de l'ordinateur</option>` +
    micros.map((d, i) => `<option value="${echap(d.deviceId)}">${echap(d.label || "Micro " + (i + 1))}</option>`).join("");
  sel.value = micros.some((d) => d.deviceId === microChoisi()) ? microChoisi() : "";
}
$("#reglage-micro").onchange = (e) => { localStorage.setItem("ecos_micro", e.target.value); arreterTestMicro(); };
navigator.mediaDevices?.addEventListener?.("devicechange", listerMicros);
document.querySelector('nav button[data-vue="reglages"]').addEventListener("click", listerMicros);

let testMicro = null;  // { arret, reco, minuteur }
function arreterTestMicro() {
  if (!testMicro) return;
  const t = testMicro;
  testMicro = null;
  clearTimeout(t.minuteur);
  try { t.reco && t.reco.stop(); } catch (_) {}
  t.arret();
  $("#btn-test-micro").textContent = "🎤 Tester le micro";
}
$("#btn-test-micro").onclick = async () => {
  if (testMicro) return arreterTestMicro();
  let flux;
  try { flux = await ouvrirMicro(); }
  catch (e) { return etat("#test-micro-etat", messageMicro(e.name), true); }
  listerMicros();  // les noms des micros ne sont visibles qu'une fois le micro autorisé
  testMicro = { arret: afficherNiveau(flux, $("#niveau-test")), reco: null };
  $("#btn-test-micro").textContent = "⏹ Arrêter le test";
  if (!SR) return etat("#test-micro-etat", "La barre montre que le micro marche, mais ce navigateur ne sait pas transformer la voix en texte : utilise Chrome ou Edge.", true);
  etat("#test-micro-etat", "Dis une phrase, par exemple « Bonjour, je suis l'interne de garde ». La barre doit bouger quand tu parles.");
  const r = new SR();
  r.lang = "fr-FR";
  r.interimResults = true;
  r.continuous = true;
  let entendu = "", erreur = "";
  r.onresult = (e) => {
    entendu = [...e.results].map((x) => x[0].transcript).join(" ");
    etat("#test-micro-etat", `J'entends : « ${entendu} »`);
  };
  r.onerror = (e) => { if (e.error !== "aborted") erreur = e.error; };
  r.onend = () => {
    if (testMicro && testMicro.reco === r) arreterTestMicro();
    if (erreur) etat("#test-micro-etat", messageMicro(erreur), true);
    else if (entendu) etat("#test-micro-etat", `✔ Le micro marche. J'ai compris : « ${entendu} »`);
    else etat("#test-micro-etat", "Je n'ai rien compris. Si la barre bougeait, vérifie ta connexion Internet ; sinon choisis un autre micro.", true);
  };
  testMicro.reco = r;
  testMicro.minuteur = setTimeout(() => { try { r.stop(); } catch (_) {} }, 10000);
  try { demarrerReco(r, flux); } catch (e) { r.onend(); }
};
