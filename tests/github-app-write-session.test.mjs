import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash} from 'node:crypto';
import {mkdtempSync,writeFileSync,rmSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {writeSession,writeTokenRequest,validateWriteToken} from '../packages/github-app/write-session.mjs';
import {createWriteSessionHttps,readDispatchJournal} from '../packages/github-app/write-session-https.mjs';
import {main} from '../packages/github-app/publication-operator.mjs';
const privateKey=generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({type:'pkcs8',format:'pem'});
const appId='6068011',installationId='189235777',token='ghs_'+'x'.repeat(40),operatorKey='f'.repeat(64),base='a'.repeat(40),patchSha='b'.repeat(64);
const repo={id:1477153234,full_name:'Sedoff726/aisn-agent-gateway',default_branch:'main',private:false};
const now=1760000000,planId='11111111-1111-4111-8111-111111111111',attempt='22222222-2222-4222-8222-222222222222';
const tokenResponse=(n=now)=>({token,expires_at:new Date((n+3600)*1000).toISOString(),permissions:{contents:'write',pull_requests:'write',metadata:'read'},repositories:[repo]});
const ref={ref:'refs/heads/main',object:{type:'commit',sha:base}};
const body={schema_version:1,receipt_id:'33333333-3333-4333-8333-333333333333',repository:repo.full_name,repository_id:repo.id,base_commit:base,submission_sha256:'c'.repeat(64),patch_sha256:patchSha,
  consent_revision:1,consent_updated_at:'2026-12-05T04:00:00.000Z',scope:'public_github_draft_pr_exact_patch',license:'Apache-2.0',paths:['docs/test.md'],local_apply_check:true,local_head:base,checks:'syntax_path_base_applicability_only',publication_authorized:false,repo_write:false};
const review={...body,review_sha256:createHash('sha256').update(JSON.stringify(body)).digest('hex'),owner_attestation:'exact_patch_reviewed_for_future_gate',fresh_consent_required:true,live_main_check_required:true};
const result={status:'draft_verified',attempt_id:attempt,branch:'aisn-contribution/'+attempt,commit_sha:'d'.repeat(40),pr_number:42,base_commit:base,publication_verified:true,merged:false};
const envelope=x=>({schema_version:1,status:'ok',result:x});
const opts={approved:true,appId,installationId,privateKey,now};
const publish={operation:'publish',review,expectedReviewSha:review.review_sha256,planId,operatorKey};
function fake(alter={}){
  const calls=[];
  const transport=async req=>{
    calls.push(req.op);if(alter[req.op])return alter[req.op](req);
    if(req.op==='mint'){assert.deepEqual(req.body,writeTokenRequest(installationId));assert.match(req.credential,/^[^.]+\.[^.]+\.[^.]+$/);return {status:201,body:tokenResponse()};}
    assert.equal(req.credential,token);
    if(req.op==='repository')return {status:200,body:repo};
    if(req.op==='main')return {status:200,body:ref};
    if(req.op==='publish'){assert.equal(req.operatorKey,operatorKey);assert.deepEqual(req.body,{schema_version:1,plan_id:planId,review});return {status:200,body:envelope(result)};}
    if(req.op==='revoke')return {status:204};
    assert.fail();
  };return {transport,calls};
}
test('E4C2 write-token doctor requests exact scope, reads only, mandatory revoke',async()=>{
  const f=fake(),r=await writeSession({...opts,operation:'doctor',transport:f.transport});
  assert.deepEqual(f.calls,['mint','repository','main','revoke']);assert.equal(r.repo_write,false);assert.equal(r.token_revoked,true);
  assert.doesNotMatch(JSON.stringify(r),/ghs_/);
  assert.deepEqual(writeTokenRequest(installationId),{repository_ids:[repo.id],permissions:{contents:'write',pull_requests:'write'}});
});
test('E4C2 scope/expiry/repo mismatch always revokes recognizable token before any repo use',async()=>{
  for(const mutate of [
    v=>v.permissions.workflows='write',v=>v.permissions.contents='read',v=>v.permissions.metadata='write',
    v=>v.repositories.push({...repo,id:1}),v=>v.repositories=[],v=>v.expires_at=new Date((now+10)*1000).toISOString(),
    v=>v.expires_at=new Date((now+7200)*1000).toISOString()
  ]){
    const v=tokenResponse();mutate(v);const f=fake({mint:()=>({status:201,body:v})});
    await assert.rejects(writeSession({...opts,operation:'doctor',transport:f.transport}),/TOKEN_/);
    assert.deepEqual(f.calls,['mint','revoke']);
  }
  const f=fake({mint:()=>({status:201,body:{token:'not recognized'}})});
  await assert.rejects(writeSession({...opts,operation:'doctor',transport:f.transport}),/TOKEN_MINT_UNVERIFIED/);assert.deepEqual(f.calls,['mint']);
});
test('E4C2 one approved publication with exact receipt/report and revocation even on uncertainty',async()=>{
  const f=fake(),r=await writeSession({...opts,...publish,transport:f.transport});
  assert.deepEqual(f.calls,['mint','repository','main','publish','revoke']);assert.equal(r.pr_number,42);assert.equal(r.token_revoked,true);
  assert.doesNotMatch(JSON.stringify(r),/ghs_/);
  for(const altered of [
    {publish:()=>{throw Error(token);}},
    {publish:()=>({status:409,body:{error:'private'}})},
    {publish:()=>({status:200,body:envelope({...result,base_commit:'e'.repeat(40)})})},
    {main:()=>({status:200,body:{...ref,object:{...ref.object,sha:'e'.repeat(40)}}})}
  ]){
    const g=fake(altered);await assert.rejects(writeSession({...opts,...publish,transport:g.transport}),/PUBLICATION_|LIVE_MAIN_CHANGED/);
    assert.equal(g.calls.at(-1),'revoke');assert.ok(g.calls.filter(x=>x==='publish').length<=1);
  }
  const g=fake({revoke:()=>({status:500})});
  await assert.rejects(writeSession({...opts,...publish,transport:g.transport}),/TOKEN_REVOCATION_UNVERIFIED/);
  assert.equal(g.calls.at(-1),'revoke');
});
test('E4C2 absent approval/tampered report/invalid keys cause zero transport',async()=>{
  for(const x of [{approved:false},{review:{...review,base_commit:'e'.repeat(40)}},{expectedReviewSha:'e'.repeat(64)},{operatorKey:'secret'},{planId:'wrong'}]){
    const f=fake();await assert.rejects(writeSession({...opts,...publish,...x,transport:f.transport}));assert.deepEqual(f.calls,[]);
  }
});
test('E4C2 actual curl argument/config construction, pinned two origins, no credentials in argv',async()=>{
  const calls=[];
  const transport=createWriteSessionHttps({approved:true,installationId,operation:'publish',run:(bin,args,o)=>{
    assert.equal(bin,'curl');assert.equal(args[0],'-q');assert.ok(!args.includes('--retry')&&!args.includes('--location'));assert.ok(!args.join(' ').includes(token));assert.ok(!args.join(' ').includes(operatorKey));
    const cfg=o.input;calls.push(cfg);
    if(cfg.includes('/access_tokens'))return {status:0,stdout:JSON.stringify(tokenResponse())+'\n201\napplication/json'};
    if(cfg.includes('/git/ref/heads/main'))return {status:0,stdout:JSON.stringify(ref)+'\n200\napplication/json'};
    if(cfg.includes('/publication-dispatch/publish')){
      assert.ok(cfg.includes('AISN-GitHub-Installation-Token: '+token));assert.ok(cfg.includes('Authorization: Bearer '+operatorKey));
      assert.ok(!cfg.includes('BEGIN PRIVATE KEY'));assert.ok(args.includes('145'));
      return {status:0,stdout:JSON.stringify(envelope(result))+'\n200\napplication/json'};
    }
    if(cfg.includes('/installation/token'))return {status:0,stdout:'\n204\n'};
    assert.ok(cfg.includes('https://api.github.com/repos/'+repo.full_name));return {status:0,stdout:JSON.stringify(repo)+'\n200\napplication/json'};
  }});
  const r=await writeSession({...opts,...publish,transport});assert.equal(r.token_revoked,true);assert.equal(calls.length,5);
  await assert.rejects(transport({op:'revoke',credential:token}),/SESSION_OPERATION_ORDER/);
});
test('E4C2 read-only journal uses only operator key and no GitHub token; private CLI input enforcement',async t=>{
  const j={schema_version:1,base_commit:base,patch_sha256:patchSha,state:'started_unknown',attempt_id:attempt,branch:'aisn-contribution/'+attempt,started_at:'2026-12-05T04:00:00.000Z',stage:null,commit_sha:null,pr_number:null};
  const run=(bin,args,o)=>{assert.ok(o.input.includes('/publication-dispatch/status'));assert.ok(o.input.includes(operatorKey));assert.ok(!o.input.includes('ghs_'));return {status:0,stdout:JSON.stringify(envelope(j))+'\n200\napplication/json'};};
  assert.deepEqual(readDispatchJournal({approved:true,operatorKey,baseCommit:base,patchSha,run}),j);
  const dir=mkdtempSync(join(tmpdir(),'aisn-write-cli-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const p=join(dir,'app.pem'),k=join(dir,'operator.key'),r=join(dir,'review.json');
  writeFileSync(p,privateKey,{mode:0o600});writeFileSync(k,operatorKey+'\n',{mode:0o600});writeFileSync(r,JSON.stringify(review),{mode:0o600});
  assert.deepEqual(await main(['--approve-read-journal','--operator-key-file',k,'--base-commit',base,'--patch-sha256',patchSha],{run}),j);
  const args=['--approve-one-draft','--app-id',appId,'--installation-id',installationId,'--key-file',p,'--operator-key-file',k,'--review-file',r,'--review-sha256',review.review_sha256,'--plan-id',planId];
  chmodSync(r,0o644);await assert.rejects(main(args,{run:()=>assert.fail()}),/PRIVATE_CAPTURE_REQUIRED/);
  chmodSync(r,0o600);chmodSync(k,0o644);await assert.rejects(main(args,{run:()=>assert.fail()}),/UNSAFE_PRIVATE_KEY/);
});
