# M05/T3.2 protected fixture journal

T3.2 adds durable route-level observation to the explicit T3.1 loopback fixture. The approved Solana network intent still runs against a synthetic HTTP server on `127.0.0.1`. The broker continues to use the existing Inspector and public SDK. The caller grant contains a run-scoped submit channel. Database provisioning, checkpoint signing, trusted pointers and exact record resolution belong to the operator.

## Operator sequence

1. Provision `broker.sqlite` with `provisionJournal({ directory, registry })` in a new private fixture directory. Use a separate private checkpoint directory. The trusted configuration supplies the expected `backend_id` and `namespace`.
2. Launch `launchBroker(manifest, { journal })` and register the original approved contract, START, binding and fixture plan. The worker commits these bytes before returning a grant. The existing grant can invoke the same SDK Inspector.
3. Keep the latest `host.anchor(startDigest)` from the trusted control channel. This anchor covers only writes whose commit the worker confirmed. Call `await host.close()` before sealing with `terminal: "CLOSED"`. After a confirmed worker exit without its close marker, use explicit `terminal: "RECOVERED"` with the last held anchor. If disk and anchor disagree, resolve the mismatch outside this pilot. The sealer returns a typed refusal.
4. Call `sealCheckpoint` with the trusted registry/run identity, journal configuration, separate checkpoint directory, held anchor and an ephemeral operator-owned Ed25519 key. An optional earlier trusted checkpoint proves the prefix used for `previous_id`. Retain the returned exact checkpoint ID and public key separately as the trusted pointer. A checkpoint without a terminal argument can hold an earlier committed snapshot while the worker is quiescent.
5. Call `resolveIndependently` with the trusted configuration, identity and pointer and an operator-issued `snapshot`, `resolveRecord` or `resolveRange` query. The entrypoint runs in a new process and uses SQLite read-only and `query_only`. Resolve a ref from the independent snapshot, even when the SDK yielded no candidate. `CURRENT` applies to the integrity and availability of that exact snapshot. Its authority is `UNVERIFIED`.

## Durable observations and capacity

Before issuing HTTP, the broker commits the reservation, wire ID, durable RPC charge and request bytes together. The following dispatch is a separate commit triggered by Node HTTP `finish`, which means handoff for transmission. The fixture server independently measures received requests. The response commit holds its typed AMS event and bounded response bytes or a separate incomplete prefix. Terminal range indexes are committed before checkpoint publication. Exact references still use the existing record format with a START-scoped opaque ID.

| Resource | Bound |
|---|---|
| Registry file | Four durable runs. Reopening retains run identities and never recreates a missing database. |
| Dispatch | Four RPC attempts at most, with tighter approved limits, and at most one separate application-local resolution. |
| Capture per run | 48 events, 32 ordinary byte records, 2 MiB per body at most, total ordinary bytes no more than `4 * effective body cap + 16 KiB`. |
| Journal per run | 64 transaction entries, up to 24 KiB metadata per entry and 128 KiB original approval. Two entries reserved for worker close and terminal metadata. |
| Index/recovery reserve per run | 16 service records and 128 KiB. Up to four records and 32 KiB can be used by `LOSS` manifests during execution. |
| SQLite files | 4096-byte pages and a 16,384-page ceiling (64 MiB). One private rollback sidecar limited to 65 MiB on open, with `DELETE` journaling and `FULL` sync. |
| Checkpoint and reader | 24 KiB exact artifact, signed payload capped at 16 KiB. One bounded read-only request and a six-second process deadline. |

The writer reserves capacity for a request and its response before a new transmission. A durable run key covers registry, namespace, scope, task and run. The original START digest and all other approved fields are pinned in its registration. Duplicate and conflicting registrations refuse a second execution. Local result observations stay with the application. Corrupt or unavailable storage produces local diagnostics and never authorizes fresh dispatches from a previous run.

## Checkpoint, ranges and coverage

The broker anchor is a digest of original registration bytes and ordered commit bytes. Each append includes the exact metadata and full referenced body blobs. The Ed25519 checkpoint binds the run, prior checkpoint ID if supplied, scope, stream high-watermarks, window, counts and terminal state to that anchor. The resolver checks the independently held ID and key before returning bytes. An older valid artifact and a rollback of the database are separately detectable. A missing pointer or an unverifiable snapshot yields `UNKNOWN`.

Sequence is per source in `t32-broker`, epoch 1, with a separate run-local append order. The terminal transaction indexes each contiguous observed span. A known missing response gets one durable expected slot only after the actual full bounded reply was observed. Its `LOSS` event carries a scoped `EVENT_RANGE` with a resolvable loss manifest. The same range never returns a fabricated observation. A missing dispatch after reservation is `SEND_UNKNOWN`. A durable dispatch with no response is `RESPONSE_UNKNOWN`. Missing observations without an exact, durably recorded expected sequence become unknown spans.

`COVERAGE` uses the approved effect scopes and reports at most `OBSERVED_ONLY`. On a closed, intact snapshot, two matched fixture responses can establish `COMPLETE` for their route-level obligations. `result.resolve` remains application-local and broader environment coverage remains `UNKNOWN`. Worker recovery, partial capture, retention limits, or unresolved gaps prevent completeness. Checkpoint integrity says nothing about an independent verdict or live chain state.

## Verify the fixture

```bash
npm run build
node --test tests/journal.test.mjs
```

The harness owns the fixture directories, the one broker worker, the temporary HTTP listener and separate reader processes. Parallel run coverage uses a second loopback listener. Files use `0600` and directories use `0700`. Protection against direct OS access by the same UID and egress qualification belong to T3.3. See [conformance](CONFORMANCE.md) for what the tests exercised.
