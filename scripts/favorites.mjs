import { categories } from "./favorites-catalog.mjs";

export const favoritesPaths = { es: "/favoritos", en: "/en/favorites" };
export const favorites = categories.flatMap(category => category.products);
const featured = ["biodance", "tirtir-ampoule", "clarins", "booster"]
  .map(id => favorites.find(item => item.id === id));

export const disclosure = {
  es: "Como afiliada de Amazon, gano con las compras que califican. Las promociones del estudio no aplican en Amazon.",
  en: "As an Amazon Associate I earn from qualifying purchases. Studio promotions do not apply on Amazon.",
};
export const heart = '<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path d="M20.6 5.8a5.5 5.5 0 0 0-7.8 0l-.8.9-.8-.9a5.5 5.5 0 1 0-7.8 7.8L12 22l8.6-8.4a5.5 5.5 0 0 0 0-7.8Z" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linejoin="round"/></svg>';
const arrow = '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="M2 14 14 2M3 2h11v11"/></svg>';
const escape = value => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");

function amazonURL(item) {
  if (!/^[A-Z0-9]{10}$/.test(item.asin)) throw new Error("Missing Amazon product ID for " + item.id);
  return `https://www.amazon.com/dp/${item.asin}?tag=mariahesed-20`;
}

function favoriteCards(lang, products, preview = false) {
  const en = lang === "en";
  const buy = en ? "Buy on Amazon" : "Comprar en Amazon";
  return products.map(item => {
    const brand = escape(item.brand[lang] ?? item.brand);
    const name = escape(item.name[lang] ?? item.name);
    const alt = brand + " · " + name;
    return `<article class="pick" id="pick-${item.id}">
      <div class="pick-photo${item.cover ? " is-cover" : ""}">
        <img src="/img/favoritos/${item.image ?? item.id}.jpg" alt="${alt}" width="640" height="640" loading="${!preview && favorites.indexOf(item) < 4 ? "eager" : "lazy"}" decoding="async">
        ${preview ? "" : `<button type="button" class="pick-save" hidden aria-pressed="false" aria-label="${en ? "Save" : "Guardar"} ${alt}">${heart}</button>`}
      </div>
      <div class="pick-copy">
        <p class="pick-brand">${brand}</p>
        <h3 class="pick-name">${name}</h3>
        <p class="pick-detail">${escape(item.detail[lang])}</p>
      </div>
      <a class="pick-buy" href="${amazonURL(item)}" target="_blank" rel="sponsored noopener nofollow"
         aria-label="${buy} · ${alt}">${buy} ${arrow}</a>
    </article>`;
  }).join("\n");
}

export function favoritesCatalog(lang) {
  return categories.map((category, index) => `
    <section class="picks-section" data-group="${category.id}" aria-labelledby="heading-${category.id}">
      <div class="picks-heading">
        <span class="picks-number" aria-hidden="true">${String(index + 1).padStart(2, "0")}</span>
        <h2 id="heading-${category.id}">${category[lang]}</h2>
        <span class="picks-amount">${category.products.length}</span>
      </div>
      <div class="picks-grid">${favoriteCards(lang, category.products)}</div>
    </section>`).join("\n");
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
      <div class="picks-grid">${favoriteCards(lang, featured, true)}</div>
      <a class="text-link picks-more" href="${favoritesPaths[lang]}">${en ? `See all ${favorites.length} products` : `Ver los ${favorites.length} productos`} <span aria-hidden="true">→</span></a>
    </div>
  </section>`;
}
