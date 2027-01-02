import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import worker from '../src/worker.js';

const secret='synthetic-reconciliation-only';
const bookingId='11111111-1111-4111-8111-111111111111';
const otherId='22222222-2222-4222-8222-222222222222';
const date=Date.UTC(2027,0,8,15,0);
function fixture(t,{migration=true}={}) {
  const raw=new DatabaseSync(':memory:');
  t.after(()=>raw.close());
  raw.exec('PRAGMA foreign_keys=ON');
  const dir=new URL('../migrations/',import.meta.url);
  for (const file of readdirSync(dir).filter(x=>x.endsWith('.sql')&&(migration||!x.startsWith('0013'))).sort())
    raw.exec(readFileSync(new URL(file,dir),'utf8'));
  const wrap=(stmt,args=[])=>({bind:(...v)=>wrap(stmt,v),first:async()=>stmt.get(...args)??null,
    all:async()=>({results:stmt.all(...args)}),run:async()=>({meta:{changes:Number(stmt.run(...args).changes)}})});
  const DB={prepare:q=>wrap(raw.prepare(q)),batch:async statements=>{
    raw.exec('BEGIN');
    try { const out=[]; for(const s of statements)out.push(await s.run());raw.exec('COMMIT');return out; }
    catch(e){raw.exec('ROLLBACK');throw e;}
  }};
  const env={BOOKINGS_DB:DB,MERKTOP_WEBHOOK_SECRET:secret};
  const fetchMock=t.mock.method(globalThis,'fetch',()=>{throw new Error('unexpected_external_request')});
  function seed(id=bookingId,link='fixture-link',dep=null,paid='awaiting_payment') {
    raw.prepare(`INSERT INTO booking_requests(id,service_id,service_name,price_cents,requested_date,requested_time,
      customer_name,customer_phone,merktop_link_id,merktop_deposit_id,payment_status,deposit_cents,payment_total_cents)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,'fixture-service','Synthetic Service',10000,'2027-01-08','10:00','Synthetic Client','2025550100',link,dep,paid,4000,10000);
  }
  const send=async(id,data,{created=1000,type='deposit.paid',invalid=false}={})=>{
    const event={id:'evt_'+id.toString(16).padStart(32,'0'),type,created,data};
    const body=JSON.stringify(event);const now=Math.floor(Date.now()/1000);
    const sig=invalid?'0'.repeat(64):createHmac('sha256',secret).update(now+'.'+body).digest('hex');
    const result=await worker.fetch(new Request('https://hesed.example.test/api/merktop/webhook',{method:'POST',headers:{'merktop-event-id':event.id,'merktop-signature':'t='+now+',v1='+sig},body}),env);
    return {status:result.status,body:await result.json()};
  };
  const receipt=id=>raw.prepare('SELECT * FROM booking_reconciliation_receipts WHERE deposit_id=?').get(id);
  const count=table=>raw.prepare('SELECT COUNT(*) AS n FROM '+table).get().n;
  return {raw,send,seed,receipt,count,fetchMock};
}
const paid=(deposit_id,extra={})=>({deposit_id,link_id:'fixture-link',currency:'usd',amount_paid:4000,amount_total:10000,...extra});
function expected(id,status,reason,booking_id=null){
  return {ok:true,type:'deposit.paid',ref:booking_id,booking_receipt:{deposit_id:id,status,reason,booking_id},needs_review:status==='needs_review'};
}

test('explicit generic paid event retains original direct notice and one typed unassigned receipt',async t=>{
  const x=fixture(t);const data=paid('generic',{reservation_mode:false});
  const a=await x.send(1,data),b=await x.send(1,data);
  assert.equal(a.status,200);assert.deepEqual(a.body,expected('generic','intentionally_unscheduled','non_appointment_link'));assert.deepEqual(b.body,a.body);
  assert.equal(x.count('booking_reconciliation_receipts'),1);
  assert.equal(x.count('booking_notices'),1);assert.equal(x.count('booking_mail'),1);
  assert.equal(x.count('booking_requests'),0);assert.equal(x.count('wa_outbox'),0);
  assert.equal(x.receipt('generic').booking_at_ms,null);assert.equal(x.fetchMock.mock.callCount(),0);
});

test('missing reference with unknown intent or explicit date is review, never a booking, and receipt cannot downgrade',async t=>{
  const x=fixture(t);
  const initial=await x.send(1,paid('unmatched'));
  assert.deepEqual(initial.body,expected('unmatched','needs_review','unknown_booking_intent'));
  const dated=await x.send(2,paid('unmatched',{booking_at:date,reservation_mode:1}),{created:1001});
  assert.deepEqual(dated.body,expected('unmatched','needs_review','missing_booking_reference'));
  const delayed=await x.send(3,paid('unmatched',{reservation_mode:0}),{created:1002});
  assert.deepEqual(delayed.body,dated.body);assert.equal(x.receipt('unmatched').booking_at_ms,date);
  const stale=await x.send(1,paid('unmatched'),{created:1000});assert.deepEqual(stale.body,dated.body);
  assert.equal(x.count('booking_requests'),0);assert.equal(x.count('booking_notices'),1);assert.equal(x.count('booking_mail'),1);
  assert.equal(x.fetchMock.mock.callCount(),0);
});

test('invalid, missing or wrong-link refs persist review, without assigning or notifying an unrelated request',async t=>{
  const x=fixture(t);x.seed();
  const a=await x.send(1,paid('invalid',{ref:'not-a-booking'}));assert.deepEqual(a.body,expected('invalid','needs_review','invalid_booking_reference'));
  const b=await x.send(2,paid('not-found',{ref:otherId}));assert.deepEqual(b.body,expected('not-found','needs_review','booking_reference_not_found'));
  const c=await x.send(3,paid('wrong-link',{ref:bookingId,link_id:'different-link'}));assert.deepEqual(c.body,expected('wrong-link','needs_review','link_mismatch'));
  assert.equal(x.count('booking_requests'),1);assert.equal(x.count('booking_notices'),0);assert.equal(x.count('booking_mail'),0);assert.equal(x.count('wa_outbox'),0);
  assert.deepEqual({...x.raw.prepare('SELECT requested_date,requested_time,status,payment_status,merktop_deposit_id FROM booking_requests').get()},{requested_date:'2027-01-08',requested_time:'10:00',status:'pending',payment_status:'awaiting_payment',merktop_deposit_id:null});
  assert.equal(x.fetchMock.mock.callCount(),0);
});

test('existing exact linked request resolves prior receipt without changing its date preference or appointment status',async t=>{
  const x=fixture(t);x.seed();
  await x.send(1,paid('correction',{ref:otherId}));
  const valid=await x.send(2,paid('correction',{ref:bookingId,reservation_mode:0}),{created:1001});
  assert.equal(valid.status,200);assert.deepEqual(valid.body,{ok:true});
  const r=x.receipt('correction');assert.equal(r.status,'resolved');assert.equal(r.booking_id,bookingId);assert.equal(r.reason,'payment_linked_to_request');
  const repeated=await x.send(2,paid('correction',{ref:bookingId,reservation_mode:0}),{created:1001});
  assert.equal(repeated.status,200);
  const stale=await x.send(1,paid('correction',{ref:otherId}));assert.deepEqual(stale.body,expected('correction','resolved','payment_linked_to_request',bookingId));
  assert.deepEqual({...x.raw.prepare('SELECT requested_date,requested_time,status,payment_status,merktop_deposit_id FROM booking_requests').get()},{requested_date:'2027-01-08',requested_time:'10:00',status:'pending',payment_status:'paid',merktop_deposit_id:'correction'});
  assert.equal(x.count('booking_requests'),1);assert.equal(x.count('booking_notices'),1);assert.equal(x.count('booking_mail'),1);assert.equal(x.count('wa_outbox'),1);
  assert.equal(x.fetchMock.mock.callCount(),0);
});

test('deposit already associated with different request cannot be reassigned, gift/invalid amounts/auth remain unchanged',async t=>{
  const x=fixture(t);x.seed(bookingId,'fixture-link','existing-deposit','paid');x.seed(otherId);
  const mismatch=await x.send(1,paid('existing-deposit',{ref:otherId}));
  assert.deepEqual(mismatch.body,expected('existing-deposit','needs_review','deposit_mismatch'));
  assert.equal(x.raw.prepare('SELECT payment_status FROM booking_requests WHERE id=?').get(otherId).payment_status,'awaiting_payment');
  assert.equal((await x.send(2,paid('bad-amount',{ref:otherId,amount_paid:1}))).status,422);
  assert.equal((await x.send(3,paid('auth',{ref:otherId}),{invalid:true})).status,401);
  const gift=await x.send(4,paid('gift',{link_id:'gift_card',status:'active',amount_paid:4000,amount_total:4000,ref:'synthetic-gift-code'}));assert.deepEqual(gift.body,{ok:true});
  const giftAgain=await x.send(4,paid('gift',{link_id:'gift_card',status:'active',amount_paid:4000,amount_total:4000,ref:'synthetic-gift-code'}));assert.deepEqual(giftAgain.body,{ok:true});
  assert.equal(x.count('booking_reconciliation_receipts'),1);assert.equal(x.count('booking_notices'),1);assert.equal(x.count('booking_mail'),1);assert.equal(x.count('booking_requests'),2);
  assert.equal(x.fetchMock.mock.callCount(),0);
});

test('missing additive migration cannot acknowledge or persist an unassigned direct notice',async t=>{
  const x=fixture(t,{migration:false});
  const a=await x.send(1,paid('missing-migration',{reservation_mode:false}));assert.equal(a.status,500);
  assert.equal(x.count('booking_requests'),0);assert.equal(x.count('booking_notices'),0);assert.equal(x.count('booking_mail'),0);
  assert.equal(x.fetchMock.mock.callCount(),0);
});
