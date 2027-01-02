// CI-only synthetic validation. Not part of the deployed Worker. No raw
// child output, customer data, fixture keys, configuration values or artifacts
// are published in this public repository's CI logs.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
process.chdir(root);
const base='78b35fcda0ccdd6f7189478cc6fbd3b598725512';
const tree='91b50b1b56ef18341974d93698460ee3c3a76bef';
const lock='1fc298b41d2a1cc8f12f9131f11cbc629c1228b2';
const reviewed={
 'src/worker.js':'18b354bffb599476b508ee468d5ca44996b01d02',
 'src/booking-reconciliation.js':'ddb0fb1311e80c0b9667cfe1959dc87e5779411a',
 'migrations/0013_booking_reconciliation_receipts.sql':'90c9a28200cabeef8a5826f27df7a57a94c8eb9d',
 'test/booking-cart.test.mjs':'64a43213d50125f0d8ab6d223542bdfab4533f31',
 'test/whatsapp-ai-booking.test.mjs':'cf9256d6eb2a53cd21f5e8879f51f03dab837565',
 'test/booking-reconciliation.test.mjs':'95f811f6e4e041404768bcfa97bf2270f02b3f2c'
};
const ci=['.github/workflows/hesed-reconciliation-ci.yml','scripts/ci-hesed-reconciliation.mjs'];
let stage='startup';
function need(value) { if(!value) throw new Error('validation_failed'); }
function run(command,args,limit=180000) {
 const result=spawnSync(command,args,{cwd:root,encoding:'utf8',timeout:limit,maxBuffer:32*1024*1024,stdio:['ignore','pipe','pipe']});
 need(result.status===0 && !result.error);
 return result.stdout;
}
function rawFile(relative) {
 const target=path.resolve(root,relative);
 need(target.startsWith(root) && fs.lstatSync(target).isFile());
 return fs.readFileSync(target);
}
const sha256=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const blob=bytes=>crypto.createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
const digest=rows=>sha256(JSON.stringify(rows.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0)));
function entries(ref) {
 return run('git',['ls-tree','-r','-l','-z',ref]).split('\0').filter(Boolean).map(line=>{
  const m=/^(100644)\s+blob\s+([0-9a-f]{40})\s+(\d+)\t(.+)$/.exec(line);
  need(m && m[4] && !m[4].includes('..'));
  return {path:m[4],sha:m[2],size:Number(m[3])};
 });
}
function counts(rows) { return {count:rows.length,bytes:rows.reduce((n,o)=>n+o.size,0)}; }
function verifyPreflight() {
 stage='exact_source_preflight';
 need(process.version==='v24.24.0');
 need(run('git',['rev-parse','HEAD^']).trim()===base && run('git',['rev-parse',base+'^{tree}']).trim()===tree);
 const old=entries(base), head=entries('HEAD');
 need(old.length===355 && counts(old).bytes===158661215 && head.length===360);
 const oldMap=new Map(old.map(r=>[r.path,r]));
 const changed=run('git',['diff','--name-only','-z',base,'HEAD']).split('\0').filter(Boolean).sort();
 need(JSON.stringify(changed)===JSON.stringify([...Object.keys(reviewed),...ci].sort()));
 for(const r of head) {
  const bytes=rawFile(r.path);
  need(bytes.length===r.size && blob(bytes)===r.sha && !bytes.subarray(0,64).toString().startsWith('version https://git-lfs.github.com/spec/v1'));
  if(Object.hasOwn(reviewed,r.path)) need(r.sha===reviewed[r.path]);
  else if(!ci.includes(r.path)) need(oldMap.get(r.path)?.sha===r.sha);
 }
 need(blob(rawFile('package-lock.json'))===lock);
 const spec=JSON.parse(rawFile('package-lock.json'));
 for(const v of Object.values(spec.packages)) if(v.resolved) need(v.resolved.startsWith('https://registry.npmjs.org/') && typeof v.integrity==='string' && v.integrity.startsWith('sha512-'));
 const publicRows=old.filter(r=>r.path.startsWith('public/'));
 need(publicRows.length===229 && counts(publicRows).bytes===156720012);
 verifyVideos();
 console.log('PASS: exact source, locked registry, 355 baseline blobs, 360 candidate blobs, 229 original public assets');
 return publicRows;
}
function verifyVideos() {
 const data=rawFile('src/video-sizes.json');
 need(blob(data)==='84e06e907ff44f613fd4c3aef9678e15d5e0f1b7');
 const declared=JSON.parse(data);
 const actual=fs.readdirSync(path.join(root,'public/videos')).filter(n=>n.endsWith('.mp4')).sort();
 need(actual.length===32 && Object.keys(declared).length===32);
 let total=0;
 for (const n of actual) {
  const size=fs.statSync(path.join(root,'public/videos',n)).size;
  need(size===declared['/videos/'+n]);total+=size;
 }
 need(total===142984372);
}
function isolation() {
 stage='kernel_isolation';
 const namespace=fs.readlinkSync('/proc/self/ns/net');
 need(process.getuid()>0 && process.env.HESED_INITIAL_NETNS && process.env.HESED_ISOLATED_NETNS && namespace===process.env.HESED_ISOLATED_NETNS && namespace!==process.env.HESED_INITIAL_NETNS);
 const interfaces=os.networkInterfaces();
 need(Object.keys(interfaces).join(',')==='lo' && interfaces.lo.length>0 && interfaces.lo.every(x=>x.internal===true));
 console.log('PASS: unprivileged Node confirms distinct loopback namespace');
}
function testSummary(files,expected,label) {
 stage=label;
 const out=run(process.execPath,['--test','--test-reporter=tap',...files],240000);
 const metric=name=>Number([...out.matchAll(new RegExp('^# '+name+' (\\d+)$','gm'))].at(-1)?.[1]);
 const n=metric('tests');
 need(Number.isInteger(n)&&n>=expected&&metric('pass')===n&&metric('fail')===0&&metric('skipped')===0&&metric('cancelled')===0);
 if(label==='focused_synthetic_tests') need(n===expected);
 console.log('PASS: '+label+' '+n+'/'+n);
}
function listFiles(directory, prefix='') {
 return fs.readdirSync(directory).sort().flatMap(n=>{
  const rel=prefix+n, full=path.join(directory,n), st=fs.lstatSync(full);
  if(st.isDirectory()) return listFiles(full,rel+'/');
  need(st.isFile());
  return [{path:rel,size:st.size,sha256:sha256(fs.readFileSync(full))}];
 });
}
async function verifyBuild(publicRows) {
 stage='exact_public_and_generated_assets';
 verifyVideos();
 const {categories}=await import('../scripts/search-content.mjs');
 const {categoryPaths,woodPaths,home,booking,domain}=await import('../scripts/search-html.mjs');
 const {favoritesPaths}=await import('../scripts/favorites.mjs');
 const routes=[];
 for(const lang of ['es','en']) {
  for(const c of categories) routes.push(categoryPaths(c)[lang]);
  routes.push(woodPaths[lang],favoritesPaths[lang]);
 }
 need(new Set(routes).size===routes.length && routes.every(r=>/^\/[a-z0-9/-]+$/i.test(r)));
 const generated=new Set(['sitemap.xml',...routes.map(r=>r.slice(1)+'.html')]);
 const pub=listFiles(path.join(root,'public'));
 const pubMap=new Map(pub.map(r=>[r.path,r]));
 const expectedPublic=new Set([...publicRows.map(r=>r.path.slice('public/'.length)),...generated]);
 need(pub.length===expectedPublic.size && pub.every(r=>expectedPublic.has(r.path)));
 for(const original of publicRows) {
  const rel=original.path.slice('public/'.length);
  need(pubMap.has(rel));
  if(!generated.has(rel)) need(blob(rawFile(original.path))===original.sha&&pubMap.get(rel).size===original.size);
 }
 for(const rel of generated) need(pubMap.get(rel)?.size>0);
 const sitemap=rawFile('public/sitemap.xml').toString();
 for(const route of [...Object.values(home),...Object.values(booking),...routes]) need(sitemap.includes('<loc>'+domain+route+'</loc>'));
 const dist=listFiles(path.join(root,'dist/client'));
 const distMap=new Map(dist.map(r=>[r.path,r]));
 for(const asset of pub) need(distMap.get(asset.path)?.size===asset.size&&distMap.get(asset.path)?.sha256===asset.sha256);
 for(const n of ['index.html','reservar.html','resena.html','en/index.html','en/book.html']) need(distMap.get(n)?.size>0);
 const worker=listFiles(path.join(root,'dist/hesedbeautystudio'));
 need(worker.some(r=>r.path==='index.js'&&r.size>0)&&worker.some(r=>r.path==='wrangler.json'&&r.size>0));
 const {name,main,assets}=JSON.parse(rawFile('dist/hesedbeautystudio/wrangler.json'));
 need(name==='hesedbeautystudio' && typeof main==='string' && typeof assets?.directory==='string');
 need(path.resolve(root,'dist/hesedbeautystudio',main).startsWith(path.join(root,'dist/hesedbeautystudio')+'/'));
 need(path.resolve(root,'dist/hesedbeautystudio',assets.directory)===path.join(root,'dist/client'));
 console.log('PASS: exact full static build, verified public copy + generated bilingual/search/sitemap/video assets; public '+pub.length+' files, dist '+dist.length+' files, '+counts(dist).bytes+' bytes');
 console.log('Client asset manifest SHA256 '+digest(dist));
 console.log('Worker build manifest SHA256 '+digest(worker));
}
try {
 if(process.argv[2]==='preflight') verifyPreflight();
 else if(process.argv[2]==='offline') {
  isolation();
  const publicRows=verifyPreflight();
  testSummary(['test/booking-cart.test.mjs','test/booking-details.test.mjs','test/merktop.test.mjs','test/whatsapp-ai-booking.test.mjs','test/booking-reconciliation.test.mjs'],82,'focused_synthetic_tests');
  stage='full_normal_site_build';
  run('npm',['run','build'],240000);
  await verifyBuild(publicRows);
  const tests=fs.readdirSync(path.join(root,'test')).filter(n=>n.endsWith('.test.mjs')).sort().map(n=>'test/'+n);
  testSummary(tests,82,'full_synthetic_tests');
  await verifyBuild(publicRows);
  stage='worker_local_dry_run';
  const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'hesed-ci-worker-'));
  run(path.join(root,'node_modules/.bin/wrangler'),['deploy','--dry-run','--config','dist/hesedbeautystudio/wrangler.json','--outdir',scratch],180000);
  const output=listFiles(scratch);need(output.some(r=>r.size>0));
  console.log('PASS: local Worker dry-run (no network or deploy), output manifest SHA256 '+digest(output));
 } else need(false);
} catch { console.error('FAIL: '+stage+'; raw details intentionally omitted from public logs');process.exitCode=1; }
