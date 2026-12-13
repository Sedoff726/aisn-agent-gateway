import test from "node:test";
import assert from "node:assert/strict";
import {assessOffline} from "../../packages/evidence/offline-assessment.mjs";
import {solanaFixture,neutralFixture} from "../ams/fixtures.mjs";
const from=fixture=>fixture.contract.effects.effects.map(({effect_id,prerequisites,required})=>{
 assert.equal(required,true);return {effect_id,prerequisites};
});
function scenario(fixture=solanaFixture()){
 const requirements=from(fixture);
 return {requirements,facts:requirements.map(({effect_id})=>({effect_id,state:"SATISFIED",reason:null})),
  coverage:"COMPLETE",safety:"SATISFIED",budget:"SATISFIED",result:"SATISFIED"};
}
const candidate=(x,outcome)=>{
 const r=assessOffline(x);assert.equal(r.semantic_outcome,outcome);
 assert.equal(r.authority,"UNVERIFIED");assert.equal(r.verdict,"UNKNOWN");return r;
};
test("synthetic complete semantics only; Solana and neutral use same reducer",()=>{
 candidate(scenario(),"PASS");candidate(scenario(neutralFixture()),"PASS");
});
test("absence never promoted to violated by aggregate coverage alone",()=>{
 const x=scenario();x.facts.pop();candidate(x,"UNKNOWN");
 x.facts.push({effect_id:"canonical_result_available",state:"VIOLATED",reason:"MISSING_EFFECT"});
 candidate(x,"FAIL");
});
test("independently proven violation dominates unrelated incomplete coverage",()=>{
 const x=scenario();x.coverage="INCOMPLETE";x.safety="VIOLATED";x.facts=[];
 assert.ok(candidate(x,"FAIL").reasons.includes("FORBIDDEN_OPERATION"));
});
test("coverage, hard budget and result policy are separate gates",()=>{
 for(const key of ["budget","safety","result"]){
  const x=scenario();x[key]="UNPROVEN";candidate(x,"UNKNOWN");
  x[key]="VIOLATED";candidate(x,"FAIL");
 }
 const x=scenario();x.coverage="INCOMPLETE";candidate(x,"UNKNOWN");
});
test("missing prerequisite prevents dependent satisfaction",()=>{
 const x=scenario();x.facts=x.facts.filter(f=>f.effect_id!=="network_checked");
 const r=candidate(x,"UNKNOWN");
 assert.ok(r.effects.every(e=>e.state==="UNPROVEN"));
});
test("exact duplicate is idempotent and permutation stable",()=>{
 const x=scenario();const r=candidate(x,"PASS");
 x.facts.push({...x.facts[0]});x.facts.reverse();x.requirements.reverse();
 assert.deepEqual(candidate(x,"PASS"),r);
});
test("contradictory or foreign normalized facts cannot yield PASS",()=>{
 const x=scenario();x.facts.push({...x.facts[0],state:"VIOLATED",reason:"RESULT_MISMATCH"});
 assert.ok(candidate(x,"UNKNOWN").reasons.includes("INVALID_COMBINATION"));
 x.facts.pop();x.facts.push({effect_id:"foreign",state:"SATISFIED",reason:null});
 assert.ok(candidate(x,"UNKNOWN").reasons.includes("EFFECT_MISMATCH"));
});
test("cyclic and missing prerequisite graphs rejected",()=>{
 const x=scenario();x.requirements[0].prerequisites.push(x.requirements.at(-1).effect_id);
 assert.ok(candidate(x,"UNKNOWN").reasons.includes("EFFECT_CYCLE"));
 x.requirements[0].prerequisites=["missing"];
 assert.ok(candidate(x,"UNKNOWN").reasons.includes("INVALID_REFERENCE"));
});
test("strict bounded input; unsupported fields, getters, deep/oversized input",()=>{
 const x=scenario();assert.ok(candidate({...x,authority:"VERIFIED"},"UNKNOWN").reasons.includes("MALFORMED_INPUT"));
 let called=false;Object.defineProperty(x,"facts",{get(){called=true;return [];},enumerable:true});
 candidate(x,"UNKNOWN");assert.equal(called,false);
 candidate({...scenario(),facts:Array(65).fill(null)},"UNKNOWN");
 const y=scenario();y.facts[0].reason="FAKE_REASON";y.facts[0].state="VIOLATED";candidate(y,"UNKNOWN");
 const z=scenario();z.requirements.push(z.requirements[0]);candidate(z,"UNKNOWN");
});
