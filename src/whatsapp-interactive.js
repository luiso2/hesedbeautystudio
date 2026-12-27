// Tap-driven WhatsApp booking flow for María Hesed: interactive lists, reply buttons,
// native cta_url payment button, typing indicator and short luxury-concierge copy.
import catalog from "./booking-catalog.json" with { type: "json" };
import { cartTotals, STANDARD_DEPOSIT_CENTS } from "./booking-cart.js";
import { bookingTerms } from "./booking-terms.js";
import { validEmail } from "./booking-email.js";
import { usdPrice } from "./promotion.js";
import {
  cartDurationMinutes,
  getAvailableSlots,
  loadSchedule,
  miamiNowParts,
} from "./whatsapp-availability.js";
import {
  isConsultOnlyItem,
  nextDiscountTier,
  normalizeDiscountTier,
  priceWithDiscount,
  resolveCartWithDiscount,
} from "./whatsapp-pricing.js";
import { serviceMediaPayload } from "./whatsapp-media.js";
import { normalizePhone, resolveSecret } from "./whatsapp-outbox.js";

const GRAPH_VERSION = "v21.0";
const DEFAULT_PHONE_NUMBER_ID = "1533339776526149";

export const LIMITS = {
  replyButtonTitle: 20,
  replyButtons: 3,
  listButton: 20,
  rowTitle: 24,
  rowDescription: 72,
  rows: 10,
  sectionTitle: 24,
  ctaDisplayText: 20,
  header: 60,
  footer: 60,
  body: 1024,
};

export function clip(text, max) {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  if ([...s].length <= max) return s;
  const chars = [...s];
  return chars.slice(0, Math.max(1, max - 1)).join("").trimEnd() + "…";
}

// ---------------------------------------------------------------- copy

const SLANG = [
  [/[¡!]+/g, "."],
  [/\bqu[eé] onda\b/gi, ""],
  [/\b(?:c[oó]mo|qu[eé]) anda(?:s)?\b/gi, ""],
  [/\banda\b/gi, ""],
  [/\bs[uú]per\b/gi, "muy"],
  [/\bgenial\b/gi, "perfecto"],
  [/\b(?:wey|güey|bro|pana|vale)\b/gi, ""],
];

export function polishCopy(text) {
  let out = String(text ?? "");
  for (const [rx, rep] of SLANG) out = out.replace(rx, rep);
  return out
    .replace(/[ \t]+/g, " ")
    .replace(/\s+([.,])/g, "$1")
    .replace(/\.{2,}/g, ".")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function shortenCopy(text, max = 220) {
  const clean = polishCopy(text);
  if (clean.length <= max) return clean;
  const sentences = clean.match(/[^.?!\n]+[.?!]?/g) || [clean];
  let out = "";
  for (const s of sentences.slice(0, 3)) {
    if ((out + s).trim().length > max) break;
    out = (out + " " + s.trim()).trim();
  }
  return out || clip(clean, max);
}

export function firstName(name) {
  const first = String(name || "").trim().split(/\s+/)[0] || "";
  return first.replace(/[^\p{L}\p{M}'’-]/gu, "").slice(0, 30);
}

const MONTHS = {
  es: ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"],
  en: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
};
const WEEKDAYS = {
  es: ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"],
  en: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
};

export function formatDayLabel(dateStr, lang = "es") {
  const d = new Date(`${dateStr}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return dateStr;
  const l = lang === "en" ? "en" : "es";
  return `${WEEKDAYS[l][d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[l][d.getUTCMonth()]}`;
}

export function formatTimeLabel(hhmm) {
  const [h, m] = String(hhmm || "").split(":").map(Number);
  if (!Number.isFinite(h)) return String(hhmm || "");
  const suffix = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m || 0).padStart(2, "0")} ${suffix}`;
}

// ---------------------------------------------------------------- catalog groups

export const GROUPS = [
  { id: "faciales", es: "Faciales", en: "Facials", descEs: "Limpieza, hidratación y rejuvenecimiento", descEn: "Cleansing, hydration and rejuvenation" },
  { id: "masajes", es: "Masajes", en: "Massages", descEs: "Relajantes, piedras calientes y aromaterapia", descEn: "Relaxing, hot stones and aromatherapy" },
  { id: "corporal", es: "Corporal", en: "Body", descEs: "Maderoterapia, drenaje y moldeado", descEn: "Wood therapy, drainage and sculpting" },
  { id: "fibroblast", es: "Fibroblast y Plasma", en: "Fibroblast & Plasma", descEs: "Reafirmación por zonas", descEn: "Skin tightening by area" },
  { id: "cejas", es: "Cejas y pestañas", en: "Brows & lashes", descEs: "Diseño, laminado y lifting", descEn: "Design, lamination and lifting" },
  { id: "depilacion", es: "Depilación con cera", en: "Waxing", descEs: "Rostro y cuerpo por zonas", descEn: "Face and body by area" },
];

export function groupOfService(service) {
  if (!service) return null;
  if (service.id === "depilacion-cera") return "depilacion";
  if (service.category === "cejas") return "cejas";
  if (service.category === "corporal") return service.id.startsWith("masaje-") ? "masajes" : "corporal";
  if (service.category === "facial") return "faciales";
  return service.category;
}

function servicesInGroup(groupId) {
  return catalog.filter((s) => groupOfService(s) === groupId);
}

// A "choice" is a bookable unit: service, or service + option.
function choicesInGroup(groupId) {
  const out = [];
  for (const s of servicesInGroup(groupId)) {
    if (s.options?.length && s.id !== "depilacion-cera" && s.category !== "fibroblast") {
      // duration-style options are chosen in a second step
      out.push({ service: s, option: null, hasOptions: true });
    } else if (s.options?.length) {
      for (const o of s.options) out.push({ service: s, option: o, hasOptions: false });
    } else {
      out.push({ service: s, option: null, hasOptions: false });
    }
  }
  return out;
}

function choiceName(choice, lang) {
  const s = choice.service.name[lang] || choice.service.name.es;
  if (!choice.option) return s;
  const o = choice.option.name[lang] || choice.option.name.es;
  if (choice.service.id === "depilacion-cera") return `${lang === "en" ? "Waxing" : "Cera"} ${o}`;
  if (choice.service.optionType === "duration") return `${s} ${o}`;
  return `${s.replace(/\s*·.*$/, "")}: ${o}`;
}

function choicePrice(choice, tier) {
  const base = choice.option ? choice.option.price : choice.service.price;
  if (base == null) return null;
  return priceWithDiscount(base, tier).price;
}

function priceLabel(choice, tier, lang) {
  const p = choicePrice(choice, tier);
  if (p == null) return lang === "en" ? "Price on request" : "Consultar precio";
  const from = (choice.option ? choice.option.from : choice.service.from) ? (lang === "en" ? "from " : "desde ") : "";
  return from + usdPrice(p);
}

// ---------------------------------------------------------------- payload builders

export function listMessage(to, { body, button, sections, header, footer }) {
  let remaining = LIMITS.rows;
  const safeSections = [];
  for (const section of sections) {
    if (remaining <= 0) break;
    const rows = section.rows.slice(0, remaining).map((r) => {
      const row = { id: String(r.id).slice(0, 200), title: clip(r.title, LIMITS.rowTitle) || "Opción" };
      if (r.description) row.description = clip(r.description, LIMITS.rowDescription);
      return row;
    });
    if (!rows.length) continue;
    remaining -= rows.length;
    const sec = { rows };
    if (section.title) sec.title = clip(section.title, LIMITS.sectionTitle);
    safeSections.push(sec);
  }
  const interactive = {
    type: "list",
    body: { text: clip(body, LIMITS.body) },
    action: { button: clip(button, LIMITS.listButton), sections: safeSections },
  };
  if (header) interactive.header = { type: "text", text: clip(header, LIMITS.header) };
  if (footer) interactive.footer = { text: clip(footer, LIMITS.footer) };
  return { messaging_product: "whatsapp", recipient_type: "individual", to: normalizePhone(to), type: "interactive", interactive };
}

export function buttonsMessage(to, { body, buttons, footer }) {
  const interactive = {
    type: "button",
    body: { text: clip(body, LIMITS.body) },
    action: {
      buttons: buttons.slice(0, LIMITS.replyButtons).map((b) => ({
        type: "reply",
        reply: { id: String(b.id).slice(0, 256), title: clip(b.title, LIMITS.replyButtonTitle) },
      })),
    },
  };
  if (footer) interactive.footer = { text: clip(footer, LIMITS.footer) };
  return { messaging_product: "whatsapp", recipient_type: "individual", to: normalizePhone(to), type: "interactive", interactive };
}

// Local metadata survives payload sanitization (object spread) but is never serialized to Meta.
const PAYMENT_LANGUAGE = Symbol("paymentLanguage");

export function ctaUrlMessage(to, { header, body, footer, displayText, url }) {
  const interactive = {
    type: "cta_url",
    body: { text: clip(body, LIMITS.body) },
    action: { name: "cta_url", parameters: { display_text: clip(displayText, LIMITS.ctaDisplayText), url } },
  };
  if (header) interactive.header = { type: "text", text: clip(header, LIMITS.header) };
  if (footer) interactive.footer = { text: clip(footer, LIMITS.footer) };
  return { messaging_product: "whatsapp", recipient_type: "individual", to: normalizePhone(to), type: "interactive", interactive };
}

export function textMessage(to, body) {
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: normalizePhone(to),
    type: "text",
    text: { preview_url: false, body: String(body || "").slice(0, 4096) },
  };
}

async function graphPost(env, payload, send) {
  const token = await resolveSecret(env.WHATSAPP_ACCESS_TOKEN);
  const phoneNumberId = env.WHATSAPP_PHONE_NUMBER_ID || DEFAULT_PHONE_NUMBER_ID;
  if (!token || !phoneNumberId) return { ok: false, code: "not_configured" };
  const response = await send(`https://graph.facebook.com/${GRAPH_VERSION}/${phoneNumberId}/messages`, {
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(10000),
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    return { ok: false, code: `provider_${response.status}`, metaCode: data?.error?.code, error: data?.error?.message || `http_${response.status}` };
  }
  return { ok: true, id: data?.messages?.[0]?.id };
}

export async function sendWhatsAppPayload(env, payload, send = fetch) {
  try {
    const res = await graphPost(env, payload, send);
    if (!res.ok && payload.type === "interactive") {
      console.error(JSON.stringify({ event: "wa_interactive_rejected", code: res.code, metaCode: res.metaCode, type: payload.interactive?.type }));
      // Graceful fallback: plain text so the client is never left without an answer.
      const body = payload.interactive?.body?.text || "";
      // Keep signed checkout links behind a native button, even on delivery failure.
      const url = payload.interactive?.action?.parameters?.url;
      const checkout = payload[PAYMENT_LANGUAGE] || /\/pay\/d\/|\/checkout\b|\/\/payments\.merktop\.com\//i.test(url || "");
      const retry = url && checkout
        ? (payload[PAYMENT_LANGUAGE] === "en" || /^pay\b/i.test(payload.interactive.action.parameters.display_text)
          ? " Reply “pay” to request the payment button again."
          : " Escribe “pagar” para solicitar el botón de pago otra vez.")
        : url ? "\n" + url : "";
      return await graphPost(env, textMessage(payload.to, body + retry), send);
    }
    return res;
  } catch (err) {
    return { ok: false, code: "network", error: String(err?.message || err).slice(0, 160) };
  }
}

export async function sendTypingIndicator(env, messageId, send = fetch) {
  if (!messageId) return { ok: false, code: "missing_message_id" };
  try {
    const token = await resolveSecret(env.WHATSAPP_ACCESS_TOKEN);
    const phoneNumberId = env.WHATSAPP_PHONE_NUMBER_ID || DEFAULT_PHONE_NUMBER_ID;
    if (!token || !phoneNumberId) return { ok: false, code: "not_configured" };
    const response = await send(`https://graph.facebook.com/${GRAPH_VERSION}/${phoneNumberId}/messages`, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        status: "read",
        message_id: messageId,
        typing_indicator: { type: "text" },
      }),
    });
    if (!response.ok) {
      console.error(JSON.stringify({ event: "wa_typing_indicator_rejected", status: response.status }));
      return { ok: false, code: `provider_${response.status}` };
    }
    return { ok: true };
  } catch {
    console.error(JSON.stringify({ event: "wa_typing_indicator_failed", reason: "network" }));
    return { ok: false, code: "network" };
  }
}

// ---------------------------------------------------------------- flow helpers

const MENU_WORDS = /^(hola|hello|hi|buenas|buenos d[ií]as|buenas tardes|buenas noches|men[uú]|menu|inicio|empezar|reservar|quiero reservar|cita|start|book|hey)[\s.!?]*$/i;

export function extractEmail(text) {
  const m = String(text || "").match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  return m && validEmail(m[0]) ? m[0] : null;
}

export function looksLikeName(text) {
  const t = String(text || "").trim();
  if (t.length < 2 || t.length > 80) return false;
  if (/[@\d]/.test(t)) return false;
  if (MENU_WORDS.test(t) || findGroupByText(t) || findChoiceByText(t)) return false;
  if (/\b(que|como|cuando|cuanto|donde|tienen|quiero|precios?|deposito|ubicacion|direccion|cita|servicios?|gracias|si|no|what|can|do|is|how|where|price|deposit|address|thanks|yes)\b/.test(normalized(t))) return false;
  return /^[\p{L}\p{M}\s.'’-]+$/u.test(t) && t.split(/\s+/).length <= 6;
}

function normalized(text) {
  return String(text || "").toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
}

export function asksLocation(text) {
  const t = normalized(text);
  return /\b(direccion|ubicacion|ubicad[ao]s?|localizad[ao]s?|location|address|located|zip code|como llegar|directions|como llego)\b/.test(t) ||
    /\b(donde (?:estan|quedas?|se encuentran|esta el estudio|esta el local)|where (?:are you|is (?:the |your )?(?:studio|salon)))\s*[?!.]*$/.test(t);
}

function declinesBooking(t) {
  return /\b(no (?:quiero|deseo|voy a reservar|me agendes|me reserves|gracias|thanks)|no (?:reservar|agendar)|don['’]?t (?:want|book|schedule)|do not (?:want|book|schedule))\b/.test(t);
}

function findOption(service, text) {
  if (service.optionType === "duration") {
    const minutes = text.match(/\b(60|90)\b/)?.[1];
    return service.options.find(o => o.id === minutes + "-min");
  }
  // Prefer "full bikini" over the shorter overlapping "bikini" option.
  let best;
  let length = 0;
  for (const option of service.options || []) {
    for (const name of Object.values(option.name)) {
      const label = normalized(name).split(" (")[0];
      if (label.length > length && text.includes(label)) {
        best = option;
        length = label.length;
      }
    }
  }
  return best;
}

function findChoiceByText(text) {
  const t = normalized(text);
  let best = null;
  for (const service of catalog) {
    for (const name of Object.values(service.name)) {
      const n = normalized(name).split(/ \+ | \(| · /)[0];
      if (n.length < 5 || !t.includes(n) || n.length <= (best?.len || 0)) continue;
      const option = findOption(service, t);
      best = { service, option, hasOptions: Boolean(service.options?.length && !option), len: n.length };
    }
  }
  if (!best && /\b(depilacion|cera)\b/.test(t)) {
    const service = catalog.find(s => s.id === "depilacion-cera");
    const option = findOption(service, t);
    if (option) return { service, option, hasOptions: false };
  }
  return best;
}

// Only infer a topic from customer turns. A list of suggestions isn't a selection.
function recentTopic(history, currentChoice) {
  // A duration or area may have been specified in a separate follow-up.
  const followups = [];
  const withOption = choice => {
    if (!choice) return {};
    for (const text of followups) {
      const option = findOption(choice.service, text);
      if (option) return { choice: { service: choice.service, option, hasOptions: false } };
    }
    return { choice };
  };
  for (const { role, content } of history.slice().reverse()) {
    if (role !== "user" || declinesBooking(normalized(content))) continue;
    const [kind, serviceId, optionId] = content.split(":");
    if (kind === "svc" || kind === "opt") return withOption(choiceFromItem({ serviceId, optionId }));
    if (["slot", "time", "day", "more", "tpage", "pay"].includes(kind)) return withOption(currentChoice);
    if (kind === "cat" || kind === "page") return { group: serviceId };
    if (kind === "menu") return {};
    const choice = findChoiceByText(content);
    if (choice) return withOption(choice);
    const group = findGroupByText(content);
    if (group) return { group };
    followups.push(normalized(content));
  }
  return withOption(currentChoice);
}

function findGroupByText(text) {
  const t = String(text || "").toLowerCase();
  if (/\bmasaj|massage/.test(t)) return "masajes";
  if (/facial/.test(t)) return "faciales";
  if (/maderoterapia|corporal|drenaje|body|moldea/.test(t)) return "corporal";
  if (/fibroblast|plasma/.test(t)) return "fibroblast";
  if (/depilaci|cera|wax/.test(t)) return "depilacion";
  if (/cejas|pesta|brow|lash/.test(t)) return "cejas";
  return null;
}

function itemFor(choice) {
  const item = { serviceId: choice.service.id };
  if (choice.option) item.optionId = choice.option.id;
  else if (choice.service.options?.length && choice.service.defaultOptionId) item.optionId = choice.service.defaultOptionId;
  return item;
}

function choiceFromItem(item) {
  const service = catalog.find((s) => s.id === item?.serviceId);
  if (!service) return null;
  const option = item?.optionId ? service.options?.find((o) => o.id === item.optionId) || null : null;
  return { service, option, hasOptions: Boolean(service.options?.length && !option) };
}

export function categoryListPayload(to, { lang, name, tier, intro }) {
  const en = lang === "en";
  const first = firstName(name);
  const body = intro || (en
    ? `${first ? `Hello ${first}, welcome` : "Welcome"} to María Hesed. Please choose a category to begin.`
    : `${first ? `Hola ${first}, bienvenida` : "Bienvenida"} a María Hesed. Elige una categoría para comenzar.`);
  return listMessage(to, {
    body,
    button: en ? "View categories" : "Ver categorías",
    footer: en ? "West Miami, FL 33144" : `Promoción de ${tier}% incluida · West Miami`,
    sections: [{
      title: en ? "Categories" : "Categorías",
      rows: GROUPS.map((g) => ({
        id: `cat:${g.id}`,
        title: en ? g.en : g.es,
        description: en ? g.descEn : g.descEs,
      })),
    }],
  });
}

export function servicesListPayload(to, { lang, groupId, tier, page = 0, intro }) {
  const en = lang === "en";
  const group = GROUPS.find((g) => g.id === groupId) || GROUPS[0];
  const choices = choicesInGroup(group.id);
  const perPage = choices.length > LIMITS.rows ? LIMITS.rows - 1 : LIMITS.rows;
  const pages = Math.ceil(choices.length / perPage);
  const p = Math.min(Math.max(0, page), pages - 1);
  const slice = choices.slice(p * perPage, p * perPage + perPage);
  const rows = slice.map((c) => {
    const full = choiceName(c, lang);
    const price = c.hasOptions
      ? (en ? "Choose duration" : "Elige duración")
      : priceLabel(c, tier, lang);
    const id = c.option ? `svc:${c.service.id}:${c.option.id}` : `svc:${c.service.id}`;
    return { id, title: full, description: `${full} · ${price}` };
  });
  if (pages > 1) {
    const next = (p + 1) % pages;
    rows.push({
      id: `page:${group.id}:${next}`,
      title: en ? "More options" : "Ver más opciones",
      description: en ? `Page ${next + 1} of ${pages}` : `Página ${next + 1} de ${pages}`,
    });
  }
  return listMessage(to, {
    body: intro || (en ? `These are our ${group.en} treatments.` : `Estos son nuestros tratamientos de ${group.es}.`),
    button: en ? "Choose service" : "Elegir servicio",
    sections: [{ title: en ? group.en : group.es, rows }],
  });
}

export function optionsListPayload(to, { lang, service, tier, showPrices = false }) {
  const en = lang === "en";
  const rows = service.options.map((o) => {
    const c = { service, option: o };
    return {
      id: `opt:${service.id}:${o.id}`,
      title: o.name[lang] || o.name.es,
      description: `${service.name[lang] || service.name.es} · ${o.name[lang] || o.name.es} · ${priceLabel(c, tier, lang)}`,
    };
  });
  return listMessage(to, {
    body: showPrices
      ? service.name[lang] + ": " + service.options.map(o => o.name[lang] + " " + priceLabel({ service, option: o }, tier, lang)).join(" · ")
      : en ? "Please choose the duration." : "Elige la duración que prefieras.",
    button: en ? "Choose option" : "Elegir opción",
    sections: [{ title: clip(service.name[lang] || service.name.es, 24), rows }],
  });
}

export function daysListPayload(to, { lang, days, serviceLabel }) {
  const en = lang === "en";
  return listMessage(to, {
    body: en
      ? `These are the available days${serviceLabel ? ` for ${serviceLabel}` : ""}.`
      : `Estos son los días disponibles${serviceLabel ? ` para ${serviceLabel}` : ""}.`,
    button: en ? "Choose day" : "Elegir día",
    sections: [{
      title: en ? "Available days" : "Días disponibles",
      rows: days.slice(0, LIMITS.rows).map((d) => ({
        id: `day:${d.date}`,
        title: formatDayLabel(d.date, lang),
        description: en ? `${d.slots.length} times available` : `${d.slots.length} horarios disponibles`,
      })),
    }],
  });
}

export function timesListPayload(to, { lang, date, slots, page = 0 }) {
  const en = lang === "en";
  const perPage = slots.length > LIMITS.rows ? LIMITS.rows - 1 : LIMITS.rows;
  const pages = Math.ceil(slots.length / perPage);
  const p = Math.min(Math.max(0, page), Math.max(0, pages - 1));
  const slice = slots.slice(p * perPage, p * perPage + perPage);
  const toRow = (s) => ({ id: `time:${s}`, title: formatTimeLabel(s) });
  let sections;
  if (pages === 1 && slice.length > 6) {
    const morning = slice.filter((s) => Number(s.slice(0, 2)) < 12).map(toRow);
    const afternoon = slice.filter((s) => Number(s.slice(0, 2)) >= 12).map(toRow);
    sections = [];
    if (morning.length) sections.push({ title: en ? "Morning" : "Mañana", rows: morning });
    if (afternoon.length) sections.push({ title: en ? "Afternoon" : "Tarde", rows: afternoon });
  } else {
    sections = [{ title: en ? "Available times" : "Horarios", rows: slice.map(toRow) }];
    if (pages > 1) {
      const next = (p + 1) % pages;
      sections[0].rows.push({ id: `tpage:${date}:${next}`, title: en ? "More times" : "Ver más horarios" });
    }
  }
  return listMessage(to, {
    body: en ? `Available times for ${formatDayLabel(date, lang)}.` : `Horarios disponibles para el ${formatDayLabel(date, lang)}.`,
    button: en ? "Choose time" : "Elegir hora",
    sections,
  });
}

export const SLOTS_PER_PAGE = 9;

/**
 * One compact list: sections are days, rows are open slots. One tap sets date AND time.
 * Up to 9 slots per page plus "Ver más horarios" when later slots exist (max 10 rows).
 */
export function slotsListPayload(to, { lang, slots, page = 0, intro, rescheduleId }) {
  const en = lang === "en";
  const suffix = rescheduleId ? ":" + rescheduleId : "";
  const pages = Math.max(1, Math.ceil(slots.length / SLOTS_PER_PAGE));
  const p = Math.min(Math.max(0, page), pages - 1);
  const slice = slots.slice(p * SLOTS_PER_PAGE, p * SLOTS_PER_PAGE + SLOTS_PER_PAGE);
  const sections = [];
  for (const slot of slice) {
    const title = formatDayLabel(slot.date, lang);
    let section = sections.find((x) => x.date === slot.date);
    if (!section) {
      section = { date: slot.date, title, rows: [] };
      sections.push(section);
    }
    section.rows.push({
      id: "slot:" + slot.date + ":" + slot.time + suffix,
      title: formatTimeLabel(slot.time),
      description: title + " · " + formatTimeLabel(slot.time),
    });
  }
  if (pages > 1) {
    const next = (p + 1) % pages;
    const more = { id: "more:" + next + suffix, title: en ? "More times" : "Ver más horarios", description: en ? "Page " + (next + 1) + " of " + pages : "Página " + (next + 1) + " de " + pages };
    if (sections.length) sections[sections.length - 1].rows.push(more);
    else sections.push({ rows: [more] });
  }
  return listMessage(to, {
    body: intro || (en ? "Choose your day and time in one tap." : "Elige tu día y hora en un solo toque."),
    button: en ? "Choose day & time" : "Elegir día y hora",
    sections: sections.map(({ title, rows }) => ({ title, rows })),
  });
}

export async function collectOpenSlots(db, durationMinutes, now, { maxDays = 10, horizonDays = 21 } = {}) {
  const out = [];
  const start = miamiNowParts(now).date;
  const base = new Date(start + "T12:00:00Z");
  let daysFound = 0;
  for (let offset = 0; offset < horizonDays && daysFound < maxDays; offset++) {
    const d = new Date(base);
    d.setUTCDate(base.getUTCDate() + offset);
    const iso = d.toISOString().slice(0, 10);
    const res = await getAvailableSlots(db, iso, durationMinutes, now);
    if (res.open && res.slots.length) {
      daysFound++;
      for (const time of res.slots) out.push({ date: iso, time });
    }
  }
  return out;
}

export function paymentPayload(to, { lang, name, serviceLabel, date, time, depositCents, totalCents, tier, url, estimated }) {
  const en = lang === "en";
  const first = firstName(name);
  const deposit = usdPrice(depositCents / 100);
  const total = totalCents != null ? usdPrice(totalCents / 100) : null;
  const when = `${formatDayLabel(date, lang)}, ${formatTimeLabel(time)}`;
  let body;
  if (en) {
    body = `${first ? first + ", your" : "Your"} appointment for ${serviceLabel} on ${when} is ready. Deposit: ${deposit}${total ? ` (total ${estimated ? "from " : ""}${total} with ${tier}% off)` : ""}.`;
  } else {
    body = `${first ? first + ", tu" : "Tu"} cita para ${serviceLabel} el ${when} está lista. Depósito: ${deposit}${total ? ` (total ${estimated ? "desde " : ""}${total} con ${tier}% dto)` : ""}.`;
  }
  const display = clip(en ? `Pay deposit ${deposit}` : `Pagar depósito ${deposit}`, LIMITS.ctaDisplayText);
  const payload = ctaUrlMessage(to, {
    header: en ? "Confirm your booking" : "Confirma tu reserva",
    body,
    footer: en
      ? "By paying you accept the booking terms. Address sent after deposit."
      : "Al pagar aceptas las condiciones de reserva. Dirección al confirmar.",
    displayText: display.length <= LIMITS.ctaDisplayText ? display : (en ? "Pay deposit" : "Pagar depósito"),
    url,
  });
  payload[PAYMENT_LANGUAGE] = lang;
  return payload;
}

export function consultPayload(to, { lang, serviceLabel }) {
  const en = lang === "en";
  return buttonsMessage(to, {
    body: en
      ? `${serviceLabel} is quoted personally by María at +1 304 850 5513. You may also choose another treatment.`
      : `${serviceLabel} lo cotiza María personalmente al +1 304 850 5513. También puedes elegir otro tratamiento.`,
    buttons: [
      { id: "menu:categories", title: en ? "See services" : "Ver servicios" },
    ],
  });
}


const WEEKDAY_INDEX = { domingo: 0, sunday: 0, lunes: 1, monday: 1, martes: 2, tuesday: 2, "miércoles": 3, miercoles: 3, wednesday: 3, jueves: 4, thursday: 4, viernes: 5, friday: 5, "sábado": 6, sabado: 6, saturday: 6 };

export function parseRequestedMoment(text, now = new Date()) {
  const t = String(text || "").toLowerCase();
  const today = miamiNowParts(now).date;
  const base = new Date(today + "T12:00:00Z");
  const iso = (d) => d.toISOString().slice(0, 10);
  let date = null;
  if (/\bpasado ma[ñn]ana\b/.test(t)) { const d = new Date(base); d.setUTCDate(d.getUTCDate() + 2); date = iso(d); }
  else if (/\bma[ñn]ana\b|\btomorrow\b/.test(t)) { const d = new Date(base); d.setUTCDate(d.getUTCDate() + 1); date = iso(d); }
  else if (/\bhoy\b|\btoday\b/.test(t)) date = today;
  else {
    const isoMatch = t.match(/\b(\d{4}-\d{2}-\d{2})\b/);
    if (isoMatch) date = isoMatch[1];
    else {
      for (const [word, idx] of Object.entries(WEEKDAY_INDEX)) {
        if (new RegExp("\\b" + word + "\\b").test(t)) {
          const d = new Date(base);
          const diff = (idx - d.getUTCDay() + 7) % 7 || 7;
          d.setUTCDate(d.getUTCDate() + diff);
          date = iso(d);
          break;
        }
      }
      const dm = t.match(/\b(?:el |día |dia )?(\d{1,2})\s+de\s+(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)\b/);
      if (!date && dm) {
        const months = ["enero","febrero","marzo","abril","mayo","junio","julio","agosto","septiembre","octubre","noviembre","diciembre"];
        let year = Number(today.slice(0, 4));
        const month = months.indexOf(dm[2]) + 1;
        if (month < Number(today.slice(5, 7))) year++;
        date = year + "-" + String(month).padStart(2, "0") + "-" + String(dm[1]).padStart(2, "0");
      }
    }
  }
  let time = null;
  const tm = t.match(/\b(?:a las |las |at )?(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)\b/) || t.match(/\b(?:a las|las|at)\s+(\d{1,2})(?::(\d{2}))?\b/);
  if (tm) {
    let h = Number(tm[1]);
    const m = Number(tm[2] || 0);
    const ap = (tm[3] || "").replace(/\./g, "");
    if (m > 59 || (ap && (h < 1 || h > 12))) return null;
    if (ap === "pm" && h < 12) h += 12;
    if (ap === "am" && h === 12) h = 0;
    if (!ap && h >= 1 && h <= 7) h += 12;
    if (h >= 0 && h <= 23) time = String(h).padStart(2, "0") + ":" + String(m).padStart(2, "0");
  }
  const availabilityQuestion = /disponib|horario|\bagenda\b|available|availability|schedule|qu[eé] d[ií]as|what days|openings?|huecos?|hay (?:citas?|espacio)/.test(t);
  if (!date && !time && !availabilityQuestion) return null;
  return { date, time, availabilityQuestion };
}

// ---------------------------------------------------------------- main flow

/**
 * Returns { payloads: [...], patch: {...} } for tap-driven steps, or null to defer to the AI path.
 */
export async function runInteractiveFlow(env, input) {
  const {
    conv, text, replyId, lang, profileName, now, tier, hesitated, isPaid,
    createPayment, // async ({ items, date, time, name, email, tier }) => ({ bookingId, paymentUrl, totals })
  } = input;
  const db = env.BOOKINGS_DB;
  const to = conv.phone;
  const en = lang === "en";
  const state = String(conv.state || "browsing");
  const name = conv.customer_name || profileName || null;
  const email = conv.customer_email || null;
  const id = replyId || "";
  const trimmed = String(text || "").trim();

  const payloads = [];
  const patch = {};
  let items = input.items;
  const currentChoice = items.length ? choiceFromItem(items[0]) : null;
  const history = input.history || [];
  const previous = history.findLast(m => m.role === "assistant")?.content || "";
  const duration = () => cartDurationMinutes(items, 60);

  const showCategories = (intro) => payloads.push(categoryListPayload(to, { lang, name: patch.customer_name ?? name, tier: patch.discount_tier ?? tier, intro }));

  const showDays = async (its, page = 0) => {
    const dur = cartDurationMinutes(its, 60);
    const days = await collectOpenSlots(db, dur, now);
    const choice = its.length ? choiceFromItem(its[0]) : null;
    if (!days.length) {
      payloads.push(textMessage(to, en ? "We have no openings in the next days. María will contact you shortly." : "No hay días disponibles en los próximos días. María te contactará pronto."));
      return;
    }
    const serviceLabel = choice ? choiceName(choice, lang) : "";
    if (page === 0 && choice && state !== "flow_slots" && !String(state).startsWith("resched:")) {
      const media = serviceMediaPayload(to, choice.service.id, serviceLabel);
      if (media) payloads.push(media);
    }
    // Two-beat response: short "one moment" text, typing indicator + pause, then the list.
    if (page === 0) {
      const beats = en
        ? ["One moment, let me check the available schedule.", "Sure, let me look at the openings for you."]
        : ["Dame un segundo, déjame revisar la agenda disponible.", "Claro, déjame ver los horarios que tenemos disponibles."];
      const idx = Math.abs(Number(String(to).slice(-2)) || 0) % beats.length;
      payloads.push(textMessage(to, previous.includes(beats[idx]) ? beats[1 - idx] : beats[idx]));
      payloads.push({ type: "typing_pause", messageId: input.messageId || null });
    }
    payloads.push(slotsListPayload(to, {
      lang,
      slots: days,
      page,
      intro: en
        ? "Choose your day and time" + (serviceLabel ? " for " + serviceLabel : "") + "."
        : "Elige tu día y hora" + (serviceLabel ? " para " + serviceLabel : "") + ".",
    }));
    patch.state = "flow_slots";
  };

  const showTimes = async (date, page = 0) => {
    const avail = await getAvailableSlots(db, date, duration(), now);
    if (!avail.open || !avail.slots.length) {
      await showDays(items);
      return;
    }
    payloads.push(timesListPayload(to, { lang, date, slots: avail.slots, page }));
    patch.state = "flow_time";
  };

  const askDetailsOrPay = async (date, time) => {
    const nm = patch.customer_name ?? name;
    const em = patch.customer_email ?? email;
    if (!nm) {
      payloads.push(textMessage(to, en ? "May I have your full name, please?" : "¿Me indicas tu nombre completo, por favor?"));
      patch.state = "flow_name";
      return;
    }
    // Merktop Payments checkout collects the payer email; it arrives with deposit.paid.
    void em;
    await sendPayment(its0(), date, time, nm, null, patch.discount_tier ?? tier);
  };
  const its0 = () => (patch.items_json ? JSON.parse(patch.items_json) : items);

  async function sendPayment(its, date, time, nm, em, t) {
    try {
      const result = await createPayment({ items: its, date, time, name: nm, email: em, tier: t });
      const resolved = resolveCartWithDiscount(its, t);
      const choice = choiceFromItem(its[0]);
      const totals = result.totals;
      payloads.push(paymentPayload(to, {
        lang,
        name: nm,
        serviceLabel: choice ? choiceName(choice, lang) : resolved[0]?.name?.[lang] || "",
        date,
        time,
        depositCents: totals.depositCents,
        totalCents: totals.hasUnknown ? (totals.knownCents || null) : totals.knownCents,
        tier: t,
        url: result.paymentUrl,
        estimated: totals.estimated,
      }));
      patch.booking_id = result.bookingId;
      patch.payment_url = result.paymentUrl;
      patch.state = "awaiting_payment";
      patch.terms_accepted = 1;
    } catch (err) {
      console.error(JSON.stringify({ event: "wa_payment_link_error", message: String(err?.message || err).slice(0, 160) }));
      payloads.push(textMessage(to, en
        ? "The payment link is temporarily unavailable. Please try again in a few minutes or contact María at +1 304 850 5513."
        : "El link de pago no está disponible por el momento. Intenta en unos minutos o escribe a María al +1 304 850 5513."));
    }
  }

  const selectChoice = async (choice) => {
    if (choice.hasOptions) {
      patch.items_json = JSON.stringify([{ serviceId: choice.service.id }]);
      payloads.push(optionsListPayload(to, { lang, service: choice.service, tier }));
      patch.state = "flow_option";
      return;
    }
    const item = itemFor(choice);
    let resolved;
    try { resolved = resolveCartWithDiscount([item], tier); } catch { resolved = []; }
    if (!resolved.length) { showCategories(); return; }
    if (resolved.some(isConsultOnlyItem)) {
      payloads.push(consultPayload(to, { lang, serviceLabel: choiceName(choice, lang) }));
      patch.state = "flow_category";
      return;
    }
    patch.items_json = JSON.stringify([item]);
    patch.preferred_date = null;
    patch.preferred_time = null;
    await showDays([item]);
  };

  // Answer side questions before a guided step can consume the text as a name or slot.
  const t = normalized(trimmed);
  const mentioned = findChoiceByText(t);
  const group = findGroupByText(t);
  const topic = mentioned || group ? { choice: mentioned, group } : recentTopic(history, currentChoice);
  const option = topic.choice && findOption(topic.choice.service, t);
  const choice = option ? { service: topic.choice.service, option, hasOptions: false } : topic.choice;
  const moment = !id && parseRequestedMoment(trimmed, now);
  const inquiry = moment && (moment.availabilityQuestion || /[¿?]/.test(trimmed) || /\b(can i|could i|tienen|hay|puedo)\b/.test(t));
  const sameChoice = choice && choice.service.id === currentChoice?.service.id && choice.option?.id === currentChoice?.option?.id;
  if (moment?.time && !moment.date && state === "flow_time" && sameChoice) moment.date = conv.preferred_date;
  const booking = /\b(reservar|agendar|sacar cita|reserv[oa]|book|booking|make an appointment|quiero (?:una )?cita|need an appointment)\b/.test(t) || /^(?:una )?cita[.?]?$/.test(t);
  const price = /\b(precios?|costos?|cuanto (?:me )?(?:cuesta|vale|sale|es|cobran)|cuestan?|valor|prices?|costs?|how much|rates?)\b/.test(t)
    || /^(?:¿?y )?¿?cuanto\??$/.test(t)
    || (Boolean(option) && /US\$/.test(previous) && !booking && !moment)
    || (Boolean(option || mentioned || group) && !moment && !booking && /^(?:¿?y |and )/.test(t) && /US\$|precios?|prices?/i.test(previous));
  const payment = Boolean(input.pendingBooking && conv.payment_url);
  const answer = (body, buttons = []) => {
    payloads.push(buttons.length ? buttonsMessage(to, { body, buttons }) : textMessage(to, body));
    return { payloads, patch };
  };
  const viewTimes = (choice) => ({
    id: "svc:" + choice.service.id + (choice.option ? ":" + choice.option.id : ""),
    title: en ? "View times" : "Ver horarios",
  });
  const payButton = { id: "pay:resend", title: en ? "View payment" : "Ver pago" };
  if (!id && declinesBooking(t)) {
    return answer(en ? "Understood. I haven't made any changes." : "Entendido. No he hecho ningún cambio.");
  }
  if (!id) {
    if (/\b(reembols\w*|devolucion|devuelven|cancelacion|refund\w*|cancellation)\b/.test(t)) {
      const policy = bookingTerms[lang].refund;
      return answer(previous !== policy ? policy : en
        ? "For a change of mind, send María your name or booking reference on WhatsApp within 24 hours of payment. After that, the payment is nonrefundable."
        : "Por cambio de opinión, envía a María tu nombre o referencia por WhatsApp dentro de las 24 horas siguientes al pago. Después, el pago no es reembolsable.");
    }
    if (/\b(horarios? de (?:atencion|apertura|cierre|trabajo)|a que hora (?:abren|cierran)|cuando (?:abren|cierran)|que horarios? tienen|en que horario atienden|horas de atencion|hours|when (?:are you|do you) open|are you open|what time do you (?:open|close))\b/.test(t) ||
        (!mentioned && !group && !moment?.date && /^(?:¿?y )?¿?(?:(?:cual es |cuales son )?(?:el |los |su |sus |tu |tus )?)?horarios?\??$/.test(t))) {
      const schedule = await loadSchedule(db);
      if (moment?.date) {
        const day = formatDayLabel(moment.date, lang);
        const entry = schedule.days[new Date(moment.date + "T12:00:00Z").getUTCDay()];
        if (!entry?.open || !entry.close || schedule.closures?.includes(moment.date)) {
          return answer(en ? "We are closed on " + day + "." : "El " + day + " estamos cerradas.");
        }
        return answer(day + ": " + formatTimeLabel(entry.open) + (en ? " to " : " a ") + formatTimeLabel(entry.close));
      }
      const hours = new Map();
      for (const day of [1, 2, 3, 4, 5, 6, 0]) {
        const entry = schedule.days[day];
        if (!entry?.open || !entry?.close) continue;
        const range = formatTimeLabel(entry.open) + (en ? " to " : " a ") + formatTimeLabel(entry.close);
        if (!hours.has(range)) hours.set(range, []);
        hours.get(range).push(WEEKDAYS[lang][day]);
      }
      const lines = [...hours].map(([range, days]) => days.join(", ") + ": " + range);
      const body = lines.join("\n") || (en ? "No opening hours are listed." : "No hay horarios publicados.");
      return answer(previous === body ? (en ? "Miami time\n" : "Hora de Miami\n") + body : body);
    }
    if (asksLocation(t)) {
      const area = "West Miami, FL 33144";
      if (isPaid && input.paidAddress) {
        const prefix = previous.startsWith(en ? "Studio address" : "Dirección del estudio")
          ? (en ? "We'll see you at " : "Te esperamos en ")
          : (en ? "Studio address: " : "Dirección del estudio: ");
        return { ...answer(prefix + input.paidAddress), addressReply: true };
      }
      const body = isPaid
        ? (en ? `We're in ${area}. Contact María for directions.` : `Estamos en ${area}. María te puede indicar cómo llegar.`)
        : en
          ? `We're in ${area}. We'll send the exact address once the deposit is paid.`
          : `Estamos en ${area}. Te enviamos la dirección exacta al recibir el depósito.`;
      return answer(previous === body ? area : body);
    }
  }
  if (!id && (!hesitated || isPaid)) {
    if (payment && /^(pay|pagar)[.!]?$/.test(t) && items.length && conv.preferred_date && conv.preferred_time && name) {
      await sendPayment(items, conv.preferred_date, conv.preferred_time, name, null, tier);
      return { payloads, patch };
    }
    if (/\b(depositos?|anticipos?|adelanto|abono|sena|deposits?|down payment|pagar|pago|pay)\b/.test(t)) {
      let matchesPending = false;
      const standard = usdPrice(STANDARD_DEPOSIT_CENTS / 100);
      let body = en
        ? `The deposit is ${standard} per service. If the service costs less, you pay its full price when booking.`
        : `El depósito es de ${standard} por servicio. Si cuesta menos, pagas el precio completo al reservar.`;
      if (choice && !choice.hasOptions) {
        const cart = sameChoice && !mentioned && !option ? items : [itemFor(choice)];
        const resolved = resolveCartWithDiscount(cart, tier);
        if (!resolved.some(isConsultOnlyItem)) {
          const { depositCents } = cartTotals(resolved);
          const amount = usdPrice(depositCents / 100);
          const pending = input.pendingBooking;
          matchesPending = sameChoice && pending?.service_id === choice.service.id &&
            (pending.option_id || null) === (choice.option?.id || null) && pending.deposit_cents === depositCents;
          const label = cart.length === 1 ? choiceName(choice, lang) : en ? "your booking" : "tu reserva";
          body = en ? `The deposit for ${label} is ${amount}.` : `El depósito para ${label} es de ${amount}.`;
          if (cart.length === 1 && /\b(precio|price|cuesta|cost)\b/.test(t)) {
            body += " Total: " + priceLabel(choice, tier, lang) + ".";
          }
        }
      }
      if (body === previous && choice && !choice.hasOptions) {
        body = (en ? "To confirm your appointment, " : "Para confirmar tu cita, ") + body[0].toLowerCase() + body.slice(1);
      } else if (body === previous) body = en
        ? `To confirm, pay up to ${standard} per service, capped at its price.`
        : `Para confirmar, abonas hasta ${standard} por servicio, sin superar su precio.`;
      return answer(body, payment && matchesPending ? [payButton] : []);
    }
    const asksService = /\b(tienen|ofrecen|hacen|ofrece|offer|have|do you do)\b/.test(t);
    if ((price || (asksService && mentioned && !moment && !booking)) && choice && !choice.hasOptions) {
      const label = choiceName(choice, lang);
      if (choicePrice(choice, tier) == null) return { payloads: [consultPayload(to, { lang, serviceLabel: label })], patch };
      const amount = priceLabel(choice, tier, lang);
      const body = price
        ? (en ? `${label}: ${amount} with ${tier}% off.` : `${label}: ${amount} con el ${tier}% de descuento.`)
        : (en ? `Yes, we offer ${label} for ${amount}.` : `Sí, ofrecemos ${label} por ${amount}.`);
      return answer(previous === body ? `${label}: ${amount}.` : body, [viewTimes(choice)]);
    }
    if ((price || booking || moment || asksService) && choice?.hasOptions) {
      return { payloads: [choice.service.optionType === "duration"
        ? optionsListPayload(to, { lang, service: choice.service, tier, showPrices: price })
        : servicesListPayload(to, { lang, groupId: groupOfService(choice.service), tier })], patch };
    }
    if (booking && payment && !mentioned && !price && !moment?.date) return answer(en ? "Your booking is awaiting the deposit." : "Falta el depósito para confirmar tu reserva.", [payButton]);
    if (price || (booking && !choice && !moment?.date) || /\b(servicios|tratamientos|services|treatments)\b/.test(t)) {
      let intro = price
        ? (en ? `Prices include ${tier}% off. Select a treatment to see its price.` : `Los precios incluyen el ${tier}% de descuento. Elige un tratamiento para ver su precio.`)
        : booking
          ? (en ? "Choose a service and time, then pay the deposit to confirm." : "Elige un servicio y horario. El depósito confirma tu cita.")
          : (en ? "We offer facials, massages, body treatments, fibroblast, brows, lashes and waxing." : "Ofrecemos faciales, masajes, tratamientos corporales, fibroblast, cejas, pestañas y depilación.");
      if (intro === previous) intro = en ? "Select a category below to explore the available options." : "Puedes ver las opciones de cada categoría en la lista.";
      if (topic.group && (price || booking || group)) payloads.push(servicesListPayload(to, { lang, groupId: topic.group, tier, intro: price || booking ? intro : undefined }));
      else showCategories(intro);
      return { payloads, patch };
    }
    // Preview a different treatment with its own duration. Only a service tap changes the cart.
    if (moment && choice && !sameChoice && (payment || (currentChoice && inquiry))) {
      const label = choiceName(choice, lang);
      if (choicePrice(choice, tier) == null) return { payloads: [consultPayload(to, { lang, serviceLabel: label })], patch };
      if (!moment.date) return answer(label, [viewTimes(choice)]);
      const avail = await getAvailableSlots(db, moment.date, cartDurationMinutes([itemFor(choice)], 60), now);
      const slots = moment.time ? avail.slots.filter(time => time === moment.time) : avail.slots;
      const times = slots.length ? slots.map(formatTimeLabel).join(", ") : en ? "Unavailable" : "Sin disponibilidad";
      return answer(label + " · " + formatDayLabel(moment.date, lang) + ": " + times, [viewTimes(choice)]);
    }
    if ((booking || moment) && choice && !isPaid && !payment && !sameChoice) {
      if (!moment?.date || choicePrice(choice, tier) == null) {
        await selectChoice(choice);
        return { payloads, patch };
      }
      items = [itemFor(choice)];
      patch.items_json = JSON.stringify(items);
      patch.preferred_date = patch.preferred_time = null;
    }
    if (booking && currentChoice && !moment && !isPaid && !payment) {
      await showDays(items);
      return { payloads, patch };
    }
    if (moment && !choice && (!items.length || topic.group)) {
      const question = en ? "Which treatment should I check openings for?" : "¿Para qué tratamiento reviso la disponibilidad?";
      const intro = previous !== question ? question : en
        ? "Select a treatment to see times that fit its duration."
        : "Elige un tratamiento para ver horarios según su duración.";
      if (topic.group) payloads.push(servicesListPayload(to, { lang, groupId: topic.group, tier, intro }));
      else showCategories(intro);
      return { payloads, patch };
    }
    if (/[?¿]|^(como|que|puedo|what|how|can)\b/.test(t) && !moment && !booking && !hesitated &&
        !(asksService && group)) return null;
  }

  // ---- negotiation ladder 15 -> 20 -> 25 -> 30 whenever the client hesitates or stalls
  if (hesitated && !isPaid) {
    const current = normalizeDiscountTier(tier);
    const next = nextDiscountTier(current);
    const first = firstName(name);
    const prefix = first ? first + ", " : "";
    if (next === current) {
      payloads.push(buttonsMessage(to, {
        body: en
          ? prefix + "your best courtesy offer of 30% is already applied. I would love to welcome you."
          : prefix + "tu mejor cortesía del 30% ya está aplicada. Será un gusto recibirte.",
        buttons: conv.booking_id
          ? [{ id: "pay:resend", title: en ? "View payment" : "Ver pago" }, { id: "menu:categories", title: en ? "See services" : "Ver servicios" }]
          : [{ id: "menu:categories", title: en ? "See services" : "Ver servicios" }],
      }));
      return { payloads, patch };
    }
    patch.discount_tier = next;
    const askFirst = current === 15
      ? (en ? " Is this your first visit with us?" : " ¿Es tu primera vez con nosotras?")
      : "";
    const offerText = next === 20
      ? (en ? "As a courtesy, I can offer you 20% off." : "Como cortesía de la casa, puedo ofrecerte un 20% de descuento.")
      : next === 25
        ? (en ? "For you, I can apply our New Year offer of 25% off." : "Para ti, puedo aplicar nuestra Oferta de Año Nuevo del 25%.")
        : (en ? "This is our best New Year courtesy: 30% off." : "Esta es nuestra mejor cortesía de Año Nuevo: 30% de descuento.");
    if (conv.booking_id && items.length && conv.preferred_date && conv.preferred_time && name) {
      await sendPayment(items, conv.preferred_date, conv.preferred_time, name, null, next);
      return { payloads, patch };
    }
    if (items.length) {
      const resolved = (() => { try { return resolveCartWithDiscount(items, next); } catch { return []; } })();
      const price = resolved[0]?.price;
      const priceText = price != null ? (en ? " Your price is now " : " Tu precio ahora es ") + usdPrice(price) + "." : "";
      payloads.push(textMessage(to, (prefix + offerText + priceText + askFirst).trim()));
      if (conv.preferred_date && conv.preferred_time && name) {
        await sendPayment(items, conv.preferred_date, conv.preferred_time, name, null, next);
      } else {
        await showDays(items);
      }
      return { payloads, patch };
    }
    showCategories((prefix + offerText + askFirst + (en ? " Choose a category to see the new prices." : " Elige una categoría para ver los nuevos precios.")).trim());
    patch.state = "flow_category";
    return { payloads, patch };
  }

  // ---- explicit day/time request in free text (e.g. "mañana a las 10am", "domingo")
  if (moment && items.length && !hesitated && !isPaid) {
    const req = moment;
    if (req.date) {
      const avail = await getAvailableSlots(db, req.date, duration(), now);
      const dayLabel = formatDayLabel(req.date, lang);
      if (!avail.open) {
        payloads.push(textMessage(to, en ? "We are closed on " + dayLabel + ". Here are the nearest available times." : "El " + dayLabel + " estamos cerradas. Estos son los horarios disponibles más cercanos."));
        await showDays(items);
        return { payloads, patch };
      }
      if (req.time && !avail.slots.includes(req.time)) {
        payloads.push(textMessage(to, en
          ? formatTimeLabel(req.time) + " on " + dayLabel + " is not available. Here are the nearest available times."
          : "Las " + formatTimeLabel(req.time) + " del " + dayLabel + " no están disponibles. Estos son los horarios disponibles más cercanos."));
        await showDays(items);
        return { payloads, patch };
      }
      if (req.time && !payment && !inquiry) {
        patch.preferred_date = req.date;
        patch.preferred_time = req.time;
        await askDetailsOrPay(req.date, req.time);
        return { payloads, patch };
      }
      if (req.time) {
        const when = dayLabel + ", " + formatTimeLabel(req.time);
        const body = en ? `${when} is available.` : `Hay disponibilidad el ${when}.`;
        const alternate = en ? `You can book ${when}.` : `Puedes reservar el ${when}.`;
        return answer(previous === body ? alternate : body, [{
          id: `slot:${req.date}:${req.time}`, title: en ? "Book this time" : "Reservar esta hora",
        }]);
      }
      if (!avail.slots.length) {
        payloads.push(textMessage(to, en ? "There are no openings on " + dayLabel + ". Here are the nearest available times." : "El " + dayLabel + " no quedan horarios disponibles. Estos son los más cercanos."));
        await showDays(items);
      } else if (payment) {
        // A date inquiry must leave the pending checkout and its original slot intact.
        const times = avail.slots.map(formatTimeLabel).join(", ");
        return answer((en ? "Openings on " : "Horarios disponibles el ") + dayLabel + ": " + times);
      } else {
        patch.preferred_date = req.date;
        patch.preferred_time = null;
        payloads.push(timesListPayload(to, { lang, date: req.date, slots: avail.slots }));
        patch.state = "flow_time";
      }
      return { payloads, patch };
    }
    await showDays(items);
    return { payloads, patch };
  }

  // ---- interactive replies
  if (id.startsWith("cat:")) {
    const g = id.slice(4);
    if (GROUPS.some((x) => x.id === g)) {
      payloads.push(servicesListPayload(to, { lang, groupId: g, tier }));
      patch.state = "flow_service";
      return { payloads, patch };
    }
  }
  if (id.startsWith("page:")) {
    const [, g, p] = id.split(":");
    payloads.push(servicesListPayload(to, { lang, groupId: g, tier, page: Number(p) || 0 }));
    return { payloads, patch };
  }
  if (id.startsWith("svc:")) {
    const [, sid, oid] = id.split(":");
    const service = catalog.find((s) => s.id === sid);
    if (service) {
      const option = oid ? service.options?.find((o) => o.id === oid) || null : null;
      const durationOptions = service.options?.length && !option && service.id !== "depilacion-cera" && service.category !== "fibroblast";
      if (service.options?.length && !option && !durationOptions) {
        // depilación / fibroblast without area: list its options
        payloads.push(servicesListPayload(to, { lang, groupId: groupOfService(service), tier }));
        return { payloads, patch };
      }
      await selectChoice({ service, option, hasOptions: Boolean(durationOptions) });
      return { payloads, patch };
    }
  }
  if (id.startsWith("opt:")) {
    const [, sid, oid] = id.split(":");
    const service = catalog.find((s) => s.id === sid);
    const option = service?.options?.find((o) => o.id === oid);
    if (service && option) {
      await selectChoice({ service, option, hasOptions: false });
      return { payloads, patch };
    }
  }
  if (id.startsWith("more:")) {
    const page = Number(id.slice(5)) || 0;
    if (items.length) {
      await showDays(items, page);
      return { payloads, patch };
    }
  }
  if (id.startsWith("slot:")) {
    const parts = id.split(":");
    const date = parts[1];
    const time = (parts[2] || "") + ":" + (parts[3] || "");
    if (items.length && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(date || "") && /^[0-9]{2}:[0-9]{2}$/.test(time)) {
      const avail = await getAvailableSlots(db, date, duration(), now);
      if (!(avail.open && avail.slots.includes(time))) {
        await showDays(items);
        return { payloads, patch };
      }
      patch.preferred_date = date;
      patch.preferred_time = time;
      await askDetailsOrPay(date, time);
      return { payloads, patch };
    }
  }
  if (id.startsWith("day:")) {
    const date = id.slice(4);
    if (/^\d{4}-\d{2}-\d{2}$/.test(date) && items.length) {
      patch.preferred_date = date;
      patch.preferred_time = null;
      await showTimes(date);
      return { payloads, patch };
    }
  }
  if (id.startsWith("tpage:")) {
    const [, date, p] = id.split(":");
    await showTimes(date, Number(p) || 0);
    return { payloads, patch };
  }
  if (id.startsWith("time:")) {
    const time = id.slice(5);
    const date = conv.preferred_date;
    if (date && items.length) {
      const avail = await getAvailableSlots(db, date, duration(), now);
      if (avail.open && avail.slots.includes(time)) {
        patch.preferred_time = time;
        await askDetailsOrPay(date, time);
        return { payloads, patch };
      }
      await showTimes(date);
      return { payloads, patch };
    }
  }
  if (id === "menu:categories" || id === "offer:other") {
    showCategories();
    patch.state = "flow_category";
    return { payloads, patch };
  }
  if (id === "pay:resend" || id === "offer:accept") {
    if (conv.booking_id && items.length && conv.preferred_date && conv.preferred_time && name && !isPaid) {
      await sendPayment(items, conv.preferred_date, conv.preferred_time, name, null, tier);
      return { payloads, patch };
    }
  }

  // ---- free text
  if (state === "flow_name" && !id && !mentioned && !group && !option && !MENU_WORDS.test(trimmed)) {
    const em = extractEmail(trimmed);
    if (em) patch.customer_email = em;
    const nameOnly = trimmed.replace(em || "", "").replace(/[,;]/g, " ").trim();
    if (looksLikeName(nameOnly)) {
      patch.customer_name = nameOnly.slice(0, 100);
      if (items.length && conv.preferred_date && conv.preferred_time) {
        await askDetailsOrPay(conv.preferred_date, conv.preferred_time);
      } else {
        showCategories();
        patch.state = "flow_category";
      }
      return { payloads, patch };
    }
    return null;
  }

  if (state === "flow_email" && !id && extractEmail(trimmed) && items.length && conv.preferred_date && conv.preferred_time && name) {
    // Legacy state from the previous flow: email is collected by Merktop checkout.
    await sendPayment(items, conv.preferred_date, conv.preferred_time, name, null, tier);
    return { payloads, patch };
  }

  // Paid client writes again: short acknowledgement handled by AI path
  if (isPaid && !MENU_WORDS.test(trimmed)) return null;

  // Greeting / restart / first contact -> ask name if unknown, else categories
  const isGreeting = MENU_WORDS.test(trimmed);
  if (isGreeting && !id) {
    if (!name && state !== "flow_name") {
      payloads.push(textMessage(to, en
        ? "Welcome to María Hesed. May I have your name, please?"
        : "Bienvenida a María Hesed. ¿Me indicas tu nombre, por favor?"));
      patch.state = "flow_name";
      return { payloads, patch };
    }
    showCategories(history.length ? (en ? "You can explore the treatments by category." : "Puedes consultar los tratamientos por categoría.") : undefined);
    patch.state = "flow_category";
    return { payloads, patch };
  }

  // Free text naming a service or category
  if (!id) {
    if (choice && (mentioned || option) && !hesitated) {
      if (choice.hasOptions && choice.service.optionType !== "duration") {
        payloads.push(servicesListPayload(to, { lang, groupId: groupOfService(choice.service), tier }));
        return { payloads, patch };
      }
      await selectChoice(choice);
      return { payloads, patch };
    }
    const g = group;
    if (g && !hesitated) {
      payloads.push(servicesListPayload(to, { lang, groupId: g, tier }));
      patch.state = "flow_service";
      return { payloads, patch };
    }
  }

  // Free-form questions need the full conversation, even midway through a list.
  return null;
}
