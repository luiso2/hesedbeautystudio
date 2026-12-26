import catalog from "../src/booking-catalog.json" with { type: "json" };
import { servicePricing } from "../src/promotion.js";
import { alternateTags, booking, business, domain, home, priceMarkup, woodPaths } from "./search-html.mjs";

import { catalogNavigation } from "./search-navigation.mjs";

const treatment = catalog.find(item => item.id === "maderoterapia-corporal");
const escaped = value => String(value).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const picture = "/img/maderoterapia-rodillos-abdomen-poster.webp";
const copy = {
  es: {
    label: "Maderoterapia", title: "Maderoterapia en Miami | María Hesed · West Miami",
    heading: "Maderoterapia corporal en Miami",
    description: "Maderoterapia con rodillos de madera en María Hesed, West Miami 33144. Conoce el precio por sesión y solicita tu cita en español o inglés.",
    intro: "En María Hesed · Aesthetic Studio, en West Miami, la maderoterapia es un masaje corporal con rodillos y otros instrumentos de madera. Puedes solicitar una sesión individual o consultar por un paquete.",
    imageAlt: "Rodillo de madera durante una sesión corporal en el estudio de María Hesed",
    book: "Solicitar cita de maderoterapia", contact: "Preguntar por WhatsApp",
    session: "Precio de una sesión", details: "Qué esperar en tu primera visita",
    paragraphs: [
      "Antes de empezar, dile a María qué zona quieres trabajar y si prefieres una presión más suave. Durante la sesión se usan instrumentos de madera con distintos movimientos y se ajusta la presión según cómo te sientas.",
      "Si estás comparando opciones: la maderoterapia utiliza instrumentos de madera; el drenaje linfático manual es un servicio separado del menú. Puedes preguntarle a María por las diferencias antes de elegir.",
      "Atendemos en West Miami, FL 33144. Al reservar, eliges tu fecha y hora preferidas y ves el depósito antes de continuar. Espera la confirmación del estudio antes de desplazarte. Si te interesan varias sesiones, consulta el precio y las condiciones del paquete por separado.",
    ],
    all: "Ver otros tratamientos corporales", allPath: "/tratamientos/corporales", home: "Inicio",
  },
  en: {
    label: "Wood therapy", title: "Wood Therapy in Miami | María Hesed · West Miami",
    heading: "Body wood therapy in Miami",
    description: "Find body wood therapy at María Hesed in West Miami, FL 33144. See the single-session price and request your appointment in English or Spanish.",
    intro: "At María Hesed Aesthetic Studio in West Miami, wood therapy is a body massage that uses wooden rollers and other wooden tools. You can request a single session or ask about a package.",
    imageAlt: "Wooden roller used during a body treatment at María Hesed Aesthetic Studio",
    book: "Request a wood therapy appointment", contact: "Ask us on WhatsApp",
    session: "Single-session price", details: "What to expect at your first visit",
    paragraphs: [
      "Before the session, tell María which area you want to focus on and if you prefer lighter pressure. The studio uses several movements with wooden tools and adjusts the pressure for your comfort.",
      "If you are comparing services, wood therapy uses wooden tools; manual lymphatic drainage is a separate treatment on the menu. Ask María about the difference before choosing.",
      "The studio is in West Miami, FL 33144. The booking form lets you choose a preferred time and shows the deposit before you proceed. Wait for the studio to confirm the appointment before traveling. For multiple sessions, ask for the package price and terms separately.",
    ],
    all: "See other body treatments", allPath: "/en/treatments/body-treatments", home: "Home",
  },
};

export function woodTherapyPage(lang) {
  const c = copy[lang];
  const alt = lang === "es" ? "en" : "es";
  const canonical = domain + woodPaths[lang];
  const request = booking[lang] + "?service=" + treatment.id;
  const quote = servicePricing(treatment.price);
  const nav = catalogNavigation(lang, "wood");
  const graph = {
    "@context": "https://schema.org",
    "@graph": [
      business,
      { "@type": "Service", "@id": canonical + "#servicio", url: canonical, name: c.heading, description: c.description, image: domain + picture,
        provider: { "@id": business["@id"] }, areaServed: { "@type": "City", name: "West Miami" },
        offers: { "@type": "Offer", price: quote.price, priceCurrency: "USD", url: domain + request } },
      nav.breadcrumb,
    ],
  };
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escaped(c.title)}</title><meta name="description" content="${escaped(c.description)}"><meta name="robots" content="index,follow,max-image-preview:large">
<link rel="canonical" href="${canonical}">${alternateTags(woodPaths)}
<meta property="og:type" content="website"><meta property="og:title" content="${escaped(c.title)}"><meta property="og:description" content="${escaped(c.description)}"><meta property="og:url" content="${canonical}"><meta property="og:image" content="${domain + picture}"><meta property="og:image:alt" content="${escaped(c.imageAlt)}">
<link rel="icon" href="/maria-hesed-icon.png"><link rel="stylesheet" href="/marca.css"><link rel="stylesheet" href="/studio-fonts.css"><link rel="stylesheet" href="/catalogo.css">
<script type="application/ld+json">${JSON.stringify(graph).replaceAll("<", "\\u003c")}</script></head>
<body class="studio-page"><header><a class="brand" href="${home[lang]}"><img class="studio-logo" src="/maria-hesed-mark.webp" alt="María Hesed · Aesthetic Studio" width="990" height="571"></a><a href="${woodPaths[alt]}" hreflang="${alt}" lang="${alt}">${alt === "en" ? "English" : "Español"}</a></header>
<main>${nav.trail}<section class="intro"><div><h1>${escaped(c.heading)}</h1><p>${escaped(c.intro)}</p>
<p class="price">${escaped(c.session)}: ${priceMarkup(treatment.price)}</p>
<a class="book" href="${request}">${escaped(c.book)}</a></div>
<img src="${picture}" alt="${escaped(c.imageAlt)}" width="480" height="360" decoding="async"></section>
<section class="guide"><h2>${escaped(c.details)}</h2>${c.paragraphs.map(p => `<p>${escaped(p)}</p>`).join("")}
<p><a href="https://wa.me/13048505513?text=Hola%2C%20quiero%20informaci%C3%B3n%20y%20agendar%20una%20cita%20en%20Mar%C3%ADa%20Hesed" target="_blank" rel="noopener noreferrer">${escaped(c.contact)}</a></p>
<p><a href="${c.allPath}">${escaped(c.all)}</a></p></section>${nav.related}</main>
<footer><a href="${home[lang]}">María Hesed · Aesthetic Studio</a><span>West Miami, FL 33144</span><a href="tel:+13048505513">(304) 850-5513</a></footer><a class="wa-float" href="https://wa.me/13048505513?text=Hola%2C%20quiero%20informaci%C3%B3n%20y%20agendar%20una%20cita%20en%20Mar%C3%ADa%20Hesed" target="_blank" rel="noopener noreferrer" aria-label="Chatear por WhatsApp" title="WhatsApp">
  <svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor" aria-hidden="true" focusable="false"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 0 1-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 0 1-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 0 1 2.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0 0 12.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 0 0 5.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 0 0-3.48-8.413Z"/></svg>
</a></body></html>`;
}
