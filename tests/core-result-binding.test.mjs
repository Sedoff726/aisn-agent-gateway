import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createCore, fixtureBytes } from "../packages/core/dist/index.js";
import { createLocalFixtureApproval, fixtureSourceDigest } from "../packages/mdk/local-fixture.mjs";

const moduleDigest = fixtureSourceDigest(readFileSync(new URL("../packages/modules/fixture-catalog/src/index.ts", import.meta.url)));
const issued = createLocalFixtureApproval({moduleId:"fixture.catalog.lookup", profileId:"fixture-catalog-lookup/0.1",
  moduleDigest, input:{item_code:"item-alpha"}});
const good = {item_code:"item-alpha", display_name:"Synthetic Alpha", units_available:7};
const run = (execute) => createCore([{manifest:issued.host.manifest,execute}]).run(issued.request,issued.host);
const rejected = (candidate, code="UNCORRELATED_OBSERVATION") => {
  assert.equal(candidate.status,"EXECUTION_ERROR");
  assert.equal(candidate.code,code);
  assert.equal(candidate.authority,"UNVERIFIED");
  assert.equal(Object.hasOwn(candidate,"value"),false);
  assert.equal(Object.hasOwn(candidate,"verdict"),false);
};

async function exercise(mode, input, ctx, foreign) {
  const obs=ctx.observations, route=issued.route;
  const request = await obs.retain(route.source_id,"fixture-catalog-request",fixtureBytes(mode==="beta-beta"?{item_code:"item-beta"}:input));
  const attempt = obs.attempt("catalog.item.read",mode==="route"?{...route,destination_id:"foreign-route"}:route,
    mode==="effect"?"foreign-effect":ctx.contract.effects.effects[0].effect_id);
  const value = mode==="input"?{...good,item_code:"item-beta"}:good;
  const bytes = fixtureBytes(mode==="bytes"?{...value,units_available:99}:value);
  const retain = ()=>obs.retain(mode==="source"?"foreign-source":route.source_id,
    mode==="schema"?"unrelated-format":ctx.contract.output_schema.schema_id, bytes,mode==="binary");
  const early=mode==="early"?await retain():undefined;
  if(mode!=="no-reservation")attempt.reserve();
  if(mode!=="no-dispatch")attempt.dispatch(request);
  if(mode==="duplicate-dispatch")attempt.dispatch(request);
  const output=early??await retain();
  const responseRequest=mode==="wrong-request"||mode==="alpha-beta"?await obs.retain(route.source_id,"fixture-catalog-request",fixtureBytes(mode==="alpha-beta"?{item_code:"item-beta"}:input)):request;
  if(mode!=="no-response")attempt.respond(responseRequest,mode==="diagnostic"?
    {type:"DIAGNOSTIC_SUCCESS",result_ref:output}:{type:"LOCAL_SUCCESS",result_ref:output});
  if(mode==="duplicate-response")attempt.respond(request,{type:"LOCAL_SUCCESS",result_ref:output});
  const unrelated=mode==="unrelated"||mode==="unrelated-extra"?
    await obs.retain(route.source_id,"unrelated-record",fixtureBytes(value)):undefined;
  const copied=mode==="duplicate-content"?await retain():undefined;
  return {status:"RESULT",value,refs:mode==="duplicate"?[output,output]:
    mode==="foreign"?[foreign]:mode==="unrelated"?[unrelated]:mode==="unrelated-extra"?[output,unrelated]:
    mode==="duplicate-content"?[output,copied]:mode==="request-as-output"?[request]:[output]};
}
const invoke=mode=>run((input,ctx)=>exercise(mode,input,ctx));
test("R12 exact local response bytes, approved effect and run remain UNVERIFIED",async()=>{
  const result=await invoke("valid");
  assert.equal(result.status,"UNVERIFIED_RESULT");
  assert.equal(result.authority,"UNVERIFIED");
  assert.deepEqual(result.value,good);
  assert.deepEqual(result.refs,[result.observations.at(-1).outcome.result_ref]);
  for(const key of ["receipt","verdict","commit"])assert.equal(Object.hasOwn(result,key),false);
});
for(const mode of ["unrelated","unrelated-extra","duplicate","duplicate-content","schema",
  "effect","route","early","no-reservation","no-dispatch","no-response","duplicate-dispatch","duplicate-response",
  "wrong-request","request-as-output"]){
  test("R12 rejects "+mode,async()=>rejected(await invoke(mode)));
}
for(const mode of ["bytes","binary","input"]){
  test("R12 rejects "+mode,async()=>rejected(await invoke(mode),"RESULT_MISMATCH"));
}
test("R12 rejects a previous capture even under the same START and identical record bytes",async()=>{
  const first=await invoke("valid");
  const second=await invoke("valid");
  assert.notEqual(first.refs[0].opaque_id,second.refs[0].opaque_id);
  rejected(await run((input,ctx)=>exercise("foreign",input,ctx,first.refs[0])));
});

for(const mode of ["source","diagnostic"]){
  test("R12 capture rejects "+mode+" before result admission",async()=>rejected(await invoke(mode),"ADAPTER_FAILURE"));
}

for(const mode of ["beta-beta","alpha-beta"]){
  test("N-04 rejects "+mode+" with a correct Alpha output",async()=>rejected(await invoke(mode)));
}

// An adapter can return a correct, schema-valid result even after the
// observation port has retained different request bytes. Core must catch it.
function mutateAdapter(adapter, transform, alterResult = r => r) {
  return {manifest:adapter.manifest, async execute(input,ctx) {
    const original=ctx.observations;
    const observations=Object.freeze({...original, retain(source,format,bytes,binary) {
      return original.retain(...transform(source,format,bytes,binary));
    }});
    return alterResult(await adapter.execute(input,Object.freeze({...ctx,observations})));
  }};
}
test("N-04 Inspector verifies the derived request chain and obligatory account support",async()=>{
  const {createSolanaInspectorAdapter}=await import("../packages/modules/solana-inspect/dist/index.js");
  const {issuedCase,inspectorFixture}=await import("./t2/fixtures.mjs");
  const {key2}=await import("./fixtures/rpc.mjs");
  const f=issuedCase(),fixture=inspectorFixture(f);
  const adapter=createSolanaInspectorAdapter(f.host.manifest,()=>fixture);
  const execute=a=>createCore([a]).run(f.request,f.host);
  assert.equal((await execute(adapter)).status,"UNVERIFIED_RESULT");
  for(const mode of ["wrong-address","wrong-wire-id","wrong-genesis-request","wrong-genesis-response","wrong-derived-request"]){
    const changed=mutateAdapter(adapter,(source,format,bytes,binary)=>{
      if(format==="fixture-json-rpc-request"){
        const body=JSON.parse(new TextDecoder().decode(bytes));
        if(body.method==="getAccountInfo"){
          if(mode==="wrong-address")body.params[0]=key2;
          if(mode==="wrong-wire-id")body.id+=1;
        }else if(mode==="wrong-genesis-request")body.params=[key2];
        bytes=fixtureBytes(body);
      }
      if(mode==="wrong-genesis-response"&&format==="fixture-json-rpc-response"){
        const body=JSON.parse(new TextDecoder().decode(bytes));
        if(typeof body.result==="string")bytes=fixtureBytes({...body,result:"other-network"});
      }
      if(mode==="wrong-derived-request"&&format==="fixture-local-request")bytes=fixtureBytes(f.request.input);
      return [source,format,bytes,binary];
    });
    rejected(await execute(changed));
  }
  rejected(await execute(mutateAdapter(adapter,(...args)=>args,r=>({...r,refs:[r.refs.at(-1)]}))));
});
test("N-04 replay requires the exact pinned supporting fixture and direct input bytes",async()=>{
  const {createTokenMintFixtureAdapter,MODULE_ID,PROFILE_ID}=await import("../packages/modules/token-mint/dist/index.js");
  const {tokenMintFixtureInput,TOKEN_MINT_FIXTURE_PATH,TOKEN_MINT_FIXTURE_ADDRESS}=await import("../packages/mdk/token-mint-fixture.mjs");
  const {key2}=await import("./fixtures/rpc.mjs");
  const raw=readFileSync(new URL("../"+TOKEN_MINT_FIXTURE_PATH,import.meta.url));
  const pin=fixtureSourceDigest(readFileSync(new URL("../packages/modules/token-mint/src/index.ts",import.meta.url)));
  const f=createLocalFixtureApproval({moduleId:MODULE_ID,moduleDigest:pin,profileId:PROFILE_ID,input:tokenMintFixtureInput(raw)});
  const adapter=createTokenMintFixtureAdapter(f.host.manifest,f.route,TOKEN_MINT_FIXTURE_ADDRESS,raw);
  const execute=a=>createCore([a]).run(f.request,f.host);
  const control=await execute(adapter);assert.equal(control.status,"UNVERIFIED_RESULT");
  rejected(await execute(mutateAdapter(adapter,(...args)=>args,r=>({...r,refs:[r.refs.at(-1)]}))));
  for(const mode of ["wrong-request","wrong-support-format","wrong-support-bytes"]){
    const changed=mutateAdapter(adapter,(source,format,bytes,binary)=>{
      if(format==="token-mint-fixture-request"&&mode==="wrong-request")bytes=fixtureBytes({...f.request.input,address:key2});
      if(format==="token-mint-synthetic-response"){
        if(mode==="wrong-support-format")format="wrong-format";
        if(mode==="wrong-support-bytes")bytes=fixtureBytes({wrong:true});
      }
      return [source,format,bytes,binary];
    });
    rejected(await execute(changed));
  }
});
test("N-04 request policy covers every registered profile and is not mutable",async()=>{
  const {SUPPORTED_PROFILES,getProfileRequestRule}=await import("../packages/ams/dist/index.js");
  for(const profile of SUPPORTED_PROFILES){
    const rule=getProfileRequestRule(profile);assert.ok(rule,profile);assert.equal(Object.isFrozen(rule),true);
  }
  assert.equal(getProfileRequestRule("unreviewed-profile/0.1"),undefined);
});
