import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, verify, createHash } from "node:crypto";
import { loyaltyRoute } from "../src/loyalty.js";
import { applePass, googleWallet, scanUrl, walletOptions } from "../src/loyalty-wallet.js";

test("a Google demo issuer stays private until publishing is approved", () => {
  const configured = { GOOGLE_WALLET_CLASS_ID: "123.test", GOOGLE_WALLET_SERVICE_ACCOUNT: "{}" };
  assert.equal(walletOptions(configured).google, false);
  assert.equal(walletOptions({ ...configured, GOOGLE_WALLET_PUBLISHED: "true" }).google, true);
});

function fixture() {
  const db = new DatabaseSync(":memory:");
  db.exec(
    readFileSync(
      new URL("../migrations/0006_loyalty.sql", import.meta.url),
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
  return { api };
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
