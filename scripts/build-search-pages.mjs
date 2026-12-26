import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { load } from "cheerio";
import { EN } from "../src/i18n.js";
import { categories } from "./search-content.mjs";
import { woodTherapyPage } from "./wood-search-page.mjs";
import { booking, categoryPaths, domain, home, woodPaths } from "./search-html.mjs";
import { categoryPage } from "./category-search-page.mjs";
import { favoritesPaths } from "./favorites.mjs";
import { favoritesPage } from "./favorites-page.mjs";

const root = new URL("../", import.meta.url);
const output = new URL("public/", root);
const source = load(await readFile(new URL("index.html", root), "utf8"));
const descriptions = new Map(source("[data-booking-id]").toArray().map(card => {
  const text = source(card).find(".card__body > p[data-i18n]:not(.card__eyebrow):not(.card__price)").first();
  return [source(card).attr("data-booking-id"), { es: text.text().trim(), en: EN[text.attr("data-i18n")] }];
}));
await mkdir(new URL("en/", root), { recursive: true });
for (const [src, dst] of [["index.html", "en/index.html"], ["reservar.html", "en/book.html"]]) {
  await copyFile(new URL(src, root), new URL(dst, root));
}
const urls = [...Object.values(home), ...Object.values(booking)];
for (const lang of ["es", "en"]) {
  for (const category of categories) {
    const path = categoryPaths(category)[lang];
    const file = new URL("." + path + ".html", output);
    await mkdir(new URL("./", file), { recursive: true });
    await writeFile(file, categoryPage(category, lang, descriptions));
    urls.push(path);
  }
  const woodPath = woodPaths[lang];
  const woodFile = new URL("." + woodPath + ".html", output);
  await mkdir(new URL("./", woodFile), { recursive: true });
  await writeFile(woodFile, woodTherapyPage(lang));
  urls.push(woodPath);
  const favoritesPath = favoritesPaths[lang];
  await writeFile(new URL("." + favoritesPath + ".html", output), favoritesPage(lang));
  urls.push(favoritesPath);
}
await writeFile(new URL("sitemap.xml", output),
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map(path => `  <url><loc>${domain}${path}</loc></url>`).join("\n")}\n</urlset>\n`);
