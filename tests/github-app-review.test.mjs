import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync,readFileSync,mkdirSync,symlinkSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {normalizeSubmission} from '../packages/contribution/contract.mjs';
import {inspectPatch,approveReview,verifyCapture,main,readPrivateJson,inspectPrivatePatch,approvePrivateReview} from '../packages/github-app/review-workbench.mjs';
import {validateOwnerReport} from '../packages/github-app/write-session.mjs';
const hash=s=>createHash('sha256').update(s).digest('hex');
const id='11111111-1111-4111-8111-111111111111',time='2026-12-05T02:00:00.000Z';
const envelope=result=>({schema_version:1,status:'ok',result});
const diff='diff --git a/docs/example.md b/docs/example.md\n--- a/docs/example.md\n+++ b/docs/example.md\n@@ -1 +1 @@\n-old\n+new\n';
function fixture(t){
  const repo=mkdtempSync(join(tmpdir(),'aisn-review-test-'));t.after(()=>rmSync(repo,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',['-C',repo,...args],{encoding:'utf8'}).trim();
  git('init','-q','-b','main');git('config','user.email','fixture@example.invalid');git('config','user.name','Fixture');
  mkdirSync(join(repo,'docs'));writeFileSync(join(repo,'docs/example.md'),'old\n');
  symlinkSync('example.md',join(repo,'docs/link.md'));
  git('add','.');git('commit','-qm','fixture');
  const base=git('rev-parse','HEAD');
  const capture=(patch=diff,base_commit=base)=>{
    const submission=normalizeSubmission({schema_version:1,kind:'code_patch',title:'Private title',summary:'Private summary',
      consent:{private_review:true,public_posting:false,authorized_by_operator:true},patch:{base_commit,diff:patch,license:'Apache-2.0',rights_confirmed:true,provenance:'Private provenance'}});
    const sha256=hash(JSON.stringify(submission));
    const record={receipt_id:id,sha256,received_at:time,updated_at:time,classification:'unverified',review_status:'accepted',submission};
    const c={schema_version:1,receipt_id:id,scope:'public_github_draft_pr_exact_patch',repository:'Sedoff726/aisn-agent-gateway',submission_sha256:sha256,
      patch_sha256:hash(patch),revision:1,consent:'granted',updated_at:time,published:false,applied:false,eligible_for_next_review_gate:true};
    return {repo,receiptId:id,exportEnvelope:envelope({records:[record],next_cursor:null}),consentEnvelope:envelope(c)};
  };
  return {repo,git,capture};
}
test('E3C exact offline check, separate attestation, no index/worktree/object/ref changes or private text in report',t=>{
  const {repo,git,capture}=fixture(t),input=capture();
  // Dirty/staged worktree must not affect the immutable base check.
  writeFileSync(join(repo,'docs/example.md'),'staged\n');git('add','docs/example.md');
  const before=readFileSync(join(repo,'.git/index')),status=git('status','--porcelain'),objects=git('count-objects','-v'),refs=git('show-ref');
  const report=inspectPatch(input);assert.equal(report.local_apply_check,true);assert.equal(report.publication_authorized,false);
  assert.deepEqual(report.paths,['docs/example.md']);assert.equal(report.patch_sha256,hash(diff));
  assert.doesNotMatch(JSON.stringify(report),/Private title|Private summary|Private provenance|\+new/);
  assert.throws(()=>approveReview(input,'a'.repeat(64)),/REVIEW_HASH_MISMATCH/);
  const approved=approveReview(input,report.review_sha256);
  assert.equal(approved.fresh_consent_required,true);assert.equal(approved.live_main_check_required,true);assert.equal(approved.publication_authorized,false);
  assert.equal(git('status','--porcelain'),status);assert.equal(git('count-objects','-v'),objects);assert.equal(git('show-ref'),refs);
  assert.deepEqual(readFileSync(join(repo,'.git/index')),before);assert.equal(readFileSync(join(repo,'docs/example.md'),'utf8'),'staged\n');
});
test('E3C fail closed for revoked, mismatched, stale, controlled, unaccepted or duplicate captures',t=>{
  const {capture}=fixture(t);
  for(const alter of [
    i=>i.consentEnvelope.result.consent='revoked',
    i=>i.consentEnvelope.result.patch_sha256='a'.repeat(64),
    i=>i.consentEnvelope.result.repository='Other/repo',
    i=>i.consentEnvelope.result.revision=0,
    i=>i.consentEnvelope.result.eligible_for_next_review_gate=false,
    i=>i.exportEnvelope.result.records[0].classification='controlled',
    i=>i.exportEnvelope.result.records[0].review_status='reviewing',
    i=>i.exportEnvelope.result.records[0].submission.summary='tampered',
    i=>i.exportEnvelope.result.records.push(i.exportEnvelope.result.records[0]),
    i=>i.consentEnvelope.result.publication_authorized=true
  ]){const i=capture();alter(i);assert.throws(()=>verifyCapture(i.exportEnvelope,i.consentEnvelope,i.receiptId));}
  const i=capture(),r=inspectPatch(i);i.consentEnvelope.result.revision=2;assert.throws(()=>approveReview(i,r.review_sha256),/REVIEW_HASH_MISMATCH/);
});
test('E3C inapplicable patch, mismatching base, symlink mode and missing repo rejected',t=>{
  const {capture}=fixture(t);
  assert.throws(()=>inspectPatch(capture(diff.replace('-old','-wrong'))),/LOCAL_GIT_CHECK_FAILED/);
  assert.throws(()=>inspectPatch(capture(diff,'a'.repeat(40))),/LOCAL_HEAD_BASE_MISMATCH/);
  assert.throws(()=>inspectPatch(capture(diff.replaceAll('example.md','link.md'))),/UNSAFE_BASE_PATH/);
  assert.throws(()=>inspectPatch({...capture(),repo:'/nonexistent/aisn'}),/LOCAL_GIT_CHECK_FAILED/);
});
test('E3C private bounded captures, exclusive report, no following symlink or accepting shared file',t=>{
  const {capture,repo}=fixture(t),i=capture(),exp=join(repo,'export.json'),cons=join(repo,'consent.json'),out=join(repo,'review.json');
  writeFileSync(exp,JSON.stringify(i.exportEnvelope),{mode:0o600});writeFileSync(cons,JSON.stringify(i.consentEnvelope),{mode:0o600});
  const args=[repo,exp,cons,id];
  const r=main(['inspect',...args]);
  const preview=join(repo,'review.diff');assert.deepEqual(main(['export-exact-diff',...args,preview]),r);
  assert.equal(readFileSync(preview,'utf8'),diff);assert.throws(()=>main(['export-exact-diff',...args,preview]),/PRIVATE_DIFF_WRITE_FAILED/);
  const ok=main(['approve-exact-review',...args,r.review_sha256,out]);
  assert.equal(ok.publication_authorized,false);assert.equal(readPrivateJson(out).owner_attestation,'exact_patch_reviewed_for_future_gate');
  assert.throws(()=>main(['approve-exact-review',...args,r.review_sha256,out]),/PRIVATE_REPORT_WRITE_FAILED/);
  chmodSync(exp,0o644);assert.throws(()=>main(['inspect',...args]),/PRIVATE_CAPTURE_REQUIRED/);
  const link=join(repo,'link.json');symlinkSync(cons,link);assert.throws(()=>readPrivateJson(link),/PRIVATE_CAPTURE_INVALID/);
  assert.throws(()=>readPrivateJson(cons,10),/PRIVATE_CAPTURE_REQUIRED/);
});

const asPrivate=i=>({repo:i.repo,receiptId:i.receiptId,exportEnvelope:i.exportEnvelope,
  expectedRecordSha256:hash(JSON.stringify(i.exportEnvelope.result.records[0]))});
test('R08 private exact receipt/base check without any public consent, never a public attestation',t=>{
  const {capture,repo,git}=fixture(t),i=asPrivate(capture()),before=readFileSync(join(repo,'.git/index'));
  Object.defineProperty(i,'consentEnvelope',{get(){throw Error('must not access public consent');}});
  const report=inspectPrivatePatch(i);
  assert.equal(report.format,'AISN-BRIDGE-PRIVATE-REVIEW-v1');
  assert.equal(report.scope,'private_owner_exact_patch_applicability');
  assert.equal(report.accepted_record_sha256,i.expectedRecordSha256);
  assert.equal(report.local_apply_check,true);assert.equal(report.publication_authorized,false);
  assert.equal(Object.hasOwn(report,'consent_revision'),false);
  assert.doesNotMatch(JSON.stringify(report),/Private title|Private summary|Private provenance|\+new/);
  const a=approvePrivateReview(i,report.review_sha256);
  assert.equal(a.private_owner_attestation,'exact_private_patch_reviewed');
  assert.equal(a.publication_consent,'NOT_EVALUATED');
  assert.throws(()=>validateOwnerReport(a,a.review_sha256),/OWNER_REVIEW_INVALID/);
  assert.throws(()=>approvePrivateReview(i,'f'.repeat(64)),/REVIEW_HASH_MISMATCH/);
  assert.deepEqual(readFileSync(join(repo,'.git/index')),before);
  assert.equal(git('status','--porcelain'),'');assert.equal(readFileSync(join(repo,'docs/example.md'),'utf8'),'old\n');
});
test('R08 private receipt pin binds submission, accepted status, timestamp and patch/base',t=>{
  const {capture}=fixture(t);
  for(const mutate of [
    i=>i.expectedRecordSha256=undefined,
    i=>i.expectedRecordSha256='f'.repeat(64),
    i=>i.receiptId='22222222-2222-4222-8222-222222222222',
    i=>i.exportEnvelope.result.records[0].updated_at='2026-12-05T03:00:00.000Z',
    i=>i.exportEnvelope.result.records[0].review_status='reviewing',
    i=>i.exportEnvelope.result.records[0].classification='controlled',
    i=>i.exportEnvelope.result.records[0].sha256='f'.repeat(64),
    i=>i.exportEnvelope.result.records.push(i.exportEnvelope.result.records[0]),
    i=>{const r=i.exportEnvelope.result.records[0];r.submission.patch.diff=diff.replace('+new','+changed');r.sha256=hash(JSON.stringify(r.submission));},
    i=>{const r=i.exportEnvelope.result.records[0];r.submission.patch.base_commit='a'.repeat(40);r.sha256=hash(JSON.stringify(r.submission));}
  ]){const i=asPrivate(capture());mutate(i);assert.throws(()=>inspectPrivatePatch(i));}
  assert.throws(()=>inspectPrivatePatch(asPrivate(capture(diff,'a'.repeat(40)))),/LOCAL_HEAD_BASE_MISMATCH/);
  assert.throws(()=>inspectPrivatePatch(asPrivate(capture(diff.replace('-old','-wrong')))),/LOCAL_GIT_CHECK_FAILED/);
});
test('R08 private CLI requires an explicit accepted record pin and exclusive local output',t=>{
  const {capture,repo}=fixture(t),i=asPrivate(capture()),exp=join(repo,'export.json'),out=join(repo,'private-review.json'),preview=join(repo,'private.diff');
  writeFileSync(exp,JSON.stringify(i.exportEnvelope),{mode:0o600});
  const args=[repo,exp,id,i.expectedRecordSha256];
  assert.throws(()=>main(['inspect-private',...args.slice(0,-1)]),/USAGE/);
  const r=main(['inspect-private',...args]);assert.equal(r.local_apply_check,true);
  assert.deepEqual(main(['export-private-diff',...args,preview]),r);
  assert.equal(readFileSync(preview,'utf8'),diff);
  assert.throws(()=>main(['export-private-diff',...args,preview]),/PRIVATE_DIFF_WRITE_FAILED/);
  assert.equal(main(['approve-private-review',...args,r.review_sha256,out]).publication_authorized,false);
  assert.equal(readPrivateJson(out).private_owner_attestation,'exact_private_patch_reviewed');
  assert.throws(()=>main(['approve-private-review',...args,r.review_sha256,out]),/PRIVATE_REPORT_WRITE_FAILED/);
  chmodSync(exp,0o644);assert.throws(()=>main(['inspect-private',...args]),/PRIVATE_CAPTURE_REQUIRED/);
});
