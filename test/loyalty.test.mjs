import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, verify, createHash } from "node:crypto";
import { loyaltyRoute } from "../src/loyalty.js";
import {
  applePass,
  googleWallet,
  scanUrl,
  walletOptions,
} from "../src/loyalty-wallet.js";

test("a Google demo issuer stays private until publishing is approved", () => {
  const configured = {
    GOOGLE_WALLET_CLASS_ID: "123.test",
    GOOGLE_WALLET_SERVICE_ACCOUNT: "{}",
  };
  assert.equal(walletOptions(configured).google, false);
  assert.equal(
    walletOptions({ ...configured, GOOGLE_WALLET_PUBLISHED: "true" }).google,
    true,
  );
});

function fixture() {
  const db = new DatabaseSync(":memory:");
  db.exec(
    readFileSync(
      new URL("../migrations/0006_loyalty.sql", import.meta.url),
      "utf8",
    ),
  );
  db.exec(
    readFileSync(
      new URL("../migrations/0007_loyalty_followups.sql", import.meta.url),
      "utf8",
    ),
  );
  function prepared(sql, bindings = []) {
    const st = db.prepare(sql);
    return {
      bind: (...args) => prepared(sql, args),
      first: () => st.get(...bindings),
      all: () => ({ results: st.all(...bindings) }),
      run: () => ({ meta: st.run(...bindings) }),
    };
  }
  const env = {
    BOOKINGS_DB: { prepare: prepared },
    BOOKING_ADMIN_TOKEN: "test",
  };
  const helpers = {
    json: (d, status = 200) => Response.json(d, { status }),
    readBody: (r) => r.json(),
    authorized: (r) => r.headers.get("authorization") === "Bearer test",
  };
  const api = (path, data, headers = {}) =>
    loyaltyRoute(
      new Request("https://example.test/api/" + path, {
        method: data ? "POST" : "GET",
        headers,
        body: data ? JSON.stringify(data) : undefined,
      }),
      env,
      null,
      helpers,
    );
  return { api, db, env };
}
test("Private membership, retry-safe stamps and atomic reward redemption", async () => {
  const { api } = fixture(),
    owner = "a".repeat(64),
    auth = { authorization: "Bearer test" };
  let response = await api("loyalty/session", { owner });
  const cookie = response.headers.get("set-cookie").split(";")[0];
  const { member, wallet } = await response.json();
  assert.deepEqual(wallet, { apple: false, google: false });
  assert.equal(
    (await (await api("loyalty/session", { owner })).json()).member.code,
    member.code,
  );
  assert.equal((await (await api("loyalty/session")).json()).member, null);
  const route = "admin/loyalty/" + member.code;
  assert.equal((await api(route, undefined, { cookie })).status, 401);
  const uuid = () => crypto.randomUUID();
  assert.equal(
    (
      await api(
        "admin/loyalty/program",
        { goal: 2, reward: "Prueba", qualifying_visit: "Visita de prueba" },
        auth,
      )
    ).status,
    201,
  );
  const stamp = { version: 0, requestId: uuid() };
  assert.equal((await api(route + "/visit", stamp, auth)).status, 200);
  assert.equal(
    (await (await api(route + "/visit", stamp, auth)).json()).member.stamps,
    1,
  );
  assert.equal(
    (await api(route + "/visit", { ...stamp, requestId: uuid() }, auth)).status,
    409,
  );
  assert.equal(
    (await api(route + "/redeem", { version: 1, requestId: uuid() }, auth))
      .status,
    409,
  );
  await api(route + "/visit", { version: 1, requestId: uuid() }, auth);
  const redeem = { version: 2, requestId: uuid() };
  assert.equal(
    (await (await api(route + "/redeem", redeem, auth)).json()).member.stamps,
    0,
  );
  assert.equal(
    (await api(route + "/redeem", { ...redeem, requestId: uuid() }, auth))
      .status,
    409,
  );
  assert.equal(
    (await (await api("loyalty/session", undefined, { cookie })).json()).member
      .version,
    3,
  );
  assert.equal(
    (await api("loyalty/qr", undefined, { cookie })).headers.get(
      "Content-Type",
    ),
    "image/svg+xml",
  );
});
const member = {
  code: "MH-AB0123456789",
  stamps: 3,
  apple_token: "a".repeat(64),
};
test("Apple package contains the member barcode, live balance and a verifiable detached signature", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mh-wallet-test-"));
  try {
    execFileSync(
      "openssl",
      [
        "req",
        "-new",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-x509",
        "-days",
        "1",
        "-subj",
        "/CN=Local Test Only",
        "-keyout",
        "private.pem",
        "-out",
        "leaf.pem",
      ],
      { cwd: dir, stdio: "ignore" },
    );
    execFileSync(
      "openssl",
      [
        "req",
        "-new",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-x509",
        "-days",
        "1",
        "-subj",
        "/CN=Local Chain Test",
        "-keyout",
        "ca.key",
        "-out",
        "ca.pem",
      ],
      { cwd: dir, stdio: "ignore" },
    );
    const read = (f) => readFileSync(join(dir, f), "utf8");
    const env = {
      APPLE_WALLET_SIGNING: JSON.stringify({
        key: read("private.pem"),
        cert: read("leaf.pem"),
        wwdr: read("ca.pem"),
        teamId: "AGENCYTEST",
        passTypeId: "pass.test.example",
      }),
      ASSETS: {
        fetch: (r) =>
          new Response(
            readFileSync(
              new URL("../public" + new URL(r.url).pathname, import.meta.url),
            ),
          ),
      },
    };
    const res = await applePass(env, member, null);
    assert.equal(
      res.headers.get("Content-Type"),
      "application/vnd.apple.pkpass",
    );
    writeFileSync(
      join(dir, "test.pkpass"),
      Buffer.from(await res.arrayBuffer()),
    );
    execFileSync("unzip", ["-q", "test.pkpass"], { cwd: dir });
    execFileSync(
      "openssl",
      [
        "smime",
        "-verify",
        "-binary",
        "-inform",
        "DER",
        "-in",
        "signature",
        "-content",
        "manifest.json",
        "-noverify",
        "-out",
        "verified",
      ],
      { cwd: dir, stdio: "ignore" },
    );
    for (const [name, hash] of Object.entries(
      JSON.parse(read("manifest.json")),
    ))
      assert.equal(
        hash,
        createHash("sha1")
          .update(readFileSync(join(dir, name)))
          .digest("hex"),
      );
    const pass = JSON.parse(read("pass.json"));
    assert.equal(pass.barcodes[0].message, scanUrl(member.code));
    assert.equal(pass.storeCard.primaryFields[0].value, 3);
    assert.equal(pass.authenticationToken, member.apple_token);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("Google creates the correct loyalty object and signs the individual save link", async (t) => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const account = {
    client_email: "test@example.test",
    private_key: privateKey.export({ format: "pem", type: "pkcs8" }),
    private_key_id: "example",
  };
  const env = {
    GOOGLE_WALLET_SERVICE_ACCOUNT: JSON.stringify(account),
    GOOGLE_WALLET_CLASS_ID: "123.mariahesed",
  };
  let inserted;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url.includes("oauth2.googleapis.com"))
      return Response.json({ access_token: "mock" });
    if (options.method === "PATCH") return new Response(null, { status: 404 });
    inserted = JSON.parse(options.body);
    return Response.json(inserted);
  });
  const response = await googleWallet(env, member, null, true);
  assert.equal(inserted.barcode.value, scanUrl(member.code));
  assert.equal(inserted.loyaltyPoints.balance.int, 3);
  const [header, body, signature] = response.headers
    .get("location")
    .split("/")
    .pop()
    .split(".");
  assert.ok(
    verify(
      "RSA-SHA256",
      Buffer.from(header + "." + body),
      publicKey,
      Buffer.from(signature, "base64url"),
    ),
  );
  assert.deepEqual(JSON.parse(Buffer.from(body, "base64url")).payload, {
    loyaltyObjects: [{ id: inserted.id }],
  });
});

test("service follow-ups use the Miami visit date, explicit consent and the live catalog", async () => {
  const { visitPlan, serviceMenu, miamiDay } =
    await import("../src/loyalty-followups.js");
  const catalog = JSON.parse(
    readFileSync(new URL("../src/booking-catalog.json", import.meta.url)),
  );
  assert.equal(serviceMenu.length, catalog.length);
  assert.equal(miamiDay(new Date("2026-12-01T02:00:00Z")), "2026-11-30");
  const b = {
    serviceId: "facial-deep-clean",
    followup: { consent: true, interval: "month" },
  };
  assert.equal(visitPlan(b, "2028-01-31").due, "2028-02-29");
  assert.equal(
    visitPlan(
      { ...b, followup: { consent: true, interval: "quarter" } },
      "2026-11-30",
    ).due,
    "2027-02-28",
  );
  assert.throws(() =>
    visitPlan({ ...b, followup: { consent: false, interval: "month" } }),
  );
  for (const date of ["2026-11-29", "2027-02-29", "2030-02-28"])
    assert.throws(() =>
      visitPlan(
        { ...b, followup: { consent: true, interval: "date", date } },
        "2026-11-30",
      ),
    );
  assert.throws(() => visitPlan({ serviceId: "wrong" }));
  assert.throws(() =>
    visitPlan({ serviceId: "masaje-relajante-sueco", optionId: "unknown" }),
  );
});

test("completed services, supersession, wallet pass dates and private cancellation", async () => {
  const { api, env, db } = fixture(),
    auth = { authorization: "Bearer test" };
  const { nextFollowup } = await import("../src/loyalty-followups.js");
  const card = await api("loyalty/session", { owner: "b".repeat(64) });
  const cookie = card.headers.get("set-cookie").split(";")[0];
  const { member } = await card.json(),
    route = "admin/loyalty/" + member.code + "/visit";
  const stamp = {
    serviceId: "masaje-relajante-sueco",
    optionId: "90-min",
    requestId: crypto.randomUUID(),
    version: 0,
    followup: { interval: "month", consent: true },
  };
  assert.equal((await api(route, stamp, {})).status, 401);
  const result = await (await api(route, stamp, auth)).json();
  assert.match(result.visits[0].service, /90 min/);
  assert.ok(result.visits[0].followup);
  await api(route, stamp, auth);
  assert.equal(
    db.prepare("SELECT count(*) AS n FROM loyalty_events").get().n,
    1,
  );
  const more = await api(
    route,
    {
      ...stamp,
      version: 1,
      requestId: crypto.randomUUID(),
      serviceId: "facial-detox",
      optionId: null,
    },
    auth,
  );
  assert.equal((await more.json()).visits.length, 2);
  await api(
    route,
    { ...stamp, version: 2, requestId: crypto.randomUUID(), followup: null },
    auth,
  );
  const details = await (
    await api("loyalty/followups", undefined, { cookie })
  ).json();
  assert.equal(details.visits.filter((v) => v.followup).length, 1);
  const facial = details.visits.find((v) => v.followup);
  assert.equal(
    await nextFollowup(env.BOOKINGS_DB, member.code),
    facial.followup,
  );
  const other = await api("loyalty/session", { owner: "c".repeat(64) });
  await api(
    "loyalty/followups/cancel",
    { id: facial.id },
    { cookie: other.headers.get("set-cookie").split(";")[0] },
  );
  assert.equal(
    await nextFollowup(env.BOOKINGS_DB, member.code),
    facial.followup,
  );
  await api("loyalty/followups/cancel", { id: facial.id }, { cookie });
  assert.equal(await nextFollowup(env.BOOKINGS_DB, member.code), null);
});

test("due-day Web Push verifies VAPID, coalesces services, retries failures and removes expired endpoints", async (t) => {
  const { dispatchFollowups } = await import("../src/loyalty-followups.js");
  const { pushEndpoint } = await import("../src/loyalty-webpush.js");
  const { api, db, env } = fixture();
  const keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
  env.LOYALTY_WEB_PUSH = JSON.stringify(
    keys.privateKey.export({ format: "jwk" }),
  );
  const card = await api("loyalty/session", { owner: "d".repeat(64) });
  const cookie = card.headers.get("set-cookie").split(";")[0];
  const { member } = await card.json();
  for (const v of [
    "https://example.org/token",
    "http://web.push.apple.com/x/y",
    "https://web.push.apple.com.evil.invalid/token123",
    "https://pass@web.push.apple.com/tokens123",
  ])
    assert.equal(pushEndpoint(v), null);
  const endpoint = "https://web.push.apple.com/opaque-client-endpoint";
  assert.equal(
    (await api("loyalty/device", { enabled: true, endpoint }, { cookie }))
      .status,
    200,
  );
  for (const id of ["facial-detox", "facial-deep-clean"])
    db.prepare(
      "INSERT INTO loyalty_events(request_id,code,kind,delta,service_id,followup_on,followup_active) VALUES(?,?,'visit',1,?,'2026-12-15',1)",
    ).run(crypto.randomUUID(), member.code, id);
  let calls = 0,
    status = 503;
  t.mock.method(globalThis, "fetch", async (url, opt) => {
    assert.equal(url, endpoint);
    assert.equal(opt.redirect, "error");
    const match = opt.headers.Authorization.match(/^vapid t=([^,]+), k=/);
    const [header, body, sig] = match[1].split(".");
    assert.equal(
      JSON.parse(Buffer.from(body, "base64url")).aud,
      new URL(endpoint).origin,
    );
    assert.ok(
      verify(
        "sha256",
        Buffer.from(header + "." + body),
        { key: keys.publicKey, dsaEncoding: "ieee-p1363" },
        Buffer.from(sig, "base64url"),
      ),
    );
    calls++;
    return new Response(null, { status });
  });
  const tick = () => dispatchFollowups(env, new Date("2026-12-15T15:10:00Z"));
  await dispatchFollowups(env, new Date("2026-12-15T03:00:00Z"));
  assert.equal(calls, 0);
  await tick();
  await tick();
  assert.equal(calls, 1);
  status = 201;
  db.exec("UPDATE loyalty_followup_delivery SET retry_at=0");
  await Promise.all([tick(), tick()]);
  await tick();
  assert.equal(calls, 2);
  assert.equal(
    db.prepare("SELECT finished FROM loyalty_followup_delivery").get().finished,
    1,
  );
  db.exec("UPDATE loyalty_followup_delivery SET finished=0,retry_at=0");
  status = 410;
  await tick();
  assert.equal(
    db.prepare("SELECT count(*) AS n FROM loyalty_web_devices").get().n,
    0,
  );
});

test("Google only notifies a saved card and reconciles a retry against its existing message", async (t) => {
  const { googleFollowup } = await import("../src/loyalty-wallet.js");
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const env = {
    GOOGLE_WALLET_CLASS_ID: "123.test",
    GOOGLE_WALLET_SERVICE_ACCOUNT: JSON.stringify({
      client_email: "issuer@example.test",
      private_key: privateKey.export({ format: "pem", type: "pkcs8" }),
    }),
  };
  const object = { hasUsers: false, messages: [] };
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    if (url.includes("oauth2.googleapis.com"))
      return Response.json({ access_token: "mock" });
    if (url.endsWith("/addMessage")) {
      object.messages.push(JSON.parse(opts.body).message);
      return Response.json({});
    }
    return Response.json(object);
  });
  const send = () => googleFollowup(env, "MH-ABCDEF012345", "2026-12-15");
  await send();
  assert.equal(object.messages.length, 0);
  object.hasUsers = true;
  await send();
  await send();
  assert.equal(object.messages.length, 1);
  assert.equal(object.messages[0].messageType, "TEXT_AND_NOTIFY");
  assert.doesNotMatch(object.messages[0].body, /facial|masaje/i);
});
