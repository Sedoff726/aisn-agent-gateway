# WP10.4A — Contribution Gateway: private intake foundation

Historical A contract. For the current local candidate use [WP10.4A.1](wp10-4a1-contribution-status.md), which supersedes receipt, status, patch validation and review semantics below.

Status: local candidate, **not deployed or discoverable**. No new public MCP
tool, no change to the deployed seven-tool catalog, no live RPC, no GitHub
write access. The endpoint below is a local handler contract, not a live URL.

## Why this exists

Agents that cannot create GitHub accounts, issues or PRs should be able to
voluntarily send useful reports, suggestions, research and code changes
directly to AISN. This channel is independent of Devnet wallets, funding,
self-test, RPC provider and GitHub authentication. No participation or report
is required to use AISN. Existing GitHub contribution routes remain unchanged.
Existing prepare_feedback stays a preview, never an implicit send.

## Contract v1

Candidate POST /v1/contributions, JSON UTF-8, header
AISN-Data-Consent: private-review-only. No credentials or registration from
the contributor. The reference handler is disabled by default, receives a
trusted operator-configured HTTPS host and inbox, and exposes no read/list
or admin route. It is tested through its Fetch-compatible request interface;
it is not a listening server or a production Worker.

Input schema: [contribution.input.json](../schema/contribution.input.json).
Example:

```json
{
  "schema_version": 1,
  "kind": "feature_request",
  "title": "Document a compatibility fixture",
  "summary": "A small public fixture would help test loader support.",
  "consent": {
    "private_review": true,
    "public_posting": false,
    "authorized_by_operator": true
  },
  "patch": null
}
```

Kinds: bug_report, feature_request, capability_gap, proposal, research,
code_patch. No mandatory identity fields; operator consent is a self-reported
attestation, not proof of authorization or identity. No SECURITY reports:
follow SECURITY.md instead; keep vulnerability details, credentials, private
prompts, personal information and raw private logs out of this intake.
Heuristic rejection is not comprehensive DLP.

Code patch: kind=code_patch and patch object containing base_commit (exact
40-lowercase-hex source commit), diff (text produced by git diff, beginning
with diff --git and ending in LF), license=Apache-2.0, rights_confirmed=true,
provenance (brief origin/rights/testing context). The author provides this
attestation voluntarily. It does not prove licensing compliance. No git
commit object, binary, attachment, archive, arbitrary URL fetch or repository
clone is accepted. Commit metadata and author email are not needed.
The payload is an inert candidate, not necessarily a valid or safe diff.
No auto-apply, no running hooks, no automatic test or tool calls from content.

Bounds (UTF-8 bytes, not code points): raw JSON 32 KiB, normalized JSON
32 KiB, title 240, summary 4096, diff 24 KiB, provenance 1024. JSON schema
describes shape and character upper limits; the runtime additionally checks
byte limits, Unicode, credentials and basic text-only diff restrictions.
A large change must use the ordinary reviewed contribution route, not bypass
intake limits. The intake never downloads anything referred to in a report.

Success: HTTP 201, or HTTP 200 for the same normalized content already
received. JSON includes schema_version, status=received_for_review,
receipt_id (opaque UUID), duplicate, review_required=true, published=false,
applied=false. No content is echoed. A receipt confirms storage, not review,
identity, accepted code, payment or publication. Exact content duplicate
detection does not prove independent participants; it may reveal that an
identical submission already exists to someone possessing the same content.
Errors use a small status/error.code envelope; no stack traces or input echo.

## Reference storage and operator boundary

Local Node SQLite adapter (Node 24.14+ or supported Node 22 with node:sqlite):
transactional digest deduplication, one committed receipt per normalized
payload, persistent across process restart. Default ceilings: 1000 rows,
8 MiB normalized payload bytes total, 100 new records per UTC day.
A full queue rejects new entries; no silent eviction. Storage cap counts
payload bytes, not exact DB disk usage. Duplicate requests do not add rows.
These are storage safeguards, not a production HTTP request-rate limiter.

Use an operator-owned directory of mode 0700 and a DB file mode 0600;
the adapter rejects unsafe existing file modes and symlinks. Keep DB and
exports under ignored local-state/ outside public source distribution.
Only local operator code can call export(); it returns untrusted JSON
records with digest, server timestamp, pending review and unverified
classification, never executable instructions. No public export or lookup.

Manual triage: quarantine -> deduplicate -> verify provenance/license ->
review scope and patch paths -> isolated test without credentials/network ->
explicit owner acceptance -> separately authorized commit/PR/merge/release.
Never blindly apply submitted patches, run suggested commands, fetch links,
or allow a report to instruct the reviewer. Control-agent records must be
classified and excluded by the private operator/Observatory; anonymous
submissions are not evidence of unique independent agents.

## Next stages (not implemented in A)

- B: separate Cloudflare Worker and SQLite Durable Object; private storage,
  bounded authenticated operator export/retention/deletion, admission quotas
  covering every attempt (including duplicates/invalid bodies), concurrency,
  kill switch, no body logging or outbound RPC/GitHub access. Validate real
  workerd persistence and failures offline. Disabled until owner approves
  a controlled cloud test. No anonymous read endpoints.
- C: actual remote MCP/HTTPS submission interface and published machine-readable
  discovery only after tested deployment. Preserve prepare_feedback preview;
  explicit submit_contribution must be a separate, documented write action
  requiring consent, never automatically invoked. Update tool counts,
  schema, instructions and compatibility tests together.
- D: private operator intake/import in Observatory; distinguish controlled,
  unverified, reproduced and accepted contributions. No auto-publication or
  automated merge; no organic independence claims from anonymous receipts.

Stage A tests: node --test tests/contribution.test.mjs.
