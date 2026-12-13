import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { DEVNET, Gateway } from "#aisn/sdk";
import { validateObservationStart, validateWitnessPair, validateWitnessSequence } from "#aisn/ams";
import { exchange, readFrame, REQUEST_FRAME_BYTES } from "../packages/broker/ipc.mjs";
import { listTools } from "../packages/transport/core.mjs";
import { accountStep, digest, genesisStep, http, issuedCase, pilot, rawAccount } from "./t2/fixtures.mjs";
import { system } from "./fixtures/rpc.mjs";
import { brokerCore, loopbackFixture, newApproval, planFor, runningFixture, submission } from "./t31/fixtures.mjs";
import { qualifyAdditionalBounds, qualifyRaw } from "./t31/raw-qualification.mjs";

const zero = "0".repeat(64);
const dispatches = (trace) => trace.events.filter((event) => event.event_kind === "DISPATCH");
const responses = (trace) => trace.events.filter((event) => event.event_kind === "RESPONSE");
const denials = (trace) => trace.events.filter((event) => event.event_kind === "DENIED");
const bodyRef = (event) => event.outcome.response_ref;
const trace = async ({ host, grant }) => (await host.snapshot(grant.handle)).snapshot;

function noResult(result, code) {
  assert.equal(result.authority, "UNVERIFIED");
  assert.equal(Object.hasOwn(result, "value"), false);
  assert.equal(Object.hasOwn(result, "verdict"), false);
  if (code) assert.equal(result.code, code);
}

function resultOf(candidate) {
  assert.equal(candidate.status, "UNVERIFIED_RESULT", JSON.stringify({ status: candidate.status, code: candidate.code }));
  assert.equal(candidate.authority, "UNVERIFIED");
  assert.equal(Object.hasOwn(candidate, "verdict"), false);
  return candidate.value;
}

const send = ({ grant }, payload, signal) => exchange(grant.channel, payload, signal);

test("T3.1-01 immutable host admission and rejected caller mutations have zero HTTP sends", async (t) => {
  const f = await runningFixture(t);
  const { host, plan, issued, core, server } = f;
  assert.equal(server.address, "127.0.0.1");
  assert.notEqual(host.pid, process.pid);
  const original = issued.request;
  const { task_id: missingTask, ...bindingWithoutTask } = original.binding;
  assert.ok(missingTask);
  noResult(await core.run({ ...original, binding: bindingWithoutTask }, issued.host), "MALFORMED_INPUT");
  noResult(await core.run(original, undefined), "APPROVAL_MISMATCH");
  for (const [field, value] of [
    ["task_id", "fixture.other-task"], ["run_id", "fixture.other-run"], ["nonce", "04".repeat(16)],
    ["start_digest", zero], ["contract_digest", zero], ["input_digest", zero], ["module_digest", zero],
    ["profile_id", "fixture-record/0.1"],
  ]) noResult(await core.run({ ...original, binding: { ...original.binding, [field]: value } }, issued.host));
  for (const edit of [
    { destination: "fixture.other" }, { headers: { authorization: "fixture-marker" } },
    { clock: 1 }, { module_version: "88.0.0" },
    { input: { ...original.input, address: "11111111111111111111111111111113" } },
  ]) noResult(await core.run({ ...original, ...edit }, issued.host));

  const editedContract = structuredClone(issued.host.contract);
  editedContract.budget.max_payload_bytes++;
  assert.equal((await host.register({ ...issued.host, contract: editedContract }, plan)).code, "CONTRACT_MISMATCH");
  const editedStart = { ...issued.host.start, registered_at: issued.host.contract.issued_at };
  assert.equal((await host.register({ ...issued.host, start: editedStart }, plan)).code, "START_MISMATCH");
  const editedManifest = structuredClone(issued.host.manifest);
  editedManifest.module.module_version = "88.0.0";
  assert.equal((await host.register({ ...issued.host, manifest: editedManifest }, plan)).code, "APPROVAL_MISMATCH");
  const editedSource = { ...issued.host.sourcePolicy, digest: zero };
  assert.equal((await host.register({ ...issued.host, sourcePolicy: editedSource }, plan)).code, "APPROVAL_MISMATCH");
  const wrongRoute = structuredClone(plan);
  wrongRoute.routes.account.destination_id = "fixture.other";
  assert.equal((await host.register(issued.host, wrongRoute)).code, "FORBIDDEN_OPERATION");
  assert.equal((await host.register(issued.host, plan)).code, "DUPLICATE_ID");
  assert.equal(server.requests.length, 0);
  assert.equal((await trace(f)).charged, 0);
});

test("T3.1-02 real HTTP SDK exchange, exact refs and account slot are checked from both sides", async (t) => {
  const steps = [genesisStep(), accountStep(2, system, 487)];
  const f = await runningFixture(t, { steps });
  const candidate = await f.run();
  assert.deepEqual(resultOf(candidate), { ...f.issued.request.input, context_slot: 487, lamports: "123",
    owner: system.owner, executable: false, account_type: "system_account" });
  assert.deepEqual(candidate.observations.map((event) => event.operation_kind),
    ["result.resolve", "result.resolve", "result.resolve"]);
  assert.equal(candidate.refs.length, 1);
  const snapshot = await trace(f);
  assert.equal(snapshot.authority, "UNVERIFIED");
  assert.equal(snapshot.scope, "BROKER_ROUTE_ONLY");
  assert.equal(snapshot.state, "INTACT");
  assert.equal(snapshot.charged, 2);
  assert.deepEqual(snapshot.diagnostics, []);
  assert.deepEqual(validateWitnessSequence(snapshot.events), []);
  assert.equal(f.server.requests.length, 2);
  const outbound = dispatches(snapshot);
  const inbound = responses(snapshot);
  assert.deepEqual(outbound.map((event) => event.wire_request_id), [1, 2]);
  for (let i = 0; i < 2; i++) {
    const observed = f.server.requests[i];
    assert.equal(observed.method, "POST");
    assert.equal(observed.path, "/rpc");
    assert.equal(observed.headers["content-type"], "application/json");
    assert.equal(observed.headers.host, "127.0.0.1:" + f.server.port);
    assert.equal(observed.headers.authorization, undefined);
    const expected = submission(f.grant, steps[i].method, i + 1, i === 0 ? [] :
      [f.issued.request.input.address, { encoding: "jsonParsed", commitment: "confirmed" }]);
    assert.deepEqual(observed.bytes, Buffer.from(expected.body));
    assert.deepEqual((await f.host.resolve(f.grant.handle, outbound[i].request_ref)).bytes, observed.bytes);
    assert.equal(outbound[i].request_ref.content_digest, digest(observed.bytes));
    assert.equal(inbound[i].outcome.status_code, 200);
    assert.equal(bodyRef(inbound[i]).content_digest, steps[i].reply.digest);
    assert.deepEqual((await f.host.resolve(f.grant.handle, bodyRef(inbound[i]))).bytes, Buffer.from(steps[i].reply.bytes));
    assert.deepEqual(validateWitnessPair(outbound[i], inbound[i]), []);
    assert.deepEqual(validateObservationStart(inbound[i], f.issued.host.start, f.issued.host.binding.start_digest), []);
  }
});

test("T3.1-03 wrong genesis, extra operation, altered target, foreign handle and redirect are bounded", async (t) => {
  const wrong = await runningFixture(t, { steps: [genesisStep(1, "wrong-synthetic-genesis")] });
  noResult(await wrong.run(), "NETWORK_MISMATCH");
  assert.equal(wrong.server.requests.length, 1);
  await wrong.close();
  const f = await runningFixture(t);
  assert.equal((await send(f, submission(f.grant))).status, 200);
  const address = f.issued.request.input.address;
  const other = newApproval((body) => { body.run_id = "fixture.foreign"; });
  const foreign = await f.host.register(other.host, planFor(other, f.server, [genesisStep(), accountStep()]));
  assert.ok(foreign.handle);
  const submitted = submission(f.grant, "getAccountInfo", 2, [address, { encoding: "jsonParsed", commitment: "confirmed" }]);
  for (const [frame, code] of [
    [submission(f.grant, "fixture.unapproved", 2), "FORBIDDEN_OPERATION"],
    [submission(f.grant, "getAccountInfo", 2, [address, { encoding: "jsonParsed", commitment: "finalized" }]), "FORBIDDEN_OPERATION"],
    [submission(f.grant, "getAccountInfo", 2, ["11111111111111111111111111111113", { encoding: "jsonParsed", commitment: "confirmed" }]), "FORBIDDEN_OPERATION"],
    [{ ...submitted, handle: foreign.handle }, "START_MISMATCH"],
    [{ ...submitted, path: "/fixture-other" }, "MALFORMED_INPUT"],
    [{ ...submitted, body: "{" }, "FORBIDDEN_OPERATION"],
  ]) assert.equal((await send(f, frame)).code, code);
  assert.equal(f.server.requests.length, 1);
  const observed = await trace(f);
  assert.equal(dispatches(observed).length, 1);
  assert.equal(denials(observed).length, 6);
  assert.ok(denials(observed).every((event) => event.operation.mode === "OBSERVED"));
  await f.close();

  const redirected = await runningFixture(t, { steps: [{ method: "getGenesisHash",
    reply: { ...http(302, Buffer.alloc(0)), location: "/fixture-other" } }] });
  noResult(await redirected.run(), "FORBIDDEN_OPERATION");
  assert.equal(redirected.server.requests.length, 1);
  assert.equal(responses(await trace(redirected))[0].outcome.status_code, 302);
});

test("T3.1-04 403, bounded 429 and 503 retries, limits, timeout and client cancellation", async (t) => {
  const deniedHttp = await runningFixture(t, { steps: [genesisStep(), rawAccount("", undefined, 403)] });
  const forbidden = await deniedHttp.run();
  noResult(forbidden, "RPC_FORBIDDEN");
  assert.deepEqual(forbidden.legacy, { code: "RPC_UNAVAILABLE", retryable: false });
  assert.equal(deniedHttp.server.requests.length, 2);
  await deniedHttp.close();
  const retry = await runningFixture(t, { steps: [
    { method: "getGenesisHash", reply: http(429, Buffer.alloc(0)) }, genesisStep(2),
    rawAccount("", undefined, 503), accountStep(4),
  ] });
  resultOf(await retry.run());
  assert.equal(retry.server.requests.length, 4);
  const repeated = await trace(retry);
  assert.equal(repeated.charged, 4);
  assert.deepEqual(dispatches(repeated).map((event) => event.wire_request_id), [1, 2, 3, 4]);
  assert.notEqual(dispatches(repeated)[2].binding.attempt_id, dispatches(repeated)[3].binding.attempt_id);
  assert.equal(dispatches(repeated)[2].binding.operation_id, dispatches(repeated)[3].binding.operation_id);
  await retry.close();
  const capped = await runningFixture(t, {
    issued: newApproval(({ budget }) => {
      budget.hard_max_dispatch_attempts = 2;
      budget.hard_max_rpc_dispatch_attempts = 2;
      budget.soft_dispatch_threshold = 2;
    }),
  });
  noResult(await capped.run(), "HARD_BUDGET_EXCEEDED");
  assert.equal(capped.server.requests.length, 2);
  await capped.close();
  const blockedRetry = await runningFixture(t, {
    issued: newApproval(({ budget }) => {
      budget.operations.find((item) => item.operation_kind === "rpc.account.read").retry_on = ["RPC_RATE_LIMITED"];
    }),
    steps: [genesisStep(), rawAccount("", undefined, 503), accountStep(3)],
  });
  noResult(await blockedRetry.run(), "HARD_BUDGET_EXCEEDED");
  assert.equal(blockedRetry.server.requests.length, 2);
  assert.ok(denials(await trace(blockedRetry)).length > 0);
  await blockedRetry.close();

  const stall = [{ method: "getGenesisHash", reply: { kind: "TIMEOUT" } }];
  const timeout = await runningFixture(t, {
    issued: newApproval(({ budget }) => { budget.max_elapsed_ms = 700; }), steps: stall,
  });
  noResult(await timeout.run(), "RPC_TIMEOUT");
  await timeout.server.waitResponsesClosed(1);
  assert.equal(timeout.server.requests.length, 1);
  await timeout.close();
  const cancelled = await runningFixture(t, { steps: stall });
  const controller = new AbortController();
  const pending = send(cancelled, submission(cancelled.grant), controller.signal);
  const aborted = assert.rejects(pending, { code: "RPC_TIMEOUT" });
  await cancelled.server.waitRequests(1);
  await assert.rejects(send(cancelled, submission(cancelled.grant)), { code: "FORBIDDEN_OPERATION" });
  controller.abort();
  await aborted;
  await cancelled.server.waitResponsesClosed(1);
  let observed = await trace(cancelled);
  for (let i = 0; !observed.diagnostics.includes("CLIENT_CANCELLED") && i < 20; i++) {
    await delay(15);
    observed = await trace(cancelled);
  }
  assert.deepEqual(observed.diagnostics, ["CLIENT_CANCELLED"]);
  assert.equal(cancelled.server.requests.length, 1);
  assert.equal(observed.state, "INCOMPLETE");
});

test("T3.1-05 streaming caps, truncation and unqualified raw wire cannot yield a projection", async (t) => {
  const qualification = qualifyRaw();
  assert.equal(qualification.length, 16);
  assert.ok(qualification.every(({ raw }) => raw === "UNSUPPORTED"));
  assert.deepEqual(qualification.filter(({ id, decodedGate }) => id !== "R16" && decodedGate === "ACCEPT").map(({ id }) => id),
    ["R02", "R03", "R04", "R08", "R12"]);
  assert.deepEqual(qualifyAdditionalBounds(), [
    { id: "ITEM_COUNT", decodedGate: "REJECT" }, { id: "NUMERIC_OVERFLOW", decodedGate: "REJECT" },
    { id: "ROUNDED_FRACTION", decodedGate: "ACCEPT" },
  ]);
  const canonical = accountStep();
  const text = Buffer.from(canonical.reply.bytes).toString();
  const negative = [
    rawAccount("{"), rawAccount(new Uint8Array([0xc3, 0x28])), accountStep(11),
    rawAccount(text.replace('"slot":100', '"slot":99,"slot":100'), canonical.reply.pin),
    rawAccount(text.replace('"slot":100', '"slot":1e2'), canonical.reply.pin),
    rawAccount(text.replace('"slot":100', '"slot":9007199254740993')),
    rawAccount(text.replace('"lamports":123', '"lamports":9007199254740993')),
    rawAccount(text.replace('"slot":100', '"slot":-0')),
    { ...canonical, actual: rawAccount(text.replace('"lamports":123', '"lamports":124')).reply },
  ];
  for (const step of negative) {
    const fixture = await runningFixture(t, { steps: [genesisStep(), step] });
    try {
      noResult(await fixture.run());
      assert.equal(fixture.server.requests.length, 2);
    } finally { await fixture.close(); }
  }
  for (const [actual, code] of [
    [{ kind: "CHUNKED", chunks: [Buffer.alloc(5000, 120), Buffer.alloc(5000, 120)] }, "SIZE_LIMIT"],
    [{ kind: "TRUNCATED" }, "RPC_UNAVAILABLE"],
  ]) {
    const fixture = await runningFixture(t, { steps: [genesisStep(), { ...canonical, actual }] });
    noResult(await fixture.run(), code);
    const observed = await trace(fixture);
    assert.equal(observed.state, "INCOMPLETE");
    assert.equal(observed.gaps[0].status, 200);
    const prefix = observed.gaps[0].prefix_ref;
    assert.equal(prefix.format_id, "broker-json-rpc-prefix");
    const partialBytes = code === "SIZE_LIMIT" ? Buffer.alloc(fixture.issued.host.contract.budget.max_payload_bytes, 120) :
      Buffer.from("fixture prefix");
    assert.deepEqual((await fixture.host.resolve(fixture.grant.handle, prefix)).bytes, partialBytes);
    assert.equal(prefix.content_digest, digest(partialBytes));
    assert.equal(responses(observed).at(-1).outcome.type, "TRANSPORT_ERROR");
    assert.equal(Object.hasOwn(responses(observed).at(-1).outcome, "response_ref"), false);
    assert.equal(fixture.server.requests.length, 2);
    await fixture.close();
  }
});

test("T3.1-06 overlapping wire IDs keep separate run refs, bytes and ordered host observations", async (t) => {
  const steps = [genesisStep(), accountStep()];
  const a = await runningFixture(t, { steps });
  const b = newApproval((body) => { body.run_id = "fixture.parallel"; body.nonce = "cd".repeat(16); });
  const serverB = await loopbackFixture(steps);
  t.after(() => serverB.close());
  const grantB = await a.host.register(b.host, planFor(b, serverB, steps));
  assert.ok(grantB.handle);
  const [first, second] = await Promise.all([a.run(), brokerCore(b.host.manifest, grantB, a.host).run(b.request, b.host)]);
  assert.deepEqual(resultOf(first), resultOf(second));
  assert.equal(a.server.requests.length, 2);
  assert.equal(serverB.requests.length, 2);
  const observedA = await trace(a);
  const observedB = (await a.host.snapshot(grantB.handle)).snapshot;
  for (const snapshot of [observedA, observedB]) {
    assert.deepEqual(snapshot.events.map((event) => event.sequence), [1, 2, 3, 4, 5, 6]);
    assert.deepEqual(dispatches(snapshot).map((event) => event.wire_request_id), [1, 2]);
    assert.deepEqual(validateWitnessSequence(snapshot.events), []);
  }
  const refA = bodyRef(responses(observedA)[1]);
  const refB = bodyRef(responses(observedB)[1]);
  assert.equal(refA.content_digest, refB.content_digest);
  assert.notEqual(refA.opaque_id, refB.opaque_id);
  assert.equal((await a.host.resolve(a.grant.handle, refB)).code, "INVALID_REFERENCE");
  assert.equal((await a.host.resolve(a.grant.handle, { ...refA, content_digest: zero })).code, "INVALID_REFERENCE");
  assert.equal((await a.host.resolve(a.grant.handle, { ...refA, source_id: "fixture.other" })).code, "INVALID_REFERENCE");
  assert.equal((await a.host.resolve(a.grant.handle, { ...refA, opaque_id: "fixture.unrecorded" })).code, "INVALID_REFERENCE");
  assert.deepEqual((await a.host.resolve(a.grant.handle, refA)).bytes, Buffer.from(steps[1].reply.bytes));
  noResult(await brokerCore(b.host.manifest, a.grant, a.host).run(b.request, b.host), "START_MISMATCH");
  assert.equal(a.server.requests.length, 2);
});

test("T3.1-07 capture failure preserves actual dispatch and carries an incomplete diagnostic", async (t) => {
  const f = await runningFixture(t, { adjust: (plan) => { plan.dropResponseAt = 2; } });
  const result = await f.run();
  noResult(result, "CAPTURE_INCOMPLETE");
  assert.equal(result.observations.length, 0);
  assert.equal(f.server.requests.length, 2);
  const snapshot = await trace(f);
  assert.equal(snapshot.authority, "UNVERIFIED");
  assert.equal(snapshot.state, "INCOMPLETE");
  assert.equal(snapshot.charged, 2);
  assert.equal(snapshot.dispatches, 2);
  assert.equal(responses(snapshot).length, 1);
  assert.deepEqual(snapshot.gaps, [{ code: "RESPONSE_CAPTURE_LOST", attempt_id: dispatches(snapshot)[1].binding.attempt_id, status: 200 }]);
  assert.doesNotMatch(JSON.stringify(snapshot), /"verdict"|"bytes"/);
});

function manualFrame(channel, data) {
  const content = readFrame(channel, REQUEST_FRAME_BYTES, 3500);
  channel.write(data);
  return content;
}

test("T3.1-08 private IPC verbs, bounded frames and worker/channel cleanup", async (t) => {
  const f = await runningFixture(t);
  for (const extra of [
    { action: "snapshot" }, { action: "resolve" }, { action: "register" }, { action: "append" },
    { clock: 0 }, { destination: "fixture.unapproved" }, { headers: { "content-type": "application/json", authorization: "fixture-marker" } },
  ]) {
    const packet = await send(f, { ...submission(f.grant), ...extra });
    assert.equal(packet.code, "MALFORMED_INPUT");
    assert.equal(Object.hasOwn(packet, "snapshot"), false);
    assert.equal(Object.hasOwn(packet, "bytes"), false);
  }
  const channels = [f.grant.channel];
  const malformed = [
    [(line) => line + "\n" + line + "\n", "MALFORMED_INPUT"],
    [() => Buffer.alloc(REQUEST_FRAME_BYTES + 32, 120), "SIZE_LIMIT"],
    [() => "{", "RPC_TIMEOUT"],
  ];
  for (const [index, [encode, code]] of malformed.entries()) {
    const issued = newApproval((body) => { body.run_id = `fixture.frame-${index}`; });
    const grant = await f.host.register(issued.host, f.plan);
    assert.ok(grant.channel);
    channels.push(grant.channel);
    assert.equal((await manualFrame(grant.channel, encode(JSON.stringify(submission(grant))))).code, code);
    assert.equal((await trace({ host: f.host, grant })).charged, 0);
  }
  const overflow = newApproval((body) => { body.run_id = "fixture.frame-overflow"; });
  assert.equal((await f.host.register(overflow.host, f.plan)).code, "SIZE_LIMIT");
  for (let i = 0; i < 32; i++) await send(f, { ...submission(f.grant), action: "append" });
  const exhausted = await trace(f);
  assert.equal(exhausted.state, "INCOMPLETE");
  assert.equal(exhausted.retainedRecords, 32);
  assert.ok(exhausted.diagnostics.includes("RETENTION_LIMIT"));
  assert.equal((await send(f, submission(f.grant))).code, "CAPTURE_INCOMPLETE");
  assert.equal(f.server.requests.length, 0);
  assert.equal((await trace(f)).charged, 0);
  await f.host.close();
  assert.ok(channels.every((channel) => channel.destroyed));
  assert.throws(() => process.kill(f.host.pid, 0), { code: "ESRCH" });
  await f.server.close();
});

test("T3.1-09 preserved synthetic Inspector, local record and public discovery", async () => {
  const inspector = issuedCase();
  const local = issuedCase("record");
  const former = pilot({ inspector, local });
  const synthetic = await former.run(inspector.request, inspector.host);
  resultOf(synthetic);
  assert.ok(synthetic.observations.every((event) => event.stream_id === "t2-fixture"));
  const localResult = await former.run(local.request, local.host);
  resultOf(localResult);
  assert.ok(localResult.observations.every((event) => !Object.hasOwn(event, "wire_request_id")));
  let calls = 0;
  const discovery = await new Gateway({ fetcher: () => { calls++; throw new Error("Unexpected fixture dispatch."); } })
    .run("protocol_info", { schema_version: 1, network: DEVNET });
  assert.equal(discovery.status, "ok");
  assert.equal(discovery.usage.rpc_calls, 0);
  assert.equal(calls, 0);
  assert.deepEqual(listTools({ surface: "remote" }).map(({ name }) => name), [
    "protocol_info", "inspect", "discover", "simulate", "build_self_test", "verify_self_test", "prepare_feedback",
  ]);
});

test("T3.1-10 pinned legacy lockfiles and AMS registry remain in the acceptance suite", () => {
  for (const [path, sha] of [
    ["package-lock.json", "1cba64c3a48eea481a580be1f57e5c1124b25299b8f9ca19f0786e76229c4a13"],
    ["program/local-tests/package-lock.json", "a28d85c7c4f62b22d913072ceedb2dbdd797d72fcbb7aca9f8d8ea8f179fb357"],
    ["packages/remote/package-lock.json", "5b72398c06778d251b7fb88bae2529419fca6fbd1a4ae25abe333d8b292a5383"],
  ]) assert.equal(digest(readFileSync(new URL("../" + path, import.meta.url))), sha);
  const catalog = JSON.parse(readFileSync(new URL("../schema/response.envelope.json", import.meta.url)));
  assert.equal(catalog.properties.operation.enum.length, 7);
});

test("N-04 broker-derived result requires operator-held matching request evidence", async t=>{
  const {createCore}=await import("../packages/core/dist/index.js");
  const {createBrokerInspectorAdapter}=await import("../packages/modules/solana-inspect/dist/index.js");
  const {prepareBrokerTransport,createBrokerRequestCapture}=await import("../packages/broker/client.mjs");
  for(const mode of ["no-reader","no-account","tampered-bytes"]){
    const f=await runningFixture(t);
    const adapter=createBrokerInspectorAdapter(f.issued.host.manifest,ctx=>prepareBrokerTransport(f.grant,ctx));
    const read=createBrokerRequestCapture(f.host,f.grant);
    const core=createCore([adapter],mode==="no-reader"?undefined:async binding=>{
      const capture=await read(binding);
      assert.ok(capture);
      if(mode==="no-account")return {...capture,events:capture.events.filter(e=>e.operation_kind!=="rpc.account.read")};
      const records=capture.records.map(r=>r.ref.format_id==="broker-json-rpc-request"?{...r,bytes:new Uint8Array([0])}:r);
      return {...capture,records};
    });
    const result=await core.run(f.issued.request,f.issued.host);
    noResult(result,"UNCORRELATED_OBSERVATION");
    assert.equal(f.server.requests.length,2);
    await f.close();
  }
});
