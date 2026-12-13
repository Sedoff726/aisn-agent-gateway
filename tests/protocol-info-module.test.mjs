import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { Gateway, DEVNET } from "#aisn/sdk";
import { createApprovedModuleRegistry, fixtureBytes } from "#aisn/core";
import { parseProfileValue, validateObservationStart, validateWitnessSequence } from "#aisn/ams";
import { createProtocolInfoAdapter, MODULE_ID, PROFILE_ID } from "../packages/modules/protocol-info/dist/index.js";
import { createLocalFixtureApproval, fixtureSourceDigest } from "../packages/mdk/local-fixture.mjs";

const source = readFileSync(new URL("../packages/modules/protocol-info/src/index.ts", import.meta.url));
const issued = (maxPayloadBytes=4096,runId="protocol.test.run") => createLocalFixtureApproval({
  moduleId:MODULE_ID,profileId:PROFILE_ID,moduleDigest:fixtureSourceDigest(source),input:{network:DEVNET},maxPayloadBytes,runId,
});
const registry = (f,route=f.route) => createApprovedModuleRegistry([{approvedManifest:f.host.manifest,
  adapter:createProtocolInfoAdapter(f.host.manifest,route)}]);

test("M08.1-01 real SDK projection, exact binding and response digest, zero RPC", async () => {
  const f=issued(),r=await registry(f).core.run(f.request,f.host);
  const old=await new Gateway({fetcher:()=>{throw Error("NETWORK");}}).run("protocol_info",{schema_version:1,network:DEVNET});
  assert.equal(r.status,"UNVERIFIED_RESULT");assert.equal(r.authority,"UNVERIFIED");
  assert.deepEqual(r.binding,f.host.binding);
  const {version,capabilities,phase,self_test_available,mainnet_execution,signing,submission,telemetry}=old.result;
  assert.deepEqual(r.value,{network:DEVNET,version,capabilities,phase,self_test_available,mainnet_execution,signing,submission,telemetry,rpc_calls:0});
  assert.deepEqual(r.observations.map(e=>e.event_kind),["RESERVATION","DISPATCH","RESPONSE"]);
  assert.ok(r.observations.every(e=>e.wire_request_id===undefined&&validateObservationStart(e,f.host.start,f.host.binding.start_digest).length===0));
  assert.deepEqual(validateWitnessSequence(r.observations),[]);
  assert.deepEqual(r.observations[2].outcome.result_ref,r.refs[0]);
  assert.equal(r.refs[0].content_digest,createHash("sha256").update(fixtureBytes(r.value)).digest("hex"));
  assert.equal(r.observations[1].request_ref.content_digest,createHash("sha256").update(fixtureBytes(f.request.input)).digest("hex"));
  for(const key of ["receipt","verdict","program_id","discovery"])assert.ok(!Object.hasOwn(r,key)&&!Object.hasOwn(r.value,key));
});
test("M08.1-02 strict input, wrong module/version/input/binding/route rejected",async()=>{
  for(const input of [{network:"mainnet"},{network:DEVNET,endpoint:"https://invalid.example"},{network:DEVNET,program_id:"x"},{}]){
    assert.equal(parseProfileValue(PROFILE_ID,"input",input).status,"INVALID");
  }
  const f=issued(),core=registry(f).core;
  for(const req of [{...f.request,module_id:"unknown.module"},{...f.request,module_version:"9.0.0"},
    {...f.request,input:{network:"mainnet"}},{...f.request,input:{network:DEVNET,endpoint:"x"}},
    {...f.request,binding:{...f.request.binding,run_id:"wrong.run"}},{...f.request,binding:{...f.request.binding,start_digest:"0".repeat(64)}}]){
    const r=await core.run(req,f.host);assert.notEqual(r.status,"UNVERIFIED_RESULT");assert.equal(r.observations.length,0);
  }
  const bad=await registry(f,{...f.route,destination_id:"foreign"}).core.run(f.request,f.host);
  assert.equal(bad.code,"FORBIDDEN_OPERATION");assert.equal(bad.observations.length,0);
});
test("M08.1-03 bounded payload, parallel distinct approvals and no authority promotion",async()=>{
  const small=issued(64),r=await registry(small).core.run(small.request,small.host);
  assert.equal(r.code,"SIZE_LIMIT");assert.equal(r.authority,"UNVERIFIED");
  assert.equal(r.observations.at(-1).outcome.type,"LOCAL_FAILURE");
  const a=issued(4096,"protocol.a.run"),b=issued(4096,"protocol.b.run"),core=registry(a).core;
  const results=await Promise.all([core.run(a.request,a.host),core.run(b.request,b.host)]);
  assert.ok(results.every(x=>x.status==="UNVERIFIED_RESULT"));
  assert.notEqual(results[0].binding.run_id,results[1].binding.run_id);
  assert.notEqual(results[0].refs[0].opaque_id,results[1].refs[0].opaque_id);
});
test("M08.1-04 offline reference vertical with network imports and fetch forbidden",()=>{
  const code=String.raw`import {registerHooks} from 'node:module';
    registerHooks({resolve(s,c,n){const r=n(s,c);if(/^(node:)?(http|https|net|tls|dgram|dns)(\/|$)/.test(r.url))throw Error('NETWORK_IMPORT');return r;}});
    globalThis.fetch=()=>{throw Error('NETWORK_FETCH');};
    const {runReferenceFixtureSuite}=await import('./scripts/reference-vertical.mjs');
    console.log(JSON.stringify(await runReferenceFixtureSuite()));`;
  const r=spawnSync(process.execPath,["--input-type=module","-e",code],{cwd:new URL("../",import.meta.url),encoding:"utf8",timeout:30000});
  assert.ifError(r.error);assert.equal(r.status,0,r.stderr);
  const report=JSON.parse(r.stdout);assert.equal(report.production_operations,0);
  assert.equal(report.modules.find(x=>x.module_id===MODULE_ID).value.rpc_calls,0);
});
