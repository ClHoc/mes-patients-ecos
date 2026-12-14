// Mes Patients ECOS : logo et thème de couleur (thème mémorisé dans ce navigateur).
// Chargé dans <head> pour appliquer le thème avant l'affichage (pas de flash blanc).

const THEMES = [
  { id: "blanc", nom: "Blanc" },
  { id: "gris", nom: "Gris" },
  { id: "jaune", nom: "Jaune" },
  { id: "menthe", nom: "Menthe" },
  { id: "nuit", nom: "Nuit" },
  { id: "noir", nom: "Noir" },
];

// Logo « le câlin » : deux personnes dont les corps forment un cœur. A = couleur principale du thème.
const LOGO = (A) => `<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Mes Patients ECOS">
  <circle cx="21" cy="13" r="7.5" fill="${A}"/><circle cx="43" cy="13" r="7.5" fill="${A}"/>
  <path d="M32 60C17 50 6 42 6 32c0-6 4.5-10 10-10 6.5 0 11.5 3.5 16 9 4.5-5.5 9.5-9 16-9 5.5 0 10 4 10 10 0 10-11 18-26 28z" fill="${A}"/>
</svg>`;

const apparence = {
  theme: localStorage.getItem("ecos-theme") || "blanc",
};
if (!THEMES.some((t) => t.id === apparence.theme)) apparence.theme = "blanc";
document.documentElement.dataset.theme = apparence.theme;

function dessinerLogos() {
  document.querySelectorAll("[data-logo]").forEach((el) => (el.innerHTML = LOGO("var(--accent)")));
  // Icône de l'onglet : couleur réelle (une icône ne lit pas les variables CSS).
  const a = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim();
  let lien = document.querySelector("link[rel=icon]");
  if (!lien) { lien = document.createElement("link"); lien.rel = "icon"; document.head.appendChild(lien); }
  lien.href = "data:image/svg+xml," + encodeURIComponent(LOGO(a));
}

function rendreChoixApparence() {
  const zt = document.getElementById("choix-themes");
  if (zt) {
    zt.innerHTML = THEMES.map((t) => `
      <button type="button" class="theme-option${t.id === apparence.theme ? " actif" : ""}" data-theme-choix="${t.id}" aria-pressed="${t.id === apparence.theme}">
        <span class="apercu" data-theme="${t.id}"><i class="a1"></i><i class="a2"></i><i class="a3"></i></span>${t.nom}
      </button>`).join("");
  }
}

function choisirApparence(quoi, valeur) {
  apparence[quoi] = valeur;
  localStorage.setItem("ecos-" + quoi, valeur);
  document.documentElement.dataset.theme = apparence.theme;
  dessinerLogos();
  rendreChoixApparence();
}

document.addEventListener("DOMContentLoaded", () => {
  dessinerLogos();
  rendreChoixApparence();
  document.addEventListener("click", (e) => {
    const t = e.target.closest("[data-theme-choix]");
    if (t) choisirApparence("theme", t.dataset.themeChoix);
  });
});
