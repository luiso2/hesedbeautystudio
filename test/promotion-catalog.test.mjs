import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { load } from 'cheerio';
import { categories } from '../scripts/search-content.mjs';
import { categoryPaths, renderStudioPage } from '../scripts/search-html.mjs';
import catalog from '../src/booking-catalog.json' with { type: 'json' };
import { resolveCart, cartTotals } from '../src/booking-cart.js';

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
    const link = offer.find('[data-offer-book]');
    assert.equal(link.length, 1);
    assert.equal(link.attr('href'), (lang === 'en' ? '/en/book' : '/reservar') + '?category=facial');
    assert.equal(offer.find('.holiday-offer__amount').text(), '15');
    assert.doesNotMatch(home('body').text(), /30%|−0%|0% (off|de descuento)/);
    assert.equal(home('[data-service-price] del').length, Object.keys(facialPrices).length);
    for (const category of categories) {
      const page = load(readFileSync(new URL('public' + categoryPaths(category)[lang] + '.html', root), 'utf8'));
      const graph = JSON.parse(page('script[type="application/ld+json"]').text());
      const list = graph['@graph'].find(node => node['@type'] === 'CollectionPage').mainEntity.itemListElement;
      for (const { item } of list) {
        const id = item['@id'].split('#').pop();
        const service = catalog.find(entry => entry.id === id);
        const card = home(`[data-booking-id="${id}"]`);
        const row = page('article[id="' + id + '"]');
        const rate = service.category === 'facial' ? 15 : 0;
        for (const element of [row, card]) {
          element.find('[data-service-price]').each((_, el) => {
            const price = page(el);
            const regular = Number(price.attr('data-service-price'));
            if (!rate) {
              assert.equal(price.text(), 'US$' + regular);
              assert.equal(price.find('del, b, small').length, 0);
              return;
            }
            assert.equal(price.find('del').text(), 'US$' + regular);
            assert.equal(Number(price.find('b').text().slice(3)), Math.round(regular * (100 - rate)) / 100);
            assert.equal(price.find('small').text(), '−' + rate + '%');
          });
          if (!rate) assert.doesNotMatch(element.text(), /%/);
          if (!service.options && service.price == null) assert.match(element.text(), /Consultar|Ask/i);
        }
        const expected = (service.options || [service]).filter(o => o.price != null)
          .map(o => facialPrices[id] ?? o.price);
        assert.deepEqual(item.offers.map(o => o.price ?? o.priceSpecification.minPrice), expected);
      }
    }
  }
});

test('four fixed Fibroblast prices match the page, schema, and checkout in both languages', () => {
  const service = catalog.find(item => item.id === 'fibroblast-plasma');
  const expected = new Map([['nasolabial-folds',150],['upper-lip-lines',150],['nasal-columella',150],['two-small-facial-areas',250]]);
  for (const path of ['tratamientos/fibroblast', 'en/treatments/fibroblast']) {
    const lang = path.startsWith('en/') ? 'en' : 'es';
    const page = load(readFileSync(new URL(`../public/${path}.html`, import.meta.url), 'utf8'));
    const graph = JSON.parse(page('script[type="application/ld+json"]').text());
    const offers = graph['@graph'].find(node => node['@type'] === 'CollectionPage').mainEntity.itemListElement
      .find(({item}) => item['@id'].endsWith('#fibroblast-plasma')).item.offers;
    for (const [id, amount] of expected) {
      const title = service.options.find(option => option.id === id).name[lang];
      const cell = page('#fibroblast-plasma dt').filter((_, dt) => page(dt).text() === title).next('dd');
      assert.equal(cell.text(), 'US$' + amount);
      assert.equal(cell.find('del,small').length, 0);
      assert.equal(offers.find(entry => entry.name === title).price, amount);
      const totals = cartTotals(resolveCart([{serviceId:service.id, optionId:id}]));
      assert.equal(totals.paymentTotalCents, amount * 100);
      assert.equal(totals.depositCents, 4000);
    }
    const regular = service.options.find(option => option.id === 'area-3').name[lang];
    assert.equal(page('#fibroblast-plasma dt').filter((_, dt) => page(dt).text() === regular).next('dd').text(), 'US$200');
  }
});
