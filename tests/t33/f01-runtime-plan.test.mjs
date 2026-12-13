import test from "node:test";
import assert from "node:assert/strict";
import {issueIntegratedFixture} from "../../scripts/t33/integrated-fixture-plan.mjs";
import {prepareAdmittedFixture} from "../../packages/broker/collector/admitted-fixture.mjs";
test("F01b fixed scenario plans have separate admitted START identities and exact pinned replies",async()=>{
 const names=["f01-pending","f01-late","f01-timeout"],starts=[];
 for(const n of names){
  const issued=issueIntegratedFixture(n),r=await prepareAdmittedFixture(issued);
  assert.equal(r.code,undefined);assert.equal(r.registration.identity.run_id,n);
  assert.equal(r.registration.identity.start_digest,issued.approved.binding.start_digest);
  assert.equal(r.registration.approval.steps.length,2);
  assert.equal(r.reply(1).status,200);starts.push(r.registration.identity.start_digest);
 }
 assert.equal(new Set(starts).size,3);
 assert.throws(()=>issueIntegratedFixture("arbitrary"),/INVALID_SCENARIO/);
});
