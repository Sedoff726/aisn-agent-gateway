# M05/T3.2 conformance

*Developer reference for the named implementation/test scope. Historical deferred checks are not a current product availability statement; see [release evidence](../../RELEASE_STATUS.md) for current scope.*

Coverage labels follow the [T3.1](../t31/CONFORMANCE.md) and [AMS](../ams/CONFORMANCE.md) matrices. `DURABLE` covers actual private files, processes and retained evidence. `HTTP` labels synthetic loopback traffic observed independently. `STRUCTURAL` labels parsed AMS shapes, relationships or existing vectors. Canonical verification outcomes remain deferred.

| ID | Coverage | Executed subcase and boundary |
|---|---|---|
| A01 | HTTP, DURABLE | T3.2-01–03 retain approved START and both observed HTTP pairs and resolve them independently. Canonical task PASS and real chain state remain future gates. |
| A02 | LOCAL | T3.2-11 preserves zero-RPC `protocol_info`. Judgement of a conflicting agent claim is deferred. |
| A03 | HTTP, DURABLE | T3.2-02 resolves exact account bytes and checks the SDK slot. T3.2-07 refuses modified bytes. Independent claim evaluation is deferred. |
| A04 | HTTP, DURABLE | T3.2-01 and T3.2-04 reject changed registration, routes, refs and registry. |
| A05 | HTTP, DURABLE | T3.2-01 and T3.2-04 reject repeated execution and cross-run refs with equal wire IDs/bytes. Cryptographic replay checks on canonical task records are deferred. |
| A06 | DURABLE, STRUCTURAL | T3.2-07 detects removed and reordered rows. T3.2-09 resolves an exact missing sequence. M02 checks duplicate vs missing effects. Independent task judgement is deferred. |
| A07 | HTTP | Retained T3.1-04 verifies actual bounded 429 and 503 retries. Durable reservation persists the account of attempts on the explicit T3.2 path. |
| A08 | LOCAL | T2-10 and T3.2-11 retain local operation coverage. Such observations still originate in the application. |
| A09 | DURABLE, HTTP | T3.2-05–06 require durable budget charge or zero sends and enforce predispatch storage caps. Original retry and hard RPC budgets remain covered by T3.1-04. |
| A10 | HTTP, DURABLE | T3.2-05–06 distinguish zero sends, observed dispatch and unknown send. Out-of-route detection is deferred. |
| A11 | HTTP, DURABLE, STRUCTURAL | T3.2-05–06 and T3.2-09 preserve gaps after crash, prefix or omitted response. Unknown observations do not produce guessed loss ranges. |
| A12 | DURABLE, STRUCTURAL | T3.2-02 and T3.2-10 keep candidate and coverage unverified and block caller journal control. Signed checkpoint binds internal exact bytes. Canonical receipt authority is deferred. |
| A13 | DURABLE, STRUCTURAL | T3.2-09 verifies the exact source, epoch, sequence and resolvable LOSS manifest. The missing event is absent from observed ranges. Signed AMS notice verification is deferred. |
| A14 | DURABLE, STRUCTURAL | T3.2-04 and T3.2-07 reject foreign refs, key substitutions and modified signatures. The signer is a local checkpoint key. Canonical issuer authentication is deferred. |
| A15 | HTTP, STRUCTURAL | Retained T3.1-05 and T3.2-06 check malformed responses, prefixes and bounds. T3.2-12 repeats closed raw admission on all 16 raw vectors. |
| A16 | DURABLE, LOCAL | T3.2-03 and T3.2-10 exercise private files and separate processes. OS privilege and egress qualifications are deferred. |
| A17 | STRUCTURAL | M02 exercises COMMIT shape. No canonical delivery or negative COMMIT lookup is evaluated here. |
| A18 | HTTP, DURABLE | T3.2-05–06 and T3.1-04 distinguish stalls, cancellation and unknown observations. Registry-backed task TIMEOUT is deferred. |
| A19 | DURABLE | T3.2-08 detects stale or missing checkpoint and missing or corrupt journal. Task availability or verdict inference is deferred. |
| A20 | DURABLE, STRUCTURAL | T3.2-01, T3.2-05 and T3.2-08 test durable duplicate/conflicting registration, local recovery and rollback checks. Canonical COMMIT conflicts and revocation are deferred. |
| A21 | STRUCTURAL | M02 checks anchor state shape. Chain anchor finality is deferred. |
| A22 | STRUCTURAL | M02 covers opt-out declarations. Independent Verify and delivery I/O are deferred. |
| A23 | HTTP, DURABLE | T3.2-02 compares retained bytes against a separately observed synthetic server. T3.2-07 detects post-holdout tampering. Provider provenance and OS egress remain deferred. |
| A24 | LOCAL | T3.2-11–12 and the full offline suite retain public API, seven tools, Python and locked schema/transport behavior. |
| A25 | HTTP | Retained T3.1-04 checks local 403 with no retry. Hosted RPC behavior stays outside this fixture. |
