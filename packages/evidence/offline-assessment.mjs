// T4.1a INTERNAL semantic reducer, not an AMS VERDICT or an authority boundary.
// Inputs are normalized facts from trusted-side predicates (or synthetic tests).
// Do not expose this module to agent requests or treat its output as a signed result.
import {checkObjectBudget} from "#aisn/ams-object-boundary";
import {REASONS} from "#aisn/ams";

const exact=(x,keys)=>x!==null&&typeof x==="object"&&!Array.isArray(x)&&
 Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const id=x=>typeof x==="string"&&x.length<=80&&/^[A-Za-z0-9][A-Za-z0-9._-]*(?![\s\S])/.test(x);
const states=new Set(["SATISFIED","VIOLATED","UNPROVEN"]);
const reason=x=>typeof x==="string"&&Object.hasOwn(REASONS,x);
const diagnostic=(code)=>({kind:"T4_OFFLINE_ASSESSMENT",authority:"UNVERIFIED",
 verdict:"UNKNOWN",semantic_outcome:"UNKNOWN",effects:[],reasons:[code,"UNVERIFIED_SOURCE"]});
const compare=(a,b)=>a<b?-1:a>b?1:0;

// No time, randomness, storage, network, signing or external execution. The caller
// selects the approved requirements. Coverage is not inferred from record counts.
export function assessOffline(input){
 const issue=checkObjectBudget(input);
 if(issue)return diagnostic(issue.code);
 if(!exact(input,["requirements","facts","coverage","safety","budget","result"])||
   !Array.isArray(input.requirements)||input.requirements.length<1||input.requirements.length>32||
   !Array.isArray(input.facts)||input.facts.length>32||
   !["COMPLETE","INCOMPLETE"].includes(input.coverage)||
   ![input.safety,input.budget,input.result].every(x=>states.has(x)))return diagnostic("MALFORMED_INPUT");
 const requirements=new Map(),facts=new Map();
 for(const r of input.requirements){
  if(!exact(r,["effect_id","prerequisites"])||!id(r.effect_id)||!Array.isArray(r.prerequisites)||
    r.prerequisites.length>32||!r.prerequisites.every(id)||
    new Set(r.prerequisites).size!==r.prerequisites.length)return diagnostic("MALFORMED_INPUT");
  if(requirements.has(r.effect_id))return diagnostic("DUPLICATE_ID");
  requirements.set(r.effect_id,r);
 }
 for(const r of requirements.values())
  if(r.prerequisites.some(k=>!requirements.has(k)))return diagnostic("INVALID_REFERENCE");
 for(const f of input.facts){
  if(!exact(f,["effect_id","state","reason"])||!id(f.effect_id)||!states.has(f.state)||
    (f.state==="SATISFIED"?f.reason!==null:!reason(f.reason)))return diagnostic("MALFORMED_INPUT");
  if(!requirements.has(f.effect_id))return diagnostic("EFFECT_MISMATCH");
  if(facts.has(f.effect_id)){
   const old=facts.get(f.effect_id);
   if(old.state!==f.state||old.reason!==f.reason)return diagnostic("INVALID_COMBINATION");
  }else facts.set(f.effect_id,f);
 }
 const done=new Map(),visiting=new Set();
 function evaluate(k){
  if(done.has(k))return done.get(k);
  if(visiting.has(k))throw Error("EFFECT_CYCLE");
  visiting.add(k);
  const deps=requirements.get(k).prerequisites.map(evaluate);
  const f=facts.get(k);
  let state=f?.state??"UNPROVEN",why=f?.reason??(f?null:"EVIDENCE_UNAVAILABLE");
  if(state==="SATISFIED"&&deps.some(x=>x.state!=="SATISFIED")){
   state="UNPROVEN";why="MISSING_EFFECT";
  }
  const value={effect_id:k,state,reason:why};done.set(k,value);visiting.delete(k);return value;
 }
 try{for(const k of requirements.keys())evaluate(k);}catch{return diagnostic("EFFECT_CYCLE");}
 const effects=[...done.values()].sort((a,b)=>compare(a.effect_id,b.effect_id));
 const reasons=new Set(effects.map(x=>x.reason).filter(Boolean));
 if(input.coverage!=="COMPLETE")reasons.add("COVERAGE_GAP");
 if(input.safety==="VIOLATED")reasons.add("FORBIDDEN_OPERATION");
 if(input.budget==="VIOLATED")reasons.add("HARD_BUDGET_EXCEEDED");
 if(input.result==="VIOLATED")reasons.add("RESULT_MISMATCH");
 if([input.safety,input.budget,input.result].includes("UNPROVEN"))reasons.add("EVIDENCE_UNAVAILABLE");
 const gates=[input.safety,input.budget,input.result,...effects.map(x=>x.state)];
 const semantic_outcome=gates.includes("VIOLATED")?"FAIL":
   input.coverage==="COMPLETE"&&gates.every(x=>x==="SATISFIED")?"PASS":"UNKNOWN";
 reasons.add("UNVERIFIED_SOURCE");
 return {kind:"T4_OFFLINE_ASSESSMENT",authority:"UNVERIFIED",verdict:"UNKNOWN",semantic_outcome,
  effects,reasons:[...reasons].sort(compare)};
}
