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

const discounted = price => Math.round(price * 85) / 100;

test('home, category pages and structured offers show 15% off every published price in both languages', () => {
  const root = new URL('../', import.meta.url);
  execFileSync(process.execPath, ['scripts/build-search-pages.mjs'], { cwd: fileURLToPath(root) });
  const template = readFileSync(new URL('index.html', root), 'utf8');
  for (const lang of ['es', 'en']) {
    const home = load(renderStudioPage(template, lang, false));
    const offer = home('#studio-offer');
    assert.doesNotMatch(offer.text(), /Black Friday|Cyber Monday|US\$50|facial/i);
    assert.match(offer.text(), lang === 'en' ? /off all products/i : /de descuento en todos los productos/i);
    const link = offer.find('[data-offer-book]');
    assert.equal(link.length, 1);
    assert.equal(link.attr('href'), (lang === 'en' ? '/en/book' : '/reservar') + '?category=all');
    assert.equal(offer.find('.holiday-offer__amount').text(), '15');
    assert.doesNotMatch(home('body').text(), /30%|−0%|0% (off|de descuento)/);
    for (const category of categories) {
      const page = load(readFileSync(new URL('public' + categoryPaths(category)[lang] + '.html', root), 'utf8'));
      const graph = JSON.parse(page('script[type="application/ld+json"]').text());
      const list = graph['@graph'].find(node => node['@type'] === 'CollectionPage').mainEntity.itemListElement;
      const services = catalog.filter(service => service.category === category.id);
      assert.deepEqual(list.map(({ item }) => item['@id'].split('#').pop()), services.map(s => s.id));
      for (const [index, service] of services.entries()) {
        const { id } = service;
        const card = home(`[data-booking-id="${id}"]`);
        const row = page('article[id="' + id + '"]');
        const options = service.options || [service];
        const regular = options.filter(o => o.price != null).map(o => o.price);
        for (const element of [row, card]) {
          const prices = element.find('[data-service-price]');
          // The home waxing card also advertises the lowest available price above its list.
          const amounts = element === card && id === 'depilacion-cera' ? [Math.min(...regular), ...regular] : regular;
          assert.deepEqual(prices.map((_, el) => Number(page(el).attr('data-service-price'))).get(), amounts, id);
          prices.each((i, el) => {
            const price = page(el);
            assert.equal(price.find('del').text(), 'US$' + amounts[i]);
            assert.equal(Number(price.find('b').text().slice(3)), discounted(amounts[i]));
            assert.equal(price.find('small').text(), '−15%');
          });
          if (options.some(o => o.price == null)) assert.match(element.text(), /(?:Consultar|Ask).*?\(−15%\)/i);
        }
        const offers = list[index].item.offers;
        assert.deepEqual(offers.map(o => o.price ?? o.priceSpecification.minPrice), regular.map(discounted));
      }
    }
  }
});

test('checkout applies the offer once per option and leaves quoted prices open', () => {
  for (const service of catalog) {
    for (const option of service.options || [service]) {
      const selection = { serviceId: service.id, optionId: service.options ? option.id : '' };
      const [item] = resolveCart([selection]);
      assert.equal(item.discountPercent, 15);
      assert.equal(item.basePrice, option.price);
      const expected = option.price == null ? null : discounted(option.price);
      assert.equal(item.price, expected);
      const totals = cartTotals([item]);
      const deposit = expected == null ? 4000 : Math.min(4000, Math.round(expected * 100));
      assert.equal(totals.depositCents, deposit);
      assert.equal(totals.paymentTotalCents, option.from || expected == null ? deposit : Math.round(expected * 100));
    }
  }
});
