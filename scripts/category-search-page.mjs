import { STUDIO_PHONE_E164, STUDIO_PHONE_LOCAL, whatsappFloat } from "../src/site-contact.js";
import catalog from "../src/booking-catalog.json" with { type: "json" };
import { servicePricing } from "../src/promotion.js";
import { EN } from "../src/i18n.js";
import { alternateTags, booking, business, categoryPaths, domain, home, priceMarkup, quoteDiscount, woodPaths } from "./search-html.mjs";
import { catalogNavigation } from "./search-navigation.mjs";

const escape = value => String(value).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
function serviceRow(service, lang, descriptions) {
  const en = lang === "en";
  const price = entry => {
    if (entry.price == null) return (en ? EN["srv.askPrice"] : "Consultar el precio") + quoteDiscount;
    const qualifier = entry.from ? (en ? "From " : "Desde ") : "";
    return qualifier + `<span data-service-price="${entry.price}">${priceMarkup(entry.price)}</span>`;
  };
  const options = service.options?.map(option =>
    `<div><dt>${escape(option.name[lang])}</dt><dd>${price(option)}</dd></div>`).join("");
  const label = service.optionType === "duration" ? (en ? "Prices by duration" : "Precios por duración") : (en ? "Prices by area" : "Precios por zona");
  const description = descriptions.get(service.id)?.[lang];
  const details = service.id === "maderoterapia-corporal" ? `<p><a href="${woodPaths[lang]}">${en ? "How wood therapy works in West Miami" : "Conoce la maderoterapia en West Miami"}</a></p>` : "";
  return `<article id="${service.id}"><h2>${escape(service.name[lang])}</h2>${description ? `<p>${escape(description)}</p>` : ""}<p class="price">${options ? label : price(service)}</p>${options ? `<dl>${options}</dl>` : ""}${details}<a class="book" href="${booking[lang]}?service=${service.id}">${en ? "Book" : "Reservar"} <span class="visually-hidden">${escape(service.name[lang])}</span></a></article>`;
}

export function categoryPage(category, lang, descriptions = new Map()) {
  const paths = categoryPaths(category);
  const c = category[lang];
  const url = domain + paths[lang];
  const title = c.title + " | María Hesed";
  const nav = catalogNavigation(lang, category.id);
  const services = catalog.filter(service => service.category === category.id);
  const graph = {
    "@context": "https://schema.org", "@graph": [business, {
      "@type": "CollectionPage", "@id": url, url, name: title, description: c.description, inLanguage: lang, breadcrumb: {"@id":nav.breadcrumb["@id"]},
      about: { "@id": business["@id"] }, mainEntity: {
        "@type": "ItemList", itemListElement: services.map((service, index) => ({
          "@type": "ListItem", position: index + 1, item: {
            "@type": "Service", "@id": url + "#" + service.id, name: service.name[lang], provider: { "@id": business["@id"] },
            offers: (service.options || [service]).filter(item => item.price != null).map(item => ({
              "@type": "Offer", name: item.name[lang], url: domain + booking[lang] + "?service=" + service.id,
              ...(item.from ? { priceSpecification: { "@type": "PriceSpecification", minPrice: servicePricing(item.price).price, priceCurrency: "USD" } } : { price: servicePricing(item.price).price, priceCurrency: "USD" }),
            })),
          },
        })),
      },
    },nav.breadcrumb],
  };
  const cover = category.id === "corporal"
    ? `<a class="intro__journey" href="${home[lang]}#maderoterapia"><img src="/img/madera-luz-corte-h.webp" alt="" width="1440" height="810"><span>${lang === "en" ? "See wood therapy in 3D" : "Ver la maderoterapia en 3D"}</span></a>`
    : `<img src="/img/${category.image}.webp" alt="${escape(c.alt)}" width="480" height="360">`;
  const other = lang === "es" ? "en" : "es";
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title><meta name="description" content="${escape(c.description)}"><link rel="canonical" href="${url}">${alternateTags(paths)}<meta name="robots" content="index,follow,max-image-preview:large">
<meta property="og:type" content="website"><meta property="og:locale" content="${lang}_US"><meta property="og:title" content="${escape(title)}"><meta property="og:description" content="${escape(c.description)}"><meta property="og:url" content="${url}"><meta property="og:image" content="${domain}/img/${category.image}.webp"><meta property="og:image:alt" content="${escape(c.alt)}"><meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="/maria-hesed-icon.png" type="image/png"><link rel="stylesheet" href="/marca.css"><link rel="stylesheet" href="/studio-fonts.css"><link rel="stylesheet" href="/catalogo.css"><script type="application/ld+json">${JSON.stringify(graph).replaceAll("<", "\\u003c")}</script></head>
<body class="studio-page"><header><a class="brand" href="${home[lang]}"><img class="studio-logo" src="/maria-hesed-mark.webp" alt="${business.name}" width="990" height="571"></a><a href="${paths[other]}" hreflang="${other}" lang="${other}">${other === "en" ? "English" : "Español"}</a></header>
<main>${nav.trail}<div class="intro"><div><h1>${escape(c.title)}</h1><p>${escape(c.description)}</p></div>${cover}</div>
<div class="services">${services.map(service => serviceRow(service, lang, descriptions)).join("\n")}</div>
<section class="guide"><h2>${escape(c.heading)}</h2>${c.paragraphs.map(p => `<p>${escape(p)}</p>`).join("\n")}<a href="${home[lang]}#servicios">${lang === "en" ? "Explore all treatments" : "Explorar todos los tratamientos"}</a></section>${nav.related}</main>
<footer><a href="${home[lang]}">${business.name}</a><span>West Miami 33144</span><a href="tel:${STUDIO_PHONE_E164}">${STUDIO_PHONE_LOCAL}</a></footer>${whatsappFloat(lang)}</body></html>`;
}
