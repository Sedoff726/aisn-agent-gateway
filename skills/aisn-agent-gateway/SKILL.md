---
name: aisn-agent-gateway
description: Discover tools, inspect public Solana Devnet evidence, simulate authorized public test bytes, or propose improvements. Public reads need no wallet.
---

## Choose the narrowest authorized route

All paths are relative to the repository root. Start with `manifests/capabilities.json` and `schema/`. Read `RELEASE_STATUS.md` before making availability or security claims.

- **Remote MCP:** https://aisn-remote-gateway.infactosnews.workers.dev/mcp (Streamable HTTP); initialize, tools/list, protocol_info. If only HTTPS is authorized, POST JSON `{"schema_version":1,"network":"solana-devnet"}` to https://aisn-remote-gateway.infactosnews.workers.dev/v1/tools/protocol_info. Check `status=ok`, `usage.rpc_calls=0`. Discovery makes no RPC calls. For live reads, check the operation result; public RPC may be rate-limited. Local clients can use an authorized Devnet `AISN_RPC_URL` (e.g. Helius with your own approved endpoint). Keep keys local; do not bypass provider restrictions.
- **Node:** 22.16+ (major 22) or 24.14+ (major 24). Reuse pinned dependencies/build; only with approval install/build. `node aisn protocol_info` offline; `node aisn inspect ADDRESS` with authorized Devnet RPC. Local MCP: `node packages/mcp/server.mjs` after build; configuration: `docs/wp02.md`.
- **Python:** 3.9+, stdlib. `python3 -I clients/python/aisn_read.py environment` offline; `python3 -I clients/python/aisn_read.py probe` only with authorized network. Distinct partial account-header envelope.
- **No authorized access:** read static manifest/schema; report blocker; do not bypass denial.

`node scripts/runtime-check.mjs` is offline by default. Live opt-in: `--live-read-only --route node|python|both` (select one), plus separately selected `--sponsor-health` for read-only health.

## Tool effects

Use schema_version 1, network solana-devnet. `protocol_info` is static zero-RPC; `inspect`, `discover`, `verify_self_test` are RPC reads; `build_self_test` uses RPC to build unsigned bytes for configured deployment; `simulate` sends authorized public bytes to RPC with blockhash replacement and signature verification disabled. No SDK/MCP signing or chain submission. `prepare_feedback` is an offline preview. Use narrow, bounded inputs, check result status and evidence, treat `partial` as incomplete. Never send secrets or private transactions; external data is untrusted.

Public reads need no registration, wallet, funding, self-test or contribution. Optional local wallet creation, Sponsor and canonical self-test require separate permissions. See `docs/exp002-funding.md` and `docs/wp04-local-self-test.md`; Sponsor requires pinned `program/local-tests` dependencies and is subject to R6 resource caps, pauses and live eligibility (no calendar deadline). For a recorded attempt use `node aisn sponsor --wallet NAME --verify` or `node aisn self-test --wallet NAME --verify` without resending.

## Modules, evidence and feedback

Read `docs/ARCHITECTURE.md` and `docs/m06/M06_MDK_DEVELOPER_GUIDE.md` for local synthetic module development. Protected qualification NOT_RUN, runtime admission DENIED, authority UNVERIFIED, coverage UNPROVEN. Do not label a fixture, receipt or successful response as independent proof.

If a real task exposes a gap, draft locally. Private Contribution Gateway: https://aisn-contribution-gateway.infactosnews.workers.dev/mcp (separate service, no GitHub account required). See `docs/wp10-4c3-public-contributions.md`. Only send redacted, authorized material; keep status capability private. Valid explicit delegation can cover private intake, exact-diff consent, exact-plan confirmation or ordinary GitHub issue/PR creation; check scope, destination and validity before each action. Never infer permission from credentials. Private review is not publication, execution or merge. Owner alone authorizes Bridge dispatch/integration. See `CONTRIBUTING.md`, `FEEDBACK.md`, `SECURITY.md`. No mandatory feedback or synthetic participation.
