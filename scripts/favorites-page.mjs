import { categories } from "./favorites-catalog.mjs";
import { disclosure, favoritesCatalog, favorites, favoritesPaths, heart } from "./favorites.mjs";
import { alternateTags, booking, domain, home } from "./search-html.mjs";
import { withWhatsApp } from "./whatsapp-float.mjs";

export function favoritesPage(lang) {
  const en = lang === "en";
  const title = en ? "María’s favorites | María Hesed Aesthetic Studio" : "Mis favoritos | María Hesed Aesthetic Studio";
  const description = en
    ? "Explore María Hesed’s favorite skincare, body care, beauty tools and wellness products on Amazon."
    : "Descubre los favoritos de María Hesed en Amazon para el cuidado facial, corporal y el bienestar en casa.";
  const url = domain + favoritesPaths[lang];
  const homeLabel = en ? "Back to the studio" : "Volver al estudio";
  const search = en ? "Search products or brands" : "Buscar producto o marca";
  const all = en ? "All" : "Todos";
  const saved = en ? "Saved" : "Guardados";
  const filters = [{ id: "all", [lang]: all }, ...categories];
  const html = `<!doctype html>
<html lang="${lang}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${title}</title>
  <meta name="description" content="${description}">
  <link rel="canonical" href="${url}">
  ${alternateTags(favoritesPaths)}
  <meta property="og:type" content="website">
  <meta property="og:url" content="${url}">
  <meta property="og:title" content="${title}">
  <meta property="og:description" content="${description}">
  <meta property="og:image" content="${domain}/img/favoritos/tirtir-eye.jpg">
  <meta name="theme-color" content="#fffbf5">
  <link rel="icon" href="/favicon.svg">
  <link rel="stylesheet" href="/studio-fonts.css">
  <link rel="stylesheet" href="/marca.css">
  <link rel="stylesheet" href="/favoritos.css">
  <script src="/favoritos.js" defer></script>
</head>
<body class="studio-page picks-page" id="top">
  <header class="picks-mast">
    <div class="picks-wrap">
      <a class="picks-logo" href="${home[lang]}" aria-label="María Hesed · ${homeLabel}"><img class="studio-logo" width="990" height="571" alt="María Hesed · Aesthetic Studio" src="/maria-hesed-mark.webp"></a>
      <a class="picks-back" href="${home[lang]}"><span aria-hidden="true">←</span> ${homeLabel}</a>
      <nav aria-label="${en ? "Language" : "Idioma"}">${Object.entries(favoritesPaths).map(([key,path]) =>
        `<a href="${path}" hreflang="${key}"${lang === key ? ' aria-current="page"' : ""}>${key.toUpperCase()}</a>`).join('<span aria-hidden="true">/</span>')}</nav>
      <a class="picks-book" href="${booking[lang]}">${en ? "Book now" : "Reservar cita"}</a>
    </div>
  </header>
  <main>
    <section class="picks-hero picks-wrap" aria-labelledby="picks-title">
      <img class="picks-hero-photo" src="/img/favoritos/tirtir-eye.jpg" fetchpriority="high" width="1000" height="1000" alt="">
      <div class="picks-intro">
        <p class="eyebrow">${en ? "Beauty & wellness" : "Belleza y bienestar"}</p>
        <h1 id="picks-title">${en ? "María’s <em>favorites.</em>" : "Los favoritos <em>de María.</em>"}</h1>
        <p class="picks-copy">${en ? "The products I use and recommend to my clients for their everyday routines at home." : "Los productos que uso y recomiendo a mis clientas para su rutina en casa."}</p>
      </div>
    </section>
    <section class="picks-catalog" aria-label="${en ? "Product collection" : "Colección de productos"}">
      <div class="picks-tools" hidden>
        <div class="picks-wrap">
          <div class="pick-groups" role="group" aria-label="${en ? "Categories" : "Categorías"}">
            ${filters.map(c=>`<button type="button" data-filter="${c.id}" aria-pressed="${c.id === "all"}">${c[lang]}</button>`).join("")}
          </div>
          <label class="pick-selector">
            <svg width="19" height="19" viewBox="0 0 20 20" stroke="currentColor" fill="none" stroke-width="1.4" aria-hidden="true"><rect x="2" y="2" width="6" height="6" rx="1"/><rect x="12" y="2" width="6" height="6" rx="1"/><rect x="2" y="12" width="6" height="6" rx="1"/><rect x="12" y="12" width="6" height="6" rx="1"/></svg>
            <select aria-label="${en ? "Product category" : "Categoría de productos"}">
              <option value="all">${en ? "All categories" : "Todas las categorías"}</option>
              ${categories.map(c=>`<option value="${c.id}">${c[lang]}</option>`).join("")}
            </select>
          </label>
          <label class="picks-search">
            <svg width="18" height="18" viewBox="0 0 20 20" stroke="currentColor" fill="none" stroke-width="1.5" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="m13 13 5 5"/></svg>
            <input type="search" placeholder="${search}" aria-label="${search}" autocomplete="off">
          </label>
          <button type="button" class="picks-saved" aria-pressed="false" aria-label="${saved}" title="${saved}">${heart}<span>0</span></button>
        </div>
      </div>
      <div class="picks-wrap">
        <div class="picks-info">
          <p role="status" class="picks-count">${favorites.length} ${en ? "products" : "productos"}</p>
          <p class="picks-disclosure">${disclosure[lang]}</p>
        </div>
        ${favoritesCatalog(lang)}
        <div class="picks-empty" hidden>
          <h2></h2>
          <button type="button">${en ? "Show all products" : "Ver todos los productos"}</button>
        </div>
      </div>
    </section>
  </main>
  <footer class="picks-wrap">
    <a href="${home[lang]}">← ${homeLabel}</a>
    <a href="#top">${en ? "Back to top" : "Volver arriba"} ↑</a>
  </footer>
</body>
</html>`;
  return withWhatsApp(html,lang);
}
