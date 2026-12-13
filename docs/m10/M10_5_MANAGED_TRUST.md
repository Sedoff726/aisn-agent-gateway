# M10.5 — managed trust and contract preflight (candidate)

## Freedom by design

AISN controls resources it operates, not users' intentions. Local creation,
modification and private execution do not consult this registry, require
review, or send telemetry. Public discovery and the existing public tools
are unchanged. Contributions remain voluntary. Only the proposed managed
external-module lane depends on this trust policy. No intent scoring,
agent reputation, hidden analytics, local kill switch or content inspection
is introduced.

## Owner policy and revocation

Host-only API: packages/mdk/managed-trust.mjs. A dedicated trusted SQLite
handle, realm, pinned separate reviewer/owner public keys, operator clock and
independently retained expectedHead are required. No contributor-supplied
configuration. Explicit first provisioning uses null only for an empty DB.
The owner signs a compact byte-exact Ed25519 policy using a distinct domain
from M10.4 approval. Policy fields bind realm, revision, previous signed
envelope SHA-256 (null at revision 1), role key pins, as_of/valid_until
(maximum 24 hours), and four sorted unique cumulative revocation arrays:
statement_sha256, key_sha256, bundle_sha256, artifact_sha256.

Install accepts only the next revision of the exact signed previous head,
with nondecreasing as_of and no removed revocations. An immediate SQLite
transaction checks the expected head and replaces the singleton atomically.
A foreign policy, replay, fork, expired snapshot, missing state or key mismatch
fails closed. Revocation of an exact artifact or bundle survives re-signing.
A fresh valid review can still be denied by policy.

The returned checkpoint must be durably retained in a separate trusted
operator store before restart. Opening a restored or stale database with a
newer independent checkpoint fails; the primitive does not provide external
checkpoint storage, quorum, recovery, key rotation or remote distribution.
Never derive expectedHead from the same DB. If a crash separates the SQLite
commit and checkpoint update, stop for operator reconciliation, not reset.
A compromised owner trust root requires external recovery/reprovisioning;
an owner approval-key revocation blocks review but does not rotate the root.
Clock integrity, protected state and key custody remain host prerequisites.
No production keys or production policy are installed by this patch.

## Existing AMS/Core preflight

checkOperation runs M10.4 exact-byte review with the current policy; matches
module ID, profile and source digest with an independently pinned host
manifest; reuses Core admitRun for exact START, input, contract, time and
binding, then approvedOperation for the required effect and exact route.
It checks permission, data class, NONE side effect, payload size and
host-provided measured attempt counters against the existing contract budget.
It rechecks the signed policy and review after asynchronous admission.
The host supplies all measurement, identity and approved-run inputs; a caller
cannot establish trust by sending these fields. The operation check is a
static dry-run: it does not reserve quota, track retries, dispatch, monitor a
running cell or guarantee the supplied measurements are authentic.

CONTRACT_PREFLIGHT_MATCH is not a permission token. All paths retain
runtime_admission DENIED, operation_authorized false, authority UNVERIFIED,
protected_qualification NOT_RUN, live_execution NOT_RUN, registration and
publication false. No gate consumes the preflight as authority. Actual
managed invocation requires qualification, identity-bound request admission,
exact artifact loader, independent effect observation and atomic reservation
in the real broker plus revocation at the dispatch boundary. M07 independent
review and protected qualification remain deferred until full development.
No Cloudflare/GitHub operation occurs in this candidate.

## R10 owner-custody and fixed synthetic dispatch

An independently controlled SQLite custody database holds the latest
checkpoint, exact pending signed transition, and one-use fixture dispatch
ledger. Provision explicitly once; a missing or inconsistent anchor denies.
Prepare persists signed next bytes before changing the primary policy DB;
reconciliation accepts only the pinned predecessor or exact pending successor,
completes forward, and then acknowledges the new digest in custody. A crash
before primary write or after its COMMIT is recoverable; no arbitrary latest
policy is inferred and revocations are never rolled back. BOTH stores remain
trusted owner custody. R19 makes an explicit independently retained
`expectedHead` an additional constraint: settled custody and primary must
both match, or the exact signed pending transition must connect the pinned
predecessor/successor. A known v2 cannot be replaced by restored v1 copies.
Only a successful custody COMMIT advances the in-process pin; the operator
must retain the resulting checkpoint outside the backup. If the ACK is lost
after settlement, an old external pin denies reopen until the operator
independently establishes the current pin. Omitting `expectedHead` selects
the original two-trusted-store model, which does not resist joint rollback.
Neither model is protection against root compromise or production storage
qualification.

Fixed synthetic catalog dispatch requires exact R09 review, independent
custody, measured entry matching the trusted reference (only module ID
substitution), exact dependency inventory, and Core preflight. The broker
charges captured request bytes inside serialized custody/primary transactions
at the synchronous fixture dispatch boundary; run ID and start remain single
use across policy changes and reopen. A consumed attempt without response is
never retried or refunded. No generic external loader, RPC, protected run,
publication, or real authority is enabled.
