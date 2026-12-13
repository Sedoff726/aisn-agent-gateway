import assert from "node:assert/strict";
import {test} from "node:test";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {createApprovedModuleRegistry,fixtureBytes} from "#aisn/core";
import {parseProfileValue,validateObservationStart,validateWitnessSequence} from "#aisn/ams";
import {status,ENDPOINT} from "../packages/sponsor/client.mjs";
import {createSponsorStatusAdapter,MODULE_ID,PROFILE_ID} from "../packages/modules/sponsor-status/dist/index.js";
import {createLocalFixtureApproval,fixtureSourceDigest} from "../packages/mdk/local-fixture.mjs";
import {sponsorStatusInput,SPONSOR_STATUS_FIXTURE_PATH,SPONSOR_STATUS_FIXTURE_WALLET,SPONSOR_STATUS_FIXTURE_REQUEST_ID} from "../packages/mdk/sponsor-status-fixture.mjs";
import {key2} from "./fixtures/rpc.mjs";
const read=p=>readFileSync(new URL("../"+p,import.meta.url));
const raw=read(SPONSOR_STATUS_FIXTURE_PATH),pin=fixtureSourceDigest(read("packages/modules/sponsor-status/src/index.ts"));
const sha=b=>createHash("sha256").update(b).digest("hex");
const issued=(bytes=raw,fields={},maxPayloadBytes=4096,runId="sponsor.status.fixture.run")=>createLocalFixtureApproval({
  moduleId:MODULE_ID,moduleDigest:pin,profileId:PROFILE_ID,input:{...sponsorStatusInput(bytes),...fields},maxPayloadBytes,runId});
const registry=(f,bytes=raw,route=f.route)=>createApprovedModuleRegistry([{approvedManifest:f.host.manifest,
  adapter:createSponsorStatusAdapter(f.host.manifest,route,SPONSOR_STATUS_FIXTURE_WALLET,SPONSOR_STATUS_FIXTURE_REQUEST_ID,bytes)}]);
const run=(f,bytes=raw)=>registry(f,bytes).core.run(f.request,f.host);
const mutated=fn=>{const data=JSON.parse(raw);fn(data);return fixtureBytes(data);};
test("M08.4-01 exact legacy status route, report parity, binding and no grant claim",async()=>{
  const f=issued(),r=await run(f);let called=0;
  const old=await status({wallet:f.request.input.wallet,requestId:f.request.input.request_id,fetcher:async(url,init)=>{
    called++;assert.equal(url,ENDPOINT+"/v1/status");assert.equal(init.method,"POST");assert.equal(init.redirect,"error");
    assert.deepEqual(JSON.parse(init.body),{wallet:f.request.input.wallet,requestId:f.request.input.request_id});
    return new Response(raw,{status:200,headers:{"content-type":"application/json"}});
  }});
  assert.equal(called,1);assert.equal(r.status,"UNVERIFIED_RESULT");assert.equal(r.authority,"UNVERIFIED");assert.deepEqual(r.binding,f.host.binding);
  assert.deepEqual(r.value,{...f.request.input,reported_status:old.status,reported_signature:old.signature,reported_slot:old.slot,
    response_echo_binding:"ABSENT",report_scope:"HOST_SELECTED_SYNTHETIC_REPLY",grant_verified:false,finalized_rpc_verified:false,
    action:"VERIFY_ONLY_DO_NOT_RESUBMIT",evidence_mode:"SYNTHETIC_HTTP_FIXTURE",simulated_http_calls:1,external_http_calls:0,external_rpc_calls:0});
  assert.deepEqual(r.observations.map(x=>x.event_kind),["RESERVATION","DISPATCH","RESPONSE"]);
  assert.ok(r.observations.every(x=>x.wire_request_id===undefined&&validateObservationStart(x,f.host.start,f.host.binding.start_digest).length===0));
  assert.deepEqual(validateWitnessSequence(r.observations),[]);
  assert.equal(r.refs[0].content_digest,sha(raw));assert.equal(r.refs[0].content_digest,r.value.fixture_digest);
  assert.equal(r.refs[1].content_digest,sha(fixtureBytes(r.value)));assert.deepEqual(r.observations[2].outcome.result_ref,r.refs[1]);
  assert.equal(r.observations[1].request_ref.content_digest,sha(fixtureBytes(f.request.input)));
  for(const name of ["verdict","receipt"])assert.ok(!Object.hasOwn(r,name));
  for(const fields of [{grant_verified:true},{finalized_rpc_verified:true},{response_echo_binding:"VERIFIED"},{action:"RESUBMIT"},{external_http_calls:1}])
    assert.equal(parseProfileValue(PROFILE_ID,"output",{...r.value,...fields}).status,"INVALID");
});
test("M08.4-02 host scope, digest, route, start and extra fields rejected before dispatch",async()=>{
  const f=issued();
  for(const fields of [{network:"mainnet"},{wallet:"1"},{request_id:"not-an-id"},{request_id:"AB".repeat(32)},
    {endpoint:"https://bad.invalid"},{private_key:"forbidden"},{action:"fund"}]){
    const input={...f.request.input,...fields};assert.equal(parseProfileValue(PROFILE_ID,"input",input).status,"INVALID");
    const r=await registry(f).core.run({...f.request,input},f.host);assert.equal(r.observations.length,0);assert.notEqual(r.status,"UNVERIFIED_RESULT");
  }
  const bytes=mutated(x=>x.slot++);
  const mismatch=await run(f,bytes);assert.equal(mismatch.code,"FIXTURE_MISMATCH");assert.equal(mismatch.observations.length,0);
  for(const fields of [{wallet:key2},{request_id:"cd".repeat(32)}]){
    const wrong=await run(issued(raw,fields));assert.equal(wrong.code,"INPUT_MISMATCH");assert.equal(wrong.observations.length,0);
  }
  const foreign=await registry(f).core.run({...f.request,binding:{...f.request.binding,run_id:"foreign.run"}},f.host);
  assert.equal(foreign.code,"RUN_MISMATCH");assert.equal(foreign.observations.length,0);
  const denied=await registry(f,raw,{...f.route,source_id:"foreign"}).core.run(f.request,f.host);
  assert.equal(denied.code,"FORBIDDEN_OPERATION");assert.equal(denied.observations.length,0);
});
test("M08.4-03 malformed, unsupported and falsely authoritative report rejected",async()=>{
  const variants=[...[
    x=>x.status="submitted",x=>x.status="pending",x=>x.status="unknown",x=>x.status="verified",x=>x.signature="bad",
    x=>x.slot=-1,x=>x.slot=1.5,x=>x.slot=Number.MAX_SAFE_INTEGER+1,x=>delete x.slot,x=>delete x.signature,
    x=>x.wallet=SPONSOR_STATUS_FIXTURE_WALLET,x=>x.requestId=SPONSOR_STATUS_FIXTURE_REQUEST_ID,x=>x.grant_verified=true,
    x=>x.amount=5000000,x=>x.error="unexpected"
  ].map(mutated),fixtureBytes(null),fixtureBytes([]),Buffer.from("{"),Buffer.from([0xff])];
  for(const bytes of variants){
    const r=await run(issued(bytes),bytes);
    assert.equal(r.status,"EXECUTION_ERROR");assert.equal(r.authority,"UNVERIFIED");assert.ok(!Object.hasOwn(r,"value"));
    assert.equal(r.code,"RESULT_MISMATCH");assert.equal(r.observations.at(-1).outcome.type,"LOCAL_FAILURE");
  }
});
test("M08.4-04 immutable fixture, isolated runs, client limit and no external fetch",async()=>{
  const small=issued(raw,{},128);const limited=await run(small);
  assert.equal(limited.code,"SIZE_LIMIT");assert.equal(limited.observations.length,0);
  const oversized=Buffer.concat([raw,Buffer.alloc(4096,32)]);
  const denied=await run(issued(oversized,{},8192),oversized);assert.equal(denied.code,"SIZE_LIMIT");assert.equal(denied.observations.length,0);
  const a=issued(raw,{},4096,"sponsor.a.run"),b=issued(raw,{},4096,"sponsor.b.run");
  const supplied=new Uint8Array(raw),core=registry(a,supplied).core;supplied.fill(0);
  const prior=globalThis.fetch;let external=0;
  try{
    globalThis.fetch=()=>{external++;throw Error("NETWORK_FORBIDDEN");};
    const results=await Promise.all([core.run(a.request,a.host),core.run(b.request,b.host)]);
    assert.ok(results.every(x=>x.status==="UNVERIFIED_RESULT"&&x.value.external_http_calls===0&&x.value.grant_verified===false));
    assert.notEqual(results[0].refs[0].opaque_id,results[1].refs[0].opaque_id);
    assert.equal(external,0);
  }finally{globalThis.fetch=prior;}
});
