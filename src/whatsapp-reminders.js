// Automated WhatsApp appointment reminders (90 min and 30 min before),
// in-chat confirm / reschedule / cancel with the 60-minute reschedule cutoff,
// and notifications to María by email.
import { scheduleMail } from "./booking-mail.js";
import { scheduleMariaNotification } from "./maria-notify.js";
import { cartDurationMinutes, getAvailableSlots } from "./whatsapp-availability.js";
import { normalizePhone } from "./whatsapp-outbox.js";
import {
  buttonsMessage,
  collectOpenSlots,
  firstName,
  formatDayLabel,
  formatTimeLabel,
  slotsListPayload,
  textMessage,
} from "./whatsapp-interactive.js";

export const REMINDER_90_MIN = 90;
export const REMINDER_30_MIN = 30;
export const RESCHEDULE_CUTOFF_MIN = 60;
const STUDIO_EMAIL_FALLBACK = "maria.rangel.asesor@gmail.com";

/** Convert a Miami wall-clock date/time to epoch ms, DST-aware via Intl. */
export function miamiWallTimeToMs(dateStr, timeStr) {
  const [y, m, d] = String(dateStr).split("-").map(Number);
  const [hh, mm] = String(timeStr).split(":").map(Number);
  if (![y, m, d, hh, mm].every(Number.isFinite)) return NaN;
  const target = Date.UTC(y, m - 1, d, hh, mm);
  let guess = target;
  for (let i = 0; i < 3; i++) {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    }).formatToParts(new Date(guess));
    const get = (t) => Number(parts.find((p) => p.type === t)?.value);
    const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"));
    const diff = target - asUtc;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

export function minutesUntilAppointment(booking, now = new Date()) {
  const ms = miamiWallTimeToMs(booking.requested_date, booking.requested_time);
  return (ms - now.getTime()) / 60000;
}

function safeItems(json) {
  try { const v = JSON.parse(json || "[]"); return Array.isArray(v) ? v : []; } catch { return []; }
}

function whenLabel(b, lang) {
  return formatDayLabel(b.requested_date, lang) + ", " + formatTimeLabel(b.requested_time);
}

async function upcomingPaidBookings(db, phone) {
  const { results } = await db.prepare(
    "SELECT * FROM booking_requests WHERE customer_phone = ? AND payment_status = 'paid' AND status NOT IN ('cancelled','declined') ORDER BY requested_date, requested_time",
  ).bind(normalizePhone(phone)).all();
  return results || [];
}

export async function findUpcomingBooking(db, phone, now = new Date()) {
  const rows = await upcomingPaidBookings(db, phone);
  return rows.find((b) => minutesUntilAppointment(b, now) > 0) || null;
}

async function bookingById(db, id) {
  if (!/^[0-9a-f-]{36}$/.test(String(id || ""))) return null;
  return db.prepare("SELECT * FROM booking_requests WHERE id = ?").bind(id).first();
}

async function languageFor(db, phone) {
  try {
    const row = await db.prepare("SELECT language FROM wa_conversations WHERE phone = ?").bind(normalizePhone(phone)).first();
    return row?.language === "en" ? "en" : "es";
  } catch { return "es"; }
}

async function notifyStudio(env, ctx, bookingId, kind, suffix) {
  try {
    const key = kind + "/" + bookingId + "/" + suffix;
    await env.BOOKINGS_DB.prepare(
      "INSERT OR IGNORE INTO booking_notices(event_key, booking_id, kind) VALUES (?, ?, ?)",
    ).bind(key, bookingId, kind).run();
    // Studio copy only: the client is answered directly in WhatsApp.
    await env.BOOKINGS_DB.prepare(
      "DELETE FROM booking_mail WHERE event_key = ? AND audience = 'customer'",
    ).bind(key).run();
    await env.BOOKINGS_DB.prepare("DELETE FROM wa_outbox WHERE event_key = ?").bind("wa/" + key).run();
    scheduleMail(ctx, env, key);
  } catch (err) {
    console.error(JSON.stringify({ event: "wa_studio_notify_failed", message: String(err?.message || err).slice(0, 160) }));
  }
}

export function reminderPayload(to, booking, kind, lang = "es") {
  const en = lang === "en";
  const first = firstName(booking.customer_name);
  const when = whenLabel(booking, lang);
  if (kind === "90m") {
    return buttonsMessage(to, {
      body: en
        ? (first ? first + ", this" : "This") + " is a reminder of your appointment at María Hesed Aesthetic Studio in 1 hour and 30 minutes (" + when + ")."
        : (first ? first + ", te" : "Te") + " recordamos tu cita en María Hesed Aesthetic Studio en 1 hora y 30 minutos (" + when + ").",
      buttons: [
        { id: "rem:confirm:" + booking.id, title: en ? "All set" : "Todo listo" },
        { id: "rem:resched:" + booking.id, title: en ? "Reschedule" : "Reagendar" },
        { id: "rem:cancel:" + booking.id, title: en ? "Cancel" : "Cancelar" },
      ],
      footer: en ? "Rescheduling is available up to 1 hour before." : "Puedes reagendar hasta 1 hora antes.",
    });
  }
  return buttonsMessage(to, {
    body: en
      ? (first ? first + ", your" : "Your") + " appointment at María Hesed Aesthetic Studio is in 30 minutes (" + when + ")."
      : (first ? first + ", tu" : "Tu") + " cita en María Hesed Aesthetic Studio es en 30 minutos (" + when + ").",
    buttons: [
      { id: "rem:confirm:" + booking.id, title: en ? "On my way" : "Voy en camino" },
      { id: "rem:cancel:" + booking.id, title: en ? "Cancel" : "Cancelar" },
    ],
  });
}

/** Cron entry point: send due reminders. Runs every 10 minutes. */
export async function sendDueReminders(env, { now = new Date(), send } = {}) {
  const db = env.BOOKINGS_DB;
  if (!db) return { sent: 0 };
  const { sendWhatsAppPayload } = await import("./whatsapp-interactive.js");
  const deliver = send || fetch;
  let rows;
  try {
    ({ results: rows } = await db.prepare(
      "SELECT * FROM booking_requests WHERE payment_status = 'paid' AND status NOT IN ('cancelled','declined') AND requested_date >= date('now', '-1 day') AND (reminder_90m_sent_at IS NULL OR reminder_30m_sent_at IS NULL)",
    ).all());
  } catch (err) {
    if (String(err).includes("no such column") || String(err).includes("no such table")) return { sent: 0 };
    throw err;
  }
  let sent = 0;
  for (const b of rows || []) {
    const mins = minutesUntilAppointment(b, now);
    if (!(mins > 0)) continue;
    let kind = null;
    if (mins <= REMINDER_30_MIN && !b.reminder_30m_sent_at) kind = "30m";
    else if (mins <= REMINDER_90_MIN && mins > REMINDER_30_MIN && !b.reminder_90m_sent_at) kind = "90m";
    if (!kind) continue;
    const column = kind === "90m" ? "reminder_90m_sent_at" : "reminder_30m_sent_at";
    const claim = await db.prepare(
      "UPDATE booking_requests SET " + column + " = unixepoch() WHERE id = ? AND " + column + " IS NULL",
    ).bind(b.id).run();
    if (!claim.meta.changes) continue;
    // If the 30m reminder goes out first (late booking), do not send the 90m one afterwards.
    if (kind === "30m" && !b.reminder_90m_sent_at) {
      await db.prepare("UPDATE booking_requests SET reminder_90m_sent_at = unixepoch() WHERE id = ? AND reminder_90m_sent_at IS NULL").bind(b.id).run();
    }
    const phone = normalizePhone(b.customer_phone);
    const lang = await languageFor(db, phone);
    const conv = await db.prepare("SELECT last_inbound_at FROM wa_conversations WHERE phone = ?").bind(phone).first();
    const outside = !conv?.last_inbound_at || Math.floor(now.getTime() / 1000) - Number(conv.last_inbound_at) > 24 * 3600;
    if (outside) {
      console.log(JSON.stringify({ event: "wa_reminder_skipped_24h", booking_id: b.id, kind }));
      continue;
    }
    const res = await sendWhatsAppPayload(env, reminderPayload(phone, b, kind, lang), deliver);
    if (res?.ok) sent++;
    else console.error(JSON.stringify({ event: "wa_reminder_failed", booking_id: b.id, kind, code: res?.code, metaCode: res?.metaCode }));
  }
  return { sent };
}

async function slotTaken(db, booking, date, time, now) {
  const duration = cartDurationMinutes(safeItems(booking.items_json), 60);
  const avail = await getAvailableSlots(db, date, duration, now);
  return !(avail.open && avail.slots.includes(time));
}

/**
 * Handles reminder buttons and reschedule/cancel intents.
 * Returns { payloads, patch } or null if not applicable.
 */
export async function handleAppointmentManagement(env, ctx, { conv, text, replyId, lang, now, send = fetch }) {
  const db = env.BOOKINGS_DB;
  const to = conv.phone;
  const en = lang === "en";
  const id = replyId || "";
  const state = String(conv.state || "");
  const trimmed = String(text || "").trim().toLowerCase();
  const payloads = [];
  const patch = {};

  const wantsReschedule = /\b(reagendar|reagenda|reprogramar|cambiar (mi |la )?cita|mover (mi |la )?cita|reschedule|change (my )?appointment)\b/.test(trimmed);
  const wantsCancel = /\b(cancelar|cancela|cancelar (mi |la )?cita|cancel)\b/.test(trimmed) && !/\bno\b/.test(trimmed);

  const showManageOptions = (booking, mins) => {
    const first = firstName(booking.customer_name);
    const when = whenLabel(booking, lang);
    if (mins >= RESCHEDULE_CUTOFF_MIN) {
      payloads.push(buttonsMessage(to, {
        body: en ? (first ? first + ", your" : "Your") + " appointment is on " + when + ". How may we help?" : (first ? first + ", tu" : "Tu") + " cita es el " + when + ". ¿Cómo podemos ayudarte?",
        buttons: [
          { id: "rem:confirm:" + booking.id, title: en ? "All set" : "Todo listo" },
          { id: "rem:resched:" + booking.id, title: en ? "Reschedule" : "Reagendar" },
          { id: "rem:cancel:" + booking.id, title: en ? "Cancel" : "Cancelar" },
        ],
      }));
    } else {
      payloads.push(buttonsMessage(to, {
        body: en
          ? "Rescheduling is available up to 1 hour before your appointment (" + when + "). You may still cancel it."
          : "Reagendar está disponible hasta 1 hora antes de tu cita (" + when + "). Aún puedes cancelarla.",
        buttons: [{ id: "rem:cancel:" + booking.id, title: en ? "Cancel" : "Cancelar" }],
      }));
    }
  };

  const startReschedule = async (booking) => {
    const mins = minutesUntilAppointment(booking, now);
    if (mins <= 0 || booking.status === "cancelled") {
      payloads.push(textMessage(to, en ? "We could not find an upcoming appointment under this number." : "No encontramos una cita próxima con este número."));
      return;
    }
    if (mins < RESCHEDULE_CUTOFF_MIN) {
      showManageOptions(booking, mins);
      return;
    }
    const duration = cartDurationMinutes(safeItems(booking.items_json), 60);
    const slots = (await collectOpenSlots(db, duration, now)).filter((s) => !(s.date === booking.requested_date && s.time === booking.requested_time));
    if (!slots.length) {
      payloads.push(textMessage(to, en ? "There are no other openings right now. María will contact you." : "No hay otros horarios disponibles por ahora. María te contactará."));
      return;
    }
    payloads.push(slotsListPayload(to, {
      lang,
      slots,
      rescheduleId: booking.id,
      intro: en ? "Choose the new day and time for your appointment." : "Elige el nuevo día y hora para tu cita.",
    }));
    patch.state = "resched:" + booking.id;
  };

  const cancelBooking = async (booking) => {
    if (booking.status === "cancelled") {
      payloads.push(textMessage(to, en ? "This appointment is already cancelled." : "Esta cita ya está cancelada."));
      return;
    }
    if (minutesUntilAppointment(booking, now) <= 0) {
      payloads.push(textMessage(to, en ? "This appointment has already passed." : "Esta cita ya pasó."));
      return;
    }
    await db.prepare(
      "UPDATE booking_requests SET status = 'cancelled', cancelled_at = unixepoch(), updated_at = CURRENT_TIMESTAMP WHERE id = ?",
    ).bind(booking.id).run();
    // Status trigger notifies María (and the client by email) about the cancellation.
    scheduleMail(ctx, env, booking.id);
    scheduleMariaNotification(ctx, env, {
      type: "cancelled",
      bookingId: booking.id,
      phone: booking.customer_phone,
      name: booking.customer_name,
      service: booking.service_name,
      date: booking.requested_date,
      time: booking.requested_time,
      emailAlreadySent: true,
    }, send);
    payloads.push(textMessage(to, en
      ? "Your appointment on " + whenLabel(booking, lang) + " has been cancelled. María has been notified."
      : "Tu cita del " + whenLabel(booking, lang) + " quedó cancelada. María ya fue notificada."));
    patch.state = "booked";
  };

  // Only a row issued for this appointment may move it. Old or browsing rows are inert.
  const slotAction = id.startsWith("slot:") || id.startsWith("more:");
  const target = slotAction && id.split(":")[id.startsWith("slot:") ? 4 : 2];
  if (slotAction && (target || state.startsWith("resched:"))) {
    if (!target || state !== "resched:" + target) {
      payloads.push(textMessage(to, en ? "Please use the latest list of times." : "Usa la lista de horarios más reciente, por favor."));
      return { payloads, patch };
    }
    const booking = await bookingById(db, target);
    if (!booking || normalizePhone(booking.customer_phone) !== normalizePhone(to)) return null;
    if (id.startsWith("more:")) {
      const duration = cartDurationMinutes(safeItems(booking.items_json), 60);
      const slots = (await collectOpenSlots(db, duration, now)).filter((s) => !(s.date === booking.requested_date && s.time === booking.requested_time));
      payloads.push(slotsListPayload(to, { lang, slots, rescheduleId: booking.id, page: Number(id.split(":")[1]) || 0, intro: en ? "Choose the new day and time for your appointment." : "Elige el nuevo día y hora para tu cita." }));
      return { payloads, patch };
    }
    const mins = minutesUntilAppointment(booking, now);
    if (mins < RESCHEDULE_CUTOFF_MIN) {
      showManageOptions(booking, mins);
      patch.state = "booked";
      return { payloads, patch };
    }
    const parts = id.split(":");
    const date = parts[1];
    const time = (parts[2] || "") + ":" + (parts[3] || "");
    if (await slotTaken(db, booking, date, time, now)) {
      await startReschedule(booking);
      return { payloads, patch };
    }
    const previous = whenLabel(booking, lang);
    try {
      await db.prepare(
        "UPDATE booking_requests SET requested_date = ?, requested_time = ?, rescheduled_at = unixepoch(), reminder_90m_sent_at = NULL, reminder_30m_sent_at = NULL, reminder_confirmed_at = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
      ).bind(date, time, booking.id).run();
    } catch (err) {
      if (String(err).includes("UNIQUE")) {
        await startReschedule(booking);
        return { payloads, patch };
      }
      throw err;
    }
    await notifyStudio(env, ctx, booking.id, "rescheduled", String(Math.floor(now.getTime() / 1000)));
    scheduleMariaNotification(ctx, env, {
      type: "rescheduled",
      bookingId: booking.id,
      phone: booking.customer_phone,
      name: booking.customer_name,
      service: booking.service_name,
      previousDate: booking.requested_date,
      previousTime: booking.requested_time,
      date,
      time,
      emailAlreadySent: true,
    }, send);
    const updated = { ...booking, requested_date: date, requested_time: time };
    payloads.push(textMessage(to, en
      ? "Done. Your appointment moved from " + previous + " to " + whenLabel(updated, lang) + ". María has been notified."
      : "Listo. Tu cita cambió del " + previous + " al " + whenLabel(updated, lang) + ". María ya fue notificada."));
    patch.state = "booked";
    patch.preferred_date = date;
    patch.preferred_time = time;
    return { payloads, patch };
  }

  if (id.startsWith("rem:")) {
    const [, action, bookingId] = id.split(":");
    const booking = await bookingById(db, bookingId);
    if (!booking || normalizePhone(booking.customer_phone) !== normalizePhone(to)) {
      payloads.push(textMessage(to, en ? "We could not find that appointment." : "No encontramos esa cita."));
      return { payloads, patch };
    }
    if (action === "confirm") {
      await db.prepare("UPDATE booking_requests SET reminder_confirmed_at = unixepoch() WHERE id = ?").bind(booking.id).run();
      payloads.push(textMessage(to, en ? "Thank you for confirming. We look forward to seeing you." : "Gracias por confirmar. Te esperamos."));
      return { payloads, patch };
    }
    if (action === "resched") { await startReschedule(booking); return { payloads, patch }; }
    if (action === "cancel") {
      if (booking.status === "cancelled") { await cancelBooking(booking); return { payloads, patch }; }
      payloads.push(buttonsMessage(to, {
        body: en ? "Do you want to cancel your appointment on " + whenLabel(booking, lang) + "?" : "¿Deseas cancelar tu cita del " + whenLabel(booking, lang) + "?",
        buttons: [
          { id: "rem:cancelok:" + booking.id, title: en ? "Yes, cancel" : "Sí, cancelar" },
          { id: "rem:keep:" + booking.id, title: en ? "Keep it" : "Mantener cita" },
        ],
      }));
      return { payloads, patch };
    }
    if (action === "cancelok") { await cancelBooking(booking); return { payloads, patch }; }
    if (action === "keep") {
      payloads.push(textMessage(to, en ? "Perfect, your appointment stays as scheduled." : "Perfecto, tu cita se mantiene como estaba."));
      return { payloads, patch };
    }
  }

  const explicitCancel = wantsCancel && (
    /^(?:por favor,? |please )?(?:cancelar|cancela|cancel)\b/.test(trimmed) ||
    /\b(?:quiero|necesito|deseo|quisiera|solicito) cancelar\b/.test(trimmed) ||
    /\b(?:want|need|would like) to cancel\b/.test(trimmed)
  );
  const viewAppointment = /\b(?:d[oó]nde (?:veo|puedo ver|consulto) mis? citas?|where (?:can i |do i )?(?:see|view|find) my (?:appointments?|bookings?))\b/.test(trimmed);
  if (!id && !explicitCancel && /\b(reembols\w*|devoluci[oó]n|devuelven|refund\w*)\b/.test(trimmed)) return null;
  if (!id && (wantsReschedule || wantsCancel || viewAppointment)) {
    const booking = await findUpcomingBooking(db, to, now);
    if (!booking) {
      payloads.push(textMessage(to, en ? "We could not find an upcoming paid appointment under this number." : "No encontramos una cita próxima pagada con este número."));
      return { payloads, patch };
    }
    if (wantsCancel && !wantsReschedule) {
      payloads.push(buttonsMessage(to, {
        body: en ? "Do you want to cancel your appointment on " + whenLabel(booking, lang) + "?" : "¿Deseas cancelar tu cita del " + whenLabel(booking, lang) + "?",
        buttons: [
          { id: "rem:cancelok:" + booking.id, title: en ? "Yes, cancel" : "Sí, cancelar" },
          { id: "rem:keep:" + booking.id, title: en ? "Keep it" : "Mantener cita" },
        ],
      }));
      return { payloads, patch };
    }
    const mins = minutesUntilAppointment(booking, now);
    if (viewAppointment || mins < RESCHEDULE_CUTOFF_MIN) showManageOptions(booking, mins);
    else await startReschedule(booking);
    return { payloads, patch };
  }

  void STUDIO_EMAIL_FALLBACK;
  return null;
}
