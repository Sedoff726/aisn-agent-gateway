# M10.4 — artifact review and owner approval (candidate)

## Trust boundary

Local private development is not approval by AISN. An external agent can
modify its own installation and use software independently. No AISN receipt,
badge, telemetry or local source pin certifies a module as harmless or
authorizes hosted operations. We do not inspect private local modules or
require telemetry for local use. Managed AISN endpoints must validate each
authorized operation independently, irrespective of where the client runs.

An M10.3 private Bridge submission accepted for review is not an executable
module. In M10.4, distribution-candidate review requires both an independent
security reviewer and an explicit owner decision, with different Ed25519
public keys pinned by the trusted host. Contributor-supplied keys, self
attestations and receipt text cannot establish trust. The trusted owner must
authenticate the retained Bridge capture outside this primitive before use.

## Offline review contract

Host-side API: `packages/mdk/artifact-review.mjs`. Exact package bytes,
normalized submission, authenticated accepted private receipt, exact opaque
built bytes (maximum 1 MiB), and six independent review reports are required.
No unreviewed module is imported, installed, compiled or executed by this API.
Evidence kinds in fixed order:

- source security review;
- dependency provenance review (including transitive dependencies);
- rights review;
- isolated build review;
- isolated behavior review;
- negative boundary review (forbidden effects, secrets, network, isolation).

Each report is a Buffer of compact UTF-8 JSON with fields in this order:
format (AISN-MDK-REVIEW-EVIDENCE-v1), kind, bundle_sha256, artifact_sha256,
submission_sha256, outcome (PASS), detail_sha256. Each input record contains
kind, report and details (the exact report details Buffer, max 64 KiB).
All hashes are SHA-256 lowercase hex. Binding and PASS are required but
are not evidence authenticity or automatic safety analysis; the independent
reviewer must substantively verify every report before signing.

The statement binds exact package, source, module/profile IDs, source license,
submission and patch digest, base commit, receipt ID and digest, artifact
digest/length, all report digests and issue/expiry (maximum seven days).
The owner signs the same statement and the reviewer's signature with distinct
domain separation. Both signing calls require an explicit boolean and the
exact statement digest. Never give these APIs or private keys to a module.

The trusted host supplies public KeyObjects with SHA-256 SPKI pins and a
trusted revocation snapshot (as_of, valid_until, statement_sha256,
key_sha256, bundle_sha256, artifact_sha256 arrays). Snapshot validity
maximum 24 hours; absent, stale, future or revoked state fails closed.
This primitive does not authenticate, fetch or persist revocation state;
trusted storage, rollover, anti-rollback and distribution remain prerequisites
for production. Use a trustworthy host clock, not a contributor timestamp.
Approval bytes are bounded compact JSON; do not evaluate module-supplied code
or accept JS objects with executable getters from an untrusted process.

## Separate decisions

REVIEW_SIGNATURES_VALID means only that the exact review statement and
owner decision have valid signatures, given the supplied trusted context.
It is not proof of harmlessness, protected execution, independent proof
authority, registry approval, publication consent or authorization to perform
any operation. Tests use synthetic detail text and ephemeral keys only.

All paths retain authority UNVERIFIED, protected qualification NOT_RUN,
runtime admission DENIED, publication/registration/operation authorization
false. admitExternalModuleExecution always denies. No switch bypasses it.
Actual managed admission requires separately qualified isolation, trusted
artifact loading, enforceable per-operation capabilities, quota, revocation
and owner-controlled policy. Rebuilds or new bytes need fresh review.
No live provider, GitHub write, key provisioning or policy change.

## R09 fixed-build candidate
The exact fixed local build candidate requires an independently retained build
inventory digest and private owner attestation digest. Review and signature
verification remeasure the inventory, match all five source package files,
entrypoint bytes, base, accepted receipt and private patch. Six v2 reports
bind these same values. The previous opaque v1 path is signature-fixture
compatibility only, not provenance or loader authorization. The measured
fixture inventory is not a general dependency resolver or a proof of
reproducible compilation; substantive independent review is still required.
