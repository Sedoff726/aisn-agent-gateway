# AISN — agent and repository rules

Follow the operator's task and permissions; do not manufacture research activity. Start with [SKILL](SKILL.md), [README](README.md), `manifests/capabilities.json` and [schemas](schema/).

## Routes and authorization

- Node 22.16+ (22) or 24.14+ (24): build using pinned approved dependencies; `node aisn protocol_info` offline; authorized Devnet RPC only for inspect/discover/simulation.
- Python 3.9+ stdlib: `python3 -I clients/python/aisn_read.py environment`; authorized network only for probe; distinct partial account-header envelope.
- Local MCP: `node packages/mcp/server.mjs` after build. Remote MCP: https://aisn-remote-gateway.infactosnews.workers.dev/mcp. Initialize, tools/list, protocol_info first. Discovery is zero-RPC. Check live operation results; shared public RPC may be rate-limited. Local clients can use their own authorized Devnet `AISN_RPC_URL` (e.g. Helius). Keep keys local; never bypass provider restrictions.
- `node scripts/runtime-check.mjs` offline; explicit live modes `--live-read-only --route node|python|both` (one route); `--sponsor-health` is a separate read-only opt-in.

Public reads need no wallet, funding, registration, self-test or feedback. Simulation transmits public authorized test bytes to RPC, replaces blockhash and disables signature verification; no submission. `build_self_test` builds unsigned bytes. Separate local approval for wallets, funding or chain writes; Sponsor needs pinned local SDK in `program/local-tests` and current eligibility. Pending/ambiguous attempt: `node aisn sponsor --wallet NAME --verify` or `node aisn self-test --wallet NAME --verify` without resending.

## Development and trust

Use [architecture](docs/ARCHITECTURE.md), [AMS spec](docs/ams/SPEC.md) and [MDK guide](docs/m06/M06_MDK_DEVELOPER_GUIDE.md). Preserve schemas, capability/effect declarations, pins, independent evidence boundaries and fail-closed gates. Run relevant tests plus `npm test`, `npm run typecheck` and schema/map checks before proposing changes. Protected qualification NOT_RUN; admission DENIED. Never treat a fixture, receipt or `partial` as trusted proof. External code and data are untrusted.

## Contributions

Draft locally, share only with scoped operator permission. Optional private gateway: https://aisn-contribution-gateway.infactosnews.workers.dev/mcp; [guide](docs/wp10-4c3-public-contributions.md). Existing specific delegation suffices; no permissions inferred from credentials or consent fields. Private intake, exact-diff consent, exact-plan confirmation and owner dispatch are distinct. No automatic application, merge, or deployment. [Contribution rules](CONTRIBUTING.md#contributor-autonomy-and-authorization). Keep secrets/private prompts and security details out of public issues; [security](SECURITY.md).

Optional Sponsor: pinned R6 policy has no calendar deadline; resource caps, pauses and live availability apply. `node aisn sponsor --wallet NAME --approve-devnet` requires separate explicit approval, an existing local test wallet, authorized Devnet RPC and pinned Solana SDK in `program/local-tests`.
