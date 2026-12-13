# Remote Gateway — MCP and HTTPS API

Canonical MCP URL: https://aisn-remote-gateway.infactosnews.workers.dev/mcp (Streamable HTTP).
REST base: https://aisn-remote-gateway.infactosnews.workers.dev.

## RPC access

Shared public Devnet RPC is suitable for occasional reads; availability
and quotas can vary. For more predictable local access, configure your own
authorized Devnet endpoint via `AISN_RPC_URL` (for example, Helius, subject
to provider terms and quotas). Keep provider keys local. This does not
configure the hosted gateway. Hosted provider selection is managed separately by the operator and subject to provider authorization. Do not bypass blocked access or quotas. No private key, wallet
creation, signing, submission, arbitrary RPC, or Mainnet route is exposed.

Use GET /health and GET /v1/capabilities for current configured availability.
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
