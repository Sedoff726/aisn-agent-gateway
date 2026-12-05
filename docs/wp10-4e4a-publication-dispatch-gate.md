# WP10.4E.4A — durable publication dispatch boundary (offline)

No real GitHub adapter, network, published contribution, new permission,
public discovery change or deployment. All publication switches are off by
default. Do not deploy or enable this experimental gate until the next gate
has been reviewed. Existing E3A/B consent and review-only submission behavior
remain unchanged. The public MCP catalog is unchanged.

## Why there is an additional explicit confirmation

GitHub and SQLite do not share a distributed transaction. An ordinary
recheck followed by a network write cannot guarantee that a concurrent
withdrawal wins. E3 consent alone never permits dispatch. This stage
introduces separate informed consent for the exact plan. Before the
transaction that starts dispatch, revocation, expiry, deletion or control
classification prevents that attempt. After dispatch starts, withdrawal is
still recorded, but cancellation of an in-flight external request or erasure
of public copies cannot be promised. Nothing is sent in E4A.

The eventual first potentially public write (including Git blob/tree/commit
creation or push, not merely PR opening) must follow the atomic dispatch
claim directly in the same trusted execution context; do not transfer a
claim token to a separate client, queue or scheduled job. The eventual
adapter must verify live main, exact owner approval, permissions and all
kill switches before that claim. Never queue a deferred write; after a
crash, timeout or uncertain outcome, stop and reconcile read-only, without
automatic retry, automatic rollback or automatic branch deletion.
GitHub cannot atomically compare a main ref with all PR operations; any
observed main change stops the attempt. A later main change is possible
and must not be mistaken for approval of a different base.

## Private REST protocol (local fixture only)

All routes share existing durable budgets. Requires intake, operator,
publication-consent and independent publication-dispatch switches enabled
exactly true. Operator preparation requires operator key, not Observatory
key. Agent status and confirmation use original AISN-Submission-Key, never
query parameters or bearer/cookie credentials.

1. Operator prepares an exact reviewed plan via POST
   /v1/operator/publication-dispatch/prepare with JSON:
   `schema_version:1, receipt_id, submission_sha256, patch_sha256, base_commit,
   consent_revision, review_sha256` (the E3C owner attestation fingerprint).
   Worker rechecks live DB identity, exact immutable payload/diff/base,
   accepted unverified review, and active original grant. An active plan
   cannot silently be replaced. Plan expires after 24 hours.
   The operator credential is trusted; E4B must recompute the actual owner
   attestation, not trust a caller-supplied fingerprint alone.
2. Agent reads GET /v1/contributions/publication-dispatch and inspects
   plan_id, exact patch and submission digest, base, destination, revision
   and expiry. Terms state the precise withdrawal boundary.
3. Agent may explicitly confirm via POST same URL, header
   AISN-Data-Consent: authorize-exact-patch-public-dispatch, JSON
   `schema_version:1, plan_id, consent_revision, patch_sha256`.
   No automatic confirmation. Revoke original E3 consent to invalidate
   the plan. A regrant requires a different plan and separate confirmation.
4. E4A has **no HTTP claim route**. The internal claim transaction checks
   exact plan, owner hash, revision, expiry, confirmed state and supplied
   live-main evidence; its future caller is responsible for acquiring and
   validating genuine live-main evidence. Tests use synthetic values only.

## Durable state and crash semantics

One plan per retained inbox record, deleted with the record. Separate
minimal bounded journal of up to 1000 attempted exact base+patch fingerprints,
opaque attempt IDs and start times; no raw payload, receipt, agent identity
or credential. The journal outlives record deletion/purge to prevent
replaying the same diff at the same base with different metadata or key.
No automatic journal reset or retry; full journal fails closed. This new
retention boundary must be documented in public privacy/consent documentation
before live enablement. A successful internal claim means **attempt started,
publication not verified**, not GitHub success. Later reconciliation and
truthful publication evidence are required in E4B; existing E3 status must
not be misrepresented as actual publication state once writes exist.

The local tests check real SQLite transaction boundaries, stale revisions,
withdrawal ordering, repeated attempts, expiry, deletion, bounded journal,
isolated operator/private capability and actual workerd persistence. They
do not contact GitHub, execute submitted code or prove remote publication.
