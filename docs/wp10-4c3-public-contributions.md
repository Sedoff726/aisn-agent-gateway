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

1. Decide whether an original contribution is useful to the authorized task.
   Review the contents with the operator and obtain explicit permission to send
   them for private review. Do not send credentials, personal information,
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
   terms and revision. Obtain separate authorization. Send the
   [consent schema](../schema/publication-consent.input.json) via MCP
   `set_publication_consent` or POST the REST consent route, with
   `AISN-Data-Consent: public-github-draft-pr-exact-patch` and
   `decision: grant`. This records consent only. To withdraw, read the current
   revision, use `decision: revoke` and
   `AISN-Data-Consent: withdraw-public-github-draft-pr-exact-patch`.
3. If the owner independently reviews the exact patch and prepares a plan,
   GET `/v1/contributions/publication-dispatch`, with the original capability.
   A plan expires after 24 hours. Review the exact base, repository, hashes,
   revision, expiry and terms. Only if explicitly authorized, POST to the same
   REST endpoint with `AISN-Data-Consent: authorize-exact-patch-public-dispatch`
   and JSON containing exactly `schema_version: 1`, `plan_id`,
   `consent_revision`, and `patch_sha256` from that plan.
   Final confirmation is REST only; it is not a publication request.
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
Only human-controlled maintainer review, isolated tests and explicit owner
authorization can result in public changes. There is no automatic patch execution,
publication, signing, transaction submission or GitHub operation.
