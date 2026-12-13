import test from "node:test";
import assert from "node:assert/strict";
import {generateKeyPairSync,sign} from "node:crypto";
import {mkdtempSync,mkdirSync,chmodSync,rmSync,readFileSync,writeFileSync,readdirSync,lstatSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {runFixtureRole} from "../../scripts/t33/vig-session-role.mjs";
import {privateDirectory,privateFile} from "../../packages/broker/journal/storage-core.mjs";
import {solanaFixture,ref as fixtureRef} from "../ams/fixtures.mjs";
import {loc as fixtureLoc} from "./fixture-input.mjs";
import {issueLiveEvidence,buildLiveEvaluation} from "../../scripts/t33/live-evidence-handoff.mjs";
import {prepareAdmittedFixture} from "../../packages/broker/collector/admitted-fixture.mjs";
import {createFixtureRoleIngress} from "../../packages/broker/collector/fixture-ingress.mjs";
import {openFixtureHttp,postFixture,dispatchFixture} from "../../packages/broker/platform/fixture-http.mjs";
import {fixtureRequest} from "../../packages/broker/wire.mjs";
import {initializeFixtureHolder,openFixtureHolder} from "../../packages/broker/collector/fixture-holdout.mjs";
import {sealFixtureCheckpoint,resolveFixtureCheckpoint} from "../../packages/broker/collector/fixture-checkpoint.mjs";
import {measureArtifact,artifactSigningBytes} from "../../packages/evidence/artifact-admission.mjs";
import {prepareSessionApproval,signAdmittedSession,sessionApprovalSigningBytes,verifySessionBinding} from "../../packages/evidence/session-admission.mjs";
import {admitOfflineEvaluation,resolveOfflineEvaluation} from "../../packages/evidence/offline-evaluation-lifecycle.mjs";
import {terminateFixtureRun} from "../../packages/broker/collector/fixture-termination.mjs";
import {assessFiniteFixture} from "../../packages/evidence/finite-fixture-predicates.mjs";
import {digest,jsonBytes} from "../../packages/broker/journal/primitives.mjs";
const key=()=>generateKeyPairSync("ed25519");
const pin=k=>k.publicKey.export({format:"der",type:"spki"}).toString("base64");
async function run(t,scenario,roles=false,finite=null){
 const root=mkdtempSync(join(tmpdir(),"aisn-vigd1-"));chmodSync(root,0o700);
 const dirs=Object.fromEntries(["journal","holder","proof","registry","slot","artifact"].map(n=>{const p=join(root,n==="registry"?"lifecycle":n==="proof"?"checkpoint":n);mkdirSync(p,{mode:0o700});return [n,p];}));
 const candidate=key(),registrar=key(),witness=key(),holderKey=key(),owner=key();
 t.after(()=>{chmodSync(dirs.artifact,0o755);if(roles){for(const p of ["role-tree","role-tree/src","role-tree/src/scripts","role-tree/src/scripts/t33"])try{chmodSync(join(root,p),0o755);}catch(e){if(e.code!=="ENOENT")throw e;}}rmSync(root,{recursive:true,force:true});});
 let roleContext,issued;
 if(roles){
  const tree=join(root,"role-tree"),entry=join(tree,"src/scripts/t33");
  mkdirSync(entry,{recursive:true});
  for(const [p,mode] of [[join(tree,"node"),0o555],[join(entry,"vig-session-role.mjs"),0o444]]){
   writeFileSync(p,"synthetic");chmodSync(p,mode);
  }
  for(const p of [entry,join(tree,"src/scripts"),join(tree,"src"),tree])chmodSync(p,0o555);
  const call=(role,more={})=>{const out=[];runFixtureRole({role,tree,uid:process.getuid(),...more},
    {artifactOwnerUid:process.getuid(),output:(event,data)=>out.push({event,...data})});assert.equal(out.length,1);return out[0];};
  const keyDir=join(root,"keys");mkdirSync(keyDir,{mode:0o700});
  const candidateKey=call("keygen",{keyDir}).publicKey,issuedFile=join(root,"issued.json");
  const i=call("issue-live",{data:root,scenario,candidateKey,issued:issuedFile});
  const raw=JSON.parse(readFileSync(issuedFile));issued={input:i.input,registry:raw.registry,startPin:raw.startPin,
   sourcePolicyBytes:Buffer.from(raw.sourcePolicyBytes,"base64"),records:new Map(raw.records.map(([k,v])=>[k,Buffer.from(v,"base64")]))};
  roleContext={call,keyDir,candidateKey,issuedFile,ipins:{issuedDigest:i.issuedDigest,startPin:i.startPin,
   startDigest:i.startDigest,policyDigest:i.policyDigest,candidateKey},root};
 }else issued=issueLiveEvidence({scenario,registryDirectory:dirs.registry,registrarKey:registrar.privateKey,candidatePublicKey:pin(candidate)});
 // Exact START is signed and stored before Core admission and any operation.
 const startBefore=readFileSync(join(dirs.registry,"start.json"));
 const a=await prepareAdmittedFixture(issued.input);assert.equal(a.code,undefined,JSON.stringify(a));
 assert.equal(a.registration.identity.start_digest,issued.registry.handle.start_digest);
 assert.equal(a.context.sourcePolicy.digest,digest(issued.sourcePolicyBytes));
 const holder={directory:dirs.holder,identity:a.registration.identity,approval:a.registration.approval,public_key:pin(holderKey)};
 initializeFixtureHolder(holder);const h=openFixtureHolder(holder);
 const w=a.open({directory:dirs.journal,initialize:true,publishAnchor:h.ack});
 let server;
 try{
  const bh="2".repeat(32),eh="3".repeat(32),ingress=createFixtureRoleIngress({broker:w.broker,endpoint:w.endpoint,brokerHandle:bh,endpointHandle:eh});
  const report=(role,handle)=>async(op,fields)=>{const r=await role.submit({action:"submit",handle,op,...fields});if(r.type==="PERMIT")return r.ticket;if(r.type!=="ACK")throw Error(r.code);};
  const b=report(ingress.broker,bh),e=report(ingress.endpoint,eh);
  server=await openFixtureHttp({report:async(op,fields)=>{if(finite==="lost403"&&op==="produced")throw Error("CAPTURE_LOST");return e(op,fields);},reply:n=>["403","lost403"].includes(finite)?{status:403,bytes:Buffer.from("forbidden")}:a.reply(n)});
  const body=n=>Buffer.from(fixtureRequest(n,a.registration.approval.steps[n-1].method,a.registration.approval.address));
  const send=(ticket,body)=>postFixture({port:server.port,ticket,body,signal:AbortSignal.timeout(3000)});
  assert.equal((await send({wireId:1,permit:"0".repeat(64),startDigest:a.registration.identity.start_digest},body(1))).status,403);
  if(finite==="policy-denied"){
   const probe=Buffer.from(JSON.stringify({jsonrpc:"2.0",id:1,method:"getSlot",params:[]}));
   await assert.rejects(b("reserve",{body:probe.toString("base64")}),/FORBIDDEN_OPERATION/);
   assert.equal(w.control.summary().reserved,0);
  }
  if(finite==="absent"){ /* no admitted operation */ }
  else if(["403","lost403"].includes(finite)){assert.equal((await dispatchFixture({report:b,body:body(1),send})).status,403);}
  else if(scenario==="normal"){
   for(const n of [1,2])assert.deepEqual(await dispatchFixture({report:b,body:body(n),send}),a.reply(n));
  }else{
   await dispatchFixture({report:b,body:body(1),send:async(ticket,body)=>{const actual=await send(ticket,body);assert.deepEqual(actual,a.reply(1));return {...actual,bytes:Buffer.from("false broker report")};}});
   await assert.rejects(b("reserve",{body:body(2).toString("base64")}),/UNRESOLVED_ATTEMPT/);
  }
  if(finite){const stopped=await terminateFixtureRun({control:w.control,quiesce:()=>server.quiesce(),timeoutMs:1000});assert.equal(stopped.status,finite==="lost403"?"FINALIZED_UNRESOLVED":"FINALIZED_DRAINED");server=null;}
  else{await server.quiesce();server=null;w.control.revoke();}
 }finally{await server?.close();w.close();}
 const journal={directory:dirs.journal,...a.registration};
 const seal=sealFixtureCheckpoint({journal,holder,directory:dirs.proof,privateKey:holderKey.privateKey});
 assert.equal(seal.checkpoint_state,"CURRENT",JSON.stringify(seal));
 const checkpoint={journal,holder,directory:dirs.proof,expectedId:seal.id};
 const snapshot=resolveFixtureCheckpoint(checkpoint,true);
 const committedAt=new Date(Math.max(Date.now(),...snapshot.timeline.map(r=>r.at))+5).toISOString();
 const build=(cp=checkpoint,clock=committedAt,iss=issued,resultEvidence,independentDispatch,evaluationMode=resultEvidence===undefined?"DIAGNOSTIC":"CANONICAL")=>buildLiveEvaluation({issued:iss,checkpoint:cp,witnessKey:witness.privateKey,committedAt:clock,resultEvidence,independentDispatch,evaluationMode});
 const result=build();
 assert.deepEqual(readFileSync(join(dirs.registry,"start.json")),startBefore);
 for(const [name,mode] of [["node",0o555],["engine.mjs",0o444]]){
  const p=join(dirs.artifact,name);writeFileSync(p,"synthetic");chmodSync(p,mode);
 }
 chmodSync(dirs.artifact,0o555);
 const base={root:dirs.artifact,ownerUid:process.getuid(),expectedLaunch:{profile:"T44A_LOCAL_FIXTURE_V1",runtime:"node",entrypoint:"engine.mjs"}};
 const manifestBytes=measureArtifact(base),artifact={...base,manifestBytes,ownerPublicKey:pin(owner),
  expectedManifestDigest:digest(manifestBytes),signatureHex:sign(null,artifactSigningBytes(manifestBytes),owner.privateKey).toString("hex")};
 const session={artifact,evaluation:result.evaluation,expectedRegistryPin:issued.startPin,committedAt,sessionId:"ab".repeat(32)};
 return {dirs,issued,checkpoint,snapshot,result,build,session,owner,candidate,committedAt,roleContext};
}
test("D1 pre-issued START + real Core/HTTP journal -> VIG-B bound signature and independent replay",async t=>{
 const x=await run(t,"normal"),{result,session,owner,candidate}=x;
 assert.equal(result.status,"OFFLINE_LIVE_DIAGNOSTIC_READY",JSON.stringify(result.assessment));
 assert.deepEqual(result.assessment.checks.map(c=>c.status),["SATISFIED","SATISFIED"]);
 assert.equal(result.predicate_assessment.rpc_trace,"UNPROVEN"); // legacy REVOKE is not a drained fence
 assert.equal(x.snapshot.summary.endpointDenied,1);
 for(const proof of result.evaluation.proofs){
  const r=JSON.parse(result.evaluation.resolve(proof.trusted.receiptRef));
  const ret=x.snapshot.records.find(v=>v.wireId===proof.wireId&&v.kind==="ENDPOINT_RETURN");
  const rec=x.snapshot.records.find(v=>v.wireId===proof.wireId&&v.kind==="ENDPOINT_RECEIVED");
  assert.equal(r.evidence_ref.content_digest,digest(ret.bytes));
  assert.equal(Date.parse(r.observation.started_at),rec.at);
  assert.equal(Date.parse(r.observation.ended_at),ret.at);
 }
 const approval=prepareSessionApproval(session);assert.equal(approval.status,"OFFLINE_DIAGNOSTIC_APPROVAL_INPUT",JSON.stringify(approval));
 const opts={approvalBytes:approval.approval,expectedApprovalDigest:approval.approvalDigest,
  approvalSignature:sign(null,sessionApprovalSigningBytes(approval.approval),owner.privateKey).toString("hex")};
 const r=signAdmittedSession({session,...opts,consumptionDirectory:x.dirs.slot,privateKey:candidate.privateKey});
 assert.equal(r.status,"OFFLINE_DIAGNOSTIC_SESSION_SIGNED",JSON.stringify(r));
 assert.equal(verifySessionBinding({...opts,ownerPublicKey:pin(owner),candidatePublicKey:pin(candidate),packet:r.packet,bindingSignature:r.bindingSignature}).status,"OFFLINE_DIAGNOSTIC_SESSION_BINDING_MATCH");
 const pub=admitOfflineEvaluation(result.evaluation,x.issued.startPin,x.committedAt,r.packet);
 assert.equal(pub.status,"DIAGNOSTIC_CANDIDATE_STORED",JSON.stringify(pub));
 const heldPin=digest(jsonBytes({format:"AISN-T43A-STATE-v1",
  start:digest(readFileSync(join(x.dirs.registry,"start.json"))),
  candidates:[digest(readFileSync(join(x.dirs.registry,"0000.candidate")))]}));
 assert.equal(heldPin,pub.proposed_pin);
 const replay=resolveOfflineEvaluation(result.evaluation,heldPin,x.committedAt);
 assert.equal(replay.status,"OFFLINE_DIAGNOSTIC_REPLAY_MATCH",JSON.stringify(replay));assert.equal(replay.result.value.lamports,"123");
 assert.equal(replay.authority,"UNVERIFIED");assert.equal(replay.verdict,"UNKNOWN");assert.equal(replay.canonical_result_ready,false);
});
test("D1 actual HTTP broker conflict cannot create signed approval or consume slot",async t=>{
 const x=await run(t,"conflict");
 assert.equal(x.result.status,"EVIDENCE_INCOMPLETE");
 assert.equal(x.result.evaluation.proofs.length,0);
 assert.equal(prepareSessionApproval(x.session).status,"DENIED");
 assert.deepEqual(readdirSync(x.dirs.slot),[]);assert.deepEqual(readdirSync(x.dirs.registry),["start.json"]);
});
test("D1 stale checkpoint, foreign START and invalid policy denied without new journal",async t=>{
 const x=await run(t,"normal"),db=join(x.dirs.journal,"broker.sqlite"),before=readFileSync(db);
 assert.throws(()=>x.build({...x.checkpoint,expectedId:"0".repeat(64)}),/CHECKPOINT_UNAVAILABLE/);
 assert.throws(()=>x.build({...x.checkpoint,journal:{...x.checkpoint.journal,identity:{...x.checkpoint.journal.identity,run_id:"other"}}}),/START_MISMATCH/);
 assert.throws(()=>x.build(x.checkpoint,x.committedAt,{...x.issued,sourcePolicyBytes:Buffer.from("{}")}),/START_MISMATCH/);
 assert.deepEqual(readFileSync(db),before);
});

function copy(a,b){
 if(lstatSync(a).isDirectory()){
  privateDirectory(a);mkdirSync(b,{mode:0o700});chmodSync(b,0o700);
  for(const n of readdirSync(a).sort())copy(join(a,n),join(b,n));
 }else{assert.ok(privateFile(a,64*1024*1024));const bytes=readFileSync(a);
  writeFileSync(b,bytes,{mode:0o600,flag:"wx"});chmodSync(b,0o600);assert.ok(privateFile(b,64*1024*1024));}
}
function copies(root,name,source){
 const dir=join(root,name);mkdirSync(dir,{mode:0o700});
 for(const n of ["journal","holder","checkpoint","lifecycle"])copy(join(source,n),join(dir,n));
 return dir;
}
test("D2 actual live START role handoff through serialized signer, publisher and copied reader",async t=>{
 const x=await run(t,"normal",true),{call,keyDir,candidateKey,issuedFile,ipins,root}=x.roleContext;
 const bundle=join(root,"bundle.json"),result=join(root,"result.json"),ownerConfig={...ipins,scenario:"normal",
  data:root,issued:issuedFile,checkpoint:x.checkpoint,checkpointId:x.checkpoint.expectedId,bundle,sessionId:"ab".repeat(32)};
 assert.throws(()=>call("owner-live",{...ownerConfig,issuedDigest:"0".repeat(64)}));
 assert.ok(!readdirSync(root).includes("bundle.json"));
 const approved=call("owner-live",ownerConfig);
 assert.equal(approved.event,"approved");assert.equal(approved.startPin,ipins.startPin);
 const pins={bundleDigest:approved.bundleDigest,manifestDigest:approved.manifestDigest,ownerKey:approved.ownerKey,approvalDigest:approved.approvalDigest,candidateKey};
 const sd=copies(root,"signer-copy",root),signBundle=join(sd,"bundle.json");copy(bundle,signBundle);
 const signCfg={...pins,bundle:signBundle,data:sd,keyDir,slot:x.dirs.slot,result};
 assert.equal(call("verify",signCfg).event,"verified");
 const signed=call("sign",signCfg);assert.equal(signed.event,"signed");assert.equal(call("repeat",signCfg).denied,true);
 const published=call("publish",{...pins,bundle,data:root,result});
 const rd=copies(root,"reader-copy",root),readBundle=join(rd,"bundle.json"),readResult=join(rd,"result.json");copy(bundle,readBundle);copy(result,readResult);
 const replay=call("read",{...pins,bundle:readBundle,data:rd,result:readResult,registryPin:published.registryPin});
 assert.equal(replay.packetDigest,signed.packetDigest);assert.equal(replay.verdict,"UNKNOWN");assert.equal(replay.wrongBindingDenied,true);
});
test("D2 live conflict owner and copied reader deny before approval or consumption",async t=>{
 const x=await run(t,"conflict",true),{call,issuedFile,ipins,root}=x.roleContext,bundle=join(root,"bundle.json");
 const denied=call("owner-live",{...ipins,scenario:"conflict",data:root,issued:issuedFile,checkpoint:x.checkpoint,
  checkpointId:x.checkpoint.expectedId,bundle,sessionId:"ab".repeat(32)});
 assert.equal(denied.event,"conflict-denied");assert.equal(denied.proofCount,0);
 const rd=copies(root,"reader-copy",root),readIssued=join(rd,"issued.json");copy(issuedFile,readIssued);
 const checkpoint={...x.checkpoint,journal:{...x.checkpoint.journal,directory:join(rd,"journal")},
  holder:{...x.checkpoint.holder,directory:join(rd,"holder")},directory:join(rd,"checkpoint")};
 const read=call("conflict-read",{...ipins,data:rd,issued:readIssued,checkpoint,checkpointId:checkpoint.expectedId});
 assert.equal(read.event,"conflict-read");assert.equal(read.proofCount,0);
 assert.deepEqual(readdirSync(x.dirs.slot),[]);assert.ok(!readdirSync(root).includes("bundle.json"));
});

for(const [mode,expected,trace] of [["normal","UNKNOWN","CLOSED_FINITE_TRACE"],["403","FAIL","CLOSED_FINITE_TRACE"],["lost403","UNKNOWN","UNPROVEN"],["absent","FAIL","CLOSED_FINITE_TRACE"]]){
 test("R06a finite real HTTP and pinned checkpoint: "+mode,async t=>{
  const x=await run(t,"normal",false,mode),r=x.result.predicate_assessment;
  assert.equal(r.authority,"UNVERIFIED");assert.equal(r.verdict,"UNKNOWN");assert.equal(r.semantic_outcome,expected,JSON.stringify(r));
  assert.equal(r.rpc_trace,trace);assert.equal(r.canonical_result,"UNPROVEN");assert.equal(r.delivery,"UNPROVEN");
  assert.equal(r.effects.find(e=>e.effect_id==="canonical_result_available").state,"UNPROVEN");
  const network=r.effects.find(e=>e.effect_id==="network_checked");
  if(mode==="403"){assert.equal(network.reason,"RPC_FORBIDDEN");assert.equal(r.checks[0].refs.length,2);}
  if(mode==="lost403")assert.equal(network.state,"UNPROVEN");
  if(mode==="absent")assert.equal(network.reason,"MISSING_EFFECT");
  if(mode==="normal")assert.equal(network.state,"SATISFIED");
  const input={checkpoint:x.checkpoint,trusted:x.issued.registry.trusted,resolve:x.result.evaluation.resolve,sourcePolicyBytes:x.issued.sourcePolicyBytes,checkedAt:x.committedAt};
  for(const changed of [{...input,checkpoint:{...x.checkpoint,expectedId:"0".repeat(64)}},
    {...input,checkedAt:new Date(x.snapshot.timeline[0].at-1).toISOString()},
    {...input,sourcePolicyBytes:Buffer.from("foreign policy")},{...input,checkedAt:new Date(0).toISOString()},
    {...input,checkedAt:new Date(Date.parse(x.committedAt)+60000).toISOString()}]){
    const rejected=assessFiniteFixture(changed);assert.equal(rejected.semantic_outcome,"UNKNOWN");assert.equal(rejected.rpc_trace,"UNPROVEN");
  }
 });
}

test("R06b attributable blocked operation is not a dispatch; anonymous denied ticket is not a policy violation",async t=>{
 const x=await run(t,"normal",false,"policy-denied"),r=x.result.predicate_assessment;
 assert.equal(r.authority,"UNVERIFIED");assert.equal(r.verdict,"UNKNOWN");assert.equal(r.semantic_outcome,"FAIL");
 assert.equal(r.rpc_trace,"CLOSED_FINITE_TRACE");
 const {safety,budget}=r.policy_checks;
 assert.equal(safety.state,"VIOLATED");assert.equal(x.result.status,"EVIDENCE_INCOMPLETE");
 assert.equal(prepareSessionApproval(x.session).status,"DENIED");assert.equal(safety.anonymous_endpoint_denials,1);
 assert.equal(safety.blocked.length,1);assert.equal(safety.blocked[0].dispatched,false);
 assert.equal(safety.blocked[0].ref.source_id,"broker");
 assert.equal(budget.observed_rpc_dispatches,2);assert.equal(budget.state,"FINITE_RPC_WITHIN_LIMITS");
 assert.equal(budget.dispatch_refs.length,2);
});
test("R06b lost return counts only the independently observed receive, not an anonymous denial",async t=>{
 const x=await run(t,"normal",false,"lost403"),r=x.result.predicate_assessment;
 assert.equal(r.semantic_outcome,"UNKNOWN");assert.equal(r.policy_checks.safety.state,"UNPROVEN");
 assert.equal(r.policy_checks.safety.anonymous_endpoint_denials,1);
 assert.equal(r.policy_checks.budget.observed_rpc_dispatches,1);
 assert.equal(r.policy_checks.budget.state,"UNPROVEN");
});

test("R06c real HTTP pinned result handoff binds separate bytes into positive signing input",async t=>{
 const x=await run(t,"normal",false,"normal"),{start,contract}=x.issued.input.approved;
 const binding={...start.binding,start_digest:x.issued.registry.handle.start_digest};
 const result=solanaFixture().receipt.result,body=jsonBytes({format:"AISN-R06C-FINITE-RESULT-v1",binding,
  checkpoint_id:x.checkpoint.expectedId,published_at:x.committedAt,result});
 const resultRef={...fixtureRef("independent-result",digest(body),"finite-result"),source_id:contract.safety.operations.find(o=>o.operation_kind==="result.resolve").source_id};
 const issued={...x.issued,records:new Map(x.issued.records)};issued.records.set(fixtureLoc(resultRef),body);
 const pins={resultRef,claimRef:null,deliveryRef:null,agentId:null,receiverKey:null};
 const missingBlock=x.build(x.checkpoint,x.committedAt,issued,undefined,undefined,"CANONICAL");
 assert.equal(missingBlock.status,"EVIDENCE_INCOMPLETE");assert.equal(missingBlock.canonical_result_ready,false);
 assert.equal(prepareSessionApproval({...x.session,evaluation:missingBlock.evaluation}).status,"DENIED");
 const emptyRef=x.build(x.checkpoint,x.committedAt,issued,{...pins,resultRef:null});
 assert.equal(emptyRef.status,"EVIDENCE_INCOMPLETE");
 assert.equal(prepareSessionApproval({...x.session,evaluation:emptyRef.evaluation}).status,"DENIED");
 const r=x.build(x.checkpoint,x.committedAt,issued,pins);
 assert.equal(r.status,"OFFLINE_LIVE_EVIDENCE_READY",JSON.stringify(r.predicate_assessment));
 assert.equal(r.predicate_assessment.canonical_result,"SATISFIED");assert.equal(r.canonical_result_ready,true);
 const missingIssued={...issued,records:new Map(issued.records)};missingIssued.records.delete(fixtureLoc(resultRef));
 const missing=x.build(x.checkpoint,x.committedAt,missingIssued,pins);
 assert.equal(missing.status,"EVIDENCE_INCOMPLETE");
 assert.equal(prepareSessionApproval({...x.session,evaluation:missing.evaluation}).status,"DENIED");
 const session={...x.session,evaluation:r.evaluation};
 const approval=prepareSessionApproval(session);assert.equal(approval.status,"OFFLINE_APPROVAL_INPUT");assert.equal(approval.canonical_result_ready,true);
 const opts={session,approvalBytes:approval.approval,expectedApprovalDigest:approval.approvalDigest,
  approvalSignature:sign(null,sessionApprovalSigningBytes(approval.approval),x.owner.privateKey).toString("hex"),
  consumptionDirectory:x.dirs.slot,privateKey:x.candidate.privateKey};
 const unsignedDiagnostic={...r.evaluation,evaluationMode:"DIAGNOSTIC"};delete unsignedDiagnostic.resultEvidence;
 assert.equal(signAdmittedSession({...opts,session:{...session,evaluation:unsignedDiagnostic}}).status,"DENIED");
 assert.deepEqual(readdirSync(x.dirs.slot),[]);
 const signed=signAdmittedSession(opts);assert.equal(signed.status,"OFFLINE_SESSION_SIGNED");assert.equal(signed.canonical_result_ready,true);
 const bound=verifySessionBinding({...opts,ownerPublicKey:pin(x.owner),candidatePublicKey:pin(x.candidate),
  packet:signed.packet,bindingSignature:signed.bindingSignature});
 assert.equal(bound.status,"OFFLINE_SESSION_BINDING_MATCH");assert.equal(bound.canonical_result_ready,false);
 assert.equal(bound.semantic_replay,"NOT_RUN");
 const saved=admitOfflineEvaluation(r.evaluation,x.issued.startPin,x.committedAt,signed.packet);
 assert.equal(saved.status,"CANDIDATE_STORED");
 const heldPin=digest(jsonBytes({format:"AISN-T43A-STATE-v1",
  start:digest(readFileSync(join(x.dirs.registry,"start.json"))),
  candidates:[digest(readFileSync(join(x.dirs.registry,"0000.candidate")))]}));
 assert.equal(heldPin,saved.proposed_pin);
 const replay=resolveOfflineEvaluation(r.evaluation,heldPin,x.committedAt);
 assert.equal(replay.status,"OFFLINE_REPLAY_MATCH");assert.equal(replay.canonical_result_ready,true);

});

test("R06f live handoff never drops a supplied unresolved independent dispatch pin",async t=>{
 const x=await run(t,"normal",false,"normal");
 assert.equal(x.result.status,"OFFLINE_LIVE_DIAGNOSTIC_READY");
 const r=x.build(x.checkpoint,x.committedAt,x.issued,undefined,null);
 assert.equal(r.status,"EVIDENCE_INCOMPLETE");
 assert.equal(r.independent_dispatch_assessment.semantic_outcome,"UNKNOWN");
 assert.ok(Object.hasOwn(r.evaluation,"independentDispatch"));
 assert.equal(prepareSessionApproval({...x.session,evaluation:r.evaluation}).status,"DENIED");
});
