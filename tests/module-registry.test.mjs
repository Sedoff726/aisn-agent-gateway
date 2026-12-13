import assert from "node:assert/strict";
import test from "node:test";
import { getProfileDescriptor } from "../packages/ams/dist/index.js";
import { createApprovedModuleRegistry, ModuleRegistryError } from "../packages/core/dist/index.js";
import { createSolanaInspectorAdapter } from "../packages/modules/solana-inspect/dist/index.js";
import { createFixtureRecordAdapter } from "../packages/modules/fixture-record/dist/index.js";
import { issuedCase, inspectorFixture, recordFixture } from "./t2/fixtures.mjs";

function setup() {
  const inspector = issuedCase();
  const local = issuedCase("record");
  let inspectorCalls = 0, localCalls = 0;
  const first = {
    approvedManifest: structuredClone(inspector.host.manifest),
    adapter: createSolanaInspectorAdapter(structuredClone(inspector.host.manifest), () => {
      inspectorCalls++; return inspectorFixture(inspector);
    }),
  };
  const second = {
    approvedManifest: structuredClone(local.host.manifest),
    adapter: createFixtureRecordAdapter(structuredClone(local.host.manifest), () => {
      localCalls++; return recordFixture(local);
    }),
  };
  return { inspector, local, first, second, calls: () => [inspectorCalls, localCalls] };
}
const reject = (build, code) => assert.throws(build, (e) => e instanceof ModuleRegistryError && e.code === code);
const fail = (result, code, status) => {
  assert.equal(result.code, code); assert.equal(result.status, status);
  assert.equal(result.authority, "UNVERIFIED"); assert.equal(result.observations.length, 0);
};
function frozen(value) {
  if (value && typeof value === "object") {
    assert.ok(Object.isFrozen(value));
    for (const child of Object.values(value)) frozen(child);
  }
}

test("M06.2-01 exact static two-module catalog, deterministic immutable discovery without execution", () => {
  const {first, second, calls} = setup();
  const one = createApprovedModuleRegistry([first, second]);
  const two = createApprovedModuleRegistry([second, first]);
  assert.deepEqual(one.core.modules, ["fixture.record.inspect", "solana.account.inspect"]);
  assert.deepEqual(two.core.modules, one.core.modules);
  assert.equal(JSON.stringify(one.discovery), JSON.stringify(two.discovery));
  assert.equal(JSON.stringify(one.discovery), JSON.stringify(one.discovery));
  frozen(one.discovery);
  for (const metadata of one.discovery) {
    const manifest = [first, second].find((r) => r.approvedManifest.module.module_id === metadata.module.module_id).approvedManifest;
    assert.deepEqual(metadata.module, manifest.module);
    assert.equal(metadata.authority, "UNVERIFIED");
    assert.deepEqual(Object.keys(metadata).sort(), ["authority", "schema_version", "module", "module_type", "supported_profiles",
      "entrypoints", "effects", "evidence_kinds", "capabilities", "permissions", "operations"].sort());
    for (const ep of metadata.entrypoints) {
      const descriptor = getProfileDescriptor(ep.profile_id);
      assert.deepEqual(ep.input_schema, descriptor.input_schema);
      assert.deepEqual(ep.output_schema, descriptor.output_schema);
    }
    assert.ok(metadata.capabilities.every((c) => Object.keys(c).sort().join() === "capability_id,permission_id"));
    assert.ok(metadata.operations.length && metadata.effects.length);
  }
  assert.throws(() => { one.discovery[0].module.module_digest = "0".repeat(64); }, TypeError);
  assert.throws(() => { one.discovery[0].effects[0].operation_kinds.push("forged"); }, TypeError);
  assert.deepEqual(calls(), [0, 0]);
});

test("M06.2-02 duplicate identity, conflicting version, digest/scope and exact manifest pins reject before dispatch", () => {
  const {first, second, calls} = setup();
  reject(() => createApprovedModuleRegistry([first, first]), "DUPLICATE_ID");
  const another = structuredClone(first.approvedManifest);
  another.module.module_version = "0.2.0";
  reject(() => createApprovedModuleRegistry([first, {approvedManifest: another, adapter: {...first.adapter, manifest: another}}]), "DUPLICATE_ID");
  for (const [field, value] of [["module_version", "0.2.0"], ["module_digest", "0".repeat(64)], ["digest_scope", "ARTIFACT"]]) {
    const manifest = structuredClone(first.adapter.manifest);
    manifest.module[field] = value;
    reject(() => createApprovedModuleRegistry([{...first, adapter: {...first.adapter, manifest}}]), "MODULE_MISMATCH");
  }
  const changedPermission = structuredClone(first.adapter.manifest);
  changedPermission.permissions.push("fixture.extra.permission");
  reject(() => createApprovedModuleRegistry([{...first, adapter: {...first.adapter, manifest: changedPermission}}]), "APPROVAL_MISMATCH");
  reject(() => createApprovedModuleRegistry([{approvedManifest: first.approvedManifest, adapter: second.adapter}]), "MODULE_MISMATCH");
  assert.deepEqual(calls(), [0, 0]);
});

test("M06.2-03 unsupported profile/schema pin, malformed object and forbidden capability fail closed", () => {
  const {first, calls} = setup();
  const both = (manifest) => [{approvedManifest: manifest, adapter: {...first.adapter, manifest}}];
  const unknown = structuredClone(first.approvedManifest);
  unknown.supported_profiles[0] = "unknown/0.1";
  unknown.entrypoints[0].profile_id = "unknown/0.1";
  reject(() => createApprovedModuleRegistry(both(unknown)), "UNSUPPORTED_PROFILE");
  const pin = structuredClone(first.approvedManifest);
  pin.entrypoints[0].input_schema.digest = "0".repeat(64);
  reject(() => createApprovedModuleRegistry(both(pin)), "INVALID_REFERENCE");
  const cap = structuredClone(first.approvedManifest);
  cap.capabilities[0].permission_id = "absent.permission";
  reject(() => createApprovedModuleRegistry(both(cap)), "FORBIDDEN_OPERATION");
  const effect = structuredClone(first.approvedManifest);
  effect.effects[0].evidence_kind = "invented.evidence";
  reject(() => createApprovedModuleRegistry(both(effect)), "INVALID_REFERENCE");
  const malformed = structuredClone(first.approvedManifest);
  let getterCalls = 0;
  Object.defineProperty(malformed, "description", { enumerable: true, get() { getterCalls++; throw new Error("must not run"); } });
  reject(() => createApprovedModuleRegistry(both(malformed)), "UNSAFE_FIELD");
  reject(() => createApprovedModuleRegistry([{approvedManifest: first.approvedManifest, adapter: {manifest: first.adapter.manifest,
    get execute() { getterCalls++; throw new Error("must not run"); }}}]), "UNSAFE_FIELD");
  reject(() => createApprovedModuleRegistry([{...first, adapter: {...first.adapter, execute: 1}}]), "MALFORMED_INPUT");
  reject(() => createApprovedModuleRegistry("not an array"), "MALFORMED_INPUT");
  reject(() => createApprovedModuleRegistry(new Array(65).fill(first)), "SIZE_LIMIT");
  assert.equal(getterCalls, 0); assert.deepEqual(calls(), [0, 0]);
});

test("M06.2-04 no secret-bearing configuration or implementation handles in discovery", () => {
  const {first, calls} = setup();
  const privateMarker = "PRIVATE_SYNTHETIC_CONFIGURATION";
  const manifest = structuredClone(first.approvedManifest);
  manifest.description = privateMarker;
  manifest.default_policy.policy_id = privateMarker;
  const catalog = createApprovedModuleRegistry([{approvedManifest: manifest, adapter: {...first.adapter, manifest}}]);
  const bytes = JSON.stringify(catalog.discovery);
  assert.ok(!bytes.includes(privateMarker));
  for (const name of ["default_policy", "boundary_ids", "dependencies", "verifier", "retention", "provenance", "description", "execute", "source_id", "destination_id"]) {
    assert.ok(!bytes.includes(`"${name}"`), name);
  }
  assert.deepEqual(calls(), [0, 0]);
});

test("M06.2-05 exact operator snapshot and two isolated runs reuse Core admission, never substitute adapter", async () => {
  const {first, second, inspector, local, calls} = setup();
  const registry = createApprovedModuleRegistry([first, second]);
  const before = JSON.stringify(registry.discovery);
  first.approvedManifest.description = "Changed after approval";
  first.adapter.manifest.module.module_digest = "0".repeat(64);
  first.adapter.execute = async () => { throw new Error("substitution"); };
  const changedHost = {...inspector.host, manifest: first.approvedManifest};
  fail(await registry.core.run(inspector.request, changedHost), "APPROVAL_MISMATCH", "INVALID");
  fail(await registry.core.run({...inspector.request, module_id: "missing.module"}, inspector.host), "UNSUPPORTED_MODULE", "UNSUPPORTED");
  fail(await registry.core.run({...inspector.request, module_version: "9.0.0"}, inspector.host), "MODULE_MISMATCH", "UNSUPPORTED");
  fail(await registry.core.run({...inspector.request, binding: {...inspector.request.binding, module_digest: "0".repeat(64)}}, inspector.host), "MODULE_MISMATCH", "INVALID");
  fail(await registry.core.run({...inspector.request, binding: {...inspector.request.binding, profile_id: local.request.binding.profile_id}}, inspector.host), "UNSUPPORTED_PROFILE", "UNSUPPORTED");
  fail(await registry.core.run({...local.request, binding: {...local.request.binding, run_id: inspector.request.binding.run_id}}, local.host), "RUN_MISMATCH", "INVALID");
  assert.deepEqual(calls(), [0, 0]);
  const [a,b] = await Promise.all([registry.core.run(inspector.request, inspector.host), registry.core.run(local.request, local.host)]);
  for (const [outcome, issued] of [[a,inspector], [b,local]]) {
    assert.equal(outcome.status, "UNVERIFIED_RESULT", outcome.code);
    assert.equal(outcome.authority, "UNVERIFIED");
    assert.equal(outcome.binding.run_id, issued.request.binding.run_id);
    assert.equal(outcome.binding.profile_id, issued.request.binding.profile_id);
    assert.ok(outcome.observations.every((event) => event.binding.run_id === issued.request.binding.run_id));
    assert.equal(Object.hasOwn(outcome, "verdict"), false);
  }
  assert.notEqual(a.binding.run_id, b.binding.run_id);
  assert.deepEqual(calls(), [1, 1]);
  assert.equal(JSON.stringify(registry.discovery), before);
});
