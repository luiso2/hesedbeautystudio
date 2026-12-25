import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import worker from "../src/worker.js";
import paymentLinks from "../src/payment-links.json" with { type: "json" };
import { getAvailableSlots, getNextOpenDays } from "../src/whatsapp-availability.js";
import {
  buildSignedWhatsAppPayment,
  isConsultOnlyItem,
  normalizeDiscountTier,
  resolveCartWithDiscount,
} from "../src/whatsapp-pricing.js";
import {
  buildWhatsAppNoticeText,
  flushWhatsAppOutbox,
  resolveSecret,
  sanitizeUnpaidReply,
} from "../src/whatsapp-outbox.js";
import { handleWhatsAppWebhook } from "../src/whatsapp-bot.js";

function createTestD1() {
  const sql = new DatabaseSync(":memory:");
  for (const name of [
    "0001_booking_requests.sql",
    "0002_merktop_deposits.sql",
    "0003_multi_service_reviews.sql",
    "0004_google_review_link.sql",
    "0005_booking_terms.sql",
    "0006_loyalty.sql",
    "0007_loyalty_followups.sql",
    "0008_booking_mail.sql",
    "0009_whatsapp_ai_booking.sql",
  ]) {
    sql.exec(readFileSync(new URL("../migrations/" + name, import.meta.url), "utf8"));
  }
  const wrap = (stmt, params = []) => ({
    bind: (...args) => wrap(stmt, args),
    first: async () => stmt.get(...params) ?? null,
    all: async () => ({ results: stmt.all(...params) }),
    run: async () => {
      const info = stmt.run(...params);
      return { meta: { changes: Number(info.changes ?? 0) } };
    },
  });
  return {
    raw: sql,
    prepare: (query) => wrap(sql.prepare(query)),
    batch: async (stmts) => {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
}

async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

test("availability engine respects Mon-Sat 09:00-19:00, Sun closed, durations and occupied bookings", async () => {
  const db = createTestD1();
  const now = new Date("2026-12-26T12:00:00Z"); // Sat Dec 26 07:00 Miami

  // Sunday Dec 27 closed
  const sun = await getAvailableSlots(db, "2026-12-27", 60, now);
  assert.equal(sun.open, false);
  assert.equal(sun.reason, "closed_day");
  assert.deepEqual(sun.slots, []);

  // Monday Dec 28 open: 09:00..18:00 for 60m, 09:00..17:00 for 90m
  const mon60 = await getAvailableSlots(db, "2026-12-28", 60, now);
  assert.equal(mon60.open, true);
  assert.equal(mon60.slots[0], "09:00");
  assert.equal(mon60.slots.at(-1), "18:00");

  const mon90 = await getAvailableSlots(db, "2026-12-28", 90, now);
  assert.equal(mon90.slots.at(-1), "17:00");

  // Paid 90-min booking at 10:00 blocks 10:00 and 11:00; cancelled booking at 14:00 does NOT block
  await db.prepare(
    `INSERT INTO booking_requests (id, service_id, option_id, service_name, requested_date, requested_time,
      customer_name, customer_phone, status, payment_status)
     VALUES ('b1', 'masaje-relajante-sueco', '90-min', 'Masaje', '2026-12-28', '10:00', 'Ana', '17865550001', 'pending', 'paid'),
            ('b2', 'facial-deep-clean', NULL, 'Facial', '2026-12-28', '14:00', 'Bea', '17865550002', 'cancelled', 'not_started')`,
  ).run();

  const after = await getAvailableSlots(db, "2026-12-28", 60, now);
  assert.equal(after.slots.includes("10:00"), false);
  assert.equal(after.slots.includes("11:00"), false);
  assert.equal(after.slots.includes("12:00"), true);
  assert.equal(after.slots.includes("14:00"), true);

  const next = await getNextOpenDays(db, "2026-12-27", 60, 2, now);
  assert.equal(next.length, 2);
  assert.equal(next[0].date, "2026-12-28");
});

test("server-side pricing enforces 15/25/30% tiers, $40 deposit rule, and consult-only detection", async () => {
  assert.equal(normalizeDiscountTier(15), 15);
  assert.equal(normalizeDiscountTier(25), 25);
  assert.equal(normalizeDiscountTier(30), 30);
  assert.equal(normalizeDiscountTier(50), 30);

  const r15 = resolveCartWithDiscount([{ serviceId: "facial-deep-clean" }], 15);
  assert.equal(r15[0].price, 106.25);

  const r25 = resolveCartWithDiscount([{ serviceId: "facial-deep-clean" }], 25);
  assert.equal(r25[0].price, 93.75);
  assert.equal(r25[0].promotion, "ano-nuevo-25");

  const r30 = resolveCartWithDiscount([{ serviceId: "facial-deep-clean" }], 30);
  assert.equal(r30[0].price, 87.5);
  assert.equal(r30[0].promotion, "ano-nuevo-30");

  // Under-$40 service pays full discounted price as deposit
  const wax30 = resolveCartWithDiscount([{ serviceId: "depilacion-cera", optionId: "area-1" }], 30);
  assert.equal(wax30[0].price, 10.5);

  // Consult-only detection
  const consult = resolveCartWithDiscount([{ serviceId: "lash-lifting" }], 15);
  assert.equal(isConsultOnlyItem(consult[0]), true);

  // Signed payment link
  const prevFetch = globalThis.fetch;
  const linkId = paymentLinks["facial-deep-clean"];
  try {
    globalThis.fetch = async () => Response.json({
      business: { id: "aaeee082-a486-4bee-a1f2-c736d45e6a10", merchant_ready: true, bookings_paused: false },
      catalog: {
        services: [{
          link_id: linkId,
          description: "Facial Deep Clean + Cóctel de Vitaminas",
          deposit_amount: 4000,
          total_amount: 12500,
          currency: "usd",
          reservation_mode: false,
          pay_url: `https://payments.merktop.com/pay/d/${linkId}`,
        }],
      },
    });
    const env = { MERKTOP_SITE_READ_KEY: "read-key", MERKTOP_WEBHOOK_SECRET: "whsec-test" };
    const built = await buildSignedWhatsAppPayment(env, r30, "123e4567-e89b-12d3-a456-426614174000", 30);
    assert.equal(built.totals.depositCents, 4000);
    assert.equal(built.totals.paymentTotalCents, 8750);
    assert.equal(built.payment.url.searchParams.get("dep"), "4000");
    assert.equal(built.payment.url.searchParams.get("tot"), "8750");
    assert.equal(built.payment.url.searchParams.get("ref"), "123e4567-e89b-12d3-a456-426614174000");
    assert.match(built.payment.url.searchParams.get("sig"), /^[0-9a-f]{64}$/);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test("address gating strips street address while unpaid and reveals only on paid/confirmed notices", async () => {
  const secretAddr = "789 SW 10th Ave, West Miami, FL 33144";
  const leaked = "Te esperamos en 789 SW 10th Ave, West Miami, FL 33144 — paga aquí: https://payments.merktop.com/pay/d/abc-123";
  const cleaned = sanitizeUnpaidReply(leaked, secretAddr, false);
  assert.equal(cleaned.includes("789"), false);
  assert.equal(cleaned.includes("10th"), false);
  assert.equal(cleaned.includes("West Miami, FL 33144"), true);
  assert.equal(cleaned.includes("https://payments.merktop.com/pay/d/abc-123"), true);
  assert.equal(cleaned.includes("—"), false);

  const baseJob = {
    booking_id: "123e4567-e89b-12d3-a456-426614174000",
    requested_date: "2026-12-28",
    requested_time: "10:00",
    items_json: JSON.stringify([{ name: { es: "Facial Deep Clean", en: "Facial Deep Clean" }, price: 87.5 }]),
    amount_cents: 4000,
    terms_json: JSON.stringify({ language: "es" }),
  };

  const reqMsg = buildWhatsAppNoticeText({ ...baseJob, kind: "request" }, secretAddr);
  assert.equal(reqMsg.includes("789"), false);
  assert.equal(reqMsg.includes("West Miami, FL 33144"), true);
  assert.equal(reqMsg.includes("123E4567"), true);

  const paidMsg = buildWhatsAppNoticeText({ ...baseJob, kind: "paid" }, secretAddr);
  assert.equal(paidMsg.includes(secretAddr), true);
  assert.equal(paidMsg.includes("US$40.00"), true);
  assert.equal(paidMsg.includes("123E4567"), true);

  // resolveSecret works for both string and Secrets Store binding
  assert.equal(await resolveSecret("plain"), "plain");
  assert.equal(await resolveSecret({ get: async () => "from-store" }), "from-store");
});

test("end-to-end WhatsApp webhook: verification, phone filter, negotiation 15->25->30, booking, deposit.paid address reveal & 24h window", async () => {
  const db = createTestD1();
  const appSecret = "test-wa-app-secret";
  const verifyToken = "test-wa-verify-token";
  const webhookSecret = "test-merktop-whsec";
  const streetAddr = "789 SW 10th Ave, West Miami, FL 33144";
  const linkId = paymentLinks["facial-deep-clean"];

  const sentWhatsApp = [];
  const mockSend = async (url, init) => {
    const body = JSON.parse(init.body);
    sentWhatsApp.push({ url, to: body.to, text: body.text?.body || "" });
    return Response.json({ messages: [{ id: "wamid.out." + sentWhatsApp.length }] });
  };

  const aiQueue = [
    // Turn 1: client hesitates -> negotiate 25%
    {
      reply: "Entiendo totalmente, por eso quiero darte nuestra Oferta de Año Nuevo del 25% en el Facial Deep Clean.",
      language: "es",
      action: "negotiate_25",
      items: [{ serviceId: "facial-deep-clean" }],
      date: "2026-12-28",
      time: "10:00",
      customer_name: "Sofía Pérez",
      customer_email: "sofia@example.com",
      terms_accepted: true,
    },
    // Turn 2: client creates booking at 25%
    {
      reply: "Perfecto Sofía, aquí tienes tu resumen y tu link de depósito para asegurar el horario.",
      language: "es",
      action: "create_booking",
      items: [{ serviceId: "facial-deep-clean" }],
      date: "2026-12-28",
      time: "10:00",
      customer_name: "Sofía Pérez",
      customer_email: "sofia@example.com",
      terms_accepted: true,
    },
    // Turn 3: client pushes back on unpaid booking -> negotiate 30% & re-sign link
    {
      reply: "No te preocupes Sofía, para que no te vayas sin consentirte te activo el máximo de Año Nuevo: 30% de descuento.",
      language: "es",
      action: "negotiate_30",
      items: [{ serviceId: "facial-deep-clean" }],
      date: "2026-12-28",
      time: "10:00",
      customer_name: "Sofía Pérez",
      customer_email: "sofia@example.com",
      terms_accepted: true,
    },
  ];

  const env = {
    BOOKINGS_DB: db,
    WHATSAPP_PHONE_NUMBER_ID: "1533339776526149",
    WHATSAPP_VERIFY_TOKEN: verifyToken,
    WHATSAPP_APP_SECRET: { get: async () => appSecret },
    WHATSAPP_ACCESS_TOKEN: { get: async () => "test-meta-token" },
    STUDIO_STREET_ADDRESS: streetAddr,
    MERKTOP_SITE_READ_KEY: "test-read-key",
    MERKTOP_WEBHOOK_SECRET: webhookSecret,
    AI: {
      run: async () => ({ response: JSON.stringify(aiQueue.shift()) }),
    },
  };

  // 1. GET webhook verification
  const getOk = await handleWhatsAppWebhook(
    new Request(`https://mariahesed.com/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=${verifyToken}&hub.challenge=hello123`),
    env,
    null,
  );
  assert.equal(getOk.status, 200);
  assert.equal(await getOk.text(), "hello123");

  const getBad = await handleWhatsAppWebhook(
    new Request("https://mariahesed.com/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=hello123"),
    env,
    null,
  );
  assert.equal(getBad.status, 403);

  // Helper to send signed WA POST
  const postWa = async (phoneNumberId, messageId, from, text) => {
    const body = JSON.stringify({
      entry: [{
        changes: [{
          field: "messages",
          value: {
            metadata: { phone_number_id: phoneNumberId },
            contacts: [{ wa_id: from, profile: { name: "Sofía Pérez" } }],
            messages: [{ id: messageId, from, type: "text", text: { body: text } }],
          },
        }],
      }],
    });
    const sig = "sha256=" + (await hmacHex(appSecret, body));
    return handleWhatsAppWebhook(
      new Request("https://mariahesed.com/api/whatsapp/webhook", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Hub-Signature-256": sig },
        body,
      }),
      env,
      null,
      { send: mockSend, now: new Date("2026-12-26T12:00:00Z") },
    );
  };

  // 2. Reject invalid signature
  const badSigRes = await handleWhatsAppWebhook(
    new Request("https://mariahesed.com/api/whatsapp/webhook", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Hub-Signature-256": "sha256=" + "0".repeat(64) },
      body: "{}",
    }),
    env,
    null,
  );
  assert.equal(badSigRes.status, 401);

  // 3. Ignore Merkwallet phone_number_id
  const ignoredRes = await postWa("1511631608702887", "wamid.other.1", "17865559999", "Hola");
  assert.equal(ignoredRes.status, 200);
  assert.equal(sentWhatsApp.length, 0);

  // Mock Merktop site-config fetch for turns 2 & 3
  const prevFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url, init) => {
      if (String(url).includes("/pub/site-config")) {
        return Response.json({
          business: { id: "aaeee082-a486-4bee-a1f2-c736d45e6a10", merchant_ready: true, bookings_paused: false },
          catalog: {
            services: [{
              link_id: linkId,
              description: "Facial Deep Clean + Cóctel de Vitaminas",
              deposit_amount: 4000,
              total_amount: 12500,
              currency: "usd",
              reservation_mode: false,
              pay_url: `https://payments.merktop.com/pay/d/${linkId}`,
            }],
          },
        });
      }
      return mockSend(url, init);
    };

    // Turn 1: hesitate -> 25%
    await postWa("1533339776526149", "wamid.1", "17865551234", "Está un poco caro el Facial Deep Clean");
    assert.equal(sentWhatsApp.length, 1);
    assert.equal(sentWhatsApp[0].text.includes("789"), false);

    // Duplicate message ID is ignored
    await postWa("1533339776526149", "wamid.1", "17865551234", "Está un poco caro el Facial Deep Clean");
    assert.equal(sentWhatsApp.length, 1);

    // Turn 2: create booking at 25% ($93.75 total, $40 deposit)
    await postWa("1533339776526149", "wamid.2", "17865551234", "Sí, acepto los términos, reserva el lunes a las 10");
    assert.equal(sentWhatsApp.length, 2);
    assert.match(sentWhatsApp[1].text, /https:\/\/payments\.merktop\.com\/pay\/d\//);
    assert.equal(sentWhatsApp[1].text.includes("tot=9375"), true);
    assert.equal(sentWhatsApp[1].text.includes("789"), false);

    const conv2 = await db.prepare("SELECT booking_id, discount_tier FROM wa_conversations WHERE phone = '17865551234'").first();
    assert.equal(conv2.discount_tier, 25);
    assert.ok(conv2.booking_id);

    // Turn 3: negotiate 30% on existing unpaid booking -> updates same booking_requests row to $87.50
    await postWa("1533339776526149", "wamid.3", "17865551234", "Aún se me sale un poco del presupuesto, mejor lo pienso");
    assert.equal(sentWhatsApp.length, 3);
    assert.equal(sentWhatsApp[2].text.includes("tot=8750"), true);
    assert.equal(sentWhatsApp[2].text.includes("789"), false);

    const updatedBooking = await db.prepare("SELECT deposit_cents, payment_total_cents FROM booking_requests WHERE id = ?").bind(conv2.booking_id).first();
    assert.equal(updatedBooking.deposit_cents, 4000);
    assert.equal(updatedBooking.payment_total_cents, 8750);

    // 4. Merktop deposit.paid webhook arrives -> marks paid, queues wa_outbox, sends confirmation + EXACT STREET ADDRESS!
    const ts = Math.floor(Date.now() / 1000);
    const merktopEvent = {
      id: "evt_" + "b".repeat(32),
      type: "deposit.paid",
      created: ts,
      data: {
        deposit_id: "dep_test_123",
        link_id: linkId,
        ref: conv2.booking_id,
        amount_paid: 4000,
        amount_total: 8750,
        currency: "usd",
        status: "deposit_paid",
      },
    };
    const evBody = JSON.stringify(merktopEvent);
    const evSig = await hmacHex(webhookSecret, `${ts}.${evBody}`);
    const whRes = await worker.fetch(
      new Request("https://mariahesed.com/api/merktop/webhook", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "merktop-event-id": merktopEvent.id,
          "merktop-signature": `t=${ts},v1=${evSig}`,
        },
        body: evBody,
      }),
      env,
      null,
    );
    assert.equal(whRes.status, 200);

    await flushWhatsAppOutbox(env, conv2.booking_id, mockSend);
    const paidSent = sentWhatsApp.find((m) => m.text.includes("Pago de reserva registrado"));
    assert.ok(paidSent, "expected paid WhatsApp confirmation message");
    assert.equal(paidSent.text.includes(streetAddr), true);
    assert.equal(paidSent.text.includes(conv2.booking_id.slice(0, 8).toUpperCase()), true);

    // 5. Outside 24h window marks skipped_24h cleanly
    await db.prepare("UPDATE wa_conversations SET last_inbound_at = unixepoch() - 90000 WHERE phone = '17865551234'").run();
    await db.prepare("UPDATE booking_requests SET status = 'confirmed' WHERE id = ?").bind(conv2.booking_id).run();
    await flushWhatsAppOutbox(env, conv2.booking_id, mockSend);
    const skipped = await db.prepare("SELECT status, last_error FROM wa_outbox WHERE booking_id = ? AND kind = 'confirmed'").bind(conv2.booking_id).first();
    assert.equal(skipped.status, "skipped_24h");
    assert.equal(skipped.last_error, "outside_24h_window");
  } finally {
    globalThis.fetch = prevFetch;
  }
});
