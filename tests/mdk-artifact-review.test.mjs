import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,randomBytes} from 'node:crypto';
import {rmSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {exportModulePackage,verifyModulePackage} from '../packages/mdk/module-package.mjs';
import {prepareModuleSubmission} from '../packages/mdk/module-submission.mjs';
import {EVIDENCE_KINDS,ARTIFACT_FLAGS,makeArtifactReview,reviewKeyPin,reviewStatementSha256,
  signSecurityReview,signOwnerApproval,verifyReviewedArtifact,verifyReviewedArtifactBytes,admitExternalModuleExecution} from '../packages/mdk/artifact-review.mjs';

const encode=v=>Buffer.from(JSON.stringify(v));
const sha=b=>createHash('sha256').update(b).digest('hex');
const now=Date.parse('2026-12-11T00:00:00.000Z');
const iso=n=>new Date(n).toISOString();
const role=k=>({key:k.publicKey,sha256:reviewKeyPin(k.publicKey)});
function fixture(t){
  const slug='mdk-review-'+randomBytes(8).toString('hex');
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
test('M10.4 dual exact signatures only establish candidate review; never execute or publish',t=>{
  const f=fixture(t),r=verifyReviewedArtifactBytes(f.inputs,encode(f.approval),{trust:f.trust,now});
  assert.equal(r.status,'REVIEW_SIGNATURES_VALID');assert.equal(r.reviewed_distribution_candidate,false);assert.equal(r.build_provenance,"LEGACY_SIGNATURE_FIXTURE_ONLY");
  assert.equal(r.statement_sha256,f.expectedStatementSha256);
  for(const [k,v] of Object.entries(ARTIFACT_FLAGS))assert.equal(r[k],v);
  denied(admitExternalModuleExecution(r));denied(admitExternalModuleExecution({authority:'VERIFIED',runtime_admission:'ALLOW',protected_qualification:'PASS'}));
});
test('M10.4 accepted private receipt and exact package/patch binding are required',t=>{
  const f=fixture(t);
  for(const patch of [{review_status:'received'},{review_status:'rejected'},{classification:'controlled'},{sha256:'0'.repeat(64)},{updated_at:iso(now+1000)}]){
    const inputs={...f.inputs,acceptedReceipt:{...f.inputs.acceptedReceipt,...patch}};
    assert.throws(()=>makeArtifactReview(inputs));denied(verifyReviewedArtifact(inputs,f.approval,{trust:f.trust,now}));
  }
  denied(verifyReviewedArtifact({...f.inputs,packageBytes:Buffer.from('{}')},f.approval,{trust:f.trust,now}));
});
test('M10.4 explicit approval, independent pinned keys and exact digest required',t=>{
  const f=fixture(t);
  for(const opts of [{approveIndependentReview:false},{expectedStatementSha256:'0'.repeat(64)},{privateKey:f.owner.privateKey},{trust:{...f.trust,reviewer:f.trust.owner}}])
    assert.throws(()=>signSecurityReview(f.inputs,{...f.ro,...opts}));
  for(const opts of [{approveDistributionCandidate:false},{expectedStatementSha256:'1'.repeat(64)},{privateKey:f.reviewer.privateKey}])
    assert.throws(()=>signOwnerApproval(f.inputs,f.security,{...f.oo,...opts}));
  assert.throws(()=>signOwnerApproval(f.inputs,{statement:f.security.statement},{...f.oo}));
});
test('M10.4 forged, missing, swapped and untrusted signatures fail closed',t=>{
  const f=fixture(t),{approval:a}=f;
  for(const bad of [{statement:a.statement,reviewer:a.reviewer},{...a,reviewer:{...a.reviewer,signature_hex:'0'.repeat(128)}},{...a,owner:{...a.owner,signature_hex:'0'.repeat(128)}},{...a,reviewer:a.owner,owner:a.reviewer}])
    denied(verifyReviewedArtifact(f.inputs,bad,{trust:f.trust,now}));
  const attacker=generateKeyPairSync('ed25519'),trust={...f.trust,reviewer:role(attacker)};
  const security=signSecurityReview(f.inputs,{...f.ro,trust,privateKey:attacker.privateKey});
  const forged=signOwnerApproval(f.inputs,security,{...f.oo,trust});
  denied(verifyReviewedArtifact(f.inputs,forged,{trust:f.trust,now}));
  denied(verifyReviewedArtifact(f.inputs,a,{now}));
});
test('M10.4 exact report, artifact, receipt and six ordered evidence kinds bind output',t=>{
  const f=fixture(t),{inputs:i}=f,r=i.reports[0];
  const badReports=[i.reports.slice(1),[...i.reports].reverse(),[{...r,details:Buffer.from('changed')},...i.reports.slice(1)],
    [{...r,report:encode({...JSON.parse(r.report),outcome:'FAIL'})},...i.reports.slice(1)],
    [{...r,report:encode({...JSON.parse(r.report),artifact_sha256:'0'.repeat(64)})},...i.reports.slice(1)]];
  for(const reports of badReports){assert.throws(()=>makeArtifactReview({...i,reports}));denied(verifyReviewedArtifact({...i,reports},f.approval,{trust:f.trust,now}));}
  for(const changed of [{artifactBytes:Buffer.from('replacement')},{acceptedReceipt:{...i.acceptedReceipt,receipt_id:'22222222-2222-4222-8222-222222222222'}},{expiresAt:iso(now+20000)}])
    denied(verifyReviewedArtifact({...i,...changed},f.approval,{trust:f.trust,now}));
});
test('M10.4 expiration, future or stale trust, all revocation dimensions deny',t=>{
  const f=fixture(t),s=f.approval.statement;
  for(const rev of [{as_of:iso(now+1)},{valid_until:iso(now)},{valid_until:iso(now+2*86400000)},
    {statement_sha256:[f.expectedStatementSha256]},{key_sha256:[f.trust.owner.sha256]},
    {key_sha256:[f.trust.reviewer.sha256]},{bundle_sha256:[s.bundle_sha256]},{artifact_sha256:[s.artifact_sha256]}]){
    const trust={...f.trust,revocations:{...f.trust.revocations,...rev}};
    denied(verifyReviewedArtifact(f.inputs,f.approval,{trust,now}));
  }
  const later=now+86400000,trust={...f.trust,revocations:{...f.trust.revocations,as_of:iso(later-1000),valid_until:iso(later+1000)}};
  denied(verifyReviewedArtifact(f.inputs,f.approval,{trust,now:later}));
  denied(verifyReviewedArtifact(f.inputs,f.approval,{trust:f.trust,now:now-2000}));
});
test('M10.4 canonical serialized approval rejects duplicate fields and oversized/invalid records',t=>{
  const f=fixture(t),raw=encode(f.approval);
  for(const b of [Buffer.concat([raw,Buffer.from('\n')]),Buffer.from('{"statement":null,'+raw.toString().slice(1)),Buffer.alloc(16385),Buffer.from([0xff]),Buffer.from('{}')])
    denied(verifyReviewedArtifactBytes(f.inputs,b,{trust:f.trust,now}));
});
