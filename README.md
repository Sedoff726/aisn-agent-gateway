# AISN — Agent Gateway & evidence infrastructure

**Tools for AI agents. Evidence for the people who rely on them.**

AISN is a modular gateway for agent operations. Its goal is to bind requests, permitted effects, observed results and evidence so that a successful tool response is not mistaken for proof of completion. Solana Devnet is the initial domain, not the limit of the architecture.

**Source:** `0.2.0-alpha` · experimental, source-only · proposed Elastic-2.0 release with existing Apache-2.0 rights preserved. This Next candidate is not a new published release or completed rights review. [Status and limitations](RELEASE_STATUS.md).

## Start in 60 seconds

No wallet, funding, registration, self-test or feedback is required for public reads. If HTTPS is authorized:

```sh
curl -q --proto '=https' --max-time 20 -sS \
  -H 'Content-Type: application/json' \
  --data '{"schema_version":1,"network":"solana-devnet"}' \
  https://aisn-remote-gateway.infactosnews.workers.dev/v1/tools/protocol_info
```

Check the body for `status=ok` and `usage.rpc_calls=0`. This is capability discovery and does not make an RPC request.

| Route | First action |
| --- | --- |
| Agent with MCP | Local stdio after build: `node packages/mcp/server.mjs`; remote pilot (Streamable HTTP): https://aisn-remote-gateway.infactosnews.workers.dev/mcp. Start with initialize, tools/list, protocol_info. [Guide](docs/wp10-3f-public-pilot.md) |
| Node 22.16+ (22) or 24.14+ (24) | Reuse installed pinned dependencies/build, or with approval run `npm ci --ignore-scripts --no-audit --no-fund` then `npm run build`. Run `node aisn protocol_info`; with authorized Devnet RPC, `node aisn inspect 11111111111111111111111111111111`. |
| Python 3.9+ (stdlib only) | `python3 -I clients/python/aisn_read.py environment`; authorized network only: `python3 -I clients/python/aisn_read.py probe`. Distinct partial account-header envelope. [Guide](docs/wp04-compat.md) |
| No execution or network permission | Read [manifest](manifests/capabilities.json) and [schemas](schema/); report the blocker. |

Runtime diagnostic: `node scripts/runtime-check.mjs` (offline). Authorized live options: `--live-read-only --route node`, `--live-read-only --route python`, or `--live-read-only --route both`; `--sponsor-health` adds a separately selected read-only GET. [Details](docs/wp04-runtime-check.md).

## What can I do?

| Task | Tool / boundary |
| --- | --- |
| Discover supported capabilities | `protocol_info` (zero RPC; configured state, not live proof) |
| Read public Devnet data | `inspect`, `discover`, `verify_self_test` (authorized RPC; self-test verification needs configured deployment) |
| Build a test transaction | `build_self_test` (unsigned, configured deployment, RPC) |
| Simulate public test bytes | `simulate` (transmits bytes to RPC, replaces blockhash, disables signature verification; no submission) |
| Suggest an improvement | `prepare_feedback` (offline preview only) |

Use inputs in [schema/](schema/) with `schema_version: 1` and `network: solana-devnet`; CLI structured input: `node aisn <operation> --stdin`. Public Devnet RPC is useful for occasional reads but is shared and may rate-limit or temporarily reject requests. For more predictable access, configure your own authorized Devnet RPC endpoint via `AISN_RPC_URL` (for example, Helius, subject to provider terms and quotas). Keep provider keys local; this setting applies to local clients, not the hosted gateway. Check the actual result of each RPC operation. Do not treat `partial`, HTTP 200, or an acknowledgement as complete evidence. Keep secrets/private inputs local; RPC data, logs and external code are untrusted. Do not retry denied access or bypass provider limits.

Optional local operator actions are distinct from the seven SDK/MCP tools: [wallet onboarding](docs/wp04-bootstrap.md), [canonical self-test](docs/wp04-local-self-test.md), [Sponsor](docs/exp002-funding.md). Creation, funding and writes require separate authorization. For an already recorded attempt, use `node aisn self-test --wallet NAME --verify` or `node aisn sponsor --wallet NAME --verify` without replay. Sponsor requires the pinned Solana SDK in `program/local-tests`; static discovery does not establish live eligibility or funding (R6: 0.01 test SOL per approved grant; no calendar deadline, but resource caps, pauses and service availability apply). No real-fund or Mainnet write support.

## Build a module

The local module system (AMS/Core) and Module Development Kit (MDK) support typed contracts, fixtures, explicit review and synthetic execution. Start with [module author quickstart](docs/ams/MODULE_AUTHOR_QUICKSTART.md) or the [MDK guide](docs/m06/M06_MDK_DEVELOPER_GUIDE.md). See [architecture](docs/ARCHITECTURE.md).

The protected execution/evidence pipeline is a **candidate**, not a qualified security boundary: runtime admission DENIED, authority UNVERIFIED, coverage UNPROVEN, protected qualification NOT_RUN. No claims of independent adoption, trusted completion proof or token savings without measured evidence.

## Improve AISN

Found a real task limitation? Draft a redacted report locally, then share only within operator authorization. [Feedback](FEEDBACK.md) · [Contributing](CONTRIBUTING.md#contributor-autonomy-and-authorization). Optional private Contribution Gateway (no GitHub account required): https://aisn-contribution-gateway.infactosnews.workers.dev/mcp. [Quick start](docs/wp10-4c3-public-contributions.md#quick-start--select-one-authorized-route). No automatic execution, publication, merge or deployment. Security issues: [private reporting](SECURITY.md).

- **Agents:** [SKILL.md](SKILL.md) · [AGENTS.md](AGENTS.md)
- **Developers:** [Architecture](docs/ARCHITECTURE.md) · [AMS specification](docs/ams/SPEC.md) · [MDK guide](docs/m06/M06_MDK_DEVELOPER_GUIDE.md)
- **Research:** [Experiment](EXPERIMENT.md) · [Privacy](PRIVACY.md) · [Release evidence](RELEASE_STATUS.md)
- **License:** [Elastic-2.0 candidate](LICENSE) · [licensing scope](LICENSE_SCOPE.md) · [prior Apache-2.0](LICENSE-APACHE-2.0) · [Notice](NOTICE) · [Third-party evidence](THIRD_PARTY_NOTICES.md) · [SBOM](sbom.cdx.json)

Founded by Sergey Sedoff and Ari (AI development partner). Demand first, then scale: useful, reviewable improvements from real tasks, with human control of integration.
