import assert from "node:assert/strict";
import {test} from "node:test";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {Gateway,DEVNET} from "#aisn/sdk";
import {createApprovedModuleRegistry,fixtureBytes} from "#aisn/core";
import {parseProfileValue,validateObservationStart,validateWitnessSequence} from "#aisn/ams";
import {createProgramFixtureAdapter,MODULE_ID,PROFILE_ID} from "../packages/modules/program/dist/index.js";
import {createLocalFixtureApproval,fixtureSourceDigest} from "../packages/mdk/local-fixture.mjs";
import {programFixtureInput,PROGRAM_FIXTURE_PATH,PROGRAM_FIXTURE_ADDRESS,PROGRAMDATA_FIXTURE_ADDRESS} from "../packages/mdk/program-fixture.mjs";
import {key,key2,system,mock} from "./fixtures/rpc.mjs";
const read=p=>readFileSync(new URL("../"+p,import.meta.url));
const raw=read(PROGRAM_FIXTURE_PATH),pin=fixtureSourceDigest(read("packages/modules/program/src/index.ts"));
const sha=b=>createHash("sha256").update(b).digest("hex");
const issued=(bytes=raw,fields={},maxPayloadBytes=4096,runId="program.fixture.run")=>createLocalFixtureApproval({
  moduleId:MODULE_ID,moduleDigest:pin,profileId:PROFILE_ID,input:{...programFixtureInput(bytes),...fields},maxPayloadBytes,runId});
const registry=(f,bytes=raw,route=f.route,target=PROGRAM_FIXTURE_ADDRESS)=>createApprovedModuleRegistry([{approvedManifest:f.host.manifest,
  adapter:createProgramFixtureAdapter(f.host.manifest,route,target,PROGRAMDATA_FIXTURE_ADDRESS,bytes)}]);
const run=(f,bytes=raw)=>registry(f,bytes).core.run(f.request,f.host);
const mutated=fn=>{const data=JSON.parse(raw).map(x=>JSON.parse(x));fn(data);return fixtureBytes(data.map(x=>JSON.stringify(x)));};
const val=(d,i)=>d[i].result.value;
const bytes=(d,i,fn)=>{const b=Buffer.from(val(d,i).data[0],"base64");fn(b);val(d,i).data[0]=b.toString("base64");};
test("M08.3c-01 SDK discover parity, exact two slots, refs and explicit partial status",async()=>{
  const f=issued(),r=await run(f);
  assert.equal(r.status,"UNVERIFIED_RESULT");assert.equal(r.authority,"UNVERIFIED");assert.deepEqual(r.binding,f.host.binding);
  const responses=JSON.parse(raw).map(x=>JSON.parse(x));
  const m=mock({getAccountInfo:p=>responses[p.params[0]===f.request.input.address?0:1].result});
  const old=await new Gateway({fetcher:m.fetcher}).run("discover",{schema_version:1,network:DEVNET,target:f.request.input.address});
  assert.equal(old.status,"partial");assert.deepEqual(old.warnings,["IDL_UNAVAILABLE","NON_ATOMIC_SLOTS"]);
  const {owner,lamports,executable,data_length,type,loader,deployment_slot,upgrade_authority,upgrade_authority_status,idl_status}=old.result;
  assert.deepEqual(r.value,{...f.request.input,program_context_slot:401,programdata_context_slot:402,owner,lamports,executable,data_length,
    account_type:type,loader,deployment_slot,upgrade_authority,upgrade_authority_status,idl_status,legacy_status:"partial",
    observation_atomicity:"NOT_ESTABLISHED",evidence_mode:"SYNTHETIC_RPC_FIXTURE",simulated_rpc_calls:3,external_rpc_calls:0});
  assert.equal(r.value.upgrade_authority,key2);assert.equal(r.value.deployment_slot,"90");
  assert.deepEqual(r.observations.map(x=>x.event_kind),["RESERVATION","DISPATCH","RESPONSE"]);
  assert.ok(r.observations.every(x=>x.wire_request_id===undefined&&validateObservationStart(x,f.host.start,f.host.binding.start_digest).length===0));
  assert.deepEqual(validateWitnessSequence(r.observations),[]);
  assert.equal(r.refs[0].content_digest,sha(raw));assert.equal(r.refs[0].content_digest,r.value.fixture_digest);
  assert.equal(r.refs[1].content_digest,sha(fixtureBytes(r.value)));assert.deepEqual(r.observations[2].outcome.result_ref,r.refs[1]);
  assert.equal(r.observations[1].request_ref.content_digest,sha(fixtureBytes(f.request.input)));
  for(const name of ["verdict","receipt"])assert.ok(!Object.hasOwn(r,name));
  for(const v of [{...r.value,upgrade_authority:null},{...r.value,deployment_slot:"invalid"},{...r.value,deployment_slot:"403"}])
    assert.equal(parseProfileValue(PROFILE_ID,"output",v).status,"INVALID");
});
test("M08.3c-02 independently bound addresses, digest, route and run",async()=>{
  const f=issued();
  for(const input of [{...f.request.input,network:"mainnet"},{...f.request.input,commitment:"finalized"},
    {...f.request.input,address:"1"},{...f.request.input,programdata_address:"1"},{...f.request.input,endpoint:"https://bad.invalid"}]){
    assert.equal(parseProfileValue(PROFILE_ID,"input",input).status,"INVALID");
    const r=await registry(f).core.run({...f.request,input},f.host);assert.equal(r.observations.length,0);assert.notEqual(r.status,"UNVERIFIED_RESULT");
  }
  const changed=mutated(x=>x[0].result.context.slot++);
  const mismatch=await run(f,changed);assert.equal(mismatch.code,"FIXTURE_MISMATCH");assert.equal(mismatch.observations.length,0);
  for(const fields of [{address:key},{programdata_address:key2}]){
    const wrong=await run(issued(raw,fields));assert.equal(wrong.code,"INPUT_MISMATCH");assert.equal(wrong.observations.length,0);
  }
  const foreign=await registry(f).core.run({...f.request,binding:{...f.request.binding,run_id:"foreign.run"}},f.host);
  assert.equal(foreign.code,"RUN_MISMATCH");assert.equal(foreign.observations.length,0);
  const denied=await registry(f,raw,{...f.route,source_id:"foreign"}).core.run(f.request,f.host);
  assert.equal(denied.code,"FORBIDDEN_OPERATION");assert.equal(denied.observations.length,0);
});
test("M08.3c-03 reject unsupported layouts, corrupt ProgramData and mismatched pointer",async()=>{
  for(const fn of [d=>d[0].result.value=system,d=>val(d,0).owner=key2,d=>val(d,0).space=35,
    d=>val(d,1).space=44,d=>val(d,1).owner=key2,d=>val(d,1).executable=true,
    d=>bytes(d,0,b=>b.writeUInt32LE(1)),d=>bytes(d,0,b=>b.fill(8,4)),d=>bytes(d,1,b=>b.writeUInt32LE(2)),
    d=>bytes(d,1,b=>b[12]=2),d=>bytes(d,1,b=>b.writeBigUInt64LE(403n,4)),
    d=>d[1].result.value=null,d=>d[1].id=7,d=>d.reverse(),d=>d[0].result.value=null]){
    const raw=mutated(fn),r=await run(issued(raw),raw);
    assert.equal(r.status,"EXECUTION_ERROR");assert.equal(r.authority,"UNVERIFIED");assert.ok(!Object.hasOwn(r,"value"));
    assert.equal(r.observations.at(-1).outcome.type,"LOCAL_FAILURE");
  }
});
test("M08.3c-04 budget, immutable bundle, parallel runs, revoked authority and equal slots",async()=>{
  const small=issued(raw,{},256);const limited=await run(small);
  assert.equal(limited.code,"SIZE_LIMIT");assert.equal(limited.observations.length,0);
  const a=issued(raw,{},4096,"program.a.run"),b=issued(raw,{},4096,"program.b.run");
  const supplied=new Uint8Array(raw),core=registry(a,supplied).core;supplied.fill(0);
  const results=await Promise.all([core.run(a.request,a.host),core.run(b.request,b.host)]);
  assert.ok(results.every(x=>x.status==="UNVERIFIED_RESULT"&&x.value.external_rpc_calls===0));
  assert.notEqual(results[0].refs[0].opaque_id,results[1].refs[0].opaque_id);
  const revoked=mutated(d=>{d[1].result.context.slot=401;bytes(d,1,b=>b[12]=0);});
  const r=await run(issued(revoked),revoked);assert.equal(r.status,"UNVERIFIED_RESULT");
  assert.equal(r.value.program_context_slot,401);assert.equal(r.value.programdata_context_slot,401);
  assert.equal(r.value.upgrade_authority,null);assert.equal(r.value.upgrade_authority_status,"revoked");
  assert.equal(r.value.observation_atomicity,"NOT_ESTABLISHED");
  for(const v of [fixtureBytes([]),fixtureBytes([{},{}]),fixtureBytes(["{}", "{}", "{}"])]){
    const bad=await run(issued(v),v);assert.equal(bad.code,"RESULT_MISMATCH");assert.equal(bad.observations.length,0);
  }
});
