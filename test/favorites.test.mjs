import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { load } from "cheerio";
import { favoritesPage } from "../scripts/favorites-page.mjs";
import { favoritesPaths } from "../scripts/favorites.mjs";
import { domain, renderStudioPage } from "../scripts/search-html.mjs";

const template = readFileSync(new URL("../index.html", import.meta.url), "utf8");

for (const lang of ["es", "en"]) {
  test(`${lang} favorites have independent photos and attributed Amazon destinations without scripts`, () => {
    const html = favoritesPage(lang);
    const $ = load(html);
    assert.equal($("html").attr("lang"), lang);
    assert.equal($("link[rel=canonical]").attr("href"), domain + favoritesPaths[lang]);
    assert.equal($(".wa-float").length, 1);
    assert.match($(".picks-disclosure").text(), /afiliada de Amazon|Amazon Associate/);
    assert.doesNotMatch(html, /muse\.ai|metaaiusercontent|data-service-price|data-booking-id|delphyr|ginger vitamin/i);
    const cards = $(".pick");
    assert.equal(cards.length, 41);
    const headings = lang === "es"
      ? ["Belleza facial", "Belleza corporal", "Cuidado capilar", "Máquinas y tecnología", "Vitaminas y suplementos", "Bienestar y cocina saludable"]
      : ["Facial care", "Body care", "Hair care", "Beauty devices", "Vitamins & supplements", "Wellness & healthy cooking"];
    const sections = $(".picks-section");
    assert.deepEqual(sections.find("h2").map((_, el) => $(el).text()).get(), headings);
    assert.deepEqual(sections.map((_, el) => $(el).find("article.pick").length).get(), [16, 6, 1, 4, 7, 7]);
    sections.each((i, el) => {
      const group = $(el).attr("data-group");
      assert.equal($('[data-filter="' + group + '"]').text(), headings[i]);
      assert.equal($('select option[value="' + group + '"]').text(), headings[i]);
      assert.equal($(el).attr("aria-labelledby"), $(el).find("h2").attr("id"));
      assert.equal(Number($(el).find(".picks-amount").text()), $(el).find("h3.pick-name").length);
    });
    assert.equal($("[data-group=capilar] #pick-vt-pdrn").length, 1);
    assert.equal($("[data-group=suplementos] #pick-carlyle-neem a").attr("href"), "https://www.amazon.com/dp/B0G4SLYPXM?tag=mariahesed-20");
    assert.match($("#pick-carlyle-neem .pick-detail").text(), /950 mg · 120/);
    assert.equal($("#pick-carlyle-neem img").attr("src"), "/img/favoritos/carlyle-neem-120.jpg");
    const links = new Set();
    const photos = new Set();
    cards.each((_, card) => {
      const photo = $(card).find("img");
      const src = photo.attr("src");
      assert.match(src, /^\/img\/favoritos\/[a-z0-9-]+\.jpg$/);
      assert.ok(statSync(new URL("../public" + src, import.meta.url)).size > 500);
      assert.ok(photo.attr("alt").includes($(card).find(".pick-name").text()));
      photos.add(src);
      const link = $(card).find("a.pick-buy");
      assert.equal(link.length, 1);
      assert.equal(link.text().trim(), lang === "es" ? "Comprar en Amazon" : "Buy on Amazon");
      assert.equal(link.attr("target"), "_blank");
      assert.match(link.attr("rel"), /sponsored/);
      assert.match(link.attr("rel"), /noopener/);
      const url = new URL(link.attr("href"));
      assert.equal(url.origin, "https://www.amazon.com");
      assert.deepEqual(url.searchParams.getAll("tag"), ["mariahesed-20"]);
      assert.match(url.pathname, /^\/dp\/[A-Z0-9]{10}$/);
      links.add(url.href);
    });
    assert.equal(links.size, cards.length);
    assert.equal(photos.size, cards.length);

    const home = load(renderStudioPage(template, lang, false));
    for (const selector of [".nav__links", ".menu__links", ".footer", ".favorites-preview"]) {
      assert.equal(home(selector + ' a[href="' + favoritesPaths[lang] + '"]').length, 1);
    }
    const preview = home(".favorites-preview .pick-buy");
    assert.equal(preview.length, 4);
    assert.match(home(".picks-more").text(), /41/);
    preview.each((_, link) => assert.ok(links.has(home(link).attr("href"))));
  });
}
