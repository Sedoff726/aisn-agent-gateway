import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  AMS_VERSION, SUPPORTED_PROFILES, getProfileDescriptor, getSchemaRef, portableSchemas,
  parseModuleManifest, parseTaskContract, parseProfileValue, admitRaw,
} from "../packages/ams/dist/index.js";
import { registeredProfile } from "../packages/ams/dist/profiles.js";
import { identifier, profileId } from "../packages/ams/dist/primitives.js";
import { operationCategory, sideEffect } from "../packages/ams/dist/contracts.js";
import { neutralFixture, solanaFixture } from "./ams/fixtures.mjs";

const registry = JSON.parse(readFileSync(new URL("../schema/ams/v0.1/registry.json", import.meta.url), "utf8"));
function checkRef(ref) {
  assert.equal(ref.schema_version, AMS_VERSION);
  assert.ok(Object.hasOwn(portableSchemas, ref.schema_id));
  const entry = registry.records.find((row) => row.schema_id === ref.schema_id);
  assert.ok(entry);
  assert.deepEqual(ref, getSchemaRef(ref.schema_id));
  assert.equal(ref.digest, entry.digest);
  const bytes = readFileSync(new URL(`../schema/ams/v0.1/${entry.path}`, import.meta.url));
  assert.equal(createHash("sha256").update(bytes).digest("hex"), ref.digest);
  assert.ok(Object.isFrozen(ref));
}
const unique = (values) => assert.equal(new Set(values).size, values.length);

test("M06.1-01 all static profile descriptors resolve exact schema bytes and a valid effect graph", () => {
  unique(SUPPORTED_PROFILES);
  for (const id of SUPPORTED_PROFILES) {
    assert.ok(profileId.safeParse(id).success);
    const d = getProfileDescriptor(id);
    assert.equal(d.profile_id, id);
    checkRef(d.input_schema); checkRef(d.output_schema);
    assert.ok("shape" in portableSchemas[d.input_schema.schema_id]);
    assert.ok("shape" in portableSchemas[d.output_schema.schema_id]);
    const operations = d.operations.map((o) => o.operation_kind);
    const effects = d.effects.map((e) => e.effect_type);
    unique(operations); unique(effects);
    assert.ok(operations.length && effects.length && d.effects.some((e) => e.required));
    for (const op of d.operations) {
      assert.ok(identifier.safeParse(op.operation_kind).success);
      assert.ok(operationCategory.safeParse(op.category).success);
      assert.ok(sideEffect.safeParse(op.side_effect).success);
    }
    for (const e of d.effects) {
      assert.ok(identifier.safeParse(e.effect_type).success);
      assert.ok(identifier.safeParse(e.evidence_kind).success);
      assert.equal(typeof e.required, "boolean");
      checkRef(e.result_schema);
      unique(e.operation_kinds); unique(e.requires_effect_types);
      assert.ok(e.operation_kinds.length && e.operation_kinds.every((o) => operations.includes(o)));
      assert.ok(e.requires_effect_types.every((r) => effects.includes(r)));
    }
    const visiting = new Set(), done = new Set();
    function visit(id) {
      assert.ok(!visiting.has(id), `cycle: ${id}`);
      if (done.has(id)) return;
      visiting.add(id);
      for (const dep of d.effects.find((e) => e.effect_type === id).requires_effect_types) visit(dep);
      visiting.delete(id); done.add(id);
    }
    for (const id of effects) visit(id);
    assert.equal(JSON.stringify(d), JSON.stringify(getProfileDescriptor(id)));
  }
});

test("M06.1-02 metadata and internal static declarations cannot be mutated", () => {
  const id = "fixture-record/0.1";
  const d = getProfileDescriptor(id);
  const internal = registeredProfile(id);
  const before = JSON.stringify(d);
  for (const mutate of [
    () => { d.input_schema.digest = "0".repeat(64); },
    () => { d.operations[0].side_effect = "CHAIN_WRITE"; },
    () => { d.effects[0].operation_kinds.push("arbitrary"); },
    () => { d.effects[0].requires_effect_types.push("arbitrary"); },
    () => { d.effects.push({}); },
    () => { internal.effects["fixture.record.observed"].required = false; },
    () => { internal.operations["fixture.record.read"].sideEffect = "CHAIN_WRITE"; },
    () => { internal.effects["fixture.record.observed"].operations.push("arbitrary"); },
    () => { internal.effects["fixture.record.observed"].requires.push("arbitrary"); },
    () => { internal.input = "solana-inspector-input"; },
  ]) assert.throws(mutate, TypeError);
  assert.equal(JSON.stringify(getProfileDescriptor(id)), before);
  assert.equal(parseModuleManifest(neutralFixture().manifest).status, "VALID");
  assert.equal(parseTaskContract(neutralFixture().contract).status, "VALID");
});

test("M06.1-03 no caller profile registration, unsupported refs or raw admission", () => {
  for (const id of ["constructor", "__proto__", "fixture-record/0.2", "", undefined, {}]) {
    assert.equal(getProfileDescriptor(id), undefined);
  }
  for (const fixture of [neutralFixture(), solanaFixture()]) {
    const {manifest, contract} = fixture;
    const id = contract.profile_id;
    const descriptor = getProfileDescriptor(id);
    assert.deepEqual(contract.input.schema, descriptor.input_schema);
    assert.deepEqual(contract.output_schema, descriptor.output_schema);
    assert.equal(parseProfileValue(id, "input", contract.input.value).authority, "UNVERIFIED");
    const badManifest = structuredClone(manifest);
    badManifest.entrypoints[0].input_schema.digest = "0".repeat(64);
    assert.ok(parseModuleManifest(badManifest).issues.some((i) => i.code === "INVALID_REFERENCE"));
    const unknown = {...contract, profile_id: "missing-profile/0.1"};
    assert.equal(parseTaskContract(unknown).status, "UNSUPPORTED");
    const bad = {...contract.input.value};
    Object.defineProperty(bad, "malicious", {enumerable: true, get() { throw new Error("must not run"); }});
    assert.equal(parseProfileValue(id, "input", bad).status, "INVALID");
  }
  assert.equal(admitRaw(Buffer.from("{}")).status, "UNSUPPORTED");
});
