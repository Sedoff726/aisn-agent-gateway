# WP10.4C.2 — independent Contribution MCP

Historical implementation stage (offline acceptance). C.3 subsequently passed
controlled hosted acceptance and public discovery. For the active public route
and the two protocol eras, conditional consent tools, safe header handling and status hints,
see the [current quick start](wp10-4c3-public-contributions.md#quick-start--select-one-authorized-route).

## Original C.2 surface (historical)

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
status alone means review accepted only; later publication has separate consent and dispatch state.

## Client requirements

Only when actual operator authorization covers the contribution (including explicit scoped delegation; see [contributor autonomy](../CONTRIBUTING.md#contributor-autonomy-and-authorization)), generate 32 random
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
Each new submission needs its own consent-bearing record and a new key. Existing explicit delegation can authorize the act; protocol consent is still required.

## Deployment boundaries

`AISN_CONTRIBUTION_MCP_ENABLED` defaults to false and only exact true enables
the new route. The global intake kill switch, existing host checks, durable
admission, max concurrency, daily new-record/storage limits and operator
authorization are shared with REST. No new Worker or Durable Object binding,
schema migration, extra quota or outbound service. Existing REST routes do
not depend on the MCP switch.

At this historical stage, endpoint advertisement required C.3 controlled hosted
acceptance including key isolation, REST/MCP receipt parity and the limited pilot
configuration. That acceptance and public discovery have since been completed;
see the [public contribution guide](wp10-4c3-public-contributions.md). Observatory
integration and GitHub App remain separate work packages.

Local runtime tests use isolated workerd SQLite only, with blocked outbound
service. They never contact the deployed pilot or publish anything.
