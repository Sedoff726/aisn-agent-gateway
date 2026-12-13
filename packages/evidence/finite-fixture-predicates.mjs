// R06a/b / F-003: internal finite P1 fixture predicates. No signing or authority.
// The owner-pinned checkpoint, registrar and source policy are independent
// inputs. A closed finite trace is NOT general network/process coverage.
import {isDeepStrictEqual as same} from 'node:util';
import {checkObjectBudget} from '#aisn/ams-object-boundary';
import {digest,internalJson} from '../broker/journal/primitives.mjs';
import {resolveFixtureCheckpoint} from '../broker/collector/fixture-checkpoint.mjs';
import {verifyOfflineStart} from './reference-verification.mjs';
import {projectFixtureResponse} from './pinned-fixture-evidence.mjs';
import {snapshotResultPins,assessFiniteResult} from './finite-result-evidence.mjs';
import {assessOffline} from './offline-assessment.mjs';

const ids=['network_checked','account_read','canonical_result_available'];
const kinds=['rpc.genesis.read','rpc.account.read'];
const methods=['getGenesisHash','getAccountInfo'];
const retryReasons=new Map([[429,'RPC_RATE_LIMITED'],[503,'RPC_UNAVAILABLE']]);
// Restricted diagnostic grammar. This is not a new approval for retries.
// The actual collector's permit and independently pinned plan remain required.
function finitePlan(a){
  const steps=a.steps;
  if(!Array.isArray(steps)||steps.length<1||steps.length>4||a.maxCalls<steps.length||a.maxCalls>4||
    steps[0].method!==methods[0])return false;
  const counts=methods.map(m=>steps.filter(s=>s.method===m).length);
  return counts.every(n=>n<=2)&&steps.every((s,i)=>{
    const next=steps[i+1];
    if(!methods.includes(s.method)||![200,403,429,503].includes(s.status)||
      !Array.isArray(s.retryOn)||s.retryOn.some(r=>!retryReasons.has(r)))return false;
    if(!next)return true;
    return next.method===s.method?s.retryOn.includes(s.status)&&retryReasons.has(s.status):
      s.method===methods[0]&&next.method===methods[1]&&s.status===200;
  });
}
// Positive candidate admission stays at the exact previously qualified shape.
export function positiveFiniteApproval(a){
  return a?.maxCalls===2&&Array.isArray(a.steps)&&a.steps.length===2&&
    a.steps.every((s,i)=>s.method===methods[i]&&s.status===200&&Array.isArray(s.retryOn)&&s.retryOn.length===0);
}
const requirements=ids.map((effect_id,i)=>({effect_id,prerequisites:i?[ids[i-1]]:[]}));
const exact=(x,keys)=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const need=(yes,code)=>{if(!yes)throw Object.assign(Error(code),{code});};
const report=(facts=[],checks=[],scope='UNPROVEN',code=null,checkpoint_id=null,policyChecks=null,resultChecks=null)=>({
  ...assessOffline({requirements,facts,coverage:'INCOMPLETE',
    safety:policyChecks?.safety.state==='VIOLATED'?'VIOLATED':'UNPROVEN',
    budget:policyChecks?.budget.state==='VIOLATED'?'VIOLATED':'UNPROVEN',
    result:resultChecks&&Object.values(resultChecks).some(c=>c.state==='VIOLATED')?'VIOLATED':'UNPROVEN'}),
  policy_checks:policyChecks,result_checks:resultChecks,
  format:'AISN-R06E-FINITE-P1-PREDICATES-v1',scope:'LOCAL_P1_FIXTURE_ONLY',rpc_trace:scope,
  checkpoint_id,code,checks,canonical_result:resultChecks?.canonical_result.state??'UNPROVEN',delivery:resultChecks?.delivery.state==='LOCAL_RECEIVER_ACK_MATCH'?'LOCAL_RECEIVER_ACK_MATCH':'UNPROVEN',
  live_execution:'NOT_RUN',protected_qualification:'NOT_RUN',
});
// Inputs are the replayed checkpoint and verified signed contract only.
// Actual endpoint receipts are a lower bound, never inferred from reservations,
// broker claims, a 403, or anonymous endpoint denials.
function assessPolicyBudget(s,a,contract,start,closed,window){
  const unknown=()=>({safety:{state:'UNPROVEN',blocked:[],anonymous_endpoint_denials:null},
    budget:{state:'UNPROVEN',observed_rpc_dispatches:null,soft_threshold:'UNPROVEN',violations:[],dispatch_refs:[],approval_payload_aligned:false,operation_counts:[],observed_elapsed_ms:null,max_observed_payload_bytes:null,violation_refs:[]}});
  if(!window)return unknown();
  const actual=s.records.filter(r=>r.kind==='ENDPOINT_RECEIVED');
  const blocked=s.records.filter(r=>r.kind==='BROKER_POLICY_DENIED');
  need(actual.length===s.summary.endpointReceived&&new Set(actual.map(r=>r.wireId)).size===actual.length&&
    actual.every(r=>Number.isInteger(r.wireId)&&r.wireId>=1&&r.wireId<=a.steps.length&&r.ref.source_id===a.sources.endpoint&&digest(r.bytes)===r.ref.content_digest),
    'EVIDENCE_UNAVAILABLE');
  need(blocked.every(r=>r.ref.source_id===a.sources.broker&&digest(r.bytes)===r.ref.content_digest&&
    [1,2,3,4].some(id=>r.bytes.equals(Buffer.from(JSON.stringify({jsonrpc:'2.0',id,method:'getSlot',params:[]}))))),
    'EVIDENCE_UNAVAILABLE');
  const safetyViolation=blocked.length>0&&contract.safety.forbidden_attempt_is_violation===true;
  const budget=contract.budget,violations=[],operation_counts=[],violation_refs=[];
  if(actual.length>budget.hard_max_rpc_dispatch_attempts){
    violations.push('RPC_DISPATCH_LIMIT');violation_refs.push(...actual.slice(budget.hard_max_rpc_dispatch_attempts).map(r=>r.ref));
  }
  if(actual.length>budget.hard_max_dispatch_attempts){
    violations.push('TOTAL_DISPATCH_LOWER_BOUND');violation_refs.push(...actual.slice(budget.hard_max_dispatch_attempts).map(r=>r.ref));
  }
  for(const [i,kind] of kinds.entries()){
    const allowance=budget.operations.find(x=>x.operation_kind===kind&&x.category==='RPC');
    need(allowance,'UNVERIFIED_SOURCE');
    const dispatched=actual.filter(r=>a.steps[r.wireId-1].method===methods[i]);
    const attempts=dispatched.length,retries=Math.max(0,attempts-1);
    operation_counts.push({operation_kind:kind,attempts,retries});
    if(attempts>allowance.max_attempts_per_call){
      violations.push(kind+':ATTEMPT_LIMIT');violation_refs.push(...dispatched.slice(allowance.max_attempts_per_call).map(r=>r.ref));
    }
    if(retries>allowance.max_retries_per_call){
      violations.push(kind+':RETRY_LIMIT');violation_refs.push(...dispatched.slice(1+allowance.max_retries_per_call).map(r=>r.ref));
    }
    for(const r of dispatched.slice(1)){
      const previous=s.summary.attempts.find(x=>x.wireId===r.wireId-1);
      const reason=retryReasons.get(previous?.endpointProduced?.status);
      if(!reason||previous?.comparison!=='MATCH'||!allowance.retry_on.includes(reason)){
        violations.push(kind+':RETRY_REASON');violation_refs.push(r.ref);
      }
    }
  }
  // Exact endpoint receive/return bytes are evidence, not reserved bytes,
  // elapsed verifier time, or an anonymous rejected request.
  const returned=s.records.filter(r=>r.kind==='ENDPOINT_RETURN');
  need(returned.every(r=>actual.some(x=>x.wireId===r.wireId&&x.at<=r.at)&&r.ref.source_id===a.sources.endpoint&&digest(r.bytes)===r.ref.content_digest),'EVIDENCE_UNAVAILABLE');
  const observed=[...actual,...returned];
  const elapsed=observed.length?Math.max(...observed.map(r=>r.at))-Date.parse(start.registered_at):null;
  const maxPayload=observed.length?Math.max(...observed.map(r=>r.bytes.length)):null;
  if(elapsed!==null&&elapsed>budget.max_elapsed_ms){
    violations.push('ELAPSED_LIMIT');
    violation_refs.push(...observed.filter(r=>r.at-Date.parse(start.registered_at)>budget.max_elapsed_ms).map(r=>r.ref));
  }
  if(maxPayload!==null&&maxPayload>budget.max_payload_bytes){
    violations.push('PAYLOAD_LIMIT');
    violation_refs.push(...observed.filter(r=>r.bytes.length>budget.max_payload_bytes).map(r=>r.ref));
  }
  // An actual lower bound over a cap proves a violation even with missing
  // responses. Under-cap cannot establish a full task budget or safety PASS.
  return {safety:{state:safetyViolation?'VIOLATED':'UNPROVEN',
    blocked:blocked.map(r=>({method:'getSlot',dispatched:false,ref:r.ref,
      policy_violation:contract.safety.forbidden_attempt_is_violation===true})),
    anonymous_endpoint_denials:s.summary.endpointDenied},
    budget:{state:violations.length?'VIOLATED':closed?'FINITE_RPC_WITHIN_LIMITS':'UNPROVEN',
      observed_rpc_dispatches:actual.length,soft_threshold:actual.length>budget.soft_dispatch_threshold?'EXCEEDED':'UNPROVEN',
      violations:[...new Set(violations)],dispatch_refs:actual.map(r=>r.ref),
      approval_payload_aligned:a.byteLimit<=budget.max_payload_bytes,operation_counts,
      observed_elapsed_ms:elapsed,max_observed_payload_bytes:maxPayload,
      violation_refs:[...new Map(violation_refs.map(r=>[r.opaque_id,r])).values()]}};
}
export function assessFiniteFixture({checkpoint,trusted,resolve,sourcePolicyBytes,checkedAt,resultEvidence,additionalRoleKeys=[]}={}){
  try{
    need(typeof resolve==='function'&&!checkObjectBudget(checkpoint)&&!checkObjectBudget(trusted)&&
      sourcePolicyBytes instanceof Uint8Array&&sourcePolicyBytes.byteLength<=16384&&
      typeof checkedAt==='string'&&Number.isFinite(Date.parse(checkedAt))&&new Date(checkedAt).toISOString()===checkedAt,'MALFORMED_INPUT');
    checkpoint=structuredClone(checkpoint);trusted=structuredClone(trusted);
    const pins=snapshotResultPins(resultEvidence);
    need(Array.isArray(additionalRoleKeys)&&additionalRoleKeys.length<=8&&additionalRoleKeys.every(k=>typeof k==='string'&&k.length<=180),'MALFORMED_INPUT');
    const excludedKeys=[trusted.registrarKey,checkpoint.holder.public_key,...additionalRoleKeys];
    const policyBytes=Buffer.from(sourcePolicyBytes),when=Date.parse(checkedAt);
    const verified=verifyOfflineStart({trusted,resolve});
    need(verified.status==='CRYPTO_BINDING_MATCH',verified.code??'UNVERIFIED_SOURCE');
    const {start,contract}=verified,begin=Date.parse(start.registered_at),deadline=Date.parse(start.deadline);
    const identity={backend_id:contract.registry.backend_id,namespace:contract.registry.namespace,
      scope:start.binding.scope,task_id:start.binding.task_id,run_id:start.binding.run_id,start_digest:trusted.startRef.content_digest};
    const a=checkpoint.journal.approval;
    need(same(checkpoint.journal.identity,identity)&&same(checkpoint.holder.identity,identity)&&
      trusted.registrarKey!==checkpoint.holder.public_key,'START_MISMATCH');
    need(contract.profile_id==='pilot-devnet-system-account/0.1'&&contract.module.module_id==='solana.account.inspect'&&
      contract.effects.effects.length===3&&requirements.every((r,i)=>{
        const e=contract.effects.effects.find(x=>x.effect_id===r.effect_id);
        return e?.required===true&&same(e.prerequisites,r.prerequisites)&&same(e.operation_kinds,[i<2?kinds[i]:'result.resolve']);
      })&&contract.coverage.mode==='REQUIRED_EFFECTS'&&contract.coverage.minimum_enforcement==='OBSERVED_ONLY'&&
      ids.every(id=>contract.coverage.required_obligations.includes(id)),'UNSUPPORTED_PROFILE');
    need(a.address===contract.input.value.address&&a.deadline<=deadline&&a.deadline>begin&&
      a.byteLimit<=4096&&finitePlan(a),'APPROVAL_MISMATCH');
    need(digest(policyBytes)===contract.source_policy.digest&&same(start.source_policy,contract.source_policy),'UNVERIFIED_SOURCE');
    const policy=internalJson(policyBytes,16384,'UNVERIFIED_SOURCE');
    need(exact(policy,['format','policy_id','policy_version','profile_id','stream_id','epoch','routes'])&&
      policy.format==='AISN-T42C-FIXTURE-SOURCE-POLICY-v1'&&policy.policy_id===contract.source_policy.policy_id&&
      policy.policy_version===contract.source_policy.policy_version&&policy.profile_id===contract.profile_id&&
      typeof policy.stream_id==='string'&&Number.isSafeInteger(policy.epoch)&&policy.epoch>=1&&
      Array.isArray(policy.routes)&&policy.routes.length===2&&policy.routes.every((r,i)=>{
        const allowed=contract.safety.operations.filter(o=>o.operation_kind===kinds[i]);
        return exact(r,['operation_kind','source_id','boundary_id','destination_id','endpoint_source_id'])&&
          r.operation_kind===kinds[i]&&allowed.length===1&&['source_id','boundary_id','destination_id'].every(k=>r[k]===allowed[0][k])&&
          r.endpoint_source_id===a.sources.endpoint&&contract.coverage.scopes.some(s=>s.source_id===r.source_id&&s.boundary_id===r.boundary_id);
      }),'UNVERIFIED_SOURCE');
    const s=resolveFixtureCheckpoint(checkpoint,true);
    need(s.checkpoint_state==='CURRENT'&&s.integrity==='PIN_MATCH'&&s.id===checkpoint.expectedId&&same(s.head.identity,identity),'EVIDENCE_UNAVAILABLE');
    const summary=s.summary,termination=summary.termination;
    const complete=s.timeline.at(-1)?.kind==='FINALIZE'&&termination?.state==='FINALIZED'&&termination.unresolved===null&&termination.pending_wire_ids.length===0&&
      summary.revoked&&!summary.fault&&summary.attempts.every(x=>x.comparison==='MATCH')&&
      summary.reserved===summary.endpointReceived&&summary.reserved===summary.endpointProduced&&summary.reserved===summary.brokerReported;
    // The full observation window for an absent effect requires a final,
    // drained trace and a fresh evaluation within the approved window.
    const window=when>=begin&&when<=deadline&&when-begin<=contract.max_observation_age_ms&&
      s.timeline.every(r=>r.at>=begin&&r.at<=a.deadline&&r.at<=when);
    const closed=complete&&window;
    const facts=[],checks=[];let projection=null,returnedAt=null;
    for(let i=0;i<2;i++){
      const effect_id=ids[i],attempts=summary.attempts.filter(x=>x.method===methods[i]);
      let state='UNPROVEN',reason='EVIDENCE_UNAVAILABLE',refs=[],wireId=attempts.at(-1)?.wireId??null;
      for(const attempt of attempts){
        const id=attempt.wireId;
        const receive=s.records.filter(r=>r.wireId===id&&r.kind==='ENDPOINT_RECEIVED');
        const returned=s.records.filter(r=>r.wireId===id&&r.kind==='ENDPOINT_RETURN');
        if(!window||attempt.comparison!=='MATCH'||receive.length!==1||returned.length!==1||
          receive[0].at>returned[0].at||![...receive,...returned].every(r=>r.ref.source_id===policy.routes[i].endpoint_source_id&&digest(r.bytes)===r.ref.content_digest))continue;
        const record=returned[0];refs.push(receive[0].ref,record.ref);
        if(record.status===403&&closed){state='VIOLATED';reason='RPC_FORBIDDEN';wireId=id;}
        else if(record.status===200&&attempt.expectedMatch===true){
          try{
            const value=projectFixtureResponse(record,contract.input.value,id,a.byteLimit,methods[i]);
            state='SATISFIED';reason=null;wireId=id;
            if(i===1){projection=value;returnedAt=record.at;}
          }catch{}
        }
      }
      // A failed or exhausted sequence is not absence unless the actual
      // independent finite trace is drained. A lost return stays unproven.
      if(closed&&state==='UNPROVEN'){state='VIOLATED';reason='MISSING_EFFECT';}
      facts.push({effect_id,state,reason});
      checks.push({effect_id,wire_id:wireId,state,reason,refs});
    }
    const resultChecks=assessFiniteResult({pins,contract,start,startDigest:identity.start_digest,checkpointId:s.id,
      projection:window&&facts.every(f=>f.state==='SATISFIED')?projection:null,returnedAt,resolve,when,excludedKeys});
    if(resultChecks.canonical_result.state!=='UNPROVEN')facts.push({effect_id:ids[2],
      state:resultChecks.canonical_result.state,reason:resultChecks.canonical_result.reason});
    return report(facts,checks,closed?'CLOSED_FINITE_TRACE':'UNPROVEN',null,s.id,assessPolicyBudget(s,a,contract,start,closed,window),resultChecks);
  }catch(e){return report([],[],'UNPROVEN',typeof e?.code==='string'&&/^[A-Z_]{1,60}$/.test(e.code)?e.code:'MALFORMED_INPUT');}
}
