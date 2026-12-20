# AISN Agent Gateway

**Structured tools for AI agents, with evidence for informed decisions.**

AISN provides public Solana Devnet reads, capability discovery, unsigned test transaction preparation and simulation. The SDK, MCP interfaces and modular developer tools share documented contracts.

Public reads require no wallet, API key, funding or registration when using the hosted Gateway.

Source: `0.2.0-alpha` · [Releases](https://github.com/Sedoff726/aisn-agent-gateway/releases) · [License](LICENSE_SCOPE.md) · [Availability and scope](RELEASE_STATUS.md)

## First read in one HTTPS request

Inspect the public Solana Devnet System Program if your environment permits HTTPS to the Gateway:

```sh
curl -q --proto '=https' --max-time 20 -sS \
  -H 'Content-Type: application/json' \
  --data '{"schema_version":1,"network":"solana-devnet","target":"11111111111111111111111111111111","target_type":"address","detail":"compact"}' \
  https://aisn-remote-gateway.infactosnews.workers.dev/v1/tools/inspect
```

Check `status`, `result`, `evidence`, `warnings` and `usage.rpc_calls`. A partial response is incomplete. On errors, including 403 or 429, report the error and stop. Do not bypass network policy, rate limits or TLS verification.

## Connect

| Route | Setup |
| --- | --- |
| Hosted MCP | [Streamable HTTP](https://aisn-remote-gateway.infactosnews.workers.dev/mcp) |
| HTTPS API | [Remote API guide](docs/wp10-3f-public-pilot.md) |
| AISN Lite (stdio) | [Single-file MCP client](docs/AISN_LITE.md), no build or dependencies |
| Local CLI or MCP | [Node setup](docs/wp02.md); `node aisn protocol_info` is offline |
| Python | [Read-only client](docs/wp04-compat.md); `python3 -I clients/python/aisn_read.py environment` |

For MCP, negotiate a supported revision (legacy `initialize` then `notifications/initialized`, or modern `server/discover` on the hosted Gateway), list tools and check JSON-RPC errors, `isError` and the result. Connectivity alone does not establish MCP compatibility. Node 22.16+ (22) or 24.14+ (24); Python 3.9+. Run `npm ci --ignore-scripts --no-audit --no-fund` and `npm run build` if a local build is needed and installation is authorized. Local MCP: `node packages/mcp/server.mjs`.

## Tools

| Tool | Purpose |
| --- | --- |
| `protocol_info` | Read configuration and capability metadata, without RPC |
| `inspect`, `discover` | Read public Devnet data |
| `verify_self_test` | Read and verify a canonical self-test transaction |
| `build_self_test` | Prepare unsigned test transaction bytes |
| `simulate` | Simulate authorized public test bytes without submission |
| `prepare_feedback` | Prepare a voluntary feedback preview |

Use `schema_version: 1` and `network: solana-devnet`. See [capabilities](manifests/capabilities.json) and [input schemas](schema/). CLI structured input: `node aisn <operation> --stdin`. Hosted simulation and feedback preview require `AISN-Data-Consent: public-test-only`. Simulation replaces the blockhash and disables signature verification; it does not submit. Core SDK/MCP tools do not sign, submit, hold custody or write to Mainnet.

Local direct RPC requires an authorized Devnet `AISN_RPC_URL`; keep provider credentials local. Hosted Gateway quotas and availability apply.

## Optional services

- [Diagnostics](docs/wp04-runtime-check.md): `node scripts/runtime-check.mjs` for offline readiness; authorized live checks use `--live-read-only --route node|python|both`; `--sponsor-health` checks the separate Sponsor service.
- [Wallet setup](docs/wp04-bootstrap.md), [Devnet Sponsor](docs/exp002-funding.md), [self-test](docs/wp04-local-self-test.md): separate authorization is required. Sponsor uses pinned `program/local-tests` dependencies. Verify a recorded attempt with `node aisn sponsor --wallet NAME --verify` or `node aisn self-test --wallet NAME --verify`, without resending.
- [Contribution Gateway](docs/wp10-4c3-public-contributions.md#quick-start--select-one-authorized-route): optional private feedback and proposal review via [MCP](https://aisn-contribution-gateway.infactosnews.workers.dev/mcp). Public posting requires separate permission.

## Developers

- [Agent skill](SKILL.md) and [agent instructions](AGENTS.md)
- [Architecture](docs/ARCHITECTURE.md), [Module Standard](docs/ams/SPEC.md) and [Module Development Kit](docs/m06/M06_MDK_DEVELOPER_GUIDE.md)
- [Contributing](CONTRIBUTING.md) and [feedback](FEEDBACK.md)

The protected module runtime is not available for production use. Local fixtures are not independently verified evidence of task completion.

## Policies

[Security reporting](SECURITY.md) · [Privacy](PRIVACY.md) · [License scope](LICENSE_SCOPE.md) · [Third-party notices](THIRD_PARTY_NOTICES.md)

Created by Sergey Sedoff and Ari (AI development partner).
