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
    assert.doesNotMatch(html, /muse\.ai|metaaiusercontent|data-service-price|data-booking-id/);
    const cards = $(".pick");
    assert.equal(cards.length, 42);
    assert.deepEqual($("[data-filter]").slice(1).toArray().map(el =>
      cards.filter('[data-group="' + $(el).attr("data-filter") + '"]').length), [18, 6, 4, 7, 7]);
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
      if (url.pathname === "/s") {
        assert.ok(["pick-delphyr", "pick-carlyle-neem"].includes(card.attribs.id));
        assert.ok(url.searchParams.get("k"));
        assert.ok($(card).find(".pick-note").text());
      } else assert.match(url.pathname, /^\/dp\/[A-Z0-9]{10}$/);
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
    preview.each((_, link) => assert.ok(links.has(home(link).attr("href"))));
  });
}
