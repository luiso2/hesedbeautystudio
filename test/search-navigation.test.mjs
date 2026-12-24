import { strict as assert } from "node:assert";
import test from "node:test";
import { load } from "cheerio";
import { categories } from "../scripts/search-content.mjs";
import { categoryPage } from "../scripts/category-search-page.mjs";
import { woodTherapyPage } from "../scripts/wood-search-page.mjs";
import { catalogNavigation } from "../scripts/search-navigation.mjs";
import { booking, categoryPaths, domain, home, woodPaths } from "../scripts/search-html.mjs";
import { servicePricing } from "../src/promotion.js";
import catalog from "../src/booking-catalog.json" with { type: "json" };

const otherLanguage=lang=>lang==="en"?"es":"en";
for (const lang of ["es","en"]) {
  const paths=categories.map(c=>categoryPaths(c)[lang]).concat(woodPaths[lang]);
  const bodyPath=categoryPaths(categories.find(c=>c.id==="corporal"))[lang];
  for (const entry of [...categories,{id:"wood"}]) {
    test(`${lang} ${entry.id}: navigable, localized path matches structured breadcrumbs`,()=>{
      const wood=entry.id==="wood",canonical=wood?woodPaths[lang]:categoryPaths(entry)[lang];
      const $=load(wood?woodTherapyPage(lang):categoryPage(entry,lang,new Map()));
      const opposite=otherLanguage(lang);
      const alternate=wood?woodPaths[opposite]:categoryPaths(entry)[opposite];
      assert.equal($("html").attr("lang"),lang);
      assert.equal($('link[rel="canonical"]').attr("href"),domain+canonical);
      assert.equal($(`link[hreflang="${opposite}"]`).attr("href"),domain+alternate);
      assert.equal($("nav.catalog-trail").length,1);
      assert.equal($("nav.catalog-links").length,1);
      assert.equal($("nav.catalog-trail").attr("aria-label"),lang==="en"?"Breadcrumb":"Ruta de navegación");
      const visible=$(".catalog-trail li").map((_,e)=>({name:$(e).text(),path:$(e).find("a").attr("href")??canonical})).get();
      assert.deepEqual(visible.map(n=>n.path),wood?[home[lang],bodyPath,canonical]:[home[lang],canonical]);
      assert.equal($(".catalog-trail [aria-current=page]").length,1);
      assert.equal($(".catalog-trail a[aria-current=page]").length,0);
      const graph=JSON.parse($('script[type="application/ld+json"]').text())["@graph"];
      const crumbs=graph.filter(node=>node["@type"]==="BreadcrumbList");
      assert.equal(crumbs.length,1);
      assert.equal(crumbs[0]["@id"],domain+canonical+"#breadcrumb");
      assert.deepEqual(crumbs[0].itemListElement.map((n,i)=>({name:n.name,path:n.item.slice(domain.length),position:n.position})),visible.map((n,i)=>({...n,position:i+1})));
      const collection=graph.find(node=>node["@type"]==="CollectionPage");
      if (!wood) assert.equal(collection.breadcrumb["@id"],crumbs[0]["@id"]);
      assert.deepEqual($(".catalog-links a").map((_,e)=>$(e).attr("href")).get().sort(),paths.filter(p=>p!==canonical).sort());
      assert.ok($(".catalog-links a").toArray().every(e=>$(e).text().trim() && !$(e).attr("href").includes("?")));
      if(wood) {
        const treatment=catalog.find(item=>item.id==="maderoterapia-corporal");
        const service=graph.find(node=>node["@type"]==="Service");
        assert.equal(service.offers.price,servicePricing(treatment.price).price);
        assert.equal($("a.book").attr("href"),booking[lang]+"?service="+treatment.id);
      } else {
        const services=catalog.filter(item=>item.category===entry.id);
        assert.deepEqual($(".services article").map((_,e)=>$(e).attr("id")).get(),services.map(s=>s.id));
        assert.deepEqual($(".services a.book").map((_,e)=>$(e).attr("href")).get(),services.map(s=>booking[lang]+"?service="+s.id));
        assert.equal($(".services article").length,collection.mainEntity.itemListElement.length);
      }
    });
  }
}
test("unknown catalog IDs are not converted into invented SEO paths",()=>{
  assert.throws(()=>catalogNavigation("es","invented"),/Unknown catalog page/);
});
