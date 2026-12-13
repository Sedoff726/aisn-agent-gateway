import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import {
  AMS_VERSION, LIMITS, REASONS, SUPPORTED_PROFILES, admitRaw, compareEventIdentities, getSchemaRef,
  parseMessage, parseModuleManifest, parseProfileValue, parseRecord, parseStandaloneSchema, parseTaskContract,
  portableSchemas, validateBinding, validateCommitLink, validateContractRelations, validateLocalReceiptLink,
  validateObservationStart, validateReceiptContext, validateStartLink, validateVerdictRelations, validateWitnessPair, validateWitnessSequence,
} from "../packages/ams/dist/index.js";
import { renderAmsSchemas } from "../scripts/generate-ams-schemas.mjs";
import { lossFixture, neutralFixture, portableVectors, ref, renderExample, solanaFixture, violationFixture } from "./ams/fixtures.mjs";

const json = (location) => JSON.parse(readFileSync(new URL(location, import.meta.url), "utf8"));
const record = (value) => valid(parseRecord(value));
const task = (value) => valid(parseTaskContract(value));
const manifest = (value) => valid(parseModuleManifest(value));
const reason = (code) => ({ code, subject: "TASK" });
const zeroDigest = "0".repeat(64);
const pilot = "pilot-devnet-system-account/0.1";
const neutral = "fixture-record/0.1";

function valid(result) {
  assert.equal(result.status, "VALID", JSON.stringify(result.issues));
  assert.equal(result.authority, "UNVERIFIED");
  return result.value;
}

function hasIssue(issues, code, path) {
  assert.ok(issues.some((issue) => issue.code === code &&
    (path === undefined || JSON.stringify(issue.path) === JSON.stringify(path))), JSON.stringify({ code, path, issues }));
}

function invalid(result, code, status = "INVALID") {
  assert.equal(result.status, status);
  assert.equal(Object.hasOwn(result, "authority"), false);
  assert.equal(Object.hasOwn(result, "value"), false);
  hasIssue(result.issues, code);
}

function range() {
  const { backend_id, namespace, source_id } = ref("fixture-range-source");
  return { kind: "EVENT_RANGE", backend_id, namespace, source_id, stream_id: "fixture-stream",
    epoch: 1, first_sequence: 4, last_sequence: 20, count: 17, resolver_ref: ref("fixture-range-source") };
}

test("T1-01 dispatch every record, standalone shape and profile through the built AMS exports", () => {
  assert.equal(AMS_VERSION, "ams/0.1");
  assert.deepEqual(SUPPORTED_PROFILES, [pilot, neutral, "fixture-catalog-lookup/0.1", "protocol-metadata/0.1", "self-test-fixture-verify/0.1", "spl-token-mint-fixture/0.1", "spl-token-account-fixture/0.1", "solana-program-fixture/0.1", "solana-transaction-fixture/0.1", "sponsor-status-fixture/0.1", "contribution-status-fixture/0.1"]);
  const kinds = new Set();
  for (const fixture of [solanaFixture(), neutralFixture()]) {
    for (const [name, value] of Object.entries(fixture)) {
      assert.deepEqual(valid(parseRecord(value)), value, name);
      assert.deepEqual(valid(parseMessage(value)), value, name);
      kinds.add(value.kind);
    }
    valid(parseStandaloneSchema("task-binding", fixture.start.binding));
    valid(parseStandaloneSchema("evidence-ref", fixture.receipt.evidence_ref));
    valid(parseStandaloneSchema("schema-ref", fixture.contract.output_schema));
    valid(parseStandaloneSchema("trust-profile", fixture.contract.trust));
  }
  assert.equal(kinds.size, 13);
  const fixture = solanaFixture();
  const { dispatch, notice } = fixture;
  const { request_ref, wire_request_id, ...header } = dispatch;
  assert.equal(wire_request_id, 1);
  valid(parseRecord({ ...header, event_kind: "RESERVATION" }));
  valid(parseRecord({ ...header, event_kind: "DENIED", request_ref, reason: "FORBIDDEN_OPERATION" }));
  valid(parseRecord(lossFixture(fixture)));
  valid(parseRecord({ ...notice, detail: { type: "IDENTITIES", event_ids: ["A", "B"], source_ref: ref("event-index") } }));
});

test("T1-02 unknown versions, schemas, discriminators and extra or absent fields fail closed", () => {
  const { manifest: source, contract, receipt, dispatch } = solanaFixture();
  invalid(parseModuleManifest({ ...source, schema_version: "ams/0.2" }), "UNSUPPORTED_SCHEMA", "UNSUPPORTED");
  invalid(parseRecord({ ...receipt, kind: "constructor" }), "UNSUPPORTED_SCHEMA", "UNSUPPORTED");
  invalid(parseRecord({ ...receipt, kind: "OTHER" }), "UNSUPPORTED_SCHEMA", "UNSUPPORTED");
  invalid(parseTaskContract({ ...contract, profile_id: "solana-other/0.1" }), "UNSUPPORTED_PROFILE", "UNSUPPORTED");
  invalid(parseRecord({ ...receipt, binding: { ...receipt.binding, profile_id: "fixture-other/0.1" } }), "UNSUPPORTED_PROFILE", "UNSUPPORTED");
  invalid(parseProfileValue("constructor", "input", {}), "UNSUPPORTED_PROFILE", "UNSUPPORTED");
  invalid(parseProfileValue(pilot, "constructor", {}), "MALFORMED_INPUT");
  invalid(parseStandaloneSchema("constructor", {}), "UNSUPPORTED_SCHEMA", "UNSUPPORTED");
  const { input, ...missing } = contract;
  assert.ok(input);
  invalid(parseTaskContract(missing), "MALFORMED_INPUT");
  invalid(parseTaskContract({ ...contract, unexpected: true }), "MALFORMED_INPUT");
  invalid(parseRecord({ ...dispatch, event_kind: "INVENTED" }), "MALFORMED_INPUT");
  invalid(parseModuleManifest(contract), "MALFORMED_INPUT");
});

test("T1-03 manifest registry links, capability scopes, unique IDs and effect graph", () => {
  const fixture = solanaFixture();
  assert.deepEqual(validateContractRelations(task(fixture.contract), manifest(fixture.manifest)), []);
  const first = fixture.manifest.entrypoints[0];
  invalid(parseModuleManifest({ ...fixture.manifest, entrypoints: [first, first] }), "DUPLICATE_ID");
  invalid(parseModuleManifest({ ...fixture.manifest, entrypoints: [{ ...first, input_schema: { ...first.input_schema, digest: zeroDigest } }] }),
    "INVALID_REFERENCE");
  const cap = fixture.manifest.capabilities[0];
  invalid(parseModuleManifest({ ...fixture.manifest, capabilities: [{ ...cap, permission_id: "ungranted" }] }), "FORBIDDEN_OPERATION");
  const contract = structuredClone(fixture.contract);
  contract.effects.effects[0].prerequisites = ["canonical_result_available"];
  invalid(parseTaskContract(contract), "EFFECT_CYCLE");
  contract.effects.effects[0].prerequisites = ["missing"];
  invalid(parseTaskContract(contract), "INVALID_REFERENCE");
  const declared = manifest(fixture.manifest);
  const selected = task(fixture.contract);
  assert.deepEqual(validateContractRelations(selected, declared), []);
  declared.operations.pop();
  hasIssue(validateContractRelations(selected, declared), "FORBIDDEN_OPERATION", ["safety", "operations", 3]);
});

test("T1-04 exact effect binding with individual mutation cases and same-address parallel runs", () => {
  const { receipt, contract } = solanaFixture();
  const expected = record(receipt).binding;
  const mutations = [
    ["scope", "other-scope", "SCOPE_MISMATCH"], ["task_id", "other-task", "TASK_MISMATCH"],
    ["run_id", "other-run", "RUN_MISMATCH"], ["nonce", "bb".repeat(16), "NONCE_MISMATCH"],
    ["module_digest", zeroDigest, "MODULE_MISMATCH"], ["input_digest", zeroDigest, "INPUT_MISMATCH"],
    ["contract_digest", zeroDigest, "CONTRACT_MISMATCH"], ["start_digest", zeroDigest, "START_MISMATCH"],
    ["profile_id", neutral, "PROFILE_MISMATCH"], ["effect_id", "other-effect", "EFFECT_MISMATCH"],
    ["operation_id", "other-operation", "OPERATION_MISMATCH"], ["attempt_id", "other-attempt", "ATTEMPT_MISMATCH"],
  ];
  assert.deepEqual(validateBinding(expected, expected), []);
  for (const [field, value, code] of mutations) {
    assert.deepEqual(validateBinding(expected, { ...expected, [field]: value }).map(({ code, path }) => [code, path]),
      [[code, [field]]]);
  }
  const parallel = record({ ...receipt, binding: { ...expected, run_id: "parallel-run", nonce: "bc".repeat(16) } });
  assert.deepEqual(parallel.result, receipt.result, "address, amount, slot and result digest are shared");
  const checks = validateReceiptContext(parallel, task(contract), expected);
  hasIssue(checks, "RUN_MISMATCH", ["binding", "run_id"]);
  hasIssue(checks, "NONCE_MISMATCH", ["binding", "nonce"]);
  const differentAddress = { ...receipt.result.value, address: "11111111111111111111111111111113" };
  const wrongResult = record({ ...receipt, result: { ...receipt.result, value: differentAddress } });
  hasIssue(validateReceiptContext(wrongResult, task(contract), expected), "RESULT_MISMATCH", ["result", "value", "address"]);
});

test("T1-05 budget units, hard limits, retries, operation categories and deny-by-default safety", () => {
  const { contract } = solanaFixture();
  const withBudget = (changes) => ({ ...contract, budget: { ...contract.budget, ...changes } });
  task(contract);
  invalid(parseTaskContract(withBudget({ soft_dispatch_threshold: 6 })), "HARD_BUDGET_EXCEEDED");
  invalid(parseTaskContract(withBudget({ hard_max_rpc_dispatch_attempts: 6 })), "HARD_BUDGET_EXCEEDED");
  invalid(parseTaskContract(withBudget({ hard_max_dispatch_attempts: -1 })), "MALFORMED_INPUT");
  invalid(parseTaskContract(withBudget({ max_payload_bytes: LIMITS.payloadBytes + 1 })), "MALFORMED_INPUT");
  invalid(parseTaskContract(withBudget({ max_elapsed_ms: 15_001 })), "UNSAFE_RANGE");
  const [op, ...remaining] = contract.budget.operations;
  invalid(parseTaskContract(withBudget({ operations: [{ ...op, max_retries_per_call: op.max_attempts_per_call }, ...remaining] })),
    "HARD_BUDGET_EXCEEDED");
  invalid(parseTaskContract(withBudget({ operations: [{ ...op, operation_kind: "rpc.undeclared" }, ...remaining] })),
    "FORBIDDEN_OPERATION");
  const [allowed, ...safety] = contract.safety.operations;
  invalid(parseTaskContract({ ...contract, safety: { ...contract.safety, operations: [{ ...allowed, allowed_side_effects: ["CHAIN_WRITE"] }, ...safety] } }),
    "FORBIDDEN_OPERATION");
  invalid(parseTaskContract({ ...contract, safety: { ...contract.safety, operations: [{ ...allowed, destination_id: "undeclared" }, ...safety] } }),
    "FORBIDDEN_OPERATION");
  const alternate = neutralFixture().contract;
  alternate.effects.effects[0].operation_kinds = ["fixture.snapshot.read"];
  task(alternate);
  assert.equal(alternate.budget.hard_max_rpc_dispatch_attempts, 0);
});

test("T1-06 canonical u64, safe slot, zero versus absent account, and canonical UTC", () => {
  const { receipt, contract, verdict } = solanaFixture();
  const value = receipt.result.value;
  for (const lamports of ["0", "18446744073709551615"]) valid(parseProfileValue(pilot, "output", { ...value, lamports }));
  for (const lamports of ["18446744073709551616", "-1", "+1", "1e2", "01", " 1", "1\n", 0, null]) {
    invalid(parseProfileValue(pilot, "output", { ...value, lamports }), "MALFORMED_INPUT");
  }
  valid(parseProfileValue(pilot, "output", { ...value, context_slot: Number.MAX_SAFE_INTEGER }));
  for (const context_slot of [Number.MAX_SAFE_INTEGER + 1, Infinity, NaN, 1.5, -0]) {
    invalid(parseProfileValue(pilot, "output", { ...value, context_slot }), "UNSAFE_RANGE");
  }
  invalid(parseProfileValue(pilot, "output", null), "MALFORMED_INPUT");
  const absence = { ...verdict, outcome: "FAIL", reasons: [reason("NOT_FOUND"), reason("MISSING_EFFECT")],
    assessments: verdict.assessments.map((assessment) => assessment.effect_id === "account_read"
      ? { ...assessment, status: "VIOLATED" } : assessment) };
  delete absence.result;
  assert.equal(record(absence).reasons[0].code, "NOT_FOUND");
  assert.equal(Object.hasOwn(record(absence), "result"), false);
  for (const issued_at of ["2026-02-29T00:00:00.000Z", "2026-12-08T00:00:00Z", "2026-12-08T00:00:00.000+00:00"]) {
    invalid(parseTaskContract({ ...contract, issued_at }), "MALFORMED_INPUT");
  }
  invalid(parseTaskContract({ ...contract, deadline: contract.issued_at }), "UNSAFE_RANGE");
});

test("T1-07 claims, self-labelled receipts and PASS records carry no parser authority", () => {
  const { contract, claim, receipt, verdict, signed } = solanaFixture();
  assert.equal(valid(parseRecord(claim)).kind, "CLAIM");
  const l0 = { ...contract, trust: { level: "L0", observation: "SELF_REPORT", signatures: "NONE", lookup: "NONE",
    anchor: "NONE", authority_origin: "OPERATOR_POLICY", required_roles: ["AGENT"] } };
  assert.equal(task(l0).trust.level, "L0");
  invalid(parseRecord({ ...claim, kind: "RECEIPT" }), "MALFORMED_INPUT");
  invalid(parseRecord({ ...receipt, issuer: { ...receipt.issuer, role: "AGENT" } }), "WRONG_KEY_ROLE");
  invalid(parseRecord({ ...signed, signer: receipt.issuer }), "WRONG_KEY_ROLE");
  invalid(parseRecord({ ...verdict, assessment: "VERIFIED" }), "MALFORMED_INPUT");
  assert.equal(valid(parseRecord(verdict)).outcome, "PASS");
  valid(parseRecord(signed));
});

test("T1-08 NOTICE count 17 and resolvable range are distinct, bounded declarations", () => {
  const { notice, receipt } = solanaFixture();
  assert.deepEqual(record(notice).detail, { type: "COUNT", count: 17 });
  invalid(parseRecord({ ...notice, kind: "RECEIPT" }), "MALFORMED_INPUT");
  const detail = { type: "RANGE", range: range() };
  valid(parseRecord({ ...notice, detail }));
  for (const update of [{ count: 16 }, { last_sequence: 3 }]) {
    invalid(parseRecord({ ...notice, detail: { ...detail, range: { ...detail.range, ...update } } }), "UNSAFE_RANGE");
  }
  for (const field of ["source_id", "stream_id", "epoch", "resolver_ref"]) {
    const changed = { ...detail.range };
    delete changed[field];
    invalid(parseRecord({ ...notice, detail: { ...detail, range: changed } }), "MALFORMED_INPUT");
  }
  invalid(parseRecord({ ...notice, detail: { ...detail, range: { ...detail.range, source_id: "other-source" } } }),
    "INVALID_REFERENCE");
  invalid(parseRecord({ ...notice, detail: { ...detail, range: { ...detail.range, last_sequence: Number.MAX_SAFE_INTEGER + 1 } } }),
    "UNSAFE_RANGE");
  invalid(parseRecord({ ...receipt, evidence_ref: detail.range }), "MALFORMED_INPUT");
});

test("T1-09 duplicate identities and missing events are separate from typed stream ordering", () => {
  assert.deepEqual(compareEventIdentities(["A", "B", "C"], ["A", "B", "B"]),
    { status: "VALID", duplicate_ids: ["B"], missing_ids: ["C"], unexpected_ids: [] });
  assert.deepEqual(compareEventIdentities(["A"], ["A", "D"]).unexpected_ids, ["D"]);
  assert.equal(compareEventIdentities(["A", "A"], ["A"]).status, "INVALID");
  const { dispatch, response, coverage } = solanaFixture();
  assert.deepEqual(validateWitnessPair(record(dispatch), record(response)), []);
  for (const field of ["epoch", "stream_id", "wire_request_id", "correlation_id"]) {
    const retry = { ...response, [field]: typeof response[field] === "number" ? 9 : "other-id" };
    hasIssue(validateWitnessPair(record(dispatch), record(retry)), "ATTEMPT_MISMATCH", [field]);
  }
  assert.deepEqual(validateWitnessSequence([record(dispatch), record(response)]), []);
  hasIssue(validateWitnessSequence([response, dispatch]), "INVALID_COMBINATION", ["events", 1, "sequence"]);
  hasIssue(validateWitnessSequence([dispatch, response, { ...response, sequence: 3 }]),
    "DUPLICATE_ATTEMPT", ["events", 2]);
  invalid(parseRecord({ ...coverage, losses: [{ ...range(), stream_id: "other" }] }), "INVALID_REFERENCE");
});

test("T1-10 START projection, typed COMMIT link and exact retry versus competing bytes", () => {
  const { contract, start, commit, receipt, resolution } = solanaFixture();
  assert.deepEqual(validateStartLink(record(start), task(contract)), []);
  assert.deepEqual(validateCommitLink(record(commit), record(start), commit.binding.start_digest), []);
  invalid(parseRecord({ ...start, binding: { ...start.binding, start_digest: zeroDigest } }), "MALFORMED_INPUT");
  invalid(parseRecord({ ...start, contract_ref: { ...start.contract_ref, content_digest: zeroDigest } }), "CONTRACT_MISMATCH");
  invalid(parseRecord({ ...start, contract_ref: { ...start.contract_ref, format_id: "receipt" } }), "INVALID_REFERENCE");
  invalid(parseRecord({ ...commit, start_ref: { ...commit.start_ref, namespace: "foreign" } }), "REGISTRY_MISMATCH");
  invalid(parseRecord({ ...commit, verdict_ref: { ...commit.verdict_ref, format_id: "commit" } }), "INVALID_REFERENCE");
  invalid(parseRecord({ ...commit, issuer: receipt.issuer }), "WRONG_KEY_ROLE");
  const foreign = record({ ...commit, issuer: { ...commit.issuer, key_id: "foreign-key" } });
  hasIssue(validateCommitLink(foreign, start, commit.binding.start_digest), "WRONG_ISSUER", ["issuer"]);
  hasIssue(validateCommitLink(commit, start, zeroDigest), "START_MISMATCH", ["binding", "start_digest"]);
  const candidate = resolution.commit_refs[0];
  const conflict = { ...resolution, lifecycle: "CONFLICT", verdict: "UNKNOWN", reasons: [reason("COMMIT_CONFLICT")] };
  invalid(parseRecord({ ...conflict, commit_refs: [candidate, candidate] }), "DUPLICATE_ID");
  valid(parseRecord({ ...conflict, commit_refs: [candidate, { ...candidate, content_digest: zeroDigest }] }));
});

test("T1-11 independent verdict, lifecycle, anchor, delivery and checkpoint dimensions", () => {
  const { contract, verdict, resolution, coverage } = solanaFixture();
  const bound = record(verdict);
  assert.deepEqual(validateVerdictRelations(bound, task(contract), bound.binding), []);
  const partial = record({ ...verdict, assessments: verdict.assessments.slice(0, 1) });
  hasIssue(validateVerdictRelations(partial, task(contract), bound.binding), "MISSING_EFFECT", ["assessments"]);
  const foreign = record({ ...verdict, source_policy: { ...verdict.source_policy, digest: zeroDigest } });
  hasIssue(validateVerdictRelations(foreign, task(contract), bound.binding), "CONTRACT_MISMATCH", ["source_policy"]);
  const wrongVerifier = record({ ...verdict, verifier: { ...verdict.verifier, verifier_digest: zeroDigest } });
  hasIssue(validateVerdictRelations(wrongVerifier, task(contract), bound.binding), "WRONG_ISSUER", ["verifier"]);
  invalid(parseRecord({ ...verdict, assessments: [] }), "INVALID_COMBINATION");
  invalid(parseRecord({ ...verdict, outcome: "FAIL" }), "INVALID_COMBINATION");
  valid(parseRecord({ ...verdict, outcome: "UNKNOWN", reasons: [reason("COVERAGE_GAP")] }));
  const timeout = { ...resolution, lifecycle: "TIMEOUT", verdict: "UNKNOWN", commit_refs: [],
    checked_at: resolution.deadline, reasons: [reason("DEADLINE_EXCEEDED")] };
  valid(parseRecord(timeout));
  valid(parseRecord({ ...timeout, verdict: "FAIL" }));
  invalid(parseRecord({ ...timeout, verdict: "PASS" }), "INVALID_COMBINATION");
  invalid(parseRecord({ ...timeout, registry_availability: "UNAVAILABLE" }), "INVALID_COMBINATION");
  invalid(parseRecord({ ...timeout, checkpoint_state: "STALE" }), "INVALID_COMBINATION");
  invalid(parseRecord({ ...timeout, checked_at: resolution.checked_at }), "INVALID_COMBINATION");
  valid(parseRecord({ ...resolution, verdict: "FAIL", anchor: { state: "FAILED" }, delivery: { state: "FAILED" } }));
  valid(parseRecord({ ...resolution, verdict: "UNKNOWN" }));
  invalid(parseRecord({ ...resolution, anchor: { state: "FINALIZED" } }), "INVALID_COMBINATION");
  invalid(parseRecord({ ...resolution, delivery: { state: "DELIVERED" } }), "INVALID_COMBINATION");
  valid(parseRecord({ ...resolution, delivery: { state: "DELIVERED", acknowledgement_ref: ref("fixture-ack") } }));
  invalid(parseRecord({ ...coverage, enforcement: "UNOBSERVED" }), "INVALID_COMBINATION");
  invalid(parseRecord({ ...coverage, checkpoint_state: "STALE" }), "INVALID_COMBINATION");
  valid(parseRecord({ ...coverage, obligations: [], health: "UNAVAILABLE", checkpoint_state: "UNKNOWN" }));
});

function rawBytes(vector) {
  switch (vector.encoding) {
    case "hex":
    case "utf8": return Buffer.from(vector.data, vector.encoding);
    case "repeat": return Buffer.from(vector.prefix + vector.unit.repeat(vector.count) + vector.suffix);
    case "nested": return Buffer.from("[".repeat(vector.count) + "0" + "]".repeat(vector.count));
    default: throw new Error("Unknown raw-vector encoding");
  }
}

test("T1-12 raw admission fails closed for all corpus bytes, including ordinary JSON", () => {
  const corpus = json("./ams/raw-vectors.json");
  assert.deepEqual(corpus.map(({ id }) => id), Array.from({ length: 16 }, (_, index) => "R" + String(index + 1).padStart(2, "0")));
  for (const vector of corpus) {
    const bytes = rawBytes(vector);
    assert.ok(bytes.length > 0 && vector.expected);
    invalid(admitRaw(bytes), "RAW_ADMISSION_UNSUPPORTED", "UNSUPPORTED");
  }
  assert.equal(rawBytes(corpus[8]).length > LIMITS.payloadBytes, true);
  assert.equal(corpus[9].count > LIMITS.depth, true);
});

test("T1-13 receipt source, issuer, effect and origin policy are separate from shape", () => {
  const { receipt, contract } = solanaFixture();
  const expected = record(receipt).binding;
  assert.deepEqual(validateReceiptContext(record(receipt), task(contract), expected), []);
  const selfLabeled = record({ ...receipt, issuer: { role: "WITNESS", principal_id: "agent-name", key_id: "agent-key" } });
  hasIssue(validateReceiptContext(selfLabeled, task(contract), expected), "WRONG_ISSUER", ["issuer"]);
  const wrongSource = record({ ...receipt, source_id: "wrong-source", evidence_ref: { ...receipt.evidence_ref, source_id: "wrong-source" } });
  hasIssue(validateReceiptContext(wrongSource, task(contract), expected), "FORBIDDEN_OPERATION", ["boundary_id"]);
  invalid(parseRecord({ ...receipt, evidence_ref: { ...receipt.evidence_ref, source_id: "wrong-source" } }), "INVALID_REFERENCE");
  invalid(parseTaskContract({ ...contract, trust: { ...contract.trust, authority_origin: "AGENT" } }), "MALFORMED_INPUT");
  invalid(parseTaskContract({ ...contract, authorities: { ...contract.authorities, reader_principal_id: contract.authorities.verifier.principal_id } }),
    "DUPLICATE_ID");
});

test("T1-14 fixture Devnet System account, exact target, correct genesis and effect requirements", () => {
  const fixture = solanaFixture();
  assert.equal(readFileSync(new URL("../docs/ams/examples/solana-inspector.json", import.meta.url), "utf8"), renderExample(fixture));
  const input = fixture.contract.input.value;
  assert.deepEqual(task(fixture.contract).effects.effects.map(({ effect_id }) => effect_id),
    ["network_checked", "account_read", "canonical_result_available"]);
  valid(parseProfileValue(pilot, "input", input));
  for (const change of [{ network: "solana-mainnet" }, { commitment: "finalized" },
    { address: "0" + input.address.slice(1) }, { address: "z".repeat(44) }]) {
    invalid(parseProfileValue(pilot, "input", { ...input, ...change }), "MALFORMED_INPUT");
  }
  for (const change of [{ owner: input.address }, { executable: true }, { account_type: "token_account" }]) {
    invalid(parseProfileValue(pilot, "output", { ...fixture.receipt.result.value, ...change }), "MALFORMED_INPUT");
  }
  const { contract, receipt } = fixture;
  const [genesisEffect, accountEffect] = contract.effects.effects;
  invalid(parseTaskContract({ ...contract, effects: { effects: [accountEffect] } }), "MISSING_EFFECT");
  const genesis = { ...receipt, effect_type: genesisEffect.effect_type, evidence_kind: genesisEffect.evidence_kind,
    result: { ...receipt.result, schema: genesisEffect.result_schema, value: { genesis: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG" } } };
  valid(parseRecord(genesis));
  invalid(parseRecord({ ...genesis, result: { ...genesis.result, value: { genesis: "other-network" } } }), "MALFORMED_INPUT");
});

test("T1-15 non-Solana fixture uses a separate effect/evidence and the same parser and bindings", () => {
  const fixture = neutralFixture();
  assert.equal(readFileSync(new URL("../docs/ams/examples/fixture-record.json", import.meta.url), "utf8"),
    renderExample(fixture, neutralFixture("fixture.snapshot.read")));
  const contract = task(fixture.contract);
  assert.deepEqual(validateContractRelations(contract, manifest(fixture.manifest)), []);
  assert.deepEqual(validateReceiptContext(record(fixture.receipt), contract, fixture.receipt.binding), []);
  assert.equal(contract.budget.hard_max_rpc_dispatch_attempts, 0);
  assert.equal(fixture.receipt.evidence_kind, "fixture.record.snapshot");
  valid(parseProfileValue(neutral, "output", fixture.receipt.result.value));
  invalid(parseProfileValue(pilot, "output", fixture.receipt.result.value), "MALFORMED_INPUT");
});

test("T1-16 generated JSON Schema bytes, references and structural Zod vectors stay in parity", () => {
  const directory = new URL("../schema/ams/v0.1/", import.meta.url);
  const { files, constants } = renderAmsSchemas();
  assert.deepEqual([...files], [...renderAmsSchemas().files]);
  assert.deepEqual(readdirSync(directory).sort(), [...files.keys()].sort());
  for (const [name, content] of files) assert.equal(readFileSync(new URL(name, directory), "utf8"), content, name);
  assert.equal(readFileSync(new URL("../packages/ams/src/schema-digests.generated.ts", import.meta.url), "utf8"), constants);
  const registry = JSON.parse(files.get("registry.json"));
  assert.equal(registry.records.length, 40);
  for (const entry of registry.records) {
    const bytes = files.get(entry.path);
    const { $schema, $id } = JSON.parse(bytes);
    assert.equal($schema, "https://json-schema.org/draft/2020-12/schema");
    assert.equal($id, entry.uri);
    assert.deepEqual(getSchemaRef(entry.schema_id), { schema_id: entry.schema_id, schema_version: AMS_VERSION, digest: entry.digest });
    assert.equal(createHash("sha256").update(bytes).digest("hex"), entry.digest);
  }
  const vectors = json("./ams/portable-vectors.json");
  assert.deepEqual(vectors, portableVectors());
  for (const vector of vectors) assert.equal(portableSchemas[vector.schema].safeParse(vector.input).success, vector.valid, vector.id);
});

test("T1-17 bounded malformed object failures avoid invoking getters or leaking input", () => {
  const { contract, dispatch, claim } = solanaFixture();
  for (const value of [undefined, Symbol("test"), 8n, () => {}, null, [], "value"]) {
    invalid(parseRecord(value), "MALFORMED_INPUT");
  }
  invalid(parseRecord(new Date()), "UNSAFE_FIELD");
  invalid(parseRecord({ key: JSON.parse('{"__proto__":{}}') }), "UNSAFE_FIELD");
  invalid(parseRecord({ key: { constructor: true } }), "UNSAFE_FIELD");
  invalid(parseRecord({ key: { prototype: true } }), "UNSAFE_FIELD");
  invalid(parseRecord({ ...contract, hidden: Array(LIMITS.items + 1).fill(0) }), "SIZE_LIMIT");
  invalid(parseRecord({ ...claim, narrative: "a".repeat(LIMITS.textUnits + 1) }), "SIZE_LIMIT");
  invalid(parseRecord({ ...claim, narrative: String.fromCharCode(0xd800) }), "MALFORMED_INPUT");
  valid(parseRecord({ ...claim, narrative: "Valid astral scalar: 📄" }));
  let deep = {};
  for (let index = 0; index <= LIMITS.depth; index++) deep = { nested: deep };
  invalid(parseRecord(deep), "SIZE_LIMIT");
  const broad = Array.from({ length: 64 }, () => Array(64).fill(0));
  invalid(parseRecord({ broad }), "SIZE_LIMIT");
  invalid(parseRecord({ ...dispatch, sequence: -0 }), "UNSAFE_RANGE");
  const holder = { ...dispatch };
  let called = false;
  Object.defineProperty(holder, "schema_version", { enumerable: true, get() { called = true; return AMS_VERSION; } });
  invalid(parseRecord(holder), "UNSAFE_FIELD");
  assert.equal(called, false);
  const cycle = {};
  cycle.self = cycle;
  invalid(parseRecord(cycle), "SIZE_LIMIT");
  const sensitiveMarker = "fixture-value-never-in-issues";
  const rejected = parseTaskContract({ ...contract, input: { ...contract.input, value: { [sensitiveMarker]: sensitiveMarker } } });
  assert.equal(rejected.status, "INVALID");
  assert.doesNotMatch(JSON.stringify(rejected), /fixture-value-never-in-issues/);
  const invalidArray = Array.from({ length: 32 }, () => ({}));
  const failures = parseTaskContract({ ...contract, effects: { effects: invalidArray } });
  assert.equal(failures.issues.length, LIMITS.issues);
});

test("T1-18 legacy protocol_info keeps schema 1, its seven capabilities and zero RPC activity", () => {
  const expected = ["protocol_info", "inspect", "discover", "simulate", "build_self_test", "verify_self_test", "prepare_feedback"];
  const info = JSON.parse(execFileSync(process.execPath, ["aisn", "protocol_info"],
    { cwd: new URL("../", import.meta.url), encoding: "utf8", timeout: 5000 }));
  assert.equal(info.schema_version, 1);
  assert.equal(info.status, "ok");
  assert.equal(info.usage.rpc_calls, 0);
  assert.deepEqual(info.result.discovery.tools.map(({ name }) => name), expected);
  assert.deepEqual(json("../schema/response.envelope.json").properties.operation.enum, expected);
});

test("T1-19 all original A01–A25 vectors and reasons parse, future outcomes stay unexecuted", () => {
  const vectors = json("./ams/outcome-vectors.json");
  assert.deepEqual(vectors.map(({ id }) => id), Array.from({ length: 25 }, (_, index) => "A" + String(index + 1).padStart(2, "0")));
  let count = 0;
  for (const { id, future_stage, scenarios } of vectors) {
    assert.match(future_stage, /^T[2-6](–T[3-6])?$/u);
    assert.ok(scenarios.length > 0, id);
    for (const { given, verdict, reasons, ...dimensions } of scenarios) {
      count++;
      assert.ok(given.length > 20);
      assert.ok([null, "PASS", "FAIL", "UNKNOWN"].includes(verdict), id);
      assert.equal(new Set(reasons).size, reasons.length, id);
      for (const code of reasons) assert.ok(Object.hasOwn(REASONS, code), id + " " + code);
      for (const [dimension, value] of Object.entries(dimensions)) {
        const values = { lifecycle: ["STARTED", "COMMITTED", "TIMEOUT", "CONFLICT"],
          anchor: ["PENDING", "FINALIZED", "FAILED"], delivery: ["NOT_REQUESTED"] };
        assert.ok(values[dimension]?.includes(value), id);
      }
    }
  }
  assert.equal(count, 41);
  assert.deepEqual(vectors[24].scenarios.map(({ verdict, reasons }) => [verdict, reasons]),
    [["FAIL", ["RPC_FORBIDDEN", "MISSING_EFFECT"]], ["UNKNOWN", ["RPC_FORBIDDEN", "COVERAGE_GAP"]]]);
});

test("B01 denied attempts, actual forbidden observations and stream losses preserve separate facts", () => {
  const fixture = solanaFixture();
  const { denied, dispatch, response } = violationFixture(fixture);
  const blocked = record(denied);
  const outbound = record(dispatch);
  const inbound = record(response);
  assert.equal(blocked.event_kind, "DENIED");
  assert.equal(Object.hasOwn(blocked, "outcome"), false);
  assert.equal(Object.hasOwn(blocked.binding, "effect_id"), false);
  assert.equal(Object.hasOwn(outbound.binding, "effect_id"), false);
  assert.equal(outbound.operation.mode, "OBSERVED");
  assert.equal(inbound.event_kind, "RESPONSE");
  assert.notEqual(outbound.operation.observation_ref.content_digest, inbound.operation.observation_ref.content_digest);
  assert.deepEqual(validateWitnessPair(outbound, inbound), []);
  hasIssue(validateWitnessPair(blocked, inbound), "INVALID_COMBINATION", ["event_kind"]);
  const mismatches = [
    ["task_id", "foreign-task", "TASK_MISMATCH"],
    ["run_id", "foreign-run", "RUN_MISMATCH"],
    ["attempt_id", "foreign-attempt", "ATTEMPT_MISMATCH"],
    ["effect_id", "foreign-effect", "EFFECT_MISMATCH"],
  ];
  for (const [field, altered, code] of mismatches) {
    const changed = record({ ...response, binding: { ...response.binding, [field]: altered } });
    hasIssue(validateWitnessPair(outbound, changed), code, ["binding", field]);
  }
  hasIssue(validateWitnessPair(outbound, record({ ...response, stream_id: "foreign-stream" })), "ATTEMPT_MISMATCH", ["stream_id"]);
  hasIssue(validateWitnessPair(outbound, record({ ...response, operation: { ...response.operation,
    observed_destination_id: "fixture-foreign" } })), "ATTEMPT_MISMATCH", ["operation", "observed_destination_id"]);
  invalid(parseRecord({ ...response, operation: { ...response.operation,
    observation_ref: { ...response.operation.observation_ref, source_id: "foreign-source" } } }), "INVALID_REFERENCE");
  invalid(parseRecord({ ...denied, outcome: response.outcome }), "MALFORMED_INPUT");
  invalid(parseRecord({ ...denied, operation: { mode: "DECLARED", destination_id: "fixture-destination" } }), "FORBIDDEN_OPERATION");
  const unclassified = violationFixture(neutralFixture());
  const unknownBefore = record({ ...unclassified.dispatch, operation: { ...unclassified.dispatch.operation, category: "UNKNOWN" } });
  const unknownAfter = record({ ...unclassified.response, operation: { ...unclassified.response.operation, category: "UNKNOWN" },
    outcome: { type: "UNCLASSIFIED_RESPONSE", response_ref: ref("fixture-unclassified") } });
  assert.deepEqual(validateWitnessPair(unknownBefore, unknownAfter), []);
  invalid(parseRecord({ ...fixture.response, outcome: unknownAfter.outcome }), "INVALID_COMBINATION");

  const loss = record(lossFixture(fixture));
  assert.equal(Object.hasOwn(loss.binding, "operation_id"), false);
  assert.equal(Object.hasOwn(loss.binding, "effect_id"), false);
  assert.equal(loss.range.count, 17);
  invalid(parseRecord({ ...loss, stream_id: "foreign-stream" }), "INVALID_REFERENCE");
  invalid(parseRecord({ ...loss, binding: { ...loss.binding, effect_id: "fabricated-effect" } }), "MALFORMED_INPUT");

  const badContract = structuredClone(fixture.contract);
  const operation = badContract.budget.operations[0];
  badContract.effects.effects[0].operation_kinds = [dispatch.operation_kind];
  badContract.safety.operations[0].operation_kind = dispatch.operation_kind;
  operation.operation_kind = dispatch.operation_kind;
  invalid(parseTaskContract(badContract), "FORBIDDEN_OPERATION");
  invalid(parseRecord({ ...fixture.claim, for_effect_type: "fixture.unrecognized" }), "INVALID_REFERENCE");
  invalid(parseRecord({ ...fixture.receipt, effect_type: "fixture.unrecognized" }), "INVALID_REFERENCE");

  const start = record(fixture.start);
  const digest = fixture.dispatch.binding.start_digest;
  assert.deepEqual(validateObservationStart(outbound, start, digest), []);
  const early = record({ ...dispatch, observed_at: fixture.contract.issued_at });
  hasIssue(validateObservationStart(early, start, digest), "UNSAFE_RANGE", ["observed_at"]);
  const earlyReceipt = record({ ...fixture.receipt, observation: {
    ...fixture.receipt.observation, started_at: fixture.contract.issued_at,
  } });
  assert.deepEqual(validateReceiptContext(earlyReceipt, task(fixture.contract), fixture.receipt.binding), []);
  hasIssue(validateObservationStart(earlyReceipt, start, digest), "UNSAFE_RANGE", ["observation"]);
  hasIssue(validateObservationStart(outbound, start, zeroDigest), "START_MISMATCH", ["binding", "start_digest"]);
});

test("B02 both local alternatives bind actual outcomes and digest references without HTTP", () => {
  const operations = ["fixture.record.read", "fixture.snapshot.read"];
  for (const operation of operations) {
    const fixture = neutralFixture(operation);
    const contract = task(fixture.contract);
    const [reservation, dispatch, response] = [fixture.reservation, fixture.dispatch, fixture.response].map(record);
    const receipt = record(fixture.receipt);
    assert.equal(response.operation_kind, operation);
    assert.deepEqual(reservation.binding, dispatch.binding);
    assert.equal(response.outcome.type, "LOCAL_SUCCESS");
    assert.equal(response.outcome.result_ref.content_digest,
      createHash("sha256").update(JSON.stringify(receipt.result.value)).digest("hex"));
    assert.deepEqual(validateWitnessSequence([reservation, dispatch, response]), []);
    assert.deepEqual(validateWitnessPair(dispatch, response), []);
    assert.deepEqual(validateLocalReceiptLink(receipt, response, contract), []);
    assert.deepEqual(validateObservationStart(response, record(fixture.start), dispatch.binding.start_digest), []);
  }

  const fixture = neutralFixture();
  const contract = task(fixture.contract);
  const { dispatch, response, receipt } = fixture;
  const pilotResponse = solanaFixture().response;
  invalid(parseRecord({ ...response, outcome: pilotResponse.outcome }), "INVALID_COMBINATION");
  invalid(parseRecord({ ...pilotResponse, outcome: response.outcome }), "INVALID_COMBINATION");
  invalid(parseRecord({ ...response, outcome: { type: "LOCAL_SUCCESS" } }), "MALFORMED_INPUT");
  invalid(parseRecord({ ...response, wire_request_id: 1 }), "INVALID_COMBINATION");
  const rpcResolvedLocally = record({ ...response, binding: { ...pilotResponse.binding, effect_id: "canonical_result_available" },
    operation_kind: "result.resolve" });
  assert.equal(rpcResolvedLocally.outcome.type, "LOCAL_SUCCESS");
  const absent = record({ ...response, outcome: { type: "LOCAL_FAILURE", reason: "NOT_FOUND", error_ref: ref("fixture-absent") } });
  hasIssue(validateLocalReceiptLink(receipt, absent, contract), "INVALID_COMBINATION", ["outcome"]);
  const { wire_request_id, ...header } = pilotResponse;
  const diagnosticBinding = { ...header.binding };
  delete diagnosticBinding.effect_id;
  const diagnostic = record({ ...header, binding: diagnosticBinding, operation_kind: "protocol.info",
    outcome: { type: "DIAGNOSTIC_SUCCESS", result_ref: ref("fixture-diagnostic") } });
  assert.equal(diagnostic.outcome.type, "DIAGNOSTIC_SUCCESS");
  invalid(parseRecord({ ...diagnostic, outcome: response.outcome }), "INVALID_COMBINATION");

  const otherRun = record({ ...response, binding: { ...response.binding, run_id: "fixture-other-run" } });
  hasIssue(validateWitnessPair(dispatch, otherRun), "RUN_MISMATCH", ["binding", "run_id"]);
  hasIssue(validateLocalReceiptLink(receipt, otherRun, contract), "RUN_MISMATCH", ["binding", "run_id"]);
  const otherRequest = record({ ...response, request_ref: { ...response.request_ref, content_digest: zeroDigest } });
  hasIssue(validateWitnessPair(dispatch, otherRequest), "INPUT_MISMATCH", ["request_ref"]);
  const otherResult = record({ ...response, outcome: { ...response.outcome, result_ref: ref("fixture-foreign-result") } });
  hasIssue(validateLocalReceiptLink(receipt, otherResult, contract), "RESULT_MISMATCH", ["evidence_ref"]);
  const wrongDestination = record({ ...response, operation: { ...response.operation, destination_id: "fixture-unapproved-destination" } });
  hasIssue(validateLocalReceiptLink(receipt, wrongDestination, contract), "FORBIDDEN_OPERATION", ["operation"]);

  const { denied, response: observed } = violationFixture(fixture);
  hasIssue(validateLocalReceiptLink(receipt, record(denied), contract), "INVALID_COMBINATION", ["outcome"]);
  const superficiallyMatching = record({ ...observed, binding: response.binding, operation_kind: response.operation_kind });
  hasIssue(validateLocalReceiptLink(receipt, superficiallyMatching, contract), "FORBIDDEN_OPERATION", ["operation"]);
});

test("B03 required effect and full safety coverage link exact boundary/source pairs and preserve unknown gaps", () => {
  const fixture = solanaFixture();
  const request = structuredClone(fixture.contract);
  const account = request.safety.operations.find((operation) => operation.operation_kind === "rpc.account.read");
  account.boundary_id = "fixture-account-boundary";
  request.safety.boundaries.push(account.boundary_id);
  invalid(parseTaskContract(request), "COVERAGE_GAP");
  request.coverage.boundaries.push(account.boundary_id);
  request.coverage.scopes.push({ boundary_id: account.boundary_id, source_id: account.source_id });
  task(request);

  const alternative = neutralFixture().contract;
  const snapshot = alternative.safety.operations.find((operation) => operation.operation_kind === "fixture.snapshot.read");
  snapshot.source_id = "fixture-snapshot-source";
  alternative.safety.sources.push(snapshot.source_id);
  invalid(parseTaskContract(alternative), "COVERAGE_GAP");
  const bothPaths = structuredClone(alternative);
  bothPaths.coverage.scopes.push({ boundary_id: snapshot.boundary_id, source_id: snapshot.source_id });
  task(bothPaths);
  alternative.effects.effects[0].operation_kinds = ["fixture.record.read"];
  task(alternative);
  invalid(parseTaskContract({ ...bothPaths, coverage: { ...bothPaths.coverage, scopes: [
    ...bothPaths.coverage.scopes, bothPaths.coverage.scopes[0],
  ] } }), "DUPLICATE_ID");
  invalid(parseTaskContract({ ...bothPaths, coverage: { ...bothPaths.coverage, scopes: [
    { ...bothPaths.coverage.scopes[0], source_id: "fixture-source-outside-safety" },
    bothPaths.coverage.scopes[1],
  ] } }), "INVALID_REFERENCE");

  const diagnostic = request.safety.operations.find((operation) => operation.operation_kind === "protocol.info");
  diagnostic.boundary_id = "fixture-diagnostic-boundary";
  request.safety.boundaries.push(diagnostic.boundary_id);
  task(request);
  request.coverage.mode = "FULL_SAFETY";
  request.coverage.minimum_enforcement = "ENFORCED";
  invalid(parseTaskContract(request), "COVERAGE_GAP");
  request.coverage.boundaries.push(diagnostic.boundary_id);
  request.coverage.scopes.push({ boundary_id: diagnostic.boundary_id, source_id: diagnostic.source_id });
  task(request);
  request.coverage.minimum_enforcement = "OBSERVED_ONLY";
  invalid(parseTaskContract(request), "INVALID_COMBINATION");

  const { coverage, verdict } = fixture;
  for (const gaps of [{ losses: [range()] }, { unknown_spans: [coverage.window] }]) {
    invalid(parseRecord({ ...coverage, ...gaps }), "COVERAGE_GAP");
    record({ ...coverage, ...gaps, obligations: coverage.obligations.map((obligation) => ({ ...obligation, completeness: "UNKNOWN" })) });
  }
  assert.equal(record(coverage).obligations[0].completeness, "COMPLETE");
  assert.equal(record(verdict).outcome, "PASS");
  const l0 = { ...fixture.contract, trust: { level: "L0", observation: "SELF_REPORT", signatures: "NONE", lookup: "NONE",
    anchor: "NONE", authority_origin: "OPERATOR_POLICY", required_roles: ["AGENT"] } };
  assert.equal(task(l0).trust.level, "L0");
});
