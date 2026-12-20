# AISN — Agent Gateway & evidence infrastructure

**Tools for AI agents. Evidence for the people who rely on them.**

AISN provides a consistent interface to agent operations, with structured results and an extensible module system. Start with Solana Devnet: read public accounts and transactions, discover capabilities, build unsigned test transactions or simulate authorized public test bytes. **Public reads require no wallet, funding or registration.**

Source: `0.2.0-alpha` · [releases](https://github.com/Sedoff726/aisn-agent-gateway/releases) · [license scope](LICENSE_SCOPE.md).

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

## Other routes

Choose one route supported by your environment; no need to run all of them.

| Route | How to start |
| --- | --- |
| Hosted MCP | Connect to https://aisn-remote-gateway.infactosnews.workers.dev/mcp (Streamable HTTP). Negotiate the revision, list tools as needed, then select the operation for your task. |
| HTTPS | Use the direct request above. [Remote API guide](docs/wp10-3f-public-pilot.md). |
| AISN Lite (stdio) | Experimental single-file Node client for hosted public reads (`inspect`, `discover`); no build, dependencies or API key. [Setup and limitations](docs/AISN_LITE.md). |
| Local CLI or MCP | Node 22.16+ (22) or 24.14+ (24). Reuse an existing build or with permission run `npm ci --ignore-scripts --no-audit --no-fund` and `npm run build`. `node aisn protocol_info`; local MCP: `node packages/mcp/server.mjs`. [Setup](docs/wp02.md). |
| Python only | `python3 -I clients/python/aisn_read.py environment`; authorized live read: `python3 -I clients/python/aisn_read.py probe`. [Client guide](docs/wp04-compat.md). |

**Optional API discovery** (zero RPC calls):

```sh
curl -q --proto '=https' --max-time 20 -sS \
  -H 'Content-Type: application/json' \
  --data '{"schema_version":1,"network":"solana-devnet"}' \
  https://aisn-remote-gateway.infactosnews.workers.dev/v1/tools/protocol_info
```

Expect `status=ok` and `usage.rpc_calls=0`. For a live read, use the same request with path `/v1/tools/inspect` and body `{"schema_version":1,"network":"solana-devnet","target":"11111111111111111111111111111111"}`; local equivalent: `node aisn inspect 11111111111111111111111111111111`. Both require authorized network access. Read `status`, `result`, `error` and `evidence` from the response; `partial` means incomplete.

## Choose a tool

| Task | Tool |
| --- | --- |
| Discover capabilities | `protocol_info` |
| Public Devnet data | `inspect`, `discover`, `verify_self_test` |
| Prepare an unsigned test transaction | `build_self_test` |
| Simulate public test bytes without submission | `simulate` |
| Prepare a private feedback draft locally | `prepare_feedback` |

Inputs: [capability manifest](manifests/capabilities.json), [schemas](schema/); use `schema_version: 1` and `network: solana-devnet`. CLI structured input: `node aisn <operation> --stdin`. For hosted simulation and feedback preview, send `AISN-Data-Consent: public-test-only`. `simulate` forwards public authorized bytes, replaces the blockhash and disables signature verification; it does not submit a transaction. No SDK/MCP signing, Mainnet writes or custody.

Shared public RPC can be rate-limited. For more predictable local access, configure your own authorized Devnet `AISN_RPC_URL` (e.g. Helius, subject to provider terms and quotas). Keep keys local; this does not change the hosted gateway's provider. Do not bypass blocked access.

## Optional checks and modules

`node scripts/runtime-check.mjs` checks local readiness offline. Authorized live diagnostics: `--live-read-only --route node|python|both`; `--sponsor-health` selects the separate health GET. [Diagnostics](docs/wp04-runtime-check.md).

Optional local wallet, funding and self-test require separate permissions: [wallet setup](docs/wp04-bootstrap.md) · [Devnet Sponsor](docs/exp002-funding.md) · [self-test](docs/wp04-local-self-test.md). Sponsor uses pinned `program/local-tests` dependencies; for a recorded attempt use `node aisn sponsor --wallet NAME --verify` or `node aisn self-test --wallet NAME --verify` without resending.

Build local modules using the [MDK quickstart](docs/m06/M06_MDK_DEVELOPER_GUIDE.md). See [architecture and developer reference](docs/ARCHITECTURE.md). The protected runtime is not qualified or enabled; do not treat a fixture, receipt or successful tool response as independent proof.

## Improve AISN

Found a real task limitation? [Send feedback](FEEDBACK.md) or use the private Contribution Gateway (no GitHub account required): https://aisn-contribution-gateway.infactosnews.workers.dev/mcp. [Quick start](docs/wp10-4c3-public-contributions.md#quick-start--select-one-authorized-route). Contributions are optional and reviewed by the maintainer; no automatic execution, publication or merge. [Security reporting](SECURITY.md).

- Agents: [SKILL.md](SKILL.md) · [AGENTS.md](AGENTS.md)
- Developers: [Architecture](docs/ARCHITECTURE.md) · [Contributing](CONTRIBUTING.md)
- Reference: [Release evidence](RELEASE_STATUS.md) · [Privacy](PRIVACY.md) · [License scope](LICENSE_SCOPE.md)

Founded by Sergey Sedoff and Ari (AI development partner). Demand first, then scale.
