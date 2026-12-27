import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { handleWhatsAppWebhook } from "../src/whatsapp-bot.js";
import { isAllowedMediaUrl, transcribeAudio, VOICE_FALLBACK_TEXT } from "../src/whatsapp-voice.js";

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
    "0012_whatsapp_followups.sql",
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

const phone = "17865550001";
const cdn = "https://lookaside.fbsbx.com/audio?token=sample";
const graph = "https://graph.facebook.com/v22.0/123456";
const mime = "audio/ogg; codecs=opus";
const bytes = new Uint8Array([0, 1, 128, 255]);
const turbo = "@cf/openai/whisper-large-v3-turbo";
const whisper = "@cf/openai/whisper";
const limit = 16 * 1024 * 1024;

function fixture(options = {}) {
  const db = createTestD1();
  const events = [], gets = [], replies = [], calls = [];
  const env = {
    BOOKINGS_DB: db,
    WHATSAPP_APP_SECRET: "secret",
    WHATSAPP_ACCESS_TOKEN: { get: async () => "access" },
    AI: {
      run: async (model, input) => {
        events.push(model);
        calls.push({ model, input });
        return options.run ? options.run(model) : { text: "  quiero  \n reservar  " };
      },
    },
  };
  async function send(url, init) {
    if (init.method === "POST") {
      const payload = JSON.parse(init.body);
      if (payload.typing_indicator) {
        events.push("typing:" + payload.message_id);
        options.onTyping?.(init);
      }
      else {
        events.push("reply");
        replies.push(payload);
      }
      return Response.json({ messages: [{ id: "out" }] });
    }
    gets.push({ url, ...init });
    events.push(url);
    if (url === graph) {
      return options.metadata?.() ?? Response.json({ url: cdn, mime_type: mime, file_size: bytes.length });
    }
    return options.download?.() ?? new Response(bytes, { headers: { "Content-Type": mime } });
  }
  async function deliver(message = {}) {
    const body = JSON.stringify({ entry: [{ changes: [{ field: "messages", value: {
      metadata: { phone_number_id: "1533339776526149" },
      messages: [{ id: "wamid.1", from: phone, type: "audio",
        audio: { id: "123456", mime_type: mime, voice: true }, ...message }],
    } }] }] });
    const request = new Request("https://example.com/webhook", {
      method: "POST", body,
      headers: { "x-hub-signature-256": "sha256=" + await hmacHex(env.WHATSAPP_APP_SECRET, body) },
    });
    const tasks = [];
    const response = await handleWhatsAppWebhook(request, env, { waitUntil: (p) => tasks.push(p) },
      { send, now: new Date("2026-12-26T12:00:00Z") });
    assert.equal(response.status, 200);
    await Promise.all(tasks);
  }
  function history() {
    const row = db.raw.prepare("SELECT history_json FROM wa_conversations WHERE phone = ?").get(phone);
    return JSON.parse(row?.history_json || "[]");
  }
  return { deliver, events, gets, replies, calls, history, env };
}

test("voice note starts typing before authenticated media requests and reaches booking once", async () => {
  const f = fixture();
  await Promise.all([f.deliver(), f.deliver()]);
  assert.deepEqual(f.events.slice(0, 4), ["typing:wamid.1", graph, cdn, turbo]);
  assert.equal(f.gets.length, 2);
  for (const get of f.gets) {
    assert.equal(get.method, "GET");
    assert.equal(get.headers.Authorization, "Bearer access");
    assert.equal(get.headers["User-Agent"], "curl/7.64.1");
    assert.equal(get.redirect, "manual");
    assert.ok(get.signal instanceof AbortSignal);
  }
  assert.deepEqual(f.calls, [{ model: turbo, input: { audio: Buffer.from(bytes).toString("base64") } }]);
  assert.deepEqual(f.history()[0], { role: "user", content: "quiero reservar" });
  assert.equal(f.history().length, 2);
  assert.equal(f.replies.length, 1);
  assert.equal(f.replies[0].to, phone);
  assert.match(f.replies[0].interactive.body.text, /servicio.*horario.*depósito/i);
});

test("ordinary audio uses the byte array model if turbo throws", async () => {
  const f = fixture({ run(model) {
    if (model === turbo) throw new Error("unavailable");
    return { text: "Hola" };
  } });
  f.env.WHATSAPP_ACCESS_TOKEN = "access";
  await f.deliver({ audio: { id: "123456", voice: false } });
  assert.deepEqual(f.calls.map((c) => c.model), [turbo, whisper]);
  assert.deepEqual(f.calls[1].input, { audio: [...bytes] });
  assert.equal(f.history()[0].content, "Hola");
});

test("text still reaches booking without media or speech calls", async () => {
  const f = fixture();
  await f.deliver({ type: "text", audio: undefined, text: { body: " Hola " } });
  assert.equal(f.gets.length, 0);
  assert.equal(f.calls.length, 0);
  assert.equal(f.history()[0].content, "Hola");
  assert.ok(f.replies.length);
});

function assertFallback(f) {
  assert.deepEqual(f.replies.map((p) => [p.to, p.type, p.text?.body]), [[phone, "text", VOICE_FALLBACK_TEXT]]);
  assert.deepEqual(f.history(), [{ role: "user", content: "[audio]" }, { role: "assistant", content: VOICE_FALLBACK_TEXT }]);
}

const failed = () => new Response(null, { status: 500 });
for (const [name, options, expectedGets, expectedCalls = 0] of [
  ["missing ID", { message: { audio: {} } }, 0],
  ["invalid ID", { message: { audio: { id: "123?redirect" } } }, 0],
  ["metadata redirect", { metadata: () => Response.redirect("https://evil.com") }, 1],
  ["metadata error", { metadata: failed }, 1],
  ["metadata size", { metadata: () => Response.json({ url: cdn, file_size: limit + 1 }) }, 1],
  ["download error", { download: failed }, 2],
  ["timeout", { download: () => { throw new DOMException("timeout", "TimeoutError"); } }, 2],
  ["redirect", { download: () => Response.redirect("https://evil.com") }, 2],
  ["HTML despite audio declarations", { download: () => new Response(bytes, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  }) }, 2],
  ["non audio", { download: () => new Response("html") }, 2],
  ["content length", { download: () => new Response(bytes, {
    headers: { "content-type": mime, "content-length": String(limit + 1) },
  }) }, 2],
  ["empty transcript", { run: () => ({ text: " \n " }) }, 2, 1],
  ["both models fail", { run: () => { throw new Error("failure"); } }, 2, 2],
  ["missing AI", { missingAI: true }, 2],
]) {
  test("one clarification for " + name, async () => {
    const f = fixture(options);
    if (options.missingAI) delete f.env.AI;
    await f.deliver(options.message);
    assertFallback(f);
    assert.equal(f.gets.length, expectedGets);
    assert.equal(f.calls.length, expectedCalls);
  });
}

test("oversized stream is cancelled even with understated content length", async () => {
  let cancelled = false;
  const chunk = new Uint8Array(1024 * 1024);
  const f = fixture({ download: () => new Response(new ReadableStream({
    pull(controller) { controller.enqueue(chunk); },
    cancel() { cancelled = true; },
  }), { headers: { "content-type": mime, "content-length": "1" } }) });
  await f.deliver();
  assertFallback(f);
  assert.ok(cancelled);
  assert.equal(f.calls.length, 0);
});

test("only HTTPS CDN subdomains receive the bearer token", async () => {
  for (const url of [cdn, "https://a.fbcdn.net", "https://a.b.whatsapp.net", "https://a.facebook.com:443"]) {
    assert.ok(isAllowedMediaUrl(url));
  }
  for (const url of ["invalid", "http://lookaside.fbsbx.com", "https://example.org",
    "https://lookaside.fbsbx.com.evil.com", "https://evilfbsbx.com", "https://127.0.0.1",
    "https://[::1]", "https://localhost", "https://user:pass@lookaside.fbsbx.com",
    "https://lookaside.fbsbx.com.", "https://lookaside。fbsbx.com", "https://ｌookaside.fbsbx.com",
    "https://café.fbcdn.net", "https://xn--caf-dma.fbcdn.net", "https://%61.facebook.com",
    "https://@lookaside.fbsbx.com", "https://a..facebook.com", "https://a.facebook.com:444",
    "https://lookaside.fbsbx.com:8443", "https://fbsbx.com"]) {
    const f = fixture({ metadata: () => Response.json({ url }) });
    await f.deliver();
    assert.deepEqual(f.gets.map((g) => g.url), [graph], url);
    assertFallback(f);
  }
});

test("multi-chunk base64 matches the original and transcript length is bounded", async () => {
  const data = Uint8Array.from({ length: 200003 }, (_, i) => i % 256);
  let encoded;
  const text = await transcribeAudio({ AI: { run: async (_, input) => {
    encoded = input.audio;
    return { text: "x".repeat(3000) };
  } } }, data);
  assert.equal(encoded, Buffer.from(data).toString("base64"));
  assert.equal(text.length, 2000);
});

test("fallback asks for clarification without a payment brand or dashes", () => {
  assert.match(VOICE_FALLBACK_TEXT, /¿Me repites.*escribes/);
  assert.doesNotMatch(VOICE_FALLBACK_TEXT, /merktop|\p{Dash}/iu);
});

test("missing access token prevents all requests and logs only reason codes", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const f = fixture();
  f.env.WHATSAPP_ACCESS_TOKEN = { get: async () => { throw new Error("secret details"); } };
  await f.deliver();
  assert.deepEqual(f.events, []);
  assert.deepEqual(log.mock.calls.map((call) => JSON.parse(call.arguments[0])), [
    { event: "wa_voice_failed", reason: "missing_token" },
    { event: "wa_voice_failed", reason: "fallback_failed" },
  ]);
});

test("failed AI calls never expose provider error details in logs", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const f = fixture({ run() { throw new Error("sensitive input"); } });
  await f.deliver();
  assertFallback(f);
  assert.deepEqual(log.mock.calls.map((call) => call.arguments), [
    [JSON.stringify({ event: "wa_voice_failed", reason: "transcription_failed" })],
  ]);
});

for (const type of [null, "Application/Octet-Stream; charset=binary"]) {
  const download = () => new Response(bytes, { headers: type ? { "Content-Type": type } : {} });
  test(`download with ${type ?? "missing Content-Type"} accepts either audio declaration`, async () => {
    for (const [graphType, messageType] of [[mime, undefined], ["application/octet-stream", mime]]) {
      const f = fixture({ download, metadata: () => Response.json({ url: cdn, mime_type: graphType }) });
      await f.deliver({ audio: { id: "123456", mime_type: messageType } });
      assert.equal(f.history()[0].content, "quiero reservar");
      assert.equal(f.calls.length, 1);
    }
  });

  test(`download with ${type ?? "missing Content-Type"} needs an audio declaration`, async () => {
    const f = fixture({ download, metadata: () => Response.json({ url: cdn }) });
    await f.deliver({ audio: { id: "123456" } });
    assertFallback(f);
    assert.equal(f.calls.length, 0);
  });
}

test("typing errors cannot leak authorization or prevent a voice fallback", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const f = fixture({
    onTyping(init) { throw new Error(init.headers.Authorization); },
    download() { throw new Error(cdn); },
  });
  await f.deliver();
  assertFallback(f);
  assert.deepEqual(log.mock.calls.map(call => JSON.parse(call.arguments[0])), [
    { event: "wa_typing_indicator_failed", reason: "network" },
    { event: "wa_voice_failed", reason: "media_failed" },
  ]);
});

test("unclear audio asks for clarification without repeating or losing the topic", async () => {
  const transcripts = ["¿Cuánto cuesta el diseño de cejas?", "eh...", "x", "¿Y el depósito?"];
  const f = fixture({ run: () => ({ text: transcripts.shift() }) });
  for (let n = 0; n < 4; n++) await f.deliver({ id: "audio." + n });
  assert.match(f.replies[0].interactive.body.text, /29\.75/);
  assert.match(f.replies[1].text.body, /repites/);
  assert.match(f.replies[2].text.body, /pocas palabras/);
  assert.match(f.replies[3].text.body, /depósito.*Diseño de Cejas.*29\.75/i);
  assert.equal(f.calls.length, 4);
});

test("a short meaningful voice question uses the same history as text", async () => {
  const f = fixture({ run: () => ({ text: "Price?" }) });
  await f.deliver({ id: "text", type: "text", text: { body: "How much is Lash Lifting?" } });
  await f.deliver();
  assert.match(f.replies[1].interactive.body.text, /Lash Lifting.*51/);
  assert.equal(f.history().at(-2).content, "Price?");
});
