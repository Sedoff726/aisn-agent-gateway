// Fixed private local M08 closure gate; no live routes, raw input, or publication.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual as equal } from "node:util";
import { SUPPORTED_PROFILES, getProfileDescriptor } from "#aisn/ams";
import { renderModuleMap, checkModuleMap } from "./generate-module-map.mjs";
import { createReferenceFixtureSuite, checkReferenceFixtureSuite, runReferenceFixtureSuite } from "./reference-vertical.mjs";

const read=p=>JSON.parse(readFileSync(new URL("../"+p,import.meta.url),"utf8"));
const need=(v,code)=>{if(!v)throw new Error(code);};
// Explicit reviewed inventory, never auto-discovered or interpreted as grants.
// Public candidate means only a future individually approved read-only pilot.
const expected=Object.freeze([
  ["solana.account.inspect","pilot-devnet-system-account/0.1","M06","SYNTHETIC_RPC_ROUTE","PUBLIC_READ_CANDIDATE",9],
  ["fixture.record.inspect","fixture-record/0.1","M06","LOCAL_FIXTURE","LOCAL_ONLY",3],
  ["fixture.catalog.lookup","fixture-catalog-lookup/0.1","M06","LOCAL_FIXTURE","LOCAL_ONLY",3],
  ["protocol.metadata.info","protocol-metadata/0.1","M08.1","OFFLINE_METADATA","LOCAL_ONLY",3],
  ["solana.self-test.fixture.verify","self-test-fixture-verify/0.1","M08.2","SYNTHETIC_RPC_REPLAY","PUBLIC_READ_CANDIDATE",3],
  ["solana.token.mint.fixture.inspect","spl-token-mint-fixture/0.1","M08.3a","SYNTHETIC_RPC_REPLAY","PUBLIC_READ_CANDIDATE",3],
  ["solana.token.account.fixture.inspect","spl-token-account-fixture/0.1","M08.3b","SYNTHETIC_RPC_REPLAY","PUBLIC_READ_CANDIDATE",3],
  ["solana.program.fixture.inspect","solana-program-fixture/0.1","M08.3c","SYNTHETIC_RPC_REPLAY","PUBLIC_READ_CANDIDATE",3],
  ["solana.transaction.fixture.inspect","solana-transaction-fixture/0.1","M08.3d","SYNTHETIC_RPC_REPLAY","PUBLIC_READ_CANDIDATE",3],
  ["solana.sponsor.status.fixture.read","sponsor-status-fixture/0.1","M08.4","SYNTHETIC_HTTP_REPLAY","PRIVATE_READ_DEFERRED",3],
  ["contribution.status.fixture.read","contribution-status-fixture/0.1","M08.5","SYNTHETIC_HTTP_REPLAY","PRIVATE_READ_DEFERRED",3],
].map(row=>Object.freeze(row)));

const gates=()=>({
  m08_local_integration:"CANDIDATE_ONLY",m09_live_read:"NOT_RUN",
  private_status_read:"NOT_AUTHORIZED",protected_qualification:"NOT_RUN",
  independent_evidence_qualification:"NOT_RUN",m07_release_attestation:"DEFERRED",
  publication:"NOT_AUTHORIZED",deployment:"NOT_AUTHORIZED"
});
const rows=()=>expected.map(([module_id,profile_id,stage,local_mode,m09_scope])=>({
  module_id,profile_id,stage,local_mode,m09_scope,authority:"UNVERIFIED",
  live_execution:"NOT_RUN",independent_evidence_qualification:"NOT_RUN"
}));
function checkInventory(suite){
  const catalog=read("manifests/module-discovery.generated.json"),inventory=read("docs/m06/repository-map.generated.json");
  const schemas=read("schema/ams/v0.1/registry.json");
  const manifestIds=expected.map(x=>x[0]).sort(),profiles=expected.map(x=>x[1]).sort();
  need(equal([...SUPPORTED_PROFILES].sort(),profiles)&&schemas.records.length===40,"PROFILE_INVENTORY");
  need(catalog.authority==="UNVERIFIED"&&catalog.scope==="SYNTHETIC_REFERENCE_METADATA_ONLY"&&
    inventory.authority==="UNVERIFIED"&&inventory.scope==="PRIVATE_REFERENCE_INVENTORY"&&inventory.module_count===11&&
    equal(catalog.modules.map(m=>m.module.module_id).sort(),manifestIds)&&equal(inventory.modules.map(m=>m.module.module_id).sort(),manifestIds)&&
    equal(suite.registry.core.modules.slice().sort(),manifestIds),"MODULE_INVENTORY");
  need(equal(catalog.profile_descriptors,profiles.map(getProfileDescriptor)),"PROFILE_DESCRIPTOR_DRIFT");
  const cases=Object.values(suite.cases);
  need(cases.length===expected.length&&new Set(cases.map(c=>c.request.binding.run_id)).size===expected.length,"RUN_INVENTORY");
  for(const [id,profile,,mode] of expected){
    const row=catalog.modules.find(m=>m.module.module_id===id),c=cases.find(c=>c.request.module_id===id);
    const contract=c?.host.contract;
    need(row?.authority==="UNVERIFIED"&&row.reference_status==="SYNTHETIC_REFERENCE"&&row.module_type==="READ_ONLY"&&
      equal(row.supported_profiles,[profile])&&row.operations.every(x=>x.side_effect==="NONE")&&
      c?.request.binding.profile_id===profile&&contract?.profile_id===profile&&contract.safety.default_policy==="DENY"&&
      contract.safety.operations.every(o=>equal(o.allowed_side_effects,["NONE"])),"MODULE_POLICY");
    if(mode!=="SYNTHETIC_RPC_ROUTE"){
      need(row.operations.every(o=>o.category==="LOCAL")&&contract.budget.hard_max_rpc_dispatch_attempts===0&&
        contract.budget.hard_max_dispatch_attempts===(id==="fixture.record.inspect"?2:1)&&
        contract.budget.operations.length===(id==="fixture.record.inspect"?2:1)&&
        contract.budget.operations.every(o=>o.max_attempts_per_call===1&&o.max_retries_per_call===0),"LOCAL_BUDGET");
    }else{
      need(contract.budget.hard_max_dispatch_attempts===5&&contract.budget.hard_max_rpc_dispatch_attempts===4&&
        contract.budget.operations.length===4,"RPC_FIXTURE_BUDGET");
    }
  }
  return cases;
}

export async function checkM08Integration(){
  checkModuleMap(renderModuleMap());
  const suite=createReferenceFixtureSuite();
  checkInventory(suite);
  const check=await checkReferenceFixtureSuite(suite);
  need(check.status==="PASS"&&check.module_count===11&&check.executed_modules===0&&check.authority==="UNVERIFIED"&&
    check.production_operations===0&&equal(suite.selections(),{inspector:0,record:0}),"ADMISSION_CHECK");
  return {status:"PASS",stage:"M08.6",mode:"CHECK_ONLY",module_count:11,schema_count:40,executed_modules:0,
    authority:"UNVERIFIED",production_operations:0,external_network_calls:0,gates:gates(),modules:rows()};
}

async function rejectionMatrix(){
  const suite=createReferenceFixtureSuite(),cases=checkInventory(suite);
  const denied={cross_module:0,cross_host:0,cross_binding:0,invalid_input:0,wrong_version:0,expired:0,unknown_module:0};
  const expect=async(request,host,code,key)=>{
    const r=await suite.registry.core.run(request,host);
    need((r.status==="INVALID"||r.status==="UNSUPPORTED")&&r.code===code&&r.authority==="UNVERIFIED"&&
      r.observations.length===0&&!Object.hasOwn(r,"value")&&!Object.hasOwn(r,"refs")&&!Object.hasOwn(r,"receipt")&&
      !Object.hasOwn(r,"verdict"),"DENIAL_MATRIX");
    denied[key]++;
  };
  for(const a of cases){
    for(const b of cases){
      if(a===b)continue;
      await expect({...a.request,module_id:b.request.module_id},a.host,"UNSUPPORTED_PROFILE","cross_module");
      await expect(a.request,b.host,"APPROVAL_MISMATCH","cross_host");
      await expect({...a.request,binding:b.request.binding},a.host,"UNSUPPORTED_PROFILE","cross_binding");
    }
    await expect({...a.request,input:{...a.request.input,unexpected_m08:true}},a.host,"INPUT_MISMATCH","invalid_input");
    await expect({...a.request,module_version:"9.0.0"},a.host,"MODULE_MISMATCH","wrong_version");
    await expect(a.request,{...a.host,now:()=>Date.parse(a.host.start.deadline)},"DEADLINE_EXCEEDED","expired");
    await expect({...a.request,module_id:"unknown.m08.module"},a.host,"UNSUPPORTED_MODULE","unknown_module");
  }
  need(equal(denied,{cross_module:110,cross_host:110,cross_binding:110,invalid_input:11,wrong_version:11,expired:11,unknown_module:11})&&
    equal(suite.selections(),{inspector:0,record:0}),"DENIAL_COUNT");
  return denied;
}

export async function runM08Integration(){
  const check=await checkM08Integration();
  const report=await runReferenceFixtureSuite();
  need(report.status==="PASS"&&report.mode==="SYNTHETIC_LOCAL_VERTICAL"&&report.authority==="UNVERIFIED"&&
    report.protected_qualification==="NOT_RUN"&&report.production_operations===0&&report.modules.length===11,"VERTICAL_STATUS");
  const modules=rows();
  for(let i=0;i<expected.length;i++){
    const [id,profile,,,,observations]=expected[i],r=report.modules[i];
    need(r.module_id===id&&r.profile_id===profile&&r.observations===observations&&r.status==="UNVERIFIED_RESULT"&&
      r.authority==="UNVERIFIED"&&r.independent_evidence_qualification==="NOT_RUN","VERTICAL_MODULE");
    modules[i]={...modules[i],result_status:r.status,observations};
  }
  const denied=await rejectionMatrix();
  // Redacted report: no input/result values, receipt IDs, task/run IDs, capability key or private paths.
  return {...check,mode:"SYNTHETIC_INTEGRATION",executed_modules:11,observations:modules.reduce((n,m)=>n+m.observations,0),denied,
    denied_total:Object.values(denied).reduce((a,b)=>a+b,0),modules};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{
    need(process.argv.length===3&&["--check","--run"].includes(process.argv[2]),"USAGE");
    console.log(JSON.stringify(process.argv[2]==="--check"?await checkM08Integration():await runM08Integration()));
  }catch(e){console.error("M08 INTEGRATION STOP: "+(/^[A-Z_]+$/.test(e?.message)?e.message:"INTEGRATION_FAILED"));process.exitCode=2;}
}
