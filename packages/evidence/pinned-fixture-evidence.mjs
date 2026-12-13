// T4.2b: offline association of a signed AMS receipt with one exact P1 endpoint
// observation from a verified checkpoint. No public resolver or authority grant.
import {isDeepStrictEqual as same} from "node:util";
import {checkObjectBudget} from "#aisn/ams-object-boundary";
import {portableSchemas} from "#aisn/ams";
import {resolveFixtureCheckpoint} from "../broker/collector/fixture-checkpoint.mjs";
import {internalJson} from "../broker/journal/primitives.mjs";
import {verifyOfflineReferences} from "./reference-verification.mjs";
import {checkFixtureCoverage,fixtureObservationInventory} from "./fixture-coverage.mjs";
import {assessOffline} from "./offline-assessment.mjs";

const requirements=[
 {effect_id:"network_checked",prerequisites:[]},
 {effect_id:"account_read",prerequisites:["network_checked"]},
 {effect_id:"canonical_result_available",prerequisites:["account_read"]},
];
const methods=["getGenesisHash","getAccountInfo"];
const exact=(x,keys)=>x!==null&&typeof x==="object"&&!Array.isArray(x)&&
 Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const locator=r=>[r.backend_id,r.namespace,r.source_id,r.opaque_id];
const fail=(code)=>{throw Object.assign(Error(code),{code});};
const need=(ok,code)=>{if(!ok)fail(code);};
const assessment=(facts=[],checks=[],checkpoint_state="UNKNOWN",checkpoint_id=null,code=null)=>({
 ...assessOffline({requirements,facts,coverage:"INCOMPLETE",safety:"UNPROVEN",budget:"UNPROVEN",result:"UNPROVEN"}),
 checkpoint_state,checkpoint_id,checkpoint_code:code,checks,
});
// Explicit fixture adapter, not interchangeable with native AMS or B6 references.
function mappedRef(record,source){
 return {kind:"RECORD",backend_id:record.ref.backend_id,namespace:record.ref.namespace,
  source_id:source,opaque_id:record.ref.opaque_id,content_digest:record.ref.content_digest,
  media_type:"application/json",format_id:"fixture-rpc-response",format_version:"ams/0.1"};
}
// Pure narrow projection reused by the trusted fixture witness and evaluator.
export function projectFixtureResponse(record,input,wireId,limit,method=methods[wireId-1]){
 need(Number.isInteger(wireId)&&wireId>=1&&wireId<=4&&methods.includes(method),"UNSUPPORTED_PROFILE");
 const b=internalJson(record.bytes,limit,"RESULT_MISMATCH");
 need(exact(b,["jsonrpc","id","result"])&&b.jsonrpc==="2.0"&&b.id===wireId,"RESULT_MISMATCH");
 if(method===methods[0]){
  const v={genesis:b.result};
  need(portableSchemas["solana-genesis-result"].safeParse(v).success,"NETWORK_MISMATCH");
  return v;
 }
 const r=b.result;
 need(exact(r,["context","value"])&&exact(r.context,["slot"])&&
  exact(r.value,["owner","executable","lamports","space"])&&r.value.space===0,"RESULT_MISMATCH");
 need(typeof r.value.lamports==="string"||Number.isSafeInteger(r.value.lamports),"RESULT_MISMATCH");
 const v={...input,context_slot:r.context.slot,lamports:String(r.value.lamports),
  owner:r.value.owner,executable:r.value.executable,account_type:"system_account"};
 need(portableSchemas["solana-inspector-result"].safeParse(v).success,"RESULT_MISMATCH");
 return v;
}
function verifyEffect(checkpoint,snapshot,proof,resolve,policyBytes,includeProjection){
 const {wireId,trusted}=proof, effect_id=requirements[wireId-1].effect_id;
 const a=snapshot.summary.attempts.find(v=>v.wireId===wireId);
 const check={wire_id:wireId,effect_id,status:"UNPROVEN",code:"EVIDENCE_UNAVAILABLE",journal_ref:null};
 try{
  need(a?.method===methods[wireId-1]&&a.comparison==="MATCH"&&a.expectedMatch===true,"EVIDENCE_UNAVAILABLE");
  const rows=snapshot.records.filter(r=>r.wireId===wireId&&r.kind==="ENDPOINT_RETURN");
  const receives=snapshot.records.filter(r=>r.wireId===wireId&&r.kind==="ENDPOINT_RECEIVED");
  need(rows.length===1&&receives.length===1,"EVIDENCE_UNAVAILABLE");
  const record=rows[0],received=receives[0],identity=snapshot.head.identity;
  need(record.ref.source_id===checkpoint.journal.approval.sources.endpoint&&record.status===200,"UNVERIFIED_SOURCE");
  const binding=trusted.expectedBinding;
  need(binding.scope===identity.scope&&binding.task_id===identity.task_id&&binding.run_id===identity.run_id&&
    binding.start_digest===identity.start_digest&&trusted.startRef.content_digest===identity.start_digest,"START_MISMATCH");
  need(binding.effect_id===effect_id&&binding.profile_id==="pilot-devnet-system-account/0.1","EFFECT_MISMATCH");
  const expected=mappedRef(record,trusted.receiptRef.source_id);
  let receiptBytes,contractBytes,startBytes;
  const loaded=[];
  // Only this exact mapped locator may be resolved from the verified snapshot.
  // Never let an external resolver substitute its body at that locator.
  const crypto=verifyOfflineReferences({trusted,resolve:r=>{
   if(same(locator(r),locator(expected)))return same(r,expected)?Buffer.from(record.bytes):undefined;
   const requested=structuredClone(r);
   const body=resolve(r);
   if(!(body instanceof Uint8Array)||body.byteLength>Math.min(262144,checkpoint.journal.approval.byteLimit*64))return undefined;
   const copy=Buffer.from(body);
   if(same(requested,trusted.receiptRef))receiptBytes=copy;
   if(same(requested,trusted.contractRef))contractBytes=copy;
   if(policyBytes!==undefined){
    if(same(requested,trusted.startRef))startBytes=copy;
    loaded.push([requested,copy]);
   }
   return copy;
  }});
  need(crypto.status==="CRYPTO_BINDING_MATCH",crypto.code??"UNVERIFIED_SOURCE");
  const receipt=internalJson(receiptBytes,checkpoint.journal.approval.byteLimit*64,"MALFORMED_INPUT");
  const contract=internalJson(contractBytes,checkpoint.journal.approval.byteLimit*64,"MALFORMED_INPUT");
  need(same(receipt.evidence_ref,expected),"INVALID_REFERENCE");
  need(contract.input.value.address===checkpoint.journal.approval.address,"INPUT_MISMATCH");
  need(Date.parse(receipt.observation.started_at)<=received.at&&
   Date.parse(receipt.observation.ended_at)>=record.at&&received.at<=record.at,"UNSAFE_RANGE");
  // The actual bytes, not a witness's signed projection, determine semantics.
  const value=projectFixtureResponse(record,contract.input.value,wireId,checkpoint.journal.approval.byteLimit);
  need(same(value,receipt.result.value),"RESULT_MISMATCH");
  const coverage_status=policyBytes===undefined?undefined:checkFixtureCoverage({policyBytes,contract,
   start:internalJson(startBytes,checkpoint.journal.approval.byteLimit*64,"MALFORMED_INPUT"),receipt,
   coverageBytes:loaded.find(([r])=>same(r,receipt.coverage_ref))?.[1],snapshot,checkpoint,record,received,wireId});
  return {...check,status:"SATISFIED",code:null,journal_ref:record.ref,ams_ref:expected,
   ...(coverage_status?{coverage_status}:{}),
   ...(includeProjection?{projection:structuredClone(value),observed_at_ms:record.at}:{})};
 }catch(e){return {...check,code:typeof e?.code==="string"&&/^[A-Z_]{1,60}$/.test(e.code)?e.code:"MALFORMED_INPUT"};}
}
// T4.2b remains a compatibility-only effect association, never authority.
export function assessPinnedFixture(input={}){return assessInternal(input);}
export function assessPinnedFixtureCoverage(input={},sourcePolicyBytes){
 if(!(sourcePolicyBytes instanceof Uint8Array)||sourcePolicyBytes.byteLength>16384)
  return assessment([],[],"UNKNOWN",null,"UNVERIFIED_SOURCE");
 return assessInternal(input,Buffer.from(sourcePolicyBytes));
}
// Explicit internal-only projection opt-in; standard diagnostic output unchanged.
export function assessPinnedFixtureEvaluation(input={},sourcePolicyBytes){
 if(!(sourcePolicyBytes instanceof Uint8Array)||sourcePolicyBytes.byteLength>16384)
  return assessment([],[],"UNKNOWN",null,"UNVERIFIED_SOURCE");
 return assessInternal(input,Buffer.from(sourcePolicyBytes),true);
}
function assessInternal({checkpoint,proofs,resolve}={},policyBytes,includeProjection=false){
 try{
  need(typeof resolve==="function"&&!checkObjectBudget(checkpoint)&&!checkObjectBudget(proofs)&&
    Array.isArray(proofs)&&proofs.length<=2,"MALFORMED_INPUT");
  checkpoint=structuredClone(checkpoint);proofs=structuredClone(proofs);
  need(proofs.every(p=>exact(p,["wireId","trusted"])&&[1,2].includes(p.wireId))&&
   new Set(proofs.map(p=>p.wireId)).size===proofs.length,"MALFORMED_INPUT");
  if(proofs.length===2){
   const a=proofs[0].trusted,b=proofs[1].trusted;
   need(["manifestRef","contractRef","startRef","startEnvelopeRef","registrarKey","witnessKey"].every(k=>same(a[k],b[k]))&&
    a.expectedBinding.attempt_id!==b.expectedBinding.attempt_id&&a.expectedBinding.operation_id!==b.expectedBinding.operation_id,"ATTEMPT_MISMATCH");
  }
  const steps=checkpoint.journal.approval.steps;
  need(checkpoint.journal.approval.byteLimit<=4096&&steps.length===2&&steps.every((s,i)=>s.method===methods[i]&&s.status===200&&s.retryOn.length===0),"UNSUPPORTED_PROFILE");
  const snapshot=resolveFixtureCheckpoint(checkpoint,true);
  if(snapshot.checkpoint_state!=="CURRENT"||snapshot.integrity!=="PIN_MATCH")
   return assessment([],[],snapshot.checkpoint_state,null,snapshot.code??"EVIDENCE_UNAVAILABLE");
  const checks=proofs.sort((a,b)=>a.wireId-b.wireId).map(p=>verifyEffect(checkpoint,snapshot,p,resolve,policyBytes,includeProjection));
  const facts=checks.filter(c=>c.status==="SATISFIED").map(c=>({effect_id:c.effect_id,state:"SATISFIED",reason:null}));
  return {...assessment(facts,checks,"CURRENT",snapshot.id),
   ...(policyBytes===undefined?{}:{observation_inventory:fixtureObservationInventory(snapshot.summary)})};
 }catch(e){return assessment([],[],"UNKNOWN",null,typeof e?.code==="string"&&/^[A-Z_]{1,60}$/.test(e.code)?e.code:"MALFORMED_INPUT");}
}
