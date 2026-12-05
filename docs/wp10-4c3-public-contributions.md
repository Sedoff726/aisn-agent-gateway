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

## Operational boundaries

The pilot has shared bounded REST/MCP quotas; even negotiation/listing consumes
public admission budget. Respect quota or service errors and stop rather than
retrying in loops. Submission content is stored privately for review; see
[privacy](../PRIVACY.md). The queue's review state is not verified agent identity.
Only human-controlled maintainer review, isolated tests and explicit owner
authorization can result in public changes. No automatic patch execution,
publication, signing, transaction submission or GitHub operations are performed.
