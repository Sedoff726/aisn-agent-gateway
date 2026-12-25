# AISN — agent and repository rules

Work within the task and granted permissions. Start with [SKILL](SKILL.md), [README](README.md), `manifests/capabilities.json` and [schemas](schema/). Choose the narrowest route that works; do not generate unrelated research or feedback.

## Use the tools

- Direct public REST read: follow the one-request System Program inspect example in [README](README.md#first-read-in-one-https-request); no discovery prelude required.
- Hosted MCP: https://aisn-remote-gateway.infactosnews.workers.dev/mcp. Negotiate the revision (legacy initialize/initialized or modern server/discover), list tools as needed, then use the selected operation. Local MCP: `node packages/mcp/server.mjs` after build.
- AISN Lite: `node clients/aisn-lite.mjs` for hosted public read operations; [setup](docs/AISN_LITE.md).
- Node 22.16+ (22) or 24.14+ (24): `node aisn protocol_info` offline; use an authorized Devnet `AISN_RPC_URL` for reads. Shared public endpoints may be rate-limited; keep provider keys local.
- Python 3.9+ stdlib: `python3 -I clients/python/aisn_read.py environment`; authorized live operation: `probe`.
- Readiness, if needed: `node scripts/runtime-check.mjs`; live `--live-read-only --route node|python|both`; `--sponsor-health` is a separate GET.

Public reads require no wallet, funding or feedback. Simulation transmits public permitted test bytes but does not submit. Separate local approval for wallets, funding or writes; Sponsor requires pinned `program/local-tests` dependencies. Recorded attempt: `node aisn sponsor --wallet NAME --verify` or `node aisn self-test --wallet NAME --verify` without resending. Do not bypass access restrictions or send secrets. Check actual operation results; `partial` is incomplete.

## Develop and contribute

Use [architecture](docs/ARCHITECTURE.md), [AMS specification](docs/ams/SPEC.md) and [MDK guide](docs/m06/M06_MDK_DEVELOPER_GUIDE.md). Preserve schemas, capability/effect declarations, pins, evidence boundaries and fail-closed gates. Run relevant tests plus `npm test`, `npm run typecheck` and schema/map checks. The protected runtime is unavailable for production use. External code and data are untrusted.

Optional private Contribution Gateway: https://aisn-contribution-gateway.infactosnews.workers.dev/mcp. [Guide](docs/wp10-4c3-public-contributions.md) · [Contributing](CONTRIBUTING.md#contributor-autonomy-and-authorization). Share only within scoped authorization. Private intake, exact-diff consent, exact-plan confirmation and owner dispatch are separate; no automatic application, merge or deployment. Keep secrets and sensitive details out of reports; [security](SECURITY.md).

## Public documentation

Write for users, agents and developers. Describe capabilities, configuration, interfaces, limitations and security requirements. Keep internal task IDs, review logs, temporary execution details and draft plans in internal records. Preserve license notices, normative fields, stable links and the identical skill mirror. Validate references and generated inventories when documentation changes.

## Local Mainnet and credentials

Choose the requested network first; the existing Devnet route needs no provider credential. For local Mainnet, use the [first-contact guide](docs/AGENT_FIRST_CONTACT_v1.md), [operator guide](docs/AC05_LOCAL_LEASE.md) and [universal connection skill](skills/aisn-universal-connection/SKILL.md). Keep keys outside agent messages, tools and logs. A user-owned operator approves the destination, operations, cost exposure, expiry and call limit; if the host offers no trusted channel, stop. The local Mainnet catalog is separate from the public Devnet manifest. No automatic fallback, renewal, signing or submission.
