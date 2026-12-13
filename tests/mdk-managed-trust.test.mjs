import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,randomBytes} from 'node:crypto';
import {rmSync,mkdtempSync,copyFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {exportModulePackage,verifyModulePackage} from '../packages/mdk/module-package.mjs';
import {prepareModuleSubmission} from '../packages/mdk/module-submission.mjs';
import {EVIDENCE_KINDS,ARTIFACT_FLAGS,makeArtifactReview,reviewKeyPin,reviewStatementSha256,
  signSecurityReview,signOwnerApproval,verifyReviewedArtifact,verifyReviewedArtifactBytes,admitExternalModuleExecution} from '../packages/mdk/artifact-review.mjs';

import {DatabaseSync} from 'node:sqlite';
import {openManagedTrust,managedPolicyDigest,signManagedPolicy,POLICY_FORMAT} from '../packages/mdk/managed-trust.mjs';
import {createLocalFixtureApproval} from '../packages/mdk/local-fixture.mjs';
const encode=v=>Buffer.from(JSON.stringify(v));
const sha=b=>createHash('sha256').update(b).digest('hex');
const now=Date.parse('2026-12-08T00:00:01.000Z');
const iso=n=>new Date(n).toISOString();
const role=k=>({key:k.publicKey,sha256:reviewKeyPin(k.publicKey)});
function fixture(t){
  const slug='mdk-trust-'+randomBytes(8).toString('hex');
  t.after(()=>rmSync('packages/modules/'+slug,{recursive:true,force:true}));
  const r=spawnSync(process.execPath,['scripts/mdk.mjs','scaffold',slug],{encoding:'utf8',timeout:10000});
  assert.equal(r.status,0,r.stderr);
  const packageBytes=exportModulePackage(process.cwd(),slug,'Apache-2.0',true);
  const bundle_sha256=verifyModulePackage(packageBytes).bundle_sha256;
  const submission=prepareModuleSubmission(packageBytes,{baseCommit:'a'.repeat(40),expectedBundleSha256:bundle_sha256,approvePrivateReview:true});
  const submission_sha256=sha(encode(submission)),artifactBytes=Buffer.from('synthetic artifact, never executed');
  const reports=EVIDENCE_KINDS.map(kind=>{
    const details=Buffer.from('synthetic fixture only: '+kind);
    return {kind,details,report:encode({format:'AISN-MDK-REVIEW-EVIDENCE-v1',kind,bundle_sha256,artifact_sha256:sha(artifactBytes),submission_sha256,outcome:'PASS',detail_sha256:sha(details)})};
  });
  const inputs={packageBytes,submission,artifactBytes,reports,issuedAt:iso(now-1000),expiresAt:iso(now+86400000),
    acceptedReceipt:{receipt_id:'11111111-1111-4111-8111-111111111111',sha256:submission_sha256,received_at:iso(now-2000),updated_at:iso(now-1500),classification:'unverified',review_status:'accepted',submission}};
  const reviewer=generateKeyPairSync('ed25519'),owner=generateKeyPairSync('ed25519');
  const trust={reviewer:role(reviewer),owner:role(owner),revocations:{as_of:iso(now-1000),valid_until:iso(now+10000),statement_sha256:[],key_sha256:[],bundle_sha256:[],artifact_sha256:[]}};
  const expectedStatementSha256=reviewStatementSha256(makeArtifactReview(inputs));
  const ro={trust,privateKey:reviewer.privateKey,expectedStatementSha256,approveIndependentReview:true,now};
  const oo={trust,privateKey:owner.privateKey,expectedStatementSha256,approveDistributionCandidate:true,now};
  const security=signSecurityReview(inputs,ro),approval=signOwnerApproval(inputs,security,oo);
  return {inputs,trust,reviewer,owner,ro,oo,security,approval,expectedStatementSha256};
}
function denied(result){
  assert.equal(result.status,'DENIED');
  for(const [k,v] of Object.entries(ARTIFACT_FLAGS))assert.equal(result[k],v);
}
function setup(t,db=new DatabaseSync(':memory:')){
  const f=fixture(t);t.after(()=>db.close());
  let clock=now;
  const config={db,realm:'aisn-managed-test',owner:f.trust.owner,reviewer:f.trust.reviewer,expectedHead:null,now:()=>clock};
  const registry=openManagedTrust(config);
  const policy={format:POLICY_FORMAT,realm:config.realm,revision:1,previous_sha256:null,owner_sha256:config.owner.sha256,
    reviewer_sha256:config.reviewer.sha256,as_of:iso(now-1000),valid_until:iso(now+10000),
    revocations:{statement_sha256:[],key_sha256:[],bundle_sha256:[],artifact_sha256:[]}};
  const sign=(p,k=f.owner.privateKey)=>signManagedPolicy(p,{privateKey:k,expectedPolicySha256:managedPolicyDigest(p),approvePolicy:true});
  const raw=sign(policy);
  const review=(r=registry)=>r.review(f.inputs,encode(f.approval));
  const install=()=>registry.installPolicy(raw);
  const change=(head,revocations={},patch={})=>({...policy,revision:2,previous_sha256:head,revocations:{...policy.revocations,...revocations},...patch});
  const opFixture=createLocalFixtureApproval({moduleId:f.approval.statement.module_id,moduleDigest:f.approval.statement.source_sha256,
    profileId:f.approval.statement.profile_id,input:{item_code:'item-alpha'}});
  const allowed=opFixture.host.contract.safety.operations[0];
  const op={inputs:f.inputs,approvalBytes:encode(f.approval),approvedRun:opFixture.host,pinnedManifest:opFixture.host.manifest,request:opFixture.request,
    operation:{kind:allowed.operation_kind,route:opFixture.route,permission_id:allowed.permission_id,data_class:allowed.data_classes[0],side_effect:'NONE',payload_bytes:12},
    usage:{total_attempts:0,rpc_attempts:0,operation_attempts:0}};
  return {...f,db,config,registry,policy,sign,raw,review,install,change,op,setClock:n=>{clock=n;}};
}
test('M10.5 signed explicit owner policy, missing policy fails closed; review is not admission',t=>{
  const f=setup(t);denied(f.review());
  assert.throws(()=>signManagedPolicy(f.policy,{privateKey:f.owner.privateKey,expectedPolicySha256:managedPolicyDigest(f.policy),approvePolicy:false}));
  assert.throws(()=>f.sign(f.policy,f.reviewer.privateKey));
  const r=f.install();assert.equal(r.status,'POLICY_INSTALLED');assert.equal(r.revision,1);assert.equal(r.checkpoint,sha(f.raw));
  for(const [k,v] of Object.entries(ARTIFACT_FLAGS))assert.equal(r[k],v);
  assert.equal(f.review().status,'REVIEW_SIGNATURES_VALID');assert.equal(f.review().runtime_admission,'DENIED');
});
test('M10.5 untrusted owner, foreign realm, malformed signature, expired policy rejected',t=>{
  const f=setup(t),bad=JSON.parse(f.raw);bad.signature_hex='0'.repeat(128);
  const attacker=generateKeyPairSync('ed25519');
  for(const raw of [encode(bad),f.sign({...f.policy,realm:'other'}),f.sign({...f.policy,owner_sha256:reviewKeyPin(attacker.publicKey)},attacker.privateKey),
    f.sign({...f.policy,valid_until:iso(now)}),Buffer.from('{"policy":null,'+f.raw.toString().slice(1))]){
    assert.throws(()=>f.registry.installPolicy(raw));denied(f.review());
  }
  f.install();assert.equal(f.review().status,'REVIEW_SIGNATURES_VALID');
  f.setClock(now+10000);denied(f.review());
});
test('M10.5 monotonic policy and cumulative revocation cannot be rolled back',t=>{
  const f=setup(t),h=f.install().checkpoint,p=f.change(h,{bundle_sha256:[f.approval.statement.bundle_sha256]});
  const h2=f.registry.installPolicy(f.sign(p)).checkpoint;denied(f.review());
  for(const q of [f.policy,p,{...p,revision:3,previous_sha256:h2,revocations:f.policy.revocations},{...p,revision:4,previous_sha256:h2},{...p,revision:3,previous_sha256:h}]){
    assert.throws(()=>f.registry.installPolicy(f.sign(q)));denied(f.review());
  }
  const r=f.registry.installPolicy(f.sign({...p,revision:3,previous_sha256:h2}));
  assert.equal(r.revision,3);denied(f.review());
});
test('M10.5 each separate revocation dimension blocks signed review',t=>{
  for(const key of ['statement_sha256','key_sha256','bundle_sha256','artifact_sha256']){
    const f=setup(t),s=f.approval.statement,h=f.install().checkpoint;
    const values={statement_sha256:f.expectedStatementSha256,key_sha256:f.trust.reviewer.sha256,bundle_sha256:s.bundle_sha256,artifact_sha256:s.artifact_sha256};
    assert.equal(f.review().status,'REVIEW_SIGNATURES_VALID');
    f.registry.installPolicy(f.sign(f.change(h,{[key]:[values[key]]})));
    denied(f.review());
  }
});
test('M10.5 independent checkpoint protects reopened state and concurrent stale instance',t=>{
  const f=setup(t),h=f.install().checkpoint;
  assert.throws(()=>openManagedTrust(f.config),/CHECKPOINT_MISMATCH/);
  const second=openManagedTrust({...f.config,expectedHead:h});assert.equal(f.review(second).status,'REVIEW_SIGNATURES_VALID');
  const p=f.change(h,{artifact_sha256:[f.approval.statement.artifact_sha256]});
  const h2=f.registry.installPolicy(f.sign(p)).checkpoint;
  denied(f.review(second));assert.throws(()=>second.installPolicy(f.sign(p)));
  const reopened=openManagedTrust({...f.config,expectedHead:h2});denied(f.review(reopened));
  f.db.prepare('UPDATE mdk_managed_trust SET raw=? WHERE singleton=1').run(f.raw);
  denied(f.review(reopened));assert.throws(()=>openManagedTrust({...f.config,expectedHead:h2}));
});
test('M10.5 exact existing AMS contract and operation scope only, no live grant',async t=>{
  const f=setup(t);f.install();
  const r=await f.registry.checkOperation(f.op);
  assert.equal(r.status,'CONTRACT_PREFLIGHT_MATCH');assert.equal(r.quota_reservation,'NOT_RUN');
  for(const [k,v] of Object.entries(ARTIFACT_FLAGS))assert.equal(r[k],v);
  for(const change of [{kind:'arbitrary'},{route:{...f.op.operation.route,destination_id:'other'}},{permission_id:'other'},
    {data_class:'PRIVATE'},{side_effect:'CHAIN_WRITE'},{payload_bytes:4097}]){
    denied(await f.registry.checkOperation({...f.op,operation:{...f.op.operation,...change}}));
  }
  denied(await f.registry.checkOperation({...f.op,usage:{total_attempts:1,rpc_attempts:0,operation_attempts:1}}));
  denied(await f.registry.checkOperation({...f.op,request:{...f.op.request,input:{item_code:'different'}}}));
  const manifest=structuredClone(f.op.pinnedManifest);manifest.module.module_digest='0'.repeat(64);
  denied(await f.registry.checkOperation({...f.op,pinnedManifest:manifest}));
});
test('M10.5 revocation during async preflight denies; no untrusted clock or PASS field',async t=>{
  const f=setup(t),h=f.install().checkpoint;
  const pending=f.registry.checkOperation(f.op);
  f.registry.installPolicy(f.sign(f.change(h,{statement_sha256:[f.expectedStatementSha256]})));
  denied(await pending);
  denied(await f.registry.checkOperation({...f.op,authority:'VERIFIED',runtime_admission:'ALLOW'}));
});
test('M10.5 policy survives separate SQLite handles with explicit external checkpoint',t=>{
  const dir=mkdtempSync(join(tmpdir(),'aisn-trust-')),path=join(dir,'policy.db');
  const db=new DatabaseSync(path),f=setup(t,db),h=f.install().checkpoint;
  const second=new DatabaseSync(path);
  try{
    const reopened=openManagedTrust({...f.config,db:second,expectedHead:h});
    assert.equal(f.review(reopened).status,'REVIEW_SIGNATURES_VALID');
    const h2=reopened.installPolicy(f.sign(f.change(h,{key_sha256:[f.trust.reviewer.sha256]}))).checkpoint;
    denied(f.review());denied(f.review(reopened));
    assert.throws(()=>openManagedTrust({...f.config,db:second,expectedHead:h}));
    assert.equal(openManagedTrust({...f.config,db:second,expectedHead:h2}).review(f.inputs,encode(f.approval)).status,'DENIED');
  }finally{second.close();t.after(()=>rmSync(dir,{recursive:true,force:true}));}
});

test('R10 independent custody reconciles exact signed next bytes before/after primary commit',t=>{
  const dir=mkdtempSync(join(tmpdir(),'aisn-trust-custody-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const f=fixture(t);
  const primary=join(dir,'policy.db'),anchor=join(dir,'owner-custody.db');
  let db,custodyDb,registry;
  const config={realm:'r10-custody-test',owner:f.trust.owner,reviewer:f.trust.reviewer,now:()=>now};
  function open(init=false){
    db=new DatabaseSync(primary);custodyDb=new DatabaseSync(anchor);
    registry=openManagedTrust({...config,db,custodyDb,...(init?{initializeCustody:true,expectedHead:null}:{})});
  }
  function close(){db?.close();custodyDb?.close();db=custodyDb=undefined;}
  t.after(close);
  const policy={format:POLICY_FORMAT,realm:config.realm,revision:1,previous_sha256:null,owner_sha256:config.owner.sha256,
    reviewer_sha256:config.reviewer.sha256,as_of:iso(now-1000),valid_until:iso(now+10000),
    revocations:{statement_sha256:[],key_sha256:[],bundle_sha256:[],artifact_sha256:[]}};
  const sign=p=>signManagedPolicy(p,{privateKey:f.owner.privateKey,expectedPolicySha256:managedPolicyDigest(p),approvePolicy:true});
  const raw=sign(policy);
  open(true);
  assert.equal(registry.preparePolicy(raw).checkpoint,sha(raw)); // crash before main write
  denied(registry.review(f.inputs,encode(f.approval)));
  assert.throws(()=>registry.preparePolicy(raw));
  close();open();
  assert.equal(registry.review(f.inputs,encode(f.approval)).status,'REVIEW_SIGNATURES_VALID');
  assert.equal(custodyDb.prepare('SELECT head,pending FROM mdk_policy_custody').get().head,sha(raw));
  const next=sign({...policy,revision:2,previous_sha256:sha(raw),revocations:{...policy.revocations,statement_sha256:[f.expectedStatementSha256]}});
  registry.preparePolicy(next);
  // Recreate exact window after durable primary COMMIT, before custody ACK.
  db.prepare('UPDATE mdk_managed_trust SET raw=? WHERE singleton=1').run(next);
  denied(registry.review(f.inputs,encode(f.approval)));
  close();open();
  assert.equal(custodyDb.prepare('SELECT head,pending FROM mdk_policy_custody').get().head,sha(next));
  assert.equal(custodyDb.prepare('SELECT pending FROM mdk_policy_custody').get().pending,null);
  denied(registry.review(f.inputs,encode(f.approval)));
  db.prepare('UPDATE mdk_managed_trust SET raw=? WHERE singleton=1').run(raw);
  denied(registry.review(f.inputs,encode(f.approval)));
  assert.throws(()=>openManagedTrust({...config,db,custodyDb}),/CHECKPOINT_MISMATCH/);
});

test('R10 missing, aliased or inconsistent custody never auto-enrolls',t=>{
  const f=setup(t);const db=new DatabaseSync(':memory:'),custodyDb=new DatabaseSync(':memory:');
  t.after(()=>{db.close();custodyDb.close();});
  const config={...f.config,db,custodyDb,expectedHead:null};
  assert.throws(()=>openManagedTrust(config),/CUSTODY_UNAVAILABLE/);
  assert.throws(()=>openManagedTrust({...config,custodyDb:db,initializeCustody:true}),/INDEPENDENT_CUSTODY_REQUIRED/);
  const registry=openManagedTrust({...config,initializeCustody:true});
  assert.throws(()=>openManagedTrust({...config,initializeCustody:true}),/INITIALIZATION_DENIED/);
  registry.preparePolicy(f.raw);
  // Corrupt durable transition, do not advance or reconstruct from primary.
  custodyDb.prepare('UPDATE mdk_policy_custody SET pending=?').run(Buffer.from('{}'));
  assert.throws(()=>registry.reconcilePolicy());
  denied(registry.review(f.inputs,encode(f.approval)));
  assert.equal(db.prepare('SELECT raw FROM mdk_managed_trust').get(),undefined);
});

test('R19 explicit external head rejects joint rollback, checks pending before and after primary COMMIT',t=>{
  const dir=mkdtempSync(join(tmpdir(),'aisn-r19-custody-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const f=fixture(t),primary=join(dir,'p.db'),anchor=join(dir,'a.db');
  let db,custodyDb,registry;
  const config={realm:'r19-custody-test',owner:f.trust.owner,reviewer:f.trust.reviewer,now:()=>now};
  function open(expectedHead,initializeCustody=false){
    db=new DatabaseSync(primary);custodyDb=new DatabaseSync(anchor);
    return openManagedTrust({...config,db,custodyDb,expectedHead,initializeCustody});
  }
  function close(){db?.close();custodyDb?.close();db=custodyDb=undefined;}
  t.after(close);
  const policy={format:POLICY_FORMAT,realm:config.realm,revision:1,previous_sha256:null,owner_sha256:config.owner.sha256,
    reviewer_sha256:config.reviewer.sha256,as_of:iso(now-1000),valid_until:iso(now+10000),
    revocations:{statement_sha256:[],key_sha256:[],bundle_sha256:[],artifact_sha256:[]}};
  const sign=p=>signManagedPolicy(p,{privateKey:f.owner.privateKey,expectedPolicySha256:managedPolicyDigest(p),approvePolicy:true});
  const raw=sign(policy),h=sha(raw);
  const next=sign({...policy,revision:2,previous_sha256:h,revocations:{...policy.revocations,statement_sha256:[f.expectedStatementSha256]}}),h2=sha(next);
  registry=open(null,true);registry.installPolicy(raw);assert.equal(registry.review(f.inputs,encode(f.approval)).status,'REVIEW_SIGNATURES_VALID');
  close();copyFileSync(primary,primary+'.v1');copyFileSync(anchor,anchor+'.v1');
  registry=open(h);registry.preparePolicy(next);close();
  copyFileSync(primary,primary+'.pending');copyFileSync(anchor,anchor+'.pending');
  assert.throws(()=>open('f'.repeat(64)),/CHECKPOINT_MISMATCH/);
  assert.equal(sha(Buffer.from(db.prepare('SELECT raw FROM mdk_managed_trust').get().raw)),h);
  close();
  registry=open(h2);denied(registry.review(f.inputs,encode(f.approval)));close(); // before COMMIT, successor known
  copyFileSync(primary,primary+'.v2');copyFileSync(anchor,anchor+'.v2');
  copyFileSync(anchor+'.pending',anchor); // after primary COMMIT, before custody ACK
  registry=open(h2);denied(registry.review(f.inputs,encode(f.approval)));close();
  // Restore either store alone, or both. Known v2 must never accept v1.
  for(const [p,a] of [['v1','v2'],['v2','v1'],['v1','v1']]){
    copyFileSync(primary+'.'+p,primary);copyFileSync(anchor+'.'+a,anchor);
    assert.throws(()=>open(h2),/CHECKPOINT_MISMATCH/);close();
  }
  copyFileSync(primary+'.v2',primary);copyFileSync(anchor+'.v2',anchor);
  assert.throws(()=>open(h),/CHECKPOINT_MISMATCH/);close();
  registry=open(h2);denied(registry.review(f.inputs,encode(f.approval)));close();
  assert.throws(()=>open('invalid'),/HOST_TRUST_REQUIRED/);close();
});
