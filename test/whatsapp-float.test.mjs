import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { load } from "cheerio";
import { categories } from "../scripts/search-content.mjs";
import { categoryPage } from "../scripts/category-search-page.mjs";
import { renderStudioPage } from "../scripts/search-html.mjs";
import { woodTherapyPage } from "../scripts/wood-search-page.mjs";
import { withWhatsApp } from "../scripts/whatsapp-float.mjs";

const read = name => readFileSync(new URL("../" + name, import.meta.url), "utf8");

for (const lang of ["es", "en"]) {
  test(`${lang}: the same working WhatsApp link and chat label appear on every public treatment page`, () => {
    const pages = [
      renderStudioPage(read("index.html"), lang, false),
      renderStudioPage(read("reservar.html"), lang, true),
      ...categories.map(category => categoryPage(category, lang, new Map())),
      woodTherapyPage(lang),
    ];
    if (lang === "es") pages.push(withWhatsApp(read("resena.html"), lang));
    for (const html of pages) {
      const $ = load(html);
      const link = $("body > a.wa-float");
      assert.equal(link.length, 1);
      const url = new URL(link.attr("href"));
      assert.equal(url.origin + url.pathname, "https://wa.me/13048505513");
      assert.equal(url.searchParams.get("text"), "Hola, quiero información y agendar una cita en María Hesed");
      assert.equal(link.attr("target"), "_blank");
      assert.match(link.attr("rel"), /noopener/);
      assert.equal(link.attr("aria-label"), lang === "es" ? "Reservar aquí por WhatsApp" : "Book here via WhatsApp");
      assert.equal(link.find(".wa-message").text(), lang === "es" ? "Reservar aquí" : "Book here");
      assert.equal(link.find(".wa-typing i").length, 3);
      assert.equal($('link[href="/whatsapp-float.css"]').length, 1);
      assert.equal($('script[defer][src="/whatsapp-float.js"]').length, 1);
    }
  });
}
