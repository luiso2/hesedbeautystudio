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
  normalizePhone,
  resolveSecret,
  sanitizeUnpaidReply,
  scheduleWhatsApp,
} from "./whatsapp-outbox.js";
import {
  buttonsMessage,
  runInteractiveFlow,
  sendTypingIndicator,
  sendWhatsAppPayload,
  paymentPayload,
  shortenCopy,
} from "./whatsapp-interactive.js";
import { resolveVoiceNoteText } from "./whatsapp-voice.js";
import { handleAppointmentManagement } from "./whatsapp-reminders.js";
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
  return /\b(hello|hi|book|appointment|price|how much|available|schedule|massage|facial|waxing|expensive|discount|please|thank you)\b/i.test(t) &&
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
REGLAS ESTRICTAS:
1. NUNCA uses guiones largos (—), guiones medianos (–) ni viñetas con guion. Usa texto limpio y natural.
2. NUNCA reveles la dirección exacta de la calle antes de que el depósito esté pagado. Antes del pago solo di "West Miami, FL 33144".
3. NUNCA menciones "Merktop", "Stripe" ni el nombre de ningún procesador, plataforma o proveedor de pagos a la clienta. Habla siempre estrictamente como María Hesed / el estudio, como si el estudio gestionara directamente toda la reserva y el pago.
4. NUNCA inventes precios, servicios ni horarios. Usa SOLO el catálogo y los horarios abiertos abajo.
5. ESTRATEGIA DE VENTAS Y RETENCIÓN (muy importante):
   - Arrancas siempre con el 15% de descuento del catálogo.
   - Si el cliente duda, dice que está caro, dice que lo va a pensar o está por irse, NO lo dejes ir: ofrece la "Oferta de Año Nuevo" con 25% de descuento (action: "negotiate_25").
   - Si aún duda después del 25% o insiste en que se le sale del presupuesto, cierra con la "Oferta especial de Año Nuevo" del 30% máximo (action: "negotiate_30").
   - NUNCA ofrezcas más de 30% de descuento.
   - El depósito es US$40 por servicio (o el precio completo negociado si queda por debajo de US$40).
6. Para los servicios marcados "Consultar con María" o "Consultar" (Fibroblast en párpado, Plasma Pen, Diseño de Cejas, Laminado de Cejas, Lash Lifting, Depilación espalda completa), explica que María los cotiza personalmente, ofrece conectarlo con ella (+1 304 850 5513) o agendar otro tratamiento con oferta (action: "handoff_maria").
7. Para generar el link de pago necesitas: servicio(s), fecha y hora disponible, nombre completo, correo electrónico y aceptación de las condiciones de reserva (reembolso dentro de las 24 horas siguientes al pago). Pide solo los datos que falten de forma amable y breve.
8. Cuando tengas servicio(s), fecha, hora disponible, nombre, correo y aceptación de términos, usa action: "create_booking". El servidor calculará los precios exactos y anexará el link oficial de pago seguro del estudio. No inventes URLs de pago.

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

Horarios reales disponibles (hora de Miami, lun a sáb 09:00 a 19:00, domingo cerrado):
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

function formatPaymentSummary(resolvedItems, totals, savingsCents, offer, paymentUrl, date, time, lang) {
  const en = lang === "en";
  const tr = (es, english) => (en ? english : es);
  const lines = [
    "",
    `*${en ? offer.labelEn : offer.labelEs}*`,
    `*${tr("Fecha y hora", "Date and time")}:* ${date} · ${time} (Miami)`,
  ];
  for (const item of resolvedItems) {
    const name = [item.name[lang], item.optionName?.[lang]].filter(Boolean).join(" · ");
    const p = item.price == null
      ? tr("Por cotizar", "To be quoted")
      : (item.from ? tr("Desde ", "From ") : "") + usdPrice(item.price);
    lines.push(`*${name}:* ${p}`);
  }
  if (savingsCents > 0) {
    lines.push(`*${tr("Tu ahorro", "Your savings")}:* ${usdPrice(savingsCents / 100)}`);
  }
  lines.push(`*${tr("Depósito para reservar", "Deposit to reserve")}:* ${usdPrice(totals.depositCents / 100)}`);
  lines.push(`*${tr("Link seguro de pago", "Secure payment link")}:* ${paymentUrl}`);
  lines.push(tr(
    "Apenas completes tu depósito te enviaremos aquí mismo la confirmación completa con la dirección exacta del estudio en West Miami.",
    "As soon as your deposit is paid, we will send your full confirmation and exact West Miami studio address right here.",
  ));
  return lines.join("\n");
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
      "SELECT id, payment_status FROM booking_requests WHERE id = ?",
    ).bind(conv.booking_id).first();
    if (existing && existing.payment_status === "awaiting_payment") {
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
  return [i.body?.text, i.action?.parameters?.url].filter(Boolean).join(" ");
}

function sanitizePayload(p, streetAddress, isPaid) {
  const clean = (v) => sanitizeUnpaidReply(v, streetAddress, isPaid);
  if (p.type === "text") return { ...p, text: { ...p.text, body: clean(p.text.body) } };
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

export async function processInboundMessage(env, ctx, { phone, text, profileName, messageId, replyId = null }, deps = {}) {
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
  if (conv?.booking_id) {
    const b = await db.prepare("SELECT payment_status FROM booking_requests WHERE id = ?")
      .bind(conv.booking_id)
      .first();
    isPaid = b?.payment_status === "paid";
  }

  const nowMiami = miamiNowParts(now);
  const existingItems = safeParseArray(conv?.items_json);
  const durationMin = cartDurationMinutes(existingItems, 60);
  const openDays = await getNextOpenDays(db, conv?.preferred_date || nowMiami.date, durationMin, 4, now);
  const catalogText = compactCatalogSummary(conv?.discount_tier || 15);
  const history = safeParseArray(conv?.history_json).slice(-MAX_HISTORY);

  // Native typing indicator ("escribiendo...") as soon as the inbound message is received.
  const typingStartedAt = Date.now();
  deps = { ...deps, typingStartedAt };
  if (messageId) await sendTypingIndicator(env, messageId, send);

  // New lead: notify María once per conversation when the client shares her name or picks a service.
  try {
    if (!conv?.maria_lead_notified_at) {
      const pickedService = replyId && /^(svc|opt):/.test(replyId);
      const sharedName = Boolean(profileName) || (conv?.state === "flow_name" && String(text || "").trim().length >= 2);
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
    lang: conv?.language === "en" || (!replyId && detectEnglish(text)) ? "en" : "es",
    isPaid,
  }).catch((err) => {
    console.error(JSON.stringify({ event: "wa_followup_inbound_error", message: String(err?.message || err).slice(0, 160) }));
    return null;
  });
  if (followup) {
    const rendered = followup.payloads.map((p) => sanitizePayload(p, streetAddress, isPaid));
    if (followup.patch?.state) {
      await db.prepare("UPDATE wa_conversations SET state = ?, updated_at = unixepoch() WHERE phone = ?")
        .bind(followup.patch.state, normalizedPhone).run();
    }
    await humanTypingPause(typingStartedAt, deps);
    let lastResult = null;
    for (const p of rendered) lastResult = await sendWhatsAppPayload(env, p, send);
    return { reply: rendered.map(payloadText).join(" "), tier: conv?.discount_tier || 15, bookingId: conv?.booking_id || null, paymentUrl: conv?.payment_url || null, sendResult: lastResult, payloads: rendered };
  }

  // "Continuar reserva" / "Reservar próxima" from a follow-up: resume an unpaid reservation with a fresh
  // payment button, otherwise reopen the service categories.
  if (replyId === "fu:continue") replyId = !isPaid && conv?.booking_id && conv?.payment_url ? "pay:resend" : "menu:categories";

  const managed = await handleAppointmentManagement(env, ctx, {
    conv: { ...conv, phone: normalizedPhone },
    text,
    replyId,
    lang: conv?.language === "en" || (!replyId && detectEnglish(text)) ? "en" : "es",
    now,
    send,
  }).catch((err) => {
    console.error(JSON.stringify({ event: "wa_manage_error", message: String(err?.message || err).slice(0, 160) }));
    return null;
  });
  if (managed) {
    const rendered = managed.payloads.map((p) => sanitizePayload(p, streetAddress, isPaid));
    if (managed.patch.state) {
      await db.prepare("UPDATE wa_conversations SET state = ?, updated_at = unixepoch() WHERE phone = ?")
        .bind(managed.patch.state, normalizedPhone).run();
    }
    await humanTypingPause(typingStartedAt, deps);
    let lastResult = null;
    for (const p of rendered) lastResult = await sendWhatsAppPayload(env, p, send);
    return { reply: rendered.map(payloadText).join(" "), tier: conv?.discount_tier || 15, bookingId: conv?.booking_id || null, paymentUrl: conv?.payment_url || null, sendResult: lastResult, payloads: rendered };
  }

  const flowLang = conv?.language === "en" || (!replyId && detectEnglish(text)) ? "en" : "es";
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
    const rendered = flow.payloads.map((p) => sanitizePayload(p, streetAddress, isPaid));
    const historyText = rendered.map(payloadText).join(" ").slice(0, 900);
    const nextHistoryFlow = [
      ...history,
      { role: "user", content: String(text || replyId || "").slice(0, 600) },
      { role: "assistant", content: historyText },
    ].slice(-MAX_HISTORY);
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
      JSON.stringify(nextHistoryFlow),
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

  const systemPrompt = buildSystemPrompt({ conv, nowMiami, openDays, catalogText });
  const messages = [
    { role: "system", content: systemPrompt },
    ...history,
    { role: "user", content: text },
  ];

  let aiOut = null;
  if (env.AI && typeof env.AI.run === "function") {
    try {
      const raw = await env.AI.run(PRIMARY_AI_MODEL, {
        messages,
        max_tokens: 700,
        temperature: 0.35,
        response_format: { type: "json_object" },
      });
      aiOut = parseAiJson(raw);
    } catch (err) {
      console.error(JSON.stringify({ event: "wa_ai_error", message: String(err?.message || err).slice(0, 160) }));
    }
  }

  const lang = aiOut?.language === "en" || (!aiOut && detectEnglish(text))
    ? "en"
    : (conv?.language || "es");
  const tr = (es, en) => (lang === "en" ? en : es);

  // Compute discount tier strictly server-side (15 -> 25 -> 30 max)
  let nextTier = normalizeDiscountTier(conv?.discount_tier || 15);
  const hesitated = detectHesitation(text);
  if (aiOut?.action === "negotiate_30") {
    nextTier = 30;
  } else if (aiOut?.action === "negotiate_25") {
    nextTier = Math.max(nextTier, 25);
  } else if (hesitated) {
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
  const nextTerms = Boolean(conv?.terms_accepted || aiOut?.terms_accepted);

  let reply = typeof aiOut?.reply === "string" && aiOut.reply.trim()
    ? aiOut.reply.trim()
    : tr(
        "¡Hola! Bienvenida a María Hesed Aesthetic Studio en West Miami, FL 33144. Cuéntame qué tratamiento te interesa y te comparto nuestra promoción vigente y horarios disponibles.",
        "Hi! Welcome to María Hesed Aesthetic Studio in West Miami, FL 33144. Tell me which treatment you are interested in and I will share our current offer and available times.",
      );

  // Check if any selected item is Consult-only
  const hasConsultOnly = resolvedItems.some(isConsultOnlyItem);
  if (hasConsultOnly) {
    const consultNote = tr(
      "Para tratamientos marcados para cotizar, María te da el precio personalizado directamente. Puedes escribirle al +1 304 850 5513 o si prefieres podemos agendar otro tratamiento del catálogo con descuento ahora mismo.",
      "For custom-quoted treatments, María provides pricing personally. You can message her at +1 304 850 5513, or we can book another catalog treatment with our current discount right now.",
    );
    if (!reply.includes("786")) reply += "\n\n" + consultNote;
  }

  // Real availability validation if date/time requested
  let slotValid = false;
  if (nextDate) {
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
      reply += "\n\n" + altText;
    }
  }

  // Create or update booking + signed Merktop payment link
  let nextBookingId = conv?.booking_id || null;
  let nextPaymentUrl = conv?.payment_url || null;
  let nextState = conv?.state || "browsing";

  const readyToBook =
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
      nextState = "awaiting_payment";
      reply += formatPaymentSummary(
        resolvedItems,
        result.totals,
        result.savingsCents,
        result.offer,
        result.paymentUrl,
        nextDate,
        nextTime,
        lang,
      );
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
  const safeReply = sanitizeUnpaidReply(reply, streetAddress, isPaid);

  const nextHistory = [
    ...history,
    { role: "user", content: text.slice(0, 600) },
    { role: "assistant", content: safeReply.slice(0, 900) },
  ].slice(-MAX_HISTORY);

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
    JSON.stringify(nextHistory),
    normalizedPhone,
  ).run();

  // Short, professional copy with reply buttons so the client can keep tapping.
  let shortReply = shortenCopy(safeReply, 220);
  if (!shortReply) shortReply = tr("Con gusto te ayudo con tu reserva.", "I will gladly help you with your booking.");
  let payloads;
  if (readyToBook && nextPaymentUrl && nextState === "awaiting_payment" && !isPaid) {
    // Booking created or renegotiated: deliver the native payment button (cta_url).
    const bookingRow = await db.prepare(
      "SELECT deposit_cents, payment_total_cents FROM booking_requests WHERE id = ?",
    ).bind(nextBookingId).first();
    const serviceLabel = resolvedItems
      .map((item) => [item.name[lang], item.optionName?.[lang]].filter(Boolean).join(" "))
      .join(" + ");
    payloads = [paymentPayload(normalizedPhone, {
      lang,
      name: nextName,
      serviceLabel,
      date: nextDate,
      time: nextTime,
      depositCents: bookingRow?.deposit_cents ?? 4000,
      totalCents: bookingRow?.payment_total_cents ?? null,
      tier: nextTier,
      url: nextPaymentUrl,
      estimated: false,
    })];
  } else {
    payloads = [buttonsMessage(normalizedPhone, {
      body: shortReply,
      buttons: nextPaymentUrl && !isPaid && nextState === "awaiting_payment"
        ? [
            { id: "pay:resend", title: tr("Ver pago", "View payment") },
            { id: "menu:categories", title: tr("Ver servicios", "See services") },
          ]
        : [{ id: "menu:categories", title: tr("Ver servicios", "See services") }],
    })];
  }
  payloads = payloads.map((p) => sanitizePayload(p, streetAddress, isPaid));
  await humanTypingPause(deps.typingStartedAt || Date.now(), deps);
  let sendResult = null;
  for (const p of payloads) sendResult = await sendWhatsAppPayload(env, p, send);
  return { reply: shortReply, tier: nextTier, bookingId: nextBookingId, paymentUrl: nextPaymentUrl, sendResult };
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

        const processText = (body) => processInboundMessage(env, ctx, {
          phone: message.from,
          text: body,
          replyId,
          profileName,
          messageId: message.id,
        }, deps);

        if (isAudio) {
          tasks.push(resolveVoiceNoteText(env, message, deps.send || fetch).then((transcript) => {
            if (transcript) return processText(transcript);
          }));
        } else {
          tasks.push(processText(String(text || "").trim()));
        }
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
