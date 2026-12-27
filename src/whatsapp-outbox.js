const GRAPH_VERSION = "v21.0";
const DEFAULT_PHONE_NUMBER_ID = "1533339776526149";
const TWENTY_FOUR_HOURS = 24 * 60 * 60;

const TITLES = {
  request: ["Solicitud recibida", "Request received"],
  confirmed: ["Cita confirmada", "Appointment confirmed"],
  declined: ["Horario no disponible", "Time unavailable"],
  cancelled: ["Cita cancelada", "Appointment cancelled"],
  pending: ["Cita pendiente de confirmación", "Appointment awaiting confirmation"],
  paid: ["Cita confirmada", "Appointment confirmed"],
  balance: ["Saldo cobrado", "Balance paid"],
  extra: ["Cobro adicional registrado", "Additional payment received"],
  refunded: ["Reembolso emitido", "Refund issued"],
  gift: ["Compra de tarjeta de regalo", "Gift card purchase"],
  payment: ["Cita confirmada", "Appointment confirmed"],
};

// Studio-only alerts for María (mirrored into wa_outbox by the notices trigger and
// removed right after). They must never reach a client.
export function isStudioOnlyNotice(kind) {
  const k = String(kind || "");
  return k.startsWith("wa_") || k === "rescheduled";
}

const PAID_KINDS = new Set(["paid", "payment", "balance", "extra", "confirmed"]);

// Never show an apartment/unit number in the studio address.
export function cleanStudioAddress(streetAddress) {
  return String(streetAddress || "")
    .replace(/,?\s*(?:apt\.?|apartment|apto\.?|apartamento|unit|unidad|suite|ste\.?|#)\s*[\w-]+/gi, "")
    .replace(/\s+,/g, ",")
    .replace(/\s{2,}/g, " ")
    .trim();
}

const usd = (cents) => "US$" + (cents / 100).toFixed(2);

export async function resolveSecret(binding) {
  if (!binding) return "";
  if (typeof binding === "string") return binding;
  if (typeof binding.get === "function") {
    try {
      const value = await binding.get();
      return typeof value === "string" ? value : "";
    } catch {
      return "";
    }
  }
  return "";
}

export function normalizePhone(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  if (digits.length === 10) return "1" + digits;
  return digits;
}

function cleanDashesOutsideUrls(text) {
  return String(text || "")
    .split(/(https?:\/\/\S+)/g)
    .map((part, idx) =>
      idx % 2 === 1
        ? part
        : part.replace(/[—–]/g, "·").replace(/\s+-\s+/g, ", "),
    )
    .join("");
}

export function sanitizeUnpaidReply(text, streetAddress, isPaid) {
  let out = cleanDashesOutsideUrls(text);
  if (isPaid) return out;
  const patterns = [
    /\b\d{2,5}\s+(?:[NS]\.?\s*[EW]\.?|(?:North|South)[ -]?(?:East|West)|[NSEW])\s+\d+(?:st|nd|rd|th)?\s+(?:Avenue|Ave|Av|Street|St|Rd|Blvd|Dr)\b\.?(?:\s*,?\s*(?:Apt\.?|Suite|Unit|#)?\s*\d+[A-Za-z]?)?(?:\s*,?\s*West\s+Miami(?:\s*,?\s*FL)?(?:\s*33144)?)?/gi,
  ];
  if (streetAddress && typeof streetAddress === "string") {
    const escaped = streetAddress.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (escaped) patterns.push(new RegExp(escaped + "(?![a-z])", "gi"));
    const streetOnly = streetAddress.split(",")[0]?.trim();
    if (streetOnly && streetOnly.length >= 6) {
      const escapedStreet = streetOnly.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      patterns.push(new RegExp(escapedStreet + "(?![a-z])", "gi"));
    }
  }
  for (const rx of patterns) {
    out = out.replace(rx, "West Miami, FL 33144");
  }
  // Fall back to the area alone if an unusual spelling still contains both street numbers.
  const numbers = String(streetAddress || "").match(/^(\d+)\D+(\d+)/);
  if (numbers && new RegExp(`\\b${numbers[1]}(?!\\d).{0,40}?\\b${numbers[2]}(?!\\d)`, "s").test(out)) {
    return "West Miami, FL 33144";
  }
  return out;
}

export function buildWhatsAppNoticeText(job, streetAddress = "") {
  let termsLang = null;
  try { termsLang = JSON.parse(job.terms_json || "{}")?.language; } catch { /* ignore */ }
  const en = (termsLang || job.wa_language) === "en";
  const tr = (es, english) => (en ? english : es);
  const lang = en ? "en" : "es";
  const titlePair = TITLES[job.kind] || TITLES.payment;
  const title = titlePair[en ? 1 : 0];
  const reference = job.booking_id?.slice(0, 8).toUpperCase();

  const intro = {
    request: tr(
      "Recibimos tu solicitud. El aviso de pago llega por separado en cuanto completes tu depósito.",
      "We received your request. A payment confirmation will follow as soon as your deposit is completed.",
    ),
    confirmed: tr(
      "Tu cita queda confirmada para el siguiente horario.",
      "Your appointment is confirmed for the following time.",
    ),
    pending: tr(
      "Tu horario está en revisión.",
      "Your appointment time is under review.",
    ),
    declined: tr(
      "Este horario no está disponible. Escríbenos aquí mismo para buscar otra hora.",
      "This time is unavailable. Reply right here and we will find another time for you.",
    ),
    cancelled: tr(
      "Se ha cancelado esta cita. Cualquier reembolso se comunica por separado.",
      "This appointment has been cancelled. Any refund will be communicated separately.",
    ),
    paid: job.price_from
      ? tr(
          "Gracias por tu confianza. Recibimos tu pago y tu cita quedó confirmada. El precio final lo acordamos contigo en el estudio.",
          "Thank you for your trust. We received your payment and your appointment is confirmed. We will agree on the final price with you at the studio.",
        )
      : tr(
          "Gracias por tu confianza. Recibimos tu pago y tu cita quedó confirmada. Te esperamos en el estudio.",
          "Thank you for your trust. We received your payment and your appointment is confirmed. We look forward to welcoming you at the studio.",
        ),
    gift: tr(
      "Tu compra de tarjeta de regalo quedó registrada.",
      "Your gift card purchase was recorded.",
    ),
    refunded: tr(
      "Tu reembolso fue emitido. Tu banco determinará cuándo aparece en tu cuenta.",
      "Your refund was issued. Your bank will determine when it appears in your account.",
    ),
    balance: tr(
      "Gracias, recibimos el pago de tu saldo.",
      "Thank you, we received your balance payment.",
    ),
    extra: tr(
      "Gracias, recibimos tu pago adicional.",
      "Thank you, we received your additional payment.",
    ),
    payment: job.price_from
      ? tr(
          "Gracias por tu confianza. Recibimos tu pago y tu cita quedó confirmada. El precio final lo acordamos contigo en el estudio.",
          "Thank you for your trust. We received your payment and your appointment is confirmed. We will agree on the final price with you at the studio.",
        )
      : tr(
          "Gracias por tu confianza. Recibimos tu pago y tu cita quedó confirmada. Te esperamos en el estudio.",
          "Thank you for your trust. We received your payment and your appointment is confirmed. We look forward to welcoming you at the studio.",
        ),
  }[job.kind] || tr("Gracias, recibimos tu pago.", "Thank you, we received your payment.");

  const lines = [`*${title} · María Hesed*`, "", intro, ""];

  if (job.booking_id && job.requested_date && job.requested_time) {
    const date = new Intl.DateTimeFormat(en ? "en-US" : "es-US", {
      dateStyle: "long",
      timeZone: "America/New_York",
    }).format(new Date(job.requested_date + "T12:00:00Z"));
    const slotLabel = job.kind === "confirmed"
      ? tr("Cita", "Appointment")
      : ["paid", "payment", "balance", "extra"].includes(job.kind)
        ? tr("Fecha y hora", "Date and time")
        : tr("Horario solicitado", "Requested time");
    lines.push(`*${slotLabel}:* ${date} · ${job.requested_time} (Miami)`);

    let treatments = [];
    try { treatments = JSON.parse(job.items_json || "[]"); } catch { treatments = []; }
    for (const item of treatments) {
      const name = [item.name?.[lang] || item.name?.es, item.optionName?.[lang] || item.optionName?.es]
        .filter(Boolean)
        .join(" · ");
      const quote = tr("Por cotizar", "To be quoted") + (item.discountPercent ? ` (−${item.discountPercent}%)` : "");
      const priceText = item.price == null
        ? quote
        : (item.from ? tr("Desde ", "From ") : "") + usd(Math.round(item.price * 100));
      lines.push(`*${name}:* ${priceText}`);
    }
    if (!treatments.length && job.service_name) {
      const svc = [job.service_name, job.option_name].filter(Boolean).join(" · ");
      lines.push(`*${tr("Servicio", "Service")}:* ${svc}`);
    }
  }

  if (job.amount_cents != null) {
    const amountLabel = job.kind === "request"
      ? tr("Importe al reservar", "Due at booking")
      : job.kind === "refunded"
        ? tr("Reembolso", "Refund")
        : tr("Importe registrado", "Recorded amount");
    lines.push(`*${amountLabel}:* ${usd(job.amount_cents)}`);
  }
  if (reference) {
    lines.push(`*${tr("Referencia", "Reference")}:* ${reference}`);
  }

  const address = cleanStudioAddress(streetAddress);
  const paidState = job.payment_status == null
    ? PAID_KINDS.has(job.kind)
    : job.payment_status === "paid";
  const revealAddress = PAID_KINDS.has(job.kind) && paidState && address;
  if (revealAddress) {
    lines.push("");
    lines.push(`📍 *${tr("Dirección del estudio", "Studio address")}:* ${address}`);
  } else {
    lines.push("");
    lines.push("María Hesed · West Miami, FL 33144");
  }

  return cleanDashesOutsideUrls(lines.join("\n"));
}

export async function sendWhatsAppText(env, toPhone, body, send = fetch) {
  const token = await resolveSecret(env.WHATSAPP_ACCESS_TOKEN);
  const phoneNumberId = env.WHATSAPP_PHONE_NUMBER_ID || DEFAULT_PHONE_NUMBER_ID;
  const to = normalizePhone(toPhone);
  if (!token || !phoneNumberId) return { ok: false, code: "not_configured" };
  if (to.length < 10) return { ok: false, code: "invalid_phone" };

  const response = await send(`https://graph.facebook.com/${GRAPH_VERSION}/${phoneNumberId}/messages`, {
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(10000),
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      type: "text",
      text: { preview_url: false, body: String(body || "").slice(0, 4096) },
    }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const errCode = payload?.error?.code;
    return {
      ok: false,
      code: errCode === 131047 ? "outside_24h" : `provider_${response.status}`,
      metaCode: errCode,
      error: payload?.error?.message || `http_${response.status}`,
    };
  }
  const id = payload?.messages?.[0]?.id;
  if (!id) return { ok: false, code: "missing_receipt" };
  return { ok: true, id };
}

export async function flushWhatsAppOutbox(env, scope = null, send = fetch) {
  const db = env.BOOKINGS_DB;
  if (!db) return;
  const streetAddress = await resolveSecret(env.STUDIO_STREET_ADDRESS);
  let results;
  try {
    ({ results } = await db.prepare(
    `SELECT o.id, o.attempts, o.event_key, o.booking_id, o.phone, o.kind, o.amount_cents,
            b.customer_name, b.customer_email, b.customer_phone, b.requested_date,
            b.requested_time, b.items_json, b.service_name, b.option_name, b.terms_json, b.price_from,
            b.payment_status
     FROM wa_outbox o
     LEFT JOIN booking_requests b ON b.id = o.booking_id
     WHERE o.status = 'pending' AND o.retry_at <= unixepoch()
       AND (? IS NULL OR o.booking_id = ? OR o.event_key = ?)
     ORDER BY o.retry_at, o.id
     LIMIT 12`,
  ).bind(scope, scope, scope).all());
  } catch (err) {
    if (String(err).includes("no such table")) return;
    throw err;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  for (const job of results || []) {
    const claim = await db.prepare(
      `UPDATE wa_outbox SET retry_at = unixepoch() + 120, attempts = attempts + 1
       WHERE id = ? AND attempts = ? AND status = 'pending' AND retry_at <= unixepoch()`,
    ).bind(job.id, job.attempts).run();
    if (!claim.meta.changes) continue;

    if (isStudioOnlyNotice(job.kind)) {
      await db.prepare("DELETE FROM wa_outbox WHERE id = ? AND status = 'pending'").bind(job.id).run();
      console.log(JSON.stringify({ event: "wa_outbox_studio_only_skipped", id: job.id, kind: job.kind }));
      continue;
    }

    const normalized = normalizePhone(job.phone);
    const conv = await db.prepare(
      "SELECT last_inbound_at, language FROM wa_conversations WHERE phone = ?",
    ).bind(normalized).first();

    if (!conv?.last_inbound_at || nowSec - Number(conv.last_inbound_at) > TWENTY_FOUR_HOURS) {
      await db.prepare(
        `UPDATE wa_outbox SET status = 'skipped_24h', last_error = 'outside_24h_window'
         WHERE id = ? AND status = 'pending'`,
      ).bind(job.id).run();
      console.log(JSON.stringify({ event: "wa_outbox_skipped_24h", id: job.id, kind: job.kind, booking_id: job.booking_id }));
      continue;
    }

    try {
      const verified = job.payment_status === "paid" && normalizePhone(job.customer_phone) === normalized;
      const text = buildWhatsAppNoticeText({ ...job, wa_language: conv.language }, verified ? streetAddress : "");
      const res = await sendWhatsAppText(env, normalized, text, send);
      if (res.ok) {
        await db.prepare(
          `UPDATE wa_outbox SET status = 'sent', accepted_at = unixepoch(), provider_id = ?, last_error = NULL
           WHERE id = ?`,
        ).bind(res.id, job.id).run();
        continue;
      }
      if (res.code === "outside_24h") {
        await db.prepare(
          `UPDATE wa_outbox SET status = 'skipped_24h', last_error = 'meta_131047_outside_24h'
           WHERE id = ? AND status = 'pending'`,
        ).bind(job.id).run();
        continue;
      }
      throw new Error(res.code || "send_failed");
    } catch (error) {
      const code = String(error?.message || "network").slice(0, 80);
      const delay = Math.min(3600, 60 * 2 ** Math.min(6, job.attempts));
      const nextStatus = job.attempts >= 10 ? "failed" : "pending";
      await db.prepare(
        `UPDATE wa_outbox SET status = ?, retry_at = unixepoch() + ?, last_error = ?
         WHERE id = ? AND status = 'pending'`,
      ).bind(nextStatus, delay, code, job.id).run();
      console.error(JSON.stringify({ event: "wa_outbox_retry", id: job.id, code }));
    }
  }
}

export function scheduleWhatsApp(ctx, env, scope) {
  if (ctx?.waitUntil) {
    ctx.waitUntil(
      flushWhatsAppOutbox(env, scope).catch(() => console.error("wa_outbox_drain_failed")),
    );
  }
}
