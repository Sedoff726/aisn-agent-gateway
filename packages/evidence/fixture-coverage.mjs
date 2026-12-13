// T4.2c: narrowly scoped, offline correspondence of a coverage claim to
// a verified P1 endpoint pair. Not an independent coverage authority.
import {isDeepStrictEqual as same} from "node:util";
import {parseRecord} from "#aisn/ams";
import {digest,internalJson} from "../broker/journal/primitives.mjs";

const exact=(x,keys)=>x!==null&&typeof x==="object"&&!Array.isArray(x)&&
 Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const need=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
const operations=["rpc.genesis.read","rpc.account.read"];
const effects=["network_checked","account_read"];

function checkpointRef(snapshot,source){
 return {kind:"RECORD",backend_id:snapshot.head.identity.backend_id,
  namespace:snapshot.head.identity.namespace,source_id:source,opaque_id:snapshot.id,
  content_digest:snapshot.id,media_type:"application/json",
  format_id:"fixture-p1-checkpoint",format_version:"ams/0.1"};
}

// All record/snapshot arguments here originate inside the verified offline
// adapter; this helper does not establish trust in arbitrary caller objects.
export function checkFixtureCoverage({policyBytes,contract,start,receipt,coverageBytes,snapshot,checkpoint,record,received,wireId}){
 need(policyBytes instanceof Uint8Array&&policyBytes.length<=16384,"UNVERIFIED_SOURCE");
 need(digest(policyBytes)===contract.source_policy.digest,"UNVERIFIED_SOURCE");
 const p=internalJson(policyBytes,16384,"UNVERIFIED_SOURCE");
 need(exact(p,["format","policy_id","policy_version","profile_id","stream_id","epoch","routes"])&&
  p.format==="AISN-T42C-FIXTURE-SOURCE-POLICY-v1"&&p.policy_id===contract.source_policy.policy_id&&
  p.policy_version===contract.source_policy.policy_version&&p.profile_id===contract.profile_id&&
  same(contract.source_policy,start.source_policy)&&typeof p.stream_id==="string"&&
  Number.isSafeInteger(p.epoch)&&p.epoch>=1&&Array.isArray(p.routes)&&p.routes.length===2,"UNVERIFIED_SOURCE");
 for(let i=0;i<2;i++){
  const route=p.routes[i],allowed=contract.safety.operations.filter(o=>o.operation_kind===operations[i]);
  need(exact(route,["operation_kind","source_id","boundary_id","destination_id","endpoint_source_id"])&&
   route.operation_kind===operations[i]&&allowed.length===1&&
   ["source_id","boundary_id","destination_id"].every(k=>route[k]===allowed[0][k])&&
   route.endpoint_source_id===checkpoint.journal.approval.sources.endpoint&&
   contract.coverage.scopes.some(s=>s.source_id===route.source_id&&s.boundary_id===route.boundary_id),"UNVERIFIED_SOURCE");
 }
 const route=p.routes[wireId-1],effectId=effects[wireId-1];
 need(route.source_id===receipt.source_id&&route.boundary_id===receipt.boundary_id&&
  [record,received].every(r=>r.ref.source_id===route.endpoint_source_id),"UNVERIFIED_SOURCE");
 need(contract.coverage.mode==="REQUIRED_EFFECTS"&&contract.coverage.minimum_enforcement==="OBSERVED_ONLY"&&
  contract.coverage.required_obligations.includes(effectId),"COVERAGE_GAP");
 need(receipt.coverage_ref.format_id==="coverage"&&receipt.coverage_ref.media_type==="application/json"&&
  receipt.coverage_ref.format_version==="ams/0.1","INVALID_REFERENCE");
 const raw=internalJson(coverageBytes,Math.min(16384,contract.budget.max_payload_bytes),"COVERAGE_GAP");
 const parsed=parseRecord(raw);
 need(parsed.status==="VALID"&&parsed.value.kind==="COVERAGE","COVERAGE_GAP");
 const c=parsed.value,{effect_id,operation_id,attempt_id,...started}=receipt.binding;
 need(effect_id===effectId&&same(c.binding,started),"COVERAGE_GAP");
 need(c.source_id===route.source_id&&same(c.boundaries,[route.boundary_id])&&
  c.stream_id===p.stream_id&&c.epoch===p.epoch,"UNVERIFIED_SOURCE");
 need(c.enforcement==="OBSERVED_ONLY"&&c.health==="AVAILABLE"&&c.checkpoint_state==="CURRENT"&&
  c.losses.length===0&&c.unknown_spans.length===0,"COVERAGE_GAP");
 need(same(c.checkpoint_ref,checkpointRef(snapshot,route.source_id)),"INVALID_REFERENCE");
 // A single observed pair cannot support a claim about any other effect.
 need(same(c.obligations,[{effect_id:effectId,completeness:"COMPLETE"}]),"COVERAGE_GAP");
 need(Date.parse(c.window.started_at)>=Date.parse(start.registered_at)&&
  Date.parse(c.window.ended_at)<=Date.parse(start.deadline)&&
  Date.parse(c.window.started_at)<=received.at&&received.at<=record.at&&
  Date.parse(c.window.ended_at)>=record.at,"UNSAFE_RANGE");
 return "OBSERVED_PAIR_MATCH";
}

export function fixtureObservationInventory(summary){
 // Counts are observations, not proof of actual total dispatches or safety.
 return {reservations:summary.reserved,endpoint_receives:summary.endpointReceived,
  endpoint_returns:summary.endpointProduced,broker_reports:summary.brokerReported,
  endpoint_denials:summary.endpointDenied,
  reservations_without_receive:summary.reserved-summary.endpointReceived,
  receives_without_return:summary.endpointReceived-summary.endpointProduced,
  dispatch_total:"UNPROVEN",scope:"PINNED_FIXTURE_ONLY"};
}
