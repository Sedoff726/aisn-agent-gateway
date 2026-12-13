import assert from "node:assert/strict";
import {test} from "node:test";
import {readFileSync,statSync} from "node:fs";
import {spawnSync} from "node:child_process";
import {checkM08Integration,runM08Integration} from "../scripts/m08-integration.mjs";
const root=new URL("../",import.meta.url);
const child=args=>spawnSync(process.execPath,args,{cwd:root,encoding:"utf8",timeout:30000,maxBuffer:1048576});
const ids=["solana.account.inspect","fixture.record.inspect","fixture.catalog.lookup","protocol.metadata.info",
  "solana.self-test.fixture.verify","solana.token.mint.fixture.inspect","solana.token.account.fixture.inspect",
  "solana.program.fixture.inspect","solana.transaction.fixture.inspect","solana.sponsor.status.fixture.read","contribution.status.fixture.read"];
const assertGates=r=>{
  assert.equal(r.authority,"UNVERIFIED");assert.equal(r.production_operations,0);assert.equal(r.external_network_calls,0);
  assert.deepEqual(r.gates,{m08_local_integration:"CANDIDATE_ONLY",m09_live_read:"NOT_RUN",private_status_read:"NOT_AUTHORIZED",
    protected_qualification:"NOT_RUN",independent_evidence_qualification:"NOT_RUN",m07_release_attestation:"DEFERRED",
    publication:"NOT_AUTHORIZED",deployment:"NOT_AUTHORIZED"});
  assert.ok(r.modules.every(m=>m.authority==="UNVERIFIED"&&m.live_execution==="NOT_RUN"&&m.independent_evidence_qualification==="NOT_RUN"));
  assert.deepEqual(r.modules.map(m=>m.module_id),ids);
};
test("M08.6-01 check is deterministic, read-only, exact inventory, no execution or authority",async()=>{
  const paths=["manifests/module-discovery.generated.json","docs/m06/repository-map.generated.json","schema/ams/v0.1/registry.json"];
  const snapshot=()=>paths.map(p=>{const f=new URL(p,root);return [readFileSync(f,"utf8"),statSync(f).mtimeMs];});
  const before=snapshot(),a=await checkM08Integration(),b=await checkM08Integration();
  assert.deepEqual(a,b);assert.deepEqual(snapshot(),before);
  assert.equal(a.status,"PASS");assert.equal(a.mode,"CHECK_ONLY");assert.equal(a.module_count,11);assert.equal(a.schema_count,40);
  assert.equal(a.executed_modules,0);assert.ok(a.modules.every(m=>!Object.hasOwn(m,"result_status")));assertGates(a);
});
test("M08.6-02 all eleven positive paths and 374 isolated denial cases, no output secrets",async()=>{
  const r=await runM08Integration();assert.equal(r.status,"PASS");assert.equal(r.executed_modules,11);assert.equal(r.observations,39);
  assert.deepEqual(r.modules.map(m=>m.observations),[9,3,3,3,3,3,3,3,3,3,3]);
  assert.ok(r.modules.every(m=>m.result_status==="UNVERIFIED_RESULT"));
  assert.deepEqual(r.denied,{cross_module:110,cross_host:110,cross_binding:110,invalid_input:11,wrong_version:11,expired:11,unknown_module:11});
  assert.equal(r.denied_total,374);assertGates(r);
  const bytes=JSON.stringify(r);
  for(const key of ["value","receipt_id","run_id","task_id","fixture_digest","submission_key","signature","wallet","refs","input","verdict","receipt"])
    assert.ok(!bytes.includes('"'+key+'"'),key);
  assert.ok(!bytes.includes("cd".repeat(32)));assert.ok(!bytes.includes("ab".repeat(32)));
  assert.doesNotMatch(bytes,/https?:\/\/|\/home\/|\/workspace\//);
});
test("M08.6-03 entire closure can run with network imports and global fetch forbidden",()=>{
  const code=String.raw`import {registerHooks} from 'node:module';
    registerHooks({resolve(s,c,n){const r=n(s,c);if(/^(node:)?(http|https|net|tls|dgram|dns)(\/|$)/.test(r.url))throw new Error('NETWORK_IMPORT');return r;}});
    globalThis.fetch=()=>{throw new Error('NETWORK_FETCH');};
    const {runM08Integration}=await import('./scripts/m08-integration.mjs');console.log(JSON.stringify(await runM08Integration()));`;
  const r=child(["--input-type=module","-e",code]);assert.ifError(r.error);assert.equal(r.status,0,r.stderr);
  const parsed=JSON.parse(r.stdout);assert.equal(parsed.denied_total,374);assertGates(parsed);
});
test("M08.6-04 command rejects unknown flags and no auto-deploy; public/private boundaries are distinct",()=>{
  const wrong=child(["scripts/m08-integration.mjs","--live"]);assert.ifError(wrong.error);assert.equal(wrong.status,2);assert.match(wrong.stderr,/USAGE/);assert.equal(wrong.stdout,"");
  const check=child(["scripts/m08-integration.mjs","--check"]);assert.ifError(check.error);assert.equal(check.status,0,check.stderr);
  const r=JSON.parse(check.stdout);assertGates(r);
  assert.equal(r.modules.filter(m=>m.m09_scope==="PUBLIC_READ_CANDIDATE").length,6);
  assert.equal(r.modules.filter(m=>m.m09_scope==="LOCAL_ONLY").length,3);
  assert.deepEqual(r.modules.filter(m=>m.m09_scope==="PRIVATE_READ_DEFERRED").map(m=>m.module_id),ids.slice(-2));
});
