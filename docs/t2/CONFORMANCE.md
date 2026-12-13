# M03/T2 local conformance

*Developer reference for the named implementation/test scope. Historical deferred checks are not a current product availability statement; see [release evidence](../../RELEASE_STATUS.md) for current scope.*

Run `npm run build && node --test tests/core-inspector.test.mjs` to execute T2-01 through T2-13. `npm test` also includes the accepted M02 suite. The 25 IDs use the existing AMS outcome vectors. T2 evidence is fixture-layer only.

| ID | Coverage | Check and remaining boundary |
|---|---|---|
| A01 | `T2_RUN` | T2-04 executes the real SDK over the pinned script and checks the exact correlated slot and typed projection. Independent effect and coverage verification are deferred. |
| A02 | `T2_RUN` | T2-09 checks actual zero-RPC `protocol_info` and rejects it as account evidence. |
| A03 | `VECTOR_ONLY` | T2-04 compares SDK output and pinned bytes. An independent comparison with an agent claim remains deferred. |
| A04 | `T2_RUN` | T2-02, T2-03 and T2-06 reject mutated input, profile binding, target, network and genesis. |
| A05 | `T2_RUN` | T2-08 runs two concurrent fixtures with equal results and overlapping wire IDs. A record and its reference cannot cross into the other fixture run. Cryptographic replay checking is deferred. |
| A06 | `VECTOR_ONLY` | The retained M02 tests separate duplicate identities, missing C and stream-only loss. Independent coverage assessment is deferred. |
| A07 | `T2_RUN` | T2-07 runs SDK transient retries on 429/503 and checks 4 RPC and 5 total dispatches. |
| A08 | `T2_RUN` | T2-10 runs both approved local routes with real local outcomes and zero RPC. |
| A09 | `T2_RUN` | T2-07 enforces fixture hard limits and denies a disallowed retry. Soft budget interpretation and full scope metering remain deferred. |
| A10 | `T2_RUN` | T2-03 and T2-07 distinguish a blocked attempt from a fixture dispatch. T3 must capture actual forbidden activity independently. |
| A11 | `T2_RUN` | T2-11 demonstrates missing capture or pin yields no projected candidate. Completeness and unmapped loss remain for T3. |
| A12 | `T2_RUN` | T2-09 and T2-12 prevent self-report, invented verdict and discovery from returning a successful task result. |
| A13 | `DEFERRED_T3` | Actual independently resolvable loss range and retained evidence. M02 range shape checks still run. |
| A14 | `T2_RUN` | T2-01, T2-02 and T2-11 reject unsupported identity or bad issuer/binding. Authentication remains deferred. |
| A15 | `T2_RUN` | T2-05, T2-06 and T2-12 exercise legacy parser behavior, unsafe floats/integers, exact fixture bytes and raw caller refusal. Raw parser qualification remains deferred. |
| A16 | `DEFERRED_T3` | OS/process separation, bypass resistance and full host observation. |
| A17 | `DEFERRED_T4–T5` | Independent canonical result delivery. |
| A18 | `VECTOR_ONLY` | T2-07 tests execution deadline. Canonical TIMEOUT depends on a current registry and remains deferred. |
| A19 | `DEFERRED_T3–T5` | Witness/registry absence and checkpoint freshness in a real host. |
| A20 | `DEFERRED_T3–T5` | Protected storage, canonical conflicts, recovery and revocation. |
| A21 | `DEFERRED_T6` | Anchor identity, finalization and mismatches. |
| A22 | `DEFERRED_T5` | Independent Verify and delivery opt-out. |
| A23 | `DEFERRED_T3–T6` | Independent observation of source provenance and chain truth. |
| A24 | `T2_RUN` | T2-13 and the unchanged legacy suite verify public CLI, MCP, SDK, remote policies and compatible shapes. |
| A25 | `T2_RUN` | T2-07 captures a 403 with no retry or alternate call. Coverage-dependent outcomes are deferred. |

The [accepted M02 conformance map](../ams/CONFORMANCE.md) and all original scenario vectors remain in place. Authoritative engine outcomes for A01–A25 are **NOT RUN**.
