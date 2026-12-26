import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { load } from 'cheerio';
import { runInNewContext } from 'node:vm';
import { categories } from '../scripts/search-content.mjs';
import { booking, categoryPaths, home, renderStudioPage, woodPaths } from '../scripts/search-html.mjs';
import { categoryPage } from '../scripts/category-search-page.mjs';
import { woodTherapyPage } from '../scripts/wood-search-page.mjs';
import { STUDIO_PHONE_DIGITS, STUDIO_PHONE_E164, STUDIO_PHONE_SCHEMA, studioWhatsApp, whatsappLabel } from '../src/site-contact.js';
import { EN } from '../src/i18n.js';
import { translations } from '../src/booking-translations.js';
import { bookingMessage } from '../src/booking-mail.js';

const root = new URL('../', import.meta.url);
const homeSource = readFileSync(new URL('index.html',root),'utf8');
const bookingSource = readFileSync(new URL('reservar.html',root),'utf8');
const reviewSource = readFileSync(new URL('resena.html',root),'utf8');
const source=load(homeSource);
const descriptions=new Map(source('[data-booking-id]').toArray().map(card=>{
  const text=source(card).find('.card__body > p[data-i18n]:not(.card__eyebrow):not(.card__price)').first();
  return [source(card).attr('data-booking-id'),{es:text.text().trim(),en:EN[text.attr('data-i18n')]}];
}));
const pages = [
  ...['es','en'].flatMap(lang=>[
    [home[lang],renderStudioPage(homeSource,lang,false),true],
    [booking[lang],renderStudioPage(bookingSource,lang,true),false],
    ...categories.map(category=>[categoryPaths(category)[lang],categoryPage(category,lang,descriptions),true]),
    [woodPaths[lang],woodTherapyPage(lang),true],
  ]),
  ['/resena',reviewSource,false],
];
for(const [path,html,hasSchema] of pages){
  test(`owner-confirmed public contact and no visible Merktop credit: ${path}`,()=>{
    const $=load(html);
    assert.equal($('.wa-float').length,1);
    const links=$('a[href^="https://wa.me/"]').toArray().map(el=>$(el).attr('href'));
    assert.ok(links.length>=1);
    for(const link of links){
      const url=new URL(link);assert.equal(url.hostname,'wa.me');assert.equal(url.pathname,'/'+STUDIO_PHONE_DIGITS);
      assert.equal(link,studioWhatsApp());
    }
    const cta=$('.wa-float');
    assert.equal(cta.attr('aria-label'),path.startsWith('/en/')?'Chat on WhatsApp':'Chatear por WhatsApp');assert.equal(cta.attr('target'),'_blank');
    assert.match(cta.attr('rel'),/noopener/);assert.equal(cta.find('svg').attr('aria-hidden'),'true');
    for(const el of $('a[href^="tel:"]').toArray())assert.equal($(el).attr('href'),'tel:'+STUDIO_PHONE_E164);
    assert.equal($('footer a[href="https://www.merktop.com"], .footer__powered').length,0);
    assert.doesNotMatch(html,/17867095791|786[- )]709[- ]5791/);
    if(hasSchema){
      const graph=JSON.parse($('script[type="application/ld+json"]').text())['@graph'];
      const studio=graph.find(n=>n['@type']==='BeautySalon');
      assert.equal(studio.telephone,STUDIO_PHONE_SCHEMA);
    }
    if(path==='/resena')assert.equal($('meta[name="robots"]').attr('content'),'noindex,follow');
  });
}
test('the personalized post-request WhatsApp URL only changes the destination, not the message or payment flow',()=>{
  const message='Fictitious request\nReference: TEST-123 & 50%';
  const url=new URL(studioWhatsApp(message));
  assert.equal(url.pathname,'/'+STUDIO_PHONE_DIGITS);
  assert.equal(url.searchParams.get('text'),message);
  const code=readFileSync(new URL('src/reservar.js',root),'utf8');
  assert.match(code,/\$\("#booking-whatsapp"\)\.href = studioWhatsApp\(message\)/);
  assert.match(code,/window\.location\.assign\(result\.payment_url\)/);
  assert.doesNotMatch(code,/17867095791/);
  assert.match(homeSource,/https:\/\/payments\.merktop\.com\/gift\//);
  assert.doesNotMatch(EN['gift.secure'],/Merktop|Stripe/);
  for (const lang of ['es','en']) assert.doesNotMatch(translations[lang].depositLead,/Merktop/);
});
test('the floating contact preserves safe-area, modal, focus and reduced-motion controls',()=>{
  const common=readFileSync(new URL('src/refinement.css',root),'utf8');
  const catalogCss=readFileSync(new URL('public/catalogo.css',root),'utf8');
  for(const css of [common,catalogCss]){
    assert.match(css,/\.wa-float:focus-visible/);
    assert.match(css,/safe-area-inset-right/);
    assert.match(css,/prefers-reduced-motion: reduce/);
  }
  assert.match(common,/body:has\(\.service-picker\[open\]\) \.wa-float\s*\{[^}]*pointer-events: none/);
  assert.match(common,/\.booking-page \.booking-add--summary\s*\{\s*width: calc\(100% - 56px\)/);
});

test('customer email contact link uses confirmed number without changing recipients or staff dashboard',()=>{
  const env={BOOKING_MAIL_FROM:'studio@fixture.invalid',BOOKING_STUDIO_EMAIL:'admin@fixture.invalid'};
  const job={kind:'paid',audience:'customer',customer_email:'customer@fixture.invalid',amount_cents:4000,terms_json:'{"language":"en"}'};
  const customer=bookingMessage(job,env),studio=bookingMessage({...job,audience:'studio'},env);
  assert.deepEqual(customer.to,[job.customer_email]);assert.equal(customer.reply_to,env.BOOKING_STUDIO_EMAIL);
  assert.match(customer.html,/href="https:\/\/wa.me\/13048505513"/);assert.match(customer.text,/https:\/\/wa.me\/13048505513/);
  assert.doesNotMatch(customer.text,/17867095791/);assert.match(customer.text,/US\$40.00/);
  assert.deepEqual(studio.to,[env.BOOKING_STUDIO_EMAIL]);assert.equal(studio.reply_to,job.customer_email);
  assert.match(studio.text,/https:\/\/payments.merktop.com\//);
  assert.doesNotMatch(studio.text,/wa.me\//);
});

// Execute the actual in-page language transition with only its unrelated UI
// rendering collaborators stubbed. The contact element is the rendered HTML.
test('booking language switch updates the accessible WhatsApp name in both directions',()=>{
  const $html=load(renderStudioPage(bookingSource,'es',true));
  const code=readFileSync(new URL('src/reservar.js',root),'utf8');
  const source=code.slice(code.indexOf('function setLang(next, save = false)'),code.indexOf('\n$$("[data-lang]").forEach((button) =>\n  button.addEventListener'));
  assert.ok(source.startsWith('function setLang(') && source.trimEnd().endsWith('}'));
  const label=()=>$html('.wa-float').attr('aria-label');
  const href=$html('.wa-float').attr('href');
  const element={setAttribute:(key,value)=>$html('.wa-float').attr(key,value)};
  const canonical={href:'https://mariahesed.com/reservar'};
  const document={
    documentElement:{lang:'es'},
    querySelector:selector=>selector.includes('hreflang')?{href:selector.includes('"en"')?'https://mariahesed.com/en/book':'https://mariahesed.com/reservar'}:canonical,
    querySelectorAll:()=>[],
  };
  const stub={setAttribute(){},placeholder:''};
  const context={document,lang:'es',URL,location:{search:'?service=facial-deep-clean',hash:'#booking'},
    history:{replaceState(){},state:{}},translations,bookingTerms:{es:{},en:{}},tr:key=>key,
    $:selector=>selector==='.wa-float'?element:stub,$$:()=>[],renderCategories(){},renderServices(){},updateSummary(){},step:1,localStorage:{setItem(){}},
    whatsappLabel};
  runInNewContext(source,context);
  for (const [lang,expected] of [['en','Chat on WhatsApp'],['es','Chatear por WhatsApp'],['en','Chat on WhatsApp']]){
    context.setLang(lang,true);
    assert.equal(document.documentElement.lang,lang);
    assert.equal(label(),expected);
    assert.equal($html('.wa-float').attr('href'),href);
  }
});
