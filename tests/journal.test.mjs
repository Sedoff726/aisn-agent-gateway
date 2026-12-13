import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { chmodSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { DEVNET, Gateway } from "#aisn/sdk";
import { parseRecord, validateObservationStart, validateWitnessPair } from "#aisn/ams";
import { launchBroker } from "../packages/broker/host.mjs";
import { sealCheckpoint } from "../packages/broker/journal/checkpoint.mjs";
import { digest, jsonBytes, identityFor } from "../packages/broker/journal/model.mjs";
import { openJournal, provisionJournal } from "../packages/broker/journal/storage.mjs";
import { listTools } from "../packages/transport/core.mjs";
import { accountStep, genesisStep, issuedCase, pilot } from "./t2/fixtures.mjs";
import { brokerCore, loopbackFixture, newApproval, planFor, runningFixture, submission } from "./t31/fixtures.mjs";
import { qualifyRaw } from "./t31/raw-qualification.mjs";
import { copyJournal, databasePath, journalFixture, operator, registry, splitAccountSource, withDatabase } from "./t32/fixtures.mjs";

const zero = "0".repeat(64);
const events = (snapshot, stage) => snapshot.events.filter((event) => event.event_kind === stage);
const replyRef = (snapshot, i) => events(snapshot, "RESPONSE")[i].outcome.response_ref;
const resolved = (result) => { assert.equal(result.checkpoint_state, "CURRENT", result.code); return result; };
const sealed = (result) => { assert.equal(result.integrity, "SEALED", result.code); return result.trust; };
const denied = (value, code) => {
  assert.equal(value.code, code);
  assert.equal(Object.hasOwn(value, "bytes"), false);
  assert.equal(Object.hasOwn(value, "verdict"), false);
};
const readStage = (fixture, stage) => once(fixture.phases, stage, { signal: AbortSignal.timeout(4000) });

test("T3.2-01 durable approved registration precedes HTTP and survives restart without replay", async (t) => {
  const f = await journalFixture(t);
  const { host: approved } = f.issued;
  const row = withDatabase(f.journal, (db) => db.prepare("SELECT start, registration FROM runs").get());
  const { approved: stored, plan, limits } = JSON.parse(Buffer.from(row.registration));
  assert.equal(row.start, approved.binding.start_digest);
  assert.deepEqual(stored.binding, approved.binding);
  assert.deepEqual(stored.start, approved.start);
  assert.deepEqual(stored.sourcePolicy, approved.sourcePolicy);
  assert.deepEqual(plan, f.plan);
  assert.equal(limits.maxCalls, 4);
  assert.equal(f.server.requests.length, 0);
  assert.deepEqual(f.anchors.map(({ stage }) => stage), ["REGISTER"]);
  assert.equal((await f.host.register(approved, f.plan)).code, "DUPLICATE_ID");
  const changedPlan = structuredClone(f.plan);
  changedPlan.steps[1].expected.digest = zero;
  assert.equal((await f.host.register(approved, changedPlan)).code, "JOURNAL_CONFLICT");
  for (const altered of [
    { ...approved, binding: { ...approved.binding, nonce: "01".repeat(16) } },
    { ...approved, manifest: { ...approved.manifest, module: { ...approved.manifest.module, module_version: "99.0.0" } } },
    { ...approved, start: { ...approved.start, deadline: approved.start.registered_at } },
  ]) assert.ok((await f.host.register(altered, f.plan)).code);
  const wrongRoute = structuredClone(f.plan);
  wrongRoute.routes.account.destination_id = "fixture.other-destination";
  assert.equal((await f.host.register(approved, wrongRoute)).code, "FORBIDDEN_OPERATION");
  const alternateApproval = newApproval((contract) => { contract.nonce = "11".repeat(16); });
  assert.equal((await f.host.register(alternateApproval.host, f.plan)).code, "JOURNAL_CONFLICT");
  assert.throws(() => provisionJournal(f.journal), { code: "JOURNAL_CONFLICT" });
  await f.host.close();
  const restarted = await launchBroker(approved.manifest, { journal: f.journal });
  try { assert.equal((await restarted.register(approved, f.plan)).code, "DUPLICATE_ID"); }
  finally { await restarted.close(); }
  assert.equal(f.server.requests.length, 0);
  assert.equal(withDatabase(f.journal, (db) => db.prepare("SELECT count(*) AS n FROM runs").get().n), 1);
  assert.equal(resolved(await f.resolve(sealed(f.seal("CLOSED")))).summary.counts.charged, 0);
});

test("T3.2-02 actual HTTP exchanges, exact durable request/response pairs and independent slot evidence", async (t) => {
  const steps = [genesisStep(), accountStep(2, undefined, 847)];
  const f = await journalFixture(t, { steps });
  const candidate = await f.run();
  assert.equal(candidate.authority, "UNVERIFIED");
  assert.equal(candidate.status, "UNVERIFIED_RESULT");
  assert.equal(candidate.value.context_slot, 847);
  assert.equal(candidate.observations.filter((event) => event.event_kind === "DISPATCH" && event.operation_kind === "result.resolve").length, 1);
  assert.equal(f.server.requests.length, 2);
  const trust = sealed(await f.finish());
  const snapshot = resolved(await f.resolve(trust));
  assert.equal(snapshot.summary.state, "CLOSED");
  assert.equal(snapshot.summary.counts.charged, 2);
  assert.equal(snapshot.summary.counts.dispatched, 2);
  assert.equal(snapshot.summary.counts.responded, 2);
  assert.equal(snapshot.local_result, "UNOBSERVED");
  const sent = events(snapshot, "DISPATCH"), received = events(snapshot, "RESPONSE");
  for (const [i, request] of f.server.requests.entries()) {
    assert.equal(request.path, "/rpc");
    assert.equal(request.method, "POST");
    assert.equal(sent[i].wire_request_id, i + 1);
    assert.equal(received[i].outcome.status_code, 200);
    assert.deepEqual(validateWitnessPair(sent[i], received[i]), []);
    assert.deepEqual(validateObservationStart(received[i], f.issued.host.start, f.identity.start_digest), []);
    assert.deepEqual(resolved(await f.resolve(trust, "resolveRecord", sent[i].request_ref)).bytes, request.bytes);
    assert.equal(sent[i].request_ref.content_digest, digest(request.bytes));
    assert.deepEqual(resolved(await f.resolve(trust, "resolveRecord", replyRef(snapshot, i))).bytes, Buffer.from(steps[i].reply.bytes));
  }
  assert.deepEqual(snapshot.coverage[0].obligations.map(({ completeness }) => completeness), ["COMPLETE", "COMPLETE", "UNKNOWN"]);
  assert.equal(snapshot.whole_environment, "UNKNOWN");
});

test("T3.2-03 a new read-only process resolves exact bytes and range after the worker exits", async (t) => {
  const f = await journalFixture(t);
  await f.run();
  const trust = sealed(await f.finish());
  assert.throws(() => process.kill(f.host.pid, 0), { code: "ESRCH" });
  const path = databasePath(f.journal);
  const before = readFileSync(path);
  const beforeFiles = readdirSync(f.journal.directory);
  const snapshot = resolved(await f.resolve(trust));
  assert.notEqual(snapshot.reader_pid, f.host.pid);
  assert.notEqual(snapshot.reader_pid, process.pid);
  assert.throws(() => process.kill(snapshot.reader_pid, 0), { code: "ESRCH" });
  const span = snapshot.ranges[0];
  const got = resolved(await f.resolve(trust, "resolveRange", span));
  assert.equal(got.range_state, "OBSERVED");
  assert.equal(span.count, 6);
  assert.equal(digest(got.bytes), span.resolver_ref.content_digest);
  assert.deepEqual(got.event_bytes.map((bytes) => JSON.parse(bytes)), snapshot.events);
  assert.deepEqual(resolved(await f.resolve(trust, "resolveRecord", span.resolver_ref)).bytes, got.bytes);
  const db = openJournal(f.journal, "reader");
  try {
    assert.equal(db.prepare("PRAGMA query_only").get().query_only, 1);
    assert.throws(() => db.prepare("DELETE FROM entries").run(), /readonly/i);
  } finally { db.close(); }
  assert.deepEqual(readFileSync(path), before);
  assert.deepEqual(readdirSync(f.journal.directory), beforeFiles);
  assert.equal(statSync(path).mode & 0o777, 0o600);
});

test("T3.2-04 equal wire IDs and bytes remain separate across run, source and registry", async (t) => {
  const a = await journalFixture(t);
  const b = newApproval((body) => { splitAccountSource(body); body.run_id = "fixture.parallel-journal"; body.nonce = "bc".repeat(16); });
  const second = await loopbackFixture(a.steps);
  a.addCleanup(second.close);
  const identity = identityFor(registry, b.host.binding);
  const grant = await a.host.register(b.host, planFor(b, second, a.steps));
  assert.ok(grant.channel, grant.code);
  const results = await Promise.all([a.run(), brokerCore(b.host.manifest, grant, a.host).run(b.request, b.host)]);
  assert.deepEqual(results[0].value, results[1].value);
  assert.equal(a.server.requests.length, 2);
  assert.equal(second.requests.length, 2);
  await a.host.close();
  const trustA = sealed(a.seal("CLOSED"));
  const trustB = sealed(sealCheckpoint({ ...a, identity, anchor: a.host.anchor(identity.start_digest), terminal: "CLOSED" }));
  const snapA = resolved(await a.resolve(trustA));
  const snapB = resolved(await a.resolve(trustB, "snapshot", undefined, { identity }));
  const refA = replyRef(snapA, 1), refB = replyRef(snapB, 1);
  assert.equal(refA.content_digest, refB.content_digest);
  assert.notEqual(refA.opaque_id, refB.opaque_id);
  assert.equal(snapB.losses.length, 0);
  assert.deepEqual(snapB.summary.streams.map(({ high_water }) => high_water), [3, 3]);
  assert.equal(snapB.coverage.every(({ unknown_spans }) => unknown_spans.length === 0), true);
  assert.deepEqual(resolved(await a.resolve(trustB, "resolveRecord", refB, { identity })).bytes, Buffer.from(a.steps[1].reply.bytes));
  denied(await a.resolve(trustA, "resolveRecord", refB), "INVALID_REFERENCE");
  denied(await a.resolve(trustA, "resolveRecord", { ...refA, source_id: "fixture.other" }), "INVALID_REFERENCE");
  denied(await a.resolve(trustA, "resolveRecord", { ...refA, content_digest: zero }), "INVALID_REFERENCE");
  denied(await a.resolve(trustA, "snapshot", undefined, { journal: { ...a.journal, registry: { ...registry, namespace: "fixture.other" } } }), "REGISTRY_MISMATCH");
  const range = snapA.ranges[0];
  for (const edit of [{ count: range.count - 1 }, { epoch: 2 }, { last_sequence: 4 }, { source_id: "fixture.other" }]) {
    denied(await a.resolve(trustA, "resolveRange", { ...range, ...edit }), "INVALID_REFERENCE");
  }
});

test("T3.2-05 transaction rollback and deterministic crash barriers preserve unknown versus observed send", async (t) => {
  for (const [fault, sends, stages] of [
    ["RESERVATION_ROLLBACK", 0, []], ["DISPATCH_ROLLBACK", 1, ["RESERVATION"]],
    ["RESPONSE_ROLLBACK", 1, ["RESERVATION", "DISPATCH"]],
  ]) {
    const f = await journalFixture(t, { fault });
    const result = await f.run();
    assert.equal(result.code, "CAPTURE_INCOMPLETE");
    assert.equal(f.server.requests.length, sends);
    const snap = resolved(await f.resolve(sealed(await f.finish())));
    assert.deepEqual(snap.events.map(({ event_kind }) => event_kind), stages);
    const refs = withDatabase(f.journal, (db) => db.prepare("SELECT reference FROM bodies").all());
    assert.equal(refs.some(({ reference }) => JSON.parse(Buffer.from(reference)).format_id === "broker-json-rpc-response"), false);
    assert.ok(snap.diagnostics.includes("WORKER_CAPTURE_INCOMPLETE"));
    if (fault === "DISPATCH_ROLLBACK") assert.equal(snap.pending[0].code, "SEND_UNKNOWN");
    await f.close();
  }
  for (const sends of [0, 2]) {
    const steps = sends ? [genesisStep(), { method: "getAccountInfo", reply: { kind: "TIMEOUT" } }] :
      [{ method: "getGenesisHash", reply: { kind: "TIMEOUT" } }];
    const f = await journalFixture(t, { steps, fault: sends ? undefined : "PAUSE_RESERVATION" });
    if (sends) assert.equal((await f.send()).status, 200);
    const barrier = readStage(f, sends ? "DISPATCH" : "RESERVATION");
    const frame = sends ? submission(f.grant, "getAccountInfo", 2,
      [f.issued.request.input.address, { encoding: "jsonParsed", commitment: "confirmed" }]) : submission(f.grant);
    const inFlight = f.send(frame).catch((error) => ({ code: error.code }));
    await barrier;
    if (sends) await f.server.waitRequests(2);
    assert.equal(f.server.requests.length, sends);
    process.kill(f.host.pid, "SIGKILL");
    await f.host.close();
    await inFlight;
    denied(f.seal("CLOSED"), "JOURNAL_UNFINISHED");
    const trust = sealed(f.seal("RECOVERED"));
    const snap = resolved(await f.resolve(trust));
    assert.equal(snap.summary.state, "RECOVERED");
    assert.equal(snap.summary.counts.charged, sends || 1);
    assert.equal(snap.summary.counts.dispatched, sends);
    assert.equal(snap.pending[0].code, sends ? "RESPONSE_UNKNOWN" : "SEND_UNKNOWN");
    assert.equal(snap.losses.length, 0);
    assert.equal(snap.coverage[0].unknown_spans.length, 1);
    if (sends) {
      const oldResponse = resolved(await f.resolve(trust, "resolveRecord", replyRef(snap, 0)));
      assert.deepEqual(oldResponse.bytes, Buffer.from(steps[0].reply.bytes));
      assert.equal(resolved(await f.resolve(trust, "resolveRange", snap.ranges[0])).range.count, 5);
    }
    const restart = await launchBroker(f.issued.host.manifest, { journal: f.journal });
    try { assert.equal((await restart.register(f.issued.host, f.plan)).code, "DUPLICATE_ID"); }
    finally { await restart.close(); }
    assert.equal(f.server.requests.length, sends);
    await f.close();
  }
});

test("T3.2-06 bounded prefixes and capture capacity fail closed without losing retained bytes", async (t) => {
  for (const [actual, prefix, code] of [
    [{ kind: "TRUNCATED" }, Buffer.from("fixture prefix"), "RPC_UNAVAILABLE"],
    [{ kind: "CHUNKED", chunks: [Buffer.alloc(5000, 120), Buffer.alloc(5000, 120)] }, Buffer.alloc(8192, 120), "SIZE_LIMIT"],
  ]) {
    const f = await journalFixture(t, { steps: [genesisStep(), { ...accountStep(), actual }] });
    assert.equal((await f.run()).code, code);
    const trust = sealed(await f.finish());
    const snap = resolved(await f.resolve(trust));
    const gap = snap.gaps.find(({ code }) => code === "BODY_INCOMPLETE");
    assert.equal(f.server.requests.length, 2);
    assert.equal(events(snap, "RESPONSE").at(-1).outcome.type, "TRANSPORT_ERROR");
    assert.equal(gap.prefix_ref.format_id, "broker-json-rpc-prefix");
    assert.deepEqual(resolved(await f.resolve(trust, "resolveRecord", gap.prefix_ref)).bytes, prefix);
    assert.equal(snap.coverage[0].unknown_spans.length, 1);
    await f.close();
  }
  const cancelled = await journalFixture(t, { steps: [{ method: "getGenesisHash", reply: { kind: "TIMEOUT" } }] });
  const controller = new AbortController();
  const blocked = assert.rejects(cancelled.send(submission(cancelled.grant), controller.signal), { code: "RPC_TIMEOUT" });
  await cancelled.server.waitRequests(1);
  const observed = readStage(cancelled, "RESPONSE");
  controller.abort();
  await Promise.all([blocked, observed]);
  const cancelledSnap = resolved(await cancelled.resolve(sealed(await cancelled.finish())));
  assert.ok(cancelledSnap.diagnostics.includes("CLIENT_CANCELLED"));
  assert.equal(cancelledSnap.summary.counts.dispatched, 1);
  await cancelled.close();

  const limited = await journalFixture(t);
  for (let i = 0; i < 31; i++) await limited.send({ ...submission(limited.grant), action: "append" });
  denied(await limited.send(), "CAPTURE_INCOMPLETE");
  assert.equal(limited.server.requests.length, 0);
  await limited.host.close();
  withDatabase(limited.journal, (db) => {
    db.exec("BEGIN EXCLUSIVE");
    try { denied(limited.seal("RECOVERED"), "JOURNAL_UNAVAILABLE"); }
    finally { db.exec("ROLLBACK"); }
  }, false);
  const limitedSnap = resolved(await limited.resolve(sealed(limited.seal("CLOSED"))));
  assert.equal(events(limitedSnap, "DENIED").length, 31);
  assert.ok(limitedSnap.diagnostics.includes("RETENTION_LIMIT"));
  assert.equal(limitedSnap.summary.counts.charged, 0);
  const reopened = await launchBroker(limited.issued.host.manifest, { journal: limited.journal });
  try {
    for (let i = 0; i < 4; i++) {
      const issued = newApproval((contract) => { contract.run_id = `fixture.capacity-${i}`; });
      const grant = await reopened.register(issued.host, planFor(issued, limited.server, limited.steps));
      if (i < 3) assert.ok(grant.channel, grant.code);
      else assert.equal(grant.code, "JOURNAL_LIMIT");
    }
  } finally { await reopened.close(); }
  assert.equal(limited.server.requests.length, 0);
});

test("T3.2-07 signed checkpoint detects changed, missing, added or reordered fixtures and never reseals them", async (t) => {
  const f = await journalFixture(t);
  await f.run();
  const checkpoint = await f.finish();
  const trust = sealed(checkpoint);
  for (const edit of [
    (db) => { const { meta } = db.prepare("SELECT meta FROM entries WHERE ordinal=2").get();
      const event = JSON.parse(Buffer.from(meta)); event.at = "2026-01-01T00:00:00.000Z";
      db.prepare("UPDATE entries SET meta=? WHERE ordinal=2").run(jsonBytes(event)); },
    (db) => db.exec("DELETE FROM entries WHERE ordinal=2"),
    (db) => db.exec("INSERT INTO entries SELECT start,20,meta FROM entries WHERE ordinal=2"),
    (db) => db.exec("UPDATE entries SET ordinal=20 WHERE ordinal=2; UPDATE entries SET ordinal=2 WHERE ordinal=5; UPDATE entries SET ordinal=5 WHERE ordinal=20"),
    (db) => db.exec("UPDATE bodies SET bytes=x'78' WHERE ordinal=3"),
    (db) => db.exec("DELETE FROM bodies WHERE ordinal=3"),
    (db) => {
      const { reference } = db.prepare("SELECT reference FROM bodies WHERE ordinal=3").get();
      const ref = JSON.parse(Buffer.from(reference)); ref.content_digest = zero;
      db.prepare("UPDATE bodies SET reference=? WHERE ordinal=3").run(jsonBytes(ref));
    },
  ]) {
    const journal = copyJournal(f);
    withDatabase(journal, edit, false);
    const result = await f.resolve(trust, "snapshot", undefined, { journal });
    assert.equal(result.checkpoint_state, "UNKNOWN");
    assert.ok(["JOURNAL_CORRUPT", "CHECKPOINT_DATA_MISMATCH"].includes(result.code), result.code);
    assert.equal(Object.hasOwn(result, "coverage"), false);
    const reseal = sealCheckpoint({ ...f, journal, anchor: checkpoint.anchor });
    assert.equal(reseal.checkpoint_state, "UNKNOWN");
    assert.equal(Object.hasOwn(reseal, "trust"), false);
  }
  const foreign = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "der" }).toString("base64");
  denied(await f.resolve({ ...trust, public_key: foreign }), "CHECKPOINT_SIGNATURE_INVALID");
  const path = join(trust.directory, trust.file);
  const edited = JSON.parse(readFileSync(path));
  const signature = Buffer.from(edited.signature, "base64");
  signature[0] ^= 1;
  edited.signature = signature.toString("base64");
  writeFileSync(path, jsonBytes(edited));
  denied(await f.resolve(trust), "CHECKPOINT_SIGNATURE_INVALID");
});

test("T3.2-08 pinned latest expectation detects old valid artifacts, database rollback and unavailability", async (t) => {
  const f = await journalFixture(t);
  await f.run();
  const older = sealed(f.seal());
  const backup = copyJournal(f);
  assert.equal(resolved(await f.resolve(older)).summary.state, "OPEN");
  await f.host.close();
  const latest = sealed(f.seal("CLOSED", older));
  assert.notEqual(older.id, latest.id);
  assert.equal(resolved(await f.resolve(latest)).summary.state, "CLOSED");
  assert.equal((await f.resolve({ ...older, id: latest.id }, "snapshot", undefined, { journal: backup })).checkpoint_state, "STALE");
  denied(await f.resolve(latest, "snapshot", undefined, { journal: backup }), "CHECKPOINT_DATA_MISMATCH");
  denied(await f.resolve({ ...latest, id: undefined }), "CHECKPOINT_UNPINNED");
  denied(await f.resolve({ ...latest, file: `${zero}.checkpoint` }), "CHECKPOINT_UNAVAILABLE");
  const directory = join(f.root, "unavailable");
  mkdirSync(directory, { mode: 0o700 });
  const unavailable = { ...f.journal, directory };
  denied(await f.resolve(latest, "snapshot", undefined, { journal: unavailable }), "JOURNAL_UNAVAILABLE");
  await assert.rejects(launchBroker(f.issued.host.manifest, { journal: unavailable }), { code: "JOURNAL_UNAVAILABLE" });
  assert.deepEqual(readdirSync(directory), []);
  writeFileSync(databasePath(unavailable), "non-SQLite fixture bytes".repeat(8), { mode: 0o600 });
  denied(await f.resolve(latest, "snapshot", undefined, { journal: unavailable }), "JOURNAL_CORRUPT");
});

test("T3.2-09 a durable expected observation slot gives exact LOSS on only the affected source", async (t) => {
  const f = await journalFixture(t, { issued: newApproval(splitAccountSource), adjust: (plan) => { plan.dropResponseAt = 2; } });
  assert.equal((await f.run()).code, "CAPTURE_INCOMPLETE");
  assert.equal(f.server.requests.length, 2);
  const trust = sealed(await f.finish());
  const snap = resolved(await f.resolve(trust));
  const loss = events(snap, "LOSS")[0];
  assert.equal(parseRecord(loss).status, "VALID");
  assert.equal(loss.source_id, "fixture-account-source");
  assert.deepEqual([loss.range.first_sequence, loss.range.last_sequence, loss.range.count, loss.sequence], [3, 3, 1, 4]);
  const found = resolved(await f.resolve(trust, "resolveRange", loss.range));
  assert.equal(found.range_state, "LOSS");
  assert.equal(JSON.parse(found.bytes).expected.sequence, 3);
  assert.equal(Object.hasOwn(found, "event_bytes"), false);
  for (const coverage of snap.coverage) {
    assert.equal(parseRecord(coverage).status, "VALID");
    assert.equal(coverage.enforcement, "OBSERVED_ONLY");
    assert.equal(coverage.obligations.some(({ completeness }) => completeness === "COMPLETE"), false);
    assert.equal(coverage.losses.length, coverage.source_id === loss.source_id ? 1 : 0);
  }
  assert.equal(snap.pending.length, 0);
  assert.equal(snap.whole_environment, "UNKNOWN");
  assert.equal(snap.local_result, "UNOBSERVED");
});

test("T3.2-10 caller has only submit and operator storage rejects unsafe local fixture paths", async (t) => {
  const f = await journalFixture(t);
  for (const action of ["resolveRecord", "resolveRange", "sealCheckpoint", "delete", "append", "snapshot"]) {
    const result = await f.send({ ...submission(f.grant), action });
    denied(result, "MALFORMED_INPUT");
    assert.equal(JSON.stringify(result).includes(f.root), false);
  }
  assert.equal(f.server.requests.length, 0);
  for (const key of ["journal", "database", "path", "trust", "checkpoint", "anchor", "resolve"]) {
    assert.equal(Object.hasOwn(f.grant, key), false);
  }
  await f.host.close();
  const symlink = join(f.root, "linked");
  symlinkSync(f.journal.directory, symlink);
  const writable = join(f.root, "writable");
  mkdirSync(writable, { mode: 0o700 });
  chmodSync(writable, 0o777);
  const nested = join(writable, "journal");
  mkdirSync(nested, { mode: 0o700 });
  const reject = (directory) => assert.rejects(launchBroker(f.issued.host.manifest, { journal: { ...f.journal, directory } }),
    (error) => error.code === "UNSAFE_JOURNAL_PATH" && !error.message.includes(f.root));
  await reject(symlink);
  await reject(nested);
  const disallowed = copyJournal(f);
  chmodSync(databasePath(disallowed), 0o644);
  await reject(disallowed.directory);
  chmodSync(databasePath(disallowed), 0o600);
  symlinkSync(databasePath(disallowed), databasePath(disallowed) + "-journal");
  await reject(disallowed.directory);
  const other = operator(t, { ...registry, namespace: "fixture.other" });
  const wrong = await launchBroker(f.issued.host.manifest, { journal: other.journal });
  try { assert.equal((await wrong.register(f.issued.host, f.plan)).code, "REGISTRY_MISMATCH"); }
  finally { await wrong.close(); }
});

test("T3.2-11 previous synthetic, default T3.1 and public seven-operation paths remain available", async (t) => {
  const old = issuedCase("record");
  assert.equal((await pilot({ local: old }).run(old.request, old.host)).status, "UNVERIFIED_RESULT");
  const prior = await runningFixture(t);
  const result = await prior.run();
  assert.equal(result.status, "UNVERIFIED_RESULT");
  assert.equal(prior.host.anchor(prior.issued.host.binding.start_digest), undefined);
  const trace = (await prior.host.snapshot(prior.grant.handle)).snapshot;
  assert.ok(trace.events.every((event) => event.stream_id === "t31-broker"));
  let calls = 0;
  const info = await new Gateway({ fetcher: () => { calls++; throw new Error("Fixture discovery must be local"); } })
    .run("protocol_info", { schema_version: 1, network: DEVNET });
  assert.equal(info.usage.rpc_calls, 0);
  assert.equal(calls, 0);
  assert.equal(listTools({ surface: "remote" }).length, 7);
});

test("T3.2-12 locked dependencies and closed raw admission remain in the offline acceptance run", () => {
  assert.ok(qualifyRaw().every(({ raw }) => raw === "UNSUPPORTED"));
  for (const [name, pin] of [
    ["package-lock.json", "1cba64c3a48eea481a580be1f57e5c1124b25299b8f9ca19f0786e76229c4a13"],
    ["program/local-tests/package-lock.json", "a28d85c7c4f62b22d913072ceedb2dbdd797d72fcbb7aca9f8d8ea8f179fb357"],
    ["packages/remote/package-lock.json", "5b72398c06778d251b7fb88bae2529419fca6fbd1a4ae25abe333d8b292a5383"],
  ]) assert.equal(digest(readFileSync(new URL("../" + name, import.meta.url))), pin);
});
