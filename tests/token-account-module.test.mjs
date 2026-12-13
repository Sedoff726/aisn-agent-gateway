import assert from "node:assert/strict";
import {test} from "node:test";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {Gateway,DEVNET} from "#aisn/sdk";
import {createApprovedModuleRegistry,fixtureBytes} from "#aisn/core";
import {parseProfileValue,validateObservationStart,validateWitnessSequence} from "#aisn/ams";
import {createTokenAccountFixtureAdapter,MODULE_ID,PROFILE_ID} from "../packages/modules/token-account/dist/index.js";
import {createLocalFixtureApproval,fixtureSourceDigest} from "../packages/mdk/local-fixture.mjs";
import {tokenAccountFixtureInput,TOKEN_ACCOUNT_FIXTURE_PATH,TOKEN_ACCOUNT_FIXTURE_ADDRESS} from "../packages/mdk/token-account-fixture.mjs";
import {key,TOKEN22,mint,token,system,mock} from "./fixtures/rpc.mjs";
const read=p=>readFileSync(new URL("../"+p,import.meta.url));
const raw=read(TOKEN_ACCOUNT_FIXTURE_PATH),pin=fixtureSourceDigest(read("packages/modules/token-account/src/index.ts"));
const sha=b=>createHash("sha256").update(b).digest("hex");
const issued=(bytes=raw,fields={},maxPayloadBytes=4096,runId="token.account.fixture.run")=>createLocalFixtureApproval({
  moduleId:MODULE_ID,moduleDigest:pin,profileId:PROFILE_ID,input:{...tokenAccountFixtureInput(bytes),...fields},maxPayloadBytes,runId});
const registry=(f,bytes=raw,route=f.route,target=TOKEN_ACCOUNT_FIXTURE_ADDRESS)=>createApprovedModuleRegistry([{approvedManifest:f.host.manifest,
  adapter:createTokenAccountFixtureAdapter(f.host.manifest,route,target,bytes)}]);
const run=(f,bytes=raw)=>registry(f,bytes).core.run(f.request,f.host);
const mutated=fn=>{const data=JSON.parse(raw);fn(data);return fixtureBytes(data);};
test("M08.3b-01 SDK token account parity, full u64, exact slot/ref and no external RPC",async()=>{
  const f=issued(),r=await run(f);
  assert.equal(r.status,"UNVERIFIED_RESULT");assert.equal(r.authority,"UNVERIFIED");assert.deepEqual(r.binding,f.host.binding);
  const m=mock({getAccountInfo:JSON.parse(raw).result});
  const old=await new Gateway({fetcher:m.fetcher}).run("inspect",{schema_version:1,network:DEVNET,
    target:f.request.input.address,target_type:"address",detail:"compact"});
  assert.equal(old.status,"ok");
  const {owner,lamports,executable,data_length,type,token_program,mint,token_owner,amount,decimals,state,delegate,close_authority}=old.result;
  assert.deepEqual(r.value,{...f.request.input,context_slot:old.evidence.slots[0],owner,lamports,executable,data_length,
    account_type:type,token_program,mint,token_owner,amount,decimals,state,delegate,close_authority,
    evidence_mode:"SYNTHETIC_RPC_FIXTURE",simulated_rpc_calls:2,external_rpc_calls:0});
  assert.equal(r.value.amount,"9007199254740993");assert.equal(r.value.close_authority,null);assert.equal(r.value.delegate,null);assert.notEqual(r.value.token_owner,r.value.address);
  assert.deepEqual(r.observations.map(x=>x.event_kind),["RESERVATION","DISPATCH","RESPONSE"]);
  assert.ok(r.observations.every(x=>x.wire_request_id===undefined&&validateObservationStart(x,f.host.start,f.host.binding.start_digest).length===0));
  assert.deepEqual(validateWitnessSequence(r.observations),[]);
  assert.equal(r.refs[0].content_digest,sha(raw));assert.equal(r.refs[0].content_digest,r.value.fixture_digest);
  assert.equal(r.refs[1].content_digest,sha(fixtureBytes(r.value)));assert.deepEqual(r.observations[2].outcome.result_ref,r.refs[1]);
  assert.equal(r.observations[1].request_ref.content_digest,sha(fixtureBytes(f.request.input)));
  for(const name of ["verdict","receipt"])assert.ok(!Object.hasOwn(r,name));
});
test("M08.3b-02 target/digest/start independently bound, malformed request denied",async()=>{
  const f=issued();
  for(const input of [{...f.request.input,network:"mainnet"},{...f.request.input,commitment:"finalized"},
    {...f.request.input,address:"1"},{...f.request.input,endpoint:"https://bad.invalid"}]){
    assert.equal(parseProfileValue(PROFILE_ID,"input",input).status,"INVALID");
    const r=await registry(f).core.run({...f.request,input},f.host);assert.equal(r.observations.length,0);assert.notEqual(r.status,"UNVERIFIED_RESULT");
  }
  const changed=mutated(x=>x.result.context.slot++);
  const mismatch=await run(f,changed);assert.equal(mismatch.code,"FIXTURE_MISMATCH");assert.equal(mismatch.observations.length,0);
  const wrong=await run(issued(raw,{address:key}));assert.equal(wrong.code,"INPUT_MISMATCH");assert.equal(wrong.observations.length,0);
  const foreign=await registry(f).core.run({...f.request,binding:{...f.request.binding,run_id:"foreign.run"}},f.host);
  assert.equal(foreign.code,"RUN_MISMATCH");assert.equal(foreign.observations.length,0);
  const denied=await registry(f,raw,{...f.route,source_id:"foreign"}).core.run(f.request,f.host);
  assert.equal(denied.code,"FORBIDDEN_OPERATION");assert.equal(denied.observations.length,0);
});
test("M08.3b-03 reject incompatible or malformed profiles and missing account",async()=>{
  for(const fn of [x=>x.result.value=token("mint",mint),x=>{x.result.value.owner=TOKEN22;x.result.value.data.program="spl-token-2022";},
    x=>x.result.value=system,x=>x.result.value.data.space=164,x=>x.result.value.space=164,
    x=>x.result.value.data.parsed.info.tokenAmount.amount="18446744073709551616",x=>x.result.value.data.parsed.info.tokenAmount.decimals=256,
    x=>x.result.value.data.parsed.info.delegate="invalid",x=>x.result.value.data.parsed.info.state="unknown",x=>x.result.value.data.parsed.info.state="initialized ",x=>x.result.value.data.parsed.info.closeAuthority="invalid",x=>x.result.value=null,x=>x.id=7]){
    const bytes=mutated(fn);const r=await run(issued(bytes),bytes);
    assert.equal(r.status,"EXECUTION_ERROR");assert.equal(r.authority,"UNVERIFIED");assert.ok(!Object.hasOwn(r,"value"));
    assert.equal(r.observations.at(-1).outcome.type,"LOCAL_FAILURE");
  }
});
test("M08.3b-04 payload ceiling, immutable bytes, parallel runs, full u64 and frozen account",async()=>{
  const small=issued(raw,{},256);const limited=await run(small);
  assert.equal(limited.code,"SIZE_LIMIT");assert.equal(limited.observations.length,0);
  const a=issued(raw,{},4096,"token.account.a.run"),b=issued(raw,{},4096,"token.account.b.run");
  const supplied=new Uint8Array(raw),core=registry(a,supplied).core;supplied.fill(0);
  const results=await Promise.all([core.run(a.request,a.host),core.run(b.request,b.host)]);
  assert.ok(results.every(x=>x.status==="UNVERIFIED_RESULT"&&x.value.external_rpc_calls===0));
  assert.notEqual(results[0].refs[0].opaque_id,results[1].refs[0].opaque_id);
  const bytes=mutated(x=>{x.result.context.slot=987;x.result.value.data.parsed.info.delegate=key;x.result.value.data.parsed.info.closeAuthority=key;x.result.value.data.parsed.info.state="frozen";x.result.value.data.parsed.info.tokenAmount.amount="0";});
  const zero=await run(issued(bytes),bytes);assert.equal(zero.status,"UNVERIFIED_RESULT");assert.equal(zero.value.context_slot,987);
  assert.equal(zero.value.amount,"0");assert.equal(zero.value.delegate,key);assert.equal(zero.value.close_authority,key);assert.equal(zero.value.state,"frozen");
  const maximum=mutated(x=>x.result.value.data.parsed.info.tokenAmount.amount="18446744073709551615");
  const full=await run(issued(maximum),maximum);assert.equal(full.status,"UNVERIFIED_RESULT");assert.equal(full.value.amount,"18446744073709551615");
});
