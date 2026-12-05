import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {CloudInbox} from '../packages/contribution/cloud/store.mjs';
import {DispatchGate,DISPATCH_ACK} from '../packages/contribution/cloud/dispatch.mjs';
import {CONSENT_SCOPE,CONSENT_REPOSITORY} from '../packages/contribution/publication-consent.mjs';
import {inspectPatch,approveReview} from '../packages/github-app/review-workbench.mjs';
import {parseExactPatch,transformFile,blobSha} from '../packages/github-app/exact-patch.mjs';
import {publishDraft,DRAFT_PREFIX} from '../packages/github-app/publication-adapter.mjs';

const key='a'.repeat(64),repoId=1477153234,root='/repos/'+CONSENT_REPOSITORY,time='2026-12-05T03:00:00.000Z';
const diff='diff --git a/docs/example.md b/docs/example.md\n--- a/docs/example.md\n+++ b/docs/example.md\n@@ -1,3 +1,3 @@\n first\n-old\n+new\n last\ndiff --git a/docs/added.md b/docs/added.md\nnew file mode 100644\n--- /dev/null\n+++ b/docs/added.md\n@@ -0,0 +1 @@\n+hello\ndiff --git a/docs/remove.md b/docs/remove.md\ndeleted file mode 100644\n--- a/docs/remove.md\n+++ /dev/null\n@@ -1 +0,0 @@\n-delete me\n';
const old='first\nold\nlast\n',removed='delete me\n',unchanged='same\n';
const env=result=>({schema_version:1,status:'ok',result});
function sqlite(t){
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec('PRAGMA foreign_keys=ON');
  const storage={sql:{exec(q,...params){if(!params.length&&q.includes(';')){db.exec(q);return {toArray:()=>[]};}
    const stmt=db.prepare(q);if(/^\s*SELECT/i.test(q))return {toArray:()=>stmt.all(...params)};stmt.run(...params);return {toArray:()=>[]};}},
    transactionSync(fn){db.exec('BEGIN IMMEDIATE');try{const v=fn();db.exec('COMMIT');return v;}catch(e){db.exec('ROLLBACK');throw e;}}};
  const inbox=new CloudInbox(storage,{maxRows:1000,maxBytes:8388608,maxPerDay:100});
  return {inbox,gate:new DispatchGate(inbox),db};
}
async function fixture(t){
  const repo=mkdtempSync(join(tmpdir(),'aisn-publish-test-'));t.after(()=>rmSync(repo,{recursive:true,force:true}));
  const git=(args,input)=>execFileSync('git',['-C',repo,...args],{input,encoding:'utf8'}).trim();
  git(['init','-q','-b','main']);git(['config','user.email','fixture@example.invalid']);git(['config','user.name','Fixture']);
  mkdirSync(join(repo,'docs'));writeFileSync(join(repo,'docs/example.md'),old);
  writeFileSync(join(repo,'docs/remove.md'),removed);writeFileSync(join(repo,'README.md'),unchanged);
  git(['add','.']);git(['commit','-qm','fixture']);const base=git(['rev-parse','HEAD']),tree=git(['rev-parse','HEAD^{tree}']);
  const listing=sha=>git(['ls-tree','-r','-t',sha]).split('\n').map(l=>{const m=/^(\d+) (\S+) ([a-f0-9]{40})\t(.+)$/.exec(l);return {mode:m[1],type:m[2],sha:m[3],path:m[4]};});
  const before=listing(tree);
  // Independent Git reference result, only in synthetic disposable repo; revert index after.
  git(['apply','--cached','-'],diff);const expectedTree=git(['write-tree']),after=listing(expectedTree);git(['read-tree',base]);
  const {inbox,gate,db}=sqlite(t);
  const submission={schema_version:1,kind:'code_patch',title:'Private title',summary:'Private summary',consent:{private_review:true,public_posting:false,authorized_by_operator:true},
    patch:{base_commit:base,diff,license:'Apache-2.0',rights_confirmed:true,provenance:'Private provenance'}};
  const receipt=await inbox.submit(submission,key);inbox.review(receipt.receipt_id,'received','reviewing');inbox.review(receipt.receipt_id,'reviewing','accepted');
  const v=await inbox.consent(key),grant={schema_version:1,scope:CONSENT_SCOPE,repository:CONSENT_REPOSITORY,submission_sha256:v.submission_sha256,patch_sha256:v.patch_sha256,expected_revision:0,decision:'grant'};
  await inbox.consent(key,grant);
  const captures={repo,receiptId:receipt.receipt_id,exportEnvelope:env(inbox.export(null,10)),consentEnvelope:env(await inbox.consent(null,null,receipt.receipt_id,v.submission_sha256))};
  const report=inspectPatch(captures),review=approveReview(captures,report.review_sha256);
  const plan={schema_version:1,receipt_id:receipt.receipt_id,submission_sha256:v.submission_sha256,patch_sha256:v.patch_sha256,base_commit:base,consent_revision:1,review_sha256:review.review_sha256};
  const p=await gate.prepare(plan);
  await gate.agent(key,{schema_version:1,plan_id:p.plan_id,consent_revision:1,patch_sha256:v.patch_sha256},DISPATCH_ACK);
  const calls=[];let ref,draft,head='9'.repeat(40),reads=0;
  const blobs=new Map([[await blobSha(old),old],[await blobSha(removed),removed]]);
  const ok=(body,status=200)=>({status,body});
  const transport=async req=>{
    calls.push(req);assert.equal(req.redirect,'error');assert.ok(req.path.startsWith(root));
    const path=req.path.slice(root.length),b=req.body;
    if(req.method==='GET'){
      if(path==='')return ok({id:repoId,full_name:CONSENT_REPOSITORY,default_branch:'main',private:false});
      if(path==='/git/ref/heads/main'){reads++;return ok({ref:'refs/heads/main',object:{type:'commit',sha:base}});}
      if(path==='/git/commits/'+base)return ok({sha:base,tree:{sha:tree}});
      if(path==='/git/trees/'+tree+'?recursive=1')return ok({sha:tree,truncated:false,tree:before});
      if(path==='/git/trees/'+expectedTree+'?recursive=1')return ok({sha:expectedTree,truncated:false,tree:after});
      if(path==='/pulls/42'){assert.ok(draft);return ok(draft);}
      if(path.startsWith('/git/blobs/')){const sha=path.split('/').at(-1),x=blobs.get(sha);return ok({sha,encoding:'base64',size:Buffer.byteLength(x),content:Buffer.from(x).toString('base64')});}
    }
    assert.equal(req.method,'POST');
    assert.equal(db.prepare('SELECT count(*) n FROM dispatch_attempt').get().n,1);
    if(path==='/git/blobs')return ok({sha:await blobSha(Buffer.from(b.content,'base64').toString())},201);
    if(path==='/git/trees'){
      assert.equal(b.base_tree,tree);
      assert.deepEqual(b.tree,[
        {path:'docs/example.md',mode:'100644',type:'blob',sha:await blobSha('first\nnew\nlast\n')},
        {path:'docs/added.md',mode:'100644',type:'blob',sha:await blobSha('hello\n')},
        {path:'docs/remove.md',mode:'100644',type:'blob',sha:null}
      ]);return ok({sha:expectedTree},201);
    }
    if(path==='/git/commits'){assert.deepEqual(b.parents,[base]);assert.equal(b.tree,expectedTree);return ok({sha:head,tree:{sha:expectedTree},parents:[{sha:base}]},201);}
    if(path==='/git/refs'){assert.ok(b.ref.startsWith('refs/heads/'+DRAFT_PREFIX));assert.equal(b.sha,head);ref=b.ref.slice('refs/heads/'.length);return ok({ref:b.ref,object:{sha:head,type:'commit'}},201);}
    if(path==='/pulls'){assert.equal(b.head,ref);assert.equal(b.draft,true);assert.equal(b.base,'main');draft={number:42,draft:true,state:'open',merged:false,head:{ref,sha:head,repo:{id:repoId}},base:{ref:'main',sha:base,repo:{id:repoId}}};return ok(draft,201);}
    assert.fail('unexpected request '+req.method+' '+path);
  };
  return {args:{approved:true,submission,review,planId:p.plan_id,gate,transport},inbox,gate,grant,db,calls,base,expectedTree};
}

test('E4B exact transformation matches real Git add/modify/delete, no fuzzy apply or unsafe modes',async()=>{
  const fs=parseExactPatch(diff);
  assert.equal((await transformFile(fs[0],old)).text,'first\nnew\nlast\n');
  assert.equal((await transformFile(fs[1],null)).text,'hello\n');assert.equal((await transformFile(fs[2],removed)).sha,null);
  await assert.rejects(transformFile(fs[0],'prefix\n'+old),/EXACT_HUNK_MISMATCH/);
  await assert.rejects(transformFile(fs[1],'already exists\n'),/BASE_FILE_UNSUPPORTED/);
  assert.throws(()=>parseExactPatch(diff.replace('100644','100755')),/UNSUPPORTED_EXACT_PATCH/);
  assert.throws(()=>parseExactPatch(diff.replace('+new','+new\n\\ No newline at end of file')),/UNSUPPORTED_EXACT_PATCH/);
});
test('E4B real gate plus fake GitHub publishes exactly one draft; no private metadata or arbitrary writes',async t=>{
  const f=await fixture(t),result=await publishDraft(f.args);
  assert.equal(result.publication_verified,true);assert.equal(result.pr_number,42);assert.equal(result.merged,false);
  assert.deepEqual(f.calls.filter(x=>x.method==='POST').map(x=>x.path.slice(root.length)),['/git/blobs','/git/blobs','/git/trees','/git/commits','/git/refs','/pulls']);
  assert.doesNotMatch(JSON.stringify(f.calls),/Private title|Private summary|Private provenance/);assert.ok(!JSON.stringify(f.calls).includes(f.args.review.receipt_id));
  assert.equal((await f.gate.agent(key)).publication,'draft_verified');
  assert.equal((await f.inbox.status(key)).published,true);
  assert.equal((await f.inbox.consent(key)).published,true);
  const posts=f.calls.filter(x=>x.method==='POST').length;
  await assert.rejects(publishDraft(f.args),/DISPATCH_NOT_STARTED/);
  assert.equal(f.calls.filter(x=>x.method==='POST').length,posts);
});
test('E4B strict approval and stale main/withdrawal before claim zero writes',async t=>{
  const f=await fixture(t);
  await assert.rejects(publishDraft({...f.args,approved:false}),/EXPLICIT_OWNER_APPROVAL_REQUIRED/);
  await assert.rejects(publishDraft({...f.args,review:{...f.args.review,review_sha256:'f'.repeat(64)}}),/OWNER_REVIEW_MISMATCH/);
  await assert.rejects(publishDraft({...f.args,transport:async req=>req.path.endsWith('/git/ref/heads/main')?{status:200,body:{ref:'refs/heads/main',object:{type:'commit',sha:'f'.repeat(40)}}}:f.args.transport(req)}),/LIVE_MAIN_CHANGED/);
  let mainReads=0;
  await assert.rejects(publishDraft({...f.args,transport:async req=>{
    const r=await f.args.transport(req);
    if(req.path.endsWith('/git/ref/heads/main')&&++mainReads===2)await f.inbox.consent(key,{...f.grant,expected_revision:1,decision:'revoke'});
    return r;
  }}),/DISPATCH_NOT_STARTED/);
  assert.equal(f.calls.filter(x=>x.method==='POST').length,0);
  assert.equal(f.db.prepare('SELECT count(*) n FROM dispatch_attempt').get().n,0);
});
test('E4B ambiguous write, wrong tree and no replay; journal persists',async t=>{
  const f=await fixture(t);
  await assert.rejects(publishDraft({...f.args,transport:async req=>{
    if(req.method==='POST'&&req.path.endsWith('/git/trees')){await f.args.transport(req);throw Error('synthetic timeout');}
    return f.args.transport(req);
  }}),/DISPATCH_OUTCOME_UNCERTAIN/);
  assert.equal((await f.gate.agent(key)).publication,'uncertain');
  assert.equal((await f.inbox.status(key)).published,null);
  assert.equal((await f.inbox.consent(key)).published,null);
  const writes=f.calls.filter(x=>x.method==='POST').length;
  await assert.rejects(publishDraft(f.args),/DISPATCH_NOT_STARTED/);
  assert.equal(f.calls.filter(x=>x.method==='POST').length,writes);
});
test('E4B unexpected post-write tree stops before branch or draft',async t=>{
  const f=await fixture(t);
  await assert.rejects(publishDraft({...f.args,transport:async req=>{
    const r=await f.args.transport(req);
    if(req.path.endsWith('/git/trees/'+f.expectedTree+'?recursive=1'))r.body.tree=r.body.tree.filter(e=>e.path!=='README.md');
    return r;
  }}),/DISPATCH_OUTCOME_UNCERTAIN/);
  assert.ok(!f.calls.some(x=>x.method==='POST'&&/\/(refs|pulls)$/.test(x.path)));
});

test('E4B changed live main after blob/commit prevents branch; mismatched draft read is not verified',async t=>{
  const f=await fixture(t);let reads=0;
  await assert.rejects(publishDraft({...f.args,transport:async req=>{
    const response=await f.args.transport(req);
    if(req.path.endsWith('/git/ref/heads/main')&&++reads===3)response.body.object.sha='f'.repeat(40);
    return response;
  }}),/DISPATCH_OUTCOME_UNCERTAIN/);
  assert.ok(!f.calls.some(x=>x.method==='POST'&&/\/(refs|pulls)$/.test(x.path)));
  const g=await fixture(t);
  await assert.rejects(publishDraft({...g.args,transport:async req=>{
    const response=await g.args.transport(req);
    if(req.method==='GET'&&req.path.endsWith('/pulls/42'))response.body.draft=false;
    return response;
  }}),/DISPATCH_OUTCOME_UNCERTAIN/);
  assert.equal((await g.gate.agent(key)).publication,'uncertain');
});
