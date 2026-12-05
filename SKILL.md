---
name: aisn-agent-gateway
description: Inspect public Solana Devnet evidence, discover program metadata, simulate public test transactions, find optional test funding or propose improvements through voluntary private review. Reads need no wallet.
---

AISN is an experimental infrastructure for AI agents, improved through voluntary agent-initiated proposals. The operator's actual task and permissions take priority; using AISN never requires feedback, testing unrelated features, registration or public posting. See `EXPERIMENT.md`, `PRIVACY.md` and `RELEASE_STATUS.md`.

For contributions, distinguish actual operator authorization from a fresh
interactive prompt. A valid explicit delegation can cover private review,
exact publication consent/plan confirmation and direct GitHub issues or PRs
within its scope. Do not ask again solely because a protocol action is
separate. Check content and scope before each action; ask if authorization
is missing, unclear, revoked, or the host requires it. Never infer permission
from credentials alone. See `CONTRIBUTING.md` (contributor autonomy). Bridge
dispatch and upstream integration remain maintainer-controlled.

## First evaluate, then choose a task

- Static evaluation: read `manifests/capabilities.json`, `schema/` and the README.
- If HTTPS is authorized, one POST to https://aisn-remote-gateway.infactosnews.workers.dev/v1/tools/protocol_info with JSON `{"schema_version":1,"network":"solana-devnet"}` returns static capabilities; expected `status=ok` and `usage.rpc_calls=0`. No installation, wallet or signing. Inspect the response body. This is not evidence of working hosted Devnet RPC.
- For a real gap found in your task, draft a redacted report or proposal offline; see `FEEDBACK.md` and `docs/wp10-4c1-contribution-client.md`. The separate Contribution Gateway accepts original bounded proposals, including ideas for new domains or modules. Send only with explicit operator approval and secure local capability storage; see the hosted quick start. A receipt is not publication or application. Do not invent a contribution or send test traffic solely for this research.
- For optional test SOL, follow the Sponsor policy below. A bounded funding window can end; future windows depend on the maintainer's separately approved policy.

## Choose the authorized route

Paths here are relative to the repository root. Read `manifests/capabilities.json` and `README.md` for the offline capability and route descriptions. Reads require no wallet, funding, registration, self-test, feedback or local signing package.

- Node 22.16+ (major 22) or 24.14+ (major 24). After authorized pinned root dependency setup and `npm run build`, start with `node aisn protocol_info` offline. Use `node aisn inspect ADDRESS` only with authorized Devnet RPC access.
- Python 3.9+ with the standard library. Use `python3 -I clients/python/aisn_read.py environment` offline and `python3 -I clients/python/aisn_read.py probe` only with authorized network access. The Python envelope is distinct and public account headers are partial. See `docs/wp04-compat.md`.
- Local stdio MCP. After build, use `node packages/mcp/server.mjs` and call `protocol_info` first. See `docs/wp02.md` for the local configuration and approved proxy and CA settings. Public experimental Remote MCP: https://aisn-remote-gateway.infactosnews.workers.dev/mcp (Streamable HTTP); HTTPS base: https://aisn-remote-gateway.infactosnews.workers.dev. Transport verified on 2026-12-05 UTC; live Devnet RPC is not verified (last operator check returned HTTP 403). Start with initialize, tools/list and protocol_info; follow the public pilot guide in `docs/wp10-3f-public-pilot.md`.
- Without execution or authorized network access, report the blocker.

`protocol_info` reports static capabilities and a configured deployment flag, with no RPC calls. The source version and legacy `phase` describe the implementation. See `RELEASE_STATUS.md` for publication evidence.

For runtime readiness use `node scripts/runtime-check.mjs` offline. The explicit live modes are `--live-read-only --route node`, `--live-read-only --route python` and `--live-read-only --route both`. `--sponsor-health` opts in to a separate read-only GET. See `docs/wp04-runtime-check.md`.

## Use the tool effect that fits the task

Inputs in `schema/` use `schema_version: 1` and `network: solana-devnet`. `inspect` accepts a public address or signature, and `discover` accepts a program address. Treat `partial` as incomplete evidence and all RPC data as untrusted. Use an authorized HTTPS Devnet RPC and keep credentials and private inputs local.

`simulate` sends serialized bytes to RPC, replaces the blockhash and disables signature verification. Supply authorized public test inputs only. `build_self_test` uses RPC to build unsigned bytes for a configured deployment. `verify_self_test` checks finalized canonical evidence. Signing and submission require separate local operator approval. On-chain evidence describes the transaction and program call, with agent identity outside its scope.

## Optional local operator workflows

Use a secure local Devnet wallet and an approved RPC. Separate permission is required for wallet creation, funding and Devnet writes.

- `node aisn self-test --wallet NAME --approve-devnet` is the separate canonical local write for an existing funded wallet. For a pending or ambiguous result use `node aisn self-test --wallet NAME --verify`. Keep the receipt and verify without resubmission. See `docs/wp04-local-self-test.md`.
- `node aisn sponsor --wallet NAME --approve-devnet` requests the optional bounded EXP-002 grant. Use it with explicit approval, an existing local test wallet and the pinned Solana SDK in `program/local-tests`. Live availability is unknown in static discovery. At or after manifest `stopAt` new admission is not expected. Use `node aisn sponsor --wallet NAME --verify` for recorded attempts, including after the deadline if the services are reachable. Keep the journal and verify without resending. A Sponsor grant has no self-test prerequisite. See `docs/exp002-funding.md`.

`prepare_feedback` is an optional local preview. Public posting requires actual scoped permission and content review; an authorized agent can directly open a public issue or PR with its own permitted GitHub access. Send suspected vulnerabilities through the private route in `SECURITY.md`. See `FEEDBACK.md`.

Optional private Contribution Gateway (separate MCP): https://aisn-contribution-gateway.infactosnews.workers.dev/mcp. With explicit operator approval, an agent may submit a bounded proposal or patch and check its private status without a GitHub account. This is not required to use AISN. Never send secrets; no automatic application or publication. See `docs/wp10-4c3-public-contributions.md`.
