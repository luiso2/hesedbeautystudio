import qr from "qrcode-generator";
import { Buffer } from "node:buffer";
import { timingSafeEqual } from "node:crypto";
import {
  applePass,
  googleWallet,
  pushApple,
  scanUrl,
  walletOptions,
} from "./loyalty-wallet.js";

import {
  serviceMenu,
  visitPlan,
  visitDetails,
  nextFollowup,
} from "./loyalty-followups.js";
import { pushEndpoint, publicPushKey } from "./loyalty-webpush.js";

const secretFormat = /^[a-f0-9]{64}$/;
const codeFormat = /^MH-[A-F0-9]{12}$/;
const token = () =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
const hash = async (value) =>
  Buffer.from(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
  ).toString("hex");
const getProgram = (db) =>
  db
    .prepare(
      "SELECT goal,reward,qualifying_visit FROM loyalty_program WHERE id=1",
    )
    .first();
const byCode = (db, code) =>
  db.prepare("SELECT * FROM loyalty_members WHERE code=?").bind(code).first();
const visible = (m) => ({ code: m.code, stamps: m.stamps, version: m.version });
const plain = (status = 200) =>
  new Response(null, { status, headers: { "Cache-Control": "no-store" } });
function same(a, b) {
  const left = Buffer.from(a || ""),
    right = Buffer.from(b || "");
  return left.length === right.length && timingSafeEqual(left, right);
}
async function syncOne(env, member, program) {
  const db = env.BOOKINGS_DB,
    options = walletOptions(env);
  if (member.google_issued && options.google)
    await googleWallet(
      env,
      { ...member, next_followup: await nextFollowup(db, member.code) },
      program,
    );
  if (options.apple) {
    const devices = await db
      .prepare("SELECT DISTINCT push_token FROM loyalty_devices WHERE code=?")
      .bind(member.code)
      .all();
    for (const { push_token } of devices.results) {
      if (!(await pushApple(env, push_token)))
        await db
          .prepare("DELETE FROM loyalty_devices WHERE code=? AND push_token=?")
          .bind(member.code, push_token)
          .run();
    }
  }
  // Another visit can complete while a wallet provider is receiving this update.
  await db
    .prepare(
      "UPDATE loyalty_members SET sync_pending=(updated_tag != ?), retry_after=0 WHERE code=?",
    )
    .bind(member.updated_tag, member.code)
    .run();
}
export async function flushLoyalty(env, code) {
  const db = env.BOOKINGS_DB;
  const rows = code
    ? [await byCode(db, code)]
    : (
        await db
          .prepare(
            "SELECT * FROM loyalty_members WHERE sync_pending=1 AND retry_after <= unixepoch() ORDER BY updated_tag LIMIT 12",
          )
          .all()
      ).results;
  if (!rows.length) return;
  const p = await getProgram(db);
  for (const m of rows.filter(Boolean)) {
    try {
      await syncOne(env, m, p);
    } catch {
      await db
        .prepare(
          "UPDATE loyalty_members SET retry_after=unixepoch()+900 WHERE code=? AND updated_tag=?",
        )
        .bind(m.code, m.updated_tag)
        .run();
      console.error("loyalty_wallet_update_pending");
    }
  }
}
async function appleService(req, env, parts, helpers) {
  if (!walletOptions(env).apple) return plain(503);
  const { json, readBody } = helpers,
    db = env.BOOKINGS_DB;
  const type = JSON.parse(env.APPLE_WALLET_SIGNING).passTypeId;
  const [kind, one, two, three, four] = parts;
  if (kind === "log" && req.method === "POST") return plain();
  if (
    kind === "devices" &&
    two === "registrations" &&
    three === type &&
    /^[a-z\d-]{8,128}$/i.test(one)
  ) {
    if (!four && req.method === "GET") {
      const s = new URL(req.url).searchParams.get("passesUpdatedSince");
      if (s !== null && !/^\d{1,16}$/.test(s)) return plain(400);
      const { results } = await db
        .prepare(
          "SELECT m.code,m.updated_tag FROM loyalty_devices d JOIN loyalty_members m ON d.code=m.code WHERE d.device=? AND m.updated_tag>?",
        )
        .bind(one, s === null ? -1 : Number(s))
        .all();
      return results.length
        ? json({
            serialNumbers: results.map((r) => r.code),
            lastUpdated: String(Math.max(...results.map((r) => r.updated_tag))),
          })
        : plain(204);
    }
    if (!four || !codeFormat.test(four)) return plain(404);
    const m = await byCode(db, four);
    if (
      !m ||
      !same(req.headers.get("authorization"), "ApplePass " + m.apple_token)
    )
      return plain(401);
    if (req.method === "POST") {
      const body = await readBody(req);
      if (
        typeof body?.pushToken !== "string" ||
        !/^[a-f0-9]{32,200}$/i.test(body.pushToken)
      )
        return plain(400);
      const [insert] = await db.batch([
        db
          .prepare(
            "INSERT OR IGNORE INTO loyalty_devices(device,code,push_token) VALUES(?,?,?)",
          )
          .bind(one, four, body.pushToken),
        db
          .prepare(
            "UPDATE loyalty_devices SET push_token=? WHERE device=? AND code=?",
          )
          .bind(body.pushToken, one, four),
      ]);
      return plain(insert.meta.changes ? 201 : 200);
    }
    if (req.method === "DELETE") {
      await db
        .prepare("DELETE FROM loyalty_devices WHERE device=? AND code=?")
        .bind(one, four)
        .run();
      return plain();
    }
  }
  if (
    kind === "passes" &&
    one === type &&
    codeFormat.test(two) &&
    req.method === "GET"
  ) {
    const m = await byCode(db, two);
    if (
      !m ||
      !same(req.headers.get("authorization"), "ApplePass " + m.apple_token)
    )
      return plain(401);
    return applePass(
      env,
      { ...m, next_followup: await nextFollowup(db, m.code) },
      await getProgram(db),
    );
  }
  return plain(404);
}
async function staff(req, env, ctx, route, { json, authorized, readBody }) {
  const db = env.BOOKINGS_DB;
  if (!authorized(req, env.BOOKING_ADMIN_TOKEN))
    return json({ error: "unauthorized" }, 401);
  if (route === "services" && req.method === "GET")
    return json({ services: serviceMenu });
  if (route === "program") {
    if (req.method === "GET") return json({ program: await getProgram(db) });
    const b = req.method === "POST" && (await readBody(req));
    if (
      !Number.isInteger(b?.goal) ||
      b.goal < 2 ||
      b.goal > 50 ||
      ![b.reward, b.qualifying_visit].every(
        (v) => typeof v === "string" && v.trim() && v.trim().length <= 180,
      )
    )
      return json({ error: "invalid_program" }, 400);
    const insert = await db
      .prepare(
        "INSERT INTO loyalty_program(id,goal,reward,qualifying_visit) VALUES(1,?,?,?) ON CONFLICT(id) DO NOTHING",
      )
      .bind(b.goal, b.reward.trim(), b.qualifying_visit.trim())
      .run();
    return json(
      { program: await getProgram(db) },
      insert.meta.changes ? 201 : 409,
    );
  }
  const [code, action] = route.split("/");
  if (!codeFormat.test(code)) return json({ error: "not_found" }, 404);
  let m = await byCode(db, code);
  if (!m) return json({ error: "not_found" }, 404);
  const p = await getProgram(db);
  if (!action && req.method === "GET")
    return json({
      member: visible(m),
      program: p,
      visits: await visitDetails(db, code),
    });
  if (!["visit", "redeem"].includes(action) || req.method !== "POST")
    return json({ error: "not_found" }, 404);
  const b = await readBody(req);
  if (
    !Number.isSafeInteger(b?.version) ||
    b.version < 0 ||
    typeof b.requestId !== "string" ||
    !/^[a-f0-9-]{36}$/i.test(b.requestId)
  )
    return json({ error: "invalid_action" }, 400);
  let plan = { service: null, option: null, due: null };
  if (action === "visit") {
    try {
      plan = visitPlan(b);
    } catch (err) {
      return json({ error: err.message }, 400);
    }
  }
  const delta = action === "visit" ? 1 : -(p?.goal || 0);
  if (!delta) return json({ error: "no_program" }, 409);
  const write = await db
    .prepare(
      "INSERT INTO loyalty_events(request_id,code,kind,delta,service_id,option_id,followup_on,followup_active) SELECT ?,code,?,?,?,?,?,? FROM loyalty_members WHERE code=? AND version=? AND stamps+?>=0 ON CONFLICT(request_id) DO NOTHING",
    )
    .bind(
      b.requestId,
      action,
      delta,
      plan.service,
      plan.option,
      plan.due,
      Number(!!plan.due),
      code,
      b.version,
      delta,
    )
    .run();
  if (!write.meta.changes) {
    const prev = await db
      .prepare("SELECT code,kind FROM loyalty_events WHERE request_id=?")
      .bind(b.requestId)
      .first();
    if (prev?.code !== code || prev.kind !== action)
      return json({ error: "refresh" }, 409);
  } else if (ctx?.waitUntil) ctx.waitUntil(flushLoyalty(env, code));
  m = await byCode(db, code);
  return json({
    member: visible(m),
    program: p,
    visits: await visitDetails(db, code),
  });
}
export async function loyaltyRoute(req, env, ctx, helpers) {
  const { json, readBody } = helpers,
    db = env.BOOKINGS_DB,
    url = new URL(req.url);
  if (
    req.method !== "GET" &&
    req.headers.has("origin") &&
    req.headers.get("origin") !== url.origin
  )
    return json({ error: "origin" }, 403);
  if (url.pathname.startsWith("/api/admin/loyalty/"))
    return staff(
      req,
      env,
      ctx,
      url.pathname.slice("/api/admin/loyalty/".length),
      helpers,
    );
  const route = url.pathname.slice("/api/loyalty/".length);
  if (route.startsWith("apple/v1/"))
    return appleService(req, env, route.slice(9).split("/"), helpers);
  const cookie = (req.headers.get("cookie") || "").match(
    /(?:^|;\s*)__Host-mhCard=([a-f0-9]{64})(?:;|$)/,
  )?.[1];
  let ownerHash = cookie && (await hash(cookie));
  let member =
    ownerHash &&
    (await db
      .prepare("SELECT * FROM loyalty_members WHERE owner_hash=?")
      .bind(ownerHash)
      .first());
  if (route === "session" && req.method === "POST") {
    const owner = (await readBody(req))?.owner;
    if (typeof owner !== "string" || !secretFormat.test(owner))
      return json({ error: "invalid_session" }, 400);
    ownerHash = await hash(owner);
    member = await db
      .prepare("SELECT * FROM loyalty_members WHERE owner_hash=?")
      .bind(ownerHash)
      .first();
    if (!member) {
      if (
        env.LOYALTY_ENROLL_LIMIT &&
        !(
          await env.LOYALTY_ENROLL_LIMIT.limit({
            key: req.headers.get("CF-Connecting-IP") || "local",
          })
        ).success
      )
        return json({ error: "try_later" }, 429);
      const code = "MH-" + token().slice(0, 12).toUpperCase();
      await db
        .prepare(
          "INSERT INTO loyalty_members(code,owner_hash,apple_token) VALUES(?,?,?) ON CONFLICT(owner_hash) DO NOTHING",
        )
        .bind(code, ownerHash, token())
        .run();
      member = await db
        .prepare("SELECT * FROM loyalty_members WHERE owner_hash=?")
        .bind(ownerHash)
        .first();
    }
    const response = json({
      member: visible(member),
      program: await getProgram(db),
      wallet: walletOptions(env),
    });
    response.headers.set(
      "Set-Cookie",
      "__Host-mhCard=" +
        owner +
        "; Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly; Secure",
    );
    return response;
  }
  if (route === "session" && req.method === "GET")
    return json({
      member: member ? visible(member) : null,
      program: await getProgram(db),
      wallet: walletOptions(env),
    });
  if (!member) return json({ error: "session_needed" }, 401);
  if (route === "followups" && req.method === "GET")
    return json({
      visits: await visitDetails(db, member.code),
      pushKey: publicPushKey(env),
    });
  if (route === "followups/cancel" && req.method === "POST") {
    const b = await readBody(req);
    if (!Number.isSafeInteger(b?.id))
      return json({ error: "invalid_visit" }, 400);
    await db
      .prepare(
        "UPDATE loyalty_events SET followup_active=0 WHERE code=? AND id=? AND followup_active=1",
      )
      .bind(member.code, b.id)
      .run();
    return json({ visits: await visitDetails(db, member.code) });
  }
  if (route === "device" && req.method === "POST") {
    const b = await readBody(req),
      endpoint = pushEndpoint(b?.endpoint);
    if (!endpoint || typeof b.enabled !== "boolean")
      return json({ error: "invalid_device" }, 400);
    if (b.enabled) {
      if (!env.LOYALTY_WEB_PUSH) return json({ error: "unavailable" }, 503);
      await db
        .prepare(
          `INSERT INTO loyalty_web_devices(code,endpoint) SELECT ?,? WHERE
        (SELECT count(*) FROM loyalty_web_devices WHERE code=?)<8 ON CONFLICT(endpoint) DO NOTHING`,
        )
        .bind(member.code, endpoint, member.code)
        .run();
      if (
        !(await db
          .prepare(
            "SELECT id FROM loyalty_web_devices WHERE code=? AND endpoint=?",
          )
          .bind(member.code, endpoint)
          .first())
      )
        return json({ error: "device_limit" }, 409);
    } else
      await db
        .prepare("DELETE FROM loyalty_web_devices WHERE code=? AND endpoint=?")
        .bind(member.code, endpoint)
        .run();
    return json({ enabled: b.enabled });
  }
  if (route === "qr" && req.method === "GET") {
    const symbol = qr(0, "M");
    symbol.addData(scanUrl(member.code));
    symbol.make();
    return new Response(symbol.createSvgTag({ cellSize: 5, margin: 20 }), {
      headers: {
        "Content-Type": "image/svg+xml",
        "Cache-Control": "private, no-store",
      },
    });
  }
  if (route === "apple" && req.method === "GET" && walletOptions(env).apple)
    return applePass(
      env,
      { ...member, next_followup: await nextFollowup(db, member.code) },
      await getProgram(db),
    );
  if (route === "google" && req.method === "GET" && walletOptions(env).google) {
    const result = await googleWallet(
      env,
      { ...member, next_followup: await nextFollowup(db, member.code) },
      await getProgram(db),
      true,
    );
    await db
      .prepare(
        "UPDATE loyalty_members SET google_issued=1, sync_pending=1 WHERE code=?",
      )
      .bind(member.code)
      .run();
    return result;
  }
  return json({ error: "unavailable" }, 404);
}
