// Build-time inventory of explicitly reviewed synthetic reference modules.
// Never load an adapter, scan arbitrary repository paths or publish anything.
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { AMS_VERSION, getProfileDescriptor } from "#aisn/ams";
import { describeModuleManifest } from "#aisn/core";
import { createLocalFixtureApproval, fixtureSourceDigest } from "../packages/mdk/local-fixture.mjs";
import { SELF_TEST_FIXTURE_PATH, selfTestFixtureInput } from "../packages/mdk/self-test-fixture.mjs";
import { TOKEN_MINT_FIXTURE_PATH, tokenMintFixtureInput } from "../packages/mdk/token-mint-fixture.mjs";
import { TOKEN_ACCOUNT_FIXTURE_PATH, tokenAccountFixtureInput } from "../packages/mdk/token-account-fixture.mjs";
import { PROGRAM_FIXTURE_PATH, programFixtureInput } from "../packages/mdk/program-fixture.mjs";
import { TRANSACTION_FIXTURE_PATH, transactionFixtureInput } from "../packages/mdk/transaction-fixture.mjs";
import { SPONSOR_STATUS_FIXTURE_PATH, sponsorStatusInput } from "../packages/mdk/sponsor-status-fixture.mjs";
import { CONTRIBUTION_STATUS_FIXTURE_PATH, contributionStatusInput } from "../packages/mdk/contribution-status-fixture.mjs";
import { referenceSourcePin } from "../packages/mdk/reference-source.mjs";
import { solanaFixture, neutralFixture } from "../tests/ams/fixtures.mjs";
import { renderAmsSchemas } from "./generate-ams-schemas.mjs";
import { renderDiscovery } from "./generate-discovery.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const PUBLIC = "manifests/module-discovery.generated.json";
const INTERNAL = "docs/m06/repository-map.generated.json";
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const json = (value) => JSON.stringify(value, null, 2) + "\n";
const byId = (a,b) => a < b ? -1 : a > b ? 1 : 0;
function need(condition, code) { if (!condition) throw new Error(code); }
function checkedPath(path, allowMissing = false) {
  const parts = path.split("/");
  need(parts.every((part) => part && part !== "." && part !== ".." && /^[A-Za-z0-9._-]+$/.test(part)), "UNSAFE_MAP_PATH");
  let target = ROOT;
  for (let i=0;i<parts.length;i++) {
    target=join(target,parts[i]);
    let st;
    try { st=lstatSync(target); } catch(error) {
      if (allowMissing && i===parts.length-1 && error.code==="ENOENT") return target;
      throw error;
    }
    need(!st.isSymbolicLink() && (i===parts.length-1 ? st.isFile() && st.size<=4*1024*1024 : st.isDirectory()), "UNSAFE_MAP_PATH");
  }
  return target;
}
const read = (path) => readFileSync(checkedPath(path));
const text = (path) => read(path).toString("utf8");
const record = (path) => ({path,sha256:sha(read(path))});
const records = (paths) => [...new Set(paths)].sort(byId).map(record);

function checkExistingArtifacts() {
  const {files,constants}=renderAmsSchemas();
  const directory="schema/ams/v0.1/";
  checkedPath(directory+"registry.json");
  need(readdirSync(join(ROOT,directory)).sort(byId).join("\0")===[...files.keys()].sort(byId).join("\0"),"AMS_ARTIFACT_DRIFT");
  for (const [file,body] of files) need(text(directory+file)===body,"AMS_ARTIFACT_DRIFT");
  need(text("packages/ams/src/schema-digests.generated.ts")===constants,"AMS_ARTIFACT_DRIFT");
  // The old public discovery still uses its existing generator, untouched.
  for (const p of ["manifests/capabilities.json","manifests/funding.exp002.devnet.json","package.json","packages/sdk/package.json","manifests/manifest.json"]) read(p);
  try { need(text("packages/sdk/src/discovery.generated.ts")===renderDiscovery(),"LEGACY_DISCOVERY_DRIFT"); }
  catch { throw new Error("LEGACY_DISCOVERY_DRIFT"); }
  return JSON.parse(files.get("registry.json"));
}

const fixed = [
  { id:"solana.account.inspect", folder:"solana-inspect", manifest:()=>solanaFixture().manifest,
    source:["packages/modules/solana-inspect/src/index.ts","packages/modules/solana-inspect/src/rpc-fixture.ts"],
    manifestSources:["tests/ams/fixtures.mjs","tests/t2/fixtures.mjs"], tests:["tests/core-inspector.test.mjs","tests/module-registry.test.mjs","tests/reference-vertical.test.mjs"],
    docs:["docs/ams/MODULE_AUTHOR_QUICKSTART.md","docs/m06/M06_MODULE_REGISTRY.md"], algorithm:"T2_PATH_NUL_SHA256" },
  { id:"fixture.record.inspect", folder:"fixture-record", manifest:()=>neutralFixture().manifest,
    source:["packages/modules/fixture-record/src/index.ts"],
    manifestSources:["tests/ams/fixtures.mjs","tests/t2/fixtures.mjs"], tests:["tests/core-inspector.test.mjs","tests/module-registry.test.mjs","tests/reference-vertical.test.mjs"],
    docs:["docs/ams/MODULE_AUTHOR_QUICKSTART.md","docs/m06/M06_MODULE_REGISTRY.md"], algorithm:"T2_PATH_NUL_SHA256" },
  { id:"fixture.catalog.lookup", folder:"fixture-catalog", profile:"fixture-catalog-lookup/0.1",
    source:["packages/modules/fixture-catalog/src/index.ts"], manifestSources:["packages/mdk/local-fixture.mjs","packages/modules/fixture-catalog/demo.mjs"],
    tests:["tests/mdk-catalog.test.mjs","tests/mdk-scaffold.test.mjs","tests/reference-vertical.test.mjs"], docs:["docs/m06/M06_MDK_CATALOG_FIXTURE.md","docs/m06/M06_MDK_DEVELOPER_GUIDE.md"], algorithm:"SINGLE_SOURCE_SHA256" },
  { id:"protocol.metadata.info", folder:"protocol-info", profile:"protocol-metadata/0.1",
    input:{network:"solana-devnet"}, source:["packages/modules/protocol-info/src/index.ts"],
    manifestSources:["packages/mdk/local-fixture.mjs","scripts/reference-vertical.mjs"],
    tests:["tests/protocol-info-module.test.mjs","tests/reference-vertical.test.mjs"],
    docs:["docs/m08/M08_1_PROTOCOL_INFO.md"], algorithm:"SINGLE_SOURCE_SHA256" },
  { id:"solana.self-test.fixture.verify", folder:"verify-self-test", profile:"self-test-fixture-verify/0.1",
    input:()=>selfTestFixtureInput(read(SELF_TEST_FIXTURE_PATH)), source:["packages/modules/verify-self-test/src/index.ts"],
    manifestSources:["packages/mdk/local-fixture.mjs","packages/mdk/self-test-fixture.mjs",SELF_TEST_FIXTURE_PATH,"scripts/reference-vertical.mjs"],
    tests:["tests/self-test-module.test.mjs","tests/self-test.test.mjs","tests/reference-vertical.test.mjs"],
    docs:["docs/m08/M08_2_VERIFY_SELF_TEST.md"], algorithm:"SINGLE_SOURCE_SHA256" },
  { id:"solana.token.mint.fixture.inspect", folder:"token-mint", profile:"spl-token-mint-fixture/0.1",
    input:()=>tokenMintFixtureInput(read(TOKEN_MINT_FIXTURE_PATH)), source:["packages/modules/token-mint/src/index.ts"],
    manifestSources:["packages/mdk/local-fixture.mjs","packages/mdk/token-mint-fixture.mjs",TOKEN_MINT_FIXTURE_PATH,"scripts/reference-vertical.mjs"],
    tests:["tests/token-mint-module.test.mjs","tests/sdk.test.mjs","tests/reference-vertical.test.mjs"],
    docs:["docs/m08/M08_3A_TOKEN_MINT.md"], algorithm:"SINGLE_SOURCE_SHA256" },
  { id:"solana.token.account.fixture.inspect", folder:"token-account", profile:"spl-token-account-fixture/0.1",
    input:()=>tokenAccountFixtureInput(read(TOKEN_ACCOUNT_FIXTURE_PATH)), source:["packages/modules/token-account/src/index.ts"],
    manifestSources:["packages/mdk/local-fixture.mjs","packages/mdk/token-account-fixture.mjs",TOKEN_ACCOUNT_FIXTURE_PATH,"scripts/reference-vertical.mjs"],
    tests:["tests/token-account-module.test.mjs","tests/sdk.test.mjs","tests/reference-vertical.test.mjs"],
    docs:["docs/m08/M08_3B_TOKEN_ACCOUNT.md"], algorithm:"SINGLE_SOURCE_SHA256" },
  { id:"solana.program.fixture.inspect", folder:"program", profile:"solana-program-fixture/0.1",
    input:()=>programFixtureInput(read(PROGRAM_FIXTURE_PATH)), source:["packages/modules/program/src/index.ts"],
    manifestSources:["packages/mdk/local-fixture.mjs","packages/mdk/program-fixture.mjs",PROGRAM_FIXTURE_PATH,"scripts/reference-vertical.mjs"],
    tests:["tests/program-module.test.mjs","tests/sdk.test.mjs","tests/reference-vertical.test.mjs"],
    docs:["docs/m08/M08_3C_PROGRAM.md"], algorithm:"SINGLE_SOURCE_SHA256" },
  { id:"solana.transaction.fixture.inspect", folder:"transaction", profile:"solana-transaction-fixture/0.1",
    input:()=>transactionFixtureInput(read(TRANSACTION_FIXTURE_PATH)), source:["packages/modules/transaction/src/index.ts"],
    manifestSources:["packages/mdk/local-fixture.mjs","packages/mdk/transaction-fixture.mjs",TRANSACTION_FIXTURE_PATH,"scripts/reference-vertical.mjs"],
    tests:["tests/transaction-module.test.mjs","tests/sdk.test.mjs","tests/reference-vertical.test.mjs"],
    docs:["docs/m08/M08_3D_TRANSACTION.md"], algorithm:"SINGLE_SOURCE_SHA256" },
  { id:"solana.sponsor.status.fixture.read", folder:"sponsor-status", profile:"sponsor-status-fixture/0.1",
    input:()=>sponsorStatusInput(read(SPONSOR_STATUS_FIXTURE_PATH)), source:["packages/modules/sponsor-status/src/index.ts"],
    manifestSources:["packages/mdk/local-fixture.mjs","packages/mdk/sponsor-status-fixture.mjs",SPONSOR_STATUS_FIXTURE_PATH,"packages/sponsor/client.mjs","packages/sponsor/wire.mjs","packages/sponsor/manifest.mjs","scripts/reference-vertical.mjs"],
    tests:["tests/sponsor-status-module.test.mjs","tests/exp002-sponsor.test.mjs","tests/reference-vertical.test.mjs"],
    docs:["docs/m08/M08_4_SPONSOR_STATUS.md"], algorithm:"SINGLE_SOURCE_SHA256" },
  { id:"contribution.status.fixture.read", folder:"contribution-status", profile:"contribution-status-fixture/0.1",
    input:()=>contributionStatusInput(read(CONTRIBUTION_STATUS_FIXTURE_PATH)), source:["packages/modules/contribution-status/src/index.ts"],
    manifestSources:["packages/mdk/local-fixture.mjs","packages/mdk/contribution-status-fixture.mjs",CONTRIBUTION_STATUS_FIXTURE_PATH,"packages/contribution/handler.mjs","packages/contribution/contract.mjs","packages/contribution/patch-policy.mjs","packages/contribution/status-hints.mjs","scripts/reference-vertical.mjs"],
    tests:["tests/contribution-status-module.test.mjs","tests/contribution.test.mjs","tests/reference-vertical.test.mjs"],
    docs:["docs/m08/M08_5_CONTRIBUTION_STATUS.md"], algorithm:"SINGLE_SOURCE_SHA256" },
];

function dependencyInventory() {
  const pkg=JSON.parse(text("package.json")), lock=JSON.parse(text("package-lock.json"));
  const declared=[];
  for (const [field,kind] of [["dependencies","runtime"],["devDependencies","development"]]) {
    const versions=pkg[field]??{};
    need(json(Object.entries(versions).sort())===json(Object.entries(lock.packages[""][field]??{}).sort()),"DEPENDENCY_LOCK_MISMATCH");
    for (const name of Object.keys(versions).sort(byId)) {
      const p=lock.packages[`node_modules/${name}`];
      need(p && p.version===versions[name] && typeof p.license==="string" && p.license.length>0,"DEPENDENCY_PIN_OR_LICENSE_MISSING");
      declared.push({name,kind,version:p.version,license:p.license});
    }
  }
  const locked=Object.entries(lock.packages).filter(([path,p])=>path.startsWith("node_modules/")&&!p.link);
  const counts=new Map();
  for (const [,p] of locked) {
    need(typeof p.version==="string" && typeof p.license==="string" && p.license.length>0,"DEPENDENCY_PIN_OR_LICENSE_MISSING");
    counts.set(p.license,(counts.get(p.license)??0)+1);
  }
  return {lock:record("package-lock.json"),declared,locked_package_count:locked.length,
    license_classes:[...counts].sort(([a],[b])=>byId(a,b)).map(([license,count])=>({license,count})),
    notices:records(["LICENSE","THIRD_PARTY_NOTICES.md"]),assessment:"LOCK_METADATA_ONLY"};
}

export function renderModuleMap() {
  const schema=checkExistingArtifacts();
  const catalog=[], inventory=[], profiles=new Set();
  for (const spec of [...fixed].sort((a,b)=>byId(a.id,b.id))) {
    const pin=spec.algorithm==="T2_PATH_NUL_SHA256" ? referenceSourcePin(spec.source,read) : fixtureSourceDigest(read(spec.source[0]));
    let manifest;
    if (spec.manifest) {
      manifest=spec.manifest(); manifest.module.module_digest=pin;
    } else {
      manifest=createLocalFixtureApproval({moduleId:spec.id,moduleDigest:pin,profileId:spec.profile,input:typeof spec.input==="function"?spec.input():spec.input??{item_code:"item-alpha"}}).host.manifest;
    }
    const description=describeModuleManifest(manifest);
    need(description.module.module_id===spec.id && description.module.module_digest===pin && description.module.digest_scope==="SOURCE","REFERENCE_IDENTITY_MISMATCH");
    const refs=new Map();
    for (const p of description.supported_profiles) {
      profiles.add(p);
      const d=getProfileDescriptor(p);
      need(d,"UNSUPPORTED_PROFILE");
      for (const ref of [d.input_schema,d.output_schema,...d.effects.map((effect)=>effect.result_schema)]) refs.set(ref.schema_id,ref);
    }
    const schemaFiles=[...refs.values()].sort((a,b)=>byId(a.schema_id,b.schema_id)).map((ref)=>{
      const item=schema.records.find((row)=>row.schema_id===ref.schema_id);
      need(item && item.digest===ref.digest && item.schema_version===ref.schema_version,"SCHEMA_PIN_MISMATCH");
      return {path:`schema/ams/v0.1/${item.path}`,sha256:item.digest};
    });
    catalog.push({reference_status:"SYNTHETIC_REFERENCE",...description});
    inventory.push({module:description.module,reference_status:"SYNTHETIC_REFERENCE",supported_profiles:description.supported_profiles,
      adapter_entrypoint:spec.source[0],source_pin_algorithm:spec.algorithm,source_files:spec.source.map(record),
      manifest_sources:records(spec.manifestSources),build_config:record(`packages/modules/${spec.folder}/tsconfig.json`),
      schema_files:schemaFiles,tests:records(spec.tests),documentation:records(spec.docs)});
  }
  need(new Set(catalog.map((entry)=>entry.module.module_id)).size===catalog.length,"DUPLICATE_ID");
  const publicMap={format:"aisn-module-discovery/0.1",ams_version:AMS_VERSION,authority:"UNVERIFIED",scope:"SYNTHETIC_REFERENCE_METADATA_ONLY",
    profile_descriptors:[...profiles].sort(byId).map(getProfileDescriptor),modules:catalog};
  const internalMap={format:"aisn-repository-map/0.1",ams_version:AMS_VERSION,authority:"UNVERIFIED",scope:"PRIVATE_REFERENCE_INVENTORY",
    module_count:inventory.length,modules:inventory,schema_registry:record("schema/ams/v0.1/registry.json"),
    tooling:records(["packages/live-read/system-account.mjs","packages/live-read/independent-assessment.mjs","tests/raw-boundaries.test.mjs","tests/m09-system-account.test.mjs","tests/m09-independent-assessment.test.mjs","packages/ams/src/profiles.ts","packages/ams/src/profile-request-rules.ts","packages/ams/src/index.ts","packages/ams/src/schemas.ts","packages/ams/src/profiles/specimens.ts","packages/ams/src/profiles/catalog.ts","packages/ams/src/profiles/protocol-info.ts","packages/ams/src/profiles/verify-self-test.ts","packages/ams/src/profiles/token-mint.ts","packages/ams/src/profiles/token-account.ts","packages/ams/src/profiles/program.ts","packages/ams/src/profiles/transaction.ts","packages/ams/src/profiles/sponsor-status.ts","packages/ams/src/profiles/contribution-status.ts",
      "docs/ams/SCHEMA_MAP.md","packages/core/src/index.ts","packages/core/src/observations.ts","tests/core-result-binding.test.mjs","packages/evidence/offline-lifecycle.mjs","tests/t4/offline-lifecycle.test.mjs","docs/t4/T4_3A_OFFLINE_LIFECYCLE.md","packages/core/src/module-registry.ts",
      "packages/mdk/reference-source.mjs","packages/mdk/local-fixture.mjs","packages/mdk/local-usage.mjs","packages/mdk/module-package.mjs","packages/mdk/module-submission.mjs","packages/mdk/artifact-review.mjs","packages/mdk/build-provenance.mjs","packages/mdk/managed-trust.mjs","packages/broker/managed-fixture.mjs","packages/broker/client.mjs","tests/t31/fixtures.mjs","tests/t32/fixtures.mjs","tests/broker.test.mjs","tests/journal.test.mjs","scripts/m10-integration.mjs","tests/m10-integration.test.mjs","docs/m10/M10_6_LIFECYCLE_INTEGRATION.md","tests/mdk-managed-trust.test.mjs","docs/m10/M10_5_MANAGED_TRUST.md","tests/mdk-artifact-review.test.mjs","docs/m10/M10_4_ARTIFACT_REVIEW.md","packages/contribution/mdk-patch.mjs","packages/contribution/client.mjs","packages/contribution/inbox.mjs","packages/contribution/cloud/store.mjs","packages/github-app/review-workbench.mjs","tests/mdk-module-submission.test.mjs","docs/m10/M10_3_CONTRIBUTION_BRIDGE.md","tests/mdk-module-package.test.mjs","docs/m10/M10_2_MODULE_PACKAGE.md","tests/mdk-local-usage.test.mjs","docs/m10/M10_1_LOCAL_USAGE.md","scripts/mdk.mjs","scripts/generate-ams-schemas.mjs","scripts/generate-module-map.mjs",
      "scripts/generate-discovery.mjs","packages/sdk/src/index.ts","packages/sdk/src/rpc-json.ts","packages/sdk/src/discovery.generated.ts","tests/sdk-rpc-integrity.test.mjs","tests/ams.test.mjs","tests/ams-profile-onboarding.test.mjs","tests/module-map.test.mjs","docs/m06/M06_REPOSITORY_MAP.md","scripts/reference-vertical.mjs","tests/reference-vertical.test.mjs","docs/m06/M06_REFERENCE_VERTICAL.md","scripts/m08-integration.mjs","tests/m08-integration.test.mjs","docs/m08/M08_6_INTEGRATION.md"]),
    dependencies:dependencyInventory()};
  return new Map([[INTERNAL,json(internalMap)],[PUBLIC,json(publicMap)]]);
}

export function checkModuleMap(rendered, reader=text) {
  for (const [path,body] of rendered) need(reader(path)===body,"MODULE_MAP_DRIFT");
}
if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const mode=process.argv[2];
    need(process.argv.length===3&&["--write","--check"].includes(mode),"USAGE: --write or --check");
    const rendered=renderModuleMap();
    if (mode==="--check") checkModuleMap(rendered);
    else {
      const targets=[...rendered].map(([path,body])=>[checkedPath(path,true),body]);
      for (const [path,body] of targets) writeFileSync(path,body);
    }
    console.log(JSON.stringify({status:"PASS",mode,module_count:JSON.parse(rendered.get(INTERNAL)).module_count,authority:"UNVERIFIED",executed_modules:0,production_operations:0}));
  } catch(error) {
    console.error("MODULE MAP STOP: "+(error.code?"FILESYSTEM_ERROR":/^[A-Z_]+$/.test(error.message)?error.message:"MAP_FAILED")); process.exitCode=2;
  }
}
