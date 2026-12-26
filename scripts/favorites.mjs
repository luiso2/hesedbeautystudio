import { categories } from "./favorites-catalog.mjs";

export const favoritesPaths = { es: "/favoritos", en: "/en/favorites" };
const featured = ["biodance", "clarins", "tirtir-ampoule", "booster"];
const items = categories.flatMap(category => category.products.map(item => ({ ...item, group: category.id })));
export const favorites = [
  ...featured.map(id => items.find(item => item.id === id)),
  ...items.filter(item => !featured.includes(item.id)),
];

export const disclosure = {
  es: "Como afiliada de Amazon, gano con las compras que califican. Las promociones del estudio no aplican en Amazon.",
  en: "As an Amazon Associate I earn from qualifying purchases. Studio promotions do not apply on Amazon.",
};
export const heart = '<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path d="M20.6 5.8a5.5 5.5 0 0 0-7.8 0l-.8.9-.8-.9a5.5 5.5 0 1 0-7.8 7.8L12 22l8.6-8.4a5.5 5.5 0 0 0 0-7.8Z" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linejoin="round"/></svg>';
const arrow = '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="M2 14 14 2M3 2h11v11"/></svg>';
const escape = value => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");

function amazonURL(item) {
  // Two entries in María's list identify an Amazon search instead of a specific listing.
  const url = new URL(item.asin ? "/dp/" + item.asin : "/s", "https://www.amazon.com");
  if (item.search) url.searchParams.set("k", item.search);
  url.searchParams.set("tag", "mariahesed-20");
  return escape(url.href);
}

export function favoriteCards(lang, preview = false) {
  const en = lang === "en";
  const buy = en ? "Buy on Amazon" : "Comprar en Amazon";
  return (preview ? favorites.slice(0, featured.length) : favorites).map((item, index) => {
    const brand = escape(item.brand[lang] ?? item.brand);
    const name = escape(item.name[lang] ?? item.name);
    const alt = brand + " · " + name;
    const search = item.search ? (en ? "Opens an Amazon search" : "Abre una búsqueda en Amazon") : "";
    return `<article class="pick" id="pick-${item.id}" data-group="${item.group}">
      <div class="pick-photo${item.cover ? " is-cover" : ""}">
        <img src="/img/favoritos/${item.id}.jpg" alt="${alt}" width="640" height="640" loading="${!preview && index < 4 ? "eager" : "lazy"}" decoding="async">
        ${preview ? "" : `<button type="button" class="pick-save" hidden aria-pressed="false" aria-label="${en ? "Save" : "Guardar"} ${alt}">${heart}</button>`}
      </div>
      <div class="pick-copy">
        <p class="pick-brand">${brand}</p>
        <${preview ? "h3" : "h2"} class="pick-name">${name}</${preview ? "h3" : "h2"}>
        <p class="pick-detail">${escape(item.detail[lang])}</p>
        ${search ? `<small class="pick-note">${search}</small>` : ""}
      </div>
      <a class="pick-buy" href="${amazonURL(item)}" target="_blank" rel="sponsored noopener nofollow"
         aria-label="${buy} · ${alt}${search ? " · " + search : ""}">${buy} ${arrow}</a>
    </article>`;
  }).join("\n");
}

export function favoritesPreview(lang) {
  const en = lang === "en";
  return `<section class="favorites-preview" id="favoritos" aria-labelledby="favorites-title">
    <div class="container">
      <div class="picks-lead">
        <p class="eyebrow"><span class="line"></span>${en ? "Beauty & wellness" : "Belleza y bienestar"}</p>
        <h2 class="title-xl" id="favorites-title">${en ? "María’s <em>favorites.</em>" : "Los favoritos <em>de María.</em>"}</h2>
        <p class="picks-disclosure">${disclosure[lang]}</p>
      </div>
      <div class="picks-grid">${favoriteCards(lang, true)}</div>
      <a class="text-link picks-more" href="${favoritesPaths[lang]}">${en ? `See all ${favorites.length} products` : `Ver los ${favorites.length} productos`} <span aria-hidden="true">→</span></a>
    </div>
  </section>`;
}
