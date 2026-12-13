import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { createApprovedModuleRegistry } from "#aisn/core";
import { createSolanaInspectorAdapter } from "../packages/modules/solana-inspect/dist/index.js";
import { createReferenceFixtureSuite, checkReferenceFixtureSuite, runReferenceFixtureSuite } from "../scripts/reference-vertical.mjs";
import { issuedCase, inspectorFixture, genesisStep, accountStep, rawAccount } from "./t2/fixtures.mjs";
import { system } from "./fixtures/rpc.mjs";

test("M06.5-01 exact catalog and admission without execution; unknown routes fail closed", async () => {
  const suite = createReferenceFixtureSuite();
  assert.deepEqual(await checkReferenceFixtureSuite(suite), {status:"PASS",module_count:11,executed_modules:0,authority:"UNVERIFIED",production_operations:0});
  const {request,host} = suite.cases.inspector;
  for (const [change,code] of [
    [{module_id:"unknown.module"},"UNSUPPORTED_MODULE"],
    [{module_version:"9.0.0"},"MODULE_MISMATCH"],
    [{binding:{...request.binding,run_id:"foreign.run"}},"RUN_MISMATCH"],
    [{binding:{...request.binding,module_digest:"0".repeat(64)}},"MODULE_MISMATCH"],
  ]) {
    const result = await suite.registry.core.run({...request,...change},host);
    assert.equal(result.code,code); assert.equal(result.authority,"UNVERIFIED");
    assert.equal(result.observations.length,0); assert.ok(!Object.hasOwn(result,"value"));
  }
  assert.deepEqual(suite.selections(),{inspector:0,record:0});
});

test("M06.5-02 full legacy/modular vertical with eleven independent profiles, no authority escalation", async () => {
  const report = await runReferenceFixtureSuite();
  assert.equal(report.status,"PASS"); assert.equal(report.authority,"UNVERIFIED");
  assert.deepEqual(report.legacy,{schema_version:1,inspect_rpc_calls:2,protocol_info_rpc_calls:0,account_slot:741});
  assert.deepEqual(report.modules.map(m=>m.module_id),["solana.account.inspect","fixture.record.inspect","fixture.catalog.lookup","protocol.metadata.info","solana.self-test.fixture.verify","solana.token.mint.fixture.inspect","solana.token.account.fixture.inspect","solana.program.fixture.inspect","solana.transaction.fixture.inspect","solana.sponsor.status.fixture.read","contribution.status.fixture.read"]);
  assert.deepEqual(report.modules.map(m=>m.observations),[9,3,3,3,3,3,3,3,3,3,3]);
  assert.equal(new Set(report.modules.map(m=>m.profile_id)).size,11);
  assert.equal(new Set(report.modules.map(m=>m.run_id)).size,11);
  assert.ok(report.modules.every(m=>m.status==="UNVERIFIED_RESULT"&&m.authority==="UNVERIFIED"&&m.independent_evidence_qualification==="NOT_RUN"));
  assert.equal(report.protected_qualification,"NOT_RUN"); assert.equal(report.production_operations,0);
});

test("M06.5-03 a retry uses the successful account response slot, not failed response or fabricated pin", async () => {
  const issued=issuedCase();
  const prior=accountStep(2,system,12), successful=accountStep(3,system,987);
  const run=async(steps)=>{
    const adapter=createSolanaInspectorAdapter(issued.host.manifest,()=>inspectorFixture(issued,steps));
    return createApprovedModuleRegistry([{approvedManifest:issued.host.manifest,adapter}]).core.run(issued.request,issued.host);
  };
  const failed=rawAccount(prior.reply.bytes,prior.reply.pin,503);
  const ok=await run([genesisStep(),failed,successful]);
  assert.equal(ok.status,"UNVERIFIED_RESULT"); assert.equal(ok.value.context_slot,987);
  assert.equal(ok.refs[0].content_digest,successful.reply.digest);
  assert.notEqual(ok.refs[0].content_digest,prior.reply.digest);
  const bad=await run([genesisStep(),failed,rawAccount(successful.reply.bytes,{...successful.reply.pin,slot:12})]);
  assert.equal(bad.code,"UNCORRELATED_OBSERVATION"); assert.equal(bad.authority,"UNVERIFIED");
  assert.ok(!Object.hasOwn(bad,"value"));
  assert.ok(!bad.observations.some(e=>e.operation_kind==="result.resolve"&&e.event_kind==="DISPATCH"));
});

test("M06.5-04 fixed vertical runs with network imports and global fetch forbidden", () => {
  const code=String.raw`import { registerHooks } from 'node:module';
    registerHooks({resolve(s,c,n){const r=n(s,c);if(/^(node:)?(http|https|net|tls|dgram|dns)(\/|$)/.test(r.url))throw new Error('NETWORK_IMPORT');return r;}});
    globalThis.fetch=()=>{throw new Error('NETWORK_FETCH');};
    const {runReferenceFixtureSuite}=await import('./scripts/reference-vertical.mjs');
    console.log(JSON.stringify(await runReferenceFixtureSuite()));`;
  const r=spawnSync(process.execPath,["--input-type=module","-e",code],{cwd:new URL("../",import.meta.url),encoding:"utf8",timeout:30000});
  assert.ifError(r.error); assert.equal(r.status,0,r.stderr);
  assert.equal(JSON.parse(r.stdout).production_operations,0);
});
