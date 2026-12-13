// T4.3b: offline evaluation candidate gate and independent replay.
// Operator-only synthetic fixture API. No signing key, runtime attestation,
// authoritative AMS COMMIT/VERDICT, result delivery, or agent endpoint.
import {isDeepStrictEqual as same} from "node:util";
import {checkObjectBudget} from "#aisn/ams-object-boundary";
import {digest,internalJson,jsonBytes} from "../broker/journal/primitives.mjs";
import {snapshotResultPins,resultEvidenceReady,diagnosticEvidenceAllowed,evaluationMode} from "./finite-result-evidence.mjs";
import {assessFiniteForbiddenDispatch} from "./finite-auxiliary-predicates.mjs";
import {assessFiniteFixture,positiveFiniteApproval} from "./finite-fixture-predicates.mjs";
import {assessPinnedFixtureEvaluation} from "./pinned-fixture-evidence.mjs";
import {resolveOfflineLifecycle,storeOfflineCandidate,offlineCandidateSigningBytes} from "./offline-lifecycle.mjs";

const MAX=24*1024,PART=16*1024;
const REF_KEYS=["manifestRef","contractRef","startRef","startEnvelopeRef","registrarKey"];
const FORMAT="AISN-T43B-OFFLINE-EVALUATION-v2";
const exact=(x,keys)=>x!==null&&typeof x==="object"&&!Array.isArray(x)&&
 Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const need=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
const error=e=>typeof e?.code==="string"&&/^[A-Z_]{1,60}$/.test(e.code)?e.code:"MALFORMED_INPUT";
const unavailable=(code,life=null)=>({authority:"UNVERIFIED",verdict:"UNKNOWN",status:"NOT_RESOLVED",canonical_result_ready:false,
 lifecycle:life?.lifecycle??null,checkpoint_state:life?.checkpoint_state??"UNKNOWN",code,result:null});
const canonical=x=>Array.isArray(x)?x.map(canonical):x!==null&&typeof x==="object"?
 Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x;
function stableBytes(value){
 need(!checkObjectBudget(value),"MALFORMED_INPUT");
 return jsonBytes(canonical(value));
}
function b64(x,max=PART){
 need(typeof x==="string"&&x.length<=Math.ceil(max/3)*4,"SIZE_LIMIT");
 const b=Buffer.from(x,"base64");
 need(b.length<=max&&b.toString("base64")===x,"MALFORMED_INPUT");return b;
}
function timestamp(x){
 return typeof x==="string"&&x.length===24&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString()===x;
}
function snapshot(input){
 need(input&&exact(input,["registry","checkpoint","proofs","sourcePolicyBytes","resolve",
  ...(Object.hasOwn(input,"resultEvidence")?["resultEvidence"]:[]),
  ...(Object.hasOwn(input,"evaluationMode")?["evaluationMode"]:[]),
  ...(Object.hasOwn(input,"independentDispatch")?["independentDispatch"]:[])])&&
  (!Object.hasOwn(input,"independentDispatch")||!checkObjectBudget(input.independentDispatch))&&
  typeof input.resolve==="function"&&input.sourcePolicyBytes instanceof Uint8Array&&
  input.sourcePolicyBytes.byteLength<=PART&&
  !checkObjectBudget(input.registry)&&!checkObjectBudget(input.checkpoint)&&!checkObjectBudget(input.proofs),"MALFORMED_INPUT");
 const {registry,checkpoint,proofs}=structuredClone({registry:input.registry,checkpoint:input.checkpoint,proofs:input.proofs});
 need(Array.isArray(proofs)&&proofs.length===2&&proofs.every(p=>exact(p,["wireId","trusted"])),"COVERAGE_GAP");
 proofs.sort((a,b)=>a.wireId-b.wireId);
 need(proofs[0].wireId===1&&proofs[1].wireId===2,"COVERAGE_GAP");
 const mode=evaluationMode(Object.hasOwn(input,"evaluationMode")?input.evaluationMode:undefined),pins=snapshotResultPins(input.resultEvidence);
 need(mode!=="DIAGNOSTIC"||!Object.hasOwn(input,"resultEvidence"),"MALFORMED_INPUT");
 return {registry,checkpoint,proofs,mode,sourcePolicyBytes:Buffer.from(input.sourcePolicyBytes),resolve:input.resolve,
  ...(pins?{resultEvidence:pins}:{}),...(Object.hasOwn(input,"independentDispatch")?{independentDispatch:structuredClone(input.independentDispatch)}:{})};
}
function evaluate(x,start,committedAt){
 const {registry,checkpoint,proofs,resolve,sourcePolicyBytes,resultEvidence,mode}=x;
 const {handle,trusted,candidateKey}=registry;
 need(timestamp(committedAt)&&Date.parse(committedAt)>=Date.parse(start.registered_at),"UNSAFE_RANGE");
 const identity={...handle.registry,scope:handle.scope,task_id:handle.task_id,run_id:handle.run_id,start_digest:handle.start_digest};
 need(same(checkpoint.journal.identity,identity)&&same(checkpoint.holder.identity,identity)&&
  same(checkpoint.journal.registry,handle.registry),"START_MISMATCH");
 need(proofs.every(p=>REF_KEYS.every(k=>same(p.trusted[k],trusted[k]))),"START_MISMATCH");
 need(proofs.every(p=>p.trusted.witnessKey!==candidateKey)&&checkpoint.holder.public_key!==candidateKey&&
  checkpoint.holder.public_key!==trusted.registrarKey&&proofs.every(p=>p.trusted.witnessKey!==checkpoint.holder.public_key),"WRONG_KEY_ROLE");
 // Supplying the independent negative observation cannot request signing,
 // even if its evidence turns out to be invalid or unavailable. Absence of
 // this optional pin remains unproven coverage, never proof of safety.
 if(Object.hasOwn(x,"independentDispatch")){
  need(![candidateKey,...proofs.map(p=>p.trusted.witnessKey)].includes(x.independentDispatch?.observerKey),"WRONG_KEY_ROLE");
  const negative=assessFiniteForbiddenDispatch({checkpoint,trusted,resolve,sourcePolicyBytes,checkedAt:committedAt,observationPins:x.independentDispatch});
  need(false,negative.semantic_outcome==="FAIL"?"FORBIDDEN_OPERATION":"EVIDENCE_UNAVAILABLE");
 }
 const policyDigest=digest(sourcePolicyBytes);
 need(policyDigest===start.source_policy.digest,"UNVERIFIED_SOURCE");
 const predicates=assessFiniteFixture({checkpoint,trusted,resolve,sourcePolicyBytes,checkedAt:committedAt,resultEvidence,
  additionalRoleKeys:[candidateKey,...new Set(proofs.map(p=>p.trusted.witnessKey))]});
 need(predicates.checkpoint_id===checkpoint.expectedId&&predicates.policy_checks?.budget.observed_rpc_dispatches!==null&&
  predicates.policy_checks?.budget.observed_rpc_dispatches!==undefined,"EVIDENCE_UNAVAILABLE");
 need(predicates.semantic_outcome!=="FAIL",predicates.policy_checks.safety.state==="VIOLATED"?"FORBIDDEN_OPERATION":
  predicates.policy_checks.budget.state==="VIOLATED"?"HARD_BUDGET_EXCEEDED":
  Object.values(predicates.result_checks??{}).some(c=>c.state==="VIOLATED")?"RESULT_MISMATCH":"MISSING_EFFECT");
 // Diagnostics may examine wider retry/byte plans, but positive admission
 // remains the original exact two-step no-retry fixture.
 need(predicates.policy_checks.budget.approval_payload_aligned===true&&positiveFiniteApproval(checkpoint.journal.approval),"APPROVAL_MISMATCH");
 const rc=predicates.result_checks,policy=start.result_policy;
 need(mode==="CANONICAL"?resultEvidenceReady(policy,resultEvidence,rc):diagnosticEvidenceAllowed(policy,resultEvidence,rc),"EVIDENCE_UNAVAILABLE");
 const evaluation=assessPinnedFixtureEvaluation({checkpoint,proofs,resolve},sourcePolicyBytes);
 need(evaluation.checkpoint_state==="CURRENT"&&evaluation.checkpoint_id===checkpoint.expectedId&&
  evaluation.authority==="UNVERIFIED"&&evaluation.verdict==="UNKNOWN"&&evaluation.semantic_outcome==="UNKNOWN","EVIDENCE_UNAVAILABLE");
 need(evaluation.checks.length===2&&evaluation.checks.every(c=>c.status==="SATISFIED"&&
  c.coverage_status==="OBSERVED_PAIR_MATCH"&&Number.isSafeInteger(c.observed_at_ms)&&
  c.observed_at_ms<=Date.parse(committedAt))&&
  ["network_checked","account_read"].every(id=>evaluation.effects.some(e=>e.effect_id===id&&e.state==="SATISFIED"))&&
  evaluation.effects.some(e=>e.effect_id==="canonical_result_available"&&e.state==="UNPROVEN"),"COVERAGE_GAP");
 // Capsule binds logical exact input pins, not local filesystem locations.
 // Verifier pin is the declared START pin, NOT a measurement of this runtime.
 const capsule={format:FORMAT,evaluation_mode:mode,handle,trusted,candidateKey,checkpoint_id:checkpoint.expectedId,
  journal_identity:checkpoint.journal.identity,approval:checkpoint.journal.approval,
  holder_public_key:checkpoint.holder.public_key,proofs,source_policy_digest:policyDigest,
  declared_verifier:start.verifier,assessed_at:committedAt,...(resultEvidence?{result_evidence:resultEvidence}:{})};
 const resultValue=evaluation.checks.find(c=>c.wire_id===2).projection;
 const matched=mode==="CANONICAL";
 const result={kind:matched?"OFFLINE_FINITE_CANONICAL_RESULT":"OFFLINE_FIXTURE_PROJECTION",format:FORMAT,
  content_digest:digest(stableBytes(resultValue)),value:resultValue,...(matched?{result_ref:rc.canonical_result.reference}:{})};
 const effects=evaluation.effects.map(e=>matched&&e.effect_id==="canonical_result_available"?{...e,state:"SATISFIED",reason:null}:e);
 const assessment={...evaluation,effects,predicate_assessment:predicates,offline_evaluation:{format:FORMAT,evaluation_mode:mode,canonical_result_ready:matched,capsule_digest:digest(stableBytes(capsule)),result}};
 const assessmentBytes=stableBytes(assessment);
 need(assessmentBytes.length<=PART,"SIZE_LIMIT");
 const payloadBytes=stableBytes({format:"AISN-T43A-OFFLINE-CANDIDATE-v1",authority:"UNVERIFIED",
  start_ref:trusted.startRef,handle,issuer:start.authorities.verifier,
  assessment_digest:digest(assessmentBytes),committed_at:committedAt});
 return {assessmentBytes,payloadBytes,result,mode,capsule_digest:assessment.offline_evaluation.capsule_digest};
}
function prepare(input,expectedPin,committedAt){
 const x=snapshot(input);
 const life=resolveOfflineLifecycle(x.registry,expectedPin,committedAt,true,x.mode);
 need(life.status==="OFFLINE_PIN_MATCH",life.code??"EVIDENCE_UNAVAILABLE");
 need(life.lifecycle!=="CONFLICT","REGISTRY_CONFLICT");
 return {x,computed:evaluate(x,life.verified_start,committedAt)};
}
// The external synthetic signer receives only the exact frame. The evaluator
// has no signing function or key. Caller must use an ephemeral test key.
export function prepareOfflineEvaluation(input,expectedPin,committedAt){
 try{
  const {computed}=prepare(input,expectedPin,committedAt);
  return {authority:"UNVERIFIED",verdict:"UNKNOWN",status:computed.mode==="DIAGNOSTIC"?"OFFLINE_DIAGNOSTIC_SIGNING_INPUT":"OFFLINE_SIGNING_INPUT",
   evaluation_mode:computed.mode,canonical_result_ready:computed.mode==="CANONICAL",
   capsule_digest:computed.capsule_digest,payload:Buffer.from(computed.payloadBytes),
   assessment:Buffer.from(computed.assessmentBytes),
   signing_bytes:offlineCandidateSigningBytes(computed.payloadBytes)};
 }catch(e){return unavailable(error(e));}
}
// The registry gate independently recomputes; a valid signature over a
// fabricated assessment cannot enter via this path.
export function admitOfflineEvaluation(input,expectedPin,committedAt,packet,checkedAt=committedAt){
 try{
  need(packet instanceof Uint8Array&&packet.byteLength<=MAX,"SIZE_LIMIT");
  const copy=Buffer.from(packet);
  const p=internalJson(copy,MAX,"MALFORMED_INPUT");
  need(exact(p,["payload","signature_hex","assessment"]),"MALFORMED_INPUT");
  // A later read time is allowed only for a retry of an already retained packet,
  // never for a new backdated append. Evaluate at the original signed time.
  need(timestamp(committedAt)&&timestamp(checkedAt)&&Date.parse(checkedAt)>=Date.parse(committedAt),"UNSAFE_RANGE");
  const x=snapshot(input);
  const life=resolveOfflineLifecycle(x.registry,expectedPin,checkedAt,true,x.mode);
  need(life.status==="OFFLINE_PIN_MATCH",life.code??"EVIDENCE_UNAVAILABLE");
  need(life.lifecycle!=="CONFLICT","REGISTRY_CONFLICT");
  const retryOnly=checkedAt!==committedAt;
  if(retryOnly)need(life.lifecycle==="COMMITTED","EVIDENCE_UNAVAILABLE");
  const computed=evaluate(x,life.verified_start,committedAt);
  need(b64(p.payload).equals(computed.payloadBytes)&&b64(p.assessment).equals(computed.assessmentBytes),"RESULT_MISMATCH");
  // The writer rechecks pin and signed packet digest under its fence.
  const stored=storeOfflineCandidate(x.registry,expectedPin,copy,retryOnly);
  const diagnostic=computed.mode==="DIAGNOSTIC";
  const status=diagnostic&&["CANDIDATE_STORED","EXACT_RETRY"].includes(stored.status)?"DIAGNOSTIC_"+stored.status:stored.status;
  return {...stored,status,evaluation_mode:computed.mode,
   canonical_result_ready:!diagnostic&&["CANDIDATE_STORED","EXACT_RETRY"].includes(stored.status)};
 }catch(e){return unavailable(error(e));}
}
// The independently pinned reader resolves the one candidate from a verified
// local snapshot and recomputes from independent P1/AMS pins and exact bytes.
export function resolveOfflineEvaluation(input,expectedPin,checkedAt){
 let life;
 try{
  const x=snapshot(input);
  life=resolveOfflineLifecycle(x.registry,expectedPin,checkedAt,true,x.mode);
  need(life.status==="OFFLINE_PIN_MATCH",life.code??"EVIDENCE_UNAVAILABLE");
  if(life.lifecycle!=="COMMITTED")return unavailable(life.lifecycle==="CONFLICT"?"REGISTRY_CONFLICT":"EVIDENCE_UNAVAILABLE",life);
  const {payload,assessment}=life.candidate;
  const stored=internalJson(payload,PART,"MALFORMED_INPUT");
  const computed=evaluate(x,life.verified_start,stored.committed_at);
  need(payload.equals(computed.payloadBytes)&&assessment.equals(computed.assessmentBytes),"RESULT_MISMATCH");
  return {authority:"UNVERIFIED",verdict:"UNKNOWN",status:computed.mode==="DIAGNOSTIC"?"OFFLINE_DIAGNOSTIC_REPLAY_MATCH":"OFFLINE_REPLAY_MATCH",
   evaluation_mode:computed.mode,canonical_result_ready:computed.mode==="CANONICAL",
   lifecycle:"COMMITTED",checkpoint_state:"PIN_MATCH",code:null,
   capsule_digest:computed.capsule_digest,candidate_digest:life.candidate_digests[0],
   assessment_digest:digest(assessment),result:structuredClone(computed.result)};
 }catch(e){return unavailable(error(e),life);}
}
