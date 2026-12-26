import { validEmail } from "./booking-email.js";
// The web form, the D1 triggers and Merktop events share a single durable outbox.
// One job per recipient: a failure or a retry never resends the other person's copy.
const titles = {
  request: ["Solicitud recibida", "Request received"],
  confirmed: ["Cita confirmada", "Appointment confirmed"],
  declined: ["Horario no disponible", "Time unavailable"],
  cancelled: ["Cita cancelada", "Appointment cancelled"],
  pending: ["Cita pendiente de confirmación", "Appointment awaiting confirmation"],
  paid: ["Pago de reserva registrado", "Booking payment received"],
  balance: ["Saldo cobrado", "Balance paid"],
  extra: ["Cobro adicional registrado", "Additional payment received"],
  refunded: ["Reembolso emitido", "Refund issued"],
  gift: ["Compra de tarjeta de regalo", "Gift card purchase"],
  payment: ["Pago recibido", "Payment received"],
};
const escape = value => String(value).replace(/[&<>"']/g, char =>
  ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" })[char]);
const usd = cents => "US$" + (cents / 100).toFixed(2);

export function bookingMessage(job, env) {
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
    cancelled: tr("Se ha cancelado esta cita. Cualquier reembolso se comunica por separado.", "This appointment has been cancelled. Any refund will be communicated separately."),
    paid: job.price_from ? tr("El pago se aplicó a tu reserva. El precio final se acuerda con María.", "The payment was applied to your booking. Please confirm the final price with María.")
      : tr("Merktop registró el pago de la reserva. La confirmación del horario se envía por separado.",
        "Merktop recorded the booking payment. Appointment confirmation is sent separately."),
    gift: tr("La compra quedó registrada. La tarjeta se envía por separado al destinatario elegido.", "Your purchase was recorded. The card is sent separately to the chosen recipient."),
    refunded: tr("Merktop registró el reembolso. Tu banco determinará cuándo aparece en la cuenta.", "Merktop recorded the refund. Your bank determines when it appears in your account."),
  }[job.kind] || tr("Merktop registró este pago en María Hesed.", "Merktop recorded this payment at María Hesed.");
  const rows = [];
  if (studio) {
    if (job.customer_name) rows.push(["Cliente", job.customer_name]);
    if (customer) rows.push(["Correo", customer]);
    if (job.customer_phone) rows.push(["Teléfono", job.customer_phone]);
  }
  if (job.booking_id) {
    const date = new Intl.DateTimeFormat(en ? "en-US" : "es-US", { dateStyle: "long", timeZone: "America/New_York" })
      .format(new Date(job.requested_date + "T12:00:00Z"));
    rows.push([job.kind === "confirmed" ? tr("Cita", "Appointment") : tr("Horario solicitado", "Requested time"),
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
  const link = studio && job.booking_id ? "https://mariahesed.com/admin-reservas" : studio
    ? "https://payments.merktop.com/" : "https://wa.me/13048505513";
  const action = studio ? (job.booking_id ? "Ver reservas" : "Ver Merktop Payments") : tr("Contactar a María", "Contact María");
  const subject = [title, "María Hesed", reference].filter(Boolean).join(" · ");
  const text = [subject, intro, ...rows.map(row => row.join(" — ")), action + " · " + link, "María Hesed · West Miami"].join("\n\n");
  const html = `<!doctype html><html lang="${lang}"><body style="margin:0;background:#f7efe5;color:#271d15;font:16px/1.55 Arial,sans-serif">
    <div style="max-width:540px;margin:24px auto;background:#fffaf3;border:1px solid #ddc9ad;border-radius:18px;padding:28px">
    <p style="font:18px Georgia,serif;letter-spacing:4px;color:#775625">MARÍA HESED</p>
    <h1 style="font:normal 32px/1.15 Georgia,serif">${title}</h1><p>${intro}</p>
    ${rows.map(([label,value])=>`<div style="border-top:1px solid #e1d5c5;padding:10px 0;overflow-wrap:anywhere">
    <span style="font-size:13px;color:#6c5840">${escape(label)}</span><br><b>${escape(value)}</b></div>`).join("")}
    <p><a href="${link}" style="display:inline-block;background:#2b2018;color:white;padding:13px 21px;border-radius:28px;text-decoration:none">${action}</a></p>
    <p style="font-size:12px;color:#6c5840">María Hesed · West Miami</p></div></body></html>`;
  return {
    from: env.BOOKING_MAIL_FROM,
    to: [studio ? env.BOOKING_STUDIO_EMAIL : customer],
    reply_to: studio && validEmail(customer) ? customer : env.BOOKING_STUDIO_EMAIL,
    subject, text, html,
    tags: [{ name: "source", value: "maria_hesed" }, { name: "event", value: job.kind }, { name: "audience", value: job.audience }],
  };
}

// Resend retains an idempotency key for 24h; old attempted notices need a manual receipt check.
const safeRetryAge = 23 * 3600;
const statusNotices = new Set(["confirmed", "declined", "cancelled", "pending"]);

export async function flushBookingMail(env, scope = null, send = fetch) {
  const db = env.BOOKINGS_DB;
  const due = db.prepare(`SELECT j.id,j.attempts,j.audience,n.event_key,n.kind,n.booking_id,n.amount_cents,
      n.checkout_email,n.created_at,b.customer_email,b.customer_phone,b.customer_name,b.requested_date,
      b.requested_time,b.items_json,b.service_name,b.option_name,b.terms_json,b.price_from
    FROM booking_mail j JOIN booking_notices n ON n.event_key=j.event_key
    LEFT JOIN booking_requests b ON b.id=n.booking_id
    WHERE j.accepted_at IS NULL AND j.last_error IS NOT 'superseded' AND j.last_error IS NOT 'review_duplicate_risk' AND j.retry_at<=unixepoch()
      AND (? IS NULL OR n.booking_id=? OR n.event_key=?)
    ORDER BY j.retry_at,j.id LIMIT 12`).bind(scope,scope,scope);
  const { results } = await due.all();
  for (const job of results) {
    if (job.attempts > 0 && job.created_at <= Math.floor(Date.now()/1000)-safeRetryAge) {
      await db.prepare(`UPDATE booking_mail SET last_error='review_duplicate_risk'
        WHERE id=? AND attempts=? AND accepted_at IS NULL AND retry_at<=unixepoch()`).bind(job.id,job.attempts).run();
      continue;
    }
    // Lease the job before doing any I/O. An interrupted Worker releases it on timeout.
    const claim = await db.prepare(`UPDATE booking_mail SET retry_at=unixepoch()+120,attempts=attempts+1
      WHERE id=? AND attempts=? AND accepted_at IS NULL AND last_error IS NOT 'superseded' AND last_error IS NOT 'review_duplicate_risk' AND retry_at<=unixepoch()`).bind(job.id,job.attempts).run();
    if (!claim.meta.changes) continue;
    const attempt = job.attempts + 1;
    let code = "network";
    try {
      const mail = bookingMessage(job, env);
      if (!env.BOOKING_MAIL_KEY || !mail.from || !validEmail(mail.to[0])) {
        code = "configuration_or_address";
        throw new Error(code);
      }
      if (job.booking_id && statusNotices.has(job.kind)) {
        code = "status_check_failed";
        const current = await db.prepare(`SELECT
          EXISTS(SELECT 1 FROM booking_requests WHERE id=? AND status=?) AND NOT EXISTS(
            SELECT 1 FROM booking_mail next JOIN booking_notices n ON n.event_key=next.event_key
            WHERE next.id>? AND next.audience=? AND n.booking_id=?
              AND n.kind IN ('confirmed','declined','cancelled','pending')
          ) AS current`).bind(job.booking_id,job.kind,job.id,job.audience,job.booking_id).first();
        if (current?.current !== 0 && current?.current !== 1) throw Error(code);
        if (current.current === 0) {
          await db.prepare(`UPDATE booking_mail SET last_error='superseded'
            WHERE id=? AND attempts=? AND accepted_at IS NULL`).bind(job.id,attempt).run();
          continue;
        }
      }
      code = "network";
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
      if (typeof id !== "string" || !id.trim()) throw new Error("missing_receipt");
      await db.prepare(`UPDATE booking_mail SET accepted_at=unixepoch(),provider_id=?,last_error=NULL
        WHERE id=? AND attempts=? AND accepted_at IS NULL`).bind(id, job.id, attempt).run();
    } catch {
      const delay = Math.min(3600, 60 * 2 ** Math.min(6,job.attempts));
      await db.prepare(`UPDATE booking_mail SET retry_at=unixepoch()+?,last_error=?
        WHERE id=? AND attempts=? AND accepted_at IS NULL`).bind(delay,code,job.id,attempt).run();
      console.error(JSON.stringify({ event:"booking_mail_pending", id:job.id, code }));
    }
  }
}

export function scheduleMail(ctx, env, scope) {
  if (ctx?.waitUntil) ctx.waitUntil(flushBookingMail(env, scope).catch(() => console.error("booking_mail_drain_failed")));
}
