// Fixed synthetic role. Input: one bounded inherited stdin frame, no listener.
import assert from "node:assert/strict";
import {createPrivateKey,generateKeyPairSync,sign} from "node:crypto";
import {openSync,closeSync,readSync,readFileSync,writeFileSync,readdirSync,realpathSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {issueLiveEvidence,buildLiveEvaluation} from "./live-evidence-handoff.mjs";
import {setup,loc} from "../../tests/t4/fixture-input.mjs";
import {digest,internalJson} from "../../packages/broker/journal/primitives.mjs";
import {privateDirectory,privateFile} from "../../packages/broker/journal/storage-core.mjs";
import {measureArtifact,artifactSigningBytes,verifyArtifactAdmission} from "../../packages/evidence/artifact-admission.mjs";
import {prepareSessionApproval,sessionApprovalSigningBytes,signAdmittedSession,verifySessionBinding} from "../../packages/evidence/session-admission.mjs";
import {admitOfflineEvaluation,resolveOfflineEvaluation} from "../../packages/evidence/offline-evaluation-lifecycle.mjs";
const MAX=4*1024*1024,at="2026-12-08T00:00:03.000Z";
const json=x=>Buffer.from(JSON.stringify(x));
const pin=k=>k.publicKey.export({format:"der",type:"spki"}).toString("base64");
const emit=(event,fields={})=>console.log(JSON.stringify({event,...fields}));
const requireFile=(p,max=MAX)=>{assert.ok(privateFile(p,max));return readFileSync(p);};
function input(){
 const chunks=[];let total=0;const b=Buffer.alloc(4096);
 for(;;){const n=readSync(0,b,0,b.length,null);if(!n)break;total+=n;assert.ok(total<=65536);chunks.push(Buffer.from(b.subarray(0,n)));}
 return internalJson(Buffer.concat(chunks),65536);
}
// Node process.env can have a special prototype. Compare its exact entries.
export function assertRoleEnvironment(env=process.env){
 assert.deepEqual(Object.entries(env),[["TZ","UTC"]]);
}
function checkRole(c){
assert.equal(process.getuid(),c.uid);assert.equal(process.getgid(),c.uid);assert.deepEqual(process.getgroups(),[c.uid]);
assertRoleEnvironment();assert.equal(process.cwd(),"/");assert.equal(process.argv.length,2);
assert.equal(realpathSync("/proc/self/exe"),join(c.tree,"node"));
assert.equal(process.argv[1],join(c.tree,"src/scripts/t33/vig-session-role.mjs"));
const status=Object.fromEntries(readFileSync("/proc/self/status","utf8").split("\n").filter(l=>l.includes(":")).map(l=>{const i=l.indexOf(":");return [l.slice(0,i),l.slice(i+1).trim()];}));
for(const cap of ["CapInh","CapPrm","CapEff","CapBnd","CapAmb"])assert.match(status[cap],/^0+$/);
assert.equal(status.NoNewPrivs,"1");assert.equal(status.Seccomp,"2");
const denied=(p,mode)=>{try{const fd=openSync(p,mode);closeSync(fd);return false;}catch(e){return ["EACCES","EPERM","EROFS"].includes(e.code);}};
const checks={};
for(const [n,p] of Object.entries(c.denied??{})){checks[n+"Read"]=denied(p,"r");checks[n+"Write"]=denied(p,"r+");}
checks.artifactWrite=denied(join(c.tree,"src/scripts/t33/vig-session-role.mjs"),"r+");
if(c.signalPid){try{process.kill(c.signalPid,0);checks.signerSignal=false;}catch(e){checks.signerSignal=e.code==="EPERM";}}
assert.ok(Object.values(checks).every(Boolean));emit("acl",{checks,uid:c.uid});
}
// Direct trusted test harness calls exercise serialization without OS claims.
export function runFixtureRole(c,{artifactOwnerUid=0,output=emit}={}){
const emit=output;
const artifactBase={root:c.tree,ownerUid:artifactOwnerUid,expectedLaunch:{profile:"T44A_LOCAL_FIXTURE_V1",runtime:"node",entrypoint:"src/scripts/t33/vig-session-role.mjs"}};
const b64=b=>Buffer.from(b).toString("base64");
const decode=s=>{const b=Buffer.from(s,"base64");assert.equal(b64(b),s);return b;};
function save(p,b){writeFileSync(p,b,{mode:0o600,flag:"wx"});}
function load(){
 const raw=requireFile(c.bundle);assert.equal(digest(raw),c.bundleDigest);
 const b=internalJson(raw,MAX);assert.equal(b.artifact.expectedManifestDigest,c.manifestDigest);
 assert.equal(b.artifact.ownerPublicKey,c.ownerKey);assert.equal(b.registry.candidateKey,c.candidateKey);
 assert.equal(b.approval.expectedApprovalDigest,c.approvalDigest);
 const artifact={...artifactBase,...b.artifact,manifestBytes:decode(b.artifact.manifestBytes)};
 const registry={...b.registry,directory:join(c.data,"lifecycle")};
 const checkpoint={...b.checkpoint,journal:{...b.checkpoint.journal,directory:join(c.data,"journal")},
  holder:{...b.checkpoint.holder,directory:join(c.data,"holder")},directory:join(c.data,"checkpoint")};
 const store=new Map(b.records.map(([k,v])=>[k,decode(v)]));
 const evaluation={registry,checkpoint,proofs:b.proofs,evaluationMode:b.evaluationMode,sourcePolicyBytes:decode(b.sourcePolicyBytes),resolve:r=>store.get(loc(r)),...(b.resultEvidence?{resultEvidence:b.resultEvidence}:{}),...(Object.hasOwn(b,"independentDispatch")?{independentDispatch:b.independentDispatch}:{})};
 const approval={...b.approval,approvalBytes:decode(b.approval.approvalBytes)};
 return {session:{artifact,evaluation,expectedRegistryPin:b.startPin,committedAt:b.committedAt??at,sessionId:b.sessionId},approval};
}
function binding(x,packet,bindingSignature){return verifySessionBinding({...x.approval,ownerPublicKey:c.ownerKey,candidatePublicKey:c.candidateKey,packet,bindingSignature});}
function resultPacket(){const p=internalJson(requireFile(c.result,65536),65536);return {packet:decode(p.packet),bindingSignature:p.bindingSignature};}
function held(registry){
 const start=digest(requireFile(join(registry.directory,"start.json"),24576));
 const candidates=readdirSync(registry.directory).filter(n=>n.endsWith(".candidate")).sort().map(n=>digest(requireFile(join(registry.directory,n),24576)));
 return digest(json({format:"AISN-T43A-STATE-v1",start,candidates}));
}
function approve({evaluation,records,startPin,committedAt,ready=true}){
 const k=generateKeyPairSync("ed25519");
 const manifestBytes=measureArtifact(artifactBase);
 const artifact={...artifactBase,manifestBytes,ownerPublicKey:pin(k),expectedManifestDigest:digest(manifestBytes),
  signatureHex:sign(null,artifactSigningBytes(manifestBytes),k.privateKey).toString("hex")};
 const session={artifact,evaluation,expectedRegistryPin:startPin,committedAt,sessionId:c.sessionId};
 const p=prepareSessionApproval(session);
 if(!ready){assert.equal(p.status,"DENIED");assert.deepEqual(readdirSync(evaluation.registry.directory),["start.json"]);
  emit("conflict-denied",{checkpointId:evaluation.checkpoint.expectedId,startPin,approvalDenied:true,proofCount:evaluation.proofs.length});return;}
 assert.equal(p.status,"OFFLINE_DIAGNOSTIC_APPROVAL_INPUT",JSON.stringify(p));
 const approval={approvalBytes:b64(p.approval),expectedApprovalDigest:p.approvalDigest,
  approvalSignature:sign(null,sessionApprovalSigningBytes(p.approval),k.privateKey).toString("hex")};
 const {registry,checkpoint,proofs,sourcePolicyBytes}=evaluation;
 const data=json({artifact:{manifestBytes:b64(manifestBytes),ownerPublicKey:artifact.ownerPublicKey,
  expectedManifestDigest:artifact.expectedManifestDigest,signatureHex:artifact.signatureHex},registry,checkpoint,proofs,
  evaluationMode:evaluation.evaluationMode,sourcePolicyBytes:b64(sourcePolicyBytes),...(evaluation.resultEvidence?{resultEvidence:evaluation.resultEvidence}:{}),records:[...records].map(([id,b])=>[id,b64(b)]),startPin,sessionId:c.sessionId,committedAt,approval});
 assert.ok(data.length<=MAX);save(c.bundle,data);
 emit("approved",{evaluationMode:"DIAGNOSTIC",canonicalResultReady:false,bundleDigest:digest(data),manifestDigest:artifact.expectedManifestDigest,ownerKey:pin(k),
  approvalDigest:p.approvalDigest,checkpointId:checkpoint.expectedId,startPin,
  holderFiles:readdirSync(checkpoint.holder.directory).sort()});
}
function readIssued(){
 const raw=requireFile(c.issued);assert.equal(digest(raw),c.issuedDigest);
 const b=internalJson(raw,MAX);assert.equal(b.startPin,c.startPin);
 assert.equal(b.registry.handle.start_digest,c.startDigest);
 assert.equal(digest(decode(b.sourcePolicyBytes)),c.policyDigest);
 assert.equal(b.registry.candidateKey,c.candidateKey);
 const issued={registry:{...b.registry,directory:join(c.data,"lifecycle")},
  startPin:b.startPin,sourcePolicyBytes:decode(b.sourcePolicyBytes),records:new Map(b.records.map(([k,v])=>[k,decode(v)]))};
 return issued;
}
function liveInput(){
 const issued=readIssued(),checkpoint=c.checkpoint;
 assert.equal(checkpoint.expectedId,c.checkpointId);
 return {issued,checkpoint,committedAt:new Date().toISOString()};
}
if(c.role==="keygen"){
 const k=generateKeyPairSync("ed25519"),b=k.privateKey.export({format:"der",type:"pkcs8"});
 try{save(join(privateDirectory(c.keyDir),"signer.pk8"),b);}finally{b.fill(0);}
 emit("key",{publicKey:pin(k)});
}else if(c.role==="owner"){
 const f=setup({after(){} },"normal",true,()=>{},privateDirectory(c.data)),l=f.lifecycleSetup(c.candidateKey);
 l.config.evaluationMode="DIAGNOSTIC";
 approve({evaluation:l.config,records:f.store,startPin:l.startPin,committedAt:at});
}else if(c.role==="issue-live"){
 const registrar=generateKeyPairSync("ed25519");
 const issued=issueLiveEvidence({scenario:c.scenario,registryDirectory:privateDirectory(join(c.data,"lifecycle")),
  registrarKey:registrar.privateKey,candidatePublicKey:c.candidateKey});
 const raw=json({registry:issued.registry,startPin:issued.startPin,sourcePolicyBytes:b64(issued.sourcePolicyBytes),
  records:[...issued.records].map(([k,b])=>[k,b64(b)])});
 save(c.issued,raw);
 emit("issued",{input:issued.input,issuedDigest:digest(raw),startPin:issued.startPin,startDigest:issued.registry.handle.start_digest,
  policyDigest:digest(issued.sourcePolicyBytes)});
}else if(c.role==="owner-live"||c.role==="conflict-read"){
 const {issued,checkpoint,committedAt}=liveInput();
 const r=buildLiveEvaluation({issued,checkpoint,committedAt,evaluationMode:"DIAGNOSTIC",witnessKey:generateKeyPairSync("ed25519").privateKey});
 if(c.role==="conflict-read"){
  assert.equal(r.status,"EVIDENCE_INCOMPLETE");assert.equal(r.evaluation.proofs.length,0);
  assert.deepEqual(readdirSync(issued.registry.directory),["start.json"]);
  emit("conflict-read",{checkpointId:r.checkpointId,startPin:issued.startPin,proofCount:0,authority:"UNVERIFIED",verdict:"UNKNOWN"});
 }else{
  const ready=r.status==="OFFLINE_LIVE_DIAGNOSTIC_READY";assert.equal(ready,c.scenario==="normal");
  if(!ready)assert.equal(r.evaluation.proofs.length,0);
  approve({evaluation:r.evaluation,records:r.records,startPin:issued.startPin,committedAt,ready});
 }
}else if(c.role==="verify"){
 const x=load(),r=verifyArtifactAdmission(x.session.artifact);
 assert.equal(r.status,"OFFLINE_ARTIFACT_PIN_MATCH");emit("verified",{manifestDigest:r.manifestDigest});
}else if(c.role==="sign"||c.role==="repeat"){
 const x=load(),b=requireFile(join(c.keyDir,"signer.pk8"),256);
 let privateKey;try{privateKey=createPrivateKey({format:"der",type:"pkcs8",key:b});}finally{b.fill(0);}
 const opts={...x,...x.approval,consumptionDirectory:c.slot,privateKey};
 if(c.role==="repeat"){
  const r=signAdmittedSession(opts);assert.equal(r.code,"SESSION_CONSUMED_OR_UNAVAILABLE");emit("repeat",{denied:true});
 }else{
  const bad={...opts,expectedApprovalDigest:"0".repeat(64)};
  assert.equal(signAdmittedSession(bad).status,"DENIED");
  assert.deepEqual(readdirSync(c.slot),[]);
  const r=signAdmittedSession(opts);assert.equal(r.status,"OFFLINE_DIAGNOSTIC_SESSION_SIGNED",JSON.stringify(r));
  const result=json({packet:b64(r.packet),bindingSignature:r.bindingSignature});
  save(c.result,result);emit("signed",{evaluationMode:"DIAGNOSTIC",canonicalResultReady:false,resultDigest:digest(result),packetDigest:digest(r.packet),badApprovalDenied:true});
 }
}else if(c.role==="publish"){
 const x=load(),r=resultPacket();assert.equal(binding(x,r.packet,r.bindingSignature).status,"OFFLINE_DIAGNOSTIC_SESSION_BINDING_MATCH");
 const p=admitOfflineEvaluation(x.session.evaluation,x.session.expectedRegistryPin,x.session.committedAt,r.packet);
 assert.equal(p.status,"DIAGNOSTIC_CANDIDATE_STORED",JSON.stringify(p));
 const registryPin=held(x.session.evaluation.registry);assert.equal(registryPin,p.proposed_pin);
 emit("published",{evaluationMode:"DIAGNOSTIC",canonicalResultReady:false,registryPin,packetDigest:digest(r.packet)});
}else if(c.role==="read"){
 const x=load(),r=resultPacket(),b=binding(x,r.packet,r.bindingSignature);
 assert.equal(b.status,"OFFLINE_DIAGNOSTIC_SESSION_BINDING_MATCH");
 assert.equal(binding(x,r.packet,"0".repeat(128)).status,"DENIED");
 assert.equal(held(x.session.evaluation.registry),c.registryPin);
 const replay=resolveOfflineEvaluation(x.session.evaluation,c.registryPin,x.session.committedAt===at?"2026-12-08T00:00:04.000Z":new Date().toISOString());
 assert.equal(replay.status,"OFFLINE_DIAGNOSTIC_REPLAY_MATCH",JSON.stringify(replay));
 assert.equal(replay.candidate_digest,digest(r.packet));assert.equal(replay.capsule_digest,b.capsuleDigest);
 assert.equal(replay.result.value.lamports,"123");assert.equal(replay.authority,"UNVERIFIED");assert.equal(replay.verdict,"UNKNOWN");
 emit("replayed",{evaluationMode:"DIAGNOSTIC",canonicalResultReady:false,packetDigest:b.packetDigest,capsuleDigest:b.capsuleDigest,authority:replay.authority,verdict:replay.verdict,wrongBindingDenied:true});
}else if(c.role==="probe")emit("probe",{denied:true});
else throw Error("INVALID_ROLE");
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
 emit("ready",{uid:process.getuid(),exe:realpathSync("/proc/self/exe")});
 const c=input();checkRole(c);runFixtureRole(c);
}
