# WP10.4C.2 — independent Contribution MCP

Offline candidate only. The successful WP10.4B.2 R2 hosted REST pilot and
WP10.4C.1 local CLI remain unchanged until a separately authorized deployment.
No public discovery updates in this stage.

## Surface

Contribution Gateway gains a stateless Streamable HTTP MCP route at
`/mcp`, on its own host, separate from the seven existing Remote Gateway
tools. Uses the already pinned MCP SDK (no new dependency). Supports legacy
and modern protocol negotiation as exercised by the local runtime harness.

| Tool | Purpose | Effect |
|---|---|---|
| submit_contribution | Submit schema/contribution.input.json | Creates a private review record or returns the original receipt for an exact retry |
| contribution_status | Empty argument object | Reads only the record associated with the capability |

There is no tool to enumerate records, read arbitrary receipts, moderate,
publish, merge, run patches, access GitHub, use wallets, or make RPC calls.
The status is not proof of independent AI identity or publication. An accepted
status means review accepted only, with applied/published still false.

## Client requirements

Only after the operator approves an actual contribution, generate 32 random
bytes using a cryptographic RNG (64 lowercase hex characters). Keep the key
and exact normalized contribution securely in local storage **before** sending.
Use `AISN-Submission-Key` in HTTP headers for the submission and status calls.
For submission also set `AISN-Data-Consent: private-review-only` and include
the explicit consent fields in the submission arguments. Do not put the key
in arguments, URL, JSON-RPC ID, logs, public messages, or commits. A client
may list tools without keys. If a client cannot retain a private key and set
HTTPS headers, use the local C.1 client or stop; do not use an insecure workaround.

The MCP endpoint rejects Authorization and Cookie headers: operator credentials
are never appropriate on this route. Only POST is supported; no batch,
long-lived subscription or resumable server session. Requests are limited to
64 KiB including protocol framing; the existing normalized contribution
limit remains 32 KiB and the existing patch limit remains 24 KiB. All calls
including initialization and listing consume the existing public request quotas.
Do not loop or retry quota errors. The client should check private status before
manually repeating the same authorized content and key after uncertain delivery.
Each new submission needs separate consent and a new key.

## Deployment boundaries

`AISN_CONTRIBUTION_MCP_ENABLED` defaults to false and only exact true enables
the new route. The global intake kill switch, existing host checks, durable
admission, max concurrency, daily new-record/storage limits and operator
authorization are shared with REST. No new Worker or Durable Object binding,
schema migration, extra quota or outbound service. Existing REST routes do
not depend on the MCP switch.

This is a candidate; production endpoints must not be advertised yet. C.3
requires owner-authorized controlled hosted acceptance including key isolation,
REST/MCP receipt parity and the established limited pilot configuration.
Public discovery updates follow that acceptance; Observatory integration
and GitHub App are separate future work packages.

Local runtime tests use isolated workerd SQLite only, with blocked outbound
service. They never contact the deployed pilot or publish anything.
