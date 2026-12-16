import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { Gateway, DEVNET } from "../packages/sdk/dist/index.js";
import {
  LIMITS, parseProfileValue, parseRecord, validateObservationStart, validateWitnessPair, validateWitnessSequence,
} from "../packages/ams/dist/index.js";
import { createCore } from "../packages/core/dist/index.js";
import { createSolanaInspectorAdapter } from "../packages/modules/solana-inspect/dist/index.js";
import { createFixtureRecordAdapter } from "../packages/modules/fixture-record/dist/index.js";
import { listTools } from "../packages/transport/core.mjs";
import * as legacy from "./fixtures/rpc.mjs";
import {
  accountStep, digest, digestValue, genesisStep, http, inspectorFixture, issuedCase, pilot,
  rawAccount, recordFixture, wireResponse,
} from "./t2/fixtures.mjs";

const dispatches = (result) => result.observations.filter((event) => event.event_kind === "DISPATCH");
const responses = (result) => result.observations.filter((event) => event.event_kind === "RESPONSE");
const rpcDispatches = (result) => dispatches(result).filter((event) => event.wire_request_id !== undefined);
const denied = (result) => result.observations.filter((event) => event.event_kind === "DENIED");
const zeroDigest = "0".repeat(64);

function ok(candidate) {
  assert.equal(candidate.authority, "UNVERIFIED");
  assert.equal(candidate.status, "UNVERIFIED_RESULT", JSON.stringify({ status: candidate.status, code: candidate.code }));
  assert.equal(Object.hasOwn(candidate, "verdict"), false);
  assert.equal(Object.hasOwn(candidate, "receipt"), false);
  return candidate.value;
}

function rejected(result, code, status = "EXECUTION_ERROR") {
  assert.equal(result.authority, "UNVERIFIED");
  assert.equal(result.status, status);
  assert.equal(result.code, code);
  assert.equal(Object.hasOwn(result, "value"), false);
  assert.equal(Object.hasOwn(result, "verdict"), false);
}

function rpcRun(issued, steps, update = () => {}) {
  const fixture = inspectorFixture(issued, steps);
  update(fixture);
  return pilot({ inspector: issued, selectInspector: () => fixture }).run(issued.request, issued.host);
}

test("T2-01 static generic registry validates identities, profiles and snapshots", async () => {
  const issued = issuedCase();
  const local = issuedCase("record");
  const impl = createSolanaInspectorAdapter(issued.host.manifest, () => inspectorFixture(issued));
  const other = createFixtureRecordAdapter(local.host.manifest, () => recordFixture(local));
  assert.throws(() => createCore([impl, impl]), /Duplicate module/);
  assert.throws(() => createCore([{ ...impl, manifest: { ...impl.manifest, extra: true } }]), /Invalid module/);
  const router = createCore([impl, other]);
  assert.deepEqual(router.modules, ["solana.account.inspect", "fixture.record.inspect"]);
  const pinnedManifest = structuredClone(issued.host.manifest);
  issued.host.manifest.description = "Changed host registration after the registry took its snapshot.";
  ok(await router.run(issued.request, { ...issued.host, manifest: pinnedManifest }));
  rejected(await router.run(issued.request, issued.host), "APPROVAL_MISMATCH", "INVALID");
  const changed = structuredClone(issued.host.manifest);
  changed.module.module_version = "9.0.0";
  rejected(await router.run(issued.request, { ...issued.host, manifest: changed }), "APPROVAL_MISMATCH", "INVALID");
  const unrecognized = await router.run({ ...issued.request, module_id: "fixture.unknown" }, issued.host);
  rejected(unrecognized, "UNSUPPORTED_MODULE", "UNSUPPORTED");
  assert.equal(dispatches(unrecognized).length, 0);
  const profile = await router.run({ ...issued.request, binding: { ...issued.request.binding, profile_id: "fixture-other/0.1" } }, issued.host);
  rejected(profile, "UNSUPPORTED_PROFILE", "UNSUPPORTED");
  assert.equal(dispatches(profile).length, 0);
  const core = new URL("../packages/core/src/", import.meta.url);
  for (const file of readdirSync(core)) assert.doesNotMatch(readFileSync(new URL(file, core), "utf8"), /solana|sdk\/dist|#aisn\/sdk/iu);
});

test("T2-02 exact approved task and START reject each caller mutation before adapter selection", async () => {
  const issued = issuedCase();
  let selected = 0;
  const router = pilot({ inspector: issued, selectInspector: () => { selected++; return inspectorFixture(issued); } });
  const changes = [
    ["scope", "other.scope", "SCOPE_MISMATCH"], ["task_id", "other.task", "TASK_MISMATCH"],
    ["run_id", "other.run", "RUN_MISMATCH"], ["nonce", "cd".repeat(16), "NONCE_MISMATCH"],
    ["input_digest", zeroDigest, "INPUT_MISMATCH"], ["module_digest", zeroDigest, "MODULE_MISMATCH"],
    ["contract_digest", zeroDigest, "CONTRACT_MISMATCH"], ["start_digest", zeroDigest, "START_MISMATCH"],
  ];
  for (const [field, replacement, code] of changes) {
    const outcome = await router.run({ ...issued.request, binding: { ...issued.request.binding, [field]: replacement } }, issued.host);
    rejected(outcome, code, "INVALID");
    assert.equal(dispatches(outcome).length, 0);
  }
  rejected(await router.run({ ...issued.request, module_version: "0.1.1" }, issued.host), "MODULE_MISMATCH", "UNSUPPORTED");
  const changedStart = { ...issued.host.start, binding: { ...issued.host.start.binding, nonce: "ce".repeat(16) } };
  rejected(await router.run(issued.request, { ...issued.host, start: changedStart }), "NONCE_MISMATCH", "INVALID");
  const editedContract = structuredClone(issued.host.contract);
  editedContract.budget.max_payload_bytes++;
  rejected(await router.run(issued.request, { ...issued.host, contract: editedContract }), "CONTRACT_MISMATCH", "INVALID");
  const editedStart = { ...issued.host.start, registered_at: "2026-12-08T00:00:00.600Z" };
  rejected(await router.run(issued.request, { ...issued.host, start: editedStart }), "START_MISMATCH", "INVALID");
  rejected(await router.run(JSON.stringify(issued.request), issued.host), "MALFORMED_INPUT", "INVALID");
  assert.equal(selected, 0);
  ok(await router.run(issued.request, issued.host));
  assert.equal(selected, 1);
});

test("T2-03 source, destination, policy and target scope prevent out-of-policy fixture dispatch", async () => {
  const issued = issuedCase();
  const router = pilot({ inspector: issued });
  const otherTarget = "11111111111111111111111111111113";
  for (const input of [{ ...issued.request.input, address: otherTarget }, { ...issued.request.input, network: "solana-mainnet" }]) {
    const result = await router.run({ ...issued.request, input }, issued.host);
    rejected(result, "INPUT_MISMATCH", "INVALID");
    assert.equal(dispatches(result).length, 0);
  }
  const sourcePolicy = { ...issued.host.sourcePolicy, digest: zeroDigest };
  const changed = await router.run(issued.request, { ...issued.host, sourcePolicy });
  rejected(changed, "APPROVAL_MISMATCH", "INVALID");
  assert.equal(dispatches(changed).length, 0);
  for (const field of ["source_id", "destination_id"]) {
    const wrong = await rpcRun(issued, undefined, (plan) => { plan.routes.genesis[field] = "fixture-other"; });
    rejected(wrong, "FORBIDDEN_OPERATION");
    assert.equal(dispatches(wrong).length, 0);
  }
  const wrongPin = await rpcRun(issued, [genesisStep(), accountStep()], (plan) => { plan.steps[0].reply.digest = zeroDigest; });
  rejected(wrongPin, "FIXTURE_MISMATCH");
  assert.equal(dispatches(wrongPin).length, 0);
  assert.ok(denied(wrongPin).length > 0);

  // R23-B rejects invalid full Loader-v3 account metadata before any
  // optional program-data lookup. Keep this negative case independent of
  // the route-denial case below so neither protection can mask the other.
  const malformedExecutable = { ...legacy.system, owner: legacy.LOADER,
    executable: true, data: { space: 0, program: "bpf-upgradeable-loader", parsed: { type: "program", info: {} } } };
  const malformed = await rpcRun(issued, [genesisStep(), accountStep(2, malformedExecutable)]);
  rejected(malformed, "RPC_UNAVAILABLE");
  assert.deepEqual(malformed.legacy, { code: "RPC_UNAVAILABLE", retryable: false });
  assert.deepEqual(dispatches(malformed).map((event) => event.operation_kind), ["rpc.genesis.read", "rpc.account.read"]);
  assert.ok(!denied(malformed).some((event) => event.operation_kind === "fixture.unexpected-operation"));

  // Valid full parsed executable metadata reaches the original scope guard.
  // The attempted base64 program lookup is outside the approved fixture route.
  const executable = { ...legacy.system, owner: legacy.LOADER, space: 36,
    executable: true, data: { space: 36, program: "bpf-upgradeable-loader",
      parsed: { type: "program", info: { programData: legacy.key } } } };
  const guarded = await rpcRun(issued, [genesisStep(), accountStep(2, executable)]);
  rejected(guarded, "UNSUPPORTED_PROFILE", "UNSUPPORTED");
  assert.deepEqual(dispatches(guarded).map((event) => event.operation_kind), ["rpc.genesis.read", "rpc.account.read"]);
  assert.ok(denied(guarded).some((event) => event.operation_kind === "fixture.unexpected-operation"));
});

test("T2-04 real Gateway matches exact Devnet requests and the correlated account slot", async () => {
  const issued = issuedCase();
  const step = accountStep(2, legacy.system, 341);
  const result = await rpcRun(issued, [genesisStep(), step]);
  const value = ok(result);
  assert.deepEqual(value, { ...issued.request.input, context_slot: 341, lamports: "123",
    owner: legacy.system.owner, executable: false, account_type: "system_account" });
  assert.equal(parseProfileValue(issued.request.binding.profile_id, "output", value).status, "VALID");
  const rpc = rpcDispatches(result);
  assert.deepEqual(rpc.map((event) => [event.operation_kind, event.wire_request_id]), [
    ["rpc.genesis.read", 1], ["rpc.account.read", 2],
  ]);
  const expectedRequest = { jsonrpc: "2.0", id: 2, method: "getAccountInfo",
    params: [issued.request.input.address, { encoding: "jsonParsed", commitment: "confirmed" }] };
  assert.equal(rpc[1].request_ref.content_digest, digestValue(expectedRequest));
  assert.equal(result.refs[0].content_digest, step.reply.digest);
  assert.deepEqual(result.schema, issued.host.contract.output_schema);
  assert.equal(dispatches(result).at(-1).operation_kind, "result.resolve");
  assert.equal(responses(result).at(-1).outcome.type, "LOCAL_SUCCESS");
});

test("T2-05 preserve zero and bounded u64 strings, reject absent or out-of-profile accounts", async () => {
  const issued = issuedCase();
  for (const lamports of [0, "18446744073709551615"]) {
    const result = await rpcRun(issued, [genesisStep(), accountStep(2, { ...legacy.system, lamports })]);
    assert.equal(ok(result).lamports, String(lamports));
  }
  const missing = await rpcRun(issued, [genesisStep(), accountStep(2, null)]);
  rejected(missing, "NOT_FOUND");
  assert.equal(missing.legacy.code, "NOT_FOUND");
  for (const account of [{ ...legacy.system, owner: legacy.key }, { ...legacy.system, executable: true },
    legacy.token("mint", legacy.mint)]) {
    const result = await rpcRun(issued, [genesisStep(), accountStep(2, account)]);
    rejected(result, "UNSUPPORTED_PROFILE", "UNSUPPORTED");
    assert.equal(rpcDispatches(result).length, 2);
  }
  const supportedLegacy = legacy.mock({ getAccountInfo: legacy.account(legacy.token("mint", legacy.mint)) });
  const result = await new Gateway({ fetcher: supportedLegacy.fetcher }).run("inspect", {
    schema_version: 1, network: DEVNET, target: issued.request.input.address,
  });
  assert.equal(result.result.type, "mint");
  assert.equal(supportedLegacy.calls.length, 2);
});

test("T2-06 wrong genesis, malformed replies, out-of-range numeric values and byte bounds fail closed", async () => {
  const issued = issuedCase();
  const wrongNetwork = await rpcRun(issued, [genesisStep(1, "wrong-fixture-genesis")]);
  rejected(wrongNetwork, "NETWORK_MISMATCH");
  assert.deepEqual(rpcDispatches(wrongNetwork).map((event) => event.operation_kind), ["rpc.genesis.read"]);
  for (const step of [
    accountStep(19), rawAccount(JSON.stringify(wireResponse(2, { context: { slot: 1 } }))),
    rawAccount(JSON.stringify(wireResponse(2, legacy.account(legacy.system))).replace('"lamports":123','"lamports":18446744073709551616')),
    rawAccount(JSON.stringify(wireResponse(2, legacy.account(legacy.system))).replace('"lamports":123','"lamports":123.000000000000001')),
    rawAccount(JSON.stringify(wireResponse(2, legacy.account(legacy.system))).replace('"lamports":123','"lamports":111,"lamports":123')),
    accountStep(2, legacy.system, Number.MAX_SAFE_INTEGER + 1),
    rawAccount("{"),
  ]) {
    const result = await rpcRun(issued, [genesisStep(), step]);
    rejected(result, "RPC_UNAVAILABLE");
    assert.equal(result.legacy.retryable, false);
    assert.equal(rpcDispatches(result).length, 2);
  }
  const invalidUtf8 = await rpcRun(issued, [genesisStep(), rawAccount(new Uint8Array([0xc3, 0x28]))]);
  rejected(invalidUtf8, "RPC_UNAVAILABLE");
  assert.equal(invalidUtf8.legacy.retryable, true);
  assert.equal(rpcDispatches(invalidUtf8).length, 2);
  assert.ok(denied(invalidUtf8).some((event) => event.reason === "RPC_UNAVAILABLE"));
  const account = accountStep();
  const alternateLexeme = new TextDecoder().decode(account.reply.bytes).replace('"slot":100', '"slot":100.0');
  rejected(await rpcRun(issued, [genesisStep(), rawAccount(alternateLexeme, account.reply.pin)]), "RPC_UNAVAILABLE");
  const alternateBytes = new TextDecoder().decode(account.reply.bytes).replace('"slot":100', '"slot": 100');
  rejected(await rpcRun(issued, [genesisStep(), rawAccount(alternateBytes, account.reply.pin)]), "UNCORRELATED_OBSERVATION");
  const exactAmount = new TextDecoder().decode(account.reply.bytes).replace('"lamports":123', '"lamports":18446744073709551615');
  // Exact SDK integers do not waive the independent Core fixture pin.
  rejected(await rpcRun(issued, [genesisStep(), rawAccount(exactAmount)]), "UNCORRELATED_OBSERVATION");
  const oversize = await rpcRun(issued, [genesisStep(), rawAccount("a".repeat(issued.host.contract.budget.max_payload_bytes + 1))]);
  rejected(oversize, "SIZE_LIMIT");
  assert.deepEqual(responses(oversize).at(-1).outcome, { type: "TRANSPORT_ERROR", reason: "SIZE_LIMIT" });
  const mock = legacy.mock({ getAccountInfo: new Response("a".repeat(LIMITS.payloadBytes + 1)) });
  const unchanged = await new Gateway({ fetcher: mock.fetcher }).run("inspect", {
    schema_version: 1, network: DEVNET, target: issued.request.input.address,
  });
  assert.equal(unchanged.error.code, "RESPONSE_LIMIT");
});

test("T2-07 nonretryable 403, SDK retry accounting, local total budget and deadline", async () => {
  const issued = issuedCase();
  const unavailable = async (status) => rpcRun(issued, [genesisStep(), rawAccount("fixture-provider".repeat(3), undefined, status)]);
  const forbidden = await unavailable(403);
  rejected(forbidden, "RPC_FORBIDDEN");
  assert.deepEqual(forbidden.legacy, { code: "RPC_UNAVAILABLE", retryable: false });
  assert.equal(rpcDispatches(forbidden).length, 2);
  assert.equal(responses(forbidden).at(-1).outcome.status_code, 403);
  assert.equal(denied(forbidden).length, 0);

  const retried = await rpcRun(issued, [
    { method: "getGenesisHash", reply: http(429, new Uint8Array()) }, genesisStep(2),
    rawAccount("", undefined, 503), accountStep(4),
  ]);
  ok(retried);
  assert.deepEqual(rpcDispatches(retried).map((event) => event.wire_request_id), [1, 2, 3, 4]);
  assert.equal(dispatches(retried).length, 5);
  const retryBinding = rpcDispatches(retried).slice(2).map((event) => event.binding);
  assert.equal(retryBinding[0].operation_id, retryBinding[1].operation_id);
  assert.notEqual(retryBinding[0].attempt_id, retryBinding[1].attempt_id);

  const disallow503 = issuedCase("inspector", (body) => {
    body.budget.operations.find((op) => op.operation_kind === "rpc.account.read").retry_on = ["RPC_RATE_LIMITED"];
  });
  const refusedRetry = await rpcRun(disallow503, [genesisStep(), rawAccount("", undefined, 503), accountStep(3)]);
  rejected(refusedRetry, "HARD_BUDGET_EXCEEDED");
  assert.equal(rpcDispatches(refusedRetry).length, 2);
  assert.ok(denied(refusedRetry).some((event) => event.reason === "HARD_BUDGET_EXCEEDED"));
  const cap = issuedCase("inspector", ({ budget }) => {
    budget.hard_max_rpc_dispatch_attempts = 2;
    budget.hard_max_dispatch_attempts = 2;
    budget.soft_dispatch_threshold = 2;
  });
  const noLocalBudget = await rpcRun(cap, [genesisStep(), accountStep()]);
  rejected(noLocalBudget, "HARD_BUDGET_EXCEEDED");
  assert.equal(dispatches(noLocalBudget).length, 2);

  const timed = issuedCase("inspector", ({ budget }) => { budget.max_elapsed_ms = 400; });
  const timeout = await rpcRun(timed, [{ method: "getGenesisHash", reply: { kind: "TIMEOUT" } }]);
  rejected(timeout, "RPC_TIMEOUT");
  assert.equal(rpcDispatches(timeout).length, 1);
  assert.deepEqual(responses(timeout).at(-1).outcome, { type: "TRANSPORT_ERROR", reason: "RPC_TIMEOUT" });
  const expired = await pilot({ inspector: issued }).run(issued.request, { ...issued.host, now: () => Date.parse(issued.host.start.deadline) });
  rejected(expired, "DEADLINE_EXCEEDED", "INVALID");
  assert.equal(dispatches(expired).length, 0);
});

test("T2-08 overlapping SDK IDs and results stay isolated by run, request and reference", async () => {
  const a = issuedCase();
  const b = issuedCase("inspector", (body) => { body.run_id = "fixture.parallel-run"; body.nonce = "cd".repeat(16); });
  const fixtureA = inspectorFixture(a);
  const fixtureB = inspectorFixture(b);
  const router = pilot({ inspector: a, selectInspector: (binding) => binding.run_id === a.host.binding.run_id ? fixtureA : fixtureB });
  const [first, second] = await Promise.all([router.run(a.request, a.host), router.run(b.request, b.host)]);
  assert.deepEqual(ok(first), ok(second));
  assert.deepEqual(rpcDispatches(first).map((event) => event.wire_request_id), [1, 2]);
  assert.deepEqual(rpcDispatches(second).map((event) => event.wire_request_id), [1, 2]);
  assert.equal(first.refs[0].content_digest, second.refs[0].content_digest);
  assert.notEqual(first.refs[0].opaque_id, second.refs[0].opaque_id);
  assert.ok(validateWitnessPair(rpcDispatches(first)[1], responses(second)[1]).some((issue) => issue.code === "RUN_MISMATCH"));
  const foreign = await pilot({ inspector: b, selectInspector: () => fixtureA }).run(b.request, b.host);
  rejected(foreign, "START_MISMATCH");
  assert.equal(dispatches(foreign).length, 0);
  const fake = createCore([{ manifest: b.host.manifest, execute: async () => ({ status: "RESULT", value: first.value, refs: first.refs }) }]);
  rejected(await fake.run(b.request, b.host), "UNCORRELATED_OBSERVATION");
});

test("T2-09 successful protocol_info is offline and cannot supply account evidence", async () => {
  const issued = issuedCase();
  let calls = 0;
  const gateway = new Gateway({ fetcher: async () => { calls++; throw new Error("fixture"); } });
  const discovery = await gateway.run("protocol_info", { schema_version: 1, network: DEVNET });
  assert.equal(discovery.status, "ok");
  assert.equal(discovery.usage.rpc_calls, 0);
  assert.equal(calls, 0);
  const payload = new TextEncoder().encode(JSON.stringify(wireResponse(1, discovery)));
  const invalid = await rpcRun(issued, [{ method: "getGenesisHash", reply: http(200, payload) }]);
  rejected(invalid, "NETWORK_MISMATCH");
  assert.deepEqual(rpcDispatches(invalid).map((event) => event.operation_kind), ["rpc.genesis.read"]);
});

test("T2-10 both bounded local routes produce a typed result or local failure", async () => {
  const local = issuedCase("record");
  for (const operation of ["fixture.record.read", "fixture.snapshot.read"]) {
    const fixture = recordFixture(local, operation);
    const router = pilot({ local, selectRecord: () => fixture });
    const result = await router.run(local.request, local.host);
    assert.deepEqual(ok(result), fixture.record);
    assert.deepEqual(result.observations.map((event) => event.event_kind), ["RESERVATION", "DISPATCH", "RESPONSE"]);
    assert.equal(dispatches(result)[0].operation_kind, operation);
    assert.equal(rpcDispatches(result).length, 0);
    assert.equal(responses(result)[0].outcome.type, "LOCAL_SUCCESS");
    assert.equal(result.refs[0].content_digest, fixture.digest);
    rejected(await router.run({ ...local.request, input: { record_key: "fixture.other" } }, local.host), "INPUT_MISMATCH", "INVALID");
  }
  const missing = await pilot({ local, selectRecord: () => recordFixture(local, "fixture.record.read", null) }).run(local.request, local.host);
  rejected(missing, "NOT_FOUND");
  assert.equal(responses(missing)[0].outcome.type, "LOCAL_FAILURE");
  const wrongRef = { ...recordFixture(local), digest: zeroDigest };
  const wrong = await pilot({ local, selectRecord: () => wrongRef }).run(local.request, local.host);
  rejected(wrong, "FIXTURE_MISMATCH");
  assert.equal(dispatches(wrong).length, 0);
  rejected(await pilot({ local }).run({ ...local.request, binding: { ...local.request.binding, profile_id: "pilot-devnet-system-account/0.1" } },
    local.host), "UNSUPPORTED_PROFILE", "UNSUPPORTED");
});

test("T2-11 capture stages and exact references stay synthetic, bound and time checked", async () => {
  const issued = issuedCase();
  const success = await rpcRun(issued, [genesisStep(), accountStep()]);
  ok(success);
  assert.deepEqual(validateWitnessSequence(success.observations), []);
  for (const event of success.observations) {
    assert.equal(parseRecord(event).authority, "UNVERIFIED");
    assert.deepEqual(validateObservationStart(event, issued.host.start, issued.host.binding.start_digest), []);
  }
  const request = rpcDispatches(success)[1];
  const response = responses(success)[1];
  assert.deepEqual(validateWitnessPair(request, response), []);
  const early = { ...request, observed_at: issued.host.contract.issued_at };
  assert.ok(validateObservationStart(early, issued.host.start, issued.host.binding.start_digest)
    .some((issue) => issue.code === "UNSAFE_RANGE"));
  const wrongProvenance = { ...response, issuer: { ...response.issuer, key_id: "fixture-other-key" } };
  assert.ok(validateObservationStart(wrongProvenance, issued.host.start, issued.host.binding.start_digest)
    .some((issue) => issue.code === "WRONG_ISSUER"));
  const allowed = accountStep();
  const noPin = await rpcRun(issued, [genesisStep(), rawAccount(allowed.reply.bytes)]);
  rejected(noPin, "UNCORRELATED_OBSERVATION");
  assert.equal(responses(noPin).length, 2);
  assert.equal(dispatches(noPin).some((event) => event.operation_kind === "result.resolve"), false);
  const blocked = await rpcRun(issued, [{ ...genesisStep(), method: "getAccountInfo" }]);
  assert.equal(dispatches(blocked).length, 0);
  assert.ok(denied(blocked).length > 0);
});

test("T2-12 bounded request and output surfaces redact errors and forbid raw or injected routing", async () => {
  const issued = issuedCase();
  let activated = 0;
  const router = pilot({ inspector: issued, selectInspector: () => { activated++; return inspectorFixture(issued); } });
  const marker = "fixture-secret-marker";
  const stray = [
    new Uint8Array([0x7b, 0x7d]), { ...issued.request, endpoint: "https://fixture.invalid/" + marker },
    { ...issued.request, headers: { authorization: marker } },
    { ...issued.request, input: { ...issued.request.input, rpcUrl: marker } },
    { ...issued.request, input: { oversized: "x".repeat(LIMITS.textUnits + 1) } },
  ];
  for (const payload of stray) {
    const result = await router.run(payload, issued.host);
    assert.equal(result.status, "INVALID");
    assert.equal(result.authority, "UNVERIFIED");
    assert.doesNotMatch(JSON.stringify(result), /fixture-secret-marker|fixture\.invalid/);
  }
  let getterCalled = false;
  const accessor = { ...issued.request };
  Object.defineProperty(accessor, "input", { enumerable: true, get() { getterCalled = true; return issued.request.input; } });
  rejected(await router.run(accessor, issued.host), "MALFORMED_INPUT", "INVALID");
  assert.equal(getterCalled, false);
  assert.equal(activated, 0);
  const broken = createCore([{ manifest: issued.host.manifest, execute: async () => { throw new Error(marker); } }]);
  const failed = await broken.run(issued.request, issued.host);
  rejected(failed, "ADAPTER_FAILURE");
  assert.doesNotMatch(JSON.stringify(failed), /fixture-secret-marker/);
  const oversized = createCore([{ manifest: issued.host.manifest, execute: async () => ({
    status: "RESULT", value: { marker: marker.repeat(LIMITS.textUnits) }, refs: [],
  }) }]);
  rejected(await oversized.run(issued.request, issued.host), "ADAPTER_FAILURE");
  const invented = createCore([{ manifest: issued.host.manifest, execute: async () => ({ status: "PASS", verdict: "PASS" }) }]);
  rejected(await invented.run(issued.request, issued.host), "ADAPTER_FAILURE");
});

test("T2-13 existing discovery and MCP catalog remain on the same legacy schema", () => {
  const expected = ["protocol_info", "inspect", "discover", "simulate", "build_self_test", "verify_self_test", "prepare_feedback"];
  for (const surface of ["local", "remote"]) assert.deepEqual(listTools({ surface }).map(({ name }) => name), expected);
  const schema = JSON.parse(readFileSync(new URL("../schema/response.envelope.json", import.meta.url), "utf8"));
  assert.deepEqual(schema.properties.operation.enum, expected);
});

test("R21 incomplete parsed account never resolves a canonical result", async () => {
  for (const data of [{space:0},{space:0,program:3,parsed:null},{space:0,program:"system",parsed:{type:"account"}}]){
    const issued=issuedCase();
    const result=await rpcRun(issued,[genesisStep(),accountStep(2,{...legacy.system,data})]);
    rejected(result,"RPC_UNAVAILABLE");
    assert.ok(!dispatches(result).some(event=>event.operation_kind==="result.resolve"));
  }
  const issued=issuedCase();
  ok(await rpcRun(issued,[genesisStep(),accountStep(2,{...legacy.system,data:{space:0,program:"system",parsed:{type:"account",info:{}}}})]));
});
