import { validEmail } from "./booking-email.js";
import { cleanStudioAddress, resolveSecret } from "./whatsapp-outbox.js";
// The web form, the D1 triggers and Merktop events share a single durable outbox.
// One job per recipient: a failure or a retry never resends the other person's copy.
const titles = {
  request: ["Solicitud recibida", "Request received"],
  confirmed: ["Cita confirmada", "Appointment confirmed"],
  declined: ["Horario no disponible", "Time unavailable"],
  cancelled: ["Cita cancelada", "Appointment cancelled"],
  rescheduled: ["Cita reagendada por WhatsApp", "Appointment rescheduled on WhatsApp"],
  wa_lead: ["Nueva clienta por WhatsApp", "New WhatsApp client"],
  wa_booking: ["Nueva reserva por WhatsApp, pendiente de depósito", "New WhatsApp booking, awaiting deposit"],
  pending: ["Cita pendiente de confirmación", "Appointment awaiting confirmation"],
  paid: ["Cita confirmada", "Appointment confirmed"],
  balance: ["Saldo cobrado", "Balance paid"],
  extra: ["Cobro adicional registrado", "Additional payment received"],
  refunded: ["Reembolso emitido", "Refund issued"],
  gift: ["Compra de tarjeta de regalo", "Gift card purchase"],
  payment: ["Pago recibido", "Payment received"],
};
const escape = value => String(value).replace(/[&<>"']/g, char =>
  ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" })[char]);
const usd = cents => "US$" + (cents / 100).toFixed(2);

const PUBLIC_AREA = "West Miami, FL 33144";

export function bookingMessage(job, env, streetAddress = "") {
  const studio = job.audience === "studio";
  const customer = job.customer_email || job.checkout_email;
  const en = !studio && JSON.parse(job.terms_json || "{}")?.language === "en";
  const tr = (es, english) => en ? english : es;
  const lang = en ? "en" : "es";
  const title = studio && job.kind === "request" ? "Nueva solicitud de cita" : titles[job.kind][en ? 1 : 0];
  const reference = job.booking_id?.slice(0, 8).toUpperCase();
  const intro = {
    request: studio ? "Revisa la disponibilidad en el panel. El pago se notifica por separado."
      : tr("Recibimos tu solicitud. María te confirmará el horario personalmente. El aviso de pago llega por separado.",
        "We received your request. María will confirm your time personally. A payment notice will arrive separately."),
    confirmed: tr("La cita queda confirmada para el siguiente horario.", "Your appointment is confirmed for the following time."),
    pending: tr("El horario está de nuevo en revisión.", "Your appointment time is under review again."),
    declined: tr("Este horario no está disponible. Podemos buscar otra hora por WhatsApp.", "This time is unavailable. We can find another time on WhatsApp."),
    rescheduled: "La clienta reagendó su cita por WhatsApp. El nuevo horario aparece abajo.",
    wa_lead: "Una clienta nueva está conversando con el asistente de WhatsApp.",
    wa_booking: "Se creó una reserva por WhatsApp y está esperando el pago del depósito.",
    cancelled: tr("Se ha cancelado esta cita. Cualquier reembolso se comunica por separado.", "This appointment has been cancelled. Any refund will be communicated separately."),
    paid: studio ? "Se recibió el pago de esta reserva. Revisa los detalles abajo."
      : job.price_from ? tr("Gracias por tu confianza. Recibimos tu pago y tu cita quedó confirmada. El precio final lo acordamos contigo en el estudio.", "Thank you for your trust. We received your payment and your appointment is confirmed. We will agree on the final price with you at the studio.")
      : tr("Gracias por tu confianza. Recibimos tu pago y tu cita quedó confirmada. Te esperamos en el estudio.",
        "Thank you for your trust. We received your payment and your appointment is confirmed. We look forward to welcoming you at the studio."),
    gift: tr("La compra quedó registrada. La tarjeta se envía por separado al destinatario elegido.", "Your purchase was recorded. The card is sent separately to the chosen recipient."),
    refunded: studio ? "Se emitió un reembolso para esta reserva."
      : tr("Tu reembolso fue emitido. Tu banco determinará cuándo aparece en la cuenta.", "Your refund was issued. Your bank determines when it appears in your account."),
    balance: studio ? "Se cobró el saldo de esta reserva." : tr("Gracias, recibimos el pago de tu saldo.", "Thank you, we received your balance payment."),
    extra: studio ? "Se registró un cobro adicional para esta reserva." : tr("Gracias, recibimos tu pago adicional.", "Thank you, we received your additional payment."),
    payment: studio ? "Se recibió un pago." : tr("Gracias, recibimos tu pago.", "Thank you, we received your payment."),
  }[job.kind] || (studio ? "Hay una actualización de esta reserva." : tr("Gracias, recibimos tu pago.", "Thank you, we received your payment."));
  const rows = [];
  if (studio && job.kind === "wa_lead") {
    if (job.lead_name) rows.push(["Nombre", job.lead_name]);
    if (job.lead_phone) rows.push(["WhatsApp", "+" + job.lead_phone]);
    if (job.lead_service) rows.push(["Interés", job.lead_service]);
    if (job.lead_message) rows.push(["Mensaje", job.lead_message]);
  }
  if (studio) {
    if (job.customer_name) rows.push(["Cliente", job.customer_name]);
    if (customer) rows.push(["Correo", customer]);
    if (job.customer_phone) rows.push(["Teléfono", job.customer_phone]);
  }
  if (job.booking_id && job.requested_date) {
    const date = new Intl.DateTimeFormat(en ? "en-US" : "es-US", { dateStyle: "long", timeZone: "America/New_York" })
      .format(new Date(job.requested_date + "T12:00:00Z"));
    const slotLabel = job.kind === "confirmed" ? tr("Cita", "Appointment")
      : !studio && ["paid", "payment", "balance", "extra"].includes(job.kind) ? tr("Fecha y hora", "Date and time")
      : tr("Horario solicitado", "Requested time");
    rows.push([slotLabel,
      date + " · " + job.requested_time + " (Miami)"]);
    const treatments = JSON.parse(job.items_json || "[]");
    for (const item of treatments) {
      const name = [item.name[lang], item.optionName?.[lang]].filter(Boolean).join(" · ");
      const quote = tr("Por cotizar", "To be quoted") + (item.discountPercent ? ` (−${item.discountPercent}%)` : "");
      rows.push([name, item.price == null ? quote
        : (item.from ? tr("Desde ", "From ") : "") + usd(Math.round(item.price * 100))]);
    }
    if (!treatments.length) rows.push([tr("Servicio", "Service"), [job.service_name, job.option_name].filter(Boolean).join(" · ")]);
  }
  if (job.amount_cents != null) {
    const label = job.kind === "request" ? tr("Importe al reservar", "Due at booking")
      : job.kind === "refunded" ? tr("Reembolso", "Refund") : tr("Importe registrado", "Recorded amount");
    rows.push([label, usd(job.amount_cents)]);
  }
  if (reference) rows.push([tr("Referencia", "Reference"), reference]);
  const link = studio ? "https://mariahesed.com/admin-reservas" : "https://wa.me/13048505513";
  const action = studio ? (job.booking_id ? "Ver reservas" : "Ver pagos") : tr("Contactar a María", "Contact María");
  const subject = [title, "María Hesed", reference].filter(Boolean).join(" · ");
  // Before the deposit is paid only the area is shown; after deposit.paid the full studio address.
  const address = cleanStudioAddress(streetAddress);
  const paidState = job.payment_status === "paid" || ["balance", "extra"].includes(job.kind);
  const reveal = !studio && address && paidState && !["cancelled", "refunded", "declined"].includes(job.kind);
  const place = reveal
    ? tr("Dirección del estudio", "Studio address") + ": " + address
    : "María Hesed · " + PUBLIC_AREA;
  const text = [subject, intro, ...rows.map(row => row.join(" — ")), action + " · " + link, place].join("\n\n");
  const html = `<!doctype html><html lang="${lang}"><body style="margin:0;background:#f7efe5;color:#271d15;font:16px/1.55 Arial,sans-serif">
    <div style="max-width:540px;margin:24px auto;background:#fffaf3;border:1px solid #ddc9ad;border-radius:18px;padding:28px">
    <p style="font:18px Georgia,serif;letter-spacing:4px;color:#775625">MARÍA HESED</p>
    <h1 style="font:normal 32px/1.15 Georgia,serif">${title}</h1><p>${intro}</p>
    ${rows.map(([label,value])=>`<div style="border-top:1px solid #e1d5c5;padding:10px 0;overflow-wrap:anywhere">
    <span style="font-size:13px;color:#6c5840">${escape(label)}</span><br><b>${escape(value)}</b></div>`).join("")}
    <p><a href="${link}" style="display:inline-block;background:#2b2018;color:white;padding:13px 21px;border-radius:28px;text-decoration:none">${action}</a></p>
    <p style="font-size:12px;color:#6c5840">${escape(place)}</p></div></body></html>`;
  return {
    from: env.BOOKING_MAIL_FROM,
    to: [studio ? env.BOOKING_STUDIO_EMAIL : customer],
    reply_to: studio && validEmail(customer) ? customer : env.BOOKING_STUDIO_EMAIL,
    subject, text, html,
    tags: [{ name: "source", value: "maria_hesed" }, { name: "event", value: job.kind }, { name: "audience", value: job.audience }],
  };
}

export async function flushBookingMail(env, scope = null, send = fetch) {
  const db = env.BOOKINGS_DB;
  const due = db.prepare(`SELECT j.id,j.attempts,j.audience,n.event_key,n.kind,n.booking_id,n.amount_cents,
      n.checkout_email,n.created_at,b.customer_email,b.customer_phone,b.customer_name,b.requested_date,
      b.requested_time,b.items_json,b.service_name,b.option_name,b.terms_json,b.price_from,b.payment_status
    FROM booking_mail j JOIN booking_notices n ON n.event_key=j.event_key
    LEFT JOIN booking_requests b ON b.id=n.booking_id
    WHERE j.accepted_at IS NULL AND j.retry_at<=unixepoch()
      AND (? IS NULL OR n.booking_id=? OR n.event_key=?)
    ORDER BY j.retry_at,j.id LIMIT 12`).bind(scope,scope,scope);
  const { results } = await due.all();
  const streetAddress = results.length ? await resolveSecret(env.STUDIO_STREET_ADDRESS) : "";
  for (const job of results) {
    // Lease the job before doing any I/O. An interrupted Worker releases it on timeout.
    const claim = await db.prepare(`UPDATE booking_mail SET retry_at=unixepoch()+120,attempts=attempts+1
      WHERE id=? AND attempts=? AND accepted_at IS NULL AND retry_at<=unixepoch()`).bind(job.id,job.attempts).run();
    if (!claim.meta.changes) continue;
    let code = "network";
    try {
      if (job.kind === "wa_lead") {
        try { Object.assign(job, await db.prepare("SELECT phone AS lead_phone, name AS lead_name, service AS lead_service, message AS lead_message FROM maria_lead_notes WHERE event_key = ?").bind(job.event_key).first() || {}); } catch { /* lead notes unavailable */ }
      }
      const mail = bookingMessage(job, env, streetAddress);
      if (!env.BOOKING_MAIL_KEY || !mail.from || !validEmail(mail.to[0])) {
        code = "configuration_or_address";
        throw new Error(code);
      }
      const response = await send("https://api.resend.com/emails", {
        // Workers supports manual/follow. Reject redirects below without forwarding credentials.
        method: "POST", redirect: "manual", signal: AbortSignal.timeout(8000),
        headers: {
          "Content-Type":"application/json", Authorization: "Bearer " + env.BOOKING_MAIL_KEY,
          "Idempotency-Key": "mh/" + job.event_key + "/" + job.audience,
        },
        body: JSON.stringify(mail),
      });
      if (!response.ok) {
        code = "provider_" + response.status;
        await response.body?.cancel();
        throw new Error(code);
      }
      const { id } = await response.json();
      if (typeof id !== "string" || !id) throw new Error("missing_receipt");
      await db.prepare(`UPDATE booking_mail SET accepted_at=unixepoch(),provider_id=?,last_error=NULL
        WHERE id=?`).bind(id, job.id).run();
    } catch {
      const delay = Math.min(3600, 60 * 2 ** Math.min(6,job.attempts));
      await db.prepare(`UPDATE booking_mail SET retry_at=unixepoch()+?,last_error=?
        WHERE id=? AND accepted_at IS NULL`).bind(delay,code,job.id).run();
      console.error(JSON.stringify({ event:"booking_mail_pending", id:job.id, code }));
    }
  }
}

export function scheduleMail(ctx, env, scope) {
  if (ctx?.waitUntil) ctx.waitUntil(flushBookingMail(env, scope).catch(() => console.error("booking_mail_drain_failed")));
}
