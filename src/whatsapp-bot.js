import catalog from "./booking-catalog.json" with { type: "json" };
import { validEmail } from "./booking-email.js";
import { scheduleMail } from "./booking-mail.js";
import { recordTerms, TERMS_VERSION } from "./booking-terms.js";
import { usdPrice } from "./promotion.js";
import {
  cartDurationMinutes,
  getAvailableSlots,
  getNextOpenDays,
  miamiNowParts,
} from "./whatsapp-availability.js";
import {
  buildSignedWhatsAppPayment,
  compactCatalogSummary,
  isConsultOnlyItem,
  nextDiscountTier,
  normalizeDiscountTier,
  offerForTier,
  resolveCartWithDiscount,
} from "./whatsapp-pricing.js";
import {
  cleanStudioAddress,
  normalizePhone,
  resolveSecret,
  sanitizeUnpaidReply,
  scheduleWhatsApp,
} from "./whatsapp-outbox.js";
import {
  asksLocation,
  buttonsMessage,
  looksLikeName,
  textMessage,
  runInteractiveFlow,
  sendTypingIndicator,
  sendWhatsAppPayload,
  paymentPayload,
  shortenCopy,
} from "./whatsapp-interactive.js";
import { resolveVoiceNoteText, voiceClarification } from "./whatsapp-voice.js";
import { findUpcomingBooking, handleAppointmentManagement } from "./whatsapp-reminders.js";
import { handleFollowupInbound } from "./whatsapp-followups.js";
import { scheduleMariaNotification } from "./maria-notify.js";

const TYPING_TARGET_MIN_MS = 1200;
const TYPING_TARGET_JITTER_MS = 600;

const DEFAULT_PHONE_NUMBER_ID = "1533339776526149";
const PRIMARY_AI_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const MAX_HISTORY = 12;

function equalHex(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function equalText(a, b) {
  const x = new TextEncoder().encode(String(a || ""));
  const y = new TextEncoder().encode(String(b || ""));
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

export async function verifyWhatsAppSignature(rawBytes, signatureHeader, appSecret) {
  if (!appSecret || !signatureHeader) return false;
  const match = /^sha256=([0-9a-f]{64})$/i.exec(signatureHeader.trim());
  if (!match) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(appSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = await crypto.subtle.sign("HMAC", key, rawBytes);
  const expected = [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return equalHex(expected, match[1].toLowerCase());
}

export function detectHesitation(text) {
  const t = String(text || "").toLowerCase();
  if (/\b(cancelar|cancela|reagendar|reagenda|reschedule|cancel)\b/i.test(t)) return false;
  return /\b(caro|costoso|costosa|presupuesto|mucho dinero|lo pienso|lo voy a pensar|pensar|despu[eé]s|luego|otra vez|no s[eé]|descuento|rebaja|oferta|m[aá]s barato|no me interesa|no me convence|no me sirve|ahora no|est[aá] bien,? gracias|no puedo|no gracias|no,? gracias|expensive|too much|budget|think about it|i'?ll think|maybe later|not interested|no thanks|discount|cheaper|pass)\b/i.test(t)
    || /^\s*(no|nel|nop)[\s.!]*$/i.test(t);
}

function detectEnglish(text) {
  const t = String(text || "").toLowerCase();
  return /\b(hello|hi|where|location|address|deposit|booking|cost|how|services|book|appointment|prices?|hours|refund(?:able|s)?|open|availability|what|do you|available|schedule|massage|waxing|expensive|discount|please|thank you)\b/i.test(t) &&
    !/\b(hola|cita|precio|disponible|masaje|depilaci[oó]n|gracias|quiero|reservar|est[aá]|caro|el|la|los|las|un|una|poco|muy|qu[eé]|d[ií]as|tienen|ma[ñn]ana)\b/i.test(t) && !/[áéíóúñ¿¡]/i.test(t);
}

function parseAiJson(raw) {
  if (!raw) return null;
  if (typeof raw === "object" && !Array.isArray(raw)) {
    if (typeof raw.response === "string") return parseAiJson(raw.response);
    if (typeof raw.response === "object" && raw.response !== null) return raw.response;
    if (typeof raw.reply === "string") return raw;
    return null;
  }
  const str = String(raw).trim();
  const fenced = str.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : str;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return null;
  }
}

function safeParseArray(jsonStr) {
  try {
    const v = JSON.parse(jsonStr || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function buildSystemPrompt({ conv, nowMiami, openDays, catalogText }) {
  const offer = offerForTier(conv.discount_tier);
  const openText = openDays
    .map((d) => `${d.date}: ${d.slots.join(", ")}`)
    .join("\n") || "Sin horarios próximos cargados";

  return `Eres el concierge de ventas y reservas por WhatsApp de María Hesed Aesthetic Studio en West Miami, FL 33144.
Eres una concierge de un estudio estético de lujo: tono cálido, refinado y profesional, en el idioma del cliente (español por defecto, o inglés si escribe en inglés).
MENSAJES CORTOS: máximo 1 a 3 frases breves (menos de 220 caracteres). Nada de listas largas ni muros de texto: el servidor envía botones y listas interactivas para elegir categoría, servicio, día y hora.
PROHIBIDO el lenguaje informal o coloquial: nunca escribas "anda", "qué onda", "súper", "genial" ni uses signos de exclamación. Saluda por el nombre de la clienta cuando lo conozcas.
Lee el historial y responde primero a la pregunta actual. Resuelve referencias al tratamiento anterior. No repitas el saludo, la última respuesta ni preguntas ya hechas. Una consulta informativa no cambia la reserva. Si faltan datos para responder, pide solo una aclaración concreta.
REGLAS ESTRICTAS:
1. NUNCA uses guiones largos (—), guiones medianos (–) ni viñetas con guion. Usa texto limpio y natural.
2. NUNCA reveles la dirección exacta de la calle antes de que el depósito esté pagado. Antes del pago solo di "West Miami, FL 33144".
3. NUNCA menciones "Merktop", "Stripe" ni el nombre de ningún procesador, plataforma o proveedor de pagos a la clienta. Habla siempre estrictamente como María Hesed / el estudio, como si el estudio gestionara directamente toda la reserva y el pago.
4. NUNCA inventes precios, servicios ni horarios. Usa SOLO el catálogo y los horarios abiertos abajo.
5. ESTRATEGIA DE VENTAS Y RETENCIÓN (muy importante):
   - Arrancas siempre con el 15% de descuento del catálogo.
   - El servidor aumenta el descuento por etapas (15%, 20%, 25%, 30%). No prometas un descuento distinto del nivel actual.
   - NUNCA ofrezcas más de 30% de descuento.
   - El depósito es US$40 por servicio (o el precio completo negociado si queda por debajo de US$40).
6. Solo para los servicios u opciones que el catálogo oficial marca como "Consultar con María" o "Consultar", explica que María los cotiza personalmente y ofrece conectar al cliente con ella (+1 304 850 5513) o agendar otro tratamiento con oferta (action: "handoff_maria").
7. Para generar el link de pago necesitas: servicio(s), fecha y hora disponible, nombre completo y aceptación de las condiciones de reserva (reembolso dentro de las 24 horas siguientes al pago). Pide solo los datos que falten de forma amable y breve.
8. Cuando tengas servicio(s), fecha, hora disponible, nombre y aceptación de términos, usa action: "create_booking". El servidor calculará los precios exactos y anexará el link oficial de pago seguro del estudio. No inventes URLs de pago.

Fecha actual en Miami: ${nowMiami.date}
Nivel de descuento actual del cliente: ${conv.discount_tier}% (${offer.labelEs})
Estado actual de la conversación:
- items: ${conv.items_json || "[]"}
- fecha preferida: ${conv.preferred_date || "ninguna"}
- hora preferida: ${conv.preferred_time || "ninguna"}
- nombre: ${conv.customer_name || "ninguno"}
- correo: ${conv.customer_email || "ninguno"}
- términos aceptados: ${conv.terms_accepted ? "sí" : "no"}
- reserva existente: ${conv.booking_id || "ninguna"}

Horarios reales disponibles (hora de Miami):
${openText}

Catálogo oficial (con ${conv.discount_tier}% aplicado):
${catalogText}

RESPONDE SIEMPRE EN JSON VÁLIDO con esta forma exacta:
{
  "reply": "Mensaje breve, profesional y elegante (1 a 3 frases, sin jerga)",
  "language": "es" | "en",
  "action": "none" | "select_services" | "negotiate_25" | "negotiate_30" | "check_date" | "create_booking" | "handoff_maria",
  "items": [{ "serviceId": "id-del-catalogo", "optionId": "opcional", "massagePackage": false }],
  "date": "YYYY-MM-DD o null",
  "time": "HH:MM o null",
  "customer_name": "string o null",
  "customer_email": "string o null",
  "terms_accepted": true | false
}`;
}

async function upsertBookingAndPayment(env, ctx, { conv, resolvedItems, date, time, name, email, tier, lang, send = fetch }) {
  // WhatsApp bookings never carry an email before payment: the request notice trigger
  // only fires when customer_email is set, and the payer email arrives with deposit.paid.
  email = null;
  const db = env.BOOKINGS_DB;
  const first = resolvedItems[0];
  const service = catalog.find((entry) => entry.id === first.serviceId);
  const option = service?.options?.find((entry) => entry.id === first.optionId);
  const acceptedTerms = recordTerms(
    {
      version: TERMS_VERSION,
      language: lang,
      general: true,
      massagePackage: resolvedItems.some((item) => item.massagePackage),
    },
    resolvedItems,
    name,
  );

  // Check if we can update an existing unpaid booking for this conversation
  let bookingId = null;
  if (conv.booking_id) {
    const existing = await db.prepare(
      "SELECT id, payment_status, customer_phone FROM booking_requests WHERE id = ?",
    ).bind(conv.booking_id).first();
    if (existing?.payment_status === "awaiting_payment" && normalizePhone(existing.customer_phone) === conv.phone) {
      bookingId = existing.id;
    }
  }
  const isUpdate = Boolean(bookingId);
  if (!bookingId) bookingId = crypto.randomUUID();

  const { payment, totals, savingsCents, offer } = await buildSignedWhatsAppPayment(
    env,
    resolvedItems,
    bookingId,
    tier,
  );

  if (isUpdate) {
    await db.prepare(
      `UPDATE booking_requests
       SET service_id = ?, option_id = ?, service_name = ?, option_name = ?,
           price_cents = ?, price_from = ?, requested_date = ?, requested_time = ?,
           customer_name = ?, customer_phone = ?, customer_email = ?,
           merktop_link_id = ?, items_json = ?, deposit_cents = ?, payment_total_cents = ?,
           terms_json = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND payment_status = 'awaiting_payment'`,
    ).bind(
      service.id,
      option?.id || null,
      service.name.es,
      first.optionName?.es || null,
      totals.hasUnknown ? null : totals.knownCents,
      totals.estimated ? 1 : 0,
      date,
      time,
      name,
      conv.phone,
      email,
      payment.id,
      JSON.stringify(resolvedItems),
      totals.depositCents,
      totals.paymentTotalCents,
      JSON.stringify(acceptedTerms),
      bookingId,
    ).run();
  } else {
    await db.prepare(
      `INSERT INTO booking_requests
       (id, service_id, option_id, service_name, option_name, price_cents, price_from,
        requested_date, requested_time, customer_name, customer_phone, customer_email, customer_note,
        merktop_link_id, payment_status, items_json, deposit_cents, payment_total_cents, terms_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      bookingId,
      service.id,
      option?.id || null,
      service.name.es,
      first.optionName?.es || null,
      totals.hasUnknown ? null : totals.knownCents,
      totals.estimated ? 1 : 0,
      date,
      time,
      name,
      conv.phone,
      email,
      "Reserva por WhatsApp AI",
      payment.id,
      "awaiting_payment",
      JSON.stringify(resolvedItems),
      totals.depositCents,
      totals.paymentTotalCents,
      JSON.stringify(acceptedTerms),
    ).run();
    scheduleMail(ctx, env, bookingId);
    scheduleWhatsApp(ctx, env, bookingId);
    scheduleMariaNotification(ctx, env, {
      type: "booking",
      bookingId,
      phone: conv.phone,
      name,
      service: resolvedItems.map((i) => [i.name.es, i.optionName?.es].filter(Boolean).join(" ")).join(" + "),
      discount: tier,
      date,
      time,
    }, send);
  }

  return { bookingId, paymentUrl: payment.url.toString(), totals, savingsCents, offer, isUpdate };
}

function payloadText(p) {
  if (p.type === "text") return p.text?.body || "";
  const i = p.interactive || {};
  return i.body?.text || "";
}

const PAYMENT_PROVIDER = /\b(?:merktop|stripe|paypal|square|adyen|braintree|payment processor|procesador de pagos?)\b/i;

function supportedFigures(copy, items, openDays, date, tier) {
  if (/\d\s*(?:d[oó]lares|dollars|usd)\b|\b(?:a las|at)\s*\d+\b(?![:.]|\s*(?:am|pm))/i.test(copy)) return false;
  for (const [, percent] of copy.matchAll(/(\d+(?:[.,]\d+)?)\s*%/g)) {
    if (Number(percent) !== tier) return false;
  }
  const amounts = [...copy.matchAll(/(?:\$|USD\s*)\s*(\d+(?:[.,]\d+)?)/gi)];
  if (amounts.length) {
    // A price from a different service is not evidence for this quote.
    if (items?.length !== 1) return false;
    let item;
    try { [item] = resolveCartWithDiscount(items, tier); } catch { return false; }
    if (amounts.some(([, value]) => Number(value.replace(",", ".")) !== item.price)) return false;
  }
  for (const [, hour, minute, suffix, hourSuffix] of copy.matchAll(/\b(\d{1,2})(?::(\d{2})\s*(am|pm)?|\s*(am|pm))\b/gi)) {
    const meridiem = suffix || hourSuffix;
    if (!date || (meridiem && (Number(hour) < 1 || Number(hour) > 12))) return false;
    const h = meridiem ? Number(hour) % 12 + (meridiem.toLowerCase() === "pm" ? 12 : 0) : Number(hour);
    const time = String(h).padStart(2, "0") + ":" + (minute || "00");
    if (!openDays.some(day => date === day.date && day.slots.includes(time))) return false;
  }
  return true;
}

function repeatsReply(reply, previous) {
  const key = value => value.toLowerCase().replace(/[^\p{L}\d]/gu, "");
  if (!previous || !reply) return false;
  const questions = value => (value.match(/[^.!?¿\n]+\?/g) || []).map(key);
  const asked = questions(previous);
  return key(reply) === key(previous) || questions(reply).some(q => asked.includes(q));
}

// Preserve the action IDs and actual choices when a guided step is requested twice.
function varyPrompt(payload, previous, lang) {
  const body = payloadText(payload);
  if (!body || !previous.endsWith(body)) return payload;
  const en = lang === "en";
  const i = payload.interactive;
  const firstId = i?.action?.sections?.[0]?.rows?.[0]?.id || i?.action?.buttons?.[0]?.reply?.id || "";
  let alternate;
  if (firstId.startsWith("cat:")) {
    alternate = en ? "Browse the treatments in each category below." : "Aquí tienes los tratamientos agrupados por categoría.";
  } else if (firstId.startsWith("svc:")) {
    const group = i.action.sections[0].title;
    alternate = en ? `${group} options and prices are in the list.` : `Consulta las opciones y precios de ${group} en la lista.`;
  } else if (firstId.startsWith("opt:")) {
    const rows = i.action.sections[0].rows;
    alternate = rows.map(row => row.description).join(" · ");
  } else if (/^(slot|time):/.test(firstId)) {
    alternate = en ? "These times are still available in Miami time." : "Estos horarios siguen disponibles en hora de Miami.";
  } else if (firstId.startsWith("rem:cancelok:")) {
    alternate = en ? "Your appointment remains active until you confirm cancellation." : "Tu cita sigue activa hasta que confirmes la cancelación.";
  } else if (/nombre completo|full name/i.test(body)) {
    alternate = en ? "I need your first and last name to continue." : "Para continuar necesito tu nombre y apellido.";
  }
  if (alternate && i?.body) i.body.text = alternate;
  else if (alternate && payload.text) payload.text.body = alternate;
  return payload;
}

function sanitizePayload(p, streetAddress, isPaid) {
  const clean = (v) => sanitizeUnpaidReply(v, streetAddress, isPaid)
    .replaceAll(new RegExp(PAYMENT_PROVIDER, "gi"), "María Hesed");
  if (p.type === "text") return { ...p, text: { ...p.text, body: clean(p.text.body) } };
  if (p.type !== "interactive") return p;
  const i = { ...p.interactive };
  if (i.body?.text) i.body = { ...i.body, text: clean(i.body.text) };
  if (i.header?.text) i.header = { ...i.header, text: clean(i.header.text) };
  if (i.footer?.text) i.footer = { ...i.footer, text: clean(i.footer.text) };
  return { ...p, interactive: i };
}

async function typingBeatPause(deps) {
  if (deps.skipTypingDelay || deps.now) return;
  const ms = 1200 + Math.floor(Math.random() * 400);
  const sleep = deps.sleep || ((t) => new Promise((resolve) => setTimeout(resolve, t)));
  await sleep(ms);
}

async function humanTypingPause(startedAt, deps) {
  // Tests inject a fixed clock via deps.now; production never does.
  if (deps.skipTypingDelay || deps.now) return;
  const target = TYPING_TARGET_MIN_MS + Math.floor(Math.random() * TYPING_TARGET_JITTER_MS);
  const remaining = target - (Date.now() - startedAt);
  if (remaining <= 0) return;
  const sleep = deps.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  await sleep(remaining);
}

export async function processInboundMessage(env, ctx, { phone, text, profileName, messageId, unclearVoice = false, replyId = null }, deps = {}) {
  const db = env.BOOKINGS_DB;
  const send = deps.send || fetch;
  const now = deps.now || new Date();
  const normalizedPhone = normalizePhone(phone);
  const streetAddress = await resolveSecret(env.STUDIO_STREET_ADDRESS);

  await db.prepare(
    `INSERT INTO wa_conversations (phone, customer_name, last_inbound_at, updated_at)
     VALUES (?, ?, unixepoch(), unixepoch())
     ON CONFLICT(phone) DO UPDATE SET
       customer_name = COALESCE(wa_conversations.customer_name, excluded.customer_name),
       last_inbound_at = unixepoch(),
       updated_at = unixepoch()`,
  ).bind(normalizedPhone, profileName || null).run();

  const conv = await db.prepare("SELECT * FROM wa_conversations WHERE phone = ?")
    .bind(normalizedPhone)
    .first();

  let isPaid = false;
  let pendingBooking = null;
  if (conv?.booking_id) {
    const b = await db.prepare("SELECT payment_status, customer_phone, service_id, option_id, deposit_cents FROM booking_requests WHERE id = ?")
      .bind(conv.booking_id)
      .first();
    if (b && normalizePhone(b.customer_phone) === normalizedPhone) {
      isPaid = b.payment_status === "paid";
      if (b.payment_status === "awaiting_payment") pendingBooking = b;
    }
  } else if (!replyId && asksLocation(text)) {
    // Website bookings can receive reminders without a conversation booking_id.
    isPaid = Boolean(await findUpcomingBooking(db, normalizedPhone, now));
  }

  const existingItems = safeParseArray(conv?.items_json);
  const history = safeParseArray(conv?.history_json)
    .filter(m => ["user", "assistant"].includes(m?.role) && typeof m.content === "string")
    .slice(-MAX_HISTORY);
  const previous = history.findLast(m => m.role === "assistant")?.content || "";
  const flowLang = !replyId && detectEnglish(text) ? "en"
    : !replyId && /[¿¡ñáéíóú]|\b(hola|precios?|donde|quiero|cuanto|reservar|deposito|gracias|horarios?|reembolso|direccion|ubicacion|cita|servicios?|disponibilidad)\b/i.test(text) ? "es"
    : conv?.language || "es";
  // Repeated failed audio must not push the last intelligible request out of history.
  const turnHistory = unclearVoice && history.at(-2)?.content === "[audio]" ? history.slice(0, -2) : history;
  const recordTurn = (reply) => JSON.stringify([
    ...turnHistory,
    { role: "user", content: sanitizeUnpaidReply(replyId || text || "[audio]", streetAddress, false).replace(/https?:\/\/\S+/gi, "[link]").slice(0, 600) },
    { role: "assistant", content: sanitizeUnpaidReply(reply, streetAddress, false).slice(0, 900) },
  ].slice(-MAX_HISTORY));

  if (unclearVoice) {
    const reply = voiceClarification(flowLang, previous);
    const result = await sendWhatsAppPayload(env, textMessage(normalizedPhone, reply), send);
    if (!result?.ok) console.error(JSON.stringify({ event: "wa_voice_failed", reason: "fallback_failed" }));
    else await db.prepare("UPDATE wa_conversations SET history_json = ? WHERE phone = ?")
      .bind(recordTurn(reply), normalizedPhone).run();
    return { reply, sendResult: result };
  }

  // Native typing indicator ("escribiendo...") as soon as the inbound message is received.
  const typingStartedAt = Date.now();
  deps = { ...deps, typingStartedAt };
  if (messageId) await sendTypingIndicator(env, messageId, send);

  // New lead: notify María once per conversation when the client shares her name or picks a service.
  try {
    if (!conv?.maria_lead_notified_at) {
      const pickedService = replyId && /^(svc|opt):/.test(replyId);
      const sharedName = Boolean(profileName) || (conv?.state === "flow_name" && !replyId && looksLikeName(text));
      if (pickedService || sharedName) {
        const claim = await db.prepare(
          "UPDATE wa_conversations SET maria_lead_notified_at = unixepoch() WHERE phone = ? AND maria_lead_notified_at IS NULL",
        ).bind(normalizedPhone).run();
        if (claim.meta.changes) {
          let service = null;
          if (pickedService) {
            const sid = replyId.split(":")[1];
            service = catalog.find((c) => c.id === sid)?.name?.es || sid;
          }
          scheduleMariaNotification(ctx, env, {
            type: "lead",
            phone: normalizedPhone,
            name: conv?.customer_name || profileName || (sharedName ? String(text).trim().slice(0, 80) : null),
            service,
            message: replyId ? null : text,
          }, deps.notifySend || send);
        }
      }
    }
  } catch (err) {
    console.error(JSON.stringify({ event: "maria_lead_notify_failed", message: String(err?.message || err).slice(0, 160) }));
  }

  // Follow-up opt-out / opt-in keywords and quick replies from automated follow-ups.
  const followup = await handleFollowupInbound(env, {
    conv,
    phone: normalizedPhone,
    text,
    replyId,
    lang: flowLang,
    isPaid,
  }).catch((err) => {
    console.error(JSON.stringify({ event: "wa_followup_inbound_error", message: String(err?.message || err).slice(0, 160) }));
    return null;
  });
  const sendSideFlow = async ({ payloads, patch }) => {
    const rendered = payloads.map(p => varyPrompt(sanitizePayload(p, streetAddress, false), previous, flowLang));
    const reply = rendered.map(payloadText).join(" ");
    await db.prepare(`UPDATE wa_conversations
      SET state = COALESCE(?, state), preferred_date = COALESCE(?, preferred_date),
          preferred_time = COALESCE(?, preferred_time), language = ?, history_json = ?, updated_at = unixepoch()
      WHERE phone = ?`)
      .bind(patch?.state || null, patch?.preferred_date || null, patch?.preferred_time || null, flowLang, recordTurn(reply), normalizedPhone).run();
    await humanTypingPause(typingStartedAt, deps);
    let sendResult = null;
    for (const p of rendered) sendResult = await sendWhatsAppPayload(env, p, send);
    return { reply, tier: conv?.discount_tier || 15, bookingId: conv?.booking_id || null, paymentUrl: conv?.payment_url || null, sendResult, payloads: rendered };
  };
  if (followup) return sendSideFlow(followup);

  // "Continuar reserva" / "Reservar próxima" from a follow-up: resume an unpaid reservation with a fresh
  // payment button, otherwise reopen the service categories.
  if (replyId === "fu:continue") replyId = !isPaid && conv?.booking_id && conv?.payment_url ? "pay:resend" : "menu:categories";

  const managed = await handleAppointmentManagement(env, ctx, {
    conv: { ...conv, phone: normalizedPhone },
    text,
    replyId,
    lang: flowLang,
    now,
    send,
  }).catch((err) => {
    console.error(JSON.stringify({ event: "wa_manage_error", message: String(err?.message || err).slice(0, 160) }));
    return null;
  });
  if (managed) return sendSideFlow(managed);

  const flowTier = normalizeDiscountTier(conv?.discount_tier || 15);
  const flowHesitated = detectHesitation(text) && !replyId;
  const flow = await runInteractiveFlow(env, {
    conv: { ...conv, phone: normalizedPhone },
    text,
    replyId,
    lang: flowLang,
    profileName,
    now,
    items: existingItems,
    tier: flowTier,
    hesitated: flowHesitated,
    history,
    pendingBooking,
    paidAddress: isPaid ? cleanStudioAddress(streetAddress) : "",
    messageId,
    isPaid,
    createPayment: async ({ items: payItems, date, time, name, email, tier }) => {
      const resolved = resolveCartWithDiscount(payItems, tier);
      const result = await upsertBookingAndPayment(env, ctx, {
        conv: { ...conv, phone: normalizedPhone },
        resolvedItems: resolved, send,
        date,
        time,
        name,
        email,
        tier,
        lang: flowLang,
      });
      return { bookingId: result.bookingId, paymentUrl: result.paymentUrl, totals: result.totals };
    },
  }).catch((err) => {
    console.error(JSON.stringify({ event: "wa_flow_error", message: String(err?.message || err).slice(0, 160) }));
    return null;
  });

  if (flow) {
    const rendered = flow.payloads.map(p => varyPrompt(sanitizePayload(p, streetAddress, isPaid && flow.addressReply), previous, flowLang));
    const historyText = rendered.map(payloadText).filter(Boolean).join(" ").slice(0, 900);
    const pick = (key, fallback) => (Object.prototype.hasOwnProperty.call(flow.patch, key) ? flow.patch[key] : fallback);
    await db.prepare(
      `UPDATE wa_conversations
       SET customer_name = ?, customer_email = ?, language = ?, state = ?,
           discount_tier = ?, items_json = ?, preferred_date = ?, preferred_time = ?,
           terms_accepted = ?, booking_id = ?, payment_url = ?, history_json = ?,
           updated_at = unixepoch()
       WHERE phone = ?`
    ).bind(
      pick("customer_name", conv?.customer_name || profileName || null),
      pick("customer_email", conv?.customer_email || null),
      flowLang,
      pick("state", conv?.state || "browsing"),
      pick("discount_tier", flowTier),
      pick("items_json", conv?.items_json || "[]"),
      pick("preferred_date", conv?.preferred_date || null),
      pick("preferred_time", conv?.preferred_time || null),
      pick("terms_accepted", conv?.terms_accepted ? 1 : 0),
      pick("booking_id", conv?.booking_id || null),
      pick("payment_url", conv?.payment_url || null),
      recordTurn(historyText),
      normalizedPhone,
    ).run();
    await humanTypingPause(typingStartedAt, deps);
    let lastResult = null;
    for (const p of rendered) {
      if (p.type === "typing_pause") {
        await sendTypingIndicator(env, p.messageId || messageId, send);
        await typingBeatPause(deps);
        continue;
      }
      lastResult = await sendWhatsAppPayload(env, p, send);
    }
    return {
      reply: historyText,
      tier: pick("discount_tier", flowTier),
      bookingId: pick("booking_id", conv?.booking_id || null),
      paymentUrl: pick("payment_url", conv?.payment_url || null),
      sendResult: lastResult,
      payloads: rendered,
    };
  }

  const nowMiami = miamiNowParts(now);
  const openDays = await getNextOpenDays(db, conv?.preferred_date || nowMiami.date, cartDurationMinutes(existingItems, 60), 4, now);
  const catalogText = compactCatalogSummary(flowTier);
  const systemPrompt = buildSystemPrompt({ conv, nowMiami, openDays, catalogText });
  const messages = [
    { role: "system", content: systemPrompt },
    ...history.map(({ role, content }) => ({ role, content: sanitizeUnpaidReply(content, streetAddress, false).replace(/https?:\/\/\S+/gi, "[link]") })),
    { role: "user", content: sanitizeUnpaidReply(text, streetAddress, false) },
  ];

  let aiOut = null;
  if (env.AI && typeof env.AI.run === "function") {
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const raw = await env.AI.run(PRIMARY_AI_MODEL, {
          messages,
          max_tokens: 700,
          temperature: 0.35,
          response_format: { type: "json_object" },
        });
        const candidate = parseAiJson(raw);
        if (typeof candidate?.reply !== "string") break;
        const copy = shortenCopy(sanitizeUnpaidReply(candidate.reply, streetAddress, false));
        if (copy && supportedFigures(copy, candidate.items?.length ? candidate.items : existingItems, openDays, candidate.date, flowTier) && !repeatsReply(copy, previous) &&
            !PAYMENT_PROVIDER.test(candidate.reply) && !/https?:\/\/|www\.|[?&]sig=/i.test(candidate.reply)) {
          // Informational responses must not silently change the cart, slot or consent.
          aiOut = candidate.action === "none" || !candidate.action
            ? { reply: copy, language: candidate.language, action: "none" }
            : { ...candidate, reply: copy };
          break;
        }
        messages[0] = { role: "system", content: systemPrompt + "\nResponde de nuevo sin repetir la última pregunta, sin enlaces ni proveedores de pago. Omite importes y horas que no puedas verificar." };
      }
    } catch (err) {
      console.error(JSON.stringify({ event: "wa_ai_error", message: String(err?.message || err).slice(0, 160) }));
    }
  }

  const lang = ["es", "en"].includes(aiOut?.language) ? aiOut.language : flowLang;
  const tr = (es, en) => (lang === "en" ? en : es);

  // Compute discount tier strictly server-side (15 -> 20 -> 25 -> 30 max)
  let nextTier = normalizeDiscountTier(conv?.discount_tier || 15);
  const hesitated = detectHesitation(text);
  if (!isPaid && (hesitated || ["negotiate_25", "negotiate_30"].includes(aiOut?.action))) {
    nextTier = nextDiscountTier(nextTier);
  }
  const tierIncreased = nextTier > normalizeDiscountTier(conv?.discount_tier || 15);

  // Merge validated items
  let nextRawItems = existingItems;
  if (Array.isArray(aiOut?.items) && aiOut.items.length > 0) {
    try {
      resolveCartWithDiscount(aiOut.items, nextTier);
      nextRawItems = aiOut.items;
    } catch { /* ignore invalid LLM service IDs */ }
  }

  let resolvedItems = [];
  if (nextRawItems.length > 0) {
    try {
      resolvedItems = resolveCartWithDiscount(nextRawItems, nextTier);
    } catch {
      resolvedItems = [];
    }
  }

  let nextDate = typeof aiOut?.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(aiOut.date)
    ? aiOut.date
    : conv?.preferred_date || null;
  let nextTime = typeof aiOut?.time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(aiOut.time)
    ? aiOut.time
    : conv?.preferred_time || null;
  const nextName = typeof aiOut?.customer_name === "string" && aiOut.customer_name.trim().length >= 2
    ? aiOut.customer_name.trim().slice(0, 100)
    : conv?.customer_name || profileName || null;
  const nextEmail = typeof aiOut?.customer_email === "string" && validEmail(aiOut.customer_email.trim())
    ? aiOut.customer_email.trim()
    : conv?.customer_email || null;
  const nextTerms = Boolean(conv?.terms_accepted || aiOut?.terms_accepted === true);

  const clarify = tr("¿Me das un poco más de detalle sobre tu consulta?", "Could you tell me a little more about your question?");
  let reply = aiOut?.reply?.trim() || (previous === clarify
    ? tr("María puede ayudarte directamente por WhatsApp al +1 304 850 5513.", "You can reach María directly on WhatsApp at +1 304 850 5513.")
    : clarify);

  // Check if any selected item is Consult-only
  const hasConsultOnly = resolvedItems.some(isConsultOnlyItem);
  if (hasConsultOnly) {
    const consultNote = tr(
      "Para tratamientos marcados para cotizar, María te da el precio personalizado directamente. Puedes escribirle al +1 304 850 5513 o si prefieres podemos agendar otro tratamiento del catálogo con descuento ahora mismo.",
      "For custom-quoted treatments, María provides pricing personally. You can message her at +1 304 850 5513, or we can book another catalog treatment with our current discount right now.",
    );
    if (!reply.includes("304 850 5513")) reply += "\n\n" + consultNote;
  }

  // Real availability validation if date/time requested
  let slotValid = false;
  if (nextDate && (aiOut?.date || aiOut?.time || aiOut?.action === "create_booking" || tierIncreased)) {
    const dur = cartDurationMinutes(resolvedItems.length ? resolvedItems : existingItems, 60);
    const avail = await getAvailableSlots(db, nextDate, dur, now);
    if (nextTime && avail.open && avail.slots.includes(nextTime)) {
      slotValid = true;
    } else if (nextTime) {
      nextTime = null;
      const altText = avail.open && avail.slots.length
        ? tr(
            `Ese horario no está disponible para ${nextDate}. Tenemos abiertos: ${avail.slots.join(", ")} (hora de Miami).`,
            `That time is not available on ${nextDate}. Open times are: ${avail.slots.join(", ")} (Miami time).`,
          )
        : tr(
            `No tenemos disponibilidad el ${nextDate}. Próximos horarios abiertos: ${openDays.slice(0, 2).map((d) => `${d.date} (${d.slots.slice(0, 4).join(", ")})`).join(" · ")}.`,
            `We have no openings on ${nextDate}. Next open times: ${openDays.slice(0, 2).map((d) => `${d.date} (${d.slots.slice(0, 4).join(", ")})`).join(" · ")}.`,
          );
      reply = altText;
    }
  }

  // Create or update booking + signed Merktop payment link
  let nextBookingId = conv?.booking_id || null;
  let nextPaymentUrl = conv?.payment_url || null;
  let paymentTotals = null;
  let nextState = conv?.state || "browsing";

  const readyToBook =
    !isPaid &&
    resolvedItems.length > 0 &&
    !hasConsultOnly &&
    slotValid &&
    Boolean(nextName) &&
    nextTerms &&
    (aiOut?.action === "create_booking" || (tierIncreased && conv?.booking_id && !isPaid));

  if (readyToBook) {
    try {
      const result = await upsertBookingAndPayment(env, ctx, {
        conv: { ...conv, phone: normalizedPhone },
        resolvedItems, send,
        date: nextDate,
        time: nextTime,
        name: nextName,
        email: nextEmail,
        tier: nextTier,
        lang,
      });
      nextBookingId = result.bookingId;
      nextPaymentUrl = result.paymentUrl;
      paymentTotals = result.totals;
      nextState = "awaiting_payment";
    } catch (err) {
      console.error(JSON.stringify({ event: "wa_payment_link_error", message: String(err?.message || err).slice(0, 160) }));
      reply += "\n\n" + tr(
        "En este momento el link de pago presentó una interrupción temporal. Inténtalo de nuevo en unos minutos o escribe directo a María al +1 304 850 5513.",
        "The payment link had a temporary hiccup. Please try again in a few minutes or message María directly at +1 304 850 5513.",
      );
    }
  } else if (tierIncreased && resolvedItems.length > 0 && !hasConsultOnly) {
    // Share exact server-computed negotiated quote right away
    const offer = offerForTier(nextTier);
    const quoteLines = resolvedItems.map((item) => {
      const name = [item.name[lang], item.optionName?.[lang]].filter(Boolean).join(" · ");
      return item.price == null ? name : `*${name}:* ${usdPrice(item.price)} (${enLabel(lang, offer)})`;
    });
    if (!reply.includes(usdPrice(resolvedItems[0].price ?? 0))) {
      reply += "\n\n" + quoteLines.join("\n");
    }
  }

  // Server-side address gating & dash cleanup
  const safeReply = sanitizeUnpaidReply(reply, streetAddress, false);

  // Short, professional copy with reply buttons so the client can keep tapping.
  let shortReply = shortenCopy(safeReply, 220);
  if (!shortReply) shortReply = tr("Con gusto te ayudo con tu reserva.", "I will gladly help you with your booking.");
  let payloads;
  if (paymentTotals && nextPaymentUrl && nextState === "awaiting_payment" && !isPaid) {
    // Booking created or renegotiated: deliver the native payment button (cta_url).
    const serviceLabel = resolvedItems
      .map((item) => [item.name[lang], item.optionName?.[lang]].filter(Boolean).join(" "))
      .join(" + ");
    payloads = [paymentPayload(normalizedPhone, {
      lang,
      name: nextName,
      serviceLabel,
      date: nextDate,
      time: nextTime,
      depositCents: paymentTotals.depositCents,
      totalCents: paymentTotals.knownCents || null,
      tier: nextTier,
      url: nextPaymentUrl,
      estimated: paymentTotals.estimated,
    })];
  } else if (aiOut?.action === "select_services" && resolvedItems.length === 1 && !hasConsultOnly && !isPaid && !nextPaymentUrl) {
    const item = resolvedItems[0];
    const id = "svc:" + item.serviceId + (item.optionId ? ":" + item.optionId : "");
    payloads = [buttonsMessage(normalizedPhone, {
      body: shortReply, buttons: [{ id, title: tr("Ver horarios", "View times") }],
    })];
  } else {
    payloads = [textMessage(normalizedPhone, shortReply)];
  }
  payloads = payloads.map((p) => sanitizePayload(p, streetAddress, isPaid));
  await db.prepare(
    `UPDATE wa_conversations
     SET customer_name = ?, customer_email = ?, language = ?, state = ?,
         discount_tier = ?, items_json = ?, preferred_date = ?, preferred_time = ?,
         terms_accepted = ?, booking_id = ?, payment_url = ?, history_json = ?,
         updated_at = unixepoch()
     WHERE phone = ?`,
  ).bind(
    nextName,
    nextEmail,
    lang,
    nextState,
    nextTier,
    JSON.stringify(nextRawItems),
    nextDate,
    nextTime,
    nextTerms ? 1 : 0,
    nextBookingId,
    nextPaymentUrl,
    recordTurn(payloads.map(payloadText).join(" ")),
    normalizedPhone,
  ).run();

  await humanTypingPause(deps.typingStartedAt || Date.now(), deps);
  let sendResult = null;
  for (const p of payloads) sendResult = await sendWhatsAppPayload(env, p, send);
  return { reply: payloads.map(payloadText).join(" "), tier: nextTier, bookingId: nextBookingId, paymentUrl: nextPaymentUrl, sendResult };
}

function enLabel(lang, offer) {
  return lang === "en" ? offer.labelEn : offer.labelEs;
}

export async function handleWhatsAppWebhook(request, env, ctx, deps = {}) {
  const url = new URL(request.url);

  if (request.method === "GET") {
    const mode = url.searchParams.get("hub.mode");
    const token = url.searchParams.get("hub.verify_token");
    const challenge = url.searchParams.get("hub.challenge") || "";
    const expectedToken = await resolveSecret(env.WHATSAPP_VERIFY_TOKEN);
    if (mode === "subscribe" && expectedToken && equalText(token, expectedToken)) {
      return new Response(challenge, {
        status: 200,
        headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
      });
    }
    return new Response("forbidden", { status: 403, headers: { "Cache-Control": "no-store" } });
  }

  if (request.method !== "POST") {
    return new Response("method_not_allowed", { status: 405 });
  }

  const appSecret = await resolveSecret(env.WHATSAPP_APP_SECRET);
  if (!appSecret) {
    return Response.json({ error: "not_configured" }, { status: 503 });
  }

  const rawBuf = await request.arrayBuffer();
  if (rawBuf.byteLength > 65536) {
    return Response.json({ error: "payload_too_large" }, { status: 413 });
  }
  const rawBytes = new Uint8Array(rawBuf);
  const sigHeader = request.headers.get("x-hub-signature-256") || "";
  const validSig = await verifyWhatsAppSignature(rawBytes, sigHeader, appSecret);
  if (!validSig) {
    return Response.json({ error: "invalid_signature" }, { status: 401 });
  }

  let payload;
  try {
    payload = JSON.parse(new TextDecoder().decode(rawBytes));
  } catch {
    return Response.json({ error: "invalid_json" }, { status: 400 });
  }

  const expectedPhoneId = env.WHATSAPP_PHONE_NUMBER_ID || DEFAULT_PHONE_NUMBER_ID;
  const tasks = [];
  const byPhone = new Map();

  for (const entry of payload?.entry || []) {
    for (const change of entry?.changes || []) {
      if (change?.field !== "messages") continue;
      const value = change.value || {};
      const phoneId = value.metadata?.phone_number_id;
      if (phoneId !== expectedPhoneId) continue;

      const contacts = value.contacts || [];
      for (const message of value.messages || []) {
        if (!message?.id || !message?.from) continue;
        const replyId =
          message.type === "interactive"
            ? message.interactive?.button_reply?.id || message.interactive?.list_reply?.id || null
            : message.type === "button"
              ? message.button?.payload || null
              : null;
        const text =
          message.type === "text"
            ? message.text?.body
            : message.type === "button"
              ? message.button?.text
              : message.type === "interactive"
                ? message.interactive?.button_reply?.title || message.interactive?.list_reply?.title || replyId
                : "";
        const isAudio = message.type === "audio";
        if (!isAudio && (!text || !text.trim()) && !replyId) continue;

        const dedupe = await env.BOOKINGS_DB.prepare(
          "INSERT OR IGNORE INTO wa_messages(message_id, phone) VALUES (?, ?)",
        ).bind(message.id, normalizePhone(message.from)).run();
        if (!dedupe.meta.changes) continue;

        const contact = contacts.find((c) => c.wa_id === message.from) || contacts[0];
        const profileName = contact?.profile?.name || null;

        const processText = (body, unclearVoice = false) => processInboundMessage(env, ctx, {
          phone: message.from,
          text: body,
          unclearVoice,
          replyId,
          profileName,
          messageId: message.id,
        }, deps);

        // Preserve order within a webhook, including when the first turn needs transcription.
        const processMessage = async () => {
          if (!isAudio) return processText(String(text || "").trim());
          const transcript = await resolveVoiceNoteText(env, message, deps.send || fetch);
          return processText(transcript || "", !transcript);
        };
        const prior = byPhone.get(message.from);
        const task = prior ? prior.then(processMessage, processMessage) : processMessage();
        byPhone.set(message.from, task);
        tasks.push(task);
      }
    }
  }

  if (tasks.length > 0) {
    const work = Promise.allSettled(tasks).then((results) => {
      for (const r of results) {
        if (r.status === "rejected") {
          console.error(JSON.stringify({ event: "wa_message_failed", error: String(r.reason).slice(0, 160) }));
        }
      }
    });
    if (ctx?.waitUntil) ctx.waitUntil(work);
    else await work;
  }

  return Response.json({ ok: true }, { status: 200 });
}
