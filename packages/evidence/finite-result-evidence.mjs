// R06c: finite offline result/claim/receiver evidence. Owner pins references
// independently of the untrusted agent and candidate signer. No network,
// publication, signing key, verifier authority or production delivery.
import {verify} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {parseRecord,parseStandaloneSchema,parseProfileValue} from '#aisn/ams';
import {checkObjectBudget} from '#aisn/ams-object-boundary';
import {digest,internalJson,jsonBytes} from '../broker/journal/primitives.mjs';
import {publicKeyFrom} from '../broker/collector/fixture-holdout.mjs';

const exact=(x,keys)=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const need=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$(?![\s\S])/.test(x);
const timestamp=x=>typeof x==='string'&&x.length===24&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString()===x;
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$(?![\s\S])/.test(x);
const ACK='AISN-R06C-LOCAL-RECEIVER-ACK-v1';
const RESULT='AISN-R06C-FINITE-RESULT-v1';
const fields=['resultRef','claimRef','deliveryRef','agentId','receiverKey'];
const state=(state,reason=null,reference=null)=>({state,reason,reference});
const unresolved=(reason='EVIDENCE_UNAVAILABLE')=>state('UNPROVEN',reason);
export function snapshotResultPins(input){
  if(input===undefined)return null;
  need(!checkObjectBudget(input)&&exact(input,fields)&&
    (input.agentId===null||id(input.agentId))&&
    (input.receiverKey===null||typeof input.receiverKey==='string'&&input.receiverKey.length<=180),'MALFORMED_INPUT');
  const copy=structuredClone(input);
  const refs=[copy.resultRef,copy.claimRef,copy.deliveryRef].filter(r=>r!==null);
  need(refs.every(r=>parseStandaloneSchema('evidence-ref',r).status==='VALID'&&r.kind==='RECORD')&&
    new Set(refs.map(r=>JSON.stringify([r.backend_id,r.namespace,r.source_id,r.opaque_id]))).size===refs.length,'INVALID_REFERENCE');
  return copy;
}
function load(ref,format,source,contract,resolve){
  need(ref?.format_id===format&&ref.media_type==='application/json'&&ref.format_version==='ams/0.1'&&
    ref.source_id===source&&ref.backend_id===contract.registry.backend_id&&ref.namespace===contract.registry.namespace,'INVALID_REFERENCE');
  const body=resolve(structuredClone(ref));
  need(body instanceof Uint8Array&&body.byteLength<=Math.min(16384,contract.budget.max_payload_bytes),'EVIDENCE_UNAVAILABLE');
  const bytes=Buffer.from(body);
  need(digest(bytes)===ref.content_digest,'RESULT_MISMATCH');
  return internalJson(bytes,16384,'MALFORMED_INPUT');
}
function validProjection(p){
  return exact(p,['schema','value','digest'])&&parseStandaloneSchema('schema-ref',p.schema).status==='VALID'&&
    !checkObjectBudget(p.value)&&hash(p.digest)&&digest(jsonBytes(p.value))===p.digest;
}
function matchProjection(p,contract,expected){
  return same(p.schema,contract.output_schema)&&parseProfileValue(contract.profile_id,'output',p.value).status==='VALID'&&same(p.value,expected);
}
export function localReceiptSigningBytes(payload){
  return Buffer.concat([Buffer.from(ACK+'\0'),jsonBytes(payload)]);
}
export function assessFiniteResult({pins,contract,start,startDigest,checkpointId,projection,returnedAt,resolve,when,excludedKeys=[]}){
  const policy=contract.result_policy;
  const checks={canonical_result:unresolved(),claim:policy.claim_required?unresolved():state('NOT_REQUIRED'),
    delivery:policy.agent_delivery_required?unresolved():state('NOT_REQUIRED')};
  if(!pins)return checks;
  if(!projection){
    if(pins.claimRef)checks.claim=unresolved();
    if(pins.deliveryRef)checks.delivery=unresolved();
    return checks;
  }
  const binding={...start.binding,start_digest:startDigest},begin=Date.parse(start.registered_at);
  const within=(t,lower)=>timestamp(t)&&Date.parse(t)>=lower&&Date.parse(t)<=when;
  const error=e=>typeof e?.code==='string'&&/^[A-Z_]{1,60}$/.test(e.code)?e.code:'MALFORMED_INPUT';
  let publishedAt=null;
  if(pins.resultRef)try{
    const route=contract.safety.operations.filter(x=>x.operation_kind==='result.resolve');
    need(route.length===1,'UNVERIFIED_SOURCE');
    const r=load(pins.resultRef,'finite-result',route[0].source_id,contract,resolve);
    need(exact(r,['format','binding','checkpoint_id','published_at','result'])&&r.format===RESULT&&
      same(r.binding,binding)&&r.checkpoint_id===checkpointId&&within(r.published_at,returnedAt)&&validProjection(r.result),'INVALID_REFERENCE');
    checks.canonical_result=matchProjection(r.result,contract,projection)?state('SATISFIED',null,pins.resultRef):
      state('VIOLATED','RESULT_MISMATCH',pins.resultRef);
    if(checks.canonical_result.state==='SATISFIED')publishedAt=Date.parse(r.published_at);
  }catch(e){checks.canonical_result=unresolved(error(e));}
  if(pins.claimRef)try{
    need(id(pins.agentId),'INVALID_REFERENCE');
    const raw=load(pins.claimRef,'claim',pins.agentId,contract,resolve),parsed=parseRecord(raw);
    const effect=contract.effects.effects.find(x=>x.effect_id==='canonical_result_available');
    need(parsed.status==='VALID'&&raw.kind==='CLAIM'&&raw.agent_id===pins.agentId&&
      raw.subject.mode==='BOUND'&&same(raw.subject.binding,binding)&&raw.subject.effect_id===effect.effect_id&&
      raw.for_effect_type===effect.effect_type&&within(raw.claimed_at,begin)&&validProjection(raw.claimed_output),'INVALID_REFERENCE');
    // Narrative and hints remain untrusted data; only the structured output
    // of an exact bound claim is compared to the independent projection.
    checks.claim=matchProjection(raw.claimed_output,contract,projection)?state('SATISFIED',null,pins.claimRef):
      state('VIOLATED','RESULT_MISMATCH',pins.claimRef);
  }catch(e){checks.claim=unresolved(error(e));}
  if(pins.deliveryRef)try{
    need(publishedAt!==null&&id(pins.agentId)&&pins.receiverKey!==null&&!excludedKeys.includes(pins.receiverKey),'WRONG_KEY_ROLE');
    const k=publicKeyFrom(pins.receiverKey),r=load(pins.deliveryRef,'finite-delivery-ack',pins.agentId,contract,resolve);
    need(exact(r,['payload','signature_hex'])&&typeof r.signature_hex==='string'&&/^[a-f0-9]{128}$(?![\s\S])/.test(r.signature_hex),'INVALID_REFERENCE');
    const p=r.payload;
    need(exact(p,['format','binding','checkpoint_id','result_ref','recipient_id','acknowledged_at'])&&p.format===ACK&&
      same(p.binding,binding)&&p.checkpoint_id===checkpointId&&same(p.result_ref,pins.resultRef)&&p.recipient_id===pins.agentId&&
      within(p.acknowledged_at,publishedAt)&&verify(null,localReceiptSigningBytes(p),k,Buffer.from(r.signature_hex,'hex')),'UNVERIFIED_SOURCE');
    checks.delivery=state('LOCAL_RECEIVER_ACK_MATCH',null,pins.deliveryRef);
  }catch(e){checks.delivery=unresolved(error(e));}
  return checks;
}

// A ready canonical candidate requires an independently resolved exact
// result even when the caller supplied no pins at all. Diagnostic projection
// is an explicit, separate path, never a fallback for invalid evidence.
export const EVALUATION_MODES=Object.freeze({CANONICAL:"CANONICAL",DIAGNOSTIC:"DIAGNOSTIC"});
export function evaluationMode(mode=EVALUATION_MODES.CANONICAL){
  need(Object.values(EVALUATION_MODES).includes(mode),"MALFORMED_INPUT");
  return mode;
}
export function resultEvidenceReady(policy,pins,checks){
  return Boolean(checks&&pins?.resultRef&&checks.canonical_result.state==='SATISFIED'&&
    same(checks.canonical_result.reference,pins.resultRef)&&
    (!policy.claim_required||pins.claimRef&&checks.claim.state==='SATISFIED')&&
    (!policy.agent_delivery_required||pins.deliveryRef&&checks.delivery.state==='LOCAL_RECEIVER_ACK_MATCH')&&
    (!pins.claimRef||checks.claim.state==='SATISFIED'&&same(checks.claim.reference,pins.claimRef))&&
    (!pins.deliveryRef||checks.delivery.state==='LOCAL_RECEIVER_ACK_MATCH'&&same(checks.delivery.reference,pins.deliveryRef)));
}
export function diagnosticEvidenceAllowed(policy,pins,checks){
  return Boolean(checks&&!pins&&!policy.claim_required&&!policy.agent_delivery_required&&
    checks.canonical_result.state==='UNPROVEN');
}
