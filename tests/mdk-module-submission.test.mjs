import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash,randomBytes } from 'node:crypto';
import { mkdtempSync,rmSync,readFileSync,writeFileSync,existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync,execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { exportModulePackage,verifyModulePackage } from '../packages/mdk/module-package.mjs';
import { prepareModuleSubmission,verifyModuleSubmission,checkModuleSubmissionBytes } from '../packages/mdk/module-submission.mjs';
import { parseMdkPatch,renderMdkPatch,verifyMdkPatchBinding } from '../packages/contribution/mdk-patch.mjs';
import { validatePatch } from '../packages/contribution/patch-policy.mjs';
import { normalizeSubmission } from '../packages/contribution/contract.mjs';
import { ContributionInbox } from '../packages/contribution/inbox.mjs';
import { CloudInbox } from '../packages/contribution/cloud/store.mjs';
import { digest } from '../packages/contribution/cloud/policy.mjs';
import { prepareSubmission,requestPrepared } from '../packages/contribution/client.mjs';
import { parseExactPatch,transformFile } from '../packages/github-app/exact-patch.mjs';
import { inspectPatch,verifyCapture,inspectPrivatePatch } from '../packages/github-app/review-workbench.mjs';
const hash=s=>createHash('sha256').update(s).digest('hex');
const base='a'.repeat(40),key='b'.repeat(64),id='11111111-1111-4111-8111-111111111111',time='2026-12-05T02:00:00.000Z';
const node=(args,input)=>spawnSync(process.execPath,['scripts/mdk.mjs',...args],{input,timeout:10000,maxBuffer:1048576});
function fixture(t,license='Apache-2.0'){
  const slug='mdk-submit-'+randomBytes(8).toString('hex'),dir='packages/modules/'+slug;
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const r=node(['scaffold',slug]);assert.equal(r.status,0,r.stderr?.toString());
  const raw=exportModulePackage(process.cwd(),slug,license,true);
  const pin=verifyModulePackage(raw).bundle_sha256;
  const opts={baseCommit:base,expectedBundleSha256:pin,approvePrivateReview:true};
  return {slug,dir,raw,pin,opts};
}
const input=f=>prepareModuleSubmission(f.raw,f.opts);
const altered=s=>({...s,patch:{...s.patch,provenance:'AISN-MDK-MODULE-PACKAGE-v1 SHA256 '+'0'.repeat(64)}});
function cloud(t){
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  const storage={sql:{exec(q,...args){if(args.length===0&&q.includes(';')){db.exec(q);return {toArray:()=>[]};}
    const stmt=db.prepare(q);if(/^\s*SELECT/i.test(q))return {toArray:()=>stmt.all(...args)};
    stmt.run(...args);return {toArray:()=>[]};}},
    transactionSync(fn){db.exec('BEGIN IMMEDIATE');try{const v=fn();db.exec('COMMIT');return v;}catch(e){db.exec('ROLLBACK');throw e;}}};
  return {db,box:new CloudInbox(storage,{maxRows:1000,maxBytes:8388608,maxPerDay:100})};
}
test('M10.3 checked package maps to exact five file additions and reversible pin',async t=>{
  const f=fixture(t),s=input(f),v=verifyModuleSubmission(s,f.pin);
  assert.equal(v.bundle_sha256,f.pin);assert.equal(v.status,'MODULE_SUBMISSION_BYTES_VALID');
  assert.equal(v.publication_consent,'NOT_GRANTED');assert.equal(v.authority,'UNVERIFIED');
  assert.deepEqual(normalizeSubmission(s),s);assert.equal(s.consent.public_posting,false);
  assert.deepEqual(input(f),s);assert.ok(await verifyMdkPatchBinding(s,digest));
  const pkg=JSON.parse(f.raw),files=parseExactPatch(s.patch.diff);
  assert.equal(files.length,5);
  for(let i=0;i<files.length;i++){assert.equal(files[i].mode,'new');const out=await transformFile(files[i],null);
    assert.equal(out.path,f.dir+'/'+pkg.files[i].path);assert.equal(out.text,pkg.files[i].content);}
});
test('M10.3 explicit private-review consent, exact bundle and base; non-Apache not converted',t=>{
  const f=fixture(t),g=fixture(t,'MIT');
  for(const opts of [{...f.opts,approvePrivateReview:false},{...f.opts,baseCommit:'main'},{...f.opts,baseCommit:'0'.repeat(40)},{...f.opts,expectedBundleSha256:'c'.repeat(64)}])assert.throws(()=>prepareModuleSubmission(f.raw,opts));
  assert.throws(()=>prepareModuleSubmission(g.raw,g.opts),/BRIDGE_LICENSE_UNSUPPORTED/);
  const s=input(f);assert.throws(()=>normalizeSubmission({...s,consent:{...s.consent,public_posting:true}}));
});
test('M10.3 only complete new MDK group allows exact template config; legacy policy unchanged',t=>{
  const f=fixture(t),s=input(f),diff=s.patch.diff,group=parseMdkPatch(diff);
  assert.ok(validatePatch(diff));
  const cfgStart=diff.indexOf('diff --git a/'+f.dir+'/tsconfig.json');
  for(const bad of [diff.slice(cfgStart),diff.replace('"outDir": "./dist"','"outDir": "/tmp"'),diff.replace('new file mode 100644','new file mode 120000'),
    diff.replace('@@ -0,0 +1,','@@ -1,0 +1,'),diff.replaceAll(f.dir+'/fixture.mjs',f.dir+'-other/fixture.mjs'),
    diff+'diff --git a/docs/x.md b/docs/x.md\nnew file mode 100644\n--- /dev/null\n+++ b/docs/x.md\n@@ -0,0 +1 @@\n+x\n'])assert.equal(validatePatch(bad),false);
  assert.equal(validatePatch(renderMdkPatch('token-module',group.files)),false);
  assert.equal(validatePatch('diff --git a/docs/x.md b/docs/x.md\nnew file mode 100644\n--- /dev/null\n+++ b/docs/x.md\n@@ -0,0 +1 @@\n+x\n'),true);
  assert.throws(()=>normalizeSubmission({...s,title:'Other'}));
});
test('M10.3 local and cloud candidate stores reject false bundle before write',async t=>{
  const f=fixture(t),s=input(f),bad=altered(s),box=new ContributionInbox(':memory:');t.after(()=>box.close());
  assert.deepEqual(normalizeSubmission(bad),bad); // syntax alone is not binding
  assert.throws(()=>verifyModuleSubmission(bad),/MODULE_BUNDLE_MISMATCH/);
  assert.equal(await verifyMdkPatchBinding(bad,digest),false);
  assert.throws(()=>box.submit(bad,key),e=>e.code==='INVALID_INPUT');
  assert.equal(box.export().length,0);
  const c=cloud(t);await assert.rejects(c.box.submit(bad,key),e=>e.code==='INVALID_INPUT');
  assert.equal(c.db.prepare('select count(*) as n from inbox').get().n,0);
  for(const r of [box.submit(s,key),await c.box.submit(s,key)]){assert.equal(r.status,'received_for_review');assert.equal(r.published,false);assert.equal(r.applied,false);}
  assert.deepEqual(box.export()[0].submission,s);
  assert.equal(JSON.parse(c.db.prepare('select payload from inbox').get().payload).patch.diff,s.patch.diff);
});
test('M10.3 client prepare stores only checked proposal and requires another explicit send approval',t=>{
  const f=fixture(t),s=input(f),root=mkdtempSync(join(tmpdir(),'aisn-mdk-client-')),state=join(root,'state');t.after(()=>rmSync(root,{recursive:true,force:true}));
  assert.throws(()=>prepareSubmission(altered(s),{root:state}));assert.equal(existsSync(state),false);
  const prepared=prepareSubmission(s,{root:state});assert.equal(prepared.status,'prepared_not_sent');
  let calls=0;assert.throws(()=>requestPrepared('submit',prepared.local_id,{root:state,transport(){calls++;}}),/EXPLICIT_APPROVAL_REQUIRED/);assert.equal(calls,0);
});
test('M10.3 owner workbench reconstructs package and verifies exact base without applying',t=>{
  const f=fixture(t),repo=mkdtempSync(join(tmpdir(),'aisn-mdk-review-'));t.after(()=>rmSync(repo,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',['-C',repo,...args],{encoding:'utf8'}).trim();
  git('init','-q','-b','main');git('config','user.email','fixture@example.invalid');git('config','user.name','Fixture');writeFileSync(join(repo,'README.md'),'base\n');git('add','.');git('commit','-qm','base');
  const s=prepareModuleSubmission(f.raw,{...f.opts,baseCommit:git('rev-parse','HEAD')});
  const envelope=result=>({schema_version:1,status:'ok',result});
  const capture=submission=>{const sha256=hash(JSON.stringify(submission));
    return {repo,receiptId:id,exportEnvelope:envelope({records:[{receipt_id:id,sha256,received_at:time,updated_at:time,classification:'unverified',review_status:'accepted',submission}],next_cursor:null}),
      consentEnvelope:envelope({schema_version:1,receipt_id:id,scope:'public_github_draft_pr_exact_patch',repository:'Sedoff726/aisn-agent-gateway',submission_sha256:sha256,patch_sha256:hash(submission.patch.diff),revision:1,consent:'granted',updated_at:time,published:false,applied:false,eligible_for_next_review_gate:true})};};
  const before=git('status','--porcelain'),publicInput=capture(s);
  const privateInput={repo,receiptId:id,exportEnvelope:publicInput.exportEnvelope,
    expectedRecordSha256:hash(JSON.stringify(publicInput.exportEnvelope.result.records[0]))};
  const r=inspectPrivatePatch(privateInput);
  assert.equal(r.scope,'private_owner_exact_patch_applicability');assert.equal(inspectPatch(publicInput).local_apply_check,true);assert.equal(r.local_apply_check,true);assert.equal(r.publication_authorized,false);
  assert.equal(r.paths.length,5);assert.equal(git('status','--porcelain'),before);assert.equal(existsSync(join(repo,f.dir)),false);
  const b=capture(altered(s));assert.throws(()=>verifyCapture(b.exportEnvelope,b.consentEnvelope,id),/MODULE_PACKAGE_BINDING_MISMATCH/);
});
test('M10.3 CLI preview, canonical check and bounded invalid input; no send',t=>{
  const f=fixture(t),args=['package-proposal','--base',base,'--bundle',f.pin,'--approve-private-review'];
  const r=node(args,f.raw);assert.equal(r.status,0,r.stderr.toString());
  const c=node(['proposal-check'],r.stdout);assert.equal(c.status,0,c.stderr.toString());assert.equal(JSON.parse(c.stdout).bundle_sha256,f.pin);
  assert.deepEqual(JSON.parse(c.stdout),checkModuleSubmissionBytes(r.stdout));
  assert.equal(node(args.slice(0,-1),f.raw).status,2);
  assert.equal(node(['proposal-check'],Buffer.from(JSON.stringify(altered(input(f)))+'\n')).status,2);
  assert.throws(()=>checkModuleSubmissionBytes(Buffer.from(JSON.stringify(JSON.parse(r.stdout),null,2)+'\n')));
});
