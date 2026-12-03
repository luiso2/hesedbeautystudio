import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { load } from 'cheerio';
import { categories } from '../scripts/search-content.mjs';
import { categoryPaths, renderStudioPage } from '../scripts/search-html.mjs';
import catalog from '../src/booking-catalog.json' with { type: 'json' };

test('published ES and EN prices, including structured offers, reflect the correct rate for every service', () => {
  const root = new URL('../', import.meta.url);
  execFileSync(process.execPath, ['scripts/build-search-pages.mjs'], { cwd: fileURLToPath(root) });
  const template = readFileSync(new URL('index.html', root), 'utf8');
  const facialPrices = {
    'facial-deep-clean': 106.25, 'salmon-dna': 187, 'skin-rejuvenation': 127.50,
    'facial-detox': 106.25, 'yoga-facial': 80.75, 'delux-facial': 157.25,
  };
  for (const lang of ['es', 'en']) {
    const home = load(renderStudioPage(template, lang, false));
    const offer = home('#studio-offer');
    assert.doesNotMatch(offer.text(), /Black Friday|Cyber Monday|US\$50/i);
    for (const [group, rate] of [['facial', 15], ['otros', 30]]) {
      const link = offer.find(`[data-offer-book="${group}"]`);
      assert.equal(link.attr('href'), (lang === 'en' ? '/en/book' : '/reservar') + '?category=' + group);
      assert.equal(link.find('strong').text(), rate + '%');
    }
    for (const category of categories) {
      const page = load(readFileSync(new URL('public' + categoryPaths(category)[lang] + '.html', root), 'utf8'));
      const graph = JSON.parse(page('script[type="application/ld+json"]').text());
      const list = graph['@graph'].find(node => node['@type'] === 'CollectionPage').mainEntity.itemListElement;
      for (const { item } of list) {
        const id = item['@id'].split('#').pop();
        const service = catalog.find(entry => entry.id === id);
        const card = home(`[data-booking-id="${id}"]`);
        const row = page('article[id="' + id + '"]');
        const rate = service.category === 'facial' ? 15 : 30;
        for (const element of [row, card]) {
          element.find('[data-service-price]').each((_, el) => {
            const price = page(el);
            const regular = Number(price.attr('data-service-price'));
            assert.equal(price.find('del').text(), 'US$' + regular);
            assert.equal(Number(price.find('b').text().slice(3)), Math.round(regular * (100 - rate)) / 100);
            assert.equal(price.find('small').text(), '−' + rate + '%');
          });
          if (!service.options && service.price == null) assert.match(element.text(), /30%/);
        }
        const expected = (service.options || [service]).filter(o => o.price != null)
          .map(o => facialPrices[id] ?? Math.round(o.price * 70) / 100);
        assert.deepEqual(item.offers.map(o => o.price ?? o.priceSpecification.minPrice), expected);
      }
    }
  }
});
