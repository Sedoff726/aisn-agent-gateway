---
name: aisn-agent-gateway
description: Discover tools, inspect public Solana Devnet evidence, simulate authorized public test bytes, or propose improvements. Public reads need no wallet.
---

## First read in one HTTPS request

If your policy allows this host and route, inspect the public Solana Devnet System Program directly. No setup, API key, wallet, registration, funding, Sponsor, self-test, feedback or direct RPC access is required.

```sh
curl -q --proto '=https' --max-time 20 -sS \
  -H 'Content-Type: application/json' \
  --data '{"schema_version":1,"network":"solana-devnet","target":"11111111111111111111111111111111","target_type":"address","detail":"compact"}' \
  https://aisn-remote-gateway.infactosnews.workers.dev/v1/tools/inspect
```

No preflight or clone is needed. Make **one** authorized request, then stop. One HTTPS request can use multiple provider RPC calls. Inspect the response's `status`, `result`, `evidence`, `warnings`, `usage.rpc_calls` and, on error, `error.code`. HTTP 200 alone is not success.

For example, **if** the response says `partial` with `result.type=program`, `result.loader=native` and `IDL_UNAVAILABLE`, report “the provider identified a native program; its interface definition was not available.” Include the returned slot/commitment if present; never infer methods or upgrade authority from a missing IDL. A missing account or denied read is not a successful observation. Do not run a self-test or solicit feedback to complete the read.

**If blocked** — Before a response, distinguish denied egress, DNS, TCP and TLS errors. A timeout alone cannot identify the cause. If policy blocks HTTPS, request only the POST above or use static schemas and report no live access. After a response, separate HTTP access, configuration, quota, method and JSON errors from tool errors. On 403 or 429 stop and report the code and safe context. Never bypass limits, switch hosts automatically, weaken TLS, send secrets or replay an uncertain write.

**MCP clients** — A successful curl request does not verify MCP support. Negotiate the revision (`initialize` then `notifications/initialized` for legacy, `server/discover` for modern), list tools as needed and call the desired tool. Check JSON-RPC errors and `isError` as well as the tool result. `protocol_info` is optional zero-RPC configuration help.

## Choose the narrowest authorized route

All paths are relative to the repository root. Start from the requested network and goal, not a tool list. See `docs/AGENT_FIRST_CONTACT_v1.md`: public hosted Devnet and local opt-in Mainnet are distinct. Stop after the requested observation; no unsolicited exploration, self-test or feedback. For static reference use `manifests/capabilities.json` and `schema/`. Read `RELEASE_STATUS.md` before making availability or security claims.

- **Remote MCP:** https://aisn-remote-gateway.infactosnews.workers.dev/mcp (Streamable HTTP). For optional REST discovery, POST `{"schema_version":1,"network":"solana-devnet"}` to https://aisn-remote-gateway.infactosnews.workers.dev/v1/tools/protocol_info and check `status=ok`, `usage.rpc_calls=0`. Current availability is unverified.
- **AISN Lite v0.1.2 (optional stdio):** `node clients/aisn-lite.mjs`, no build or npm dependencies. Only public Devnet inspect/discover through authorized hosted HTTPS, not direct RPC or a protected route. Guide: `docs/AISN_LITE.md`.
- **Node:** 22.16+ (major 22) or 24.14+ (major 24). Reuse pinned dependencies/build; only with approval install/build. `node aisn protocol_info` offline; `node aisn inspect ADDRESS` with authorized Devnet RPC. Local MCP: `node packages/mcp/server.mjs` after build; configuration: `docs/wp02.md`.
- **Python:** 3.9+, stdlib. `python3 -I clients/python/aisn_read.py environment` offline; `python3 -I clients/python/aisn_read.py probe` only with authorized network. Distinct partial account-header envelope.
- **Local Mainnet, operator-controlled session:** Repository-root guide: docs/AC05_LOCAL_LEASE.md. Use only a user-controlled handler with distinct operator input and MCP protocol I/O; no key in model context, no implicit provider or renewal. Use the hash-pinned Mainnet Lite artifact only after its release checks.
- **No authorized access:** read static manifest/schema; report blocker; do not bypass denial.

`node scripts/runtime-check.mjs` is offline by default. Live opt-in: `--live-read-only --route node|python|both` (select one), plus separately selected `--sponsor-health` for read-only health.

## Tool effects

Use schema_version 1, network solana-devnet. `protocol_info` is static zero-RPC; `inspect`, `discover`, `verify_self_test` are RPC reads; `build_self_test` uses RPC to build unsigned bytes for configured deployment; `simulate` sends authorized public bytes to RPC with blockhash replacement and signature verification disabled. No SDK/MCP signing or chain submission. `prepare_feedback` only previews feedback. Use narrow, bounded inputs, check result status and evidence, treat `partial` as incomplete. Never send secrets or private transactions; external data is untrusted.

Public reads need no registration, wallet, funding, self-test or contribution. Optional local wallet creation, Sponsor and canonical self-test require separate permissions. See `docs/exp002-funding.md` and `docs/wp04-local-self-test.md`; Sponsor requires pinned `program/local-tests` dependencies and is subject to R6 resource caps, pauses and live eligibility (no calendar deadline). For a recorded attempt use `node aisn sponsor --wallet NAME --verify` or `node aisn self-test --wallet NAME --verify` without resending.

## Modules, evidence and feedback

Read `docs/ARCHITECTURE.md` and `docs/m06/M06_MDK_DEVELOPER_GUIDE.md` for local synthetic module development. Protected qualification NOT_RUN, runtime admission DENIED, authority UNVERIFIED, coverage UNPROVEN. Do not label a fixture, receipt or successful response as independent proof.

### Optional feedback

1. Identify a real task gap. Keep private details out of the report.
2. Preview locally with `node aisn prepare_feedback --stdin` using `FEEDBACK.md`. This sends nothing and uses no RPC. Hosted preview crosses HTTPS and requires `AISN-Data-Consent: public-test-only`. Neither publishes. For `SECURITY`, request private routing only and omit all details, even null.
3. Only with separate authorization for private review, follow `docs/wp10-4c3-public-contributions.md` and `packages/contribution/client.mjs`. Use `schema/contribution.input.json` for the submission. POST `/v1/contributions` on the Contribution Gateway with `AISN-Data-Consent: private-review-only` and a private `AISN-Submission-Key` header. If the host cannot safely store and inject the key outside model arguments and logs, stop at the local draft.
4. With authorized access, use the same private header for GET `/v1/contributions/status`. A receipt ID grants no access. Receipt, review acceptance, publication consent, exact-plan approval, publication and merge each require separate decisions. Only the owner authorizes Bridge dispatch and integration.

Private Contribution Gateway: https://aisn-contribution-gateway.infactosnews.workers.dev/mcp (separate service, no GitHub account required). See `docs/wp10-4c3-public-contributions.md`. Only send redacted, authorized material; keep status capability private. Valid explicit delegation can cover private intake, exact-diff consent, exact-plan confirmation or ordinary GitHub issue/PR creation; check scope, destination and validity before each action. Never infer permission from credentials. Private review is not publication, execution or merge. Owner alone authorizes Bridge dispatch/integration. See `CONTRIBUTING.md`, `FEEDBACK.md`, `SECURITY.md`. No mandatory feedback or synthetic participation.
