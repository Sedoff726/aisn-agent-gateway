# Local module integration — reference profiles and live boundaries

This developer reference covers the eleven local synthetic adapter profiles. It is not a protected runtime or production execution path.

## Local module matrix

| Module | Local scope | Live gate |
|---|---|---|
| solana.account.inspect | System account, synthetic broker route | Live qualification required; exact live witness and protected coverage required |
| fixture.record.inspect | Local fixture record | Local only |
| fixture.catalog.lookup | Local fixture catalog | Local only |
| protocol.metadata.info | Offline legacy metadata | Local only, declaration not availability |
| solana.self-test.fixture.verify | Synthetic canonical self-test verification | Live qualification required; separate finalized read, no submission |
| solana.token.mint.fixture.inspect | Classic SPL mint only | Live qualification required; no Token-2022 |
| solana.token.account.fixture.inspect | Classic SPL account only | Live qualification required; no delegated spend authority |
| solana.program.fixture.inspect | Loader-v3 Program/ProgramData, IDL unavailable | Live qualification required; separate slots, no atomicity claim |
| solana.transaction.fixture.inspect | Legacy/v0, bounded lamport deltas and instruction summaries | Live qualification required; token deltas unsupported |
| solana.sponsor.status.fixture.read | Historical finalized report only | Private read deferred; report is not grant proof |
| contribution.status.fixture.read | Synthetic capability-scoped status | Private read deferred; no publication authority |

All results are UNVERIFIED_RESULT and authority UNVERIFIED. The existing
fixture evaluator is not a general verifier for all new profiles.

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

## Limitations

These synthetic profiles are not production execution routes. Live use requires a separately approved transport, exact request/result correlation, qualified isolation and independent evidence verification. Private status routes additionally require scoped authorization and trusted capability storage. Signing, submission, funding, external artifact execution and publication are outside the reference profiles. Runtime admission remains denied.
