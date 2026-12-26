import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import worker from '../src/worker.js';
import {flushBookingMail, bookingMessage} from '../src/booking-mail.js';
const id='a0000000-0000-4000-8000-000000000001';
const link='https://g.page/r/fixture-only/review';
const admin='fixture-admin';
const protocol='attendance-v1';
function fixture({migration=true,trigger=true,status='confirmed',date='2020-01-01',legacy=false}={}) {
 const db=new DatabaseSync(':memory:');
 for(const f of readdirSync(new URL('../migrations/',import.meta.url)).sort().filter(f=>f.endsWith('.sql')&&(migration||!f.startsWith('0009_'))))
   db.exec(readFileSync(new URL('../migrations/'+f,import.meta.url),'utf8'));
 if(migration&&!trigger)db.exec('DROP TRIGGER booking_review_attendance_changed');
 db.prepare('INSERT INTO booking_requests(id,service_id,service_name,requested_date,requested_time,customer_name,customer_phone,customer_email,status,completed_at,merktop_link_id,deposit_status,deposit_paid_at,deposit_cents) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
   .run(id,'synthetic','Fixture treatment',date,'12:00','Fixture','2025550100','client@example.invalid',status,'2019-01-01T10:00:00Z',legacy?null:'fixture-link',legacy?'paid':'unpaid',legacy?'2019-01-01T09:00:00Z':null,legacy?4000:24000);
 db.prepare("INSERT INTO studio_settings(name,value) VALUES('google_review_url',?)").run(link);
 let beforeCompletion=null;
 const env={BOOKING_ADMIN_TOKEN:admin,BOOKING_MAIL_KEY:'synthetic',BOOKING_MAIL_FROM:'sender@example.invalid',BOOKING_STUDIO_EMAIL:'studio@example.invalid',
 BOOKINGS_DB:{prepare(sql){const statement=db.prepare(sql);let params=[];const maybeChange=()=>{if(beforeCompletion&&/UPDATE booking_requests[\s\S]*SET completed_at/.test(sql)){const fn=beforeCompletion;beforeCompletion=null;fn()}};return{bind(...v){params=v;return this},async first(){maybeChange();return statement.get(...params)||null},async all(){return {results:statement.all(...params)}},async run(){maybeChange();return {meta:statement.run(...params)}}}}}};
 const req=async(path,method='GET',body=null,header=protocol,authorized=true)=>{const headers={'content-type':'application/json'};if(authorized)headers.authorization='Bearer '+admin;if(header)headers['X-Hesed-Review-Protocol']=header;const r=await worker.fetch(new Request('https://fixture.invalid'+path,{method,headers,body:body?JSON.stringify(body):undefined}),env,{});return [r.status,await r.json()]};
 const endpoint='/api/admin/bookings/'+id+'/complete';
 const complete=(revision=0,header=protocol,authorized=true)=>req(endpoint,'POST',{attendance_revision:revision},header,authorized);
 const copy=(revision=0,header=protocol)=>req(endpoint+'?attendance_revision='+revision,'GET',null,header);
 const list=(header=protocol)=>req('/api/admin/bookings','GET',null,header);
 const set=status=>req('/api/admin/bookings/'+id,'PATCH',{status});
 const row=()=>db.prepare('SELECT * FROM booking_requests WHERE id=?').get(id);
 const notices=()=>db.prepare('SELECT j.*,n.kind FROM booking_mail j JOIN booking_notices n ON n.event_key=j.event_key ORDER BY j.id').all();
 const sent=[];
 const send=async(u,o)=>{assert.equal(u,'https://api.resend.com/emails');sent.push({key:o.headers['Idempotency-Key'],kind:JSON.parse(o.body).tags.find(t=>t.name==='event').value});return Response.json({id:'fixture-receipt-'+sent.length})};
 return {db,env,complete,copy,list,set,row,notices,sent,send,before:fn=>beforeCompletion=fn};
}
test('legacy historical completion not reclassified, old client cannot mark or see invite, fresh attendance may mark once',async()=>{
 const f=fixture({legacy:true});try{
  assert.equal((await f.list(''))[1].bookings[0].review_url,undefined);
  assert.equal((await f.complete(0,''))[0],409);assert.equal((await f.complete(0,protocol,false))[0],401);
  assert.equal((await f.copy())[0],409);const before=f.row();
  const [status,body]=await f.complete();assert.equal(status,200);assert.equal(body.review_url,link);assert.equal(body.review_attendance_protocol,protocol);
  const after=f.row();assert.equal(after.completed_at,before.completed_at);assert.equal(after.deposit_status,'paid');assert.equal(after.payment_status,'not_started');assert.equal(after.deposit_paid_at,before.deposit_paid_at);
  assert.equal((await f.copy())[1].review_url,link);
  assert.equal((await f.complete())[0],200);assert.equal(f.row().review_attended_at,after.review_attended_at);
 }finally{f.db.close()}
});
test('missing migration or trigger keeps booking list usable and disables reviews',async()=>{for(const opts of [{migration:false},{trigger:false}]){const f=fixture(opts);try{assert.equal((await f.list())[0],200);assert.equal((await f.list())[1].review_attendance_protocol,null);assert.equal((await f.complete())[0],503);assert.equal((await f.copy())[0],503);assert.equal((await f.list())[1].bookings[0].deposit_cents,24000)}finally{f.db.close()}}});
test('cancellation, reschedule and deletion between the final read and atomic write do not issue invitation',async()=>{
 for(const change of [db=>db.prepare("UPDATE booking_requests SET status='cancelled' WHERE id=?").run(id),db=>db.prepare("UPDATE booking_requests SET requested_date='2099-01-01' WHERE id=?").run(id),db=>db.prepare("DELETE FROM booking_requests WHERE id=?").run(id)]){const f=fixture();try{f.before(()=>change(f.db));assert.equal((await f.complete())[0],409);assert.ok(!f.row()?.review_attended_at)}finally{f.db.close()}}
});
test('future and unconfirmed rows never attest; re-confirming requires new revision',async()=>{
 for(const o of [{status:'cancelled'},{date:'2099-01-01'}]){const f=fixture(o);try{assert.equal((await f.complete())[0],409)}finally{f.db.close()}}
 const f=fixture();try{assert.equal((await f.complete())[0],200);await f.set('cancelled');await f.set('confirmed');
 assert.equal(f.row().attendance_revision,2);assert.equal(f.row().review_attended_at,null);assert.equal((await f.copy(0))[0],409);assert.equal((await f.complete(0))[0],409);assert.equal((await f.list())[1].bookings[0].review_url,undefined);assert.equal((await f.complete(2))[0],200);assert.equal((await f.copy(2))[0],200);assert.equal(f.row().deposit_cents,24000)}finally{f.db.close()}
});
test('mail holds ambiguous attempted >23h first; obsolete fresh notices are skipped; payment receipts remain historical',async()=>{
 const f=fixture({status:'pending'});try{await f.set('confirmed');await f.set('cancelled');
 const old=f.notices().find(x=>x.kind==='confirmed'&&x.audience==='customer');
 f.db.prepare("UPDATE booking_notices SET created_at=unixepoch()-86400 WHERE event_key=?").run(old.event_key);
 f.db.prepare("UPDATE booking_mail SET attempts=1 WHERE id=?").run(old.id);
 f.db.prepare("UPDATE booking_requests SET payment_status='paid',merktop_deposit_id='fixture-paid' WHERE id=?").run(id);
 await flushBookingMail(f.env,null,f.send);
 const jobs=f.notices().filter(x=>x.kind==='confirmed');
 assert.equal(jobs.find(x=>x.audience==='studio').last_error,'superseded');assert.equal(jobs.find(x=>x.audience==='customer').last_error,'review_duplicate_risk');
 assert.equal(f.sent.filter(x=>x.kind==='confirmed').length,0);assert.equal(f.sent.filter(x=>x.kind==='cancelled').length,2);
 assert.equal(f.sent.filter(x=>x.kind==='request').length,2);assert.equal(f.sent.filter(x=>x.kind==='paid').length,2);
 f.db.exec('UPDATE booking_mail SET retry_at=0');await flushBookingMail(f.env,null,f.send);assert.equal(f.sent.length,6);
 }finally{f.db.close()}
});

test('confirmed public contact changes only the customer action link; no recipient or staff dashboard changes',()=>{
 const env={BOOKING_MAIL_FROM:'studio@fixture.invalid',BOOKING_STUDIO_EMAIL:'admin@fixture.invalid'};
 const job={kind:'paid',audience:'customer',customer_email:'customer@fixture.invalid',amount_cents:4000,terms_json:'{"language":"en"}'};
 const customer=bookingMessage(job,env),studio=bookingMessage({...job,audience:'studio'},env);
 assert.deepEqual(customer.to,[job.customer_email]);assert.equal(customer.reply_to,env.BOOKING_STUDIO_EMAIL);
 assert.match(customer.html,/href="https:\/\/wa.me\/13048505513"/);assert.match(customer.text,/https:\/\/wa.me\/13048505513/);
 assert.doesNotMatch(customer.text,/17867095791/);assert.match(customer.text,/US\$40.00/);
 assert.deepEqual(studio.to,[env.BOOKING_STUDIO_EMAIL]);assert.equal(studio.reply_to,job.customer_email);
 assert.match(studio.text,/https:\/\/payments.merktop.com\//);assert.doesNotMatch(studio.text,/wa.me\//);
});
