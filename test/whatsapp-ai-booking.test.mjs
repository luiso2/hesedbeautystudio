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
import catalog from "../src/booking-catalog.json" with { type: "json" };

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
    "0010_whatsapp_reminders.sql",
    "0011_negotiation_20_and_maria_notify.sql",
    "0013_booking_reconciliation_receipts.sql",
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
  const consult = resolveCartWithDiscount([{ serviceId: "fibroblast-parpado" }], 15);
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
  const typingCalls = [];
  const mariaMessages = [];
  const mockSend = async (url, init) => {
    const body = JSON.parse(init.body);
    if (body.to === "17867095791") { mariaMessages.push(body); return Response.json({ messages: [{ id: "maria." + mariaMessages.length }] }); }
    if (body.status === "read") {
      typingCalls.push(body);
      return Response.json({ success: true });
    }
    const interactiveUrl = body.interactive?.action?.parameters?.url || "";
    sentWhatsApp.push({
      url,
      to: body.to,
      body,
      text: [body.text?.body || body.interactive?.body?.text || "", interactiveUrl].filter(Boolean).join(" "),
    });
    return Response.json({ messages: [{ id: "wamid.out." + sentWhatsApp.length }] });
  };

  const aiQueue = [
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
    assert.equal(sentWhatsApp[1].text.includes("tot=10000"), true, "booking created at the negotiated 20%");
    assert.doesNotMatch(bodyOf(sentWhatsApp[1].body), /789/);

    const conv2 = await db.prepare("SELECT booking_id, discount_tier FROM wa_conversations WHERE phone = '17865551234'").first();
    assert.equal(conv2.discount_tier, 20);
    assert.ok(conv2.booking_id);

    // Turn 3: negotiate 30% on existing unpaid booking -> updates same booking_requests row to $87.50
    await postWa("1533339776526149", "wamid.3", "17865551234", "Aún se me sale un poco del presupuesto, mejor lo pienso");
    assert.equal(sentWhatsApp.length, 3);
    assert.equal(sentWhatsApp[2].text.includes("tot=9375"), true, "next hesitation steps 20% -> 25%");
    assert.doesNotMatch(bodyOf(sentWhatsApp[2].body), /789/);

    const updatedBooking = await db.prepare("SELECT deposit_cents, payment_total_cents FROM booking_requests WHERE id = ?").bind(conv2.booking_id).first();
    assert.equal(updatedBooking.deposit_cents, 4000);
    assert.equal(updatedBooking.payment_total_cents, 9375);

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
        amount_total: 9375,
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
    const paidSent = sentWhatsApp.find((m) => m.text.includes("Cita confirmada"));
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
import {
  GROUPS,
  LIMITS,
  buttonsMessage,
  categoryListPayload,
  ctaUrlMessage,
  daysListPayload,
  listMessage,
  optionsListPayload,
  paymentPayload,
  polishCopy,
  servicesListPayload,
  shortenCopy,
  timesListPayload,
} from "../src/whatsapp-interactive.js";

const PHONE_ID = "1533339776526149";
const APP_SECRET = "interactive-test-secret";
const STREET = "950 SW 57th Ave, West Miami, FL 33144";

function createFlowD1() {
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
    "0010_whatsapp_reminders.sql",
    "0011_negotiation_20_and_maria_notify.sql",
    "0013_booking_reconciliation_receipts.sql",
  ]) {
    sql.exec(readFileSync(new URL("../migrations/" + name, import.meta.url), "utf8"));
  }
  const wrap = (stmt, params = []) => ({
    bind: (...args) => wrap(stmt, args),
    first: async () => stmt.get(...params) ?? null,
    all: async () => ({ results: stmt.all(...params) }),
    run: async () => ({ meta: { changes: Number(stmt.run(...params).changes ?? 0) } }),
  });
  return { raw: sql, prepare: (q) => wrap(sql.prepare(q)) };
}

async function flowHmacHex(secret, message) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function mockMerktop() {
  const prev = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes("/pub/site-config")) {
      const linkId = paymentLinks["facial-deep-clean"];
      return Response.json({
        business: { id: "aaeee082-a486-4bee-a1f2-c736d45e6a10", merchant_ready: true, bookings_paused: false },
        catalog: { services: [{ link_id: linkId, description: "Facial Deep Clean + Cóctel de Vitaminas", deposit_amount: 4000, total_amount: 12500, currency: "usd", reservation_mode: false, pay_url: "https://payments.merktop.com/pay/d/" + linkId }] },
      });
    }
    return Response.json({});
  };
  return () => { globalThis.fetch = prev; };
}

function harness({ profileName = "Laura Gómez", typingStatus = 200 } = {}) {
  const db = createFlowD1();
  const calls = [];
  const mariaMessages = [];
  const send = async (url, init) => {
    const body = JSON.parse(init.body);
    if (body.to === "17867095791") { mariaMessages.push(body); return Response.json({ messages: [{ id: "maria." + mariaMessages.length }] }); }
    calls.push({ url, body, at: Date.now() });
    if (body.status === "read") return Response.json({ success: typingStatus === 200 }, { status: typingStatus });
    return Response.json({ messages: [{ id: "wamid.out." + calls.length }] });
  };
  const env = {
    BOOKINGS_DB: db,
    WHATSAPP_PHONE_NUMBER_ID: PHONE_ID,
    WHATSAPP_APP_SECRET: { get: async () => APP_SECRET },
    WHATSAPP_ACCESS_TOKEN: { get: async () => "token" },
    STUDIO_STREET_ADDRESS: STREET,
    MERKTOP_SITE_READ_KEY: "k",
    MERKTOP_WEBHOOK_SECRET: "w",
  };
  let n = 0;
  const post = async (message) => {
    n++;
    const body = JSON.stringify({ entry: [{ changes: [{ field: "messages", value: {
      metadata: { phone_number_id: PHONE_ID },
      contacts: [{ wa_id: "17865550123", ...(profileName ? { profile: { name: profileName } } : {}) }],
      messages: [{ id: "wamid.in." + n, from: "17865550123", ...message }],
    } }] }] });
    const sig = "sha256=" + (await flowHmacHex(APP_SECRET, body));
    return handleWhatsAppWebhook(
      new Request("https://mariahesed.com/api/whatsapp/webhook", { method: "POST", headers: { "X-Hub-Signature-256": sig }, body }),
      env, null, { send, now: new Date("2026-12-26T12:00:00Z") },
    );
  };
  const text = (body) => post({ type: "text", text: { body } });
  const tap = (id) => post({ type: "interactive", interactive: id.startsWith("btn:")
    ? { type: "button_reply", button_reply: { id: id.slice(4), title: "x" } }
    : { type: "list_reply", list_reply: { id, title: "x" } } });
  const replies = () => calls.filter((c) => c.body.status !== "read").map((c) => c.body);
  const last = () => replies().at(-1);
  return { db, calls, env, text, tap, replies, last, send, mariaMessages };
}

const rowsOf = (payload) => (payload.interactive?.action?.sections || []).flatMap((s) => s.rows);

function assertInteractiveLimits(payload) {
  if (payload.type !== "interactive") return;
  const i = payload.interactive;
  if (i.type === "list") {
    assert.ok([...i.action.button].length <= LIMITS.listButton, "list button length");
    const rows = rowsOf(payload);
    assert.ok(rows.length >= 1 && rows.length <= LIMITS.rows, "row count " + rows.length);
    for (const r of rows) {
      assert.ok([...r.title].length <= LIMITS.rowTitle, "row title " + r.title);
      if (r.description) assert.ok([...r.description].length <= LIMITS.rowDescription, "row description " + r.description);
      for (const s of i.action.sections) if (s.title) assert.ok([...s.title].length <= LIMITS.sectionTitle);
    }
  }
  if (i.type === "button") {
    assert.ok(i.action.buttons.length <= LIMITS.replyButtons);
    for (const b of i.action.buttons) assert.ok([...b.reply.title].length <= LIMITS.replyButtonTitle, b.reply.title);
  }
  if (i.type === "cta_url") {
    assert.ok([...i.action.parameters.display_text].length <= LIMITS.ctaDisplayText, i.action.parameters.display_text);
  }
  if (i.header?.text) assert.ok([...i.header.text].length <= LIMITS.header);
  if (i.footer?.text) assert.ok([...i.footer.text].length <= LIMITS.footer);
}

const SLANG = /\b(anda|qu[eé] onda|s[uú]per|wey|bro)\b|!/i;
function bodyOf(p) { return p.type === "text" ? p.text.body : p.interactive?.body?.text || ""; }

test("typing indicator (read + typing_indicator) is sent before every reply, and failures never block the reply", async () => {
  const h = harness({ typingStatus: 400 });
  await h.text("Hola");
  assert.equal(h.calls.length, 2);
  assert.deepEqual(h.calls[0].body, {
    messaging_product: "whatsapp",
    status: "read",
    message_id: "wamid.in.1",
    typing_indicator: { type: "text" },
  });
  assert.match(h.calls[0].url, /graph\.facebook\.com\/v21\.0\/1533339776526149\/messages$/);
  assert.equal(h.calls[1].body.type, "interactive");
  assert.equal(h.calls[1].body.interactive.type, "list");
});

test("tap flow: categories -> services with prices -> days -> hours -> email -> cta_url payment button", async () => {
  const restore = mockMerktop();
  try {
    const h = harness();
    await h.text("Hola");
    let p = h.last();
    assert.equal(p.interactive.type, "list");
    assert.equal(p.interactive.action.button, "Ver categorías");
    assert.match(bodyOf(p), /^Hola Laura, bienvenida a María Hesed\./);
    assert.deepEqual(rowsOf(p).map((r) => r.id), ["cat:faciales", "cat:masajes", "cat:corporal", "cat:fibroblast", "cat:cejas", "cat:depilacion"]);

    await h.tap("cat:faciales");
    p = h.last();
    assert.equal(p.interactive.action.button, "Elegir servicio");
    const svc = rowsOf(p).find((r) => r.id === "svc:facial-deep-clean");
    assert.ok(svc, "facial service row");
    assert.match(svc.description, /US\$106\.25/);

    await h.tap("svc:facial-deep-clean");
    p = h.last();
    assert.equal(p.interactive.action.button, "Elegir día y hora");
    const media = h.replies().find((r) => r.type === "image" || r.type === "video");
    assert.equal(media.type, "image", "service preview image sent before the slot list");
    const sections = p.interactive.action.sections;
    assert.ok(sections.length >= 1 && sections.every((sec) => /^(Dom|Lun|Mar|Mié|Jue|Vie|Sáb) \d{1,2} [A-Z][a-z]{2}$/.test(sec.title)));
    const slots = rowsOf(p);
    const slotRows = slots.filter((r) => r.id.startsWith("slot:"));
    assert.ok(slotRows.length >= 1 && slotRows.length <= 9);
    assert.ok(slots.length <= 10);
    assert.ok(slotRows.every((r) => /^slot:\d{4}-\d{2}-\d{2}:\d{2}:\d{2}$/.test(r.id)));
    assert.ok(slotRows.every((r) => /^\d{1,2}:\d{2} (AM|PM)$/.test(r.title)));
    assert.equal(slotRows.some((r) => r.id.startsWith("slot:2026-12-27")), false, "Sunday closed");

    // One tap sets BOTH day and time, and the payment button follows without asking for email.
    await h.tap(slotRows[1].id);
    p = h.last();
    assert.equal(p.type, "interactive");
    assert.equal(p.interactive.type, "cta_url");
    assert.equal(p.interactive.action.name, "cta_url");
    assert.match(p.interactive.action.parameters.url, /^https:\/\/payments\.merktop\.com\/pay\/d\//);
    assert.match(p.interactive.action.parameters.url, /sig=[0-9a-f]{64}/);
    assert.match(p.interactive.action.parameters.url, /tot=10625/);
    assert.match(bodyOf(p), /Depósito: US\$40/);
    assert.ok(bodyOf(p).length <= 220, "short payment copy");

    const conv = await h.db.prepare("SELECT * FROM wa_conversations WHERE phone = '17865550123'").first();
    assert.equal(conv.state, "awaiting_payment");
    assert.ok(conv.booking_id);
    const booking = await h.db.prepare("SELECT customer_phone, customer_email, terms_json FROM booking_requests WHERE id = ?").bind(conv.booking_id).first();
    assert.equal(booking.customer_phone, "17865550123");
    assert.equal(booking.customer_email, null, "no email stored before payment");

    // Every outbound payload respects Meta limits and never leaks the street address before payment
    for (const r of h.replies()) {
      assertInteractiveLimits(r);
      assert.equal(JSON.stringify(r).includes("950 SW"), false);
      assert.equal(JSON.stringify(r).includes("57th"), false);
      assert.equal(SLANG.test(bodyOf(r)), false, "no slang: " + bodyOf(r));
    }
    // Typing indicator precedes each inbound reply; media + list can share one inbound message.
    const order = h.calls.map((c) => (c.body.status === "read" ? "typing" : "reply"));
    assert.equal(order[0], "typing");
    assert.equal(order.filter((x) => x === "typing").length, 5);
    for (let k = 1; k < order.length; k++) if (order[k] === "typing") assert.equal(order[k - 1], "reply");

    // Hesitation on the unpaid booking -> 25% then 30%, each with a new signed cta_url button
    await h.text("Está un poco caro");
    p = h.last();
    assert.equal(p.interactive.type, "cta_url");
    assert.match(p.interactive.action.parameters.url, /tot=10000/);
    await h.text("Se me sale del presupuesto");
    p = h.last();
    assert.equal(p.interactive.type, "cta_url");
    assert.match(p.interactive.action.parameters.url, /tot=9375/);
    await h.text("No me interesa");
    p = h.last();
    assert.equal(p.interactive.type, "cta_url");
    assert.match(p.interactive.action.parameters.url, /tot=8750/);
    const tier = await h.db.prepare("SELECT discount_tier FROM wa_conversations WHERE phone = '17865550123'").first();
    assert.equal(tier.discount_tier, 30);
  } finally {
    restore();
  }
});

test("client without a WhatsApp profile name is asked once for her name, then greeted by name", async () => {
  const h = harness({ profileName: null });
  await h.text("Hola");
  assert.match(bodyOf(h.last()), /nombre/i);
  await h.text("Camila Rojas");
  const p = h.last();
  assert.equal(p.interactive?.type, "list");
  assert.match(bodyOf(p), /^Hola Camila, bienvenida a María Hesed\./);
});

test("massage duration options, paginated waxing list and consult-only services use buttons", async () => {
  const h = harness();
  await h.text("Hola");
  await h.tap("cat:masajes");
  await h.tap("svc:masaje-relajante-sueco");
  let p = h.last();
  assert.deepEqual(rowsOf(p).map((r) => r.id), ["opt:masaje-relajante-sueco:60-min", "opt:masaje-relajante-sueco:90-min"]);
  await h.tap("opt:masaje-relajante-sueco:90-min");
  assert.equal(h.last().interactive.action.button, "Elegir día y hora");
  const conv = await h.db.prepare("SELECT items_json FROM wa_conversations WHERE phone = '17865550123'").first();
  assert.equal(conv.items_json, JSON.stringify([{ serviceId: "masaje-relajante-sueco", optionId: "90-min" }]));

  await h.tap("cat:depilacion");
  p = h.last();
  assert.equal(rowsOf(p).length, 10);
  assert.equal(rowsOf(p).at(-1).id, "page:depilacion:1");
  await h.tap("page:depilacion:1");
  assert.ok(rowsOf(h.last()).some((r) => r.id === "svc:depilacion-cera:area-15"));

  await h.tap("svc:fibroblast-parpado");
  p = h.last();
  assert.equal(p.interactive.type, "button");
  assert.match(bodyOf(p), /304 850 5513/);
  for (const r of h.replies()) assertInteractiveLimits(r);
});

test("brow and lash services show their promotional price and open booking slots", async () => {
  const h = harness();
  await h.text("Hola");
  await h.tap("cat:cejas");
  const choices = rowsOf(h.last());
  for (const [serviceId, base, price, label] of [
    ["diseno-cejas", 35, 29.75, "US$29.75"],
    ["laminado-cejas", 50, 42.50, "US$42.50"],
    ["lash-lifting", 60, 51, "US$51"],
  ]) {
    const [item] = resolveCartWithDiscount([{ serviceId }], 15);
    assert.equal(item.basePrice, base);
    assert.equal(item.price, price);
    assert.equal(isConsultOnlyItem(item), false);
    const choice = choices.find(r => r.id === "svc:" + serviceId);
    assert.ok(choice.description.includes(label));
    await h.tap(choice.id);
    assert.equal(h.last().interactive.action.button, "Elegir día y hora");
  }
});

test("every generated list, button and cta_url respects WhatsApp length limits", () => {
  const payloads = [];
  for (const lang of ["es", "en"]) {
    for (const tier of [15, 25, 30]) {
      payloads.push(categoryListPayload("17865550123", { lang, name: "Laura Gómez", tier }));
      for (const g of GROUPS) {
        for (const page of [0, 1, 2]) payloads.push(servicesListPayload("17865550123", { lang, groupId: g.id, tier, page }));
      }
    }
    for (const s of catalog.filter((x) => x.options?.length)) payloads.push(optionsListPayload("17865550123", { lang, service: s, tier: 15 }));
    const days = Array.from({ length: 10 }, (_, i) => ({ date: "2027-01-" + String(i + 10), slots: ["09:00"] }));
    payloads.push(daysListPayload("17865550123", { lang, days, serviceLabel: "Facial Deep Clean + Cóctel de Vitaminas" }));
    const many = Array.from({ length: 20 }, (_, i) => String(8 + Math.floor(i / 2)).padStart(2, "0") + (i % 2 ? ":30" : ":00"));
    payloads.push(timesListPayload("17865550123", { lang, date: "2026-12-28", slots: many }));
    payloads.push(timesListPayload("17865550123", { lang, date: "2026-12-28", slots: many, page: 1 }));
    payloads.push(timesListPayload("17865550123", { lang, date: "2026-12-28", slots: many.slice(0, 10) }));
    for (const depositCents of [4000, 850, 12345]) {
      payloads.push(paymentPayload("17865550123", { lang, name: "Laura", serviceLabel: "Facial Deep Clean + Cóctel de Vitaminas", date: "2026-12-28", time: "10:00", depositCents, totalCents: 10625, tier: 15, url: "https://payments.merktop.com/x" }));
    }
  }
  // Overlong inputs are truncated safely instead of being rejected by Meta
  payloads.push(listMessage("1", { body: "x", button: "Un botón demasiado largo para Meta", sections: [{ title: "Sección con un título exageradamente largo", rows: [{ id: "a", title: "Título de fila extremadamente largo para WhatsApp", description: "d".repeat(200) }] }] }));
  payloads.push(buttonsMessage("1", { body: "x", buttons: [1, 2, 3, 4].map((n) => ({ id: "b" + n, title: "Botón con título muy largo " + n })) }));
  payloads.push(ctaUrlMessage("1", { body: "x", displayText: "Pagar el depósito de la reserva ahora", url: "https://example.com" }));
  for (const p of payloads) assertInteractiveLimits(p);
  const many = payloads.find((p) => p.interactive?.action?.button && rowsOf(p).length === 10 && rowsOf(p).some((r) => r.id.startsWith("tpage:")));
  assert.ok(many, "more than 10 time slots paginate within 10 rows");
});

test("copy polish removes slang and exclamation marks and keeps replies short", () => {
  assert.equal(/anda|!/i.test(polishCopy("¡Hola! ¿Cómo anda? Todo súper bien!")), false);
  const long = "Primera frase corta. Segunda frase corta. " + "Tercera frase con mucho texto adicional ".repeat(12);
  assert.ok(shortenCopy(long, 220).length <= 220);
});

// ---------------------------------------------------------------- follow-up: combined slots, email only after payment, reminders, phone

async function payDeposit(env, bookingId, { email = "payer@example.com", total = 10625, depositId = "dep_followup_1" } = {}) {
  const linkId = paymentLinks["facial-deep-clean"];
  const ts = Math.floor(Date.now() / 1000);
  const ev = {
    id: "evt_" + "c".repeat(32),
    type: "deposit.paid",
    created: ts,
    data: { deposit_id: depositId, link_id: linkId, ref: bookingId, amount_paid: 4000, amount_total: total, currency: "usd", status: "deposit_paid", customer_email: email },
  };
  const body = JSON.stringify(ev);
  const sig = await hmacHex(env.MERKTOP_WEBHOOK_SECRET, ts + "." + body);
  return worker.fetch(new Request("https://mariahesed.com/api/merktop/webhook", {
    method: "POST",
    headers: { "Content-Type": "application/json", "merktop-event-id": ev.id, "merktop-signature": "t=" + ts + ",v1=" + sig },
    body,
  }), env, null);
}

async function bookFacialViaTaps(h) {
  await h.text("Hola");
  await h.tap("cat:faciales");
  await h.tap("svc:facial-deep-clean");
  const slot = rowsOf(h.last()).find((r) => r.id.startsWith("slot:"));
  await h.tap(slot.id);
  const conv = await h.db.prepare("SELECT booking_id FROM wa_conversations WHERE phone = '17865550123'").first();
  return conv.booking_id;
}

test("combined day+time list paginates with 'Ver más horarios' and stays within 10 rows", async () => {
  const { slotsListPayload, collectOpenSlots } = await import("../src/whatsapp-interactive.js");
  const slots = [];
  for (let d = 1; d <= 6; d++) for (const t of ["09:00", "10:00", "13:00", "16:00"]) slots.push({ date: "2027-01-0" + d, time: t });
  const p = slotsListPayload("17865550123", { lang: "es", slots });
  assert.equal(p.interactive.action.button, "Elegir día y hora");
  const rows = rowsOf(p);
  assert.equal(rows.length, 10);
  assert.equal(rows.filter((r) => r.id.startsWith("slot:")).length, 9);
  assert.equal(rows.at(-1).title, "Ver más horarios");
  assert.ok(p.interactive.action.sections.length >= 2, "sections are days");
  const p2 = slotsListPayload("17865550123", { lang: "es", slots, page: 1 });
  assert.ok(rowsOf(p2).some((r) => r.id === rows.length && false) || rowsOf(p2)[0].id !== rows[0].id);
  for (const payload of [p, p2]) assertInteractiveLimits(payload);
  void collectOpenSlots;
});

test("no confirmation email before payment; deposit.paid stores the payer email and queues the confirmation", async () => {
  const restore = mockMerktop();
  try {
    const h = harness();
    h.env.MERKTOP_WEBHOOK_SECRET = "whsec-followup";
    const bookingId = await bookFacialViaTaps(h);
    assert.ok(bookingId);
    assert.equal(h.last().interactive.type, "cta_url", "payment button right after choosing the slot");
    const before = await h.db.prepare("SELECT customer_email, payment_status FROM booking_requests WHERE id = ?").bind(bookingId).first();
    assert.equal(before.customer_email, null);
    assert.equal(before.payment_status, "awaiting_payment");
    const mailBefore = await h.db.prepare("SELECT COUNT(*) AS n FROM booking_mail m JOIN booking_notices n ON n.event_key = m.event_key WHERE n.booking_id = ? AND m.audience = 'customer'").bind(bookingId).first();
    assert.equal(mailBefore.n, 0, "zero emails queued for an unpaid WhatsApp booking");

    const res = await payDeposit(h.env, bookingId, { email: "payer@example.com" });
    assert.equal(res.status, 200);
    const after = await h.db.prepare("SELECT customer_email, payment_status FROM booking_requests WHERE id = ?").bind(bookingId).first();
    assert.equal(after.payment_status, "paid");
    assert.equal(after.customer_email, "payer@example.com");
    const customerMail = await h.db.prepare("SELECT m.audience, n.kind FROM booking_mail m JOIN booking_notices n ON n.event_key = m.event_key WHERE n.booking_id = ? AND m.audience = 'customer'").bind(bookingId).all();
    assert.equal(customerMail.results.length, 1);
    assert.equal(customerMail.results[0].kind, "paid");
  } finally {
    restore();
  }
});

async function seedPaidBooking(db, { id, date, time, phone = "17865550123" }) {
  await db.prepare(
    "INSERT INTO booking_requests (id, service_id, service_name, requested_date, requested_time, customer_name, customer_phone, customer_email, status, payment_status, items_json) VALUES (?, 'facial-deep-clean', 'Facial', ?, ?, 'Laura Gómez', ?, 'laura@example.com', 'confirmed', 'paid', ?)",
  ).bind(id, date, time, phone, JSON.stringify([{ serviceId: "facial-deep-clean", name: { es: "Facial", en: "Facial" }, price: 106.25 }])).run();
  await db.prepare(
    "INSERT INTO wa_conversations (phone, customer_name, last_inbound_at) VALUES (?, 'Laura Gómez', ?) ON CONFLICT(phone) DO UPDATE SET last_inbound_at = excluded.last_inbound_at",
  ).bind(phone, Math.floor(Date.parse(date + "T" + time + ":00-05:00") / 1000) - 3600).run();
}

test("reminder cron sends the 90 min reminder with Confirmar/Reagendar/Cancelar and the 30 min reminder without Reagendar", async () => {
  const { sendDueReminders, miamiWallTimeToMs } = await import("../src/whatsapp-reminders.js");
  const db = createFlowD1();
  const id = "11111111-1111-4111-8111-111111111111";
  // Match SQLite's actual clock used by the production reminder query.
  // Keep the fixed winter timezone regression independent of the relative fixture.
  assert.equal(new Date(miamiWallTimeToMs("2026-12-28", "10:00")).toISOString(), "2026-12-28T15:00:00.000Z");
  const { day } = await db.prepare("SELECT date('now', '+1 day') AS day").first();
  const appt = miamiWallTimeToMs(day, "10:00");
  await seedPaidBooking(db, { id, date: day, time: "10:00" });
  await db.prepare("UPDATE wa_conversations SET last_inbound_at = ? WHERE phone = '17865550123'").bind(Math.floor(appt / 1000) - 3 * 3600).run();
  const sent = [];
  const send = async (url, init) => { sent.push(JSON.parse(init.body)); return Response.json({ messages: [{ id: "o" + sent.length }] }); };
  const env = { BOOKINGS_DB: db, WHATSAPP_ACCESS_TOKEN: "t", WHATSAPP_PHONE_NUMBER_ID: PHONE_ID };

  await sendDueReminders(env, { now: new Date(appt - 120 * 60000), send });
  assert.equal(sent.length, 0, "too early");

  await sendDueReminders(env, { now: new Date(appt - 85 * 60000), send });
  assert.equal(sent.length, 1);
  assert.match(sent[0].interactive.body.text, /1 hora y 30 minutos/);
  assert.deepEqual(sent[0].interactive.action.buttons.map((b) => b.reply.title), ["Todo listo", "Reagendar", "Cancelar"]);

  await sendDueReminders(env, { now: new Date(appt - 80 * 60000), send });
  assert.equal(sent.length, 1, "90 min reminder is not repeated");

  await sendDueReminders(env, { now: new Date(appt - 25 * 60000), send });
  assert.equal(sent.length, 2);
  assert.match(sent[1].interactive.body.text, /30 minutos/);
  assert.deepEqual(sent[1].interactive.action.buttons.map((b) => b.reply.title), ["Voy en camino", "Cancelar"]);
  for (const p of sent) assertInteractiveLimits(p);

  await sendDueReminders(env, { now: new Date(appt - 20 * 60000), send });
  assert.equal(sent.length, 2, "30 min reminder is not repeated");
  const row = await db.prepare("SELECT reminder_90m_sent_at, reminder_30m_sent_at FROM booking_requests WHERE id = ?").bind(id).first();
  assert.ok(row.reminder_90m_sent_at && row.reminder_30m_sent_at);
});

test("reminders outside the 24h window are skipped cleanly", async () => {
  const { sendDueReminders, miamiWallTimeToMs } = await import("../src/whatsapp-reminders.js");
  const db = createFlowD1();
  const id = "22222222-2222-4222-8222-222222222222";
  const { day } = await db.prepare("SELECT date('now', '+1 day') AS day").first();
  const appt = miamiWallTimeToMs(day, "10:00");
  await seedPaidBooking(db, { id, date: day, time: "10:00" });
  await db.prepare("UPDATE wa_conversations SET last_inbound_at = ? WHERE phone = '17865550123'").bind(Math.floor(appt / 1000) - 3 * 86400).run();
  let calls = 0;
  const send = async () => { calls++; return Response.json({ messages: [{ id: "x" }] }); };
  await sendDueReminders({ BOOKINGS_DB: db, WHATSAPP_ACCESS_TOKEN: "t", WHATSAPP_PHONE_NUMBER_ID: PHONE_ID }, { now: new Date(appt - 85 * 60000), send });
  assert.equal(calls, 0);
  // Prove an eligible reminder was actually evaluated and skipped.
  const reminder = await db.prepare("SELECT reminder_90m_sent_at, reminder_30m_sent_at FROM booking_requests WHERE id = ?").bind(id).first();
  assert.ok(reminder.reminder_90m_sent_at);
  assert.equal(reminder.reminder_30m_sent_at, null);
});

test("reschedule allowed >= 60 min before, resets reminders and notifies María; < 60 min offers cancel only", async () => {
  const restore = mockMerktop();
  try {
    const { miamiWallTimeToMs } = await import("../src/whatsapp-reminders.js");
    const h = harness();
    const id = "33333333-3333-4333-8333-333333333333";
    await seedPaidBooking(h.db, { id, date: "2026-12-29", time: "10:00" });
    await h.db.prepare("UPDATE booking_requests SET reminder_90m_sent_at = 1 WHERE id = ?").bind(id).run();
    const appt = miamiWallTimeToMs("2026-12-29", "10:00");

    // Text intent "reagendar" 2 days before
    const realNow = Date.now;
    try {
      Date.now = () => appt - 48 * 3600000;
      await h.text("Quiero reagendar mi cita");
      let p = h.last();
      assert.equal(p.interactive.action.button, "Elegir día y hora");
      const slot = rowsOf(p).find((r) => r.id.startsWith("slot:") && r.id !== "slot:2026-12-29:10:00");
      await h.tap(slot.id);
      p = h.last();
      assert.match(bodyOf(p), /Tu cita cambió/);
      const [, date, hh, mm] = slot.id.split(":");
      const row = await h.db.prepare("SELECT requested_date, requested_time, rescheduled_at, reminder_90m_sent_at FROM booking_requests WHERE id = ?").bind(id).first();
      assert.equal(row.requested_date, date);
      assert.equal(row.requested_time, hh + ":" + mm);
      assert.ok(row.rescheduled_at);
      assert.equal(row.reminder_90m_sent_at, null, "reminder flags reset for the new time");
      const studio = await h.db.prepare("SELECT m.audience, n.kind FROM booking_mail m JOIN booking_notices n ON n.event_key = m.event_key WHERE n.booking_id = ? AND n.kind = 'rescheduled'").bind(id).all();
      assert.deepEqual(studio.results.map((r) => r.audience), ["studio"], "María is notified by email");

      // Reminder button Reagendar
      await h.tap("rem:resched:" + id);
      assert.equal(h.last().interactive.action.button, "Elegir día y hora");

      // Less than 60 min before: cancel only
      Date.now = () => appt - 48 * 3600000; // keep
      const current = await h.db.prepare("SELECT requested_date, requested_time FROM booking_requests WHERE id = ?").bind(id).first();
      // Harness clock is fixed at Sat Dec 26 07:00 Miami: move the appointment to 07:40 (40 min away).
      await h.db.prepare("UPDATE booking_requests SET requested_date = ?, requested_time = ? WHERE id = ?").bind("2026-12-26", "07:40", id).run();
      void current;
      await h.tap("rem:resched:" + id);
      p = h.last();
      assert.equal(p.interactive.type, "button");
      assert.deepEqual(p.interactive.action.buttons.map((b) => b.reply.title), ["Cancelar"]);
      assert.match(bodyOf(p), /hasta 1 hora antes/);
      await h.text("necesito reagendar");
      p = h.last();
      assert.deepEqual(p.interactive.action.buttons.map((b) => b.reply.title), ["Cancelar"]);

      // Cancel from the 30 min reminder
      await h.tap("rem:cancel:" + id);
      p = h.last();
      assert.deepEqual(p.interactive.action.buttons.map((b) => b.reply.title), ["Sí, cancelar", "Mantener cita"]);
      await h.tap("rem:cancelok:" + id);
      assert.match(bodyOf(h.last()), /quedó cancelada/);
      const cancelled = await h.db.prepare("SELECT status, cancelled_at FROM booking_requests WHERE id = ?").bind(id).first();
      assert.equal(cancelled.status, "cancelled");
      assert.ok(cancelled.cancelled_at);
      const studioCancel = await h.db.prepare("SELECT COUNT(*) AS n FROM booking_mail m JOIN booking_notices n ON n.event_key = m.event_key WHERE n.booking_id = ? AND n.kind = 'cancelled' AND m.audience = 'studio'").bind(id).first();
      assert.equal(studioCancel.n, 1, "María notified of cancellation");
    } finally {
      Date.now = realNow;
    }
  } finally {
    restore();
  }
});

test("public website pages no longer show María's old number and use +1 (304) 850-5513", async () => {
  const { readdirSync, statSync } = await import("node:fs");
  const root = new URL("../", import.meta.url);
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (["node_modules", ".git", "dist", ".wrangler"].includes(name)) continue;
      const full = dir + "/" + name;
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(html|mjs|js|css|json|xml|txt|md)$/.test(name) && !full.includes("/test/") && !full.endsWith("/src/maria-notify.js")) files.push(full);
    }
  };
  walk(root.pathname.replace(/\/$/, ""));
  const offenders = files.filter((f) => /17867095791|\(786\)\s*709-5791|786-709-5791|\+1-786-709-5791|\+1 786 709 5791/.test(readFileSync(f, "utf8")));
  assert.deepEqual(offenders, []);
  const home = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(home, /tel:\+13048505513/);
  assert.match(home, /\+1 \(304\) 850-5513/);
});


// ---------------------------------------------------------------- t450u refinements

test("negotiation ladder: no me interesa / lo voy a pensar / está caro step 20 -> 25 -> 30 with exact signed payment links", async () => {
  const restore = mockMerktop();
  try {
    for (const phrase of ["no me interesa", "lo voy a pensar", "está caro"]) {
      const h = harness();
      const bookingId = await bookFacialViaTaps(h);
      const expected = [[20, "tot=10000"], [25, "tot=9375"], [30, "tot=8750"]];
      for (const [tier, tot] of expected) {
        await h.text(phrase);
        const p = h.last();
        assert.equal(p.interactive?.type, "cta_url", phrase + " -> " + tier + "% shows Pagar depósito button");
        assert.match(p.interactive.action.parameters.display_text, /^Pagar depósito/);
        const url = p.interactive.action.parameters.url;
        assert.match(url, /^https:\/\/payments\.merktop\.com\/pay\/d\//);
        assert.ok(url.includes(tot), phrase + " at " + tier + "% link has " + tot + ": " + url);
        assert.match(url, /sig=[0-9a-f]{64}/);
        const conv = await h.db.prepare("SELECT discount_tier, booking_id FROM wa_conversations WHERE phone = '17865550123'").first();
        assert.equal(conv.discount_tier, tier, phrase);
        assert.equal(conv.booking_id, bookingId, "same booking updated");
        const b = await h.db.prepare("SELECT payment_total_cents FROM booking_requests WHERE id = ?").bind(bookingId).first();
        assert.equal(b.payment_total_cents, Number(tot.slice(4)), "booking total recalculated at " + tier + "%");
      }
      await h.text("muy caro");
      assert.match(bodyOf(h.last()), /30%/);
      const conv = await h.db.prepare("SELECT discount_tier FROM wa_conversations WHERE phone = '17865550123'").first();
      assert.equal(conv.discount_tier, 30, "never above 30%");
    }
  } finally {
    restore();
  }
});

test("hesitation before choosing a slot offers 20% as cortesía and asks about first visit, then shows updated price", async () => {
  const restore = mockMerktop();
  try {
    const h = harness();
    await h.text("Hola");
    await h.tap("cat:faciales");
    await h.tap("svc:facial-deep-clean");
    await h.text("lo voy a pensar");
    const texts = h.replies().map(bodyOf).join("\n");
    assert.match(texts, /20%/);
    assert.match(texts, /primera vez con nosotras/);
    assert.match(texts, /US\$100/);
    assert.equal(h.last().interactive.action.button, "Elegir día y hora");
    const conv = await h.db.prepare("SELECT discount_tier FROM wa_conversations WHERE phone = '17865550123'").first();
    assert.equal(conv.discount_tier, 20);
  } finally {
    restore();
  }
});

test("two-beat availability: one-moment text, typing indicator, then the day and time list", async () => {
  const restore = mockMerktop();
  try {
    const h = harness();
    await h.text("Hola");
    await h.tap("cat:faciales");
    const before = h.calls.length;
    await h.tap("svc:facial-deep-clean");
    const seq = h.calls.slice(before).map((c) => c.body);
    const beatIdx = seq.findIndex((b) => b.type === "text" && /Dame un segundo|déjame ver los horarios/.test(b.text.body));
    assert.ok(beatIdx >= 0, "one-moment text sent first");
    const pauseIdx = seq.findIndex((b, i) => i > beatIdx && b.status === "read" && b.typing_indicator?.type === "text");
    assert.ok(pauseIdx > beatIdx, "typing indicator after the one-moment text");
    const listIdx = seq.findIndex((b) => b.interactive?.action?.button === "Elegir día y hora");
    assert.ok(listIdx > pauseIdx, "slot list after the typing pause");

    const h2 = harness();
    await h2.text("Hola");
    await h2.tap("cat:faciales");
    await h2.tap("svc:facial-deep-clean");
    const before2 = h2.calls.length;
    await h2.text("qué días tienen disponibles?");
    const seq2 = h2.calls.slice(before2).map((c) => c.body);
    assert.ok(seq2.some((b) => b.type === "text" && /Dame un segundo|déjame ver los horarios/.test(b.text.body)), "availability question gets the one-moment beat");
    assert.equal(h2.last().interactive.action.button, "Elegir día y hora");
  } finally {
    restore();
  }
});

test("zero overlap: booked and recent pending slots excluded, duration overlap excluded, stale pending released", async () => {
  const db = createFlowD1();
  const now = new Date("2026-12-26T12:00:00Z");
  const ins = (id, time, status, pay, option, created) => db.prepare(
    "INSERT INTO booking_requests (id, service_id, option_id, service_name, requested_date, requested_time, customer_name, customer_phone, status, payment_status, created_at) VALUES (?, 'masaje-relajante-sueco', ?, 'Masaje', '2026-12-28', ?, 'Ana', '17865550001', ?, ?, ?)",
  ).bind(id, option, time, status, pay, created).run();
  await ins("c1", "10:00", "confirmed", "paid", "90-min", "2026-12-20 10:00:00");
  await ins("p1", "14:00", "pending", "awaiting_payment", null, "2026-12-26 11:50:00");
  await ins("p2", "16:00", "pending", "awaiting_payment", null, "2026-12-26 10:00:00");
  const r = await getAvailableSlots(db, "2026-12-28", 60, now);
  assert.equal(r.slots.includes("10:00"), false, "booked slot excluded");
  assert.equal(r.slots.includes("11:00"), false, "90-min booking at 10:00 also blocks 11:00");
  assert.equal(r.slots.includes("12:00"), true);
  assert.equal(r.slots.includes("14:00"), false, "recent pending hold blocks the slot");
  assert.equal(r.slots.includes("16:00"), true, "pending older than 30 min no longer holds");
  const r90 = await getAvailableSlots(db, "2026-12-28", 90, now);
  assert.equal(r90.slots.includes("09:00"), false, "a 90-min service at 09:00 would run into the 10:00 booking");
  assert.equal(r90.slots.includes("13:00"), false, "a 90-min service at 13:00 would run into the 14:00 hold");
});

test("client asking for a taken time or a closed Sunday gets a polite notice and the nearest real slots", async () => {
  const restore = mockMerktop();
  try {
    const h = harness();
    await h.db.prepare(
      "INSERT INTO booking_requests (id, service_id, service_name, requested_date, requested_time, customer_name, customer_phone, status, payment_status) VALUES ('taken1', 'facial-deep-clean', 'Facial', '2026-12-28', '10:00', 'Ana', '17865550001', 'confirmed', 'paid')",
    ).run();
    await h.text("Hola");
    await h.tap("cat:faciales");
    await h.tap("svc:facial-deep-clean");
    await h.text("quiero el lunes a las 10am");
    const replies = h.replies();
    const notice = replies.find((r) => r.type === "text" && /no están disponibles/.test(r.text.body));
    assert.ok(notice, "says the requested time is unavailable");
    const list = h.last();
    assert.equal(list.interactive.action.button, "Elegir día y hora");
    const ids = rowsOf(list).map((r) => r.id);
    assert.equal(ids.includes("slot:2026-12-28:10:00"), false, "taken slot not offered");
    assert.ok(ids.some((x) => x.startsWith("slot:")), "nearest real slots offered");

    await h.text("el domingo");
    const closed = h.replies().find((r) => r.type === "text" && /estamos cerradas/.test(r.text.body));
    assert.ok(closed, "says Sunday is closed");
    assert.equal(h.last().interactive.action.button, "Elegir día y hora");
    assert.equal(rowsOf(h.last()).some((r) => r.id.startsWith("slot:2026-12-27")), false);
  } finally {
    restore();
  }
});

test("María gets email and WhatsApp on new lead, booking, payment, reschedule and cancel, without spam", async () => {
  const restore = mockMerktop();
  const mariaGlobal = [];
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    try {
      const body = JSON.parse(init?.body || "{}");
      if (body.to === "17867095791") { mariaGlobal.push(body); return Response.json({ messages: [{ id: "mg" }] }); }
    } catch {}
    return prevFetch(url, init);
  };
  try {
    const { miamiWallTimeToMs } = await import("../src/whatsapp-reminders.js");
    const h = harness();
    const studioMail = async (kind) => (await h.db.prepare("SELECT COUNT(*) AS n FROM booking_mail m JOIN booking_notices n ON n.event_key = m.event_key WHERE n.kind = ? AND m.audience = 'studio'").bind(kind).first()).n;

    await h.text("Hola");
    assert.equal(h.mariaMessages.length, 1, "lead notified once when she shares her name");
    assert.match(h.mariaMessages[0].text.body, /Nueva clienta/);
    assert.equal(await studioMail("wa_lead"), 1, "lead email queued for María");
    await h.text("gracias");
    await h.tap("cat:faciales");
    await h.tap("svc:facial-deep-clean");
    await h.text("ok");
    assert.equal(h.mariaMessages.length, 1, "no spam on casual messages or service taps after the lead ping");
    assert.equal(await studioMail("wa_lead"), 1);

    const slot = rowsOf(h.replies().filter((r) => r.interactive?.action?.button === "Elegir día y hora").at(-1)).find((r) => r.id.startsWith("slot:"));
    await h.tap(slot.id);
    assert.equal(h.mariaMessages.length, 2, "pending booking notified");
    assert.match(h.mariaMessages[1].text.body, /pendiente de depósito/);
    assert.match(h.mariaMessages[1].text.body, /Descuento: 15%/);
    assert.equal(await studioMail("wa_booking"), 1, "booking email queued for María");

    const conv = await h.db.prepare("SELECT booking_id FROM wa_conversations WHERE phone = '17865550123'").first();
    const id = conv.booking_id;
    const ts = Math.floor(Date.now() / 1000);
    const ev = { id: "evt_" + "c".repeat(32), type: "deposit.paid", created: ts, data: { deposit_id: "dep_maria_1", link_id: paymentLinks["facial-deep-clean"], ref: id, amount_paid: 4000, amount_total: 10625, currency: "usd", status: "deposit_paid", customer_email: "laura@example.com" } };
    const body = JSON.stringify(ev);
    const sig = await flowHmacHex("w", ts + "." + body);
    const res = await worker.fetch(new Request("https://mariahesed.com/api/merktop/webhook", { method: "POST", headers: { "Content-Type": "application/json", "merktop-event-id": ev.id, "merktop-signature": "t=" + ts + ",v1=" + sig }, body }), h.env, null);
    assert.equal(res.status, 200);
    assert.equal(mariaGlobal.filter((m) => /Depósito pagado/.test(m.text.body)).length, 1, "payment notified to María on WhatsApp");
    const paidStudio = await h.db.prepare("SELECT COUNT(*) AS n FROM booking_mail m JOIN booking_notices n ON n.event_key = m.event_key WHERE n.booking_id = ? AND n.kind = 'paid' AND m.audience = 'studio'").bind(id).first();
    assert.equal(paidStudio.n, 1, "payment emails María once");

    const apptRow = await h.db.prepare("SELECT requested_date, requested_time FROM booking_requests WHERE id = ?").bind(id).first();
    const appt = miamiWallTimeToMs(apptRow.requested_date, apptRow.requested_time);
    const realNow = Date.now;
    try {
      Date.now = () => appt - 72 * 3600000;
      await h.tap("rem:resched:" + id);
      const next = rowsOf(h.last()).find((r) => r.id.startsWith("slot:"));
      await h.tap(next.id);
      assert.equal(h.mariaMessages.filter((m) => /reagendada/.test(m.text.body)).length, 1, "reschedule notified on WhatsApp");
      assert.match(h.mariaMessages.find((m) => /reagendada/.test(m.text.body)).text.body, /Horario anterior/);
      await h.tap("rem:cancel:" + id);
      await h.tap("rem:cancelok:" + id);
      assert.equal(h.mariaMessages.filter((m) => /cancelada/.test(m.text.body)).length, 1, "cancellation notified on WhatsApp");
    } finally {
      Date.now = realNow;
    }
    for (const m of [...h.mariaMessages, ...mariaGlobal]) assert.equal(m.to, "17867095791");
  } finally {
    globalThis.fetch = prevFetch;
    restore();
  }
});

// ---- Client-facing copy never mentions Merktop; paid confirmations read as María Hesed ----
import { bookingMessage } from "../src/booking-mail.js";
import { cleanStudioAddress, isStudioOnlyNotice } from "../src/whatsapp-outbox.js";
import * as bookingTranslations from "../src/booking-translations.js";
import { EN as SITE_EN } from "../src/i18n.js";

const withoutUrls = (text) => String(text || "").replace(/https?:\/\/\S+/g, "");
const mentionsMerktop = (text) => /merktop/i.test(withoutUrls(text));

test("client WhatsApp notices never mention Merktop and the paid confirmation reads naturally with the studio address", () => {
  const base = {
    booking_id: "4bd039dd-63b2-41c0-a740-a60856e95efb",
    requested_date: "2026-12-26",
    requested_time: "09:00",
    items_json: JSON.stringify([{ name: { es: "Masaje con Aromaterapia", en: "Aromatherapy Massage" }, optionName: { es: "60 min", en: "60 min" }, price: 89.25 }]),
    amount_cents: 4000,
  };
  const kinds = ["request", "confirmed", "declined", "cancelled", "pending", "paid", "balance", "extra", "refunded", "gift", "payment", "unknown_kind"];
  for (const lang of ["es", "en"]) {
    for (const kind of kinds) {
      for (const payment_status of ["awaiting_payment", "paid"]) {
        const text = buildWhatsAppNoticeText({ ...base, kind, payment_status, terms_json: JSON.stringify({ language: lang }) }, STREET);
        assert.equal(mentionsMerktop(text), false, kind + "/" + lang + " mentions Merktop: " + text);
        if (payment_status !== "paid" && !["balance", "extra"].includes(kind)) {
          assert.equal(text.includes("950 SW 57th"), false, kind + " leaked the street before payment");
        }
      }
    }
  }
  const paid = buildWhatsAppNoticeText({ ...base, kind: "paid", payment_status: "paid", terms_json: JSON.stringify({ language: "es" }) }, STREET);
  assert.match(paid, /^\*Cita confirmada · María Hesed\*/);
  assert.match(paid, /Recibimos tu pago y tu cita quedó confirmada/);
  assert.match(paid, /\*Fecha y hora:\* 26 de diciembre de 2026 · 09:00 \(Miami\)/);
  assert.equal(paid.includes("Horario solicitado"), false);
  assert.match(paid, /\*Masaje con Aromaterapia · 60 min:\* US\$89\.25/);
  assert.match(paid, /\*Referencia:\* 4BD039DD/);
  assert.equal(paid.includes("Dirección del estudio:* 950 SW 57th Ave, West Miami, FL 33144"), true);
  assert.equal(/apt/i.test(paid), false);

  // The screenshot case: a "payment" kind notice after deposit.paid.
  const payment = buildWhatsAppNoticeText({ ...base, kind: "payment", payment_status: "paid" }, STREET);
  assert.match(payment, /Cita confirmada/);
  assert.match(payment, /Fecha y hora:/);
  assert.equal(payment.includes(STREET), true);

  // Unpaid request keeps the public area only.
  const request = buildWhatsAppNoticeText({ ...base, kind: "request", payment_status: "awaiting_payment" }, STREET);
  assert.equal(request.includes("West Miami, FL 33144"), true);
  assert.equal(request.includes("950 SW 57th"), false);

  // Apartment numbers are never shown.
  assert.equal(cleanStudioAddress("950 SW 57th Ave, Apt 615, West Miami, FL 33144"), "950 SW 57th Ave, West Miami, FL 33144");
  const paidApt = buildWhatsAppNoticeText({ ...base, kind: "paid", payment_status: "paid" }, "950 SW 57th Ave Apt 615, West Miami, FL 33144");
  assert.equal(/615/.test(paidApt), false);
  assert.equal(paidApt.includes("950 SW 57th Ave, West Miami, FL 33144"), true);
});

test("client emails never mention Merktop; paid emails include the full studio address only after payment", () => {
  const base = {
    booking_id: "4bd039dd-63b2-41c0-a740-a60856e95efb",
    customer_email: "clienta@example.com",
    requested_date: "2026-12-26",
    requested_time: "09:00",
    items_json: JSON.stringify([{ name: { es: "Masaje con Aromaterapia", en: "Aromatherapy Massage" }, optionName: { es: "60 min", en: "60 min" }, price: 89.25 }]),
    service_name: "Masaje con Aromaterapia",
    option_name: "60 min",
    amount_cents: 4000,
  };
  const env = { BOOKING_MAIL_FROM: "María Hesed <reservas@example.com>", BOOKING_STUDIO_EMAIL: "studio@example.com" };
  const kinds = ["request", "confirmed", "declined", "cancelled", "pending", "paid", "balance", "extra", "refunded", "gift", "payment"];
  for (const language of ["es", "en"]) {
    for (const kind of kinds) {
      for (const payment_status of ["awaiting_payment", "paid"]) {
        const mail = bookingMessage({ ...base, audience: "customer", kind, payment_status, terms_json: JSON.stringify({ language }) }, env, STREET);
        for (const part of [mail.subject, mail.text, mail.html]) {
          assert.equal(mentionsMerktop(part), false, kind + "/" + language + " email mentions Merktop");
        }
        if (payment_status !== "paid" && !["balance", "extra"].includes(kind)) {
          assert.equal(mail.text.includes("950 SW 57th"), false, kind + " email leaked street before payment");
          assert.equal(mail.text.includes("West Miami, FL 33144"), true);
        }
      }
    }
  }
  const paid = bookingMessage({ ...base, audience: "customer", kind: "paid", payment_status: "paid", terms_json: "{}" }, env, STREET);
  assert.match(paid.subject, /^Cita confirmada/);
  assert.match(paid.text, /Recibimos tu pago y tu cita quedó confirmada/);
  assert.match(paid.text, /Fecha y hora — /);
  assert.equal(paid.text.includes("Dirección del estudio: 950 SW 57th Ave, West Miami, FL 33144"), true);
  assert.equal(paid.html.includes("950 SW 57th Ave, West Miami, FL 33144"), true);

  for (const kind of ["paid", "refunded", "balance", "extra", "payment", "wa_booking", "wa_lead", "rescheduled"]) {
    const studio = bookingMessage({ ...base, audience: "studio", kind, payment_status: "paid", terms_json: "{}" }, env, STREET);
    for (const part of [studio.subject, studio.text, studio.html]) {
      assert.equal(mentionsMerktop(part), false, "studio " + kind + " email mentions Merktop");
    }
  }
});

test("studio-only WhatsApp alerts (wa_booking etc.) are never delivered to the client", async () => {
  assert.equal(isStudioOnlyNotice("wa_booking"), true);
  assert.equal(isStudioOnlyNotice("rescheduled"), true);
  assert.equal(isStudioOnlyNotice("paid"), false);
  const restore = mockMerktop();
  try {
    const h = harness();
    const bookingId = await bookFacialViaTaps(h);
    assert.ok(bookingId);
    // Simulate the race where the studio alert is flushed before it is removed.
    await h.db.prepare("INSERT OR IGNORE INTO booking_notices(event_key, booking_id, kind) VALUES (?, ?, 'wa_booking')")
      .bind("maria/booking/race/" + bookingId, bookingId).run();
    const queued = await h.db.prepare("SELECT COUNT(*) AS n FROM wa_outbox WHERE booking_id = ? AND kind = 'wa_booking'").bind(bookingId).first();
    assert.equal(queued.n, 1);
    const clientBefore = h.calls.length;
    await flushWhatsAppOutbox(h.env, bookingId, async (url, init) => {
      const body = JSON.parse(init.body);
      h.calls.push({ url, body });
      return Response.json({ messages: [{ id: "wamid.out.x" }] });
    });
    const delivered = h.calls.slice(clientBefore).map((c) => c.body?.text?.body || "").filter(Boolean);
    for (const text of delivered) {
      assert.equal(/Pago recibido|Horario solicitado/.test(text), false, "studio alert leaked to client: " + text);
    }
    const left = await h.db.prepare("SELECT COUNT(*) AS n FROM wa_outbox WHERE booking_id = ? AND kind = 'wa_booking'").bind(bookingId).first();
    assert.equal(left.n, 0);
  } finally {
    restore();
  }
});

test("website booking, gift card and footer copy never mention Merktop", () => {
  const strings = [];
  const walk = (v) => { if (typeof v === "string") strings.push(v); else if (v && typeof v === "object") Object.values(v).forEach(walk); };
  walk(bookingTranslations);
  walk(SITE_EN);
  for (const s of strings) assert.equal(mentionsMerktop(s), false, "translation mentions Merktop: " + s);
  for (const file of ["index.html", "reservar.html", "resena.html", "scripts/category-search-page.mjs"]) {
    const html = readFileSync(new URL("../" + file, import.meta.url), "utf8");
    const visible = html.replace(/href="[^"]*"/g, "").replace(/<!--[\s\S]*?-->/g, "");
    assert.equal(/merktop/i.test(visible), false, file + " shows Merktop");
  }
});

test("side questions interrupt the name prompt and retain the quoted treatment without booking", async () => {
  const h = harness({ profileName: null });
  await h.text("Hola");
  assert.match(bodyOf(h.last()), /nombre/);
  await h.text("¿Cuánto cuesta el Facial Deep Clean?");
  assert.match(bodyOf(h.last()), /Facial Deep Clean.*106\.25/);
  assert.equal(h.last().interactive.action.buttons[0].reply.id, "svc:facial-deep-clean");
  await h.text("¿Y la dirección exacta?");
  assert.match(bodyOf(h.last()), /West Miami, FL 33144/);
  assert.doesNotMatch(JSON.stringify(h.last()), /950|57th|merktop|stripe/i);
  await h.text("¿Y el depósito?");
  assert.match(bodyOf(h.last()), /depósito.*Facial Deep Clean.*40/i);
  assert.equal(new Set(h.replies().map(bodyOf)).size, 4);
  const row = h.db.raw.prepare("SELECT * FROM wa_conversations").get();
  assert.equal(row.customer_name, null);
  assert.equal(row.booking_id, null);
  assert.deepEqual(JSON.parse(row.items_json), []);
  await h.text("¿Y para el lunes?");
  assert.ok(rowsOf(h.last()).some(r => r.id.startsWith("time:")));
  assert.equal(h.db.raw.prepare("SELECT preferred_date FROM wa_conversations").get().preferred_date, "2026-12-28");
});

test("a new service overrides the selected one for a quote, without replacing the cart", async () => {
  const h = harness();
  await h.tap("svc:facial-deep-clean");
  await h.text("¿Precio del diseño de cejas?");
  assert.match(bodyOf(h.last()), /29\.75/);
  await h.text("¿Cuánto tengo que pagar de anticipo?");
  assert.match(bodyOf(h.last()), /Diseño de Cejas.*29\.75/);
  assert.match(h.db.raw.prepare("SELECT items_json FROM wa_conversations").get().items_json, /facial-deep-clean/);
  await h.text("¿Qué pasa con el reembolso?");
  assert.match(bodyOf(h.last()), /24 horas siguientes al pago/);
});

test("free text reaches the model during guided steps, and repeated questions are retried", async () => {
  const h = harness();
  await h.tap("cat:faciales");
  const calls = [];
  const replies = ["¿Qué tratamiento te interesa?", "Claro. ¿Qué tratamiento te interesa?", "María puede orientarte sobre tu piel sensible."];
  h.env.AI = { run: async (_, { messages }) => {
    calls.push(structuredClone(messages));
    return { reply: replies.shift(), action: "none" };
  } };
  await h.text("Necesito orientación");
  await h.text("Tengo piel sensible");
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[1].slice(-3).map(m => m.content), ["Necesito orientación", "¿Qué tratamiento te interesa?", "Tengo piel sensible"]);
  assert.match(bodyOf(h.last()), /piel sensible/);
});

test("unpaid replies redact the configured street and reject processor mentions", async () => {
  const h = harness();
  const replies = ["Usa Stripe o Merktop", "Nos vemos en " + STREET];
  h.env.AI = { run: async () => ({ reply: replies.shift() }) };
  await h.text("¿Qué debo saber antes de ir?");
  assert.match(bodyOf(h.last()), /West Miami, FL 33144/);
  assert.doesNotMatch(JSON.stringify(h.last()), /950|57th|merktop|stripe/i);
});

test("service inquiries and comparisons answer from the catalog without starting checkout", async () => {
  const h = harness();
  await h.text("¿Ofrecen Lash Lifting?");
  assert.match(bodyOf(h.last()), /Sí, ofrecemos Lash Lifting.*51/);
  await h.text("¿Qué precio tiene el masaje relajante?");
  assert.match(bodyOf(h.last()), /60 min US\$80\.75.*90 min US\$114\.75/);
  assert.equal(rowsOf(h.last()).length, 2);
  await h.text("¿Y el de 90 minutos?");
  assert.match(bodyOf(h.last()), /90 min.*114\.75/);
  assert.equal(h.last().interactive.action.buttons[0].reply.id, "svc:masaje-relajante-sueco:90-min");
  assert.equal(h.db.raw.prepare("SELECT booking_id FROM wa_conversations").get().booking_id, null);
});

test("checking a specific opening offers a real slot without reserving it", async () => {
  const h = harness();
  await h.text("¿Tienen Facial Deep Clean disponible el lunes a las 10?");
  assert.match(bodyOf(h.last()), /disponibilidad.*10:00 AM/);
  assert.equal(h.last().interactive.action.buttons[0].reply.id, "slot:2026-12-28:10:00");
  assert.equal(h.db.raw.prepare("SELECT booking_id FROM wa_conversations").get().booking_id, null);
});

test("unsupported model prices and times never reach the customer", async () => {
  const h = harness();
  const replies = ["Son US$999.", "Hay un espacio a las 23:00."];
  h.env.AI = { run: async () => ({ reply: replies.shift() }) };
  await h.text("¿Me puedes orientar?");
  assert.doesNotMatch(bodyOf(h.last()), /999|23:00/);
  assert.match(bodyOf(h.last()), /detalle/);
});

test("an unpaid booking keeps the address private and only offers payment for the deposit question", async () => {
  const restore = mockMerktop();
  try {
    const h = harness();
    assert.ok(await bookFacialViaTaps(h));
    await h.text("¿Me das la dirección?");
    assert.equal(h.last().type, "text");
    assert.match(bodyOf(h.last()), /West Miami, FL 33144/);
    assert.doesNotMatch(JSON.stringify(h.last()), /950|57th|stripe|merktop/i);
    await h.text("¿Cuánto es el depósito?");
    assert.match(bodyOf(h.last()), /US\$40/);
    assert.equal(h.last().interactive.action.buttons[0].reply.id, "pay:resend");
  } finally {
    restore();
  }
});

test("location requires verified payment for this phone, supports secrets and never enters model history", async () => {
  const restore = mockMerktop();
  try {
    const h = harness();
    const id = await bookFacialViaTaps(h);
    h.env.STUDIO_STREET_ADDRESS = { get: async () => STREET.replace("Ave,", "Ave, Apt 615,") };
    await h.text("Ya pagué, ¿dónde están?");
    assert.doesNotMatch(bodyOf(h.last()), /950|57th|615/);
    h.db.raw.prepare("UPDATE booking_requests SET payment_status = 'paid' WHERE id = ?").run(id);
    await h.text("¿Y la dirección?");
    assert.ok(bodyOf(h.last()).includes(STREET));
    assert.doesNotMatch(bodyOf(h.last()), /615/);
    await h.text("Where are you located?");
    assert.ok(bodyOf(h.last()).includes(STREET));
    assert.doesNotMatch(h.db.raw.prepare("SELECT history_json FROM wa_conversations").get().history_json, /950|57th|sig=/);
    delete h.env.STUDIO_STREET_ADDRESS;
    await h.text("Address?");
    assert.match(bodyOf(h.last()), /West Miami, FL 33144/);
    h.env.STUDIO_STREET_ADDRESS = STREET;
    h.db.raw.prepare("UPDATE booking_requests SET customer_phone = '17865559876' WHERE id = ?").run(id);
    await h.text("Address?");
    assert.doesNotMatch(bodyOf(h.last()), /950|57th/);
  } finally {
    restore();
  }
});

test("a paid appointment from the website is recognized for address questions only for its owner", async () => {
  const h = harness();
  await seedPaidBooking(h.db, { id: crypto.randomUUID(), date: "2026-12-29", time: "10:00" });
  await h.text("Where is the studio?");
  assert.ok(bodyOf(h.last()).includes(STREET));
});

test("rejected payment buttons keep checkout private and ordinary CTAs retain their links", async () => {
  const { sendWhatsAppPayload } = await import("../src/whatsapp-interactive.js");
  const fallback = async payload => {
    const sent = [];
    const result = await sendWhatsAppPayload({ WHATSAPP_ACCESS_TOKEN: "fake" }, payload, async (_, init) => {
      sent.push(JSON.parse(init.body));
      return Response.json({}, { status: sent.length === 1 ? 400 : 200 });
    });
    assert.ok(result.ok);
    assert.equal(sent.length, 2);
    return sent[1].text.body;
  };
  const pay = paymentPayload("17865550123", { lang: "en", name: "Laura", serviceLabel: "Facial",
    date: "2026-12-28", time: "10:00", depositCents: 4000, totalCents: 10625, tier: 15, url: "https://example.org/opaque?sig=private" });
  pay.interactive.body.text = "Confirm your appointment.";
  assert.match(await fallback(pay), /Reply “pay”/);
  assert.doesNotMatch(await fallback(pay), /https|private/);
  const review = "https://example.org/review?sig=public";
  const cta = url => ctaUrlMessage("17865550123", { body: "Thank you for your deposit.", displayText: "Review", url });
  assert.ok((await fallback(cta(review))).includes(review));
  assert.doesNotMatch(await fallback(cta("https://payments.merktop.com/pay/d/test?sig=private")), /https|private|merktop/i);
});

test("hours use the configured schedule and a refund question does not start cancellation", async () => {
  const h = harness();
  h.db.raw.prepare("UPDATE studio_settings SET value = ? WHERE name = 'booking_schedule'")
    .run(JSON.stringify({ days: { 2: { open: "11:30", close: "16:00" } } }));
  await h.text("What are your hours?");
  const first = bodyOf(h.last());
  assert.match(first, /Tue.*11:30 AM.*4:00 PM/);
  await h.text("What are your hours?");
  assert.notEqual(bodyOf(h.last()), first);
  await h.text("Can I get a refund if I cancel within 24 hours?");
  assert.match(bodyOf(h.last()), /24 hours of payment/);
  assert.equal(h.last().type, "text");
  await h.text("¿Es reembolsable el depósito?");
  assert.match(bodyOf(h.last()), /24 horas siguientes al pago/);
});

test("a quoted duration survives side questions and determines which slots fit", async () => {
  const h = harness();
  await h.text("Precio del masaje relajante");
  await h.text("¿Y de 90 minutos?");
  await h.text("¿Y el depósito?");
  assert.match(bodyOf(h.last()), /90 min.*40/);
  await h.text("¿Y el lunes?");
  assert.ok(rowsOf(h.last()).some(row => row.id === "time:17:00"));
  assert.ok(!rowsOf(h.last()).some(row => row.id === "time:18:00"));
});

test("repeated guided prompts keep their choices and change the wording", async () => {
  const h = harness();
  for (const prompt of ["¿Hay disponibilidad?", "¿Precio del masaje relajante?", "¿Tienen masajes?"]) {
    await h.text(prompt);
    const first = h.last();
    assert.ok(rowsOf(first).length);
    await h.text(prompt);
    assert.notEqual(bodyOf(h.last()), bodyOf(first));
    assert.deepEqual(rowsOf(h.last()), rowsOf(first));
  }
});

test("checking another day while awaiting payment preserves the pending appointment", async () => {
  const restore = mockMerktop();
  try {
    const h = harness();
    await bookFacialViaTaps(h);
    const pending = () => h.db.raw.prepare("SELECT booking_id, preferred_date, preferred_time, payment_url, state FROM wa_conversations").get();
    const before = pending();
    await h.text("¿Hay disponibilidad el lunes?");
    assert.match(bodyOf(h.last()), /Horarios disponibles/);
    assert.deepEqual(pending(), before);
    await h.text("pagar");
    assert.equal(h.last().interactive.type, "cta_url");
    assert.equal(pending().booking_id, before.booking_id);
  } finally {
    restore();
  }
});

test("unpaid model replies redact the entire street across direction and avenue spellings", async () => {
  assert.equal(sanitizeUnpaidReply("Nos vemos en 950 Suroeste Avenida 57", STREET, false), "West Miami, FL 33144");
  for (const street of ["950 S.W. 57th Avenue", "950 S.W. 57th Ave", "950 Southwest 57th Ave", "950 SW 57th Avenue",
    "950 S. W. 57th Ave, Apt 615, West Miami, FL 33144"]) {
    const h = harness();
    await h.text("Hola");
    h.env.AI = { run: async () => ({ reply: "Nos vemos en " + street }) };
    await h.text("¿Qué debo saber antes de ir?");
    assert.equal(bodyOf(h.last()), "Nos vemos en West Miami, FL 33144", street);
    assert.doesNotMatch(h.db.raw.prepare("SELECT history_json FROM wa_conversations").get().history_json, /950|57th|615/);
  }
});

test("deposit buttons require the pending service and option even after browsing", async () => {
  const restore = mockMerktop();
  try {
    const h = harness();
    const id = await bookFacialViaTaps(h);
    await h.text("¿Cuánto es el depósito para depilación de axilas?");
    assert.match(bodyOf(h.last()), /US\$21\.25/);
    assert.equal(h.last().type, "text");
    await h.text("¿Y el depósito para Facial Deep Clean?");
    assert.equal(h.last().interactive.action.buttons[0].reply.id, "pay:resend");

    h.db.raw.prepare("UPDATE booking_requests SET service_id = ?, option_id = ? WHERE id = ?")
      .run("masaje-relajante-sueco", "60-min", id);
    await h.tap("svc:masaje-relajante-sueco:90-min");
    await h.text("¿Y el depósito?");
    assert.match(bodyOf(h.last()), /90 min/);
    assert.equal(h.last().type, "text");
  } finally {
    restore();
  }
});

test("declining a named service and time never starts checkout or accepts terms", async () => {
  const restore = mockMerktop();
  try {
    for (const prompt of ["No quiero Facial Detox el lunes a las 11", "No quiero Facial Deep Clean el lunes a las 11",
      "I don't want Facial Deep Clean on Monday at 11"]) {
      const h = harness();
      await h.text(prompt);
      const row = h.db.raw.prepare("SELECT * FROM wa_conversations").get();
      assert.deepEqual(JSON.parse(row.items_json), []);
      assert.equal(row.terms_accepted, 0);
      assert.equal(row.preferred_date, null);
      assert.equal(row.preferred_time, null);
      assert.equal(row.booking_id, null);
      assert.equal(h.db.raw.prepare("SELECT COUNT(*) AS n FROM booking_requests").get().n, 0);
      assert.doesNotMatch(bodyOf(h.last()), /pago|payment/i);
    }
  } finally {
    restore();
  }
});

test("browsing and rescheduling cannot use each other's slots", async () => {
  const restore = mockMerktop();
  try {
    const h = harness({ profileName: null });
    const id = crypto.randomUUID();
    await seedPaidBooking(h.db, { id, date: "2026-12-29", time: "10:00" });
    await h.text("Quiero reagendar mi cita");
    await h.tap(rowsOf(h.last()).find(r => r.id.startsWith("more:")).id);
    const move = rowsOf(h.last()).find(r => r.id.startsWith("slot:")).id;
    await h.text("¿Cuánto cuesta Facial Detox?");
    await h.tap(h.last().interactive.action.buttons[0].reply.id);
    assert.match(bodyOf(h.last()), /Facial Detox/);
    assert.equal(h.db.raw.prepare("SELECT state FROM wa_conversations").get().state, "flow_slots");
    const browse = rowsOf(h.last()).find(r => r.id.startsWith("slot:")).id;
    await h.tap(move);
    assert.match(bodyOf(h.last()), /lista de horarios más reciente/);
    // A new booking without a profile name should ask for details before checkout.
    h.db.raw.exec("UPDATE wa_conversations SET customer_name = NULL");
    await h.tap(browse);
    assert.match(bodyOf(h.last()), /nombre/);
    await h.text("Quiero reagendar mi cita");
    await h.tap(browse);
    const row = h.db.raw.prepare("SELECT * FROM booking_requests WHERE id = ?").get(id);
    assert.equal(row.requested_date, "2026-12-29");
    assert.equal(row.requested_time, "10:00");
    assert.equal(row.rescheduled_at, null);
  } finally {
    restore();
  }
});

test("checking another treatment preserves the selected cart and time until a service tap", async () => {
  const h = harness({ profileName: null });
  await h.tap("svc:facial-deep-clean");
  await h.tap(rowsOf(h.last()).find(r => r.id.startsWith("slot:")).id);
  const cart = () => h.db.raw.prepare("SELECT items_json, preferred_date, preferred_time, state, terms_accepted FROM wa_conversations").get();
  const before = cart();
  assert.ok(before.preferred_date && before.preferred_time);
  await h.text("¿Hay disponibilidad para Facial Detox el lunes a las 11?");
  assert.match(bodyOf(h.last()), /Facial Detox.*11:00 AM/);
  assert.deepEqual(cart(), before);
  const button = h.last().interactive.action.buttons[0].reply;
  assert.equal(button.id, "svc:facial-detox");
  await h.tap(button.id);
  assert.match(cart().items_json, /facial-detox/);
  assert.equal(cart().preferred_time, null);
});

test("price and deposit objections advance the discount ladder and stop at 30%", async () => {
  for (const prompt of ["El precio es muy caro", "El depósito es muy caro"]) {
    const h = harness();
    for (const tier of [20, 25, 30, 30]) {
      await h.text(prompt);
      assert.equal(h.db.raw.prepare("SELECT discount_tier FROM wa_conversations").get().discount_tier, tier);
    }
  }
});

test("refund questions give policy while explicit cancellations still require confirmation", async () => {
  const h = harness();
  const id = crypto.randomUUID();
  await seedPaidBooking(h.db, { id, date: "2026-12-29", time: "10:00" });
  await h.text("¿Me devuelven el depósito si decido cancelar mi cita?");
  assert.match(bodyOf(h.last()), /24 horas/);
  assert.equal(h.last().type, "text");
  await h.text("Quiero cancelar mi cita y solicitar un reembolso");
  assert.equal(h.last().interactive.action.buttons[0].reply.id, "rem:cancelok:" + id);
  assert.equal(h.db.raw.prepare("SELECT status FROM booking_requests WHERE id = ?").get(id).status, "confirmed");
});

test("where to view appointments shows appointment management, never the studio address", async () => {
  const h = harness();
  const id = crypto.randomUUID();
  await seedPaidBooking(h.db, { id, date: "2026-12-29", time: "10:00" });
  for (const prompt of ["¿Dónde veo mis citas?", "Where can I view my appointments?"]) {
    await h.text(prompt);
    assert.doesNotMatch(bodyOf(h.last()), /West Miami|950|57th/);
    assert.ok(h.last().interactive.action.buttons.some(b => b.reply.id === "rem:resched:" + id));
  }
});
