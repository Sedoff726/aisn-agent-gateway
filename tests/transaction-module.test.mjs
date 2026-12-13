import assert from "node:assert/strict";
import {test} from "node:test";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {Gateway,DEVNET,encode58} from "#aisn/sdk";
import {createApprovedModuleRegistry,fixtureBytes} from "#aisn/core";
import {parseProfileValue,validateObservationStart,validateWitnessSequence} from "#aisn/ams";
import {createTransactionFixtureAdapter,MODULE_ID,PROFILE_ID} from "../packages/modules/transaction/dist/index.js";
import {createLocalFixtureApproval,fixtureSourceDigest} from "../packages/mdk/local-fixture.mjs";
import {transactionFixtureInput,TRANSACTION_FIXTURE_PATH,TRANSACTION_FIXTURE_SIGNATURE} from "../packages/mdk/transaction-fixture.mjs";
import {key,mock} from "./fixtures/rpc.mjs";
const read=p=>readFileSync(new URL("../"+p,import.meta.url));
const raw=read(TRANSACTION_FIXTURE_PATH),pin=fixtureSourceDigest(read("packages/modules/transaction/src/index.ts"));
const sha=b=>createHash("sha256").update(b).digest("hex");
const issued=(bytes=raw,fields={},maxPayloadBytes=4096,runId="transaction.fixture.run")=>createLocalFixtureApproval({
  moduleId:MODULE_ID,moduleDigest:pin,profileId:PROFILE_ID,input:{...transactionFixtureInput(bytes),...fields},maxPayloadBytes,runId});
const registry=(f,bytes=raw,route=f.route,target=TRANSACTION_FIXTURE_SIGNATURE)=>createApprovedModuleRegistry([{approvedManifest:f.host.manifest,
  adapter:createTransactionFixtureAdapter(f.host.manifest,route,target,bytes)}]);
const run=(f,bytes=raw)=>registry(f,bytes).core.run(f.request,f.host);
const mutated=fn=>{const data=JSON.parse(raw);fn(data);return fixtureBytes(data);};
const alternate=encode58(new Uint8Array(64).fill(2));
test("M08.3d-01 SDK transaction parity, exact account and instruction alignment, refs",async()=>{
  const f=issued(),r=await run(f);
  assert.equal(r.status,"UNVERIFIED_RESULT");assert.equal(r.authority,"UNVERIFIED");assert.deepEqual(r.binding,f.host.binding);
  const m=mock({getTransaction:JSON.parse(raw).result});
  const old=await new Gateway({fetcher:m.fetcher}).run("inspect",{schema_version:1,network:DEVNET,target:f.request.input.signature,target_type:"signature",detail:"compact"});
  assert.equal(old.status,"partial");
  const v=old.result, inner=v.inner_instructions.flatMap(g=>g.instructions);
  assert.deepEqual(r.value,{...f.request.input,slot:v.slot,transaction_version:v.version,
    execution_status:v.execution_status,transaction_error:v.transaction_error,fee_lamports:v.fee_lamports,
    account_addresses:v.accounts.map(a=>a.address),account_signers:v.accounts.map(a=>a.signer),account_writable:v.accounts.map(a=>a.writable),
    account_sources:v.accounts.map(a=>a.source),balance_delta_lamports:v.balance_changes.map(a=>a.delta_lamports),
    instruction_program_ids:v.instructions.map(i=>i.program_id),instruction_details:v.instructions.map(i=>i.detail_status),
    instruction_parsed_types:v.instructions.map(i=>i.parsed_type??null),instruction_discriminators:v.instructions.map(i=>i.discriminator??null),
    inner_status:"AVAILABLE",inner_group_indices:[0],inner_instruction_parent_indices:[0],
    inner_instruction_program_ids:inner.map(i=>i.program_id),inner_instruction_details:inner.map(i=>i.detail_status),
    inner_instruction_parsed_types:inner.map(i=>i.parsed_type??null),inner_instruction_discriminators:inner.map(i=>i.discriminator??null),
    token_balance_status:"EMPTY_IN_FIXTURE",legacy_status:old.status,legacy_warnings:old.warnings,signature_verified:false,
    evidence_mode:"SYNTHETIC_RPC_FIXTURE",simulated_rpc_calls:2,external_rpc_calls:0});
  assert.deepEqual(r.value.balance_delta_lamports,["-6000","1000","0"]);assert.equal(r.value.fee_lamports,"5000");
  assert.deepEqual(r.observations.map(x=>x.event_kind),["RESERVATION","DISPATCH","RESPONSE"]);
  assert.ok(r.observations.every(x=>x.wire_request_id===undefined&&validateObservationStart(x,f.host.start,f.host.binding.start_digest).length===0));
  assert.deepEqual(validateWitnessSequence(r.observations),[]);
  assert.equal(r.refs[0].content_digest,sha(raw));assert.equal(r.refs[0].content_digest,r.value.fixture_digest);
  assert.equal(r.refs[1].content_digest,sha(fixtureBytes(r.value)));assert.deepEqual(r.observations[2].outcome.result_ref,r.refs[1]);
  assert.equal(r.observations[1].request_ref.content_digest,sha(fixtureBytes(f.request.input)));
  for(const name of ["verdict","receipt"])assert.ok(!Object.hasOwn(r,name));
  for(const v of [{...r.value,balance_delta_lamports:["0"]},{...r.value,signature_verified:true},
    {...r.value,inner_instruction_parent_indices:[1]},{...r.value,token_balance_status:"NOT_IMPLEMENTED"},
    {...r.value,balance_delta_lamports:["-18446744073709551616","0","0"]}])
    assert.equal(parseProfileValue(PROFILE_ID,"output",v).status,"INVALID");
});
test("M08.3d-02 independently bound signature, digest, route, start",async()=>{
  const f=issued();
  for(const input of [{...f.request.input,network:"mainnet"},{...f.request.input,commitment:"finalized"},
    {...f.request.input,signature:key},{...f.request.input,endpoint:"https://bad.invalid"}]){
    assert.equal(parseProfileValue(PROFILE_ID,"input",input).status,"INVALID");
    const r=await registry(f).core.run({...f.request,input},f.host);assert.equal(r.observations.length,0);assert.notEqual(r.status,"UNVERIFIED_RESULT");
  }
  const bytes=mutated(x=>x.result.slot++);
  const mismatch=await run(f,bytes);assert.equal(mismatch.code,"FIXTURE_MISMATCH");assert.equal(mismatch.observations.length,0);
  const wrong=await run(issued(raw,{signature:alternate}));assert.equal(wrong.code,"INPUT_MISMATCH");assert.equal(wrong.observations.length,0);
  const foreign=await registry(f).core.run({...f.request,binding:{...f.request.binding,run_id:"foreign.run"}},f.host);
  assert.equal(foreign.code,"RUN_MISMATCH");assert.equal(foreign.observations.length,0);
  const denied=await registry(f,raw,{...f.route,source_id:"foreign"}).core.run(f.request,f.host);
  assert.equal(denied.code,"FORBIDDEN_OPERATION");assert.equal(denied.observations.length,0);
});
test("M08.3d-03 reject malformed, absent or unsupported metadata and misaligned groups",async()=>{
  for(const fn of [d=>d.result.version=1,d=>d.result.transaction.signatures[0]=alternate,d=>d.result.meta=null,
    d=>delete d.result.meta.err,d=>d.result.meta.err=false,d=>delete d.result.meta.preTokenBalances,
    d=>d.result.meta.postBalances.pop(),d=>d.result.meta.postBalances[0]="18446744073709551616",
    d=>d.result.meta.innerInstructions[0].index=2,d=>d.result.meta.innerInstructions.push(d.result.meta.innerInstructions[0]),
    d=>d.result.transaction.message.accountKeys[0].source="unknown",
    d=>d.result.transaction.message.accountKeys[0].pubkey=d.result.transaction.message.accountKeys[1].pubkey,
    d=>d.result.transaction.message.instructions=Array(33).fill(d.result.transaction.message.instructions[1]),
    d=>d.result.meta.innerInstructions[0].instructions=Array(33).fill(d.result.meta.innerInstructions[0].instructions[0]),
    d=>delete d.result.meta.innerInstructions,d=>d.result=null,d=>d.id=7]){
    const bytes=mutated(fn),r=await run(issued(bytes,{},16384),bytes);
    assert.equal(r.status,"EXECUTION_ERROR");assert.equal(r.authority,"UNVERIFIED");assert.ok(!Object.hasOwn(r,"value"));
    assert.equal(r.observations.at(-1).outcome.type,"LOCAL_FAILURE");
  }
});
test("M08.3d-04 v0 lookup, failed transaction, exact u64 deltas, explicit gaps and budget",async()=>{
  const small=issued(raw,{},256);const limited=await run(small);
  assert.equal(limited.code,"SIZE_LIMIT");assert.equal(limited.observations.length,0);
  const a=issued(raw,{},4096,"transaction.a.run"),b=issued(raw,{},4096,"transaction.b.run");
  const supplied=new Uint8Array(raw),core=registry(a,supplied).core;supplied.fill(0);
  const results=await Promise.all([core.run(a.request,a.host),core.run(b.request,b.host)]);
  assert.ok(results.every(x=>x.status==="UNVERIFIED_RESULT"&&x.value.external_rpc_calls===0));
  assert.notEqual(results[0].refs[0].opaque_id,results[1].refs[0].opaque_id);
  const changed=mutated(d=>{const r=d.result;r.version=0;r.transaction.message.accountKeys[1].source="lookupTable";
    r.meta.err={InstructionError:[0,"Custom"]};r.meta.preBalances=["18446744073709551615","0","0"];
    r.meta.postBalances=["0","18446744073709551615","0"];r.meta.innerInstructions=null;r.meta.preTokenBalances=[{accountIndex:0}];});
  const r=await run(issued(changed),changed);assert.equal(r.status,"UNVERIFIED_RESULT");
  assert.equal(r.value.transaction_version,0);assert.equal(r.value.account_sources[1],"lookup_table");
  assert.equal(r.value.execution_status,"failed");assert.equal(r.value.transaction_error,"TRANSACTION_ERROR");
  assert.deepEqual(r.value.balance_delta_lamports,["-18446744073709551615","18446744073709551615","0"]);
  assert.equal(r.value.inner_status,"UNAVAILABLE");assert.equal(r.value.token_balance_status,"NOT_IMPLEMENTED");
  assert.ok(r.value.legacy_warnings.includes("TOKEN_BALANCE_CHANGES_NOT_IMPLEMENTED"));
  const clean=mutated(d=>{d.result.transaction.message.instructions=[];d.result.meta.innerInstructions=[];});
  const ok=await run(issued(clean),clean);assert.equal(ok.status,"UNVERIFIED_RESULT");assert.equal(ok.value.legacy_status,"ok");
});
