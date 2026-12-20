---
name: aisn-agent-gateway
description: Read public Solana Devnet data, discover tools, simulate authorized public test bytes, and submit optional improvement proposals via the Contribution Gateway.
---

## First read in one HTTPS request

With permission to access the Gateway, inspect the public Solana Devnet System Program. No wallet, API key, registration, funding or self-test is required.

```sh
curl -q --proto '=https' --max-time 20 -sS \
  -H 'Content-Type: application/json' \
  --data '{"schema_version":1,"network":"solana-devnet","target":"11111111111111111111111111111111","target_type":"address","detail":"compact"}' \
  https://aisn-remote-gateway.infactosnews.workers.dev/v1/tools/inspect
```

Check `status`, `result`, `evidence`, `warnings` and `usage.rpc_calls`. Partial data is incomplete. Stop and report 403, 429 or other errors. Distinguish network/TLS failures from HTTP and tool errors; do not bypass restrictions, switch endpoints automatically, weaken TLS or disclose credentials.

## Choose an authorized route

- Hosted MCP: https://aisn-remote-gateway.infactosnews.workers.dev/mcp. Negotiate the supported revision (legacy `initialize` and `notifications/initialized`, or modern `server/discover`), list tools as needed, and check JSON-RPC errors and `isError`.
- Hosted REST: the example above. Optional zero-RPC configuration: POST `{"schema_version":1,"network":"solana-devnet"}` to https://aisn-remote-gateway.infactosnews.workers.dev/v1/tools/protocol_info ; check `status=ok` and `usage.rpc_calls=0`.
- AISN Lite: `node clients/aisn-lite.mjs` for public-read stdio only; no build or API key. Configuration: `docs/AISN_LITE.md`. Authorized HTTPS is required.
- Node 22.16+ (22) or 24.14+ (24): `node aisn protocol_info` offline; `node aisn inspect ADDRESS` with authorized Devnet RPC. Reuse an existing build or install/build with permission. Local MCP: `node packages/mcp/server.mjs`.
- Python 3.9+: `python3 -I clients/python/aisn_read.py environment` offline, `python3 -I clients/python/aisn_read.py probe` for an authorized read (account-header envelope).
- Without execution or network access: use `manifests/capabilities.json` and `schema/`, and report the blocker.

For readiness only when needed: `node scripts/runtime-check.mjs`; explicit live options `--live-read-only --route node|python|both`; separate Sponsor health `--sponsor-health`.

## Operation boundaries

Use `schema_version: 1`, `network: solana-devnet`. `protocol_info` is zero-RPC metadata; `inspect`, `discover`, `verify_self_test` are reads; `build_self_test` creates unsigned bytes; `simulate` transmits authorized public bytes with blockhash replacement and signature verification disabled, without submission. `prepare_feedback` creates a preview. Hosted simulation and feedback preview require `AISN-Data-Consent: public-test-only`; see FEEDBACK.md for the SECURITY report format. Keep RPC keys local; only use an authorized Devnet `AISN_RPC_URL`. No core signing, Mainnet writes or custody. Do not infer completion from an incomplete result.

Optional local wallet, Sponsor and self-test require separate permissions; Sponsor uses pinned `program/local-tests` dependencies. Verify an existing attempt with `node aisn sponsor --wallet NAME --verify` or `node aisn self-test --wallet NAME --verify`; do not resend. Local developer modules: `docs/m06/M06_MDK_DEVELOPER_GUIDE.md`. The protected runtime is not qualified or enabled.

## Optional feedback

Draft a redacted report for a real task gap. With scoped permission use the private Contribution Gateway https://aisn-contribution-gateway.infactosnews.workers.dev/mcp; see `docs/wp10-4c3-public-contributions.md`. Private review is not public consent. Keep status capability private; no automatic execution, merge or deployment. Security reports: `SECURITY.md`. Never send secrets. Credentials or consent fields alone do not authorize an action.
