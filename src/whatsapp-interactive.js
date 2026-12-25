// Tap-driven WhatsApp booking flow for María Hesed: interactive lists, reply buttons,
// native cta_url payment button, typing indicator and short luxury-concierge copy.
import catalog from "./booking-catalog.json" with { type: "json" };
import { validEmail } from "./booking-email.js";
import { usdPrice } from "./promotion.js";
import {
  cartDurationMinutes,
  getAvailableSlots,
  getNextOpenDays,
  miamiNowParts,
} from "./whatsapp-availability.js";
import {
  isConsultOnlyItem,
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
      console.error(JSON.stringify({ event: "wa_interactive_rejected", code: res.code, metaCode: res.metaCode, error: String(res.error || "").slice(0, 160) }));
      // Graceful fallback: plain text so the client is never left without an answer.
      const body = payload.interactive?.body?.text || "";
      const url = payload.interactive?.action?.parameters?.url;
      return graphPost(env, textMessage(payload.to, url ? `${body}\n${url}` : body), send);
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
  } catch (err) {
    console.error(JSON.stringify({ event: "wa_typing_indicator_failed", error: String(err?.message || err).slice(0, 160) }));
    return { ok: false, code: "network" };
  }
}

// ---------------------------------------------------------------- flow helpers

const MENU_WORDS = /^(hola|hello|hi|buenas|buenos d[ií]as|buenas tardes|buenas noches|men[uú]|menu|inicio|empezar|reservar|quiero reservar|cita|start|book|hey)[\s.!?]*$/i;

export function extractEmail(text) {
  const m = String(text || "").match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  return m && validEmail(m[0]) ? m[0] : null;
}

function looksLikeName(text) {
  const t = String(text || "").trim();
  if (t.length < 2 || t.length > 80) return false;
  if (/[@\d]/.test(t)) return false;
  if (MENU_WORDS.test(t)) return false;
  return /^[\p{L}\p{M}\s.'’-]+$/u.test(t) && t.split(/\s+/).length <= 6;
}

function findChoiceByText(text) {
  const t = String(text || "").toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
  if (t.length < 4) return null;
  let best = null;
  for (const s of catalog) {
    const names = [s.name.es, s.name.en].map((n) => String(n || "").toLowerCase().normalize("NFD").replace(/\p{M}/gu, ""));
    for (const n of names) {
      if (n.length >= 5 && t.includes(n) && (!best || n.length > best.len)) {
        const option = s.options?.length ? s.options.find((o) => o.id === s.defaultOptionId) || null : null;
        best = { service: s, option: s.options?.length && !option ? null : option, hasOptions: Boolean(s.options?.length && !option), len: n.length };
      }
    }
  }
  return best;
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
  return { service, option, hasOptions: false };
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

export function servicesListPayload(to, { lang, groupId, tier, page = 0 }) {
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
    body: en ? `These are our ${group.en} treatments.` : `Estos son nuestros tratamientos de ${group.es}.`,
    button: en ? "Choose service" : "Elegir servicio",
    sections: [{ title: en ? group.en : group.es, rows }],
  });
}

export function optionsListPayload(to, { lang, service, tier }) {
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
    body: en ? "Please choose the duration." : "Elige la duración que prefieras.",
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
export function slotsListPayload(to, { lang, slots, page = 0, intro }) {
  const en = lang === "en";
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
      id: "slot:" + slot.date + ":" + slot.time,
      title: formatTimeLabel(slot.time),
      description: title + " · " + formatTimeLabel(slot.time),
    });
  }
  if (pages > 1) {
    const next = (p + 1) % pages;
    const more = { id: "more:" + next, title: en ? "More times" : "Ver más horarios", description: en ? "Page " + (next + 1) + " of " + pages : "Página " + (next + 1) + " de " + pages };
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
  return ctaUrlMessage(to, {
    header: en ? "Confirm your booking" : "Confirma tu reserva",
    body,
    footer: en
      ? "By paying you accept the booking terms. Address sent after deposit."
      : "Al pagar aceptas las condiciones de reserva. Dirección al confirmar.",
    displayText: display.length <= LIMITS.ctaDisplayText ? display : (en ? "Pay deposit" : "Pagar depósito"),
    url,
  });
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

// ---------------------------------------------------------------- main flow

/**
 * Returns { payloads: [...], patch: {...} } for tap-driven steps, or null to defer to the AI path.
 */
export async function runInteractiveFlow(env, input) {
  const {
    conv, text, replyId, lang, profileName, now, items, tier, hesitated, isPaid,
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
  const currentChoice = items.length ? choiceFromItem(items[0]) : null;
  const label = currentChoice ? choiceName(currentChoice, lang) : "";
  const duration = cartDurationMinutes(items, 60);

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
    payloads.push(slotsListPayload(to, {
      lang,
      slots: days,
      page,
      intro: en
        ? "Choose your day and time" + (serviceLabel ? " for " + serviceLabel : "") + "."
        : "Elige tu día y hora" + (serviceLabel ? " para " + serviceLabel : "") + ".",
    }));
    patch.state = String(state).startsWith("resched:") ? state : "flow_slots";
  };

  const showTimes = async (date, page = 0) => {
    const avail = await getAvailableSlots(db, date, duration, now);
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

  // ---- negotiation on an unpaid booking
  if (hesitated && conv.booking_id && !isPaid && items.length && conv.preferred_date && conv.preferred_time && name) {
    const current = normalizeDiscountTier(tier);
    const next = current === 15 ? 25 : 30;
    patch.discount_tier = next;
    const first = firstName(name);
    if (next === current) {
      payloads.push(buttonsMessage(to, {
        body: en
          ? `${first ? first + ", your" : "Your"} best offer of 30% is already applied. You can complete your deposit with the button below.`
          : `${first ? first + ", tu" : "Tu"} mejor oferta del 30% ya está aplicada. Puedes completar tu depósito con el botón de pago.`,
        buttons: [
          { id: "pay:resend", title: en ? "View payment" : "Ver pago" },
          { id: "menu:categories", title: en ? "See services" : "Ver servicios" },
        ],
      }));
      return { payloads, patch };
    }
    const intro = next === 25
      ? (en ? `${first ? first + ", with" : "With"} pleasure. I can offer you our New Year offer of 25% off.` : `${first ? first + ", con" : "Con"} gusto. Puedo ofrecerte nuestra Oferta de Año Nuevo con 25% de descuento.`)
      : (en ? `${first ? first + ", this" : "This"} is our best New Year offer: 30% off.` : `${first ? first + ", esta" : "Esta"} es nuestra mejor oferta de Año Nuevo: 30% de descuento.`);
    await sendPayment(items, conv.preferred_date, conv.preferred_time, name, null, next);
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
      const avail = await getAvailableSlots(db, date, duration, now);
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
      const avail = await getAvailableSlots(db, date, duration, now);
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
  if (state === "flow_name" && !id) {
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
    payloads.push(textMessage(to, en ? "May I have your full name, please?" : "¿Me indicas tu nombre completo, por favor?"));
    return { payloads, patch };
  }

  if (state === "flow_email" && !id && items.length && conv.preferred_date && conv.preferred_time && name) {
    // Legacy state from the previous flow: email is collected by Merktop checkout.
    await sendPayment(items, conv.preferred_date, conv.preferred_time, name, null, tier);
    return { payloads, patch };
  }

  // Paid client writes again: short acknowledgement handled by AI path
  if (isPaid && !MENU_WORDS.test(trimmed)) return null;

  // Greeting / restart / first contact -> ask name if unknown, else categories
  const isGreeting = MENU_WORDS.test(trimmed);
  if (isGreeting && !id) {
    if (!name) {
      payloads.push(textMessage(to, en
        ? "Welcome to María Hesed. May I have your name, please?"
        : "Bienvenida a María Hesed. ¿Me indicas tu nombre, por favor?"));
      patch.state = "flow_name";
      return { payloads, patch };
    }
    showCategories();
    patch.state = "flow_category";
    return { payloads, patch };
  }

  // Free text naming a service or category
  if (!id) {
    const choice = findChoiceByText(trimmed);
    if (choice && !hesitated) {
      if (choice.hasOptions) {
        await selectChoice(choice);
        return { payloads, patch };
      }
      if (choice.service.options?.length && !choice.option) {
        payloads.push(servicesListPayload(to, { lang, groupId: groupOfService(choice.service), tier }));
        return { payloads, patch };
      }
      await selectChoice(choice);
      return { payloads, patch };
    }
    const g = findGroupByText(trimmed);
    if (g && !hesitated) {
      payloads.push(servicesListPayload(to, { lang, groupId: g, tier }));
      patch.state = "flow_service";
      return { payloads, patch };
    }
  }

  // First contact that is not a greeting and not understood: open with the category list.
  if (!id && (!conv.history_json || conv.history_json === "[]") && !hesitated && !items.length) {
    if (!name) {
      payloads.push(textMessage(to, en
        ? "Welcome to María Hesed. May I have your name, please?"
        : "Bienvenida a María Hesed. ¿Me indicas tu nombre, por favor?"));
      patch.state = "flow_name";
      return { payloads, patch };
    }
    showCategories();
    patch.state = "flow_category";
    return { payloads, patch };
  }

  // Continue an unfinished guided step with buttons
  if (!id && state.startsWith("flow_")) {
    if (state === "flow_option" && items.length) {
      const s = catalog.find((x) => x.id === items[0].serviceId);
      if (s?.options?.length) {
        payloads.push(optionsListPayload(to, { lang, service: s, tier }));
        return { payloads, patch };
      }
    }
    if ((state === "flow_day" || state === "flow_time" || state === "flow_slots") && items.length) { await showDays(items); return { payloads, patch }; }
    showCategories();
    return { payloads, patch };
  }

  void label;
  return null;
}
