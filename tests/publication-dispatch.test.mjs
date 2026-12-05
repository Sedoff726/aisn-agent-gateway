import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {CloudInbox} from '../packages/contribution/cloud/store.mjs';
import {DispatchGate,DISPATCH_ACK} from '../packages/contribution/cloud/dispatch.mjs';
import {CONSENT_SCOPE,CONSENT_REPOSITORY} from '../packages/contribution/publication-consent.mjs';
const key='a'.repeat(64),other='b'.repeat(64),base='c'.repeat(40),review='d'.repeat(64);
const diff='diff --git a/docs/example.md b/docs/example.md\n--- a/docs/example.md\n+++ b/docs/example.md\n@@ -1 +1 @@\n-old\n+new\n';
const fixture={schema_version:1,kind:'code_patch',title:'Synthetic test',summary:'Synthetic test',consent:{private_review:true,public_posting:false,authorized_by_operator:true},
 patch:{base_commit:base,diff,license:'Apache-2.0',rights_confirmed:true,provenance:'Synthetic fixture'}};
function setup(t){
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec('PRAGMA foreign_keys=ON');
  const storage={sql:{exec(q,...params){if(!params.length&&q.includes(';')){db.exec(q);return {toArray:()=>[]};}
    const stmt=db.prepare(q);if(/^\s*(SELECT|PRAGMA)/i.test(q))return {toArray:()=>stmt.all(...params)};
    stmt.run(...params);return {toArray:()=>[]};}},transactionSync(fn){db.exec('BEGIN IMMEDIATE');try{const v=fn();db.exec('COMMIT');return v;}catch(e){db.exec('ROLLBACK');throw e;}}};
  const inbox=new CloudInbox(storage,{maxRows:1000,maxBytes:8388608,maxPerDay:100});
  let now=Date.now();const gate=()=>new DispatchGate(inbox,()=>now);
  const eligible=async(token=key,submission=fixture)=>{
    const r=await inbox.submit(submission,token);
    inbox.review(r.receipt_id,'received','reviewing');inbox.review(r.receipt_id,'reviewing','accepted');
    const v=await inbox.consent(token);
    const grant={schema_version:1,scope:CONSENT_SCOPE,repository:CONSENT_REPOSITORY,submission_sha256:v.submission_sha256,patch_sha256:v.patch_sha256,expected_revision:0,decision:'grant'};
    await inbox.consent(token,grant);
    const plan={schema_version:1,receipt_id:r.receipt_id,submission_sha256:v.submission_sha256,patch_sha256:v.patch_sha256,base_commit:base,consent_revision:1,review_sha256:review};
    return {plan,grant,token};
  };
  return {inbox,gate,eligible,db,advance:n=>now+=n};
}
const match=p=>({schema_version:1,plan_id:p.plan_id,consent_revision:p.consent_revision,patch_sha256:p.patch_sha256});
const claim=(plan,p)=>({...plan,plan_id:p.plan_id,live_main:plan.base_commit});
test('E4A exact prepare, private final consent, atomic claim, restart and no retry',async t=>{
  const {gate,eligible}=setup(t),{plan}=await eligible(),g=gate();
  assert.equal((await g.agent(key)).state,'not_prepared');
  const p=await g.prepare(plan);assert.equal(p.state,'awaiting_confirmation');
  assert.deepEqual(await g.prepare(plan),p);
  await assert.rejects(g.prepare({...plan,review_sha256:'e'.repeat(64)}),/DISPATCH_CONFLICT/);
  assert.throws(()=>g.claim(claim(plan,p)),/DISPATCH_CONFLICT/);
  await assert.rejects(g.agent(other),/STATUS_NOT_FOUND/);
  await assert.rejects(g.agent(key,match(p),'wrong'),/DISPATCH_CONFIRMATION_REQUIRED/);
  await assert.rejects(g.agent(key,{...match(p),patch_sha256:'f'.repeat(64)},DISPATCH_ACK),/DISPATCH_CONFLICT/);
  assert.equal((await g.agent(key,match(p),DISPATCH_ACK)).state,'confirmed');
  assert.equal((await gate().agent(key)).state,'confirmed');
  assert.throws(()=>g.claim({...claim(plan,p),live_main:'e'.repeat(40)}),/INVALID_INPUT/);
  const r=g.claim(claim(plan,p));assert.equal(r.diff,diff);assert.equal(r.publication,'not_verified');
  assert.equal((await gate().agent(key)).state,'dispatch_started');
  assert.equal(g.journal({schema_version:1,base_commit:plan.base_commit,patch_sha256:plan.patch_sha256}).state,'started_unknown');
  assert.throws(()=>gate().claim(claim(plan,p)),/DISPATCH_CONFLICT/);
  await assert.rejects(g.prepare(plan),/DISPATCH_CONFLICT/);
});
test('E4A revoke before claim denies; regrant requires distinct final confirmation; expiry and control exclusion',async t=>{
  const {inbox,gate,eligible,advance}=setup(t),{plan,grant}=await eligible(),g=gate(),p=await g.prepare(plan);
  await g.agent(key,match(p),DISPATCH_ACK);
  await inbox.consent(key,{...grant,decision:'revoke',expected_revision:1});
  assert.equal((await g.agent(key)).state,'inactive');
  assert.throws(()=>g.claim(claim(plan,p)),/DISPATCH_CONFLICT/);
  await inbox.consent(key,{...grant,expected_revision:2});
  const next={...plan,consent_revision:3},p2=await g.prepare(next);
  assert.notEqual(p2.plan_id,p.plan_id);assert.equal(p2.state,'awaiting_confirmation');
  await assert.rejects(g.agent(key,match(p),DISPATCH_ACK),/DISPATCH_CONFLICT/);
  await g.agent(key,match(p2),DISPATCH_ACK);
  advance(86400001);assert.throws(()=>g.claim(claim(next,p2)),/DISPATCH_CONFLICT/);
  const p3=await g.prepare(next);await g.agent(key,match(p3),DISPATCH_ACK);
  inbox.classify(plan.receipt_id);assert.throws(()=>g.claim(claim(next,p3)),/DISPATCH_CONFLICT/);
});
test('E4A claim then withdrawal recorded; deletion removes private plan, duplicate exact diff cannot start again',async t=>{
  const {inbox,gate,eligible,db}=setup(t),{plan,grant}=await eligible(),g=gate(),p=await g.prepare(plan);
  await g.agent(key,match(p),DISPATCH_ACK);g.claim(claim(plan,p));
  assert.equal((await inbox.consent(key,{...grant,decision:'revoke',expected_revision:1})).consent,'revoked');
  assert.equal((await g.agent(key)).state,'dispatch_started');
  inbox.delete(plan.receipt_id,plan.submission_sha256);
  assert.equal(db.prepare('SELECT count(*) n FROM dispatch_plan').get().n,0);
  assert.equal(db.prepare('SELECT count(*) n FROM dispatch_attempt').get().n,1);
  const j=g.journal({schema_version:1,base_commit:plan.base_commit,patch_sha256:plan.patch_sha256});
  assert.equal(j.state,'started_unknown');assert.ok(j.branch.startsWith('aisn-contribution/'));
  await assert.rejects(g.agent(key),/STATUS_NOT_FOUND/);
  const replacement=await eligible(other,{...fixture,title:'Different metadata'});
  await assert.rejects(g.prepare(replacement.plan),/DISPATCH_CONFLICT/);
});
test('E4A failed transaction on full bounded journal never consumes plan',async t=>{
  const {gate,eligible,db}=setup(t),{plan}=await eligible(),g=gate(),p=await g.prepare(plan);
  await g.agent(key,match(p),DISPATCH_ACK);
  for(let n=0;n<1000;n++)db.prepare('INSERT INTO dispatch_attempt VALUES(?,?,?)').run('fake-'+n,'attempt-'+n,123);
  assert.throws(()=>g.claim(claim(plan,p)),/DISPATCH_JOURNAL_FULL/);
  assert.equal((await g.agent(key)).state,'confirmed');
});
