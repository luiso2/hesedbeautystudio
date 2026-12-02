import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { load } from 'cheerio';
import { categories } from '../scripts/search-content.mjs';
import { categoryPaths, renderStudioPage } from '../scripts/search-html.mjs';
import catalog from '../src/booking-catalog.json' with { type: 'json' };

test('published ES and EN prices, including structured offers, agree with facial-only pricing', () => {
  const root = new URL('../', import.meta.url);
  execFileSync(process.execPath, ['scripts/build-search-pages.mjs'], { cwd: fileURLToPath(root) });
  const template = readFileSync(new URL('index.html', root), 'utf8');
  const facialPrices = {
    'facial-deep-clean': 106.25, 'salmon-dna': 187, 'skin-rejuvenation': 127.50,
    'facial-detox': 106.25, 'yoga-facial': 80.75, 'delux-facial': 157.25,
  };
  for (const lang of ['es', 'en']) {
    const home = load(renderStudioPage(template, lang, false));
    const offer = home('#facial-offer');
    assert.doesNotMatch(offer.text(), /Black Friday|Cyber Monday|30%|US\$50/i);
    assert.equal(offer.find('.holiday-offer__book').attr('href'),
      (lang === 'en' ? '/en/book' : '/reservar') + '?category=facial');
    for (const category of categories) {
      const page = load(readFileSync(new URL('public' + categoryPaths(category)[lang] + '.html', root), 'utf8'));
      const graph = JSON.parse(page('script[type="application/ld+json"]').text());
      const list = graph['@graph'].find(node => node['@type'] === 'CollectionPage').mainEntity.itemListElement;
      for (const { item } of list) {
        const id = item['@id'].split('#').pop();
        const service = catalog.find(entry => entry.id === id);
        const card = home(`[data-booking-id="${id}"]`);
        const row = page('article[id="' + id + '"]');
        if (service.category === 'facial') {
          for (const element of [row, card]) {
            assert.equal(element.find('[data-service-price] del').text(), 'US$' + service.price);
            assert.equal(Number(element.find('[data-service-price] b').text().slice(3)), facialPrices[id]);
            assert.equal(element.find('[data-service-price] small').text(), '−15%');
          }
        } else {
          assert.equal(card.find('[data-service-price] del').length + row.find('[data-service-price] del').length, 0);
        }
        const expected = (service.options || [service]).filter(o => o.price != null)
          .map(o => facialPrices[id] ?? o.price);
        assert.deepEqual(item.offers.map(o => o.price ?? o.priceSpecification.minPrice), expected);
      }
    }
  }
});
