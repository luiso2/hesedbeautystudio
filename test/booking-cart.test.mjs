import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { servicePricing } from '../src/promotion.js';
import { flushBookingMail } from '../src/booking-mail.js';
import worker from '../src/worker.js';
import { resolveCart, cartTotals } from '../src/booking-cart.js';
import { TERMS_VERSION, bookingTerms } from '../src/booking-terms.js';
import links from '../src/payment-links.json' with {type:'json'};
import catalog from '../src/booking-catalog.json' with {type:'json'};

function setup() {
  const db = new DatabaseSync(':memory:');
  for (const file of ['0001_booking_requests','0002_booking_deposit','0002_merktop_deposits','0003_multi_service_reviews','0004_google_review_link','0005_booking_terms','0008_booking_mail','0009_review_attendance']) db.exec(readFileSync(new URL(`../migrations/${file}.sql`, import.meta.url),'utf8'));
  const env = { BOOKING_ADMIN_TOKEN:'test-admin', MERKTOP_SITE_READ_KEY:'test-read', MERKTOP_WEBHOOK_SECRET:'test-secret',
    BOOKINGS_DB:{async batch(statements){const results=[]; for(const stmt of statements) results.push(await stmt.run()); return results;},prepare(sql){const stmt=db.prepare(sql);let args=[];const api={bind(...values){args=values;return api},async first(){return stmt.get(...args)||null},async all(){return {results:stmt.all(...args)}},async run(){return {meta:{changes:Number(stmt.run(...args).changes)}}}};return api}} };
  return {db,env};
}
const base='https://mariahesed.com';
const req=(path,body,admin=false,method='POST',reviewProtocol=false)=>new Request(base+path,{method,headers:{'Content-Type':'application/json',Origin:base,...(admin?{Authorization:'Bearer test-admin'}:{}),...(reviewProtocol?{'X-Hesed-Review-Protocol':'attendance-v1'}:{})},body:body===undefined?undefined:JSON.stringify(body)});
const fields={date:new Date(Date.now()+86400000).toISOString().slice(0,10),time:'10:00',name:'Test Client',phone:'2025550123',email:'client@example.org',consent:'on',terms:{version:TERMS_VERSION,language:'es',general:true}};
function mockConfig() {
  const link = (id, description, price, reservationMode) => ({
    link_id: id, description, deposit_amount: reservationMode ? 4000 : Math.min(4000,price*100), total_amount: reservationMode ? 4000 : price * 100,
    currency: 'usd', reservation_mode: reservationMode, pay_url: `https://payments.merktop.com/pay/d/${id}`,
  });
  const services = [link(links['massage-package'], 'Paquete de masajes (6 sesiones o más)', null, true)];
  for (const service of catalog) {
    for (const entry of service.options || [service]) {
      const id = links[service.options ? `${service.id}/${entry.id}` : service.id];
      if (id) services.push(link(id, service.name.es, entry.price, entry.price == null || !!entry.from));
    }
  }
  return Response.json({
    business: { id: 'aaeee082-a486-4bee-a1f2-c736d45e6a10', merchant_ready: true, bookings_paused: false },
    catalog: { services },
  });
}
async function eventRequest(id,link,paid,total){const timestamp=Math.floor(Date.now()/1000);const event={id:'evt_'+'b'.repeat(32),type:'deposit.paid',created:timestamp,data:{ref:id,link_id:link,deposit_id:'dep-test',currency:'usd',amount_paid:paid,amount_total:total}};const body=JSON.stringify(event);const sig=createHmac('sha256','test-secret').update(`${timestamp}.${body}`).digest('hex');return new Request(base+'/api/merktop/webhook',{method:'POST',headers:{'merktop-event-id':event.id,'merktop-signature':`t=${timestamp},v1=${sig}`},body})}

test('cart rejects forged IDs, missing zones, duplicates and oversized requests; ignores client prices',()=>{
  const item={serviceId:'facial-detox',price:1};assert.equal(resolveCart([item])[0].price,106.25);
  for(const invalid of [[],[null],[{serviceId:'fake'}],[{serviceId:'fibroblast-plasma'}],[item,item],Array(13).fill(item)]) assert.throws(()=>resolveCart(invalid));
  assert.equal(resolveCart([{serviceId:'fibroblast-plasma',optionId:'area-1'},{serviceId:'fibroblast-plasma',optionId:'area-3'}]).length,2);
  assert.equal(cartTotals(resolveCart([item,{serviceId:'salmon-dna'}])).depositCents,8000);
});
test('multi-service booking stores authoritative snapshot and signs exact combined payment; webhook requires combined amount',async(t)=>{
  const {db,env}=setup();const original=globalThis.fetch;globalThis.fetch=async()=>mockConfig();
  try {
    const response=await worker.fetch(req('/api/bookings',{...fields,items:[{serviceId:'facial-detox',price:1},{serviceId:'salmon-dna'}]}),env);
    assert.equal(response.status,201);const booking=await response.json();const url=new URL(booking.payment_url);
    assert.equal(booking.deposit_cents,8000);assert.equal(url.searchParams.get('tot'),'29325');
    const canonical=`v2.0.0.${links['facial-detox']}.8000.29325.${url.searchParams.get('desc')}`;
    assert.equal(url.searchParams.get('sig'),createHmac('sha256','test-secret').update(canonical).digest('hex'));
    const row=db.prepare('SELECT * FROM booking_requests WHERE id=?').get(booking.id);
    assert.equal(JSON.parse(row.items_json).length,2);assert.equal(row.price_cents,29325);assert.equal(row.status,'pending');
    assert.equal((await worker.fetch(await eventRequest(booking.id,row.merktop_link_id,4000,29325),env)).status,422);
    assert.equal((await worker.fetch(await eventRequest(booking.id,row.merktop_link_id,8000,29325),env)).status,200);
    assert.equal(db.prepare('SELECT payment_status FROM booking_requests WHERE id=?').get(booking.id).payment_status,'paid');
  } finally{globalThis.fetch=original;db.close()}
});
test('mixed quoted/from-price services collect per-service deposits without asserting a final balance',async()=>{
  const {db,env}=setup();const original=globalThis.fetch;globalThis.fetch=async()=>mockConfig();
  try{const response=await worker.fetch(req('/api/bookings',{...fields,items:[{serviceId:'facial-detox'},{serviceId:'fibroblast-parpado'}]}),env);assert.equal(response.status,201);const b=await response.json();const u=new URL(b.payment_url);assert.equal(u.searchParams.get('dep'),'8000');assert.equal(u.searchParams.get('tot'),'8000');const row=db.prepare('SELECT * FROM booking_requests WHERE id=?').get(b.id);assert.equal(row.price_cents,null);assert.equal(row.price_from,1)}finally{globalThis.fetch=original;db.close()}
});
test('the deposit never exceeds the final price, including all waxing areas', async t => {
  for (const service of catalog) for (const entry of service.options || [service]) {
    if (entry.price == null) continue;
    const item = resolveCart([{ serviceId: service.id, ...(service.options ? { optionId: entry.id } : {}) }])[0];
    const totals = cartTotals([item]);
    assert.equal(totals.depositCents, Math.min(4000, Math.round(item.price * 100)));
    assert.ok(totals.depositCents <= totals.paymentTotalCents);
  }
  const { db, env } = setup();
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => mockConfig();
    const wax = {serviceId:'depilacion-cera',optionId:'area-2'};
    for (const [items,dep,total] of [[[wax],850,850], [[wax,{serviceId:'facial-detox'}],4850,11475]]) {
      const r = await worker.fetch(req('/api/bookings', {...fields,items}),env);
      assert.equal(r.status,201);
      const url = new URL((await r.json()).payment_url);
      assert.equal(url.pathname, '/pay/d/'+links['depilacion-cera/area-2']);
      assert.equal(+url.searchParams.get('dep'),dep);
      assert.equal(+url.searchParams.get('tot'),total);
    }
  } finally { globalThis.fetch=original;db.close(); }
});
test('only the admin can enable a Google composer, which replaces local reviews and personal invitations', async () => {
  const { db, env } = setup();
  const settingsPath = '/api/admin/reviews';
  const publicSettings = async () => (await worker.fetch(req('/api/reviews', undefined, false, 'GET'), env)).json();
  const save = (review_url, admin = true) => worker.fetch(req(settingsPath, { review_url }, admin, 'PUT'), env);
  assert.equal((await publicSettings()).review_url, null);
  const link = 'https://g.page/r/test-fixture/review';
  assert.equal((await save(link, false)).status, 401);
  for (const invalid of ['https://example.com/review','https://g.page.example.org/r/test/review','https://g.page/r/test','https://g.page/r/test/../redirect']) {
    assert.equal((await save(invalid)).status, 400);
  }
  assert.equal((await save(link)).status, 200);
  assert.equal((await publicSettings()).review_url, link);
  assert.equal((await worker.fetch(req('/api/reviews', { rating: 5 }), env)).status, 410);
  const id = crypto.randomUUID();
  db.prepare("INSERT INTO booking_requests(id,service_id,service_name,requested_date,requested_time,customer_name,customer_phone,status) VALUES(?,?,?,'2020-01-01','10:00','Private Name','2025550999','confirmed')").run(id, 'facial-detox', 'Facial Detox');
  const complete = `/api/admin/bookings/${id}/complete`;
  assert.equal((await worker.fetch(req(complete, {}), env)).status, 401);
  assert.equal((await worker.fetch(req(complete, {}, true), env)).status,409);
  const result = await worker.fetch(req(complete, {attendance_revision:0}, true, 'POST', true), env);
  assert.equal((await result.json()).review_url, link);
  assert.equal((await worker.fetch(req(complete+'?attendance_revision=0', undefined, true, 'GET', true),env)).status,200);
  db.prepare("UPDATE booking_requests SET status='cancelled' WHERE id=?").run(id);
  assert.equal((await worker.fetch(req(complete+'?attendance_revision=0', undefined, true, 'GET', true),env)).status,409);
  assert.equal((await save('')).status, 200);
  assert.equal((await publicSettings()).review_url, null);
  db.close();
});

test('payment terms are required before creating a link or storing a booking', async () => {
  const { env, db } = setup();
  const cases = [
    ['facial-detox', undefined, 'terms_required'],
    ['facial-detox', { ...fields.terms, general: false }, 'terms_required'],
    ['facial-detox', { ...fields.terms, version: 'old' }, 'terms_version'],
    ['facial-detox', { ...fields.terms, language: 'unknown' }, 'terms_required'],
    ['brazilian-slim', fields.terms, 'terms_required'],
  ];
  try {
    for (const [serviceId, terms, error] of cases) {
      const items = [{ serviceId, massagePackage: serviceId === 'brazilian-slim' }];
      const result = await worker.fetch(req('/api/bookings', { ...fields, terms, items }), env);
      assert.equal(result.status, 400);
      assert.equal((await result.json()).error, error);
    }
    assert.equal(db.prepare('SELECT count(*) AS n FROM booking_requests').get().n, 0);
  } finally { db.close(); }
});

test('a single massage accepts general terms only, and only eligible services offer massage packages', () => {
  const offered = catalog.filter(service => service.offersMassagePackage).map(service => service.id);
  assert.deepEqual(offered, ['drenaje-linfatico-manual', 'brazilian-slim', 'maderoterapia-corporal',
    'metalterapia-sculpt', 'hesed-body-sculpt']);
  for (const serviceId of ['yoga-facial', 'radiofrecuencia-corporal', 'kinesio-body'])
    assert.throws(() => resolveCart([{ serviceId, massagePackage: true }]));
  assert.throws(() => resolveCart([{ serviceId: 'brazilian-slim', massagePackage: 'false' }]));
  assert.equal(resolveCart([{ serviceId: 'brazilian-slim' }])[0].price, 80.75);
});

test('quoted massage packages use the package deposit and store the exact terms in the accepted language', async () => {
  const { db, env } = setup();
  const original = globalThis.fetch;
  globalThis.fetch = async () => mockConfig();
  try {
    for (const language of ['es', 'en']) {
      const items = [{ serviceId: 'facial-detox' }, { serviceId: 'brazilian-slim', massagePackage: true }];
      const terms = { ...fields.terms, language, massagePackage: true };
      const response = await worker.fetch(req('/api/bookings', { ...fields, items, terms }), env);
      assert.equal(response.status, 201);
      const booking = await response.json();
      const url = new URL(booking.payment_url);
      assert.equal(url.pathname, '/pay/d/' + links['massage-package']);
      assert.equal(url.searchParams.get('dep'), '8000');
      assert.equal(url.searchParams.get('tot'), '8000');
      assert.match(url.searchParams.get('desc'), /Brazilian Slim · Paquete/);
      const row = db.prepare('SELECT * FROM booking_requests WHERE id=?').get(booking.id);
      assert.equal(row.price_cents, null);
      const saved = JSON.parse(row.terms_json);
      assert.equal(saved.version, TERMS_VERSION);
      assert.equal(saved.language, language);
      assert.equal(saved.refund, bookingTerms[language].refund);
      assert.equal(saved.customerName, fields.name);
      assert.ok(Date.parse(saved.acceptedAt));
      assert.deepEqual(saved.massagePackage.services, ['brazilian-slim']);
      assert.equal(saved.massagePackage.terms, bookingTerms[language].package);
    }
    const response = await worker.fetch(req('/api/bookings', { ...fields, items: [{serviceId: 'brazilian-slim'}] }), env);
    assert.equal(response.status, 201);
    const booking = await response.json();
    const row = db.prepare('SELECT terms_json FROM booking_requests WHERE id=?').get(booking.id);
    assert.equal(JSON.parse(row.terms_json).massagePackage, undefined);
  } finally { globalThis.fetch = original; db.close(); }
});

test('the 15% discount applies once across all categories and is recorded for quotes', () => {
  assert.equal(servicePricing(null).price, null);
  assert.equal(servicePricing(null).discountPercent, 15);
  assert.equal(servicePricing(50).price, 42.50);
  const items = resolveCart([
    { serviceId: 'facial-deep-clean' }, { serviceId: 'hesed-body-sculpt' },
    { serviceId: 'depilacion-cera', optionId: 'area-12' },
    { serviceId: 'fibroblast-plasma', optionId: 'area-4' },
  ]);
  assert.deepEqual(items.map(item => item.price), [106.25, 106.25, 46.75, 255]);
  assert.equal(items[3].from, true);
  assert.equal(cartTotals(items).knownCents, 51425);
});

test('Mixed cart with a catalog discount charges the right deposit and records the discounted balance', async t => {
  const {db, env} = setup();
  t.mock.method(globalThis, 'fetch', async () => mockConfig());
  try {
    const items = [{serviceId: 'facial-detox'}, {serviceId: 'fibroblast-plasma', optionId:'area-5'}];
    const stale = await worker.fetch(req('/api/bookings', {...fields, items, quotedTotalCents: 15625}), env);
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).error, 'price_changed');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM booking_requests').get().n, 0);
    const res = await worker.fetch(req('/api/bookings', {...fields, items, quotedTotalCents: 14875}), env);
    assert.equal(res.status, 201);
    const { id, payment_url, deposit_cents } = await res.json();
    const url = new URL(payment_url), label = url.searchParams.get('desc');
    assert.match(label, /Promoción −15% · Ahorro US\$26\.25/);
    assert.doesNotMatch(label, /Otros servicios|30%/);
    assert.equal(url.searchParams.get('tot'), '14875');
    assert.equal(deposit_cents, 8000);
    const canonical = `v2.0.0.${links['facial-detox']}.${deposit_cents}.14875.${label}`;
    assert.equal(url.searchParams.get('sig'), createHmac('sha256', 'test-secret').update(canonical).digest('hex'));
    const row = db.prepare('SELECT * FROM booking_requests WHERE id=?').get(id);
    assert.equal(row.payment_total_cents, 14875);
    assert.deepEqual(JSON.parse(row.items_json).map(item => item.price), [106.25, 42.50]);
    assert.equal((await worker.fetch(await eventRequest(id, row.merktop_link_id, deposit_cents, 14875), env)).status, 200);
  } finally { db.close(); }
});

test('waxing gets the discount in single and mixed checkouts', async t => {
  const items = [{ serviceId: 'depilacion-cera', optionId: 'area-12' }];
  assert.equal(resolveCart(items)[0].price, 46.75);
  const { db, env } = setup();
  t.mock.method(globalThis, 'fetch', async () => mockConfig());
  try {
    const response = await worker.fetch(req('/api/bookings', { ...fields, items }), env);
    assert.equal(response.status, 201);
    const { id, payment_url, deposit_cents } = await response.json();
    const url = new URL(payment_url);
    assert.equal(deposit_cents, 4000);
    assert.match(url.searchParams.get('desc'), /Promoción −15% · Ahorro US\$8\.25/);
    assert.equal(url.pathname, `/pay/d/${links['depilacion-cera/area-12']}`);
    assert.equal(url.searchParams.get('dep'), '4000');
    assert.equal(url.searchParams.get('tot'), '4675');
    const row = db.prepare('SELECT * FROM booking_requests WHERE id=?').get(id);
    assert.equal(row.deposit_cents, 4000);
    assert.equal((await worker.fetch(await eventRequest(id, row.merktop_link_id, 4000, 4675), env)).status, 200);
    assert.equal(db.prepare('SELECT payment_status FROM booking_requests WHERE id=?').get(id).payment_status, 'paid');

    const mixed = await worker.fetch(req('/api/bookings', { ...fields, items: [{ serviceId: 'facial-detox' }, ...items] }), env);
    assert.equal(mixed.status, 201);
    const mixedUrl = new URL((await mixed.json()).payment_url);
    assert.equal(mixedUrl.searchParams.get('dep'), '8000');
    assert.equal(mixedUrl.searchParams.get('tot'), '15300');
  } finally { db.close(); }
});

test('60- and 90-minute massages get 15% off and retain the per-service deposit', () => {
  for (const [serviceId, shortPrice, longPrice] of [
    ['masaje-relajante-sueco', 95, 135],
    ['masaje-piedras-calientes', 115, 155],
    ['masaje-aromaterapia', 105, 145],
  ]) {
    const items = resolveCart([{ serviceId, optionId: '90-min' }]);
    assert.equal(items[0].price, longPrice * 85 / 100);
    assert.equal(items[0].optionName.es, '90 min');
    assert.equal(cartTotals(items).depositCents, 4000);
    assert.equal(resolveCart([{ serviceId }])[0].price, shortPrice * 85 / 100);
    assert.throws(() => resolveCart([{ serviceId }, { serviceId, optionId: '60-min' }]));
  }
});

test('Hesed Body Sculpt six-session package signs US$240 and requires the displayed deposit', async () => {
  const { db, env } = setup();
  const original = globalThis.fetch;
  globalThis.fetch = async () => mockConfig();
  const body = { serviceId: 'hesed-body-sculpt', massagePackage: true, packageDepositSessions: 100 };
  const terms = { ...fields.terms, massagePackage: true };
  try {
    for (const quote of [undefined, 4000, 23999]) {
      const stale = await worker.fetch(req('/api/bookings', { ...fields, items: [body], terms, quotedDepositCents: quote }), env);
      assert.equal(stale.status, 409);
      assert.equal((await stale.json()).error, 'deposit_changed');
    }
    assert.equal(db.prepare('SELECT COUNT(*) n FROM booking_requests').get().n, 0);
    const response = await worker.fetch(req('/api/bookings', { ...fields, items: [body], terms, quotedDepositCents: 24000 }), env);
    assert.equal(response.status, 201);
    const booking = await response.json();
    const url = new URL(booking.payment_url);
    assert.equal(booking.deposit_cents, 24000);
    assert.equal(url.pathname, '/pay/d/' + links['massage-package']);
    assert.equal(url.searchParams.get('dep'), '24000');
    assert.equal(url.searchParams.get('tot'), '24000');
    assert.match(url.searchParams.get('desc'), /Paquete de 6 sesiones/);
    const canonical = `v2.0.0.${links['massage-package']}.24000.24000.${url.searchParams.get('desc')}`;
    assert.equal(url.searchParams.get('sig'), createHmac('sha256', 'test-secret').update(canonical).digest('hex'));
    const row = db.prepare('SELECT * FROM booking_requests WHERE id=?').get(booking.id);
    assert.equal(row.price_cents, null);
    assert.equal(row.deposit_cents, 24000);
    assert.equal(row.payment_total_cents, 24000);
    assert.equal((await worker.fetch(await eventRequest(booking.id,row.merktop_link_id,4000,4000),env)).status,422);
    assert.equal((await worker.fetch(await eventRequest(booking.id,row.merktop_link_id,24000,24000),env)).status,200);
    assert.equal(db.prepare('SELECT payment_status FROM booking_requests WHERE id=?').get(booking.id).payment_status, 'paid');
    assert.equal(cartTotals(resolveCart([body,{serviceId:'facial-detox'}])).depositCents,28000);
    assert.equal(cartTotals(resolveCart([{serviceId:'hesed-body-sculpt'}])).depositCents,4000);
    assert.equal(cartTotals(resolveCart([{serviceId:'brazilian-slim',massagePackage:true}])).depositCents,4000);
  } finally { globalThis.fetch = original; db.close(); }
});

function mailSetup() {
  const { env, db } = setup();
  Object.assign(env,{
    BOOKING_MAIL_KEY:"fake", BOOKING_MAIL_FROM:"Studio <studio@example.org>", BOOKING_STUDIO_EMAIL:"owner@example.org"
  });
  const sent = [], tasks = [], original = globalThis.fetch;
  const ctx = {waitUntil(task) { tasks.push(task); }};
  globalThis.fetch = async (url,init) => {
    if (String(url).endsWith('/pub/site-config')) return mockConfig();
    assert.equal(url,'https://api.resend.com/emails');
    sent.push({...JSON.parse(init.body), key:init.headers['Idempotency-Key']});
    return Response.json({id:'mail-'+sent.length});
  };
  const book = async (data={}) => {
    const r=await worker.fetch(req('/api/bookings',{...fields,items:[{serviceId:'facial-detox'}],...data}),env,ctx);
    assert.equal(r.status,201);
    await Promise.all(tasks);
    return r.json();
  };
  const fire = async (type,data,signature=true) => {
    const timestamp=Math.floor(Date.now()/1000);
    const event={id:'evt_'+crypto.randomUUID().replaceAll('-',''),created:timestamp,type,data};
    const body=JSON.stringify(event);
    const hash=createHmac('sha256',signature?env.MERKTOP_WEBHOOK_SECRET:'not-valid').update(timestamp+'.'+body).digest('hex');
    const r=await worker.fetch(new Request(base+'/api/merktop/webhook',{method:'POST',body,headers:{
      'merktop-event-id':event.id,'merktop-signature':`t=${timestamp},v1=${hash}`
    }}),env,ctx);
    await Promise.all(tasks);
    return r.status;
  };
  return {env,db,ctx,sent,tasks,book,fire,close(){globalThis.fetch=original;db.close();}};
}

test('a quote keeps the full deposit and tells both the studio and the client about the discount', async () => {
  const { db, env, sent, book, close } = mailSetup();
  try {
    const { id, payment_url } = await book({
      items: [{ serviceId: 'fibroblast-parpado' }],
      terms: { ...fields.terms, language: 'en' },
    });
    const payment = new URL(payment_url);
    assert.equal(payment.searchParams.get('dep'), '4000');
    assert.equal(payment.searchParams.get('tot'), '4000');
    assert.doesNotMatch(payment.searchParams.get('desc'), /Ahorro/);
    const row = db.prepare('SELECT price_cents, items_json FROM booking_requests WHERE id=?').get(id);
    assert.equal(row.price_cents, null);
    assert.equal(JSON.parse(row.items_json)[0].discountPercent, 15);
    assert.match(sent.find(mail => mail.to[0] === fields.email).text, /To be quoted \(−15%\)/);
    assert.match(sent.find(mail => mail.to[0] === env.BOOKING_STUDIO_EMAIL).text, /Por cotizar \(−15%\)/);
  } finally { close(); }
});

test('invalid or missing email never creates a request or a payment',async()=>{
  const {env,db}=setup();
  try{
    for(const email of [undefined,'','test@localhost','a@b.com,c@d.com','a..b@test.org','name@test.io\nbcc@test.io']){
      const r=await worker.fetch(req('/api/bookings',{...fields,email,serviceId:'facial-detox'}),env);
      assert.equal(r.status,400);
      assert.equal((await r.json()).error,'invalid_email');
    }
    assert.equal(db.prepare('SELECT count(*) n FROM booking_requests').get().n,0);
  }finally{db.close()}
});

test('request, verified payment and actual confirmation have separate bilingual emails for both recipients',async()=>{
  const {env,db,ctx,sent,book,fire,tasks,close}=mailSetup();
  try{
    const {id}=await book({terms:{...fields.terms,language:"en"},name:"Test <em>Client</em>",note:"Private notes"});
    assert.equal(sent.length,2);
    const customer=sent.find(m=>m.to[0]===fields.email),studio=sent.find(m=>m.to[0]===env.BOOKING_STUDIO_EMAIL);
    assert.match(customer.subject,/Request received/);
    assert.match(customer.text,/10:00 \(Miami\)/);
    assert.match(customer.text,/US\$106.25/);
    assert.match(studio.subject,/Nueva solicitud/);
    assert.match(studio.html,/&lt;em&gt;/);
    assert.ok(!sent.some(m=>m.html.includes('Private notes')||m.text.includes('sig=')||m.to.length!==1));
    const data={ref:id,deposit_id:'deposit_a',link_id:links['facial-detox'],currency:'usd',amount_paid:4000,amount_total:10625};
    assert.equal(await fire('deposit.paid',data,false),401);
    assert.equal(await fire('deposit.paid',{...data,amount_paid:1}),422);
    assert.equal(sent.length,2);
    for(let i=0;i<2;i++)assert.equal(await fire('deposit.paid',data),200);
    assert.equal(sent.length,4);
    assert.ok(sent.slice(2).every(m=>m.text.includes('US$40.00')&&!m.subject.includes('confirmed')));
    for(let i=0;i<2;i++){
      const res=await worker.fetch(req('/api/admin/bookings/'+id,{status:'confirmed'},true,'PATCH'),env,ctx);
      assert.equal(res.status,200);await Promise.all(tasks);
    }
    assert.equal(sent.length,6);
    assert.match(sent.find(m=>m.subject.startsWith('Appointment confirmed')).text,/Miami/);
    assert.equal(await fire('deposit.balance_charged',{...data,amount_balance:0,payment_amount:6625,payment_method:"cash"}),200);
    for(const [kind,changes] of [['balance_charged',{amount_balance:6625}],['extra_charged',{extra_amount:500,extra_pi_id:'pi_a'}],['refunded',{refund_amount:4000,refund_id:'re_a'}]]){
      for(let i=0;i<2;i++)assert.equal(await fire('deposit.'+kind,{...data,...changes}),200);
    }
    assert.equal(await fire('deposit.paid',data),200);
    assert.equal(db.prepare('SELECT payment_status FROM booking_requests').get().payment_status,'refunded');
    assert.equal(sent.length,12);
    assert.equal(new Set(sent.map(m=>m.key)).size,12);
    assert.ok(sent[6].text.includes('US$66.25')&&sent[8].text.includes('US$5.00'));
    const admin=await worker.fetch(req('/api/admin/bookings',undefined,true,'GET'),env);
    assert.equal((await admin.json()).bookings[0].mail.filter(m=>m.accepted_at).length,12);
  }finally{close()}
});

test('gift purchases and direct Merktop links notify both parties without exposing gift codes',async()=>{
  const {sent,fire,close}=mailSetup();
  try {
    const data={link_id:'gift_card',deposit_id:'gc-test',currency:'usd',customer_email:fields.email,
      status:'active',amount_total:6700,amount_paid:6700,ref:'SECRET-GIFT-CODE'};
    assert.equal(await fire('deposit.paid',data),200);
    assert.equal(await fire('deposit.paid',data),200);
    assert.equal(sent.length,2);
    assert.ok(sent.every(m=>m.text.includes('US$67.00')&&!JSON.stringify(m).includes(data.ref)));
    assert.equal(await fire('deposit.paid',{...data,link_id:links['facial-detox'],deposit_id:'direct',ref:null}),200);
    assert.equal(sent.length,4);
  } finally {close()}
});

test('mail uses Workers manual redirects and never accepts a redirect as a provider receipt', async () => {
  const {db, env, close} = mailSetup();
  try {
    const response = await worker.fetch(req('/api/bookings',{...fields, serviceId:'facial-detox'}),env);
    assert.equal(response.status,201);
    const calls = [];
    await flushBookingMail(env, null, async (url, init) => {
      calls.push([url,init.redirect]);
      return Response.redirect('https://example.org/other',307);
    });
    assert.deepEqual(calls,Array(2).fill(['https://api.resend.com/emails','manual']));
    assert.equal(db.prepare("SELECT COUNT(*) n FROM booking_mail WHERE accepted_at IS NULL AND last_error='provider_307'").get().n,2);
  } finally { close(); }
});

test('a provider outage retries just the failed recipient, with the same idempotency key, even in competing sweeps',async()=>{
  const {db,env,sent,close}=mailSetup();
  try {
    const response=await worker.fetch(req('/api/bookings',{...fields,serviceId:'facial-detox'}),env);
    assert.equal(response.status,201);
    let key;
    const flaky=async(url,init)=>{
      if(JSON.parse(init.body).to[0]===fields.email){
        key=init.headers['Idempotency-Key'];return new Response(null,{status:503});
      }
      return globalThis.fetch(url,init);
    };
    await Promise.all([flushBookingMail(env,null,flaky),flushBookingMail(env,null,flaky)]);
    assert.equal(sent.length,1);
    assert.equal(db.prepare('SELECT last_error FROM booking_mail WHERE accepted_at IS NULL').get().last_error,'provider_503');
    db.exec('UPDATE booking_mail SET retry_at=0');
    await Promise.all([flushBookingMail(env),flushBookingMail(env)]);
    assert.equal(sent.length,2);
    assert.equal(sent[1].key,key);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM booking_mail WHERE accepted_at IS NULL').get().n,0);
  } finally {close()}
});

test('bursts are rejected before requesting a link or queuing any email', async () => {
  const {db, env} = setup();
  try {
    const request = req('/api/bookings', {...fields, serviceId:'facial-detox'});
    request.headers.set('CF-Connecting-IP','192.0.2.12');
    env.BOOKING_SUBMIT_LIMIT = {async limit({key}) {
      assert.equal(key,'192.0.2.12');
      return {success:false};
    }};
    const response = await worker.fetch(request, env);
    assert.equal(response.status,429);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM booking_mail').get().n,0);
  } finally {db.close();}
});
