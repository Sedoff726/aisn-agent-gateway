# M06.5 — Reference vertical and M08 adapter backlog

Private candidate; owner WSL M06.4 acceptance reported `M06.4 TESTS PASS; protected qualification NOT_RUN; authority UNVERIFIED`. No protected qualification, host-policy changes, live Devnet or production operation in this stage. No changes to the Inspector, SDK, Broker, Evidence Engine, AMS schema IDs/digests, dependencies, public legacy discovery or deployment surfaces.

## Reproduce the local vertical

From checkout root with the existing pinned dependencies:

```bash
npm run build
npm run module-map -- --check
node scripts/reference-vertical.mjs --check
node scripts/reference-vertical.mjs --run
node --test tests/reference-vertical.test.mjs
```

The check validates the exact catalog projection and approved fixture manifest/contract/START admission for all three cases without executing any module. The run exercises the actual legacy `Gateway.run("inspect")` with injected synthetic `Options.fetcher`, then routes three independently approved fixed cases through one `createApprovedModuleRegistry(...).core.run`. The Inspector uses the existing `createSolanaInspectorAdapter` and the same SDK, not a second implementation. The fixture record and MDK catalog adapters use the same Core interface with independent profiles, input/output schemas, effects, and run IDs. All evidence is synthetic; it is not an authoritative proof, receipt or commit. The entrypoint intentionally imports reviewed historical test fixture builders; it is a private developer/acceptance tool, not a production runner, remote API, or arbitrary request interpreter.

| Route | Expected result |
|---|---|
| SDK inspect | v1 envelope, 2 synthetic RPC calls, account slot 741 |
| SDK protocol_info | v1 envelope, zero RPC |
| Core solana.account.inspect | same account fields, slot 741 bound to exact successful account response, 9 observations |
| Core fixture.record.inspect | local record revision 11, 3 observations, zero RPC |
| Core fixture.catalog.lookup | item-alpha, 7 units, 3 observations, zero RPC |

The run verifies catalog parity, exact task/START/window links, observation sequence, distinct run IDs, response digest and the legacy account projection. Negative tests enforce unknown module/version/foreign run/digest rejection without dispatch, and a retry returning a different account context slot (987) after a failed response (12); a false pin yields UNCORRELATED_OBSERVATION rather than a result. Independent child runs with network imports and global fetch forbidden. Existing T2/T3.1 tests continue to exercise typed errors, scope, hard budget, retries, actual broker correlation with `createBrokerInspectorAdapter`, legacy envelope and zero-RPC discovery. Do not infer production safety from in-process fixtures.

## M08 inventory and proposed order (not implemented or approved here)

| Actual existing surface | Reuse path | Candidate scope and gate |
|---|---|---|
| SDK `protocol_info` | `packages/sdk/src/index.ts`, generated discovery, `packages/transport/core.mjs`, `tests/discovery.test.mjs` | First: offline metadata lookup, separate bounded profile/contract; no RPC or authority from declaration; avoid recursion into registry discovery |
| SDK `verify_self_test` | `packages/sdk/src/index.ts`, `tests/self-test.test.mjs` | Second: fixture-only verification of finalized canonical transaction with expected signer/challenge, no local wallet or transaction building; new evidence profile and independent verifier/coverage approval required |
| Sponsor `status({wallet,requestId,fetcher})` | `packages/sponsor/client.mjs`, `verify.mjs`, `tests/exp002-sponsor.test.mjs` | Later: synthetic status response, actual POST is a logical read, not grant; separate finalized RPC proof and privacy, no resend. Status alone is not receipt |
| Contribution status GET | `packages/contribution/handler.mjs`, `inbox.mjs`, `tests/contribution.test.mjs` | Later: synthetic capability-scoped status, no listing/admin/submit; protect submission key in trusted host; define policy and redacted projection |
| SDK discover / other inspect profiles | `packages/sdk/src/index.ts`, `tests/sdk.test.mjs` | Later: separately declared profiles for token/program/transaction and limits; current Inspector is only the system-account profile |
| SDK build_self_test / simulate | `packages/sdk/src/index.ts` | Deferred separate capabilities: unsigned build and RPC simulation (byte transmission); not enabled by this registry |
| Wallet, self-test submission, sponsor fund, funding providers/PoW claims | `packages/bootstrap/self-test.mjs`, `packages/sponsor/client.mjs`, `packages/funding/core.mjs`, `pow.mjs` | Deferred write/sign/grant capabilities; separate operator authorization, policy and verified effects |
| Contribution submission/publication | `packages/contribution/client.mjs`, `publication-consent.mjs`, `packages/contribution/cloud/dispatch.mjs` | Deferred write effects; keep consent, private review and exact-plan owner dispatch unchanged |

The first proposed M08 modules are offline protocol metadata and fixture-only self-test verification. No names in the candidate column are new executable API IDs. Preserve legacy consumer compatibility, independent effect/receipt binding, and bounded admission. No auto-registration, external artifacts or fallback.

## M06 acceptance crosswalk

| Work specification | Existing or new acceptance coverage |
|---|---|
| A01, A18 | Exact predecessor/candidate guards, independent clean-predecessor apply, negative drift/staged/extra/partial checks; delivery log |
| A02 | AMS artifact generation/check and historical tests; M06.4 inventory check |
| A03, A13 | T2 Core Inspector and T3.1 Broker suites, M06.5-02/03 legacy/modular vertical |
| A04–A08 | AMS onboarding, module registry and MDK catalog fixture tests; M06.5-01 exact admission |
| A09 | T2/T3.1 scope, retry, deadline and budget cases; M06.5-03 |
| A10 | MDK scaffold conformance, demo check/run; separate catalog profile |
| A11 | MDK catalog receipt structural/link and malformed output tests; T4 offline evidence tests; no new verified profile |
| A12 | Module map deterministic parity, generation without adapter import |
| A14–A15 | T2/T3.1 parallel run binding, MDK multi-module tests and M06.5-01/02 |
| A16 | Bounded synthetic/static role and handle checks only; not a security proof |
| A17 | Historical T3.3/T4 and Python/static preflight suites; no privileged qualification |

Final acceptance requires owner WSL M06.5 TESTS PASS; do not promote protected qualification. The existing M05/T4 evaluator is fixture-specific (see `packages/evidence/fixture-assessment.mjs`, `pinned-fixture-evidence.mjs`). There is no independent qualified verifier/coverage for the new catalog profile. Its UNVERIFIED_RESULT must stay unverified; unsupported assessment remains UNKNOWN rather than PASS. Any new evidence extension requires a separately approved trusted, deterministic verifier, not module-supplied executable code.

## Residual gates

M06 establishes a local modular developer baseline, not a deployment. Resume RESOURCE/cgroup delegated-parent, integrated rootfs/ingress/stress and independent agent-cell qualification only under separately authorized disposable-host plans. M07 SBOM/attestation, M08 new adapters, staging, M09 live read-only and later releases remain separate gates. No commit, merge, publishing or cloud integration is implied.
