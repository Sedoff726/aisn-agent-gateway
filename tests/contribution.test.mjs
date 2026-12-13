import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {contributionMcp} from '../packages/contribution/cloud/mcp.mjs';
import {mkdtempSync,rmSync,symlinkSync,chmodSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {normalizeSubmission,MAX_BODY} from '../packages/contribution/contract.mjs';
import {ContributionInbox} from '../packages/contribution/inbox.mjs';
import {createContributionHandler} from '../packages/contribution/handler.mjs';
const base={schema_version:1,kind:'feature_request',title:'Add example',summary:'A public fixture would help.',consent:{private_review:true,public_posting:false,authorized_by_operator:true},patch:null};
const diff='diff --git a/docs/demo.md b/docs/demo.md\n--- a/docs/demo.md\n+++ b/docs/demo.md\n@@ -1 +1 @@\n-old\n+new\n';
const patch={...base,kind:'code_patch',patch:{base_commit:'389c7b59ac734e80f75fe4605441548b725b1658',diff,license:'Apache-2.0',rights_confirmed:true,provenance:'Original contribution; no copied code.'}};
const key='a'.repeat(64),key2='b'.repeat(64),key3='c'.repeat(64);
const host='contribution.invalid',url='https://'+host+'/v1/contributions';
const request=(input,opts={})=>new Request(opts.url??url,{method:opts.method??'POST',headers:{'content-type':'application/json','aisn-data-consent':'private-review-only','aisn-submission-key':key,...opts.headers},...((opts.method??'POST')==='POST'?{body:opts.raw??JSON.stringify(input)}:{})});
function fixture(t,opts={}){
 const dir=mkdtempSync(join(tmpdir(),'aisn-contribution-')),path=join(dir,'private.sqlite');let box=new ContributionInbox(path,opts);
 t.after(()=>{box.close();rmSync(dir,{recursive:true,force:true});});
 return {get box(){return box;},reopen(){box.close();box=new ContributionInbox(path,opts);return box;}};
}
const expectError=(fn,code)=>assert.throws(fn,e=>e.code===code);
test('bounded typed anonymous feedback, proposals and patch; no identity required',()=>{
 for(const kind of ['bug_report','feature_request','capability_gap','proposal','research'])assert.deepEqual(normalizeSubmission({...base,kind}),{...base,kind});
 assert.deepEqual(normalizeSubmission(patch),patch);
 const withEvidence={...patch,patch:{...patch.patch,reproduction:'Use public fixture',test_evidence:'Claimed offline test pass'}};
 assert.deepEqual(normalizeSubmission(withEvidence),withEvidence);
 expectError(()=>normalizeSubmission({...patch,patch:{...patch.patch,test_evidence:'a'.repeat(1025)}}),'INVALID_INPUT');
});
test('strict consent, unknown fields, secrets, security/private details and malformed text',()=>{
 for(const input of [{...base,kind:'SECURITY'},{...base,email:'a@example.invalid'},
 {...base,title:'abc\u0000'},{...base,summary:'abc\uD800'},{...base,title:'界'.repeat(81)},
 {...base,summary:'token: FAKEEXAMPLEKEY1234567890'},{...base,summary:'write a@example.invalid'},
 {...base,patch:patch.patch},{...patch,patch:null},{...patch,patch:{...patch.patch,base_commit:'main'}},
 {...patch,patch:{...patch.patch,rights_confirmed:false}},{...patch,patch:{...patch.patch,license:'unknown'}},
 {...patch,patch:{...patch.patch,diff:diff+'GIT binary patch\n'}},
 {...patch,patch:{...patch.patch,diff:diff+'new file mode 120000\n'}},
 {...patch,patch:{...patch.patch,diff:diff+'x'.repeat(24576)}}])
 expectError(()=>normalizeSubmission(input),'INVALID_INPUT');
 for(const consent of [{...base.consent,private_review:false},{...base.consent,public_posting:true},{...base.consent,authorized_by_operator:false},null])
 expectError(()=>normalizeSubmission({...base,consent}),'CONSENT_REQUIRED');
});
test('atomic durable receipts and exact content deduplication survive restart; patch stays inert',t=>{
 const f=fixture(t);let box=f.box;const r=box.submit(patch,key2);
 assert.equal(r.status,'received_for_review');assert.equal(r.published,false);assert.equal(r.applied,false);
 box=f.reopen();const duplicate=box.submit({...patch,consent:{public_posting:false,authorized_by_operator:true,private_review:true}},key2);
 assert.equal(duplicate.receipt_id,r.receipt_id);assert.equal(duplicate.duplicate,true);
 const rows=box.export();assert.equal(rows.length,1);assert.deepEqual(rows[0].submission,patch);
 assert.equal(rows[0].classification,'unverified');assert.equal(rows[0].review_status,'received');
 assert.match(rows[0].sha256,/^[0-9a-f]{64}$/);
});
test('daily quota and storage caps fail closed and do not insert rejected entries',t=>{
 let now=Date.UTC(2026,11,5);const f=fixture(t,{maxRows:2,maxPerDay:1,clock:()=>now});
 f.box.submit(base,key);expectError(()=>f.box.submit(patch,key2),'QUOTA_EXHAUSTED');
 assert.equal(f.box.export().length,1);now+=86400000;
 f.box.submit(patch,key2);expectError(()=>f.box.submit({...base,title:'Third'},key3),'INBOX_FULL');
 assert.equal(f.box.export().length,2);
 const small=fixture(t,{maxBytes:10});expectError(()=>small.box.submit(base,key),'INBOX_FULL');
});
test('REST intake returns only receipt, repeated submissions do not consume storage; no public read',async t=>{
 const f=fixture(t);const run=createContributionHandler({enabled:true,host,inbox:f.box});
 let r=await run(request(base));assert.equal(r.status,201);assert.equal(r.headers.get('cache-control'),'no-store');
 const one=await r.json();assert.equal(one.review_required,true);assert.ok(!JSON.stringify(one).includes(base.summary));
 r=await run(request(base));assert.equal(r.status,200);assert.equal((await r.json()).receipt_id,one.receipt_id);
 for(const u of [url,url+'/'+one.receipt_id,'https://'+host+'/admin/export']){
  r=await run(request(null,{url:u,method:'GET'}));assert.ok([404,405].includes(r.status));assert.ok(!(await r.text()).includes(base.summary));
 }
});
test('disabled or wrong route/host/origin, missing consent, malformed and oversized bodies never persist',async t=>{
 const f=fixture(t),run=createContributionHandler({enabled:true,host,inbox:f.box});
 assert.equal((await createContributionHandler({host,inbox:f.box})(request(base))).status,503);
 for(const [opts,code] of [[{url:'https://wrong.invalid/v1/contributions'},403],[{headers:{origin:'https://wrong.invalid'}},403],
 [{url:url+'?x=1'},403],[{headers:{'aisn-data-consent':'none'}},403],[{headers:{'content-type':'text/plain'}},415],
 [{headers:{'content-encoding':'gzip'}},415],[{raw:'{broken'},400],[{raw:'x'.repeat(MAX_BODY+1)},413],
 [{headers:{'content-length':'2'}},400]]){
 const r=await run(request(base,opts));assert.equal(r.status,code);
 }
 const r=await run(request({...base,summary:'token: FAKEEXAMPLEKEY1234567890'}));
 assert.equal(r.status,400);assert.ok(!(await r.text()).includes('FAKEEXAMPLE'));
 assert.equal(f.box.export().length,0);
});
test('storage failure is generic and never echoes input',async()=>{
 const run=createContributionHandler({enabled:true,host,inbox:{submit(){throw Error('private path');}}});
 const r=await run(request(base));assert.equal(r.status,503);assert.deepEqual(await r.json(),{schema_version:1,status:'error',error:{code:'INTAKE_UNAVAILABLE'}});
});

test('local inbox refuses public files and symlinks; created file is private',t=>{
 const dir=mkdtempSync(join(tmpdir(),'aisn-inbox-mode-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const p=join(dir,'db'),link=join(dir,'link');
 const box=new ContributionInbox(p);box.close();
 assert.equal(statSync(p).mode&0o777,0o600);
 symlinkSync(p,link);assert.throws(()=>new ContributionInbox(link),/Private inbox/);
 chmodSync(p,0o644);assert.throws(()=>new ContributionInbox(p),/Private inbox/);
});
test('two SQLite connections share deduplication and quota atomically',t=>{
 const dir=mkdtempSync(join(tmpdir(),'aisn-inbox-shared-')),p=join(dir,'db');
 const a=new ContributionInbox(p,{maxPerDay:1}),b=new ContributionInbox(p,{maxPerDay:1});
 t.after(()=>{a.close();b.close();rmSync(dir,{recursive:true,force:true});});
 const r=a.submit(base,key);assert.equal(b.submit(base,key).receipt_id,r.receipt_id);
 expectError(()=>b.submit(patch,key2),'QUOTA_EXHAUSTED');assert.equal(a.export().length,1);
});

test('constrained patch text blocks protected paths, alternate headers, modes, binary and traversal',()=>{
 const asPatch=d=>({...patch,patch:{...patch.patch,diff:d}});
 for(const path of ['../README.md','docs/../README.md','docs/.git/config','docs/a/../../bad.md','.github/workflows/ci.yml','packages/foo/wrangler.toml','packages/foo/config.mjs','packages/foo/secret.ts','packages/foo/key.mjs','packages/foo/node_modules/a.js','docs/licenses/one.md','docs/LICENSES/one.md','packages/foo/a\\b.mjs','docs/a b.md','docs/CON.md','docs/README.md.','package.json','packages/foo/dist/a.js']){
  expectError(()=>normalizeSubmission(asPatch(diff.replaceAll('docs/demo.md',path))),'INVALID_INPUT');
 }
 for(const d of [
  diff.replace('+++ b/docs/demo.md','+++ b/docs/other.md'),
  diff.replace('b/docs/demo.md\n','b/docs/other.md\n'),
  diff.replace('--- a/docs/demo.md','old mode 100644\nnew mode 100755\n--- a/docs/demo.md'),
  diff.replace('--- a/docs/demo.md','index 1234567..7654321 160000\n--- a/docs/demo.md'),
  diff.replace('--- a/docs/demo.md','rename from docs/demo.md\nrename to docs/other.md\n--- a/docs/demo.md'),
  diff.replace('@@ -1 +1 @@','@@ -2,2 +1 @@'),diff+diff,
  diff.replace('-old\n',''),diff+'GIT binary patch\n',diff.replace('--- a/docs/demo.md','--- /dev/null')
 ]) expectError(()=>normalizeSubmission(asPatch(d)),'INVALID_INPUT');
 const create='diff --git a/docs/new.md b/docs/new.md\nnew file mode 100644\nindex 0000000..1234567\n--- /dev/null\n+++ b/docs/new.md\n@@ -0,0 +1 @@\n+new\n';
 const remove='diff --git a/docs/old.md b/docs/old.md\ndeleted file mode 100644\nindex 1234567..0000000\n--- a/docs/old.md\n+++ /dev/null\n@@ -1 +0,0 @@\n-old\n';
 assert.equal(normalizeSubmission(asPatch(create+remove)).patch.diff,create+remove);
});
test('private status capability is separate from receipt; retry and conflict rules',async t=>{
 const f=fixture(t);let run=createContributionHandler({enabled:true,host,inbox:f.box});
 const res=await run(request(base));assert.equal(res.status,201);
 const receipt=await res.json();assert.ok(!JSON.stringify(receipt).includes(key));
 const status=(k)=>run(request(null,{url:url+'/status',method:'GET',headers:{'aisn-submission-key':k}}));
 const r=await status(key);assert.equal(r.status,200);
 assert.deepEqual(await r.json(),{schema_version:1,receipt_id:receipt.receipt_id,status:'received',updated_at:f.box.export()[0].updated_at,published:false,applied:false});
 for(const k of [key2,'',receipt.receipt_id]){const denied=await status(k);assert.equal(denied.status,404);assert.ok(!(await denied.text()).includes(receipt.receipt_id));}
 const other=await run(request(base,{headers:{'aisn-submission-key':key2}}));assert.equal(other.status,409);
 assert.deepEqual(await other.json(),{schema_version:1,status:'error',error:{code:'DUPLICATE_CONTENT'}});
 const conflict=await run(request({...base,title:'Different'}));assert.equal(conflict.status,409);
 assert.equal((await conflict.json()).error.code,'SUBMISSION_CONFLICT');
 const invalid=await run(request(base,{headers:{'aisn-submission-key':'short'}}));assert.equal(invalid.status,400);
 assert.equal((await invalid.json()).error.code,'SUBMISSION_KEY_REQUIRED');
 run=createContributionHandler({enabled:true,host,inbox:f.reopen()});
 const retry=await run(request(base));assert.equal(retry.status,200);assert.equal((await retry.json()).receipt_id,receipt.receipt_id);
 assert.equal((await status(key)).status,200);
 assert.ok(!JSON.stringify(f.box.export()).includes(key));assert.equal(f.box.export().length,1);
});
test('operator review state changes are guarded, persistent and not writable over intake HTTP',async t=>{
 const f=fixture(t);const {receipt_id:id}=f.box.submit(base,key);
 expectError(()=>f.box.review(id,'received','accepted'),'INVALID_TRANSITION');
 f.box.review(id,'received','quarantined');f.box.classifyControlled(id);
 expectError(()=>f.box.review(id,'received','reviewing'),'REVIEW_CONFLICT');
 f.box.review(id,'quarantined','reviewing');f.box.review(id,'reviewing','accepted');
 expectError(()=>f.box.review(id,'accepted','published'),'INVALID_TRANSITION');
 const box=f.reopen(),row=box.export()[0];assert.equal(row.review_status,'accepted');assert.equal(row.classification,'controlled');
 const status=box.status(key);assert.equal(status.status,'accepted');assert.equal(status.published,false);assert.equal(status.applied,false);assert.ok(!('classification' in status));
 const run=createContributionHandler({enabled:true,host,inbox:box});
 assert.equal((await run(request({state:'rejected'},{url:url+'/status'}))).status,405);
 assert.equal((await run(request({state:'rejected'},{url:'https://'+host+'/admin/review'}))).status,404);
 assert.equal(box.status(key).status,'accepted');
 const other=box.submit(patch,key2);box.review(other.receipt_id,'received','rejected');
 assert.equal(box.status(key2).status,'rejected');
});
test('A.1 refuses legacy inbox instead of destroying or silently migrating records',async t=>{
 const {DatabaseSync}=await import('node:sqlite');
 const dir=mkdtempSync(join(tmpdir(),'aisn-inbox-legacy-')),p=join(dir,'db');
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const db=new DatabaseSync(p);chmodSync(p,0o600);
 db.exec("CREATE TABLE inbox(id TEXT); INSERT INTO inbox VALUES ('old-record')");
 db.close();
 assert.throws(()=>new ContributionInbox(p),/Legacy inbox requires explicit migration/);
 const reader=new DatabaseSync(p);
 assert.equal(reader.prepare('SELECT id FROM inbox').get().id,'old-record');
 assert.equal(reader.prepare('PRAGMA user_version').get().user_version,0);
 reader.close();
});

test('R11 REST wire ambiguity is denied before storage; exact normalized receipt still deduplicates',async t=>{
 const f=fixture(t),run=createContributionHandler({enabled:true,host,inbox:f.box});
 const text=JSON.stringify(base);
 for(const raw of [text.replace('"title":','"title":"shadow","title":'),
   text.replace('"title":','"title":"shadow","\\u0074itle":'),
   text.replace('"private_review":true','"private_review":false,"private_review":true'),
   text.replace('"schema_version":1','"schema_version":1e0'),
   text.replace('"summary":','"summary":"\\ud800","summary":'),
   Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),Buffer.from(text)]),
   Buffer.concat([Buffer.from(text.slice(0,-1)),Buffer.from([0xff,0x7d])])]){
   assert.equal((await run(request(null,{raw}))).status,400);
 }
 assert.equal(f.box.export().length,0);
 const a=await run(request(base));assert.equal(a.status,201);
 const b=await run(request(null,{raw:' \n'+JSON.stringify({...base,consent:{authorized_by_operator:true,public_posting:false,private_review:true},title:' Add example '},null,2)+'\t'}));
 assert.equal(b.status,200);assert.equal((await b.json()).receipt_id,(await a.json()).receipt_id);
 const row=f.box.export()[0],pin=createHash('sha256').update(JSON.stringify(normalizeSubmission(base))).digest('hex');
 assert.equal(row.sha256,pin);assert.deepEqual(row.submission,base);assert.equal(f.box.export().length,1);
});
test('R11 MCP ambiguous raw envelope is rejected before the SDK or inbox sees it',async t=>{
 const f=fixture(t);
 const valid={jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'submit_contribution',arguments:base}};
 const text=JSON.stringify(valid);
 const req=raw=>new Request('https://'+host+'/mcp',{method:'POST',headers:{'content-type':'application/json','accept':'application/json, text/event-stream','aisn-data-consent':'private-review-only','aisn-submission-key':key},body:raw});
 for(const raw of [text.replace('"id":1','"id":1,"id":2'),text.replace('"title":','"title":"shadow","\\u0074itle":'),text.replace('"id":1','"id":1e0')]){
   await assert.rejects(contributionMcp(req(raw),f.box),e=>e.code==='INVALID_INPUT');
 }
 assert.equal(f.box.export().length,0);
 const good=await contributionMcp(req(text),f.box);assert.equal(good.status,200,await good.clone().text());
 assert.equal(f.box.export().length,1);
 assert.equal(f.box.export()[0].sha256,createHash('sha256').update(JSON.stringify(normalizeSubmission(base))).digest('hex'));
});
