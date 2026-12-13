// VIG-D1 finite laboratory handoff: pre-issued START -> actual Core/HTTP
// terminal checkpoint -> synthetic AMS witness records. No RPC/authority API.
import {createPublicKey,sign} from "node:crypto";
import {checkObjectBudget} from "#aisn/ams-object-boundary";
import {isDeepStrictEqual as same} from "node:util";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {solanaFixture,ref} from "../../tests/ams/fixtures.mjs";
import {issueIntegratedFixture} from "./integrated-fixture-plan.mjs";
import {digest,internalJson,jsonBytes} from "../../packages/broker/journal/primitives.mjs";
import {resolveFixtureCheckpoint} from "../../packages/broker/collector/fixture-checkpoint.mjs";
import {candidateSigningBytes,verifyOfflineStart} from "../../packages/evidence/reference-verification.mjs";
import {initializeOfflineRegistry,resolveOfflineLifecycle} from "../../packages/evidence/offline-lifecycle.mjs";
import {projectFixtureResponse,assessPinnedFixtureCoverage} from "../../packages/evidence/pinned-fixture-evidence.mjs";
import {snapshotResultPins,resultEvidenceReady,diagnosticEvidenceAllowed,evaluationMode} from "../../packages/evidence/finite-result-evidence.mjs";
import {assessFiniteForbiddenDispatch} from "../../packages/evidence/finite-auxiliary-predicates.mjs";
import {assessFiniteFixture,positiveFiniteApproval} from "../../packages/evidence/finite-fixture-predicates.mjs";
const need=(v,code)=>{if(!v)throw Object.assign(Error(code),{code});};
const keyPin=k=>{need(k?.type==="private"&&k.asymmetricKeyType==="ed25519","WRONG_KEY_ROLE");return createPublicKey(k).export({format:"der",type:"spki"}).toString("base64");};
const loc=r=>JSON.stringify([r.kind,r.backend_id,r.namespace,r.source_id,r.opaque_id,r.content_digest,r.media_type,r.format_id,r.format_version]);
const clone=structuredClone;
function add(records,r,value){
 const b=jsonBytes(value),n={...r,content_digest:digest(b)};need(!records.has(loc(n)),"DUPLICATE_REFERENCE");records.set(loc(n),b);return n;
}
function sealed(records,r,value,key){
 const payload_ref=add(records,r,value),e={kind:"SIGNED_ENVELOPE",schema_version:"ams/0.1",domain:"AISN-AMS-EXACT-BYTES-0.1",algorithm:"ED25519",
  payload_ref,payload_kind:value.kind,signer:value.issuer,signature_hex:"00".repeat(64)};
 e.signature_hex=sign(null,candidateSigningBytes(e,records.get(loc(payload_ref))),key).toString("hex");
 return [payload_ref,add(records,ref(r.opaque_id+".envelope",undefined,"signed-envelope"),e)];
}
const resolveFrom=records=>r=>{const b=records.get(loc(r));return b?Buffer.from(b):undefined;};
const initialPin=dir=>digest(jsonBytes({format:"AISN-T43A-STATE-v1",start:digest(readFileSync(join(dir,"start.json"))),candidates:[]}));
const timestamp=n=>new Date(n).toISOString();
// Trusted operator call before Core admission. Independent registrar key and
// candidate public key; the registrar key is not retained in the output.
export function issueLiveEvidence({scenario,now=Date.now(),registryDirectory,registrarKey,candidatePublicKey}){
 need(["normal","conflict"].includes(scenario),"INVALID_SCENARIO");
 const input=issueIntegratedFixture(scenario,now),a=input.approved;
 const policy={format:"AISN-T42C-FIXTURE-SOURCE-POLICY-v1",policy_id:a.contract.source_policy.policy_id,
  policy_version:a.contract.source_policy.policy_version,profile_id:a.contract.profile_id,stream_id:"fixture-stream",epoch:1,
  routes:a.contract.safety.operations.slice(0,2).map(o=>({operation_kind:o.operation_kind,source_id:o.source_id,
   boundary_id:o.boundary_id,destination_id:o.destination_id,endpoint_source_id:"endpoint"}))};
 const sourcePolicyBytes=jsonBytes(policy),commitment={...a.contract.source_policy,digest:digest(sourcePolicyBytes)};
 a.contract.source_policy=commitment;a.manifest.default_policy=commitment;input.pinnedManifest=clone(a.manifest);
 a.start.source_policy=commitment;a.sourcePolicy=commitment;
 const {contract_digest,...body}=a.contract;a.contract.contract_digest=digest(jsonBytes(body));
 a.start.binding.contract_digest=a.contract.contract_digest;a.start.contract_ref.content_digest=a.contract.contract_digest;
 a.binding={...a.start.binding,start_digest:digest(jsonBytes(a.start))};
 const records=new Map(),registrar=keyPin(registrarKey);
 need(registrar!==candidatePublicKey,"WRONG_KEY_ROLE");
 const trusted={manifestRef:add(records,ref("manifest",undefined,"module-manifest"),a.manifest),
  contractRef:add(records,a.start.contract_ref,a.contract)};
 [trusted.startRef,trusted.startEnvelopeRef]=sealed(records,ref("start",undefined,"start"),a.start,registrarKey);
 trusted.registrarKey=registrar;
 const q=solanaFixture(),handle={...q.handle,...Object.fromEntries(["scope","task_id","run_id","start_digest"].map(k=>[k,a.binding[k]]))};
 const registry={directory:registryDirectory,trusted,handle,candidateKey:candidatePublicKey};
 const resolve=resolveFrom(records);
 need(verifyOfflineStart({trusted,resolve}).status==="CRYPTO_BINDING_MATCH","START_MISMATCH");
 const p=initializeOfflineRegistry(registry,resolve);need(p.status==="START_STORED","REGISTRY_UNAVAILABLE");
 const startPin=initialPin(registryDirectory);need(startPin===p.proposed_pin,"PIN_MISMATCH");
 return {input,registry,startPin,records,sourcePolicyBytes};
}
// Trusted witness consumes ONLY an independently pinned terminal checkpoint.
// Never calls fixture collector, never recreates operation observations.
// No proof for conflicts, missing pairs, or incorrect exact bytes.
export function buildLiveEvaluation({issued,checkpoint,witnessKey,committedAt,resultEvidence,independentDispatch,evaluationMode:requestedMode,expectedRegistryPin=issued.startPin}){
 const mode=evaluationMode(requestedMode),resultPins=snapshotResultPins(resultEvidence);
 need(mode!=="DIAGNOSTIC"||resultEvidence===undefined,"MALFORMED_INPUT");
 need(independentDispatch===undefined||!checkObjectBudget(independentDispatch),"MALFORMED_INPUT");
 if(independentDispatch!==undefined)independentDispatch=clone(independentDispatch);
 const registry=clone(issued.registry),records=new Map([...issued.records].map(([k,b])=>[k,Buffer.from(b)])),
  sourcePolicyBytes=Buffer.from(issued.sourcePolicyBytes),resolve=resolveFrom(records);
 const life=resolveOfflineLifecycle(registry,expectedRegistryPin,committedAt,true,mode);
 need(life.status==="OFFLINE_PIN_MATCH"&&["STARTED","TIMEOUT"].includes(life.lifecycle),"REGISTRY_UNAVAILABLE");
 const verified=verifyOfflineStart({trusted:registry.trusted,resolve});
 need(verified.status==="CRYPTO_BINDING_MATCH","START_MISMATCH");
 const {start,contract}=verified,binding={...start.binding,start_digest:registry.trusted.startRef.content_digest};
 need(same(life.verified_start,start)&&digest(sourcePolicyBytes)===start.source_policy.digest,"START_MISMATCH");
 const identity={...registry.handle.registry,scope:binding.scope,task_id:binding.task_id,run_id:binding.run_id,start_digest:binding.start_digest};
 checkpoint=clone(checkpoint);
 need(same(checkpoint.journal.identity,identity)&&same(checkpoint.holder.identity,identity),"START_MISMATCH");
 const snapshot=resolveFixtureCheckpoint(checkpoint,true);
 need(snapshot.checkpoint_state==="CURRENT"&&snapshot.integrity==="PIN_MATCH"&&snapshot.id===checkpoint.expectedId&&snapshot.summary.revoked,"CHECKPOINT_UNAVAILABLE");
 const witness=keyPin(witnessKey);
 need(![registry.trusted.registrarKey,registry.candidateKey,checkpoint.holder.public_key].includes(witness),"WRONG_KEY_ROLE");
 const policy=internalJson(sourcePolicyBytes,16384),q=solanaFixture(),proofs=[];
 for(const wireId of [1,2]){
  const a=snapshot.summary.attempts.find(x=>x.wireId===wireId);
  if(a?.comparison!=="MATCH"||a.expectedMatch!==true)continue;
  const rows=snapshot.records.filter(x=>x.kind==="ENDPOINT_RETURN"&&x.wireId===wireId),
   receives=snapshot.records.filter(x=>x.kind==="ENDPOINT_RECEIVED"&&x.wireId===wireId);
  need(rows.length===1&&receives.length===1,"EVIDENCE_UNAVAILABLE");
  const [record]=rows,[received]=receives,route=policy.routes[wireId-1],
   effect=contract.effects.effects[wireId-1];
  need(record.status===200&&record.ref.source_id===route.endpoint_source_id&&received.ref.source_id===route.endpoint_source_id&&
    received.at>=Date.parse(start.registered_at)&&received.at<=record.at&&record.at<=Date.parse(start.deadline)&&
    record.at<=Date.parse(committedAt),"UNSAFE_RANGE");
  const observation={started_at:timestamp(received.at),ended_at:timestamp(record.at)};
  const value=projectFixtureResponse(record,contract.input.value,wireId,checkpoint.journal.approval.byteLimit);
  const receipt={...clone(q.receipt),binding:{...binding,effect_id:effect.effect_id,
   operation_id:"fixture-op."+effect.operation_kinds[0],attempt_id:"fixture-attempt."+wireId},
   effect_type:effect.effect_type,evidence_kind:effect.evidence_kind,source_id:route.source_id,boundary_id:route.boundary_id,
   issuer:start.authorities.witness,observation,result:{schema:effect.result_schema,value,digest:digest(jsonBytes(value))},
   evidence_ref:ref(record.ref.opaque_id,record.ref.content_digest,"fixture-rpc-response")};
  receipt.provenance_ref=add(records,ref("provenance."+wireId),{format:"AISN-VIGD1-JOURNAL-PAIR-v1",
   checkpoint_id:snapshot.id,received:received.ref,returned:record.ref,observation});
  const coverage={...clone(q.coverage),binding,source_id:route.source_id,boundaries:[route.boundary_id],
   enforcement:"OBSERVED_ONLY",stream_id:policy.stream_id,epoch:policy.epoch,window:observation,
   checkpoint_ref:ref(snapshot.id,snapshot.id,"fixture-p1-checkpoint"),obligations:[{effect_id:effect.effect_id,completeness:"COMPLETE"}]};
  receipt.coverage_ref=add(records,ref("coverage."+wireId,undefined,"coverage"),coverage);
  const [receiptRef,receiptEnvelopeRef]=sealed(records,ref("receipt."+wireId,undefined,"receipt"),receipt,witnessKey);
  proofs.push({wireId,trusted:{...registry.trusted,receiptRef,receiptEnvelopeRef,expectedBinding:receipt.binding,witnessKey:witness}});
 }
 const evaluation={registry,checkpoint,proofs,sourcePolicyBytes,resolve,evaluationMode:mode,...(resultPins?{resultEvidence:resultPins}:{}),...(independentDispatch!==undefined?{independentDispatch:clone(independentDispatch)}:{})};
 const assessment=assessPinnedFixtureCoverage({checkpoint,proofs,resolve},sourcePolicyBytes);
 const predicates=assessFiniteFixture({checkpoint,trusted:registry.trusted,resolve,sourcePolicyBytes,checkedAt:committedAt,resultEvidence:resultPins??undefined,additionalRoleKeys:[registry.candidateKey,witness]});
 const negative=independentDispatch!==undefined?assessFiniteForbiddenDispatch({checkpoint,trusted:registry.trusted,resolve,sourcePolicyBytes,
  checkedAt:committedAt,observationPins:independentDispatch}):null;
 const ready=independentDispatch===undefined&&predicates.semantic_outcome!=="FAIL"&&predicates.policy_checks?.budget.observed_rpc_dispatches!=null&&predicates.policy_checks.budget.approval_payload_aligned===true&&positiveFiniteApproval(checkpoint.journal.approval)&&(mode==="CANONICAL"?resultEvidenceReady(start.result_policy,resultPins,predicates.result_checks):diagnosticEvidenceAllowed(start.result_policy,resultPins,predicates.result_checks))&&proofs.length===2&&assessment.checkpoint_state==="CURRENT"&&assessment.checks.length===2&&
  assessment.checks.every(c=>c.status==="SATISFIED"&&c.coverage_status==="OBSERVED_PAIR_MATCH");
 return {status:ready?(mode==="DIAGNOSTIC"?"OFFLINE_LIVE_DIAGNOSTIC_READY":"OFFLINE_LIVE_EVIDENCE_READY"):"EVIDENCE_INCOMPLETE",
  evaluation_mode:mode,canonical_result_ready:ready&&mode==="CANONICAL",authority:"UNVERIFIED",verdict:"UNKNOWN",
  evaluation,records,assessment,checkpointId:snapshot.id,
  predicate_assessment:predicates,...(negative?{independent_dispatch_assessment:negative}:{})};
}
