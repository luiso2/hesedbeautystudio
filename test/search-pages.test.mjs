import { readFileSync } from "node:fs";
import { strict as assert } from "node:assert";
import test from "node:test";
import { load } from "cheerio";
import { booking, domain, home, renderStudioPage } from "../scripts/search-html.mjs";
import worker from "../src/worker.js";

test("all public aliases redirect in one hop, including static files and booking selections", async () => {
  for (const origin of ["http://mariahesed.com", "http://www.mariahesed.com", "https://www.mariahesed.com"]) {
    for (const path of ["/", "/en/book?service=facial-deep-clean", "/sitemap.xml"]) {
      const response = await worker.fetch(new Request(origin + path), {});
      assert.equal(response.status, 308);
      assert.equal(response.headers.get("location"), domain + path);
    }
  }
});

for (const lang of ["es", "en"]) {
  test(`search engines receive ${lang} content and matching metadata without JavaScript`, () => {
    for (const isBooking of [false, true]) {
      const path = isBooking ? "reservar.html" : "index.html";
      const template = readFileSync(new URL("../" + path, import.meta.url), "utf8");
      const $ = load(renderStudioPage(template, lang, isBooking));
      const paths = isBooking ? booking : home;
      assert.equal($("html").attr("lang"), lang);
      assert.equal($('link[rel="canonical"]').attr("href"), domain + paths[lang]);
      for (const alt of ["es", "en"]) assert.equal($(`link[hreflang="${alt}"]`).attr("href"), domain + paths[alt]);
      assert.match($("title").text(), /West Miami/);
      if (!isBooking) {
        const [studio, faq] = JSON.parse($('script[type="application/ld+json"]').text())["@graph"];
        assert.equal(studio.address.streetAddress, undefined);
        assert.equal(studio.address.addressRegion, "FL");
        assert.deepEqual(faq.mainEntity.map(q => q.name), $(".faq summary").map((_, el) => $(el).text().trim()).get());
        assert.equal($("[data-category-open=facial]").attr("href"), lang === "en" ? "/en/treatments/facials" : "/tratamientos/faciales");
      }
    }
  });
}

test("maderoterapia pages use bilingual canonicals, correct pricing and reachable booking links", async () => {
  const { woodPaths } = await import("../scripts/search-html.mjs");
  const { woodTherapyPage } = await import("../scripts/wood-search-page.mjs");
  const { resolveCart, cartTotals } = await import("../src/booking-cart.js");
  const expected = cartTotals(resolveCart([{ serviceId: "maderoterapia-corporal" }]));
  assert.equal(expected.knownCents, 7225);
  assert.equal(expected.depositCents, 4000);
  for (const lang of ["es", "en"]) {
    const page = load(woodTherapyPage(lang));
    const absolute = domain + woodPaths[lang];
    assert.equal(page("html").attr("lang"), lang);
    assert.equal(page("h1").length, 1);
    assert.match(page("h1").text(), /Miami/);
    assert.equal(page('link[rel="canonical"]').attr("href"), absolute);
    assert.equal(page('link[hreflang="es"]').attr("href"), domain + woodPaths.es);
    assert.equal(page('link[hreflang="en"]').attr("href"), domain + woodPaths.en);
    assert.equal(page("a.book").attr("href"), booking[lang] + "?service=maderoterapia-corporal");
    assert.equal(page(".price del").text(), "US$85");
    assert.equal(page(".price b").text(), "US$72.25");
    assert.equal(page(".price small").text(), "−15%");
    const graph = JSON.parse(page('script[type="application/ld+json"]').text())["@graph"];
    assert.equal(graph.find(node => node["@type"] === "Service").offers.price * 100, expected.knownCents);
    assert.equal(graph.find(node => node["@type"] === "BeautySalon").address.streetAddress, undefined);
    const source = readFileSync(new URL("../index.html", import.meta.url), "utf8");
    const homepage = load(renderStudioPage(source, lang, false));
    assert.equal(homepage('[data-i18n="wood.serviceLink"]').attr("href"), woodPaths[lang]);
    assert.ok(homepage('[data-i18n="wood.serviceLink"]').text().length > 10);
  }
});
