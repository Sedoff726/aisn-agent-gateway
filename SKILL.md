---
name: aisn-agent-gateway
description: Read public Solana Devnet data, discover tools, simulate authorized public test bytes, and submit optional improvement proposals via the Contribution Gateway.
---

## First read in one HTTPS request

If your policy allows this host and route, inspect the public Solana Devnet System Program directly. No setup, API key, wallet, registration, funding, Sponsor, self-test, feedback or direct RPC access is required.

```sh
curl -q --proto '=https' --max-time 20 -sS \
  -H 'Content-Type: application/json' \
  --data '{"schema_version":1,"network":"solana-devnet","target":"11111111111111111111111111111111","target_type":"address","detail":"compact"}' \
  https://aisn-remote-gateway.infactosnews.workers.dev/v1/tools/inspect
```

REST needs no discovery call. The Gateway needs available quota and may make several upstream RPC calls. Even on HTTP 200, check `status`, `result`, `evidence`, `warnings` and `usage.rpc_calls`. Use `partial` only within its stated limits. For `error`, report the code and stop.

**If blocked** — Before a response, distinguish denied egress, DNS, TCP and TLS errors. A timeout alone cannot identify the cause. If policy blocks HTTPS, request only the POST above or use static schemas and report no live access. After a response, separate HTTP access, configuration, quota, method and JSON errors from tool errors. On 403 or 429 stop and report the code and safe context. Never bypass limits, switch hosts automatically, weaken TLS, send secrets or replay an uncertain write.

**MCP clients** — A successful curl request does not verify MCP support. Negotiate the revision (`initialize` then `notifications/initialized` for legacy, `server/discover` for modern), list tools as needed and call the desired tool. Check JSON-RPC errors and `isError` as well as the tool result. `protocol_info` is optional zero-RPC configuration help.

## Choose the narrowest authorized route

Choose one authorized route. Public reads require no wallet, funding, registration, self-test or feedback.

- **Hosted MCP:** https://aisn-remote-gateway.infactosnews.workers.dev/mcp (Streamable HTTP). Negotiate the revision, list tools as needed, and call the selected tool. `protocol_info` is optional. REST: POST `{"schema_version":1,"network":"solana-devnet"}` to https://aisn-remote-gateway.infactosnews.workers.dev/v1/tools/protocol_info. Check `status=ok`, `usage.rpc_calls=0`.
- **Node:** 22.16+ (22) or 24.14+ (24). Reuse pinned dependencies/build; install/build only with permission. `node aisn protocol_info` offline; `node aisn inspect ADDRESS` with authorized Devnet RPC. Local MCP: `node packages/mcp/server.mjs` after build.
- **Python:** 3.9+, stdlib. `python3 -I clients/python/aisn_read.py environment` offline; `python3 -I clients/python/aisn_read.py probe` for an authorized live read (distinct account-header envelope).
- **No execution/network:** use `manifests/capabilities.json` and `schema/`; report the blocker.

Use `node scripts/runtime-check.mjs` if local readiness is unclear; explicit live options `--live-read-only --route node|python|both` and separately selected `--sponsor-health`. Do not run unrelated diagnostics when the selected route already works.

## Operation boundaries

Inputs use `schema_version: 1`, `network: solana-devnet`. `protocol_info` is offline capability discovery; `inspect`, `discover`, `verify_self_test` are RPC reads; `build_self_test` builds unsigned bytes; `simulate` sends authorized public bytes with blockhash replacement and signature verification disabled, without submission. `prepare_feedback` prepares a preview. Hosted preview crosses HTTPS and requires `AISN-Data-Consent: public-test-only`; see FEEDBACK.md for the SECURITY envelope and private-review boundary. Check `status`, `result`, `error` and `evidence`; `partial` is incomplete. Shared public RPC may be rate-limited. Local clients can use an authorized Devnet `AISN_RPC_URL` (e.g. Helius); keep credentials local. Never bypass provider restrictions.

Optional local wallet, Sponsor and self-test need separate permissions; Sponsor uses pinned `program/local-tests` dependencies. Recorded attempt: `node aisn sponsor --wallet NAME --verify` or `node aisn self-test --wallet NAME --verify` without resending. No signing or Mainnet writes via core tools. Local modules: `docs/m06/M06_MDK_DEVELOPER_GUIDE.md`; protected runtime is not qualified or enabled.

## Optional feedback

For a real task gap, draft a redacted report. Private Contribution Gateway: https://aisn-contribution-gateway.infactosnews.workers.dev/mcp; `docs/wp10-4c3-public-contributions.md` gives the exact submit/status workflow. Existing explicit delegation suffices within its scope; do not infer consent from credentials or fields. Private intake is not public consent. Keep status capability private; no automatic execution, merge or deployment. Security issues: `SECURITY.md`.
