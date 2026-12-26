// Automated WhatsApp client follow-ups for María Hesed Aesthetic Studio.
// 1) Abandoned booking / lead: 2h+ after the client's last message, inside the 24h service window.
// 2) Post-service: 3h+ after the appointment ends (paid bookings), asking about the experience and inviting a review.
// 3) 30-day re-booking: ~30 days after the service, naming the service they had.
// Each follow-up is sent at most once per lead episode / booking (wa_followups), respects opt-outs,
// and is only sent between 09:00 and 21:00 Miami time. Outside the 24h customer service window,
// post-service and 30-day follow-ups use approved WhatsApp templates; otherwise they wait.
import { resolveSecret, normalizePhone } from "./whatsapp-outbox.js";
import { rowDurationMinutes } from "./whatsapp-availability.js";
import { miamiWallTimeToMs } from "./whatsapp-reminders.js";
import {
  buttonsMessage,
  ctaUrlMessage,
  firstName,
  textMessage,
} from "./whatsapp-interactive.js";
import { miamiNowParts } from "./whatsapp-availability.js";

const GRAPH_VERSION = "v21.0";
const DEFAULT_PHONE_NUMBER_ID = "1533339776526149";
const HOUR = 3600;


export const QUIET_START_HOUR = 21; // no proactive messages from 21:00
export const QUIET_END_HOUR = 9; // until 09:00 Miami time
export const ABANDONED_AFTER_SEC = 2 * HOUR;
export const ABANDONED_UNTIL_SEC = 23 * HOUR; // stay safely inside the 24h window
export const SESSION_WINDOW_SEC = 24 * HOUR;
export const POST_SERVICE_AFTER_MIN = 3 * 60;
export const POST_SERVICE_UNTIL_MIN = 72 * 60;
export const REBOOK_AFTER_DAYS = 30;
export const REBOOK_UNTIL_DAYS = 37;
export const REVIEW_PAGE_URL = "https://mariahesed.com/resena";
const MAX_ATTEMPTS = 8;
const CLAIM_STALE_SEC = 15 * 60;

export const DEFAULT_TEMPLATES = {
  post_service: { es: "hesed_post_service_followup", en: "hesed_post_service_followup" },
  rebook_30d: { es: "hesed_rebooking_30d", en: "hesed_rebooking_30d" },
};

// ---------------------------------------------------------------- time helpers

export function miamiHour(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", hourCycle: "h23", hour: "2-digit", minute: "2-digit",
  }).formatToParts(now);
  const h = Number(parts.find((p) => p.type === "hour")?.value || 0) % 24;
  const m = Number(parts.find((p) => p.type === "minute")?.value || 0);
  return h + m / 60;
}

export function isDaytimeMiami(now = new Date()) {
  const h = miamiHour(now);
  return h >= QUIET_END_HOUR && h < QUIET_START_HOUR;
}

const sec = (d) => Math.floor(d.getTime() / 1000);

// ---------------------------------------------------------------- opt in / out

const OPT_OUT = /^(?:baja|stop|unsubscribe|cancelar suscripci[oó]n|no m[aá]s mensajes|no me escribas(?: m[aá]s)?|no me env[ií]es(?: m[aá]s)? mensajes|darme de baja|quiero darme de baja|dejar de recibir mensajes)[\s.!]*$/i;
const OPT_IN = /^(?:alta|start|reactivar mensajes|quiero recibir mensajes)[\s.!]*$/i;
const DECLINED = /\b(no me interesa|no,? gracias|no gracias|not interested|no thanks)\b/i;

export function detectOptOut(text, replyId) {
  if (replyId === "fu:stop") return true;
  return OPT_OUT.test(String(text || "").trim());
}

export function detectOptIn(text) {
  return OPT_IN.test(String(text || "").trim());
}

async function isOptedOut(db, phone) {
  const row = await db.prepare("SELECT phone FROM wa_opt_outs WHERE phone = ?").bind(phone).first();
  return Boolean(row);
}

// ---------------------------------------------------------------- copy helpers

function safeJson(json, fallback) {
  try { const v = JSON.parse(json || ""); return v ?? fallback; } catch { return fallback; }
}

export function bookingServiceLabel(booking, lang = "es") {
  const items = safeJson(booking?.items_json, []);
  const names = Array.isArray(items)
    ? items.map((i) => [i?.name?.[lang] || i?.name?.es, i?.optionName?.[lang] || i?.optionName?.es].filter(Boolean).join(" "))
      .filter(Boolean)
    : [];
  const label = names.length ? names.join(" + ") : [booking?.service_name, booking?.option_name].filter(Boolean).join(" ");
  return String(label || (lang === "en" ? "your treatment" : "tu tratamiento")).trim();
}

function greeting(name, lang) {
  const first = firstName(name);
  if (lang === "en") return first ? "Hello " + first + ", " : "Hello, ";
  return first ? "Hola " + first + ", " : "Hola, ";
}

function lowerFirst(s) {
  // Service names are catalog titles ("Maderoterapia Corporal"); mid-sentence they read naturally in lowercase.
  return String(s || "").toLocaleLowerCase("es");
}

export function abandonedPayload(to, conv, lang = "es") {
  const en = lang === "en";
  const g = greeting(conv.customer_name, lang);
  const pendingPayment = conv.state === "awaiting_payment" && conv.booking_id && conv.payment_url;
  if (pendingPayment) {
    return buttonsMessage(to, {
      body: en
        ? g + "your reservation at María Hesed is still pending confirmation. Whenever you wish, you can complete it and we will keep your time reserved."
        : g + "tu reserva en María Hesed sigue pendiente de confirmación. Cuando gustes, puedes completarla y te dejamos tu horario reservado.",
      buttons: [
        { id: "pay:resend", title: en ? "Complete booking" : "Completar reserva" },
        { id: "fu:stop", title: en ? "No more messages" : "No más mensajes" },
      ],
    });
  }
  return buttonsMessage(to, {
    body: en
      ? g + "we noticed your booking at María Hesed is not finished yet. Would you like to continue? We will gladly help you choose your treatment and time."
      : g + "notamos que tu reserva en María Hesed aún no está completa. ¿Deseas continuarla? Con gusto te ayudamos a elegir tu tratamiento y horario.",
    buttons: [
      { id: "fu:continue", title: en ? "Continue booking" : "Continuar reserva" },
      { id: "fu:stop", title: en ? "No more messages" : "No más mensajes" },
    ],
  });
}

export function postServiceSessionPayload(to, booking, lang = "es", reviewUrl = REVIEW_PAGE_URL) {
  const en = lang === "en";
  const g = greeting(booking.customer_name, lang);
  const svc = lowerFirst(bookingServiceLabel(booking, lang));
  return ctaUrlMessage(to, {
    body: en
      ? g + "thank you for visiting María Hesed for your " + svc + ". How was your experience? Your feedback helps us care for every detail, and you can leave a review with the button below or simply reply here."
      : g + "gracias por visitarnos en María Hesed para tu " + svc + ". ¿Cómo fue tu experiencia? Tu opinión nos ayuda a cuidar cada detalle. Puedes dejar tu reseña en el botón o simplemente respondernos por aquí.",
    displayText: en ? "Leave a review" : "Dejar mi reseña",
    url: reviewUrl,
  });
}

export function rebookSessionPayload(to, booking, lang = "es") {
  const en = lang === "en";
  const g = greeting(booking.customer_name, lang);
  const svc = lowerFirst(bookingServiceLabel(booking, lang));
  return buttonsMessage(to, {
    body: en
      ? g + "it has been about a month since your " + svc + " at María Hesed. If you would like to maintain your results, we will gladly help you book your next session."
      : g + "hace aproximadamente un mes disfrutaste tu " + svc + " en María Hesed. Si deseas mantener tus resultados, con gusto te ayudamos a reservar tu próxima sesión.",
    buttons: [
      { id: "fu:continue", title: en ? "Book next session" : "Reservar próxima" },
      { id: "fu:stop", title: en ? "No more messages" : "No más mensajes" },
    ],
  });
}

/** Template message for sends outside the 24h window. Body has one variable: the service name. */
export function templatePayload(to, kind, booking, lang = "es", env = {}) {
  const key = lang === "en" ? "en" : "es";
  const override = env["WHATSAPP_TEMPLATE_" + kind.toUpperCase() + "_" + key.toUpperCase()];
  const name = override || DEFAULT_TEMPLATES[kind][key];
  const svc = lowerFirst(bookingServiceLabel(booking, key)).slice(0, 120);
  const components = [{ type: "body", parameters: [{ type: "text", text: svc }] }];
  if (kind === "rebook_30d") {
    components.push({ type: "button", sub_type: "quick_reply", index: "0", parameters: [{ type: "payload", payload: "fu:continue" }] });
  }
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: normalizePhone(to),
    type: "template",
    template: { name, language: { code: key === "en" ? "en_US" : "es" }, components },
  };
}

// ---------------------------------------------------------------- sending

async function graphSend(env, payload, send) {
  const token = await resolveSecret(env.WHATSAPP_ACCESS_TOKEN);
  const phoneNumberId = env.WHATSAPP_PHONE_NUMBER_ID || DEFAULT_PHONE_NUMBER_ID;
  if (!token || !phoneNumberId) return { ok: false, code: "not_configured" };
  const response = await send("https://graph.facebook.com/" + GRAPH_VERSION + "/" + phoneNumberId + "/messages", {
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(10000),
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const metaCode = data?.error?.code;
    return {
      ok: false,
      code: metaCode === 131047 ? "outside_24h" : "provider_" + response.status,
      metaCode,
      error: data?.error?.message || "http_" + response.status,
    };
  }
  const id = data?.messages?.[0]?.id;
  if (!id) return { ok: false, code: "missing_receipt" };
  return { ok: true, id };
}

// ---------------------------------------------------------------- tracking

async function claim(db, { kind, subjectKey, episode, phone, bookingId }, nowSec) {
  await db.prepare(
    "INSERT OR IGNORE INTO wa_followups(kind, subject_key, episode, phone, booking_id) VALUES (?, ?, ?, ?, ?)",
  ).bind(kind, subjectKey, episode, phone, bookingId || null).run();
  const res = await db.prepare(
    `UPDATE wa_followups SET status = 'sending', claimed_at = ?, attempts = attempts + 1, updated_at = ?
     WHERE kind = ? AND subject_key = ? AND episode = ?
       AND (status = 'pending' OR (status = 'sending' AND COALESCE(claimed_at, 0) < ?))
       AND retry_at <= ?`,
  ).bind(nowSec, nowSec, kind, subjectKey, episode, nowSec - CLAIM_STALE_SEC, nowSec).run();
  return Boolean(res.meta.changes);
}

async function finish(db, row, status, fields = {}) {
  await db.prepare(
    `UPDATE wa_followups SET status = ?, channel = COALESCE(?, channel), provider_id = COALESCE(?, provider_id),
       last_error = ?, retry_at = ?, sent_at = CASE WHEN ? = 'sent' THEN unixepoch() ELSE sent_at END, updated_at = unixepoch()
     WHERE kind = ? AND subject_key = ? AND episode = ?`,
  ).bind(
    status, fields.channel || null, fields.providerId || null, fields.error || null, fields.retryAt || 0, status,
    row.kind, row.subjectKey, row.episode,
  ).run();
}

async function attemptsOf(db, row) {
  const r = await db.prepare("SELECT attempts FROM wa_followups WHERE kind = ? AND subject_key = ? AND episode = ?")
    .bind(row.kind, row.subjectKey, row.episode).first();
  return Number(r?.attempts || 0);
}

async function languageFor(db, phone) {
  const row = await db.prepare("SELECT language FROM wa_conversations WHERE phone = ?").bind(phone).first();
  return row?.language === "en" ? "en" : "es";
}

async function lastInbound(db, phone) {
  const row = await db.prepare("SELECT last_inbound_at FROM wa_conversations WHERE phone = ?").bind(phone).first();
  return row?.last_inbound_at ? Number(row.last_inbound_at) : null;
}

function phoneKey(phone) {
  return normalizePhone(phone);
}

async function paidBookingsByPhone(db) {
  const { results } = await db.prepare(
    `SELECT b.*, EXISTS(SELECT 1 FROM customer_reviews r WHERE r.booking_id = b.id) AS has_review
     FROM booking_requests b
     WHERE b.payment_status = 'paid' AND b.status NOT IN ('cancelled', 'declined') AND b.cancelled_at IS NULL
       AND b.requested_date >= date('now', '-45 day')`,
  ).all();
  return results || [];
}

function appointmentEndSec(b) {
  const start = miamiWallTimeToMs(b.requested_date, b.requested_time);
  if (!Number.isFinite(start)) return NaN;
  return Math.floor(start / 1000) + rowDurationMinutes(b, 60) * 60;
}

async function reviewUrl(db) {
  try {
    const row = await db.prepare("SELECT value FROM studio_settings WHERE name = 'google_review_url'").first();
    const v = String(row?.value || "");
    if (/^https:\/\/(search\.google\.com|www\.google\.com|g\.page)\//.test(v)) return v;
  } catch { /* default */ }
  return REVIEW_PAGE_URL;
}

// ---------------------------------------------------------------- cron entry point

export async function sendDueFollowups(env, { now = new Date(), send } = {}) {
  const db = env.BOOKINGS_DB;
  const summary = { abandoned: 0, post_service: 0, rebook_30d: 0, waiting: 0, skipped: 0 };
  if (!db) return summary;
  if (!isDaytimeMiami(now)) return { ...summary, quiet: true };
  const deliver = send || fetch;
  const nowSec = sec(now);

  let optedOut;
  try {
    const { results } = await db.prepare("SELECT phone FROM wa_opt_outs").all();
    optedOut = new Set((results || []).map((r) => phoneKey(r.phone)));
    await db.prepare("SELECT id FROM wa_followups LIMIT 1").first();
  } catch (err) {
    if (/no such table/i.test(String(err))) return { ...summary, migration_pending: true };
    throw err;
  }

  const deliverClaimed = async (row, payload, channel) => {
    let res;
    try { res = await graphSend(env, payload, deliver); } catch (err) { res = { ok: false, code: "network", error: String(err?.message || err) }; }
    if (res.ok) {
      await finish(db, row, "sent", { channel, providerId: res.id });
      summary[row.kind]++;
      return;
    }
    const attempts = await attemptsOf(db, row);
    const permanent = res.code === "not_configured" ? false : attempts >= MAX_ATTEMPTS;
    const delay = Math.min(6 * HOUR, 15 * 60 * 2 ** Math.min(5, attempts));
    await finish(db, row, permanent ? "failed" : "pending", {
      channel, error: String(res.metaCode || res.code || "send_failed").slice(0, 80), retryAt: nowSec + delay,
    });
    console.error(JSON.stringify({ event: "wa_followup_failed", kind: row.kind, code: res.code, metaCode: res.metaCode }));
  };

  // ---- 1) abandoned booking / lead (only inside the 24h window)
  try {
    const { results } = await db.prepare(
      `SELECT * FROM wa_conversations WHERE last_inbound_at <= ? AND last_inbound_at >= ?`,
    ).bind(nowSec - ABANDONED_AFTER_SEC, nowSec - ABANDONED_UNTIL_SEC).all();
    const paid = await paidBookingsByPhone(db);
    for (const conv of results || []) {
      const phone = phoneKey(conv.phone);
      if (optedOut.has(phone)) continue;
      if (conv.state === "booked") continue;
      if (conv.booking_id) {
        const b = await db.prepare("SELECT payment_status, status FROM booking_requests WHERE id = ?").bind(conv.booking_id).first();
        if (b && (b.payment_status === "paid" || b.status === "cancelled")) continue;
      }
      // Already has an upcoming paid appointment (for example booked on the website): nothing to recover.
      const today = miamiNowParts(now).date;
      if (paid.some((b) => phoneKey(b.customer_phone) === phone && b.requested_date >= today)) continue;
      const history = safeJson(conv.history_json, []);
      const lastUser = Array.isArray(history) ? [...history].reverse().find((h) => h?.role === "user") : null;
      if (lastUser && DECLINED.test(String(lastUser.content || ""))) continue;
      const row = { kind: "abandoned", subjectKey: phone, episode: String(conv.last_inbound_at) };
      if (!(await claim(db, { ...row, phone }, nowSec))) continue;
      const lang = conv.language === "en" ? "en" : "es";
      await deliverClaimed(row, abandonedPayload(phone, conv, lang), "session");
    }
  } catch (err) {
    console.error(JSON.stringify({ event: "wa_followup_abandoned_error", message: String(err?.message || err).slice(0, 160) }));
  }

  // ---- 2) and 3) post-service review and 30-day re-booking
  try {
    const bookings = await paidBookingsByPhone(db);
    const url = await reviewUrl(db);
    for (const b of bookings) {
      const phone = phoneKey(b.customer_phone);
      if (!phone || phone.length < 10) continue;
      const end = appointmentEndSec(b);
      if (!Number.isFinite(end)) continue;
      const sinceMin = (nowSec - end) / 60;

      const jobs = [];
      if (sinceMin >= POST_SERVICE_AFTER_MIN && sinceMin <= POST_SERVICE_UNTIL_MIN && !b.has_review) {
        jobs.push({ kind: "post_service", episode: b.id });
      }
      if (sinceMin >= REBOOK_AFTER_DAYS * 24 * 60 && sinceMin <= REBOOK_UNTIL_DAYS * 24 * 60) {
        // Skip if the client already booked another paid appointment after this one.
        const rebooked = bookings.some((o) => o.id !== b.id && phoneKey(o.customer_phone) === phone
          && miamiWallTimeToMs(o.requested_date, o.requested_time) / 1000 > end);
        if (!rebooked) jobs.push({ kind: "rebook_30d", episode: b.id });
      }

      for (const job of jobs) {
        const row = { kind: job.kind, subjectKey: b.id, episode: job.episode };
        if (optedOut.has(phone)) {
          await db.prepare(
            "INSERT OR IGNORE INTO wa_followups(kind, subject_key, episode, phone, booking_id, status, last_error) VALUES (?, ?, ?, ?, ?, 'skipped', 'opted_out')",
          ).bind(job.kind, b.id, job.episode, phone, b.id).run();
          summary.skipped++;
          continue;
        }
        // Do not stack two proactive follow-ups to the same client within 20 hours.
        const recent = await db.prepare(
          "SELECT 1 AS x FROM wa_followups WHERE phone = ? AND status = 'sent' AND sent_at > ? AND kind <> 'abandoned' LIMIT 1",
        ).bind(phone, nowSec - 20 * HOUR).first();
        if (recent && job.kind === "rebook_30d") continue;

        const lang = await languageFor(db, phone);
        const inbound = await lastInbound(db, phone);
        const inWindow = inbound != null && nowSec - inbound < SESSION_WINDOW_SEC - 10 * 60;

        if (!inWindow) {
          // Template must be approved before we rely on it; otherwise wait (and give up when the window closes).
          const approved = await templateApproved(env, job.kind, lang, deliver);
          if (!approved) {
            summary.waiting++;
            continue;
          }
        }
        if (!(await claim(db, { ...row, phone, bookingId: b.id }, nowSec))) continue;
        if (inWindow) {
          const payload = job.kind === "post_service"
            ? postServiceSessionPayload(phone, b, lang, url)
            : rebookSessionPayload(phone, b, lang);
          await deliverClaimed(row, payload, "session");
        } else {
          await deliverClaimed(row, templatePayload(phone, job.kind, b, lang, env), "template");
        }
      }
    }
  } catch (err) {
    console.error(JSON.stringify({ event: "wa_followup_booking_error", message: String(err?.message || err).slice(0, 160) }));
  }
  return summary;
}

// ---------------------------------------------------------------- template status

const templateCache = new Map();
const TEMPLATE_CACHE_MS = 30 * 60 * 1000;

export async function templateApproved(env, kind, lang, send = fetch, nowMs = Date.now()) {
  const key = lang === "en" ? "en" : "es";
  const name = env["WHATSAPP_TEMPLATE_" + kind.toUpperCase() + "_" + key.toUpperCase()] || DEFAULT_TEMPLATES[kind]?.[key];
  const waba = env.WHATSAPP_WABA_ID;
  if (!name || !waba) return false;
  const code = key === "en" ? "en_US" : "es";
  const cacheKey = waba + "/" + name + "/" + code;
  const hit = templateCache.get(cacheKey);
  if (hit && nowMs - hit.at < TEMPLATE_CACHE_MS) return hit.ok;
  const token = await resolveSecret(env.WHATSAPP_ACCESS_TOKEN);
  if (!token) return false;
  try {
    const res = await send(
      "https://graph.facebook.com/" + GRAPH_VERSION + "/" + waba + "/message_templates?fields=name,language,status,category&limit=200&name=" + encodeURIComponent(name),
      { headers: { Authorization: "Bearer " + token }, signal: AbortSignal.timeout(10000) },
    );
    if (!res.ok) return false;
    const data = await res.json().catch(() => ({}));
    const found = (data?.data || []).find((t) => t.name === name && t.language === code);
    // Marketing templates are not delivered to US (+1) numbers, so only approved utility templates are used.
    const ok = Boolean(found && found.status === "APPROVED" && String(found.category).toUpperCase() !== "MARKETING");
    templateCache.set(cacheKey, { at: nowMs, ok });
    return ok;
  } catch {
    return false;
  }
}

export function clearTemplateCache() {
  templateCache.clear();
}

// ---------------------------------------------------------------- inbound replies

/**
 * Handles opt-out / opt-in keywords and follow-up quick replies.
 * Returns { payloads, patch } when handled, otherwise null.
 */
export async function handleFollowupInbound(env, { conv, phone, text, replyId, lang, isPaid }) {
  const db = env.BOOKINGS_DB;
  const normalized = phoneKey(phone);
  const en = lang === "en";
  const to = normalized;
  try {
    if (detectOptOut(text, replyId)) {
      await db.prepare("INSERT OR REPLACE INTO wa_opt_outs(phone, opted_out_at, reason) VALUES (?, unixepoch(), ?)")
        .bind(normalized, replyId === "fu:stop" ? "button" : "keyword").run();
      return {
        payloads: [textMessage(to, en
          ? "Understood. You will not receive follow-up messages from María Hesed. You can write to us whenever you wish."
          : "Entendido. No recibirás más mensajes de seguimiento de María Hesed. Puedes escribirnos cuando gustes.")],
        patch: {},
      };
    }
    if (detectOptIn(text)) {
      await db.prepare("DELETE FROM wa_opt_outs WHERE phone = ?").bind(normalized).run();
      return {
        payloads: [textMessage(to, en
          ? "Thank you. You will receive our follow-up messages again."
          : "Gracias. Volverás a recibir nuestros mensajes de seguimiento.")],
        patch: {},
      };
    }
  } catch (err) {
    if (!/no such table/i.test(String(err))) {
      console.error(JSON.stringify({ event: "wa_optout_error", message: String(err?.message || err).slice(0, 160) }));
    }
    if (detectOptOut(text, replyId) || replyId === "fu:continue") return null;
  }

  // fu:continue is resumed by the booking flow itself (see processInboundMessage), which regenerates
  // the payment button for an unpaid reservation or reopens the categories.
  return null;
}
