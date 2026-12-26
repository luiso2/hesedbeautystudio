import { withWhatsApp } from "./whatsapp-float.mjs";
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
  return withWhatsApp(`<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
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
<footer><a href="${home[lang]}">María Hesed · Aesthetic Studio</a><span>West Miami, FL 33144</span><a href="tel:+13048505513">(304) 850-5513</a></footer></body></html>`, lang);
}
