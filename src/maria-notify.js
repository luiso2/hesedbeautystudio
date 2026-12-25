// Notify María by email (existing durable booking mail path) and by WhatsApp
// (best effort) about leads, bookings, payments, reschedules and cancellations.
import { scheduleMail } from "./booking-mail.js";
import { normalizePhone, sendWhatsAppText } from "./whatsapp-outbox.js";

export const MARIA_WHATSAPP_DEFAULT = "17867095791";

const TITLES = {
  lead: "Nueva clienta escribiendo por WhatsApp",
  booking: "Nueva reserva por WhatsApp, pendiente de depósito",
  paid: "Depósito pagado por WhatsApp",
  rescheduled: "Cita reagendada por WhatsApp",
  cancelled: "Cita cancelada por WhatsApp",
};

function money(cents) {
  if (cents == null) return null;
  return "US$" + (cents / 100).toFixed(2);
}

export function buildMariaWhatsAppText(event) {
  const lines = [TITLES[event.type] || "Aviso de WhatsApp"];
  if (event.name) lines.push("Clienta: " + event.name);
  if (event.phone) lines.push("WhatsApp: +" + normalizePhone(event.phone));
  if (event.service) lines.push("Servicio: " + event.service);
  if (event.discount) lines.push("Descuento: " + event.discount + "%");
  if (event.date || event.time) lines.push("Horario: " + [event.date, event.time].filter(Boolean).join(" ") + " (Miami)");
  if (event.previousDate || event.previousTime) lines.push("Horario anterior: " + [event.previousDate, event.previousTime].filter(Boolean).join(" "));
  if (event.email) lines.push("Correo: " + event.email);
  if (event.totalCents != null) lines.push("Total: " + money(event.totalCents));
  if (event.message) lines.push("Mensaje: " + String(event.message).slice(0, 200));
  if (event.bookingId) lines.push("Referencia: " + String(event.bookingId).slice(0, 8).toUpperCase());
  return lines.join("\n");
}

/**
 * event: { type: lead|booking|paid|rescheduled|cancelled, bookingId?, phone?, name?, service?, discount?, date?, time?, previousDate?, previousTime?, email?, totalCents?, message?, emailAlreadySent? }
 */
export async function notifyMaria(env, ctx, event, send = fetch) {
  const result = { email: "skipped", whatsapp: "skipped" };

  // 1. Email, only when the existing mail triggers do not already email María for this event.
  if (!event.emailAlreadySent && event.bookingId) {
    try {
      const key = "maria/" + event.type + "/" + event.bookingId + (event.suffix ? "/" + event.suffix : "");
      const kind = event.type === "booking" ? "wa_booking" : "wa_" + event.type;
      await env.BOOKINGS_DB.prepare(
        "INSERT OR IGNORE INTO booking_notices(event_key, booking_id, kind) VALUES (?, ?, ?)",
      ).bind(key, event.bookingId, kind).run();
      await env.BOOKINGS_DB.prepare("DELETE FROM booking_mail WHERE event_key = ? AND audience = 'customer'").bind(key).run();
      await env.BOOKINGS_DB.prepare("DELETE FROM wa_outbox WHERE event_key = ?").bind("wa/" + key).run();
      scheduleMail(ctx, env, key);
      result.email = "queued";
    } catch (err) {
      result.email = "failed";
      console.error(JSON.stringify({ event: "maria_email_failed", message: String(err?.message || err).slice(0, 160) }));
    }
  } else if (!event.emailAlreadySent && event.type === "lead" && event.phone) {
    try {
      const key = "maria/lead/" + normalizePhone(event.phone);
      await env.BOOKINGS_DB.prepare(
        "INSERT OR IGNORE INTO booking_notices(event_key, booking_id, kind) VALUES (?, NULL, 'wa_lead')",
      ).bind(key).run();
      await env.BOOKINGS_DB.prepare("DELETE FROM booking_mail WHERE event_key = ? AND audience = 'customer'").bind(key).run();
      await env.BOOKINGS_DB.prepare(
        "INSERT OR IGNORE INTO maria_lead_notes(event_key, phone, name, service, message) VALUES (?, ?, ?, ?, ?)",
      ).bind(key, normalizePhone(event.phone), event.name || null, event.service || null, event.message ? String(event.message).slice(0, 300) : null).run();
      scheduleMail(ctx, env, key);
      result.email = "queued";
    } catch (err) {
      result.email = "failed";
      console.error(JSON.stringify({ event: "maria_lead_email_failed", message: String(err?.message || err).slice(0, 160) }));
    }
  }

  // 2. WhatsApp to María's personal number, best effort.
  try {
    const to = normalizePhone(env.MARIA_WHATSAPP_PHONE || MARIA_WHATSAPP_DEFAULT);
    const res = await sendWhatsAppText(env, to, buildMariaWhatsAppText(event), send);
    if (res.ok) result.whatsapp = "sent";
    else {
      result.whatsapp = res.code || "failed";
      console.log(JSON.stringify({ event: "maria_whatsapp_not_sent", type: event.type, code: res.code, metaCode: res.metaCode }));
    }
  } catch (err) {
    result.whatsapp = "failed";
    console.error(JSON.stringify({ event: "maria_whatsapp_failed", message: String(err?.message || err).slice(0, 160) }));
  }
  return result;
}

export function scheduleMariaNotification(ctx, env, event, send = fetch) {
  const work = notifyMaria(env, ctx, event, send).catch(() => {});
  if (ctx?.waitUntil) {
    ctx.waitUntil(work);
    return Promise.resolve();
  }
  return work;
}
