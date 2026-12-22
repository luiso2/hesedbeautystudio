import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import catalog from "../src/booking-catalog.json" with { type: "json" };
import { resolveCart, cartTotals } from "../src/booking-cart.js";
import { findDepositLink, paymentDescription, paymentLinkKey, signCartPayment } from "../src/merktop.js";

const serviceId = "fibroblast-plasma";
const service = catalog.find((item) => item.id === serviceId);
const prices = { "nasolabial-folds": 15000, "upper-lip-lines": 15000, "nasal-columella": 15000, "two-small-facial-areas": 25000 };
const home = await readFile(new URL("../index.html", import.meta.url), "utf8");
for (const [optionId, base] of Object.entries(prices)) {
  const total = base * 85 / 100;
  test(`${optionId}: el carrito aplica el 15% al precio publicado`, () => {
    assert.match(home, new RegExp(`service=${serviceId}&amp;area=${optionId}[^>]*>[^<]+</a></dt><dd><span data-service-price="${base / 100}">US\\$${base / 100}</span></dd>`));
    const item = resolveCart([{ serviceId, optionId, price: 1 }])[0];
    assert.equal(item.price * 100, total);
    assert.equal(item.basePrice * 100, base);
    assert.equal(item.discountPercent, 15);
    assert.deepEqual(cartTotals([item]), { knownCents: total, hasUnknown: false, estimated: false, depositCents: 4000, paymentTotalCents: total });
  });
}
test("el carrito rechaza zonas ajenas y descuenta también las zonas originales de Fibroblast", () => {
  assert.throws(() => resolveCart([{ serviceId, optionId: "wrong-zone" }]), /invalid_service/);
  assert.equal(resolveCart([{ serviceId, optionId: "area-3" }])[0].price, 170);
});
test("Merktop simulado: valida el enlace por tratamiento y firma los importes del carrito", async (t) => {
  const business = { id: "aaeee082-a486-4bee-a1f2-c736d45e6a10", merchant_ready: true };
  const links = Object.entries(prices).map(([id, total], index) => ({
    link_id: `fixture-${index}`, deposit_amount: 4000, total_amount: total,
    currency: "usd", reservation_mode: false,
    description: paymentDescription(service, service.options.find((item) => item.id === id)),
    pay_url: `https://payments.merktop.com/pay/d/fixture-${index}`,
  }));
  t.mock.method(globalThis, "fetch", async () => Response.json({ business, catalog: { services: links } }));
  const env = { MERKTOP_SITE_READ_KEY: "synthetic-read", MERKTOP_WEBHOOK_SECRET: "synthetic-signing" };
  for (const [index, [optionId, total]] of Object.entries(Object.entries(prices))) {
    const option = service.options.find((item) => item.id === optionId);
    const name = paymentDescription(service, option);
    const args = [env, name, total, false, paymentLinkKey(service, option)];
    const link = await findDepositLink(...args);
    assert.equal(link.id, `fixture-${index}`);
    const totals = cartTotals(resolveCart([{ serviceId, optionId }]));
    const checkout = await signCartPayment(env, link, totals, name);
    assert.equal(checkout.url.searchParams.get("dep"), "4000");
    assert.equal(checkout.url.searchParams.get("tot"), String(total * 85 / 100));
    assert.equal(checkout.url.searchParams.get("desc"), name);
    assert.match(checkout.url.searchParams.get("sig"), /^[0-9a-f]{64}$/);
    await assert.rejects(findDepositLink(env, name, total + 100, false, args[4]), /merktop_link_unavailable/);
  }
});
