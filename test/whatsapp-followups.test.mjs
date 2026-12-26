import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import {
  abandonedPayload,
  clearTemplateCache,
  handleFollowupInbound,
  isDaytimeMiami,
  postServiceSessionPayload,
  rebookSessionPayload,
  sendDueFollowups,
  templatePayload,
} from "../src/whatsapp-followups.js";
import { processInboundMessage } from "../src/whatsapp-bot.js";
import worker from "../src/worker.js";

const MIGRATIONS = [
  "0001_booking_requests.sql", "0002_merktop_deposits.sql", "0003_multi_service_reviews.sql",
  "0004_google_review_link.sql", "0005_booking_terms.sql", "0006_loyalty.sql",
  "0007_loyalty_followups.sql", "0008_booking_mail.sql", "0009_whatsapp_ai_booking.sql",
  "0010_whatsapp_reminders.sql", "0011_negotiation_20_and_maria_notify.sql", "0012_whatsapp_followups.sql",
];

function createD1(migrations = MIGRATIONS) {
  const sql = new DatabaseSync(":memory:");
  for (const name of migrations) sql.exec(readFileSync(new URL("../migrations/" + name, import.meta.url), "utf8"));
  const wrap = (stmt, params = []) => ({
    bind: (...args) => wrap(stmt, args),
    first: async () => stmt.get(...params) ?? null,
    all: async () => ({ results: stmt.all(...params) }),
    run: async () => ({ meta: { changes: Number(stmt.run(...params).changes ?? 0) } }),
  });
  return { raw: sql, prepare: (q) => wrap(sql.prepare(q)) };
}

// Friday 2026-12-25 14:00 Miami (EST, UTC-5)
const NOON = new Date("2026-12-25T19:00:00Z");
const unix = (d) => Math.floor(d.getTime() / 1000);

function mockGraph({ templates = [], failSend = false } = {}) {
  const sent = [];
  const calls = [];
  const fn = async (url, init = {}) => {
    const u = String(url);
    calls.push(u);
    if (u.includes("/message_templates")) {
      const name = new URL(u).searchParams.get("name");
      return Response.json({ data: templates.filter((t) => !name || t.name === name) });
    }
    if (u.includes("/messages")) {
      const body = JSON.parse(init.body);
      if (failSend) return Response.json({ error: { code: 2, message: "temporary" } }, { status: 500 });
      sent.push(body);
      return Response.json({ messages: [{ id: "wamid." + sent.length }] });
    }
    return Response.json({});
  };
  return { fn, sent, calls };
}

function env(db) {
  return {
    BOOKINGS_DB: db,
    WHATSAPP_ACCESS_TOKEN: "test-token",
    WHATSAPP_PHONE_NUMBER_ID: "1533339776526149",
    WHATSAPP_WABA_ID: "1492086286461457",
  };
}

function addConv(db, { phone, name = "Ana Pérez", state = "flow_slots", lastInbound, bookingId = null, paymentUrl = null, items = "[]", date = null, time = null, lang = "es", history = "[]" }) {
  db.raw.prepare(
    `INSERT INTO wa_conversations(phone, customer_name, language, state, items_json, preferred_date, preferred_time, booking_id, payment_url, history_json, last_inbound_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(phone, name, lang, state, items, date, time, bookingId, paymentUrl, history, unix(lastInbound));
}

let seq = 0;
function addBooking(db, { phone, date, time = "10:00", paid = true, status = "pending", service = "Limpieza Facial Profunda", items = null, cancelled = null }) {
  const id = "00000000-0000-4000-8000-" + String(++seq).padStart(12, "0");
  db.raw.prepare(
    `INSERT INTO booking_requests(id, service_id, service_name, requested_date, requested_time, customer_name, customer_phone, status, payment_status, items_json, cancelled_at)
     VALUES (?, 'facial-deep-clean', ?, ?, ?, 'Ana Pérez', ?, ?, ?, ?, ?)`,
  ).run(id, service, date, time, phone, status, paid ? "paid" : "awaiting_payment", items ?? JSON.stringify([{ serviceId: "facial-deep-clean", name: { es: service, en: "Deep Facial Cleansing" } }]), cancelled);
  return id;
}

const rows = (db) => db.raw.prepare("SELECT * FROM wa_followups ORDER BY id").all();
const textOf = (p) => p.type === "template" ? JSON.stringify(p.template) : (p.interactive?.body?.text || p.text?.body || "");

test("migration 0012 is expand-only and idempotent", () => {
  const db = createD1();
  db.raw.exec(readFileSync(new URL("../migrations/0012_whatsapp_followups.sql", import.meta.url), "utf8"));
  const names = db.raw.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
  assert.ok(names.includes("wa_followups") && names.includes("wa_opt_outs"));
});

test("daytime window is 09:00 to 21:00 Miami time", () => {
  assert.equal(isDaytimeMiami(new Date("2026-12-25T14:00:00Z")), true); // 09:00
  assert.equal(isDaytimeMiami(new Date("2026-12-25T13:59:00Z")), false); // 08:59
  assert.equal(isDaytimeMiami(new Date("2026-12-26T01:59:00Z")), true); // 20:59
  assert.equal(isDaytimeMiami(new Date("2026-12-26T02:00:00Z")), false); // 21:00
});

test("abandoned booking: follow-up 2h after last message with continue button, sent once", async () => {
  const db = createD1();
  addConv(db, { phone: "17865550101", lastInbound: new Date(NOON.getTime() - 3 * 3600e3) });
  addConv(db, { phone: "17865550102", lastInbound: new Date(NOON.getTime() - 1 * 3600e3) }); // too soon
  const g = mockGraph();
  const r1 = await sendDueFollowups(env(db), { now: NOON, send: g.fn });
  assert.equal(r1.abandoned, 1);
  assert.equal(g.sent.length, 1);
  assert.equal(g.sent[0].to, "17865550101");
  assert.equal(g.sent[0].type, "interactive");
  const ids = g.sent[0].interactive.action.buttons.map((b) => b.reply.id);
  assert.ok(ids.includes("fu:continue"));
  assert.match(textOf(g.sent[0]), /María Hesed/);
  const r2 = await sendDueFollowups(env(db), { now: new Date(NOON.getTime() + 600e3), send: g.fn });
  assert.equal(r2.abandoned, 0);
  assert.equal(g.sent.length, 1);
  assert.equal(rows(db).filter((r) => r.kind === "abandoned" && r.status === "sent").length, 1);
});

test("abandoned booking: pending deposit gets 'Completar reserva' and paid leads are not contacted", async () => {
  const db = createD1();
  const unpaid = addBooking(db, { phone: "17865550103", date: "2026-12-30", paid: false });
  addConv(db, { phone: "17865550103", state: "awaiting_payment", bookingId: unpaid, paymentUrl: "https://example.com/pay", lastInbound: new Date(NOON.getTime() - 3 * 3600e3) });
  const paid = addBooking(db, { phone: "17865550104", date: "2026-12-30", paid: true });
  addConv(db, { phone: "17865550104", state: "awaiting_payment", bookingId: paid, paymentUrl: "https://example.com/pay", lastInbound: new Date(NOON.getTime() - 3 * 3600e3) });
  const g = mockGraph();
  await sendDueFollowups(env(db), { now: NOON, send: g.fn });
  assert.equal(g.sent.length, 1);
  assert.equal(g.sent[0].to, "17865550103");
  assert.equal(g.sent[0].interactive.action.buttons[0].reply.id, "pay:resend");
});

test("abandoned booking: never outside the 24h window, quiet hours delay it, new episode can be followed again", async () => {
  const db = createD1();
  addConv(db, { phone: "17865550105", lastInbound: new Date(NOON.getTime() - 25 * 3600e3) });
  const g = mockGraph();
  await sendDueFollowups(env(db), { now: NOON, send: g.fn });
  assert.equal(g.sent.length, 0);

  const db2 = createD1();
  // Last message 23:30 Miami previous night; at 02:00 Miami it is quiet, at 09:00 it is sent (9.5h later, still < 24h).
  addConv(db2, { phone: "17865550106", lastInbound: new Date("2026-12-25T04:30:00Z") });
  const g2 = mockGraph();
  const quiet = await sendDueFollowups(env(db2), { now: new Date("2026-12-25T07:00:00Z"), send: g2.fn });
  assert.equal(quiet.quiet, true);
  assert.equal(g2.sent.length, 0);
  await sendDueFollowups(env(db2), { now: new Date("2026-12-25T14:00:00Z"), send: g2.fn });
  assert.equal(g2.sent.length, 1);
  // Client writes again and abandons again: a new episode gets one more follow-up.
  db2.raw.prepare("UPDATE wa_conversations SET last_inbound_at = ? WHERE phone = ?").run(unix(new Date("2026-12-25T16:00:00Z")), "17865550106");
  await sendDueFollowups(env(db2), { now: new Date("2026-12-25T19:00:00Z"), send: g2.fn });
  assert.equal(g2.sent.length, 2);
});

test("abandoned booking: clients who declined or opted out are not contacted", async () => {
  const db = createD1();
  addConv(db, { phone: "17865550107", lastInbound: new Date(NOON.getTime() - 3 * 3600e3), history: JSON.stringify([{ role: "user", content: "No gracias" }]) });
  addConv(db, { phone: "17865550108", lastInbound: new Date(NOON.getTime() - 3 * 3600e3) });
  db.raw.prepare("INSERT INTO wa_opt_outs(phone) VALUES ('17865550108')").run();
  const g = mockGraph();
  await sendDueFollowups(env(db), { now: NOON, send: g.fn });
  assert.equal(g.sent.length, 0);
});

test("post-service: 3h after appointment end, inside 24h window uses interactive review CTA, once per booking", async () => {
  const db = createD1();
  // Appointment 09:00 Miami, 60 min, ends 10:00; at 14:00 it is 4h after end.
  const id = addBooking(db, { phone: "7865550110", date: "2026-12-25", time: "09:00" });
  addConv(db, { phone: "17865550110", lastInbound: new Date(NOON.getTime() - 5 * 3600e3), state: "booked" });
  // Too early: ends 12:00, only 2h ago.
  addBooking(db, { phone: "7865550111", date: "2026-12-25", time: "11:00" });
  const g = mockGraph();
  const r = await sendDueFollowups(env(db), { now: NOON, send: g.fn });
  assert.equal(r.post_service, 1);
  assert.equal(g.sent.length, 1);
  assert.equal(g.sent[0].to, "17865550110");
  assert.equal(g.sent[0].interactive.type, "cta_url");
  assert.equal(g.sent[0].interactive.action.parameters.url, "https://mariahesed.com/resena");
  assert.match(textOf(g.sent[0]), /limpieza facial profunda/);
  assert.match(textOf(g.sent[0]), /experiencia/);
  await sendDueFollowups(env(db), { now: new Date(NOON.getTime() + 3600e3), send: g.fn });
  assert.equal(g.sent.length, 1);
  const log = rows(db).find((x) => x.booking_id === id);
  assert.equal(log.status, "sent");
  assert.equal(log.channel, "session");
});

test("post-service: outside 24h window waits for an approved utility template, then sends it", async () => {
  clearTemplateCache();
  const db = createD1();
  addBooking(db, { phone: "7865550112", date: "2026-12-25", time: "09:00" });
  const none = mockGraph({ templates: [] });
  const r = await sendDueFollowups(env(db), { now: NOON, send: none.fn });
  assert.equal(none.sent.length, 0);
  assert.equal(r.waiting, 1);
  assert.equal(rows(db).length, 0);

  clearTemplateCache();
  const marketing = mockGraph({ templates: [{ name: "hesed_post_service_followup", language: "es", status: "APPROVED", category: "MARKETING" }] });
  await sendDueFollowups(env(db), { now: NOON, send: marketing.fn });
  assert.equal(marketing.sent.length, 0);

  clearTemplateCache();
  const ok = mockGraph({ templates: [{ name: "hesed_post_service_followup", language: "es", status: "APPROVED", category: "UTILITY" }] });
  await sendDueFollowups(env(db), { now: NOON, send: ok.fn });
  assert.equal(ok.sent.length, 1);
  assert.equal(ok.sent[0].type, "template");
  assert.equal(ok.sent[0].template.name, "hesed_post_service_followup");
  assert.equal(ok.sent[0].template.language.code, "es");
  assert.equal(rows(db)[0].channel, "template");
});

test("post-service: cancelled, unpaid, reviewed and old appointments are skipped", async () => {
  const db = createD1();
  addBooking(db, { phone: "7865550113", date: "2026-12-25", time: "09:00", status: "cancelled" });
  addBooking(db, { phone: "7865550114", date: "2026-12-25", time: "09:00", paid: false });
  const reviewed = addBooking(db, { phone: "7865550115", date: "2026-12-25", time: "09:00" });
  db.raw.prepare("INSERT INTO customer_reviews(id, booking_id, display_name, rating, comment) VALUES ('r1', ?, 'Ana', 5, 'Excelente')").run(reviewed);
  addBooking(db, { phone: "7865550116", date: "2026-12-20", time: "09:00" }); // more than 72h ago
  const g = mockGraph();
  await sendDueFollowups(env(db), { now: NOON, send: g.fn });
  assert.equal(g.sent.length, 0);
});

test("30-day re-booking: names the service, uses template outside 24h, once per booking, skipped if rebooked", async () => {
  clearTemplateCache();
  const db = createD1();
  // 2026-11-25 10:00 + 60 min -> end; 30 days later is 2026-12-25.
  const id = addBooking(db, { phone: "7865550120", date: "2026-11-25", time: "10:00", service: "Maderoterapia Corporal" });
  addBooking(db, { phone: "7865550121", date: "2026-11-25", time: "10:00" });
  addBooking(db, { phone: "7865550121", date: "2026-12-20", time: "10:00" }); // already came back
  const g = mockGraph({ templates: [{ name: "hesed_rebooking_30d", language: "es", status: "APPROVED", category: "UTILITY" }] });
  const r = await sendDueFollowups(env(db), { now: NOON, send: g.fn });
  assert.equal(r.rebook_30d, 1);
  assert.equal(g.sent.length, 1);
  assert.equal(g.sent[0].to, "17865550120");
  assert.equal(g.sent[0].template.name, "hesed_rebooking_30d");
  assert.equal(g.sent[0].template.components[0].parameters[0].text, "maderoterapia corporal");
  await sendDueFollowups(env(db), { now: new Date(NOON.getTime() + 86400e3), send: g.fn });
  assert.equal(g.sent.length, 1);
  assert.equal(rows(db).find((x) => x.booking_id === id).kind, "rebook_30d");
});

test("30-day re-booking inside 24h window uses interactive buttons", async () => {
  const db = createD1();
  addBooking(db, { phone: "7865550122", date: "2026-11-25", time: "10:00", service: "Drenaje Linfático Manual" });
  addConv(db, { phone: "17865550122", lastInbound: new Date(NOON.getTime() - 2 * 3600e3), state: "booked" });
  const g = mockGraph();
  await sendDueFollowups(env(db), { now: NOON, send: g.fn });
  const rebook = g.sent.find((p) => /mes/.test(textOf(p)));
  assert.ok(rebook);
  assert.equal(rebook.type, "interactive");
  assert.match(textOf(rebook), /drenaje linfático manual/);
  assert.equal(rebook.interactive.action.buttons[0].reply.id, "fu:continue");
});

test("failed sends are retried later without duplicates", async () => {
  const db = createD1();
  addConv(db, { phone: "17865550130", lastInbound: new Date(NOON.getTime() - 3 * 3600e3) });
  const bad = mockGraph({ failSend: true });
  await sendDueFollowups(env(db), { now: NOON, send: bad.fn });
  assert.equal(rows(db)[0].status, "pending");
  const g = mockGraph();
  await sendDueFollowups(env(db), { now: new Date(NOON.getTime() + 5 * 60e3), send: g.fn });
  assert.equal(g.sent.length, 0); // backoff not elapsed
  await sendDueFollowups(env(db), { now: new Date(NOON.getTime() + 60 * 60e3), send: g.fn });
  assert.equal(g.sent.length, 1);
  await sendDueFollowups(env(db), { now: new Date(NOON.getTime() + 120 * 60e3), send: g.fn });
  assert.equal(g.sent.length, 1);
});

test("cron is safe before migration 0012 is applied", async () => {
  const db = createD1(MIGRATIONS.slice(0, -1));
  const g = mockGraph();
  const r = await sendDueFollowups(env(db), { now: NOON, send: g.fn });
  assert.equal(r.migration_pending, true);
  assert.equal(g.sent.length, 0);
  assert.equal(typeof worker.scheduled, "function");
});

test("inbound: BAJA opts out, ALTA opts back in, follow-up buttons continue the booking", async () => {
  const db = createD1();
  const e = env(db);
  const g = mockGraph();
  addConv(db, { phone: "17865550140", lastInbound: NOON, state: "flow_slots" });
  await processInboundMessage(e, null, { phone: "17865550140", text: "BAJA" }, { send: g.fn, now: NOON });
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM wa_opt_outs").get().n, 1);
  assert.match(textOf(g.sent.at(-1)), /No recibirás más mensajes de seguimiento/);
  await processInboundMessage(e, null, { phone: "17865550140", text: "ALTA" }, { send: g.fn, now: NOON });
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM wa_opt_outs").get().n, 0);

  await processInboundMessage(e, null, { phone: "17865550140", text: "Continuar reserva", replyId: "fu:continue" }, { send: g.fn, now: NOON });
  assert.equal(g.sent.at(-1).interactive.type, "list");

  await processInboundMessage(e, null, { phone: "17865550140", text: "No más mensajes", replyId: "fu:stop" }, { send: g.fn, now: NOON });
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM wa_opt_outs").get().n, 1);

  // "cancelar" for an appointment is not an opt-out.
  const res = await handleFollowupInbound(e, { conv: {}, phone: "17865550141", text: "quiero cancelar mi cita", replyId: null, lang: "es", isPaid: true });
  assert.equal(res, null);
});

test("zero Merktop leakage in every follow-up message and template", () => {
  const booking = { customer_name: "Ana Pérez", service_name: "Limpieza Facial Profunda", items_json: null };
  const payloads = [
    abandonedPayload("17865550100", { customer_name: "Ana", state: "flow_slots" }, "es"),
    abandonedPayload("17865550100", { customer_name: "Ana", state: "awaiting_payment", booking_id: "x", payment_url: "u" }, "es"),
    abandonedPayload("17865550100", { customer_name: "Ana", state: "flow_slots" }, "en"),
    postServiceSessionPayload("17865550100", booking, "es"),
    postServiceSessionPayload("17865550100", booking, "en"),
    rebookSessionPayload("17865550100", booking, "es"),
    rebookSessionPayload("17865550100", booking, "en"),
    templatePayload("17865550100", "post_service", booking, "es"),
    templatePayload("17865550100", "rebook_30d", booking, "es"),
    templatePayload("17865550100", "rebook_30d", booking, "en"),
  ];
  for (const p of payloads) {
    const s = JSON.stringify(p);
    assert.equal(/merktop/i.test(s), false, s);
    assert.equal(/[-—–]/.test(textOf(p).replace(/https?:\/\/\S+/g, "")), false, "no dashes: " + textOf(p));
    assert.equal(/[!¡]|súper|\banda\b/i.test(textOf(p)), false, "no slang: " + textOf(p));
  }
  const defs = readFileSync(new URL("../scripts/whatsapp-followup-templates.json", import.meta.url), "utf8");
  assert.equal(/merktop/i.test(defs), false);
  const source = readFileSync(new URL("../src/whatsapp-followups.js", import.meta.url), "utf8");
  assert.equal(/merktop/i.test(source), false);
});
