# M08.6 — Local integration candidate and M09 boundary

Based on owner-accepted M08.5. This closes the **local synthetic adapter**
series, subject to owner acceptance of M08.6. It is not a production release,
security qualification, live RPC approval, or a new operation/module.
No new profile, dependency, runtime authority, external route or protected
journal/evidence modification. The earlier M06 inventory is historical;
this document describes the M08 candidate.

## Local module matrix

| Module | Local scope | Live gate |
|---|---|---|
| solana.account.inspect | System account, synthetic broker route | M09 public read candidate, exact live witness and protected coverage required |
| fixture.record.inspect | Local fixture record | Local only |
| fixture.catalog.lookup | Local fixture catalog | Local only |
| protocol.metadata.info | Offline legacy metadata | Local only, declaration not availability |
| solana.self-test.fixture.verify | Synthetic canonical self-test verification | M09 public read candidate; separate finalized read, no submission |
| solana.token.mint.fixture.inspect | Classic SPL mint only | M09 public read candidate; no Token-2022 |
| solana.token.account.fixture.inspect | Classic SPL account only | M09 public read candidate; no delegated spend authority |
| solana.program.fixture.inspect | Loader-v3 Program/ProgramData, IDL unavailable | M09 public read candidate; separate slots, no atomicity claim |
| solana.transaction.fixture.inspect | Legacy/v0, bounded lamport deltas and instruction summaries | M09 public read candidate; token deltas unsupported |
| solana.sponsor.status.fixture.read | Historical finalized report only | Private read deferred; report is not grant proof |
| contribution.status.fixture.read | Synthetic capability-scoped status | Private read deferred; no publication authority |

All results are UNVERIFIED_RESULT and authority UNVERIFIED. The existing
B6 fixture evaluator is not a general verifier for all new profiles.

## Reproducible local gate

From root after the pinned build:

    npm run build
    node scripts/m08-integration.mjs --check
    node scripts/m08-integration.mjs --run
    node --test tests/m08-integration.test.mjs

Check validates exact generated map bytes, 40 AMS schema records, 11 fixed
profiles, inventory/registry equality, read-only declarations, default deny,
operation budgets and admission without executing modules. Run executes the
existing synthetic vertical (11 independent runs; 39 observations) plus
374 negative cases against a separate fresh registry. The 330 cross-module,
cross-host, and cross-binding cases cover every ordered pair of distinct
modules; another 44 cover invalid input, wrong version, expiry and unknown
module. Every denial must occur without observations, result or authority.
Output is redacted summary only: no input/result values, receipt IDs, key,
run IDs, private paths or endpoint. No network imports or global fetch in
the independent negative-control process. No writes by the closure runner.

## M09 prerequisites and release boundary

1. Freeze accepted M08 source pins and explicit read-only pilot scope.
2. Implement separate trusted live transport/admission and per-profile evidence
   predicates where required; never connect the synthetic fixture adapters to
   real RPC by swapping an endpoint. Start with one bounded public System
   account read, exact request and response correlation, budget and no retries
   unless declared. Other public reads need their own profile and qualification.
3. Preserve private status capabilities in trusted host storage, no secrets or
   contribution content in public discovery or telemetry; no private live
   status read until explicitly authorized under a separate policy.
4. Keep sign, submit, fund, build/simulate transaction, external code execution,
   contribution writes/consent/dispatch, x402 and any commercial workloads
   outside this gate. No automatic registration, publication or deployment.
5. Before release: separately authorized disposable-host resource/rootfs/agent
   isolation qualification, independent evidence verification, Codex and GPT
   Work review, fixes/retest, M07 SBOM and release attestation/licensing review.
   Cloud workers, product documentation and optional privacy-preserving
   analytics stay separate release work; no tokenomics.

Current protected qualification NOT_RUN; M09 live read NOT_RUN; independent
evidence qualification NOT_RUN; private live status NOT_AUTHORIZED. No
successful synthetic test, source pin or manifest declaration changes these.
