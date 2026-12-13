// Offline, narrow B6 adapter. Trusted operator supplies the independently expected
// pin and original journal/holder/signer configuration. No agent-facing endpoint.
import {resolveFixtureCheckpoint} from "../broker/collector/fixture-checkpoint.mjs";
import {assessOffline} from "./offline-assessment.mjs";

const requirements=[
 {effect_id:"network_checked",prerequisites:[]},
 {effect_id:"account_read",prerequisites:["network_checked"]},
 {effect_id:"canonical_result_available",prerequisites:["account_read"]},
];
const methods=["getGenesisHash","getAccountInfo"];
const unknown=(code,checkpoint_state="UNKNOWN")=>({
 ...assessOffline({requirements,facts:[],coverage:"INCOMPLETE",safety:"UNPROVEN",budget:"UNPROVEN",result:"UNPROVEN"}),
 checkpoint_state,checkpoint_id:null,checkpoint_code:code,observations:[],refs:[],
});

// Only the fixed two-step fixture used in B5a. Other profiles and retry plans
// require their own predicate; never silently interpret them as the same task.
export function assessB6Fixture(request){
 const resolved=resolveFixtureCheckpoint(request);
 if(resolved.checkpoint_state!=="CURRENT"||resolved.integrity!=="PIN_MATCH")
  return unknown(resolved.code??"EVIDENCE_UNAVAILABLE",resolved.checkpoint_state);
 const steps=request.journal.approval.steps;
 if(steps.length!==2||steps.some((s,i)=>s.method!==methods[i]||s.status!==200||s.retryOn.length!==0))
  return unknown("UNSUPPORTED_PROFILE");
 const facts=[],observations=[];
 for(const a of resolved.summary.attempts){
  const i=a.wireId-1;
  if(i<0||i>1||a.method!==methods[i])return unknown("OPERATION_MISMATCH");
  // The replay already checked exact request and response bytes, source sequence,
  // permit, independent history and pinned result. A conflicting broker assertion
  // is kept separately; no inference of physical coverage or external RPC truth.
  const state=a.comparison==="MATCH"&&a.expectedMatch===true?"SATISFIED":
    a.endpointProduced&&a.expectedMatch===false?"VIOLATED":"UNPROVEN";
  const reason=state==="SATISFIED"?null:state==="VIOLATED"?"RESULT_MISMATCH":"EVIDENCE_UNAVAILABLE";
  facts.push({effect_id:requirements[i].effect_id,state,reason});
  observations.push({wire_id:a.wireId,method:a.method,comparison:a.comparison,expected_match:a.expectedMatch});
 }
 // B6 has neither independent result.resolve nor full protected authority/coverage.
 // Never infer completion from an authenticated fixture checkpoint.
 return {...assessOffline({requirements,facts,coverage:"INCOMPLETE",safety:"UNPROVEN",budget:"UNPROVEN",result:"UNPROVEN"}),
  checkpoint_state:"CURRENT",checkpoint_id:resolved.id,checkpoint_code:null,
  observations,refs:resolved.refs};
}
