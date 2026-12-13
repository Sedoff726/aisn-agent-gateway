import test from 'node:test';
import assert from 'node:assert/strict';
import { runM09QualificationHarness,startM09FixtureEndpoint } from '../scripts/t33/m09-qualification-harness.mjs';

test('strict loopback endpoint rejects malformed request and permanently closes the sequence',async t=>{
  const e=await startM09FixtureEndpoint();t.after(()=>e.close());
  const url='http://127.0.0.1:'+e.port+'/rpc';
  assert.equal((await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status,400);
  const good=JSON.stringify({jsonrpc:'2.0',id:1,method:'getGenesisHash',params:[]});
  assert.equal((await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:good})).status,400);
  assert.deepEqual(e.observe(),{attempts:2,accepted:0,denied:2,exchanges:[]});
});
for(const scenario of ['normal','wrong-genesis','wrong-owner','duplicate-json']){
  test('fixed qualification harness '+scenario,async()=>{
    const r=await runM09QualificationHarness(scenario);
    assert.equal(r.authority,'UNVERIFIED');assert.equal(r.runtime_admission,'DENIED');
    assert.equal(r.protected_qualification,'NOT_RUN');assert.equal(r.endpoint_capture,'EXACT_BYTE_MATCH');
    assert.equal(r.observed.accepted,scenario==='wrong-genesis'?1:2);
    assert.equal(r.observed.denied,0);
    if(scenario==='normal'){
      assert.equal(r.status,'STAGING_HARNESS_PASS');assert.equal(r.review.offline_staging,'PIN_MATCH');
      assert.equal(r.review.result_scope,'LOCAL_PROJECTION_ONLY');assert.equal(r.review.canonical_result,'UNPROVEN');
      assert.equal(r.review.semantic_outcome,'UNKNOWN');assert.match(r.review.assessment_sha256,/^[a-f0-9]{64}$/);
      assert.ok(r.review.required_gates.every(g=>g.status==='NOT_RUN'));
    }else{
      assert.equal(r.status,'EXPECTED_DENIAL');assert.equal(r.checkpoint,'ABSENT');assert.equal(r.review,undefined);assert.equal(r.semantic_outcome,scenario==='duplicate-json'?'UNKNOWN':'FAIL');
    }
  });
}
