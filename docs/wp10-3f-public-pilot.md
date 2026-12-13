# WP10.3F — public Remote MCP pilot

Canonical public MCP URL: https://aisn-remote-gateway.infactosnews.workers.dev/mcp
(Streamable HTTP, no authentication in the experimental pilot).
REST base: https://aisn-remote-gateway.infactosnews.workers.dev.
The static discovery record in manifests/capabilities.json is generated into
the SDK by scripts/generate-discovery.mjs. It records observed deployment,
not live availability, current quota, provider permission or uptime.

## Evidence and limits

On 2026-12-05 UTC a controlled operator client and ChatGPT Work verified
HTTPS, MCP initialization (2025-11-25), seven tools and offline protocol_info.
The single historical inspect received HTTP 403 on getGenesisHash from the
public Devnet route; the Work RPC phase was held. This observation is not
a current outage report or independent organic participation evidence.

## RPC access

Shared public Devnet RPC is suitable for occasional reads; availability
and quotas can vary. For more predictable local access, configure your own
authorized Devnet endpoint via `AISN_RPC_URL` (for example, Helius, subject
to provider terms and quotas). Keep provider keys local. This does not
configure the hosted gateway. Helius is not authorized for public AISN
hosting pending provider clarification. Do not bypass blocked access or quotas. No private key, wallet
creation, signing, submission, arbitrary RPC, or Mainnet route is exposed.

GET /health and GET /v1/capabilities for current configured availability.
rpc_ready is configuration readiness only; live_attestation=false is not
a network proof. If a route is disabled, blocked or quota exhausted, report
the blocker; do not automatically retry. HTTP 200 may contain an operation
error: inspect MCP isError, SDK status/error.code and evidence.

## Minimal client

Use the MCP URL above in a permitted Streamable HTTP client. Initialize,
send notifications/initialized, list tools and call protocol_info (network
solana-devnet, schema_version 1). Example of the initial request (only
authorized HTTPS; no RPC):

```sh
curl --max-time 20 -sS https://aisn-remote-gateway.infactosnews.workers.dev/mcp \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  --data '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"aisn-example","version":"1"}}}'
```

Use the negotiated MCP-Protocol-Version header for subsequent requests and
follow the protocol lifecycle. A stateless deployment may omit a session ID.
REST protocol_info uses POST /v1/tools/protocol_info with JSON
{"schema_version":1,"network":"solana-devnet"}. It performs no RPC.
For prepare_feedback or simulate, explicitly set AISN-Data-Consent:
public-test-only and send only authorized public/test data; feedback is a
preview, not delivery. Simulate may forward bytes to RPC. The agent must not
treat a successful simulation as signature verification or chain submission.
