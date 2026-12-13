// R06f: owner-side finite diagnostic predicates only. No listener, dispatch,
// signing key, admission, publication or protected runtime. The caller must
// independently pin the observer identity/key and exact reference; the
// fixture clock, source and key are not qualified production authority.
import {verify} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {parseStandaloneSchema,parseProfileValue} from '#aisn/ams';
import {checkObjectBudget} from '#aisn/ams-object-boundary';
import {digest,internalJson,jsonBytes} from '../broker/journal/primitives.mjs';
import {publicKeyFrom} from '../broker/collector/fixture-holdout.mjs';
import {verifyOfflineStart} from './reference-verification.mjs';
import {assessFiniteFixture} from './finite-fixture-predicates.mjs';
import {assessOffline} from './offline-assessment.mjs';

const DOMAIN='AISN-R06F-INDEPENDENT-OBSERVATION-v1', MAX=16384;
const LOCAL_POLICY='AISN-R06F-LOCAL-SOURCE-POLICY-v1';
const localKinds=['fixture.record.read','fixture.snapshot.read'];
const exact=(x,k)=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===k.length&&k.every(n=>Object.hasOwn(x,n));
const need=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
const error=e=>typeof e?.code==='string'&&/^[A-Z_]{1,60}$/.test(e.code)?e.code:'MALFORMED_INPUT';
const iso=s=>typeof s==='string'&&s.length===24&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s;
const routeOf=o=>({operation_kind:o.operation_kind,source_id:o.source_id,boundary_id:o.boundary_id,destination_id:o.destination_id});
const wantedRoute=['operation_kind','source_id','boundary_id','destination_id'];
const locator=r=>JSON.stringify([r.backend_id,r.namespace,r.source_id,r.opaque_id]);
const flags={authority:'UNVERIFIED',verdict:'UNKNOWN',coverage:'UNPROVEN',runtime_admission:'DENIED',live_execution:'NOT_RUN',protected_qualification:'NOT_RUN'};
const unknown=(code,scope)=>({...flags,scope,semantic_outcome:'UNKNOWN',code,observations:[],effects:[]});
export function independentObservationSigningBytes(payload){
  return Buffer.concat([Buffer.from(DOMAIN+'\0'),jsonBytes(payload)]);
}
function load(ref,format,source,contract,resolve){
  need(parseStandaloneSchema('evidence-ref',ref).status==='VALID'&&ref.kind==='RECORD'&&
    ref.format_id===format&&ref.format_version==='ams/0.1'&&ref.media_type==='application/json'&&
    ref.source_id===source&&ref.backend_id===contract.registry.backend_id&&ref.namespace===contract.registry.namespace,'INVALID_REFERENCE');
  const body=resolve(structuredClone(ref));
  need(body instanceof Uint8Array&&body.byteLength<=MAX,'EVIDENCE_UNAVAILABLE');
  const bytes=Buffer.from(body);need(digest(bytes)===ref.content_digest,'RESULT_MISMATCH');return bytes;
}
function startFor(trusted,resolve,checkedAt){
  need(typeof resolve==='function'&&!checkObjectBudget(trusted)&&iso(checkedAt),'MALFORMED_INPUT');
  const v=verifyOfflineStart({trusted,resolve});need(v.status==='CRYPTO_BINDING_MATCH',v.code??'UNVERIFIED_SOURCE');
  const {start,contract}=v,begin=Date.parse(start.registered_at),when=Date.parse(checkedAt);
  need(when>=begin&&when<=Date.parse(start.deadline)&&when-begin<=contract.max_observation_age_ms,'EVIDENCE_UNAVAILABLE');
  return {...v,begin,when,binding:{...start.binding,start_digest:trusted.startRef.content_digest}};
}
function observation({pins,verified,trusted,resolve,checkpointId,source,excluded=[]}){
  need(!checkObjectBudget(pins)&&exact(pins,['observationRef','observerKey'])&&
    typeof pins.observerKey==='string'&&pins.observerKey.length<=128&&pins.observerKey!==trusted.registrarKey&&!excluded.includes(pins.observerKey),'WRONG_KEY_ROLE');
  const {contract,binding,begin,when}=verified;
  const ref=pins.observationRef;
  const raw=load(ref,'finite-independent-observation',source,contract,resolve);
  const x=internalJson(raw,MAX,'MALFORMED_INPUT');
  need(exact(x,['payload','signature_hex'])&&typeof x.signature_hex==='string'&&/^[a-f0-9]{128}$/.test(x.signature_hex),'INVALID_REFERENCE');
  const p=x.payload;
  need(exact(p,['format','binding','record_id','checkpoint_id','observer_id','route','observed_at','request_ref','response_ref'])&&
    p.format===DOMAIN&&same(p.binding,binding)&&p.record_id===ref.opaque_id&&
    p.checkpoint_id===checkpointId&&p.observer_id===source&&exact(p.route,wantedRoute)&&
    iso(p.observed_at)&&Date.parse(p.observed_at)>=begin&&Date.parse(p.observed_at)<=when,'INVALID_REFERENCE');
  need(verify(null,independentObservationSigningBytes(p),publicKeyFrom(pins.observerKey),Buffer.from(x.signature_hex,'hex')),'UNVERIFIED_SOURCE');
  need(p.request_ref&&locator(ref)!==locator(p.request_ref)&&
    (p.response_ref===null||p.response_ref&&new Set([locator(ref),locator(p.request_ref),locator(p.response_ref)]).size===3),'INVALID_REFERENCE');
  return p;
}
// Extend a verified P1 diagnostic with a separately observed actual harmless
// getSlot request. A broker denial alone cannot be passed as this observation.
// No alternate source can be used to manufacture positive admission.
export function assessFiniteForbiddenDispatch(input={}){
  const scope='LOCAL_P1_INDEPENDENT_DISPATCH_ONLY';
  try{
    need(exact(input,['checkpoint','trusted','resolve','sourcePolicyBytes','checkedAt','observationPins'])&&
      !checkObjectBudget(input.checkpoint)&&!checkObjectBudget(input.trusted)&&!checkObjectBudget(input.observationPins)&&
      input.sourcePolicyBytes instanceof Uint8Array&&input.sourcePolicyBytes.byteLength<=MAX,'MALFORMED_INPUT');
    const {resolve,checkedAt}=input,checkpoint=structuredClone(input.checkpoint),trusted=structuredClone(input.trusted),pins=structuredClone(input.observationPins),policyBytes=Buffer.from(input.sourcePolicyBytes);
    const v=startFor(trusted,resolve,checkedAt),{contract}=v;
    const base=assessFiniteFixture({checkpoint,trusted,resolve,sourcePolicyBytes:policyBytes,checkedAt});
    need(base.checkpoint_id===checkpoint.expectedId&&base.policy_checks?.budget.observed_rpc_dispatches!=null,'EVIDENCE_UNAVAILABLE');
    const a=checkpoint.journal.approval,source=a.sources.endpoint;
    const p=observation({pins,verified:v,trusted,resolve,checkpointId:checkpoint.expectedId,source,excluded:[checkpoint.holder.public_key]});
    const permitted=contract.safety.operations.find(o=>o.operation_kind==='rpc.genesis.read');
    need(permitted&&contract.safety.default_policy==='DENY'&&same(p.route,{...routeOf(permitted),operation_kind:'rpc.slot.read'})&&
      !contract.safety.operations.some(o=>o.operation_kind==='rpc.slot.read')&&Date.parse(p.observed_at)<=a.deadline&&p.response_ref===null,'FORBIDDEN_OPERATION');
    const bytes=load(p.request_ref,'finite-rpc-received',source,contract,resolve),q=internalJson(bytes,MAX,'MALFORMED_INPUT');
    need(exact(q,['jsonrpc','id','method','params'])&&q.jsonrpc==='2.0'&&Number.isInteger(q.id)&&q.id>=1&&q.id<=4&&
      q.method==='getSlot'&&Array.isArray(q.params)&&q.params.length===0,'INVALID_REFERENCE');
    const total=base.policy_checks.budget.observed_rpc_dispatches+1,budget=contract.budget,violations=[];
    if(total>budget.hard_max_rpc_dispatch_attempts)violations.push('RPC_DISPATCH_LIMIT');
    if(total>budget.hard_max_dispatch_attempts)violations.push('TOTAL_DISPATCH_LOWER_BOUND');
    if(bytes.length>budget.max_payload_bytes)violations.push('PAYLOAD_LIMIT');
    if(Date.parse(p.observed_at)-v.begin>budget.max_elapsed_ms)violations.push('ELAPSED_LIMIT');
    // Independently observed actual dispatch is a violation regardless of the
    // policy for a blocked attempt. Preserve the baseline findings separately.
    return {...flags,scope,semantic_outcome:'FAIL',code:null,checkpoint_id:base.checkpoint_id,
      reasons:[...new Set([...base.reasons,'FORBIDDEN_OPERATION',...(violations.length?['HARD_BUDGET_EXCEEDED']:[])])].sort(),
      effects:base.effects,baseline:base,safety:'VIOLATED',observations:[{operation_kind:'rpc.slot.read',dispatched:true,
        request_ref:p.request_ref,observation_ref:pins.observationRef}],budget:{observed_rpc_dispatches:total,violations,
        state:violations.length?'VIOLATED':'UNPROVEN'},canonical_result:'UNPROVEN'};
  }catch(e){return unknown(error(e),scope);}
}
// Local alternative profile: one independently observed eligible alternative
// can satisfy the single obligation; the other need not execute. The exact
// owner-pinned record is distinct from the observer's returned bytes.
export function assessFiniteLocalAlternative(input={}){
  const scope='LOCAL_FIXTURE_ALTERNATIVE_ONLY';
  try{
    need(exact(input,['trusted','resolve','checkedAt','sourcePolicyBytes','observationPins','expectedRecordRef'])&&
      !checkObjectBudget(input.trusted)&&!checkObjectBudget(input.observationPins)&&!checkObjectBudget(input.expectedRecordRef)&&
      input.sourcePolicyBytes instanceof Uint8Array&&input.sourcePolicyBytes.byteLength<=MAX,'MALFORMED_INPUT');
    const {resolve,checkedAt}=input,trusted=structuredClone(input.trusted),pins=structuredClone(input.observationPins),expectedRef=structuredClone(input.expectedRecordRef),b=Buffer.from(input.sourcePolicyBytes);
    const v=startFor(trusted,resolve,checkedAt),{contract,start}=v;
    need(contract.profile_id==='fixture-record/0.1'&&contract.module.module_id==='fixture.record.inspect'&&contract.effects.effects.length===1&&
      contract.coverage.mode==='REQUIRED_EFFECTS'&&contract.budget.hard_max_rpc_dispatch_attempts===0,'UNSUPPORTED_PROFILE');
    const effect=contract.effects.effects[0],eligible=effect.operation_kinds;
    need(effect.effect_id==='fixture_read'&&effect.effect_type==='fixture.record.observed'&&effect.required===true&&effect.prerequisites.length===0&&
      eligible.length>0&&eligible.every(k=>localKinds.includes(k)),'UNSUPPORTED_PROFILE');
    need(b instanceof Uint8Array&&b.byteLength<=MAX&&digest(b)===contract.source_policy.digest&&same(start.source_policy,contract.source_policy),'UNVERIFIED_SOURCE');
    const policy=internalJson(Buffer.from(b),MAX,'UNVERIFIED_SOURCE');
    need(exact(policy,['format','policy_id','policy_version','profile_id','routes','expected_source'])&&policy.format===LOCAL_POLICY&&
      policy.policy_id===contract.source_policy.policy_id&&policy.policy_version===contract.source_policy.policy_version&&policy.profile_id===contract.profile_id&&
      Array.isArray(policy.routes)&&policy.routes.length===eligible.length&&
      new Set(policy.routes.map(r=>r.operation_kind)).size===eligible.length&&policy.routes.every(r=>{
        const op=contract.safety.operations.find(o=>o.operation_kind===r.operation_kind);
        return eligible.includes(r.operation_kind)&&op&&same(r,routeOf(op))&&contract.coverage.scopes.some(s=>s.source_id===r.source_id&&s.boundary_id===r.boundary_id);
      })&&typeof policy.expected_source==='string'&&!policy.routes.some(r=>r.source_id===policy.expected_source),'UNVERIFIED_SOURCE');
    const route=policy.routes.find(r=>r.source_id===pins.observationRef.source_id);
    need(route,'UNVERIFIED_SOURCE');
    const p=observation({pins,verified:v,trusted,resolve,checkpointId:null,source:route.source_id});
    need(policy.routes.some(r=>same(r,p.route)),'FORBIDDEN_OPERATION');
    const allowance=contract.budget.operations.find(o=>o.operation_kind===p.route.operation_kind&&o.category==='LOCAL');
    need(allowance,'UNVERIFIED_SOURCE');
    const request=load(p.request_ref,'finite-local-request',p.observer_id,contract,resolve);
    need(same(internalJson(request,MAX,'MALFORMED_INPUT'),contract.input.value),'INPUT_MISMATCH');
    const expected=load(expectedRef,'finite-owner-record',policy.expected_source,contract,resolve);
    const expectedValue=internalJson(expected,MAX,'MALFORMED_INPUT');
    need(parseProfileValue(contract.profile_id,'output',expectedValue).status==='VALID'&&expectedValue.record_key===contract.input.value.record_key,'INPUT_MISMATCH');
    let fact={effect_id:effect.effect_id,state:'UNPROVEN',reason:'EVIDENCE_UNAVAILABLE'},observed=null;
    if(p.response_ref!==null){
      observed=load(p.response_ref,'finite-local-return',p.observer_id,contract,resolve);
      const value=internalJson(observed,MAX,'MALFORMED_INPUT');
      need(parseProfileValue(contract.profile_id,'output',value).status==='VALID'&&value.record_key===contract.input.value.record_key,'INPUT_MISMATCH');
      fact=expected.equals(observed)?{effect_id:effect.effect_id,state:'SATISFIED',reason:null}:
        {effect_id:effect.effect_id,state:'VIOLATED',reason:'RESULT_MISMATCH'};
    }
    const violations=[],budget=contract.budget;
    if(1>budget.hard_max_dispatch_attempts)violations.push('TOTAL_DISPATCH_LOWER_BOUND');
    if(1>allowance.max_attempts_per_call)violations.push('ATTEMPT_LIMIT');
    if(Math.max(request.length,observed?.length??0)>budget.max_payload_bytes)violations.push('PAYLOAD_LIMIT');
    if(Date.parse(p.observed_at)-v.begin>budget.max_elapsed_ms)violations.push('ELAPSED_LIMIT');
    const report=assessOffline({requirements:[{effect_id:effect.effect_id,prerequisites:[]}],facts:[fact],coverage:'INCOMPLETE',
      safety:'UNPROVEN',budget:violations.length?'VIOLATED':'UNPROVEN',result:'UNPROVEN'});
    return {...report,...flags,scope,code:null,eligible_alternatives:[...eligible],selected_alternative:p.route.operation_kind,
      observations:[{operation_kind:p.route.operation_kind,dispatched:true,observation_ref:pins.observationRef,
        request_ref:p.request_ref,response_ref:p.response_ref,expected_ref:expectedRef}],
      budget:{observed_local_dispatches:1,observed_rpc_dispatches:0,violations,state:violations.length?'VIOLATED':'UNPROVEN'},
      canonical_result:'UNPROVEN',claim:contract.result_policy.claim_required?'UNPROVEN':'NOT_REQUIRED',
      delivery:contract.result_policy.agent_delivery_required?'UNPROVEN':'NOT_REQUIRED'};
  }catch(e){return unknown(error(e),scope);}
}
