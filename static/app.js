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
  majGenre();
  localStorage.setItem("ecos_etudiant", etudiant);
  majQui();
  montrer("accueil");
});

// ---------------------------------------------------------------- scénarios
const DOSSIER_AUTO = "__auto__";  // à l'import : dossier de la matière, choisi par l'application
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

const aDemander = (s) => (s.documents_etudiant || []).filter((x) => x.moment === "sur_demande").length;

async function chargerScenarios() {
  const zone = $("#liste-scenarios");
  try {
    const [scns, dossiers] = await Promise.all([api("/api/scenarios"), api("/api/dossiers")]);
    // Menus « Ranger dans » et « Tirer parmi » (on garde le choix en cours)
    // « Automatique » range chaque station dans le dossier de sa matière ; ce choix est retenu d'une fois sur l'autre.
    const imp = $("#import-dossier").value || (localStorage.getItem("ecos_import_auto") === "1" ? DOSSIER_AUTO : "");
    $("#import-dossier").innerHTML = `<option value="${DOSSIER_AUTO}">✨ Automatique (par matière)</option>` +
      optionsDossiers(dossiers, dossiers.some((d) => d.nom === imp) ? imp : "");
    if (imp === DOSSIER_AUTO) $("#import-dossier").value = DOSSIER_AUTO;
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
        li.innerHTML = `<div><strong>${echap(s.titre)}</strong> ${TYPES_STATION[s.type_station] ? `<span class="badge type">${TYPES_STATION[s.type_station].badge}</span>` : ""} ${badgeFaites(s)}<div class="meta">${echap(s.specialite)} · ${s.duree_minutes} min · ${s.grille.length} items de grille${s.grille_generee ? " (grille proposée par l'IA)" : ""}${(s.documents_etudiant || []).length ? ` · 📎 ${s.documents_etudiant.length} document${s.documents_etudiant.length > 1 ? "s" : ""} d'examen` : ""}${aDemander(s) ? ` <button class="lien-doc" data-spontane="1" title="Ces documents s'afficheront dès le début de la station, sans que tu aies à les demander">${aDemander(s)} à demander · les afficher d'emblée</button>` : (s.documents_etudiant || []).some((x) => x.etait_sur_demande) ? ` <button class="lien-doc" data-spontane="0" title="Revenir au réglage d'origine : il faudra demander ces examens">affichés d'emblée · revenir à « sur demande »</button>` : ""}</div></div>
          <div class="actions"><button class="principal">Lancer</button><select title="Ranger dans un dossier" aria-label="Dossier">${optionsDossiers(dossiers, s.dossier || "")}</select><button title="Supprimer">🗑</button></div>`;
        const [lancer, suppr] = li.querySelectorAll(".actions button");
        const lienDoc = li.querySelector(".lien-doc");
        if (lienDoc) lienDoc.onclick = async () => {
          await api(`/api/scenarios/${s.id}/documents`, { method: "POST", headers: JSONH, body: JSON.stringify({ spontane: lienDoc.dataset.spontane === "1" }) });
          chargerScenarios();
        };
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

$("#import-dossier").addEventListener("change", (e) => localStorage.setItem("ecos_import_auto", e.target.value === DOSSIER_AUTO ? "1" : "0"));

// Range d'un coup les stations non classées dans un dossier par matière (Cardiologie, Pédiatrie…).
$("#btn-classer").onclick = async () => {
  const b = $("#btn-classer");
  b.disabled = true;
  try {
    let r = await api("/api/scenarios/classer", { method: "POST", headers: JSONH, body: JSON.stringify({ tous: false }) });
    if (!r.classes.length && !r.sans_matiere &&
        confirm("Toutes tes stations sont déjà dans un dossier.\n\nVeux-tu les reclasser toutes par matière ? Celles que tu as rangées à la main seront déplacées.")) {
      r = await api("/api/scenarios/classer", { method: "POST", headers: JSONH, body: JSON.stringify({ tous: true }) });
    }
    const n = r.classes.length;
    const parDossier = {};
    r.classes.forEach((c) => (parDossier[c.dossier] = (parDossier[c.dossier] || 0) + 1));
    const detail = Object.entries(parDossier).map(([d, k]) => `${d} (${k})`).join(", ");
    etat("#classer-etat", (n ? `${n} station${n > 1 ? "s classées" : " classée"} : ${detail}.` : "Aucune station à classer.") +
      (r.sans_matiere ? ` ${r.sans_matiere} sans matière reconnue, laissée${r.sans_matiere > 1 ? "s" : ""} en place.` : ""));
    chargerScenarios();
  } catch (err) { etat("#classer-etat", err.message, true); }
  b.disabled = false;
};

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

// Plusieurs fichiers : soit une station par fichier (plusieurs fiches PDF ou Word), soit les pages d'une seule
// station (photos). Le menu n'apparaît que s'il y a plusieurs fichiers ; il est préréglé selon leur type.
function majModeImport() {
  const fichiers = [...$("#fichiers").files], sel = $("#import-mode");
  const unPdf = fichiers.length === 1 && fichiers[0].name.toLowerCase().endsWith(".pdf");
  sel.closest("label").hidden = fichiers.length < 2 && !unPdf;
  sel.closest("label").firstChild.textContent = unPdf ? "Ce fichier est " : "Ces fichiers sont ";
  if (unPdf) {  // un seul PDF : une fiche, ou un recueil de stations
    sel.innerHTML = `<option value="une">une seule station</option><option value="livre">un livre de plusieurs stations</option>`;
  } else if (fichiers.length >= 2) {
    sel.innerHTML = `<option value="chacun">une station par fichier</option><option value="une">les pages d'une seule station</option>`;
    sel.value = fichiers.every((f) => f.type.startsWith("image/")) ? "une" : "chacun";
  }
}
$("#fichiers").addEventListener("change", majModeImport);
majModeImport();

// ---- Import d'un livre : l'IA repère les stations, l'étudiant choisit, puis on les importe une à une.
let livre = null;  // { livre, nom, pages, stations }
function fermerLivre() {
  if (livre) api(`/api/livres/${livre.livre}`, { method: "DELETE" }).catch(() => {});
  livre = null;
  $("#livre-panneau").hidden = true;
}
async function repererLivre(fichier) {
  fermerLivre();
  const fd = new FormData();
  fd.append("fichier", fichier);
  $("#btn-import").disabled = true;
  const fin = barreAttente("#import-progression", "#import-etat", "L'IA cherche les stations dans le livre (souvent 20 à 60 secondes)", 30);
  try {
    livre = await api("/api/livres", { method: "POST", body: fd });
    fin(true, "");
    $("#fichiers").value = "";
    majModeImport();
    const n = livre.stations.length;
    $("#livre-titre").textContent = `${n} station${n > 1 ? "s repérées" : " repérée"} dans « ${livre.nom} » (${livre.pages} pages)`;
    $("#livre-liste").innerHTML = livre.stations.map((st, i) =>
      `<li><label><input type="checkbox" data-i="${i}" checked> <span class="titre">${echap(st.titre)}</span></label>
        <span class="meta">${st.debut === st.fin ? "page " + st.debut : `pages ${st.debut} à ${st.fin}`}</span><span class="suite"></span></li>`).join("");
    etat("#livre-etat", "");
    majBoutonLivre();
    $("#livre-panneau").hidden = false;
  } catch (err) { fin(false); etat("#import-etat", err.message, true); }
  $("#btn-import").disabled = false;
}
const casesLivre = () => [...document.querySelectorAll("#livre-liste input:not(:disabled)")];
function majBoutonLivre() {
  const n = casesLivre().filter((c) => c.checked).length;
  $("#livre-importer").textContent = n ? `Importer ${n} station${n > 1 ? "s" : ""}` : "Aucune station cochée";
  $("#livre-importer").disabled = !n;
}
$("#livre-liste").addEventListener("change", majBoutonLivre);
$("#livre-tout").onclick = () => { const cs = casesLivre(), tout = cs.every((c) => c.checked); cs.forEach((c) => (c.checked = !tout)); majBoutonLivre(); };
$("#livre-annuler").onclick = () => { fermerLivre(); etat("#import-etat", ""); };
$("#livre-importer").onclick = async () => {
  const choisies = casesLivre().filter((c) => c.checked), dossierCible = $("#import-dossier").value;
  for (const b of ["#livre-importer", "#livre-tout", "#livre-annuler", "#btn-import"]) $(b).disabled = true;
  let faites = 0, ratees = 0, arret = "";
  for (const [k, c] of choisies.entries()) {
    const st = livre.stations[Number(c.dataset.i)], suite = c.closest("li").querySelector(".suite");
    suite.className = "suite";
    suite.textContent = "… en cours";
    progression(100 * k / choisies.length, `Station ${k + 1} / ${choisies.length} : ${st.titre}`);
    try {
      await api(`/api/livres/${livre.livre}/station`, { method: "POST", headers: JSONH,
        body: JSON.stringify({ titre: st.titre, debut: st.debut, fin: st.fin, nom_livre: livre.nom, dossier_cible: dossierCible }) });
      faites++;
      suite.className = "suite ok";
      suite.textContent = "✔ importée";
      c.checked = false;
      c.disabled = true;
      chargerScenarios();
    } catch (err) {
      ratees++;
      suite.className = "suite ko";
      suite.textContent = "✘ " + err.message;
      if (/quota|crédit|clé/i.test(err.message)) { arret = err.message; break; }  // inutile d'insister
    }
  }
  $("#import-progression").hidden = true;
  for (const b of ["#livre-tout", "#livre-annuler", "#btn-import"]) $(b).disabled = false;
  majBoutonLivre();
  const reste = casesLivre().filter((c) => c.checked).length;
  const bilan = `${faites} station${faites > 1 ? "s importées" : " importée"}.`;
  if (!reste && !ratees) {
    fermerLivre();
    etat("#import-etat", bilan);
  } else {
    etat("#livre-etat", bilan + (arret ? " Import arrêté : " + arret : ` ${ratees} en échec.`) +
      " Les stations encore cochées peuvent être relancées avec le bouton, maintenant ou plus tard dans la journée.", true);
  }
};

// Importe un groupe de fichiers comme UNE station. suivre(part de 0 à 1, texte) ; renvoie le scénario.
async function importerUneStation(fichiers, dossierCible, suivre) {
  const fd = new FormData();
  for (const f of fichiers) fd.append("fichiers", f);
  fd.append("dossier_cible", dossierCible);
  const n = fichiers.length, pluriel = n > 1 ? "s" : "";
  let minuteur = null;
  try {
    return await importerAvecAvancement(fd, (ev) => {
      if (ev.etape === "envoi") {
        suivre(0.3 * ev.fait / ev.total, `Envoi de ${n} fichier${pluriel}…`);
      } else if (ev.etape === "lecture") {
        suivre(0.3 + 0.2 * ev.fait / ev.total, `Lecture des fichiers : ${ev.fait} / ${ev.total} (${ev.fichier})`);
      } else if (ev.etape === "analyse") {
        const debut = Date.now();
        const tic = () => {
          const sec = Math.round((Date.now() - debut) / 1000);
          // 50 % → 95 % : avance vite au début puis ralentit (on ne connaît pas la durée exacte)
          suivre(0.5 + 0.45 * (1 - Math.exp(-sec / 25)),
            `Analyse du scénario par ${ev.ia}… ${sec} s (en général 10 à 60 secondes${n > 3 ? ", un peu plus avec beaucoup de pages" : ""})`);
        };
        tic();
        minuteur = setInterval(tic, 1000);
      }
    });
  } finally { clearInterval(minuteur); }
}

$("#form-import").addEventListener("submit", async (e) => {
  e.preventDefault();
  const fichiers = [...$("#fichiers").files];
  if (!fichiers.length) return;
  if (fichiers.length === 1 && !$("#import-mode").closest("label").hidden && $("#import-mode").value === "livre") return repererLivre(fichiers[0]);
  const dossierCible = $("#import-dossier").value;
  // Une station par fichier, ou tous les fichiers pour une seule station.
  const lots = fichiers.length > 1 && $("#import-mode").value === "chacun" ? fichiers.map((f) => [f]) : [fichiers];
  $("#btn-import").disabled = true;
  const reussis = [], echecs = [];
  for (const [i, lot] of lots.entries()) {
    const prefixe = lots.length > 1 ? `Station ${i + 1} / ${lots.length} (${lot[0].name}) — ` : "";
    progression(100 * i / lots.length, prefixe + "Envoi…");
    try {
      const s = await importerUneStation(lot, dossierCible, (part, texte) => progression(100 * (i + part) / lots.length, prefixe + texte));
      reussis.push(s.titre);
      chargerScenarios();
    } catch (err) {
      echecs.push(`${lot[0].name} : ${err.message}`);
    }
  }
  $("#btn-import").disabled = false;
  $("#fichiers").value = "";
  majModeImport();
  const bilan = reussis.length > 1 ? `${reussis.length} stations importées : ${reussis.join(" ; ")}`
    : reussis.length ? `Scénario importé : ${reussis[0]}` : "";
  if (!echecs.length) {
    progression(100, bilan);
    setTimeout(() => ($("#import-progression").hidden = true), 4000);
  } else {
    $("#import-progression").hidden = true;
    const rate = (echecs.length > 1 ? `${echecs.length} fichiers n'ont pas pu être importés` : "Import impossible") + " — " + echecs.join(" | ");
    etat("#import-etat", (bilan ? bilan + ". " : "") + rate, true);
  }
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
    const u = new SpeechSynthesisUtterance("J'ai mal au cœur.");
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
// Conversation en direct (Gemini Live) : état partagé, le code est plus bas.
let liveDispo = false, voixLive = { femme: [], homme: [] };
const live = { actif: false, connexion: false, ws: null, capture: null, lecture: null, sources: [], prochain: 0,
  microCoupe: false, bq: null, bp: null, fermeture: Promise.resolve(), essais: 0, arretNiveau: null, raison: "" };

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
    // Annulation d'écho, réduction du bruit et volume automatique : une voix plus nette, donc mieux comprise.
    const net = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    return await navigator.mediaDevices.getUserMedia({ audio: id ? { ...net, deviceId: { exact: id } } : net });
  } catch (e) {
    if (id && (e.name === "OverconstrainedError" || e.name === "NotFoundError")) {  // micro débranché
      localStorage.removeItem("ecos_micro");
      return navigator.mediaDevices.getUserMedia({ audio: true });
    }
    throw e;
  }
}
// Barre de niveau sonore. Renvoie une fonction qui arrête tout (barre, micro).
function afficherNiveau(flux, zone, surNiveau) {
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
    if (surNiveau) surNiveau(db);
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
// ---- Deux façons de transformer la voix en texte :
//  « navigateur » : la reconnaissance vocale intégrée (gratuite, immédiate ; fiable dans Chrome, pas dans Edge) ;
//  « ia » : la page enregistre la question et l'IA choisie la transcrit (fiable partout, une seconde de plus).
let iaTranscrit = false;  // l'IA choisie sait transcrire (voir /api/config)
const EDGE = /\bEdg\//.test(navigator.userAgent);
function moteurReco() {
  const choix = localStorage.getItem("ecos_reco") || "auto";
  const ia = iaTranscrit && !!window.MediaRecorder;
  if (choix === "ia") return ia ? "ia" : SR ? "navigateur" : null;
  if (choix === "navigateur") return SR ? "navigateur" : ia ? "ia" : null;
  return ia && (EDGE || !SR) ? "ia" : SR ? "navigateur" : ia ? "ia" : null;
}

// Enregistre le micro et s'arrête seul après 1 s de silence. surFin(blob ou null).
// Renvoie { finir(envoyer) } pour arrêter à la main.
// Temps de silence qui marque la fin d'une question (réglable) ; parDefaut si « Automatique ».
// Station sans comédien (exposé à l'examinateur, ou geste sur mannequin) : personne ne répond à l'étudiant.
const sansPatient = () => !!seance && !!seance.type_station && seance.type_station !== "patient";
const TYPES_STATION = {
  sans_patient: { badge: "🎙 Sans patient", avis: "<strong>🎙 Station sans patient.</strong> Ici, pas de comédien : personne ne te répondra. Expose ton analyse à voix haute, comme devant l'examinateur. Tout ce que tu dis est enregistré et mis par écrit ; à la fin, tu reçois ta note et un retour sur ton oral." },
  mannequin: { badge: "🩺 Mannequin", avis: "<strong>🩺 Station avec mannequin.</strong> Ici, pas de comédien : personne ne te répondra. Fais comme si le mannequin était devant toi et décris à voix haute chaque geste, dans l'ordre. Tout ce que tu dis est enregistré et mis par écrit ; à la fin, tu reçois ta note et un retour sur ton oral. L'application n'entend que ta voix : elle ne peut pas juger le geste lui-même." },
};
const silenceMs = (parDefaut) => { const v = parseFloat(localStorage.getItem("ecos_silence")); return v > 0 ? v * 1000 : parDefaut; };
// Touche de réflexion : tant qu'elle est maintenue, la question ne part pas (l'étudiant peut se taire pour réfléchir).
let reflexion = false, choixTouche = false;
const touchePause = () => localStorage.getItem("ecos_touche_pause") ?? "ControlLeft";
const NOMS_TOUCHES = { ControlLeft: "Ctrl gauche", ControlRight: "Ctrl droite", ShiftLeft: "Maj gauche", ShiftRight: "Maj droite",
  AltLeft: "Alt gauche", AltRight: "Alt Gr", MetaLeft: "Cmd / Windows gauche", MetaRight: "Cmd / Windows droite", Space: "Espace",
  Enter: "Entrée", Tab: "Tab", CapsLock: "Verr. maj", Backquote: "²" };
const nomTouche = (code) => NOMS_TOUCHES[code] || code.replace(/^Key|^Digit/, "").replace(/^Numpad/, "Pavé num. ").replace(/^Arrow/, "Flèche ");
function majTouche() {
  const c = touchePause();
  $("#btn-touche").textContent = choixTouche ? "Appuie sur une touche…" : c ? "⌨ " + nomTouche(c) + " (changer)" : "Choisir une touche…";
  $("#btn-touche-aucune").hidden = !c;
  $("#aide-touche").innerHTML = c ? `Besoin de réfléchir ? Maintiens <kbd>${echap(nomTouche(c))}</kbd> : rien n'est envoyé tant que tu ne relâches pas.` : "";
}
function majReflexion(on) {
  on = on && !!seance && !seanceFinie;
  if (reflexion === on) return;
  reflexion = on;
  $("#pause-reflexion").hidden = !on;
}
document.addEventListener("keydown", (e) => {
  if (choixTouche) {  // Réglages : la prochaine touche appuyée devient la touche de réflexion
    e.preventDefault();
    choixTouche = false;
    if (e.code && e.code !== "Escape") localStorage.setItem("ecos_touche_pause", e.code);
    return majTouche();
  }
  if (!e.code || e.code !== touchePause() || !seance || seanceFinie) return;
  const modif = /^(Control|Shift|Alt|Meta)/.test(e.code);
  if (!modif && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;  // on est en train d'écrire
  if (!modif) e.preventDefault();
  majReflexion(true);
}, true);
document.addEventListener("keyup", (e) => { if (e.code === touchePause()) majReflexion(false); }, true);
window.addEventListener("blur", () => majReflexion(false));
$("#btn-touche").onclick = (e) => { choixTouche = true; majTouche(); e.target.blur(); };
$("#btn-touche-aucune").onclick = () => { choixTouche = false; localStorage.setItem("ecos_touche_pause", ""); majTouche(); };
// Étudiante ou étudiant : mémorisé par prénom, envoyé au lancement de chaque station.
const genreEtudiant = () => localStorage.getItem("ecos_genre_" + etudiant) || "";
const majGenre = () => { $("#reglage-genre").value = genreEtudiant(); };
$("#reglage-genre").onchange = (e) => localStorage.setItem("ecos_genre_" + etudiant, e.target.value);
majGenre();
$("#reglage-silence").value = localStorage.getItem("ecos_silence") || "";
$("#reglage-silence").onchange = (e) => localStorage.setItem("ecos_silence", e.target.value);
majTouche();

function ecouterPourIA(flux, zone, surFin, attenteMax = 20000) {
  const enreg = new MediaRecorder(flux), morceaux = [];
  enreg.ondataavailable = (e) => e.data.size && morceaux.push(e.data);
  const debut = Date.now(), pause = silenceMs(sansPatient() ? 2500 : 1000);  // exposé : on laisse respirer entre deux phrases
  let bruit = -45, parle = false, dernierSon = 0, fini = false, arret = null, attente = debut;
  const finir = (envoyer) => {
    if (fini) return;
    fini = true;
    enreg.onstop = () => {
      arret();
      surFin(envoyer && Date.now() - debut > 500 ? new Blob(morceaux, { type: enreg.mimeType }) : null);
    };
    enreg.stop();
  };
  arret = afficherNiveau(flux, zone, (db) => {
    const t = Date.now();
    bruit = db < bruit ? db : Math.min(db, bruit + 0.02);         // bruit de fond : suit vite les creux, lentement les hausses
    if (db > Math.max(-50, bruit + 12)) { parle = true; dernierSon = t; }
    if (reflexion) { dernierSon = attente = t; }                  // touche de réflexion maintenue : on attend
    if (t - debut > 170000) finir(true);                          // limite de taille de l'enregistrement
    else if (reflexion) return;
    else if (parle && t - dernierSon > pause) finir(true);        // silence = fin de la question
    else if (!parle && t - attente > attenteMax) finir(false);    // personne ne parle
    else if (!parle && t - debut > 90000) finir(false);
  });
  enreg.start();
  return { finir };
}
// Enregistrement du navigateur (webm, ogg…) -> WAV 16 kHz mono, lisible par toutes les IA.
async function enWav(blob) {
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const son = await ctx.decodeAudioData(await blob.arrayBuffer());
  ctx.close();
  const F = 16000, hors = new OfflineAudioContext(1, Math.ceil(son.duration * F), F);
  const source = hors.createBufferSource();
  source.buffer = son;
  source.connect(hors.destination);
  source.start();
  const pcm = (await hors.startRendering()).getChannelData(0);
  const vue = new DataView(new ArrayBuffer(44 + pcm.length * 2));
  const ecrire = (o, t) => [...t].forEach((c, i) => vue.setUint8(o + i, c.charCodeAt(0)));
  ecrire(0, "RIFF"); vue.setUint32(4, 36 + pcm.length * 2, true); ecrire(8, "WAVEfmt ");
  vue.setUint32(16, 16, true); vue.setUint16(20, 1, true); vue.setUint16(22, 1, true);
  vue.setUint32(24, F, true); vue.setUint32(28, F * 2, true); vue.setUint16(32, 2, true); vue.setUint16(34, 16, true);
  ecrire(36, "data"); vue.setUint32(40, pcm.length * 2, true);
  pcm.forEach((x, i) => vue.setInt16(44 + i * 2, Math.max(-1, Math.min(1, x)) * 32767, true));
  return new Blob([vue], { type: "audio/wav" });
}
async function transcrireParIA(blob) {
  const fd = new FormData();
  fd.append("audio", await enWav(blob), "question.wav");
  return ((await api("/api/transcrire", { method: "POST", body: fd })).texte || "").trim();
}

function majMicro() {
  const b = $("#btn-micro");
  if (live.actif) {  // conversation en direct : le micro reste ouvert
    b.hidden = false;
    b.disabled = false;
    b.classList.toggle("actif", !live.microCoupe);
    b.textContent = live.microCoupe ? "🎤 Rouvrir le micro" : "⏸ Couper le micro";
    return;
  }
  b.classList.toggle("actif", ecoute);
  b.textContent = ecoute ? "⏹ J'ai fini" : transcription ? "… transcription" : enAttente ? (sansPatient() ? "… mise par écrit" : "… le patient répond") : "🎤 Parler";
  b.disabled = enAttente || transcription;
}
let ecouteIA = null, transcription = false;
async function demarrerEcoute() {
  const moteur = moteurReco();
  if (live.actif || live.connexion) return;
  if (!moteur || ecoute || enAttente || transcription || enParole > 0 || seanceFinie) return;
  ecoute = true;
  reco = null;
  majMicro();
  let flux = null;
  try { flux = await ouvrirMicro(); } catch (e) { etat("#micro-aide", messageMicro(e.name), true); }
  if (!ecoute) { flux && flux.getTracks().forEach((t) => t.stop()); return; }
  if (flux) etat("#micro-aide", "");
  if (moteur === "ia") {
    if (!flux) { ecoute = false; return majMicro(); }
    $("#interim").textContent = "Je t'écoute…";
    ecouteIA = ecouterPourIA(flux, $("#niveau-micro"), async (blob) => {
      ecouteIA = null;
      ecoute = false;
      $("#interim").textContent = "";
      majMicro();
      // L'enregistrement part directement chez le patient, qui l'écoute et répond (pas d'étape de transcription).
      if (blob && seance && !seanceFinie) envoyer("", blob);
    });
    return;
  }
  if (flux) arretNiveau = afficherNiveau(flux, $("#niveau-micro"));
  reco = new SR();
  reco.lang = "fr-FR";
  reco.continuous = true;
  reco.interimResults = true;
  texteFinal = "";
  let entendu = false;
  reco.onresult = (e) => {
    let interim = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) texteFinal += r[0].transcript + " ";
      else interim += r[0].transcript;
    }
    entendu = true;
    $("#interim").textContent = texteFinal + interim;
    clearTimeout(silence);
    // silence = fin de la question (le navigateur met environ 0,8 s à rendre le texte), sauf touche de réflexion maintenue
    silence = setTimeout(function fin() { if (reflexion) silence = setTimeout(fin, 300); else if (reco) reco.stop(); }, silenceMs(sansPatient() ? 2500 : 1000) + 800);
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
    else if (entendu) etat("#micro-aide", "Le navigateur a entendu ta voix mais n'a rendu aucun texte. Dans Réglages > Micro et son, choisis la transcription « Par l'IA ».", true);
  };
  try { reco.start(); }
  catch (e) { reco.onend(); etat("#micro-aide", messageMicro(e.name || "inconnu"), true); }
}
function arreterEcoute(envoyerQuandMeme = true) {
  if (ecouteIA) return ecouteIA.finir(envoyerQuandMeme);
  if (!reco) { ecoute = false; return majMicro(); }
  if (!envoyerQuandMeme) texteFinal = "";
  try { reco.stop(); } catch (_) {}
}
$("#btn-micro").onclick = () => {
  if (live.actif) { live.microCoupe = !live.microCoupe; return majMicro(); }
  if (ecoute) return arreterEcoute(true);
  if (enParole) speechSynthesis.cancel(), (enParole = 0);
  demarrerEcoute();
};
// Le bouton « Parler » n'est proposé que si une des deux transcriptions est possible.
function majDispoMicro() {
  const possible = !!moteurReco();
  $("#btn-micro").hidden = !possible;
  $("#opt-auto").closest("label").hidden = !possible;
  if (!possible) etat("#micro-aide", "La transcription de la voix n'est pas disponible ici : utilise Chrome ou Edge, ou tape tes questions.");
  $("#reglage-reco").value = localStorage.getItem("ecos_reco") || "auto";
  const actif = moteurReco();
  $("#reco-actif").textContent = actif === "ia" ? "En ce moment : transcription par l'IA."
    : actif === "navigateur" ? "En ce moment : transcription par le navigateur." + (EDGE ? " Elle marche mal dans Edge : préfère « Par l'IA » (avec Gemini, OpenAI ou Mistral)." : "")
    : "Aucune transcription possible ici.";
}
$("#reglage-reco").onchange = (e) => { localStorage.setItem("ecos_reco", e.target.value); majDispoMicro(); };

// ---------------------------------------------------------------- séance
// Consigne de l'étudiant : une phrase par ligne, pour la lire d'un coup d'œil. On ne coupe pas après une abréviation
// (M., Mme., Dr.…), une initiale ou un nombre décimal.
function enLignes(texte) {
  return String(texte || "")
    .replace(/\s*([•●▪■]|\s[-–—]\s(?=[A-ZÀ-Ý]))\s*/g, "\n• ")
    .replace(/([.!?…])\s+(?=[A-ZÀ-Ý0-9«"(])/g, (m, p, i, t) =>
      /(?:^|[\s(])(?:M|Mme|Mlle|Dr|Pr|Me|St|cf|ex|env|N°|n°|[A-Z]|\d{1,2})$/.test(t.slice(Math.max(0, i - 6), i)) && p === "." ? m : p + "\n")
    .replace(/\s+(?=\d{1,2}[.)]\s+[A-ZÀ-Ý])/g, "\n")
    .split("\n").map((l) => l.trim()).filter(Boolean).join("\n");
}

// Documents que l'étudiant est censé voir (ECG, radio, biologie…) : fournis avec la consigne, ou remis sur demande.
function montrerDocument(zone, d) {
  const carte = document.createElement("div");
  carte.className = "doc";
  carte.innerHTML = `<h4>📎 ${echap(d.titre)}</h4>${d.contenu ? `<p>${echap(d.contenu)}</p>` : ""}`;
  zone.prepend(carte);
  if (!d.image) return;
  const img = new Image();
  img.alt = d.titre;
  img.title = "Clique pour agrandir";
  img.onclick = () => img.classList.toggle("grand");
  fetch(`/api/seances/${seance.id}/document/${d.n}`, { headers: hdr() })
    .then((r) => (r.ok ? r.blob() : Promise.reject()))
    .then((b) => { img.src = URL.createObjectURL(b); carte.appendChild(img); })
    .catch(() => carte.insertAdjacentHTML("beforeend", '<p class="aide">Image indisponible.</p>'));
}
// Documents remis en cours de station sans que l'étudiant les demande : après un délai, ou après une question précise.
let minuteurDocs = null;
async function releverDocuments() {
  clearTimeout(minuteurDocs);
  const s = seance;
  if (!s || seanceFinie) return;
  try {
    const r = await api(`/api/seances/${s.id}/documents`);
    if (seance !== s || seanceFinie) return;
    const deja = new Set([...$("#docs-remis").children].map((c) => c.dataset.n));
    const nouveaux = r.documents.filter((d) => !deja.has(String(d.n)));
    nouveaux.forEach((d) => { montrerDocument($("#docs-remis"), d); $("#docs-remis").firstChild.dataset.n = d.n; });
    if (nouveaux.length) {
      bulle("patient", `[📎 Document remis : ${nouveaux.map((d) => d.titre).join(", ")}]`);
      etat("#examen-etat", "📎 Un document vient de t'être remis : il est juste en dessous.");
      $("#docs-remis").scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
    if (r.prochain_s) minuteurDocs = setTimeout(releverDocuments, r.prochain_s * 1000);
  } catch (_) { minuteurDocs = setTimeout(releverDocuments, 20000); }
}
$("#form-examen").addEventListener("submit", async (e) => {
  e.preventDefault();
  const demande = $("#examen").value.trim();
  if (!demande || !seance || seanceFinie) return;
  try {
    const r = await api(`/api/seances/${seance.id}/examen`, { method: "POST", headers: JSONH, body: JSON.stringify({ demande }) });
    $("#examen").value = "";
    bulle("etudiant", `[Demande un examen : ${r.demande}]`);
    if (!r.documents.length) return etat("#examen-etat", "Cet examen n'est pas disponible dans cette station. Essaie un autre nom, ou continue l'interrogatoire.");
    etat("#examen-etat", r.documents.length > 1 ? "Documents remis, juste en dessous." : "Document remis, juste en dessous.");
    const deja = new Set([...$("#docs-remis").children].map((c) => c.dataset.n));
    r.documents.filter((d) => !deja.has(String(d.n))).forEach((d) => { montrerDocument($("#docs-remis"), d); $("#docs-remis").firstChild.dataset.n = d.n; });
  } catch (err) { etat("#examen-etat", err.message, true); }
});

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
  corps.genre = genreEtudiant();
  try {
    seance = await api("/api/seances", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(corps) });
  } catch (err) { alert(err.message); return majBandeauCle(); }
  seanceFinie = false;
  voixPourSeance(seance.voix);
  $("#seance-titre").textContent = seance.hasard ? "🎲 Station tirée au sort" : seance.titre;
  $("#seance-consigne").innerHTML = enLignes(seance.consigne).split("\n").map((l) => `<span>${echap(l)}</span>`).join("");
  $("#docs-debut").innerHTML = $("#docs-remis").innerHTML = "";
  (seance.documents || []).forEach((d) => montrerDocument($("#docs-debut"), d));
  $("#examen").value = "";
  etat("#examen-etat", "");
  majReflexion(false);
  releverDocuments();
  const sp = sansPatient();
  $("#seance-type").hidden = !sp;
  $("#seance-type").innerHTML = sp ? TYPES_STATION[seance.type_station].avis : "";
  $("#seance-ia").textContent = sp ? "Sans patient : personne ne te répond" : "Patient joué par " + seance.ia;
  $("#texte").placeholder = sp ? "…ou écris ce que tu dirais" : "…ou tape ta question";
  $("#fil").innerHTML = "";
  $("#conclusion").value = "";
  $("#cout-seance").textContent = "";
  etat("#fin-etat", "");
  etat("#micro-aide", !moteurReco() ? $("#micro-aide").textContent
    : sp ? "Lis la consigne, puis clique sur « Parler » et expose ton analyse. Après une pause, ce que tu as dit est mis par écrit et le micro se rouvre."
    : "Lis la consigne, puis clique sur « Parler » et commence la consultation. Une courte pause envoie ta phrase.");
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
  live.essais = 0;
  if (modeLive() && !sp) demarrerLive();
}

function quitterSeance() {
  seanceFinie = true;
  clearInterval(chronoTimer);
  arreterLive();
  arreterEcoute(false);
  if ("speechSynthesis" in window) speechSynthesis.cancel();
  enParole = 0;
}

const SEP_QUESTION = "\u001f";  // encadre, en début de réponse, la question comprise dans un enregistrement
async function envoyer(texte, enregistrement) {
  if (enAttente || !seance || seanceFinie) return;
  enAttente = true;
  majMicro();
  const bq = bulle("etudiant", texte || "🎤 …");
  const b = bulle("patient", "");
  b.innerHTML = '<span class="points"><i></i><i></i><i></i></span>';
  $("#reflexion").hidden = !$("#fil").hidden || sansPatient();  // transcription masquée : l'animation s'affiche à part
  let tout = "", dit = 0;
  try {
    let r;
    if (enregistrement) {
      const fd = new FormData();
      fd.append("audio", await enWav(enregistrement), "question.wav");
      r = await fetch(`/api/seances/${seance.id}/tour-vocal`, { method: "POST", headers: hdr(), body: fd });
    } else {
      r = await fetch(`/api/seances/${seance.id}/tour`, {
        method: "POST", headers: { ...hdr(), "Content-Type": "application/json" }, body: JSON.stringify({ texte }),
      });
    }
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || `Erreur ${r.status}`);
    const lecteur = r.body.getReader(), dec = new TextDecoder();
    for (;;) {
      const { done, value } = await lecteur.read();
      if (done) break;
      tout += dec.decode(value, { stream: true });
      if (tout.startsWith(SEP_QUESTION)) {  // la question entendue arrive en premier
        const finQ = tout.indexOf(SEP_QUESTION, 1);
        if (finQ < 0) continue;
        bq.textContent = tout.slice(1, finQ);
        tout = tout.slice(finQ + 1);
      }
      const visible = tout.split(SEP)[0];
      if (visible.trim()) { b.innerHTML = avecCrochets(visible); $("#reflexion").hidden = true; }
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
      if (m.documents) releverDocuments();
      if (m.sans_reponse) b.remove();  // station sans patient : personne ne répond
      else $("#seance-ia").textContent = "Patient joué par " + seance.ia +
        (m.secours ? ` — modèle surchargé, réponse de secours par ${m.secours}` : "");
    }
  } catch (err) {
    b.remove();
    if (enregistrement && bq.textContent === "🎤 …") bq.remove();  // question jamais comprise
    etat("#micro-aide", err.message, true);
  }
  $("#reflexion").hidden = true;
  enAttente = false;
  majMicro();
  apresParole();
}

$("#form-texte").addEventListener("submit", (e) => {
  e.preventDefault();
  const t = $("#texte").value.trim();
  if (!t) return;
  $("#texte").value = "";
  if (live.actif) return live.ws.send(JSON.stringify({ type: "texte", texte: t }));
  arreterEcoute(false);
  envoyer(t);
});

$("#btn-terminer").onclick = async () => {
  if (!seance) return;
  if (!confirm("Terminer la station et lancer la correction ?")) return;
  if (!(await rappelsValides())) return;  // la toute première fois : les quatre petits mots
  quitterSeance();
  $("#btn-terminer").disabled = true;
  await Promise.race([live.fermeture, new Promise((r) => setTimeout(r, 1500))]);  // le serveur range le dernier échange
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
let carnetSeances = [];
const pc = (s) => (s.note_max ? Math.round(100 * s.note / s.note_max) : 0);
const FILTRES = ["#f-texte", "#f-dossier", "#f-periode", "#f-note", "#f-diag"];

async function chargerCarnet() {
  try {
    const c = await api("/api/carnet");
    $("#carnet-cout").textContent = "Coût IA cumulé : " + coutTxt(c.cout);
    $("#carnet-synthese").textContent = c.synthese ? c.synthese.texte : "Pas encore de synthèse. Fais quelques séances puis clique sur le bouton.";
    carnetSeances = c.seances;
    // Menu des dossiers : ceux où il y a des séances (on garde le choix en cours)
    const choisi = $("#f-dossier").value;
    const noms = [...new Set(carnetSeances.map((s) => s.dossier).filter(Boolean))].sort((a, b) => a.localeCompare(b, "fr"));
    $("#f-dossier").innerHTML = `<option value="*">Tous</option>` + noms.map((n) => `<option value="${echap(n)}">${echap(n)}</option>`).join("") +
      (carnetSeances.some((s) => !s.dossier) && noms.length ? `<option value="">${NON_CLASSES}</option>` : "");
    $("#f-dossier").value = [...$("#f-dossier").options].some((o) => o.value === choisi) ? choisi : "*";
    rendreCarnet();
  } catch (err) { $("#carnet-synthese").textContent = err.message; }
}

function seancesFiltrees() {
  const texte = $("#f-texte").value.trim().toLowerCase(), dossier = $("#f-dossier").value;
  const jours = Number($("#f-periode").value), note = $("#f-note").value, diag = $("#f-diag").value;
  const depuis = jours ? Date.now() / 1000 - jours * 86400 : 0;
  const liste = carnetSeances.filter((s) =>
    (!texte || [s.titre, s.dossier, s.matiere, ...s.notions_a_reviser, ...s.questions_oubliees].join(" ").toLowerCase().includes(texte)) &&
    (dossier === "*" || s.dossier === dossier) &&
    s.date >= depuis &&
    (!note || (note === "bas" ? pc(s) < 50 : note === "moyen" ? pc(s) >= 50 && pc(s) <= 75 : pc(s) > 75)) &&
    (!diag || s.diagnostic_correct === (diag === "ok")));
  const tris = { recent: (a, b) => b.date - a.date, ancien: (a, b) => a.date - b.date, mieux: (a, b) => pc(b) - pc(a) || b.date - a.date, moins: (a, b) => pc(a) - pc(b) || b.date - a.date };
  return liste.sort(tris[$("#f-tri").value]);
}

function rendreCarnet() {
  const liste = seancesFiltrees(), n = liste.length;
  const filtre = $("#f-texte").value.trim() || $("#f-dossier").value !== "*" || $("#f-periode").value || $("#f-note").value || $("#f-diag").value;
  $("#filtres-effacer").hidden = !filtre;

  // Chiffres clés des séances affichées
  const moyenne = n ? Math.round(liste.reduce((t, s) => t + pc(s), 0) / n) : 0;
  const trouves = liste.filter((s) => s.diagnostic_correct).length;
  const duree = n ? Math.round(liste.reduce((t, s) => t + s.duree_s, 0) / n) : 0;
  const tuile = (valeur, nom) => `<div class="chiffre"><strong>${valeur}</strong><span>${nom}</span></div>`;
  $("#carnet-chiffres").innerHTML = !carnetSeances.length ? "" :
    tuile(n + (filtre ? ` <small>sur ${carnetSeances.length}</small>` : ""), n > 1 ? "séances" : "séance") +
    (n ? tuile(moyenne + " %", "note moyenne") + tuile(`${trouves} / ${n}`, "diagnostics trouvés") +
      tuile(`${Math.floor(duree / 60)} min ${String(duree % 60).padStart(2, "0")}`, "durée moyenne") : "");

  rendreEvolution([...liste].sort((a, b) => a.date - b.date));

  // Ce qui revient le plus souvent, et les résultats par matière
  const compter = (cle) => {
    const c = new Map();
    liste.forEach((s) => s[cle].forEach((x) => { const k = x.trim(); if (k) c.set(k, (c.get(k) || 0) + 1); }));
    return [...c.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  };
  const bloc = (titre, lignes) => (lignes.length ? `<div><h4>${titre}</h4><ul class="compact">${lignes.join("")}</ul></div>` : "");
  const notions = compter("notions_a_reviser").map(([x, k]) => `<li>${echap(x)}${k > 1 ? ` <span class="meta">× ${k}</span>` : ""}</li>`);
  const parMatiere = new Map();
  liste.forEach((s) => { const m = s.matiere || s.dossier || NON_CLASSES; parMatiere.set(m, [...(parMatiere.get(m) || []), pc(s)]); });
  const matieres = [...parMatiere.entries()].map(([m, notes]) => [m, notes.length, Math.round(notes.reduce((a, b) => a + b, 0) / notes.length)])
    .sort((a, b) => a[2] - b[2])
    .map(([m, k, moy]) => `<li>${echap(m)} : <strong>${moy} %</strong> <span class="meta">(${k} séance${k > 1 ? "s" : ""})</span></li>`);
  $("#carnet-analyse").innerHTML = n < 2 ? "" :
    bloc("Notions à réviser qui reviennent le plus", notions) + bloc("Note moyenne par matière, de la plus faible à la plus forte", parMatiere.size > 1 ? matieres : []);

  $("#carnet-table tbody").innerHTML = liste.map((s) =>
    `<tr data-id="${s.id}"><td>${dateFr(s.date)}</td>
      <td>${echap(s.titre)}<div class="meta">${[s.dossier && "📁 " + echap(s.dossier), s.hasard && "🎲 au hasard", s.en_direct && "🎙 en direct"].filter(Boolean).join(" · ")}</div></td>
      <td class="note-cellule">${s.note}/${s.note_max}<div class="jauge" title="${pc(s)} %"><i style="width:${pc(s)}%"></i></div></td>
      <td class="${s.diagnostic_correct ? "ok" : "ko"}">${s.diagnostic_correct ? "✔ trouvé" : "✘ manqué"}</td>
      <td>${echap(s.notions_a_reviser.slice(0, 2).join(" ; "))}</td>
      <td class="actions-seance">${s.scenario_existe ? `<button type="button" data-refaire="${s.scenario_id}" title="Refaire cette station">↻ Refaire</button>` : ""}<button type="button" data-supprimer="${s.id}" title="Retirer cette séance de l'historique" aria-label="Supprimer la séance">🗑</button></td></tr>`).join("")
    || `<tr><td colspan="6" class="aide">${carnetSeances.length ? "Aucune séance ne correspond à ces filtres." : "Aucune séance terminée."}</td></tr>`;
  document.querySelectorAll("#carnet-table tbody tr[data-id]").forEach((tr) => {
    tr.onclick = async (e) => {
      const b = e.target.closest("button");
      if (b && b.dataset.refaire) return lancerSeance(b.dataset.refaire);
      if (b && b.dataset.supprimer) {
        if (!confirm("Retirer cette séance de ton historique ? Sa correction sera effacée définitivement.")) return;
        try { await api(`/api/seances/${b.dataset.supprimer}`, { method: "DELETE" }); } catch (err) { return alert(err.message); }
        return chargerCarnet();
      }
      afficherCorrection(await api(`/api/seances/${tr.dataset.id}`));
    };
  });
}

// Courbe des notes (une seule série) : ligne fine, un point par séance, détail au survol.
function rendreEvolution(chrono) {
  const fig = $("#carnet-evolution"), svg = fig.querySelector("svg"), bulle = $("#evolution-bulle");
  fig.hidden = chrono.length < 3;
  bulle.hidden = true;
  if (fig.hidden) return;
  // Le dessin prend la largeur réelle de la page, pour ne déformer ni les points ni les textes.
  const L = Math.max(280, Math.round(svg.getBoundingClientRect().width) || 600), H = 150, gauche = 38, droite = 12, haut = 10, bas = 18;
  svg.setAttribute("viewBox", `0 0 ${L} ${H}`);
  const x = (i) => gauche + (L - gauche - droite) * (chrono.length === 1 ? 0.5 : i / (chrono.length - 1));
  const y = (v) => haut + (H - haut - bas) * (1 - v / 100);
  const grille = [0, 50, 100].map((v) =>
    `<line class="grille" x1="${gauche}" x2="${L - droite}" y1="${y(v)}" y2="${y(v)}"/><text class="axe" x="${gauche - 6}" y="${y(v) + 4}" text-anchor="end">${v} %</text>`).join("");
  const points = chrono.map((s, i) => `${x(i)},${y(pc(s))}`).join(" ");
  svg.innerHTML = grille + `<polyline class="ligne" points="${points}"/>` +
    chrono.map((s, i) => `<circle class="point" cx="${x(i)}" cy="${y(pc(s))}" r="4"/><circle class="cible" data-i="${i}" cx="${x(i)}" cy="${y(pc(s))}" r="14" tabindex="0"/>`).join("");
  const montrerPoint = (c) => {
    const s = chrono[Number(c.dataset.i)], cadre = svg.getBoundingClientRect();
    bulle.innerHTML = `<strong>${pc(s)} %</strong> (${s.note}/${s.note_max})<br>${echap(s.titre)}<br><span class="meta">${dateFr(s.date)}</span>`;
    bulle.hidden = false;
    const px = (Number(c.getAttribute("cx")) / L) * cadre.width, py = (Number(c.getAttribute("cy")) / H) * cadre.height;
    bulle.style.left = Math.max(0, Math.min(cadre.width - bulle.offsetWidth, px - bulle.offsetWidth / 2)) + "px";
    bulle.style.top = (py > bulle.offsetHeight + 14 ? py - bulle.offsetHeight - 12 : py + 14) + "px";
  };
  svg.querySelectorAll(".cible").forEach((c) => {
    c.onmouseenter = c.onfocus = () => montrerPoint(c);
    c.onmouseleave = c.onblur = () => (bulle.hidden = true);
    c.onclick = async () => afficherCorrection(await api(`/api/seances/${chrono[Number(c.dataset.i)].id}`));
  });
}

window.addEventListener("resize", () => { if (!$("#vue-carnet").hidden) rendreCarnet(); });
for (const sel of [...FILTRES, "#f-tri"]) $(sel).addEventListener(sel === "#f-texte" ? "input" : "change", rendreCarnet);
$("#filtres-effacer").onclick = () => {
  $("#f-texte").value = ""; $("#f-dossier").value = "*"; $("#f-periode").value = ""; $("#f-note").value = ""; $("#f-diag").value = "";
  rendreCarnet();
};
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
    iaTranscrit = !!cfg.transcription;
    liveDispo = !!cfg.live;
    voixLive = cfg.voix_live || voixLive;
    majReglagesLive();
    majDispoMicro();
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

let testMicro = null;  // { arreter }
function arreterTestMicro() {
  if (!testMicro) return;
  const t = testMicro;
  testMicro = null;
  t.arreter();
  $("#btn-test-micro").textContent = "🎤 Tester le micro";
}
$("#btn-test-micro").onclick = async () => {
  if (testMicro) return arreterTestMicro();
  const dire = (texte, erreur) => etat("#test-micro-etat", texte, erreur);
  let flux;
  try { flux = await ouvrirMicro(); }
  catch (e) { return dire(messageMicro(e.name), true); }
  listerMicros(); listerSorties();  // les noms ne sont visibles qu'une fois le micro autorisé
  $("#btn-test-micro").textContent = "⏹ Arrêter le test";
  const moteur = moteurReco();
  const consigne = "Dis une phrase, par exemple « Bonjour, je suis l'interne de garde ». La barre doit bouger quand tu parles.";
  if (moteur === "ia") {
    dire(consigne + " Le test s'arrête seul quand tu te tais.");
    const e = ecouterPourIA(flux, $("#niveau-test"), async (blob) => {
      testMicro = null;
      $("#btn-test-micro").textContent = "🎤 Tester le micro";
      if (!blob) return dire("Je n'ai rien entendu : la barre n'a pas bougé. Choisis un autre micro, ou vérifie les autorisations ci-dessous.", true);
      dire("Transcription par l'IA…");
      try {
        const texte = await transcrireParIA(blob);
        if (texte) dire(`✔ Le micro marche. J'ai compris : « ${texte} »`);
        else dire("Le micro capte du son, mais l'IA n'a compris aucune parole : parle plus fort ou plus près du micro.", true);
      } catch (err) { dire(err.message, true); }
    }, 10000);
    testMicro = { arreter: () => e.finir(true) };
    return;
  }
  const arret = afficherNiveau(flux, $("#niveau-test"));
  if (moteur !== "navigateur") {
    testMicro = { arreter: arret };
    return dire("La barre montre si le micro marche, mais aucune transcription n'est possible ici : utilise Chrome ou Edge, ou une IA qui transcrit la voix (Gemini, OpenAI, Mistral).", true);
  }
  dire(consigne);
  const r = new SR();
  r.lang = "fr-FR";
  r.interimResults = true;
  r.continuous = true;
  let entendu = "", resultats = 0, erreur = "";
  r.onresult = (e) => {
    resultats++;
    entendu = [...e.results].map((x) => x[0].transcript).join(" ").trim();
    if (entendu) dire(`J'entends : « ${entendu} »`);
  };
  r.onerror = (e) => { if (e.error !== "aborted") erreur = e.error; };
  const minuteur = setTimeout(() => { try { r.stop(); } catch (_) {} }, 10000);
  r.onend = () => {
    clearTimeout(minuteur);
    arret();
    testMicro = null;
    $("#btn-test-micro").textContent = "🎤 Tester le micro";
    if (erreur) dire(messageMicro(erreur), true);
    else if (entendu) dire(`✔ Le micro marche. J'ai compris : « ${entendu} »`);
    else if (resultats) dire("Le navigateur a entendu ta voix mais n'a rendu aucun texte (problème connu de Microsoft Edge). Choisis la transcription « Par l'IA » ci-dessous, ou utilise Chrome.", true);
    else dire("Je n'ai rien compris. Si la barre bougeait, vérifie ta connexion Internet ; sinon choisis un autre micro.", true);
  };
  testMicro = { arreter: () => { try { r.stop(); } catch (_) {} } };
  try { r.start(); } catch (e) { r.onend(); }
};

// Sortie son et autorisations : réglages du système, ouverts par l'application.
async function ouvrirReglagesSysteme(quoi) {
  try { await api(`/api/ouvrir-reglages-systeme?quoi=${quoi}`, { method: "POST" }); }
  catch (err) { alert(err.message); }
}
$("#btn-sortie").onclick = () => ouvrirReglagesSysteme("son");
$("#btn-autorisations").onclick = () => ouvrirReglagesSysteme("micro");
async function listerSorties() {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  const sorties = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audiooutput" && d.label);
  const parDefaut = sorties.find((d) => d.deviceId === "default");
  $("#reglage-sortie").innerHTML = `<option>${echap(parDefaut ? parDefaut.label : "Sortie son de l'ordinateur")}</option>`;
}
document.querySelector('nav button[data-vue="reglages"]').addEventListener("click", listerSorties);
navigator.mediaDevices?.addEventListener?.("devicechange", listerSorties);

// Transcription de la séance : repliable (pour s'entraîner à l'oreille seulement), choix retenu.
function majTranscription() {
  const ouverte = localStorage.getItem("ecos_transcription") !== "0";
  $("#fil").hidden = !ouverte;
  $("#btn-transcription").textContent = (ouverte ? "▾" : "▸") + " Transcription" + (ouverte ? "" : " (masquée)");
  $("#btn-transcription").setAttribute("aria-expanded", String(ouverte));
}
$("#btn-transcription").onclick = () => {
  localStorage.setItem("ecos_transcription", localStorage.getItem("ecos_transcription") === "0" ? "1" : "0");
  majTranscription();
};
majTranscription();

// ---------------------------------------------------------------- conversation en direct (Gemini Live)
// Le micro reste ouvert : le son part en continu vers le serveur local, qui le relaie à Gemini Live ;
// la voix du patient revient de la même façon, avec le texte de ce qui se dit des deux côtés.
const modeLive = () => liveDispo && !!window.AudioWorkletNode && (localStorage.getItem("ecos_mode") || "live") === "live";
const patientParle = () => !!live.lecture && live.prochain > live.lecture.currentTime - 0.25;

async function demarrerLive() {
  if (!seance || seanceFinie || live.connexion || live.actif) return;
  const s = seance;
  live.connexion = true;
  live.raison = "";
  etat("#micro-aide", "Connexion au patient…");
  let flux;
  try { flux = await ouvrirMicro(); }
  catch (e) { live.connexion = false; return passerEnClassique(messageMicro(e.name)); }
  if (seance !== s || seanceFinie) { live.connexion = false; return flux.getTracks().forEach((t) => t.stop()); }
  const sexe = s.voix === "homme" ? "homme" : "femme";
  const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/seances/${s.id}/live`);
  ws.binaryType = "arraybuffer";
  live.ws = ws;
  live.fermeture = new Promise((fini) => ws.addEventListener("close", fini));
  let pret = false;
  ws.onopen = () => ws.send(JSON.stringify({ type: "bonjour", etudiant, silence_ms: silenceMs(500), voix: localStorage.getItem("ecos_voix_live_" + sexe) || "" }));
  ws.onmessage = async (e) => {
    if (typeof e.data !== "string") return jouerLive(e.data);
    const m = JSON.parse(e.data);
    if (m.type === "pret") {
      pret = true;
      try { await capturerLive(flux); }
      catch (err) { live.raison = "Ce navigateur ne permet pas la conversation en direct."; return ws.close(); }
      live.connexion = false;
      live.actif = true;
      live.microCoupe = false;
      $("#seance-ia").textContent = `Patient en direct · Gemini Live (voix ${m.voix})`;
      $("#cout-seance").textContent = "Coût non affiché en direct";
      etat("#micro-aide", "Le micro est ouvert : parle normalement, le patient te répond dès que tu te tais. Tu peux aussi taper ta question.");
      majOptionsLive();
      majMicro();
    } else if (m.type === "erreur") {
      live.raison = m.message;
    } else if (m.type === "etudiant") {
      if (live.bp) live.bq = live.bp = null;  // nouvelle question : nouvel échange
      if (!live.bq) live.bq = bulle("etudiant", "");
      live.bq.textContent = m.texte;
      $("#fil").scrollTop = $("#fil").scrollHeight;
    } else if (m.type === "patient") {
      if (!live.bp) live.bp = bulle("patient", "");
      live.bp.textContent = m.texte;
      $("#fil").scrollTop = $("#fil").scrollHeight;
    } else if (m.type === "tour") {
      live.bq = live.bp = null;
      setTimeout(releverDocuments, 400);
    } else if (m.type === "interrompu") {
      taireLive();
    }
  };
  ws.onclose = () => {
    const etaitActif = live.actif;
    nettoyerLive(flux);
    if (seance !== s || seanceFinie) return;
    // Coupure en cours de séance (Google limite la durée d'une session) : on se reconnecte, le patient garde le fil.
    if (pret && etaitActif && live.essais < 3) { live.essais++; return demarrerLive(); }
    passerEnClassique(live.raison || "La conversation en direct s'est interrompue.");
  };
}
async function capturerLive(flux) {
  const ctx = new AudioContext({ sampleRate: 16000 });
  await ctx.audioWorklet.addModule("/static/micro-worklet.js");
  const capteur = new AudioWorkletNode(ctx, "capteur");
  ctx.createMediaStreamSource(flux).connect(capteur);
  const silence = new ArrayBuffer(1600);
  let dernierParle = 0;
  capteur.port.onmessage = (e) => {
    if (!live.ws || live.ws.readyState !== 1) return;
    // Micro coupé, ou patient en train de parler (sauf si l'étudiant a choisi de pouvoir l'interrompre) :
    // on envoie du silence, pour que le patient ne s'entende pas lui-même par les haut-parleurs.
    const muet = live.microCoupe || (patientParle() && localStorage.getItem("ecos_live_interruption") !== "1");
    if (reflexion && !muet) {
      // Touche de réflexion maintenue : on n'envoie que les moments où l'étudiant parle. Sans silence reçu,
      // Gemini ne considère pas la question comme finie et le patient attend.
      const pcm = new Int16Array(e.data);
      let somme = 0;
      for (let i = 0; i < pcm.length; i++) somme += pcm[i] * pcm[i];
      if (Math.sqrt(somme / pcm.length) > 500) dernierParle = Date.now();  // environ -36 dB
      if (Date.now() - dernierParle > 250) return;
    }
    live.ws.send(muet ? silence : e.data);
  };
  live.capture = ctx;
  live.arretNiveau = afficherNiveau(flux, $("#niveau-micro"));
}
function jouerLive(tampon) {
  if (!$("#opt-voix").checked) return;
  const ctx = (live.lecture = live.lecture || new AudioContext());
  if (ctx.state === "suspended") ctx.resume();
  const pcm = new Int16Array(tampon, 0, Math.floor(tampon.byteLength / 2));
  const son = ctx.createBuffer(1, pcm.length, 24000);
  const canal = son.getChannelData(0);
  for (let i = 0; i < pcm.length; i++) canal[i] = pcm[i] / 32768;
  const source = ctx.createBufferSource();
  source.buffer = son;
  source.connect(ctx.destination);
  const debut = Math.max(ctx.currentTime + 0.04, live.prochain);
  source.start(debut);
  live.prochain = debut + son.duration;
  live.sources.push(source);
  source.onended = () => { live.sources = live.sources.filter((x) => x !== source); };
}
function taireLive() {
  live.sources.forEach((x) => { try { x.stop(); } catch (_) {} });
  live.sources = [];
  live.prochain = 0;
}
function nettoyerLive(flux) {
  taireLive();
  if (live.arretNiveau) live.arretNiveau(), (live.arretNiveau = null);
  else if (flux) flux.getTracks().forEach((t) => t.stop());
  if (live.capture) live.capture.close(), (live.capture = null);
  live.actif = live.connexion = false;
  live.ws = live.bq = live.bp = null;
  majOptionsLive();
}
function arreterLive() {
  if (live.ws && live.ws.readyState <= 1) live.ws.close();
}
function passerEnClassique(raison) {
  if (!seance || seanceFinie) return;
  $("#seance-ia").textContent = "Patient joué par " + seance.ia;
  etat("#micro-aide", `${raison} La séance continue en mode classique : clique sur « Parler » ou tape ta question.`, true);
  majDispoMicro();
  majMicro();
}
// En direct, la voix est celle de Gemini et le micro reste ouvert : ces deux options n'ont plus d'objet.
function majOptionsLive() {
  $("#opt-auto").closest("label").hidden = live.actif || !moteurReco();
  $("#opt-voix-choix").closest("label").hidden = live.actif;
}

// Réglages > Conversation avec le patient
function majReglagesLive() {
  $("#reglage-mode").value = localStorage.getItem("ecos_mode") || "live";
  $("#mode-actif").textContent = modeLive() ? "En ce moment : conversation en direct."
    : liveDispo ? "En ce moment : mode classique."
    : "En ce moment : mode classique. La conversation en direct demande une clé Gemini (Google), choisie comme IA ci-dessus.";
  for (const sexe of ["femme", "homme"]) {
    const sel = $("#reglage-voix-live-" + sexe);
    sel.innerHTML = (voixLive[sexe] || []).map((v) => `<option>${echap(v)}</option>`).join("");
    const choisie = localStorage.getItem("ecos_voix_live_" + sexe);
    if (choisie && (voixLive[sexe] || []).includes(choisie)) sel.value = choisie;
    sel.onchange = (e) => localStorage.setItem("ecos_voix_live_" + sexe, e.target.value);
  }
  $("#reglage-interruption").checked = localStorage.getItem("ecos_live_interruption") === "1";
}
$("#reglage-mode").onchange = (e) => { localStorage.setItem("ecos_mode", e.target.value); majReglagesLive(); };
$("#reglage-interruption").onchange = (e) => localStorage.setItem("ecos_live_interruption", e.target.checked ? "1" : "0");

// ---------------------------------------------------------------- les quatre petits mots
// Montrés une fois par étudiant, avant sa première correction : il coche « J'ai compris » pour continuer.
const cleRappels = () => "ecos_compris_" + etudiant.trim().toLowerCase();
function ouvrirRappels(relecture) {
  const d = $("#rappels"), case_ = $("#rappels-ok"), bouton = $("#rappels-continuer");
  case_.checked = relecture;
  case_.disabled = relecture;
  $("#rappels-coche").hidden = !relecture;
  bouton.disabled = !relecture;
  bouton.textContent = relecture ? "Fermer" : "Voir ma correction";
  d.returnValue = "";
  d.showModal();
  d.scrollTop = 0;
  return new Promise((fini) => d.addEventListener("close", () => fini(d.returnValue === "ok"), { once: true }));
}
$("#rappels-ok").onchange = (e) => {
  $("#rappels-coche").hidden = !e.target.checked;
  $("#rappels-continuer").disabled = !e.target.checked;
};
$("#rappels-form").addEventListener("submit", () => { $("#rappels").returnValue = "ok"; });
$("#rappels-continuer").value = "ok";
async function rappelsValides() {
  if (localStorage.getItem(cleRappels()) === "1") return true;
  if (!(await ouvrirRappels(false))) return false;  // fermé avec Échap : la station continue
  localStorage.setItem(cleRappels(), "1");
  return true;
}
$("#btn-relire-rappels").onclick = () => ouvrirRappels(true);
