import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { Gateway, DEVNET } from "#aisn/sdk";
import { createApprovedModuleRegistry, fixtureBytes } from "#aisn/core";
import { parseProfileValue, validateObservationStart, validateWitnessSequence } from "#aisn/ams";
import { createSelfTestFixtureAdapter, MODULE_ID, PROFILE_ID } from "../packages/modules/verify-self-test/dist/index.js";
import { createLocalFixtureApproval, fixtureSourceDigest } from "../packages/mdk/local-fixture.mjs";
import { selfTestFixtureInput, SELF_TEST_FIXTURE_PATH } from "../packages/mdk/self-test-fixture.mjs";
import { key, key2, mock } from "./fixtures/rpc.mjs";
const read=p=>readFileSync(new URL("../"+p,import.meta.url));
const raw=read(SELF_TEST_FIXTURE_PATH);
const pin=fixtureSourceDigest(read("packages/modules/verify-self-test/src/index.ts"));
const sha=b=>createHash("sha256").update(b).digest("hex");
function issued(bytes=raw,fields={},maxPayloadBytes=4096,runId="self-test.fixture.run"){
  return createLocalFixtureApproval({moduleId:MODULE_ID,moduleDigest:pin,profileId:PROFILE_ID,
    input:{...selfTestFixtureInput(bytes),...fields},maxPayloadBytes,runId});
}
const registry=(f,bytes=raw,route=f.route)=>createApprovedModuleRegistry([{approvedManifest:f.host.manifest,
  adapter:createSelfTestFixtureAdapter(f.host.manifest,route,bytes)}]);
const run=(f,bytes=raw)=>registry(f,bytes).core.run(f.request,f.host);
const mutated=fn=>{const data=JSON.parse(raw);fn(data);return fixtureBytes(data);};
test("M08.2-01 canonical legacy fixture parity, exact input/fixture/result links, zero external RPC",async()=>{
  const f=issued(),r=await run(f);
  assert.equal(r.status,"UNVERIFIED_RESULT");assert.equal(r.authority,"UNVERIFIED");assert.deepEqual(r.binding,f.host.binding);
  const m=mock({getTransaction:JSON.parse(raw).result});
  const old=await new Gateway({programId:key2,fetcher:m.fetcher}).run("verify_self_test",{schema_version:1,network:DEVNET,
    signature:f.request.input.signature,expected_signer:f.request.input.expected_signer,expected_challenge:f.request.input.expected_challenge});
  assert.equal(old.status,"ok");
  assert.deepEqual(r.value,{...f.request.input,program_id:old.result.program_id,slot:old.result.slot,fee_lamports:old.result.fee_lamports,
    fixture_match:true,evidence_mode:"SYNTHETIC_RPC_FIXTURE",fixture_commitment:"finalized",agent_identity_verified:false,
    simulated_rpc_calls:2,external_rpc_calls:0});
  assert.deepEqual(r.observations.map(x=>x.event_kind),["RESERVATION","DISPATCH","RESPONSE"]);
  assert.ok(r.observations.every(x=>x.wire_request_id===undefined&&validateObservationStart(x,f.host.start,f.host.binding.start_digest).length===0));
  assert.deepEqual(validateWitnessSequence(r.observations),[]);
  assert.equal(r.refs[0].content_digest,sha(raw));assert.equal(r.refs[0].content_digest,r.value.fixture_digest);
  assert.equal(r.refs[1].content_digest,sha(fixtureBytes(r.value)));assert.deepEqual(r.observations[2].outcome.result_ref,r.refs[1]);
  assert.equal(r.observations[1].request_ref.content_digest,sha(fixtureBytes(f.request.input)));
  for(const name of ["verdict","receipt"])assert.ok(!Object.hasOwn(r,name));
});
test("M08.2-02 required exact input, digest and foreign binding fail closed before dispatch",async()=>{
  const f=issued();
  for(const input of [{...f.request.input,network:"mainnet"},{...f.request.input,endpoint:"https://bad.invalid"},
    {...f.request.input,expected_signer:"1"},{...f.request.input,signature:key},{...f.request.input,expected_challenge:"x"}]){
    assert.equal(parseProfileValue(PROFILE_ID,"input",input).status,"INVALID");
    const r=await registry(f).core.run({...f.request,input},f.host);assert.equal(r.observations.length,0);assert.notEqual(r.status,"UNVERIFIED_RESULT");
  }
  const changed=mutated(x=>x.result.slot++);
  const mismatch=await run(f,changed);assert.equal(mismatch.code,"FIXTURE_MISMATCH");assert.equal(mismatch.observations.length,0);
  const foreign=await registry(f).core.run({...f.request,binding:{...f.request.binding,run_id:"foreign.run"}},f.host);
  assert.equal(foreign.code,"RUN_MISMATCH");assert.equal(foreign.observations.length,0);
  const denied=await registry(f,raw,{...f.route,source_id:"foreign"}).core.run(f.request,f.host);
  assert.equal(denied.code,"FORBIDDEN_OPERATION");assert.equal(denied.observations.length,0);
});
test("M08.2-03 legacy proof rejection: spoof, malformed, missing, wrong signer/challenge",async()=>{
  for(const fn of [x=>x.result.meta.logMessages[1]+=" fake",x=>x.result.meta.postBalances[1]++,
    x=>x.result.transaction.message.accountKeys[0].signer=false,x=>x.result.transaction.signatures[0]=key,
    x=>x.result.version=0,x=>x.id=7,x=>x.result=null]){
    const bytes=mutated(fn);const r=await run(issued(bytes),bytes);
    assert.equal(r.status,"EXECUTION_ERROR");assert.equal(r.authority,"UNVERIFIED");assert.ok(!Object.hasOwn(r,"value"));
    assert.equal(r.observations.at(-1).outcome.type,"LOCAL_FAILURE");
  }
  for(const fields of [{expected_challenge:"cd".repeat(16)},{expected_signer:key2}]){
    const r=await run(issued(raw,fields));assert.equal(r.code,"RESULT_MISMATCH");assert.equal(r.legacy.code,"SELF_TEST_NOT_VERIFIED");
  }
});
test("M08.2-04 payload ceiling, immutable selected bytes and parallel distinct approved runs",async()=>{
  const small=issued(raw,{},512);const limited=await run(small);
  assert.equal(limited.code,"SIZE_LIMIT");assert.equal(limited.observations.length,0);
  const a=issued(raw,{},4096,"self-test.a.run"),b=issued(raw,{},4096,"self-test.b.run");
  const supplied=new Uint8Array(raw),core=registry(a,supplied).core;supplied.fill(0);
  const results=await Promise.all([core.run(a.request,a.host),core.run(b.request,b.host)]);
  assert.ok(results.every(x=>x.status==="UNVERIFIED_RESULT"&&x.value.external_rpc_calls===0));
  assert.notEqual(results[0].refs[0].opaque_id,results[1].refs[0].opaque_id);
});
