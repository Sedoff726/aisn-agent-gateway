import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { describeModuleManifest, createApprovedModuleRegistry, ModuleRegistryError } from "../packages/core/dist/index.js";
import { createSolanaInspectorAdapter } from "../packages/modules/solana-inspect/dist/index.js";
import { createFixtureRecordAdapter } from "../packages/modules/fixture-record/dist/index.js";
import { createFixtureCatalogAdapter, MODULE_ID, PROFILE_ID } from "../packages/modules/fixture-catalog/dist/index.js";
import { createReferenceFixtureSuite } from "../scripts/reference-vertical.mjs";
import { createLocalFixtureApproval, fixtureSourceDigest } from "../packages/mdk/local-fixture.mjs";
import { issuedCase } from "./t2/fixtures.mjs";
import { renderModuleMap, checkModuleMap } from "../scripts/generate-module-map.mjs";
const root=new URL("../",import.meta.url), cwd=fileURLToPath(root);
const internalPath="docs/m06/repository-map.generated.json", publicPath="manifests/module-discovery.generated.json";
const read=(path)=>readFileSync(new URL(path,root));
const sha=(bytes)=>createHash("sha256").update(bytes).digest("hex");
const child=(args)=>{const r=spawnSync(process.execPath,args,{cwd,encoding:"utf8",timeout:30_000,maxBuffer:1_048_576});assert.ifError(r.error);return r;};

test("M06.4-01 deterministic generated maps, exact byte check and read-only stale map rejection",()=>{
  const one=renderModuleMap(),two=renderModuleMap();
  assert.deepEqual([...one],[...two]); assert.equal(one.size,2);
  checkModuleMap(one); assert.throws(()=>checkModuleMap(one,(p)=>p===internalPath?"stale\n":read(p).toString("utf8")),/MODULE_MAP_DRIFT/);
  const before=[...one.keys()].map((p)=>[sha(read(p)),statSync(new URL(p,root)).mtimeMs]);
  const r=child(["scripts/generate-module-map.mjs","--check"]);
  assert.equal(r.status,0,r.stderr); assert.equal(JSON.parse(r.stdout).executed_modules,0);
  assert.deepEqual([...one.keys()].map((p)=>[sha(read(p)),statSync(new URL(p,root)).mtimeMs]),before);
});

test("M06.4-02 map generation does not import module adapters or network transports",()=>{
  const script=String.raw`import { registerHooks } from 'node:module';
    const hook=registerHooks({resolve(specifier,context,nextResolve){const r=nextResolve(specifier,context);
      if(r.url.includes('/packages/modules/') || /^(node:)?(http|https|net|tls|dgram|dns)(\/|$)/.test(r.url))throw new Error('FORBIDDEN_IMPORT');return r;}});
    globalThis.fetch=()=>{throw new Error('FORBIDDEN_NETWORK');};
    const {renderModuleMap,checkModuleMap}=await import('./scripts/generate-module-map.mjs');checkModuleMap(renderModuleMap());hook.deregister();console.log('OFFLINE_MAP_OK');`;
  const r=child(["--input-type=module","-e",script]); assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/OFFLINE_MAP_OK/);
});

test("M06.4-03 public catalog is the exact runtime projection and no private configuration or paths",()=>{
  const inspector=issuedCase(), record=issuedCase("record");
  const catalog= createLocalFixtureApproval({moduleId:MODULE_ID,profileId:PROFILE_ID,moduleDigest:fixtureSourceDigest(read("packages/modules/fixture-catalog/src/index.ts")),input:{item_code:"item-alpha"}});
  let calls=0;
  const registry=createApprovedModuleRegistry([
    {approvedManifest:inspector.host.manifest,adapter:createSolanaInspectorAdapter(inspector.host.manifest,()=>{calls++;throw new Error("not invoked");})},
    {approvedManifest:record.host.manifest,adapter:createFixtureRecordAdapter(record.host.manifest,()=>{calls++;throw new Error("not invoked");})},
    {approvedManifest:catalog.host.manifest,adapter:createFixtureCatalogAdapter(catalog.host.manifest,catalog.route)},
  ]);
  const bytes=read(publicPath).toString("utf8"), data=JSON.parse(bytes);
  assert.equal(data.authority,"UNVERIFIED"); assert.equal(data.scope,"SYNTHETIC_REFERENCE_METADATA_ONLY");
  assert.equal(data.profile_descriptors.length,11); assert.ok(data.modules.every((m)=>m.reference_status==="SYNTHETIC_REFERENCE"));
  assert.deepEqual(data.modules.map(({reference_status,...m})=>m),createReferenceFixtureSuite().registry.discovery);
  assert.deepEqual(registry.discovery,createReferenceFixtureSuite().registry.discovery.filter(m=>!["protocol.metadata.info","solana.self-test.fixture.verify","solana.token.mint.fixture.inspect","solana.token.account.fixture.inspect","solana.program.fixture.inspect","solana.transaction.fixture.inspect","solana.sponsor.status.fixture.read","contribution.status.fixture.read"].includes(m.module.module_id)));
  assert.equal(calls,0);
  for(const name of ["path","source_files","adapter_entrypoint","default_policy","boundary_ids","source_id","destination_id","verifier","retention","dependencies","provenance","description","execute","registry","signature_hex","key_id","principal_id"])assert.ok(!bytes.includes(`"${name}"`),name);
  assert.ok(!bytes.includes("cd".repeat(32)));
  assert.doesNotMatch(bytes,/https?:\/\/|\/home\/|\.env|private\/observatory|api-key/i);
  const privateManifest=structuredClone(inspector.host.manifest);privateManifest.description="SECRET_SYNTHETIC_MARKER";
  const projected=describeModuleManifest(privateManifest);assert.ok(Object.isFrozen(projected));assert.ok(!JSON.stringify(projected).includes("SECRET_SYNTHETIC_MARKER"));
  privateManifest.supported_profiles[0]="unknown/0.1";
  assert.throws(()=>describeModuleManifest(privateManifest),(e)=>e instanceof ModuleRegistryError&&e.code==="UNSUPPORTED_PROFILE");
});

test("M06.4-04 internal map resolves only reviewed relative paths and exact schema/source/dependency pins",()=>{
  const data=JSON.parse(read(internalPath)); const publicData=JSON.parse(read(publicPath));
  assert.equal(data.module_count,11);assert.equal(data.authority,"UNVERIFIED");
  assert.deepEqual(data.modules.map((m)=>m.module),publicData.modules.map((m)=>m.module));
  const files=[data.schema_registry,...data.tooling,data.dependencies.lock,...data.dependencies.notices];
  for(const m of data.modules) {
    assert.ok(m.source_files.some((f)=>f.path===m.adapter_entrypoint));
    files.push(...m.source_files,...m.manifest_sources,m.build_config,...m.schema_files,...m.tests,...m.documentation);
  }
  for(const row of files) {
    assert.match(row.path,/^(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+$/);assert.ok(!row.path.split("/").includes(".."));
    assert.equal(sha(read(row.path)),row.sha256,row.path);
  }
  assert.equal(data.dependencies.assessment,"LOCK_METADATA_ONLY");
  assert.equal(data.dependencies.declared.length,4);assert.ok(data.dependencies.declared.every((x)=>x.version&&x.license));
  assert.equal(data.dependencies.license_classes.reduce((a,x)=>a+x.count,0),data.dependencies.locked_package_count);
});
