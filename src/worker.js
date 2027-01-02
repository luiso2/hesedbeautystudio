import { validEmail } from "./booking-email.js";
import { isBookingRef, directReceiptDisposition, receiptStatement, receiptResponse, resolveReceipt } from "./booking-reconciliation.js";
import { bookingDetails } from "./booking-details.js";
import { scheduleMail, flushBookingMail } from "./booking-mail.js";
import { handleWhatsAppWebhook } from "./whatsapp-bot.js";
import { sendDueReminders } from "./whatsapp-reminders.js";
import { sendDueFollowups } from "./whatsapp-followups.js";
import { scheduleMariaNotification } from "./maria-notify.js";
import { flushWhatsAppOutbox, scheduleWhatsApp } from "./whatsapp-outbox.js";
import { dispatchFollowups } from "./loyalty-followups.js";
import { loyaltyRoute, flushLoyalty } from "./loyalty.js";
import { catalogOffer, usdPrice } from './promotion.js';
import catalog from "./booking-catalog.json" with { type: "json" };
import { serveVideo } from "./video-assets.js";
import videoSizes from "./video-sizes.json" with { type: "json" };
import { findDepositLink, paymentDescription, paymentLinkKey, verifyMerktopEvent, signCartPayment } from "./merktop.js";

import { recordTerms } from './booking-terms.js';
import { resolveCart, cartTotals } from './booking-cart.js';
import { reviewRoutes, googleReviewUrl } from './reviews-api.js';

const json = (data, status = 200) =>
  Response.json(data, {
    status,
    headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });

const clean = (value, limit) =>
  typeof value === "string"
    ? value.trim().replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, limit)
    : "";

const miamiToday = () => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const pick = (type) => parts.find((part) => part.type === type).value;
  return `${pick("year")}-${pick("month")}-${pick("day")}`;
};

const validDate = (value) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T12:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) return false;
  const today = miamiToday();
  const latest = new Date(`${today}T12:00:00Z`);
  latest.setUTCDate(latest.getUTCDate() + 180);
  return value >= today && value <= latest.toISOString().slice(0, 10);
};

async function readBody(request) {
  if (!request.headers.get("content-type")?.includes("application/json")) return null;
  const length = Number(request.headers.get("content-length") || 0);
  if (length > 4096) return null;
  if (!request.body) return null;
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 4096) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

function authorized(request, secret) {
  if (!secret) return false;
  const token = request.headers.get("authorization")?.replace(/^Bearer /i, "") || "";
  const actual = new TextEncoder().encode(token);
  const expected = new TextEncoder().encode(secret);
  if (actual.length !== expected.length) return false;
  let difference = 0;
  for (let i = 0; i < expected.length; i++) difference |= actual[i] ^ expected[i];
  return difference === 0;
}

async function createBooking(request, env, ctx) {
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin)
    return json({ error: "invalid_origin" }, 403);
  const body = await readBody(request);
  if (!body || typeof body !== "object" || Array.isArray(body))
    return json({ error: "invalid_request" }, 400);
  if (body.website) return json({ error: "invalid_request" }, 400);

  let items;
  try { items = resolveCart(body.items ?? [{ serviceId: body.serviceId, optionId: body.optionId, massagePackage: body.massagePackage }]); }
  catch { return json({ error: 'invalid_service' }, 400); }
  const totals = cartTotals(items);
  if (body.quotedTotalCents !== undefined && body.quotedTotalCents !== totals.knownCents)
    return json({ error: 'price_changed' }, 409);
  // Old booking tabs did not quote a deposit. Do not issue a higher checkout
  // for the six-session package unless the customer saw the updated amount.
  if ((items.some(item => item.packageDepositSessions) || body.quotedDepositCents !== undefined) &&
      body.quotedDepositCents !== totals.depositCents)
    return json({ error: 'deposit_changed' }, 409);
  const first = items[0];
  const service = catalog.find((entry) => entry.id === first.serviceId);
  const option = service.options?.find((entry) => entry.id === first.optionId);

  const date = body.date;
  const time = body.time;
  const name = clean(body.name, 100);
  const phone = clean(body.phone, 30);
  const email = typeof body.email === "string" ? body.email.trim() : "";
  if (!validEmail(email)) return json({ error: "invalid_email" }, 400);
  const note = clean(body.note, 600);
  if (
    !validDate(date) ||
    typeof time !== "string" ||
    !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) ||
    name.length < 2 ||
    !/^[+()\d\s.-]{10,30}$/.test(phone) ||
    phone.replace(/\D/g, "").length < 10 ||
    body.consent !== "on"
  ) return json({ error: "invalid_fields" }, 400);

  let acceptedTerms;
  try {
    acceptedTerms = recordTerms(body.terms, items, name);
  } catch (error) {
    return json({ error: error.message }, 400);
  }
  // Limit bursts of transactional mail even if a bot rotates contact details.
  const ip = request.headers.get("CF-Connecting-IP");
  if (ip && env.BOOKING_SUBMIT_LIMIT && !(await env.BOOKING_SUBMIT_LIMIT.limit({ key: ip })).success)
    return json({ error: "rate_limited" }, 429);
  const recent = await env.BOOKINGS_DB.prepare(
    `SELECT COUNT(*) AS count FROM booking_requests WHERE (customer_phone=? OR customer_email=? COLLATE NOCASE)
      AND created_at > datetime('now', '-1 hour')`,
  ).bind(phone,email).first();
  if (recent?.count >= 3) return json({ error: "rate_limited" }, 429);

  const id = crypto.randomUUID();
  let payment;
  try {
    // Use a known active link of the same checkout type as the entire cart.
    const anchor = totals.estimated ? items.find((item) => item.price == null || item.from) : first;
    const anchorService = catalog.find((entry) => entry.id === anchor.serviceId);
    const anchorOption = anchorService.options?.find((entry) => entry.id === anchor.optionId);
    const linkKey = anchor.massagePackage ? 'massage-package' : paymentLinkKey(anchorService, anchorOption);
    const linkDescription = anchor.massagePackage ? 'Paquete de masajes (6 sesiones o más)' : paymentDescription(anchorService, anchorOption);
    const base = await findDepositLink(env, linkDescription,
      anchor.price == null ? null : Math.round((anchor.basePrice ?? anchor.price) * 100), totals.estimated, linkKey);
    const savings = items.reduce((sum, item) => sum + (item.basePrice ? Math.round((item.basePrice - item.price) * 100) : 0), 0);
    let offerLabel = items.some(item => item.promotion === catalogOffer.promotion)
      ? `Promoción −${catalogOffer.discountPercent}% · ` : '';
    if (savings) offerLabel += `Ahorro ${usdPrice(savings / 100)} · `;
    if (totals.estimated && totals.knownCents) offerLabel += `Desde ${usdPrice(totals.knownCents / 100)} en servicios con precio publicado · `;
    const description = offerLabel + `${items.length} servicio(s): ` + items.map((item) => item.name.es + (item.optionName ? ` · ${item.optionName.es}` : '')).join(' + ');
    payment = await signCartPayment(env, base, totals, description);
  } catch (error) {
    console.error(JSON.stringify({ event: 'merktop_link_error', message: String(error) }));
    return json({ error: 'payment_unavailable' }, 503);
  }
  await env.BOOKINGS_DB.prepare(
    `INSERT INTO booking_requests
     (id, service_id, option_id, service_name, option_name, price_cents, price_from,
      requested_date, requested_time, customer_name, customer_phone, customer_email, customer_note,
      merktop_link_id, payment_status, items_json, deposit_cents, payment_total_cents, terms_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    id,
    service.id,
    option?.id || null,
    service.name.es,
    first.optionName?.es || null,
    totals.hasUnknown ? null : totals.knownCents,
    totals.estimated ? 1 : 0,
    date,
    time,
    name,
    phone,
    email,
    note || null,
    payment.id,
    "awaiting_payment",
    JSON.stringify(items), totals.depositCents, totals.paymentTotalCents, JSON.stringify(acceptedTerms),
  ).run();
  scheduleMail(ctx, env, id);
  scheduleWhatsApp(ctx, env, id);
  payment.url.searchParams.set("ref", id);
  // This is a preference, not an occupied calendar slot.
  payment.url.searchParams.set("request", "1");
  return json({ id, status: "pending", payment_url: payment.url.toString(), deposit_cents: totals.depositCents }, 201);
}

async function merktopWebhook(request, env, ctx) {
  if (!env.MERKTOP_WEBHOOK_SECRET) return json({ error: "not_configured" }, 503);
  const event = await verifyMerktopEvent(request, env.MERKTOP_WEBHOOK_SECRET);
  if (!event) return json({ error: "invalid_signature" }, 401);
  if (event.type === "ping") return json({ ok: true });
  if (event.type === "booking.details_requested") {
    const bookings = await bookingDetails(env.BOOKINGS_DB, event.data);
    return bookings ? json({ bookings }) : json({ error: "invalid_lookup" }, 400);
  }
  const ignored = () => json({ ok: true, ignored: true });
  const mismatch = () => json({ error: "payment_mismatch" }, 422);
  const { data, type } = event;
  const db = env.BOOKINGS_DB;
  const isId = value => typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
  if (!isId(data.deposit_id) || !isId(data.link_id)) return ignored();
  const validAmount = value => Number.isSafeInteger(value) && value > 0;
  // Never use a Gift Card's redeemable code as a booking reference or in an email.
  const gift = data.link_id === "gift_card";
  const direct = gift || !data.ref;
  const extra = type === "deposit.extra_charged";
  const refund = type === "deposit.refunded";
  const balance = type === "deposit.balance_charged";
  const paid = type === "deposit.paid";
  if (!paid && !balance && !extra && !refund && type !== "deposit.expired") return ignored();
  if (gift && (!paid || data.status !== "active")) return ignored();
  const amount = extra ? data.extra_amount : balance ? (data.payment_amount ?? data.amount_balance) :
    refund ? data.refund_amount : data.amount_paid;
  if (type !== "deposit.expired" && (data.currency !== "usd" || !validAmount(amount))) return mismatch();
  const kind = gift ? "gift" : refund ? "refunded" : extra ? "extra" : balance ? "balance" : "payment";
  const transaction = extra ? data.extra_pi_id : refund ? data.refund_id : data.deposit_id;
  const eventKey = kind + "/" + (isId(transaction) ? transaction : event.id);
  const notice = (bookingId, email) => db.prepare(`INSERT OR IGNORE INTO booking_notices
    (event_key,booking_id,kind,amount_cents,checkout_email) VALUES (?,?,?,?,?)`)
    .bind(eventKey,bookingId,kind,amount,email);

  const acknowledgeUnmatched = async (reason) => {
    await receiptStatement(db,event,'needs_review',reason).run();
    return json(await receiptResponse(db,data.deposit_id));
  };
  if (direct) {
    if (type === "deposit.expired") return ignored();
    if (gift && data.amount_total !== amount) return mismatch();
    const existingNotice = notice(null, validEmail(data.customer_email) ? data.customer_email : null);
    if (paid && !gift) {
      const linked = await db.prepare('SELECT id FROM booking_requests WHERE merktop_deposit_id=?').bind(data.deposit_id).first();
      if (!linked) {
        const [status,reason] = directReceiptDisposition(data);
        await db.batch([existingNotice,receiptStatement(db,event,status,reason)]);
        scheduleMail(ctx, env, eventKey);
        return json(await receiptResponse(db,data.deposit_id));
      }
    }
    await existingNotice.run();
    scheduleMail(ctx, env, eventKey);
    return json({ ok: true });
  }
  if (!isBookingRef(data.ref)) return paid ? acknowledgeUnmatched('invalid_booking_reference') : ignored();
  const booking = await db.prepare(
    "SELECT merktop_link_id, merktop_deposit_id, price_cents, price_from, deposit_cents, payment_total_cents FROM booking_requests WHERE id = ?",
  ).bind(data.ref).first();
  if (!booking || booking.merktop_link_id !== data.link_id)
    return paid ? acknowledgeUnmatched(booking ? 'link_mismatch' : 'booking_reference_not_found') : ignored();
  if (paid) {
    const expectedTotal = booking.payment_total_cents ?? (booking.price_cents == null || booking.price_from ? 4000 : booking.price_cents);
    if (amount !== booking.deposit_cents || data.amount_total !== expectedTotal) return mismatch();
    const linked = await db.prepare('SELECT id FROM booking_requests WHERE merktop_deposit_id=?').bind(data.deposit_id).first();
    if ((booking.merktop_deposit_id && booking.merktop_deposit_id !== data.deposit_id) || (linked && linked.id !== data.ref))
      return acknowledgeUnmatched('deposit_mismatch');
    // Capture the payer email collected by Merktop Payments checkout BEFORE the paid
    // transition, so the confirmation email is queued only once payment is confirmed.
    if (validEmail(data.customer_email)) {
      await db.prepare(
        "UPDATE booking_requests SET customer_email=? WHERE id=? AND COALESCE(TRIM(customer_email),'')='' AND payment_status IN ('awaiting_payment','not_started')",
      ).bind(data.customer_email.trim(), data.ref).run();
    }
    // The D1 trigger queues mail only on the first successful transition.
    await db.prepare(
      `UPDATE booking_requests SET payment_status='paid', merktop_deposit_id=?,
       payment_event_at=?, updated_at=CURRENT_TIMESTAMP
       WHERE id=? AND merktop_link_id=? AND payment_status IN ('awaiting_payment','not_started')
       AND (merktop_deposit_id IS NULL OR merktop_deposit_id=?)
       AND (payment_event_at IS NULL OR payment_event_at<=?)`,
    ).bind(data.deposit_id, event.created, data.ref, data.link_id, data.deposit_id, event.created).run();
    const association = await db.prepare('SELECT merktop_deposit_id,payment_status FROM booking_requests WHERE id=?').bind(data.ref).first();
    if (association?.merktop_deposit_id !== data.deposit_id) return acknowledgeUnmatched('payment_not_linked');
    // Existing durable mail trigger remains unchanged; a later receipt write
    // failure stays retryable without repeating the payment transition.
    if (association.payment_status === 'paid') await resolveReceipt(db,event);
    try {
      await db.prepare(
        "UPDATE wa_conversations SET state = 'booked', updated_at = unixepoch() WHERE booking_id = ?",
      ).bind(data.ref).run();
    } catch { /* table absent in pre-0009 schemas */ }
  } else {
    // A later event may be delivered before the original deposit. Ask Merktop to retry.
    if (!booking.merktop_deposit_id) return json({ error: "waiting_for_deposit" }, 503);
    if (booking.merktop_deposit_id !== data.deposit_id) return ignored();
    if (balance || extra) {
      await notice(data.ref, null).run();
    } else {
      const update = db.prepare(`UPDATE booking_requests SET payment_status=?, payment_event_at=?,
        updated_at=CURRENT_TIMESTAMP WHERE id=? AND merktop_deposit_id=? AND payment_status!='refunded'
        AND (payment_event_at IS NULL OR payment_event_at<=?)`)
        .bind(refund ? "refunded" : "expired",event.created,data.ref,data.deposit_id,event.created);
      if (refund) await db.batch([update, notice(data.ref, null)]);
      else await update.run();
    }
  }
  scheduleMail(ctx, env, data.ref);
  scheduleWhatsApp(ctx, env, data.ref);
  if (paid) {
    try {
      const wa = await db.prepare("SELECT phone FROM wa_conversations WHERE booking_id = ?").bind(data.ref).first();
      if (wa) {
        const b = await db.prepare("SELECT customer_name, customer_phone, customer_email, service_name, option_name, requested_date, requested_time, payment_total_cents, payment_status FROM booking_requests WHERE id = ?").bind(data.ref).first();
        if (b?.payment_status === "paid") {
          scheduleMariaNotification(ctx, env, {
            type: "paid",
            bookingId: data.ref,
            phone: b.customer_phone,
            name: b.customer_name,
            service: [b.service_name, b.option_name].filter(Boolean).join(" "),
            date: b.requested_date,
            time: b.requested_time,
            email: b.customer_email,
            totalCents: b.payment_total_cents,
            emailAlreadySent: true,
          });
        }
      }
    } catch (err) {
      console.error(JSON.stringify({ event: "maria_paid_notify_failed", message: String(err?.message || err).slice(0, 160) }));
    }
  }
  return json({ ok: true });
}

async function adminBookings(request, env, url, ctx) {
  if (!env.BOOKING_ADMIN_TOKEN) return json({ error: "not_configured" }, 503);
  if (!authorized(request, env.BOOKING_ADMIN_TOKEN))
    return json({ error: "unauthorized" }, 401);

  if (url.pathname === "/api/admin/bookings" && request.method === "GET") {
    const status = url.searchParams.get("status");
    const allowed = ["pending", "confirmed", "declined", "cancelled"];
    if (status && !allowed.includes(status)) return json({ error: "invalid_status" }, 400);
    const statement = status
      ? env.BOOKINGS_DB.prepare("SELECT * FROM booking_requests WHERE status = ? ORDER BY created_at DESC LIMIT 200").bind(status)
      : env.BOOKINGS_DB.prepare("SELECT * FROM booking_requests ORDER BY created_at DESC LIMIT 200");
    const { results } = await statement.all();
    const reviewUrl = await googleReviewUrl(env);
    const { results: mail } = await env.BOOKINGS_DB.prepare(`
      SELECT n.booking_id, n.kind, j.audience, j.attempts, j.accepted_at, j.last_error
      FROM booking_notices n JOIN booking_mail j ON j.event_key=n.event_key
      WHERE n.booking_id IN (SELECT id FROM booking_requests WHERE (? IS NULL OR status=?)
        ORDER BY created_at DESC LIMIT 200) ORDER BY j.id DESC`).bind(status,status).all();
    for (const row of results) {
      row.mail = mail.filter(job => job.booking_id === row.id);
      if (row.completed_at) row.review_url = reviewUrl;
    }
    return json({ bookings: results });
  }

  const match = url.pathname.match(/^\/api\/admin\/bookings\/([0-9a-f-]{36})$/);
  if (match && request.method === "PATCH") {
    const body = await readBody(request);
    if (!body || !["confirmed", "declined", "cancelled", "pending"].includes(body.status))
      return json({ error: "invalid_status" }, 400);
    try {
      const result = await env.BOOKINGS_DB.prepare(
        "UPDATE booking_requests SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
      ).bind(body.status, match[1]).run();
      if (!result.meta.changes) return json({ error: "not_found" }, 404);
      scheduleMail(ctx, env, match[1]);
      scheduleWhatsApp(ctx, env, match[1]);
      return json({ id: match[1], status: body.status });
    } catch (error) {
      if (String(error).includes("UNIQUE constraint failed"))
        return json({ error: "slot_taken" }, 409);
      throw error;
    }
  }
  return json({ error: "not_found" }, 404);
}

export default {
  async scheduled(_event, env) { await Promise.all([flushBookingMail(env), flushWhatsAppOutbox(env), flushLoyalty(env), dispatchFollowups(env), sendDueReminders(env), sendDueFollowups(env)]); },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.hostname === "www.mariahesed.com" || (url.hostname === "mariahesed.com" && url.protocol === "http:")) {
      url.protocol = "https:";
      url.host = "mariahesed.com";
      return Response.redirect(url.href, 308);
    }
    if (["/fidelidad", "/fidelidad/"].includes(url.pathname) && ["GET", "HEAD"].includes(request.method)) {
      // The printed QR stays valid when the issuer changes its enrollment URL.
      const enrollment = URL.parse(env.LOYALTY_ENROLLMENT_URL);
      if (enrollment?.protocol === "https:" && enrollment.origin !== url.origin) {
        return new Response(null, { status: 302, headers: { Location: enrollment.href, "Cache-Control": "no-store" } });
      }
    }
    if (url.pathname.startsWith("/videos/"))
      return serveVideo(request, env.ASSETS, videoSizes[url.pathname]);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    if (!env.BOOKINGS_DB) return json({ error: "not_configured" }, 503);
    try {
      if (url.pathname.startsWith("/api/loyalty/") || url.pathname.startsWith("/api/admin/loyalty/")) {
        try { return await loyaltyRoute(request, env, ctx, {readBody, authorized, json}); }
        catch { console.error("loyalty_request_failed"); return json({error: "unavailable"}, 503); }
      }
      if (url.pathname === "/api/admin/session" && request.method === "GET") {
        return authorized(request, env.BOOKING_ADMIN_TOKEN)
          ? json({ authenticated: true })
          : json({ error: "unauthorized" }, 401);
      }
      const reviewResponse = await reviewRoutes(request, env, url, { json, readBody, authorized, clean, miamiToday });
      if (reviewResponse) return reviewResponse;
      if (url.pathname === "/api/bookings" && request.method === "POST")
        return await createBooking(request, env, ctx);
      if (url.pathname === "/api/merktop/webhook" && request.method === "POST")
        return await merktopWebhook(request, env, ctx);
      if (url.pathname === "/api/whatsapp/webhook" && (request.method === "GET" || request.method === "POST"))
        return await handleWhatsAppWebhook(request, env, ctx);
      if (url.pathname.startsWith("/api/admin/bookings"))
        return await adminBookings(request, env, url, ctx);
      return json({ error: "not_found" }, 404);
    } catch (error) {
      console.error(JSON.stringify({ event: "booking_api_error", path: url.pathname, type: error.name }));
      return json({ error: "server_error" }, 500);
    }
  },
};
