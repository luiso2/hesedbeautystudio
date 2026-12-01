import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { setImmediate as nextTurn } from "node:timers/promises";

const page = readFileSync(
  new URL("../public/fidelidad.js", import.meta.url),
  "utf8",
);

async function scan({
  ua,
  points = 0,
  enabled,
  member = null,
  hash = "",
  state = null,
  stored = "",
}) {
  const calls = [],
    navigations = [],
    events = {},
    elements = new Map();
  const el = (id) => {
    if (!elements.has(id))
      elements.set(id, {
        href: "/api/loyalty/" + id,
        getAttribute() {
          return this.src;
        },
        replaceChildren() {},
      });
    return elements.get(id);
  };
  const memberData = { code: "MH-ABCDEF123456", stamps: 0 };
  const site = {
    crypto,
    Uint8Array,
    navigator: { userAgent: ua, maxTouchPoints: points },
    history: {
      state,
      replaceState(value) {
        this.state = value;
      },
    },
    location: {
      hash,
      pathname: "/fidelidad",
      assign: (href) => navigations.push(href),
    },
    localStorage: { getItem: () => stored, setItem() {} },
    document: {
      getElementById: el,
      addEventListener: (name, cb) => {
        events[name] = cb;
      },
    },
    setInterval() {},
    async fetch(url, options) {
      assert.equal(url, "/api/loyalty/session");
      calls.push(options.method || "GET");
      if (options.method === "POST") {
        assert.match(JSON.parse(options.body).owner, /^[a-f0-9]{64}$/);
        member = memberData;
      }
      return {
        ok: true,
        json: () => ({ member, wallet: enabled, program: null }),
      };
    },
  };
  vm.runInNewContext(page, site);
  await nextTurn();
  return { calls, navigations, events, el, site };
}

for (const [name, ua, points, provider] of [
  ["iPhone", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1)", 5, "apple"],
  [
    "iPad en modo escritorio",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X)",
    5,
    "apple",
  ],
  ["Android", "Mozilla/5.0 (Linux; Android 15)", 5, "google"],
]) {
  test(
    name + " opens the correct issuer on a scan and waits after returning",
    async () => {
      const result = await scan({
        ua,
        points,
        enabled: { apple: true, google: true },
      });
      assert.deepEqual(result.calls, ["GET", "POST"]);
      assert.deepEqual(result.navigations, ["/api/loyalty/" + provider]);
      result.events.visibilitychange();
      await nextTurn();
      assert.equal(result.navigations.length, 1);
      const back = await scan({
        ua,
        points,
        enabled: { apple: true, google: true },
        member: { code: "MH-EXISTING", stamps: 3 },
        state: result.site.history.state,
      });
      assert.deepEqual(back.calls, ["GET"]);
      assert.deepEqual(back.navigations, []);
      assert.equal(back.el(provider).hidden, false);
      assert.equal(back.el(provider === "apple" ? "google" : "apple").hidden, true);
    },
  );
}
test("Unavailable issuer stays on the web even if the other platform is ready", async () => {
  const r = await scan({
    ua: "iPhone",
    enabled: { apple: false, google: true },
  });
  assert.deepEqual(r.navigations, []);
  assert.deepEqual(r.calls, ["GET"]);
  assert.match(r.el("native").textContent, /Apple Wallet está pendiente/);
  await r.el("join").onclick();
  assert.equal(r.el("card").hidden, false);
  assert.equal(r.el("google").hidden, true);
  assert.match(r.el("native").textContent, /Agregar a favoritos/);
});
test("A desktop visit and a private recovery link do not automatically issue another pass", async () => {
  const enabled = { apple: true, google: true };
  const desktop = await scan({ ua: "Mozilla/5.0 (Macintosh)", enabled });
  assert.deepEqual(desktop.calls, ["GET"]);
  assert.deepEqual(desktop.navigations, []);
  const recovery = await scan({
    ua: "iPhone",
    hash: "#" + "f".repeat(64),
    enabled,
  });
  assert.deepEqual(recovery.calls, ["POST"]);
  assert.deepEqual(recovery.navigations, []);
});
test("A member recognized by the cookie goes directly to their existing card", async () => {
  const r = await scan({
    ua: "Android",
    enabled: { google: true, apple: true },
    member: { code: "MH-EXISTING", stamps: 3 },
  });
  assert.deepEqual(r.calls, ["GET"]);
  assert.deepEqual(r.navigations, ["/api/loyalty/google"]);
});
