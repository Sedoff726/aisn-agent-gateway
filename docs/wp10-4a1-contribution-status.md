# WP10.4A.1 — receipt capability, moderation and text patch boundaries

Local candidate only. The separate [WP10.4B cloud candidate](wp10-4b-cloud-contribution.md) implements the next runtime stage without changing the A.1 contract. Extends accepted WP10.4A; supersedes its intake,
deduplication and review contract. Existing published MCP and RPC unchanged.
No Cloudflare deployment, GitHub App, actual patch application or execution.

## Private receipt/status and retries

POST /v1/contributions remains a private-review intake contract. In addition
to AISN-Data-Consent: private-review-only, supply AISN-Submission-Key: a new
cryptographically random 32-byte secret encoded as 64 lowercase hex digits.
Generate once per logical submission, keep it locally, never include it in
logs, URLs, report bodies, public GitHub material or any other request.
The receipt ID itself is not an access token. No GitHub account, wallet,
signing or registration is required. A client that cannot safely generate
and retain this key should report a blocker, not use a predictable placeholder.

The token is client-generated for retry safety: if the response is lost,
repeat the exact same normalized payload with the same key only when the
operator permits a retry. The server stores only its SHA-256 digest.
Same key + same content returns the existing receipt (200); same key +
different content returns SUBMISSION_CONFLICT (409). Same normalized content
with a different key returns DUPLICATE_CONTENT (409), never the other
receipt ID, status or content. Thus exact-content dedup may reveal that
content known to the requester was submitted, but not its private state.
New storage: 201, received_for_review, published=false, applied=false.

GET /v1/contributions/status with AISN-Submission-Key (no query parameter)
returns receipt_id, current status, updated_at, published=false,
applied=false. Invalid, unknown or absent capability yields the same
STATUS_NOT_FOUND (404). Status does not reveal submission content, identity,
classification, internal notes, lists or other receipts. No admin HTTP routes.
A lost key cannot be recovered: do not create another key to retrieve status.
The reference handler does not provide production ingress rate limiting.

## Moderation (local operator only)

Received -> quarantined / reviewing / rejected
Quarantined -> reviewing / rejected
Reviewing -> quarantined / accepted / rejected

Accepted/rejected are terminal within A.1. A compare-and-set on expected
state protects against stale reviews. Acceptance means **approved in the
private queue**, not applied, merged, published or licensed for publication.
Published is reserved for a later explicitly authorized WP10.5 integration;
no API for that transition now. Separately record publication permission
and actual publication evidence in the future adapter. A.1 accepts only
private-review consent and no public posting consent. Review/rights claims
are not independently verified by intake.

Operator-only classifyControlled sets controlled exclusion; all other
submissions remain unverified (not verified independent agents).
Export is local, never includes status-key digests or keys, and preserves
payload, receipt, digest, created/updated times, classification and state.
Use local-state and private mode 0700 parent directory / 0600 DB file.
Schema v2: legacy A databases are refused, never silently migrated or reset.
For existing non-test A records, preserve the file and plan an explicit
migration; A.1 tests use fresh isolated temporary databases.

## Bounded text-only diff

No Git invocation, checkout, writes to repository or execution at receipt.
The validator accepts a conservative subset of ordinary LF Git unified
diff: matching a/ and b/ paths, optional normal index line, counted hunks,
regular text files only; normal create/delete mode 100644. It rejects
rename/copy, quoted filenames, binary patches, submodules, executable or
symlink mode changes, traversal, ambiguous or mismatched headers and
duplicate paths (case-insensitive), hidden paths and Windows reserved names.
Max 32 file sections within existing 24 KiB diff cap. Paths limited to
README.md, FEEDBACK.md, CONTRIBUTING.md, docs/*.md (not license tree),
packages source and markdown, tests source and markdown, schema/*.json;
nested paths within those areas supported. Config, credentials, secrets,
environment, deploy, workflow, generated and dependency paths denied by
default. This is intentionally restrictive. A patch outside that subset
requires ordinary separately reviewed GitHub workflow, not a bypass.
If a patch omits mode metadata, the actual base-tree mode still must be
verified during review. Intake checks syntax subset, not applicability,
copyright, code safety, correctness or all possible secret patterns.

Code patch retains base SHA, summary/reason, provenance and rights
attestation. Optional bounded reproduction and test_evidence text may be
provided (1024 UTF-8 bytes each, no raw private logs). Claims are unverified.
Owner must verify against exact base, review actual modes and paths, validate
license/permission, and use isolated testing without credentials, network
or privileges before considering any application.

## Remaining planned boundaries

WP10.4B: real separate Cloudflare Worker and private SQLite Durable Object,
durable quota on every request including status/duplicate/invalid, operator
auth, bounded export/retention/deletion, concurrency/kill switch, no request
content/keys logging, no outbound RPC or GitHub; local workerd tests first.
WP10.4C: explicit CLI / MCP submit and status, reflect actual capabilities
only after controlled deployment. No implicit submission.
WP10.4D: private Observatory review/import and control classification.
WP10.5: separate owner-side GitHub App adapter with sandbox-repo acceptance,
least privilege, separate contribution publication consent and owner
approval, exact base, branch/commit/PR only; no automatic merge or privilege
bypass. App credential must never enter intake or agent environment.

No public launch is claimed for A.1.
