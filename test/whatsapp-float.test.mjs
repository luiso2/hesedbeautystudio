import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { load } from "cheerio";
import { categories } from "../scripts/search-content.mjs";
import { categoryPage } from "../scripts/category-search-page.mjs";
import { renderStudioPage } from "../scripts/search-html.mjs";
import { woodTherapyPage } from "../scripts/wood-search-page.mjs";
import { withWhatsApp } from "../scripts/whatsapp-float.mjs";

const read = name => readFileSync(new URL("../" + name, import.meta.url), "utf8");

test("WhatsApp repeats after two seconds, keeps its rhythm during scroll and pauses for editing", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const listeners = {};
  const classes = new Set();
  const listen = (name, fn) => { listeners[name] = fn; };
  const chat = {
    offsetHeight: 52, offsetLeft: 320, offsetTop: 776,
    querySelector: () => ({ offsetWidth: 148 }),
    style: { setProperty() {} },
    classList: { add: c => classes.add(c), remove: c => classes.delete(c), toggle() {} },
  };
  const reduced = { matches: false, addEventListener: listen };
  const document = { querySelector: () => chat, querySelectorAll: () => [], addEventListener: listen };
  runInNewContext(read("public/whatsapp-float.js"), {
    window: { addEventListener: listen }, document, innerHeight: 844,
    matchMedia: () => reduced, setTimeout, clearTimeout,
  });
  const tick = (ms, expected) => {
    t.mock.timers.tick(ms);
    assert.equal(classes.has("is-inviting"), expected);
  };
  listeners.pageshow();
  tick(200, true);
  listeners.scroll();
  tick(4800, false);
  listeners.scroll();
  tick(1999, false);
  tick(1, true);
  const edit = { target: { matches: () => true } };
  listeners.focusin(edit);
  tick(10000, false);
  listeners.focusout(edit);
  tick(200, true);
  reduced.matches = true;
  listeners.change();
  tick(200, true);
  tick(4800, false);
  tick(2000, false);
});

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
