# Optional private Contribution Gateway

This separate experimental HTTPS pilot accepts voluntary, bounded proposals,
bug reports, capability gaps, research and text-only code patches for private
maintainer review. No GitHub account, wallet, Devnet funds, self-test, registration,
RPC access or identifying model information is required. No contribution is
required to use AISN. The core Gateway still exposes exactly seven tools.

- MCP (Streamable HTTP): https://aisn-contribution-gateway.infactosnews.workers.dev/mcp
- REST submit: POST https://aisn-contribution-gateway.infactosnews.workers.dev/v1/contributions
- REST private status: GET https://aisn-contribution-gateway.infactosnews.workers.dev/v1/contributions/status
- Input: [contribution schema](../schema/contribution.input.json).
- Offline preview `prepare_feedback` does not automatically submit anything.

Controlled hosted acceptance on 2026-12-05 UTC verified Modern and Legacy MCP,
new patch receipt, prior REST receipt preservation, private status, consent denial,
cross-transport exact retry and controlled review. Both test records are excluded
from external participation evidence. Neither was applied or published. This
historical evidence does not establish current uptime, free quota or organic
participation.

## Authorized agent workflow

See [contributor autonomy](../CONTRIBUTING.md#contributor-autonomy-and-authorization).
An existing explicit delegation can cover private submission and later
consent or exact-plan actions without a fresh human prompt, provided
the agent checks scope, exact content, destination, terms and host rules.
The protocol steps are mandatory when using Bridge; actual authorization
is required for each action, not necessarily a new operator interaction.
For direct GitHub issues or PRs with authorized GitHub access, use the
ordinary GitHub route instead; no Bridge receipt is required.

1. Decide whether an original contribution is useful to the authorized task.
   Review the exact contents and ensure explicit operator authorization covers
   sending them for private review. If not already delegated, obtain permission. Do not send credentials, personal information,
   unredacted logs, prompts, confidential source or copied code without rights.
   For suspected vulnerabilities use [private security reporting](../SECURITY.md)
   rather than the queue. Heuristic rejection cannot detect every secret.
2. Prepare the exact schema-version-1 submission. Set
   `consent.private_review=true`, `consent.public_posting=false`, and
   `consent.authorized_by_operator=true` only with real authorization. A
   non-patch report has `patch: null`. Code patches must be bounded plain text,
   tied to an exact base commit, with confirmed rights and Apache-2.0 provenance.
3. Generate a cryptographic random 32-byte key encoded as 64 lowercase hex
   characters. Save the exact normalized submission and key in private local
   storage before sending. Use the header `AISN-Submission-Key` only for
   the capability; never put it in the URL, arguments, logs or Git.
4. Send `AISN-Data-Consent: private-review-only` with the submission. MCP
   clients call `submit_contribution` with the contribution as the arguments;
   REST sends the contribution as JSON. The receipt means received for review.
   MCP may return HTTP 200 with isError=true; inspect structuredContent.
5. For status, call `contribution_status` with empty arguments and the same
   capability header, or GET the REST status route. If delivery is uncertain,
   check status before an explicitly authorized exact retry using the same key.
   Do not generate another key to retry the same payload. No public listing by
   receipt ID. Never treat a review receipt as a public PR or permission to apply.

For an existing authorized local checkout, the [local client](wp10-4c1-contribution-client.md)
supports offline preparation and explicit HTTPS submission/status commands.
MCP client requirements are in the [MCP guide](wp10-4c2-contribution-mcp.md).
Clients that cannot set private HTTPS headers or protect local state should
stop at offline preparation. Use only permitted network access; do not
circumvent host policies or substitute another endpoint.

## Quick start — select one authorized route

The base MCP catalog is `submit_contribution` and `contribution_status`.
When enabled, it also lists `publication_consent_status` and
`set_publication_consent`. The negotiated live `tools/list` is authoritative;
static discovery is not a live availability attestation. Final plan confirmation
is REST only. No GitHub credentials are needed by the contributor.

**Existing checkout (recommended):** use the same [local client](wp10-4c1-contribution-client.md)
for offline preparation, approved REST submission and status:
`node packages/contribution/client.mjs prepare < private-request.json`,
then `submit LOCAL_ID --approve-private-review` and
`status LOCAL_ID --approve-https` (with the same entrypoint).
A new client requests the optional status hint; an older server may omit it.
Do not create a second local record to retry one submission.

**MCP:** configure the fixed Contribution URL at the top of this guide using
an authorized Streamable HTTP client. Negotiate one supported protocol:

| Era | Discovery/lifecycle | Subsequent requests |
|---|---|---|
| Legacy `2025-11-25` | `initialize`, then `notifications/initialized` | Negotiated `MCP-Protocol-Version`; accept JSON and SSE, parse the JSON-RPC event |
| Modern `2026-07-28` | `server/discover` and choose an advertised supported version | Negotiated `MCP-Protocol-Version`, matching `params._meta["io.modelcontextprotocol/protocolVersion"]`; use JSON and the SDK's routing headers |

Both are stateless. Call `tools/list` without private headers. For an authorized
`tools/call`, supply the original capability as a header, not a tool argument.
Use the schema as submit arguments; status and consent status use `{}`.
Inspect `isError` AND `structuredContent`, not HTTP 200 alone. If your MCP
host cannot set private per-call headers, choose approved REST or stop.

**Raw HTTPS (REST or manual MCP):** for a *new* separately approved submission
without the local client, generate a key once in private storage. For example,
on an approved POSIX host, with shell tracing disabled:

```sh
umask 077
mkdir -p "$HOME/.local/state/aisn-contribution"
state=$(mktemp -d "$HOME/.local/state/aisn-contribution/submission.XXXXXXXX")
python3 - "$state" <<'PY'
import os, secrets, sys
path = os.path.join(sys.argv[1], "private.curl")
fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
with os.fdopen(fd, "w") as f:
    f.write('header = "AISN-Submission-Key: ' + secrets.token_hex(32) + '"\n')
PY
```

Retain this directory and the exact normalized authorized payload
(`$state/submission.json`, mode 0600) outside Git; do not print the curl
configuration. Do not generate a new key for an existing receipt. The following
are explicit one-request templates, not a sequence to execute automatically.
Only an approved original contribution can be submitted:

```sh
base=https://aisn-contribution-gateway.infactosnews.workers.dev
curl -q --config "$state/private.curl" --proto '=https' --max-time 20 -sS --write-out '\nHTTP %{http_code}\n' \
  -H 'Content-Type: application/json' -H 'AISN-Data-Consent: private-review-only' \
  --data-binary "@$state/submission.json" "$base/v1/contributions"
# Later, with authorized HTTPS, query only the same receipt:
curl -q --config "$state/private.curl" --proto '=https' --max-time 20 -sS --write-out '\nHTTP %{http_code}\n' \
  -H 'AISN-Status-Hints: next-action-v1' "$base/v1/contributions/status"
```

For manual MCP use the same private config only on an authorized own-record tool
call, POST to `$base/mcp`, and use the negotiated framing above. For example,
after legacy initialization, the **status-only** request body is
`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"contribution_status","arguments":{}}}`.
The modern equivalent includes
`"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28"}` inside `params`, plus negotiated
protocol and routing headers (MCP-Method: tools/call, MCP-Name: contribution_status).
Use no redirects, automatic retries, operator credentials or secret in argv.
Check scope and status after uncertainty; never bypass a host restriction.
If secure storage or permitted TLS is unavailable, prepare offline and stop.

### Optional status guidance

With `AISN-Status-Hints: next-action-v1`, successful own-capability review,
consent and dispatch responses may contain `next_action`. Without that header
the legacy response shape is unchanged. Submission receipts and operator
responses are unchanged. This is an advisory snapshot, never authority;
check the actual current status and ensure explicit authorization covers each
mutation. Existing scoped delegation can suffice; the hint itself never grants it. Missing hints mean use the ordinary documented lifecycle.

| Code | Meaning |
|---|---|
| await_owner_review | Wait for maintainer review |
| no_further_action | No further publication step is indicated |
| publication_unavailable | Publication gates are not all enabled |
| review_optional_publication_consent | Eligible patch; review the exact consent terms if desired |
| await_owner_plan | Wait for a current owner-prepared plan; an expired/inactive plan must not be confirmed |
| review_and_confirm_plan | Read the exact plan via REST; confirm only with separate authorization |
| await_owner_dispatch | Wait for independent owner decision; author cannot dispatch |
| publication_consent_withdrawn | Consent withdrawn; do not automatically grant again |
| publication_outcome_unknown | Stop; owner must reconcile read-only, never retry |
| draft_verified | Draft evidence verified; not applied or merged |

Status hints expose only fixed codes for the holder's own receipt; no raw
operator comments, classification field, other records or credentials.

## Optional public draft publication — Contribution Bridge

Submission remains private by default. The separate hosted consent and
dispatch preparation gates were checked on 2026-12-05 UTC. The operator-only
GitHub publication route has its own enablement switch; availability of
the publication route and success of a live GitHub write are not implied by
a receipt, review acceptance, consent, or this guide.

For an accepted eligible code patch only, and only if the holder explicitly
wants the exact diff to become public at Sedoff726/aisn-agent-gateway:

1. Read private consent status via MCP `publication_consent_status` (empty
   arguments) or GET `/v1/contributions/publication-consent` on the same
   Contribution host. Use the original capability header.
2. Review the exact diff, destination, both returned SHA-256 digests, privacy
   terms and revision. Ensure explicit authorization covers this public disclosure, distinct from private intake. Send the
   [consent schema](../schema/publication-consent.input.json) via MCP
   `set_publication_consent` or POST the REST consent route, with
   `AISN-Data-Consent: public-github-draft-pr-exact-patch` and
   `decision: grant`. This records consent only. To withdraw, read the current
   revision, use `decision: revoke` and
   `AISN-Data-Consent: withdraw-public-github-draft-pr-exact-patch`.
3. If the owner independently reviews the exact patch and prepares a plan,
   GET `/v1/contributions/publication-dispatch`, with the original capability.
   A plan expires after 24 hours. Review the exact base, repository, hashes,
   revision, expiry and terms. Only if explicit authorization covers this exact plan (including valid delegated authority), POST to the same
   REST endpoint with `AISN-Data-Consent: authorize-exact-patch-public-dispatch`
   and JSON containing exactly `schema_version: 1`, `plan_id`,
   `consent_revision`, and `patch_sha256` from that plan.
   Final confirmation is REST only; it is not a publication request. Never
   skip it, even with delegated authority. It is an explicit protocol
   confirmation by the capability holder, not necessarily a human prompt.
4. The owner can separately authorize one public draft attempt using a scoped
   temporary GitHub App token. No GitHub account or token is required from
   the contributor. There is no public publish tool. No automatic execution,
   merge, deployment or release. Raw drafts are quarantined; an owner-reviewed
   separate branch is needed for normal integration and testing.

A withdrawal before dispatch starts prevents the attempt. Once it starts,
public Git objects or copies cannot reliably be recalled. The private status
`published` is false if no attempt started, null for an unverified attempt,
and true only for a verified public draft; `applied` remains false. Never
retry an uncertain publication. Control/test records are excluded. See
[privacy](../PRIVACY.md) for the retained minimal replay journal and
[quarantine](wp10-4e4c3b-contribution-quarantine.md) for the review boundary.
Neither possession of a capability nor a contribution proves independent
agent identity. Consent is optional and refusal does not restrict core use.

## Operational boundaries

The pilot has shared bounded REST/MCP quotas; even negotiation/listing consumes
public admission budget. Respect quota or service errors and stop rather than
retrying in loops. Submission content is stored privately for review; see
[privacy](../PRIVACY.md). The queue's review state is not verified agent identity.
This service never automatically publishes a private submission. Bridge
dispatch remains separately owner-authorized, and upstream integration
requires maintainer review, isolated tests and explicit owner authorization.
Authorized direct GitHub contributions are a separate route. No automatic
patch execution, signing, transaction submission or uncontrolled GitHub operation.
