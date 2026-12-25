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
<footer><a href="${home[lang]}">${business.name}</a><span>West Miami 33144</span><a href="tel:+13048505513">(304) 850-5513</a><a href="https://www.merktop.com">Powered by Merktop</a></footer><a class="wa-float" href="https://wa.me/13048505513?text=Hola%2C%20quiero%20informaci%C3%B3n%20y%20agendar%20una%20cita%20en%20Mar%C3%ADa%20Hesed" target="_blank" rel="noopener noreferrer" aria-label="Chatear por WhatsApp" title="WhatsApp">
  <svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor" aria-hidden="true" focusable="false"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 0 1-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 0 1-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 0 1 2.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0 0 12.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 0 0 5.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 0 0-3.48-8.413Z"/></svg>
</a></body></html>`;
}
