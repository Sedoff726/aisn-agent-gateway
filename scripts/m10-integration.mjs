// Fixed synthetic integration only. Never accept or execute external code.
import {createHash,generateKeyPairSync,randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,mkdirSync,cpSync,symlinkSync,readFileSync,writeFileSync,rmSync,existsSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {isDeepStrictEqual as equal} from 'node:util';
import {ARTIFACT_FLAGS,EVIDENCE_KINDS,makeArtifactReview,reviewStatementSha256,reviewKeyPin,signSecurityReview,signOwnerApproval,admitExternalModuleExecution} from '../packages/mdk/artifact-review.mjs';
import {openManagedTrust,managedPolicyDigest,signManagedPolicy,POLICY_FORMAT} from '../packages/mdk/managed-trust.mjs';
import {createLocalFixtureApproval} from '../packages/mdk/local-fixture.mjs';
import {verifyModulePackage} from '../packages/mdk/module-package.mjs';
import {verifyModuleSubmission} from '../packages/mdk/module-submission.mjs';
import {prepareSubmission,requestPrepared} from '../packages/contribution/client.mjs';
import {ContributionInbox} from '../packages/contribution/inbox.mjs';
import {verifyCapture,inspectPrivatePatch,approvePrivateReview} from '../packages/github-app/review-workbench.mjs';
import {CONSENT_REPOSITORY,CONSENT_SCOPE} from '../packages/contribution/publication-consent.mjs';
import {admitRun} from '#aisn/core';
import {runManagedFixture} from '../packages/broker/managed-fixture.mjs';
import {captureLocalBuild} from '../packages/mdk/build-provenance.mjs';
import {checkModuleMap,renderModuleMap} from './generate-module-map.mjs';

const root=realpathSync(fileURLToPath(new URL('../',import.meta.url)));
const need=(v,code)=>{if(!v)throw Error(code);};
const encode=v=>Buffer.from(JSON.stringify(v));
const sha=b=>createHash('sha256').update(b).digest('hex');
const now=Date.parse('2026-12-08T00:00:01.000Z'),iso=n=>new Date(n).toISOString();
const role=k=>({key:k.publicKey,sha256:reviewKeyPin(k.publicKey)});
const flags=x=>Object.entries(ARTIFACT_FLAGS).every(([k,v])=>x[k]===v);
const deny=x=>x.status==='DENIED'&&flags(x);
const stages=Object.freeze(['local_scaffold','local_check','local_build','local_run','optional_local_usage','source_package','private_proposal',
  'local_bridge','owner_review_receipt','review_signature_fixture','managed_policy_fixture','contract_preflight','managed_fixture_dispatch','revoked_candidate']);
const copyPaths=['package.json','tsconfig.json','scripts/mdk.mjs',
  'packages/mdk/build-provenance.mjs','packages/mdk/local-usage.mjs','packages/mdk/local-fixture.mjs','packages/mdk/module-package.mjs','packages/mdk/module-submission.mjs',
  'packages/contribution/contract.mjs','packages/contribution/mdk-patch.mjs','packages/contribution/patch-policy.mjs',
  'packages/ams/dist','packages/core/dist','packages/modules/fixture-catalog/src/index.ts','packages/modules/fixture-catalog/tsconfig.json'];
const gateFlags=()=>({...ARTIFACT_FLAGS,independent_review:'NOT_RUN',external_network_calls:0,production_operations:0,cloud_deployment:'NOT_RUN',
  github_publication:'NOT_RUN',m07:'DEFERRED',agent_adoption:'UNMEASURED'});
function child(cwd,args,input){
  const r=spawnSync(process.execPath,args,{cwd,input,timeout:30000,maxBuffer:1048576});
  need(!r.error&&r.status===0,'FIXTURE_CHILD_FAILED');return r.stdout;
}
function asJSON(raw){return JSON.parse(raw.toString('utf8'));}
function privateCopy(dst){
  for(const p of copyPaths){
    const src=join(root,p),target=join(dst,p);need(existsSync(src),'BUILD_REQUIRED');
    mkdirSync(dirname(target),{recursive:true});cpSync(src,target,{recursive:true,errorOnExist:true,force:false});
  }
  // Existing trusted pinned toolchain; no dependency download or install.
  symlinkSync(realpathSync(join(root,'node_modules')),join(dst,'node_modules'),'dir');
}
export function checkM10Integration(){
  checkModuleMap(renderModuleMap());
  for(const p of copyPaths)need(existsSync(join(root,p)),'BUILD_REQUIRED');
  need(existsSync(join(root,'node_modules/typescript/bin/tsc')),'BUILD_REQUIRED');
  need(deny(admitExternalModuleExecution()),'EXECUTION_GATE_CHANGED');
  return {status:'PASS',stage:'M10.6',mode:'CHECK_ONLY',stages:stages.map(stage=>({stage,status:'NOT_RUN'})),
    local_fixture_executions:0,...gateFlags()};
}
export async function runM10Integration(){
  checkM10Integration();
  const temp=mkdtempSync(join(tmpdir(),'aisn-m10-lifecycle-')),work=join(temp,'author'),store=join(temp,'usage'),client=join(temp,'client');
  const results=[],negative=[];
  const pass=(stage,ok)=>{need(ok,'LIFECYCLE_'+stage.toUpperCase());results.push({stage,status:'PASS'});};
  const rejects=(label,fn)=>{let blocked=false;try{fn();}catch{blocked=true;}need(blocked,'UNEXPECTED_ACCEPT');negative.push(label);};
  let inbox,db,custodyDb;
  try{
    mkdirSync(work,{mode:0o700});privateCopy(work);
    const slug='m10-lifecycle-'+randomBytes(8).toString('hex'),rel='packages/modules/'+slug;
    const mdk=(...args)=>child(work,['scripts/mdk.mjs',...args]);
    const created=asJSON(mdk('scaffold',slug));
    pass('local_scaffold',created.status==='CREATED'&&created.executed===false&&created.registered===false&&!Object.hasOwn(created,'usage_recording')&&!existsSync(store));
    pass('local_check',asJSON(child(work,[rel+'/fixture.mjs','--check'])).status==='VALID');
    child(work,['node_modules/typescript/bin/tsc','-p',rel]);
    const artifactBytes=readFileSync(join(work,rel,'dist/index.js'));
    pass('local_build',artifactBytes.length>0&&artifactBytes.length<=1048576);
    const build=captureLocalBuild(work,slug),runArgs=['--run','--build-sha256',build.sha256];
    const run=asJSON(child(work,[rel+'/demo.mjs',...runArgs]));
    pass('local_run',run.status==='UNVERIFIED_RESULT'&&run.authority==='UNVERIFIED'&&run.observations===3&&run.value.units_available===7&&run.production_operations===0&&!Object.hasOwn(run,'usage_recording')&&!existsSync(store));
    // Opt-in measurement is a separate local invocation, never an identity or grant.
    mdk('usage-init',store);
    const measured=asJSON(child(work,[rel+'/demo.mjs',...runArgs,'--usage-store',store]));
    const report=asJSON(mdk('usage-report',store));
    pass('optional_local_usage',measured.usage_recording==='RECORDED'&&equal(report.counts,{scaffold_created:0,local_run_completed:1})&&report.agent_authorship==='UNVERIFIED'&&report.unique_modules==='UNKNOWN');
    const packageBytes=mdk('package',slug,'--license','Apache-2.0','--confirm-rights');
    const pkg=verifyModulePackage(packageBytes);
    pass('source_package',pkg.status==='PACKAGE_BYTES_VALID'&&pkg.execution==='NOT_RUN'&&pkg.bundle_sha256===asJSON(child(work,['scripts/mdk.mjs','package-check'],packageBytes)).bundle_sha256);
    // Exact real local HEAD, no GitHub request or repository write.
    const git=spawnSync('git',['--no-replace-objects','-C',root,'rev-parse','--verify','HEAD^{commit}'],{encoding:'utf8',timeout:10000});
    need(git.status===0&&/^[a-f0-9]{40}$/.test(git.stdout.trim()),'BASE_REQUIRED');
    const base=git.stdout.trim();
    const proposalBytes=child(work,['scripts/mdk.mjs','package-proposal','--base',base,'--bundle',pkg.bundle_sha256,'--approve-private-review'],packageBytes);
    const submission=asJSON(proposalBytes),verified=verifyModuleSubmission(submission,pkg.bundle_sha256);
    pass('private_proposal',verified.base_commit===base&&!submission.consent.public_posting&&asJSON(child(work,['scripts/mdk.mjs','proposal-check'],proposalBytes)).bundle_sha256===pkg.bundle_sha256);
    inbox=new ContributionInbox(':memory:',{clock:()=>now-2000});
    const prepared=prepareSubmission(submission,{root:client});
    let transportCalls=0;
    // Explicit injection into the existing agent client; no curl/HTTP transport.
    const transport=({operation,key,submission})=>{
      transportCalls++;
      const result=operation==='submit'?inbox.submit(submission,key):inbox.status(key);
      return {status:operation==='submit'&&!result.duplicate?201:200,contentType:'application/json',body:JSON.stringify(result)};
    };
    rejects('no_private_send_approval',()=>requestPrepared('submit',prepared.local_id,{root:client,transport}));
    need(transportCalls===0&&inbox.export().length===0,'IMPLICIT_SEND');
    const receipt=requestPrepared('submit',prepared.local_id,{root:client,transport,approved:true});
    const duplicate=requestPrepared('submit',prepared.local_id,{root:client,transport,approved:true});
    pass('local_bridge',receipt.status==='received_for_review'&&receipt.published===false&&receipt.applied===false&&duplicate.duplicate===true&&inbox.export().length===1);
    const reviewer=generateKeyPairSync('ed25519'),owner=generateKeyPairSync('ed25519');
    const inputs={packageBytes,submission,acceptedReceipt:inbox.export()[0],artifactBytes,reports:[],issuedAt:iso(now-1000),expiresAt:iso(now+86400000)};
    rejects('receipt_not_accepted',()=>makeArtifactReview(inputs));
    inbox.review(receipt.receipt_id,'received','reviewing');inbox.review(receipt.receipt_id,'reviewing','accepted');
    inputs.acceptedReceipt=inbox.export()[0];
    const state=requestPrepared('status',prepared.local_id,{root:client,transport,approved:true});
    const wrap=result=>({schema_version:1,status:'ok',result});
    const privateInput={repo:root,receiptId:receipt.receipt_id,expectedRecordSha256:sha(encode(inputs.acceptedReceipt)),
      exportEnvelope:wrap({records:[inputs.acceptedReceipt],next_cursor:null})};
    const privateReview=inspectPrivatePatch(privateInput);
    pass('owner_review_receipt',state.status==='accepted'&&state.published===false&&state.applied===false&&
      inputs.acceptedReceipt.sha256===sha(encode(submission))&&privateReview.local_apply_check===true&&
      privateReview.publication_authorized===false&&privateReview.base_commit===base&&privateReview.paths.length===5&&
      privateReview.accepted_record_sha256===privateInput.expectedRecordSha256);
    const attestation=approvePrivateReview(privateInput,privateReview.review_sha256);
    const provenance={build_sha256:build.sha256,entrypoint:build.manifest.entrypoint,private_review_sha256:sha(encode(attestation)),base_commit:base};
    Object.assign(inputs,{buildRoot:work,expectedBuildSha256:build.sha256,privateReview:attestation,expectedPrivateReviewSha256:provenance.private_review_sha256});
    inputs.reports=EVIDENCE_KINDS.map(kind=>{
      // Fixture evidence only. Independent review remains NOT_RUN.
      const details=encode({scope:'SYNTHETIC_LIFECYCLE_ONLY',kind,build_sha256:build.sha256,private_review_sha256:provenance.private_review_sha256});
      return {kind,details,report:encode({format:'AISN-MDK-REVIEW-EVIDENCE-v2',kind,bundle_sha256:pkg.bundle_sha256,
        artifact_sha256:sha(artifactBytes),submission_sha256:sha(encode(submission)),...provenance,outcome:'PASS',detail_sha256:sha(details)})};
    });
    rejects('build_pin_mismatch',()=>makeArtifactReview({...inputs,expectedBuildSha256:'0'.repeat(64)}));
    rejects('private_attestation_pin_mismatch',()=>makeArtifactReview({...inputs,expectedPrivateReviewSha256:'0'.repeat(64)}));
    rejects('private_receipt_pin_mismatch',()=>inspectPrivatePatch({...privateInput,expectedRecordSha256:'0'.repeat(64)}));
    rejects('no_publication_consent',()=>verifyCapture(wrap({records:[inputs.acceptedReceipt],next_cursor:null}),
      wrap({schema_version:1,receipt_id:receipt.receipt_id,scope:CONSENT_SCOPE,repository:CONSENT_REPOSITORY,
        submission_sha256:inputs.acceptedReceipt.sha256,patch_sha256:sha(submission.patch.diff),revision:0,consent:'not_granted',updated_at:null,published:false,applied:false,eligible_for_next_review_gate:false}),receipt.receipt_id));
    const revocations={statement_sha256:[],key_sha256:[],bundle_sha256:[],artifact_sha256:[]};
    const policy={format:POLICY_FORMAT,realm:'m10-synthetic-only',revision:1,previous_sha256:null,owner_sha256:reviewKeyPin(owner.publicKey),reviewer_sha256:reviewKeyPin(reviewer.publicKey),
      as_of:iso(now-1000),valid_until:iso(now+10000),revocations};
    const trust={owner:role(owner),reviewer:role(reviewer),revocations:{as_of:policy.as_of,valid_until:policy.valid_until,...revocations}};
    const expectedStatementSha256=reviewStatementSha256(makeArtifactReview(inputs));
    const security=signSecurityReview(inputs,{trust,privateKey:reviewer.privateKey,expectedStatementSha256,approveIndependentReview:true,now});
    const approval=signOwnerApproval(inputs,security,{trust,privateKey:owner.privateKey,expectedStatementSha256,approveDistributionCandidate:true,now});
    const approvalBytes=encode(approval);
    pass('review_signature_fixture',approval.statement.artifact_sha256===sha(artifactBytes)&&approval.statement.bundle_sha256===pkg.bundle_sha256&&approval.statement.build_sha256===build.sha256&&deny(admitExternalModuleExecution(approval)));
    db=new DatabaseSync(join(temp,'managed.db'));custodyDb=new DatabaseSync(join(temp,'custody.db'));
    const config={realm:policy.realm,owner:trust.owner,reviewer:trust.reviewer,now:()=>now};
    let registry=openManagedTrust({...config,db,custodyDb,expectedHead:null,initializeCustody:true});
    need(deny(registry.review(inputs,approvalBytes)),'MISSING_POLICY_GATE');negative.push('missing_policy');
    const install=p=>registry.installPolicy(signManagedPolicy(p,{privateKey:owner.privateKey,expectedPolicySha256:managedPolicyDigest(p),approvePolicy:true}));
    const h=install(policy),review=registry.review(inputs,approvalBytes);
    pass('managed_policy_fixture',review.status==='REVIEW_SIGNATURES_VALID'&&flags(review)&&h.revision===1&&review.policy_checkpoint===h.checkpoint);
    need(deny(registry.review({...inputs,artifactBytes:Buffer.concat([artifactBytes,Buffer.from(' ')] )},approvalBytes)),'TAMPER_GATE');negative.push('artifact_tamper');
    const dependency=join(work,'packages/core/dist/index.js'),originalDependency=readFileSync(dependency);
    try{
      writeFileSync(dependency,Buffer.concat([originalDependency,Buffer.from('\n// changed dependency\n')]));
      need(deny(registry.review(inputs,approvalBytes)),'DEPENDENCY_TAMPER_GATE');negative.push('dependency_tamper');
      rejects('dependency_signing_tamper',()=>makeArtifactReview(inputs));
    }finally{writeFileSync(dependency,originalDependency);}
    need(registry.review(inputs,approvalBytes).status==='REVIEW_SIGNATURES_VALID','RESTORED_BUILD_GATE');
    const f=createLocalFixtureApproval({moduleId:pkg.module_id,moduleDigest:pkg.source_sha256,profileId:pkg.profile_id,input:{item_code:'item-alpha'}});
    const allowed=f.host.contract.safety.operations[0];
    const op={inputs,approvalBytes,approvedRun:f.host,pinnedManifest:f.host.manifest,request:f.request,
      operation:{kind:allowed.operation_kind,route:f.route,permission_id:allowed.permission_id,data_class:allowed.data_classes[0],side_effect:'NONE',payload_bytes:encode(f.request.input).length},
      usage:{total_attempts:0,rpc_attempts:0,operation_attempts:0}};
    const check=await registry.checkOperation(op);
    pass('contract_preflight',check.status==='CONTRACT_PREFLIGHT_MATCH'&&flags(check)&&check.quota_reservation==='NOT_RUN');
    need(deny(await registry.checkOperation({...op,operation:{...op.operation,side_effect:'CHAIN_WRITE'}})),'SCOPE_GATE');negative.push('scope_violation');
    need(deny(await registry.checkOperation({...op,usage:{total_attempts:1,rpc_attempts:0,operation_attempts:1}})),'QUOTA_GATE');negative.push('budget_exhaustion');
    const secondDb=new DatabaseSync(join(temp,'managed.db')),secondCustody=new DatabaseSync(join(temp,'custody.db'));
    let both;
    try{
      const second=openManagedTrust({...config,db:secondDb,custodyDb:secondCustody});
      both=await Promise.all([runManagedFixture({registry,inputs,approvalBytes,issued:f}),runManagedFixture({registry:second,inputs,approvalBytes,issued:f})]);
    }finally{secondDb.close();secondCustody.close();}
    const success=both.filter(r=>r.status==='SYNTHETIC_DISPATCH_RECORDED');
    pass('managed_fixture_dispatch',success.length===1&&success[0].result.status==='UNVERIFIED_RESULT'&&success[0].result.value.units_available===7&&
      success[0].result.observations.length===3&&success[0].quota_reservation==='CONSUMED'&&flags(success[0])&&both.filter(deny).length===1&&
      custodyDb.prepare('SELECT state FROM mdk_fixture_dispatch').get()?.state==='RESPONSE_RECORDED');
    negative.push('concurrent_single_use');
    db.close();custodyDb.close();
    db=new DatabaseSync(join(temp,'managed.db'));custodyDb=new DatabaseSync(join(temp,'custody.db'));
    registry=openManagedTrust({...config,db,custodyDb});
    need(deny(await runManagedFixture({registry,inputs,approvalBytes,issued:f})),'RESTART_REPLAY_GATE');negative.push('restart_single_use');
    const reissued=createLocalFixtureApproval({moduleId:pkg.module_id,moduleDigest:pkg.source_sha256,profileId:pkg.profile_id,input:{item_code:'item-beta'}});
    need(deny(await runManagedFixture({registry,inputs,approvalBytes,issued:reissued})),'RUN_REISSUE_GATE');negative.push('run_id_reissue');
    const uncertain=createLocalFixtureApproval({moduleId:pkg.module_id,moduleDigest:pkg.source_sha256,profileId:pkg.profile_id,input:{item_code:'item-beta'},runId:'uncertain-fixture-run'});
    const ctx=await admitRun(uncertain.host,uncertain.host.manifest,uncertain.request);
    need(!('code' in ctx),'UNCERTAIN_CONTEXT');
    registry.consumeFixtureDispatch({inputs,approvalBytes,context:ctx,operation:{kind:allowed.operation_kind,route:uncertain.route},
      requestBytes:encode(uncertain.request.input),expectedCheckpoint:h.checkpoint});
    db.close();custodyDb.close();
    db=new DatabaseSync(join(temp,'managed.db'));custodyDb=new DatabaseSync(join(temp,'custody.db'));
    registry=openManagedTrust({...config,db,custodyDb});
    need(custodyDb.prepare("SELECT state FROM mdk_fixture_dispatch WHERE run_id='uncertain-fixture-run'").get()?.state==='CONSUMED_UNCONFIRMED'&&
      deny(await runManagedFixture({registry,inputs,approvalBytes,issued:uncertain})),'UNCERTAIN_RETRY_GATE');negative.push('uncertain_restart_no_retry');
    const pending=runManagedFixture({registry,inputs,approvalBytes,issued:createLocalFixtureApproval({moduleId:pkg.module_id,moduleDigest:pkg.source_sha256,profileId:pkg.profile_id,input:{item_code:'item-beta'},runId:'revocation-fixture-run'})});
    const revoked=install({...policy,revision:2,previous_sha256:h.checkpoint,revocations:{...revocations,artifact_sha256:[sha(artifactBytes)]}});
    pass('revoked_candidate',revoked.revision===2&&deny(registry.review(inputs,approvalBytes))&&deny(await registry.checkOperation(op))&&deny(await pending));negative.push('revocation_during_dispatch_preflight');
    rejects('old_policy_replay',()=>install(policy));
    const after=asJSON(child(work,[rel+'/demo.mjs',...runArgs]));
    need(after.status==='UNVERIFIED_RESULT'&&!Object.hasOwn(after,'usage_recording')&&equal(asJSON(mdk('usage-report',store)),report),'LOCAL_AUTONOMY_CHANGED');
    need(equal(results.map(x=>x.stage),stages),'STAGE_INVENTORY');
    return {status:'PASS',stage:'M10.6',mode:'SYNTHETIC_OFFLINE_LIFECYCLE',stages:results,negative_checks:negative,
      local_fixture_executions:3,managed_fixture_dispatches:1,local_bridge_requests:transportCalls,local_use_after_revocation:'PASS',...gateFlags()};
  }finally{try{db?.close();}finally{try{custodyDb?.close();}finally{try{inbox?.close();}finally{rmSync(temp,{recursive:true,force:true});}}}}
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  try{
    const args=process.argv.slice(2);need(args.length===1&&['--check','--run'].includes(args[0]),'INVALID_MODE');
    console.log(JSON.stringify(args[0]==='--check'?checkM10Integration():await runM10Integration()));
  }catch(e){console.error('M10 INTEGRATION STOP: '+(typeof e.message==='string'&&/^[A-Z0-9_]{1,100}$/.test(e.message)?e.message:'CHECK_FAILED'));process.exitCode=2;}
}
