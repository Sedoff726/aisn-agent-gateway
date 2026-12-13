# M04/T3.1 conformance

*Developer reference for the named implementation/test scope. Historical deferred checks are not a current product availability statement; see [release evidence](../../RELEASE_STATUS.md) for current scope.*

The scenario IDs follow the implementation blueprint and [M02 conformance](../ams/CONFORMANCE.md). `HTTP` labels independently tested loopback observations. `LOCAL` labels executed application, IPC or regression cases. `VECTOR` labels an existing AMS structural check. The tests produce execution diagnostics and `UNVERIFIED` candidates. Canonical verdicts and protected evidence remain future work.

| ID | Coverage | Executed behavior and remaining check |
|---|---|---|
| A01 | HTTP | T3.1-02 checks approved START, actual genesis/account bytes, exact references and the correlated candidate slot. Trusted coverage and independent PASS are deferred. |
| A02 | LOCAL | T3.1-09 confirms `protocol_info` returns with zero RPC. An independent judgement of a conflicting claim is deferred. |
| A03 | HTTP, VECTOR | T3.1-02 compares legacy output with fixture metadata. T3.1-05 refuses altered account bytes. Independent claim comparison is deferred. |
| A04 | HTTP, LOCAL | T3.1-01 and T3.1-03 reject mutated approvals and request targets, and stop after an incorrect genesis. |
| A05 | HTTP, LOCAL | T3.1-06 executes parallel runs with the same wire IDs and result bytes, then rejects foreign references and binding. Signed replay checks are deferred. |
| A06 | VECTOR | M02 distinguishes the missing effect from a duplicate and checks the scope of loss. Coverage-based evaluation is deferred. |
| A07 | HTTP | T3.1-04 verifies actual bounded 429 and 503 retries, including server-side request counts and attempt identity. |
| A08 | LOCAL | T2-10 still executes both approved local routes with zero RPC. T3.1-09 exercises the local module. Independent effect proof is deferred. |
| A09 | HTTP, LOCAL | T3.1-04 enforces operation retry rules and hard RPC and local budgets. Soft-budget evaluation is deferred. |
| A10 | HTTP, LOCAL | T3.1-03 and T3.1-04 separate blocked submissions from requests observed at the HTTP server. Out-of-route detection and a verdict are deferred. |
| A11 | HTTP, VECTOR | T3.1-05 and T3.1-07 exercise partial or missing capture. M02 covers NOTICE shape. Complete scope evaluation and durable LOSS are deferred. |
| A12 | LOCAL, VECTOR | T3.1-07 and T3.1-08 preserve unverified status and refuse fabricated events through the client. M02 checks receipt shape and roles. |
| A13 | VECTOR | M02 checks range identity and shape. Protected retention, loss ranges and independent resolution are deferred. |
| A14 | LOCAL, VECTOR | T3.1-01 and T3.1-06 reject foreign manifests, source changes and foreign record identities. Cryptographic authentication is deferred. |
| A15 | HTTP, LOCAL | T3.1-05 runs all 16 raw vectors, rejects unqualified bytes for projection and checks HTTP truncation and caps. T2-05 retains absent-account checks. General raw admission stays closed. |
| A16 | LOCAL | T3.1-08 exercises process split and separate IPC verbs and cleanup. OS permission and egress tests are T3.3. |
| A17 | VECTOR | M02 checks COMMIT shape. Independent lookup and delivery are deferred. |
| A18 | HTTP, VECTOR | T3.1-04 exercises deadline and cancellation on a stalling server. Canonical registry-backed TIMEOUT is deferred. |
| A19 | VECTOR | M02 tests outage and stale registry declarations. Actual checkpoint health and witness availability are deferred. |
| A20 | LOCAL, VECTOR | T3.1-06 checks exact live in-memory resolution. M02 distinguishes conflicting references. Durable commit recovery and revocation are deferred. |
| A21 | VECTOR | M02 checks reference and anchor-state consistency. Chain anchor verification is deferred. |
| A22 | VECTOR | M02 checks delivery declarations. Independent Verify and delivery opt-out enforcement are deferred. |
| A23 | HTTP, VECTOR | T3.1-02 independently checks the synthetic server's received requests. T3.1-07 reports route-level gaps. External provider trust, source provenance and chain state are deferred. |
| A24 | LOCAL | T3.1-09 and T3.1-10 exercise the unchanged public interface and the full offline suite. |
| A25 | HTTP | T3.1-04 observes one actual fixture account request returning 403, with no retry or alternate dispatch. Hosted RPC behavior and any coverage-dependent verdict remain untested. |
