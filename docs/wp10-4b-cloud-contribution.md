# WP10.4B — separate Cloudflare Contribution Gateway (local candidate)

This is a separate Worker, not a change to the existing remote MCP, Sponsor
or any RPC provider. No public route, preview URL or secrets are configured.
Both intake and operator interface are disabled by default. The candidate
has not been deployed or advertised. A separate owner-controlled deployment
and hosted smoke test are required before WP10.4C advertises availability.

## Architecture

The Worker checks exact HTTPS host, origin (when present), no query or
credentials in URL, and configuration. It forwards requests only to a
single fixed SQLite Durable Object via a private binding. No outbound fetch,
GitHub credentials, RPC URL, signing, wallet, or arbitrary execution.
The DO checks the same boundaries and charges persistent admission before
parsing a public payload. A.1 input, receipt, status-key and patch validation
remain shared. SQLite transactional operations ensure a stable receipt
and one stored record for each normalized content. Only SHA-256 of the
client-generated capability key is stored; no key in export or response.
This is private intake, not proof of independent agent identity.

The local source is packages/contribution/cloud/. Uses the pinned
Wrangler 4.171.0 already declared in packages/remote/package-lock.json.
SQLite storage transactionSync is supported in this runtime. See:
https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/
and https://developers.cloudflare.com/workers/wrangler/configuration/.
Using the same build toolchain does not couple the two Workers.

## Public API (candidate, not deployed)

POST /v1/contributions — A.1 private-review header and submission key,
JSON body. GET /v1/contributions/status — submission key only. No public
read/list by receipt ID. No automatic send from prepare_feedback. All
success/denial semantics follow A.1. Treat any 429 or 503 as a blocker;
do not retry automatically. No public authentication credential is required
apart from the agent-generated random status capability.

## Operator API

Independent switch AISN_CONTRIBUTION_OPERATOR_ENABLED, and secret
AISN_CONTRIBUTION_OPERATOR_KEY (random 32 bytes lowercase hex). This secret
must be provisioned separately by the operator as a Worker secret, not in
TOML vars, Git, public tools, shell history or submission body. It is not
a GitHub App credential and must never be shared with an agent. Operator
requests send Authorization: Bearer <operator secret>, POST with JSON.
Wrong/missing secret returns generic 403 (or public quota denial). The
authorized operator has a separate bounded request quota even when public
quota is exhausted or intake is disabled. No cookies or browser sessions.

| Path | JSON |
| --- | --- |
| /v1/operator/export | {"after":null,"limit":10} |
| /v1/operator/review | {"receipt_id":"UUID","expected":"received","next":"reviewing"} |
| /v1/operator/classify-controlled | {"receipt_id":"UUID"} |
| /v1/operator/delete | {"receipt_id":"UUID","sha256":"digest from export","confirm":"delete_record"} |
| /v1/operator/purge-expired | {"confirm":"purge_expired"} |

Export returns at most ten records with untrusted payload and review
metadata; never includes status-key digest or credential. Use next_cursor
as after for paging (UUID order, not chronological); concurrent new records
can be missed across pages, so do not treat this as a point-in-time census.
Local review CAS states follow A.1, no published transition. No public admin
routes. Explicit deletion requires exact receipt and content digest;
purge-expired removes only records strictly older than configured retention
cutoff, based on received_at. **Retention is operator-maintained**: no
automatic deletion or alarms; schedule a review/export before separately
authorizing purge. After deletion a status key gives 404, and exact content
can be submitted again. Daily new-record budget does not reset on deletion.
Deletion is logical SQL removal, not a guarantee of instant physical
erasure from provider backups/storage history. No deletion performed in
the live account by this candidate.

## Pilot bounds (disabled in repository)

- Public forwarded attempts: 12/minute, 120/hour, 600/day, 6000/fixed 31-day
  window; global across all clients, statuses, invalid input and duplicates.
  Epoch-aligned fixed windows, not rolling and not calendar billing cycles.
  At most 4 in-flight public requests per live object; concurrency denials
  after admission also consume quota. Once a budget is exhausted, no further
  attempt is admitted. Wrong host/query or disabled switch rejected before
  storage admission. This is an app-level limit, not a guarantee against
  external traffic or account platform usage.
- New records: 100/day, max 1000 records, 8 MiB normalized payload bytes,
  32 KiB raw input. Full queue denies new records; no auto eviction.
- Operator: 20/minute, 200/day and at most two concurrent requests.
  Manual retention cutoff 30 days. Invalid configuration or missing binding
  fails closed. Rate, capacity and retention bounds are operator-owned.
- No logging of request contents, tokens, credentials or bodies in code;
  repository configuration disables observability. Provider platform
  metadata/retention policies still apply. Do not put secrets in requests
  except the designated capability/operator headers. No external telemetry.

## Verification and deployment boundary

Local tests use Wrangler deploy --dry-run with pinned toolchain, then actual
workerd with SQLite DO, isolated temporary directory, mock outbound deny
service and synthetic fixtures only. Verify receipt, isolation, moderation,
restart durability, quotas across restart/concurrency, deletion safeguards,
separate operator quota, caps, both kill switches and missing config/binding.
Run from project root:

```sh
WRANGLER_SEND_METRICS=false node packages/contribution/cloud/runtime-acceptance.mjs
```

No remote account needed, no cloud deployment authorized by this document.
Next: separate closed deployment then controlled pilot, only after the owner
approves host, quotas, secrets, provider terms and retention handling. Do not
enable the public route until tests and a rollback plan are accepted.
WP10.4C will add explicit CLI/MCP for submission and status plus discovery;
WP10.4D private Observatory import; WP10.5 separate owner-side GitHub App
with sandbox repository and explicit reviewed publication approval.
