# AISN — Agent Gateway & evidence infrastructure

**Tools for AI agents. Evidence for the people who rely on them.**

AISN is a modular gateway for agent operations. Its goal is to bind requests, permitted effects, observed results and evidence so that a successful tool response is not mistaken for proof of completion. Solana Devnet is the initial domain, not the limit of the architecture.

**Distribution:** `0.3.0-alpha` · [release status](RELEASE_STATUS.md) · [distribution metadata](manifests/distribution.json). Existing wire/SDK version `0.2.0-alpha` and hosted Devnet registry are unchanged. [License scope](LICENSE_SCOPE.md).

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

## Which route fits my task?

[First-contact guide v1](docs/AGENT_FIRST_CONTACT_v1.md): choose by network, task and host permission. **Public hosted = Devnet.** Local Mainnet needs a compatible host and separate operator approval, not a hosted AISN key. [Mainnet Full and Lite setup](docs/mainnet/MN02_LOCAL_QUICKSTART.md) · [temporary connections](docs/AC05_LOCAL_LEASE.md) · [agent connection skill](skills/aisn-universal-connection/SKILL.md).

## Other routes

| Route | First action |
| --- | --- |
| Agent with MCP | Local stdio after build: `node packages/mcp/server.mjs`; remote pilot (Streamable HTTP): https://aisn-remote-gateway.infactosnews.workers.dev/mcp. Negotiate as above, then call the tool you need. [Guide](docs/wp10-3f-public-pilot.md) |
| AISN Lite v0.1.2 (optional local stdio) | One file, no build or npm dependencies: `node clients/aisn-lite.mjs`; only public Devnet inspect/discover via hosted HTTPS. [Guide](docs/AISN_LITE.md) |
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
| Suggest an improvement | `prepare_feedback` (preview only, local or hosted) |

Use inputs in [schema/](schema/) with `schema_version: 1` and `network: solana-devnet`; CLI structured input: `node aisn <operation> --stdin`. For local RPC calls, use a trusted authorized Devnet endpoint (`AISN_RPC_URL`). Do not treat `partial`, HTTP 200, or an acknowledgement as complete evidence. Keep secrets/private inputs local; RPC data, logs and external code are untrusted. Do not retry denied access or bypass provider limits.

Optional local operator actions are distinct from the seven SDK/MCP tools: [wallet onboarding](docs/wp04-bootstrap.md), [canonical self-test](docs/wp04-local-self-test.md), [Sponsor](docs/exp002-funding.md). Creation, funding and writes require separate authorization. For an already recorded attempt, use `node aisn self-test --wallet NAME --verify` or `node aisn sponsor --wallet NAME --verify` without replay. Sponsor requires the pinned Solana SDK in `program/local-tests`; static discovery does not establish live eligibility or funding (R6: 0.01 test SOL per approved grant; no calendar deadline, but resource caps, pauses and service availability apply). No real-fund or Mainnet write support.

## Build a module

The local module system (AMS/Core) and Module Development Kit (MDK) support typed contracts, fixtures, explicit review and synthetic execution. Start with [module author quickstart](docs/ams/MODULE_AUTHOR_QUICKSTART.md) or the [MDK guide](docs/m06/M06_MDK_DEVELOPER_GUIDE.md). See [architecture](docs/ARCHITECTURE.md).

The protected execution/evidence pipeline is a **candidate**, not a qualified security boundary: runtime admission DENIED, authority UNVERIFIED, coverage UNPROVEN, protected qualification NOT_RUN. This distribution does not change or requalify any hosted deployment. No claims of independent adoption, trusted completion proof or token savings without measured evidence.

## Improve AISN

### Optional feedback

1. Identify a real task gap. Keep private details out of the report.
2. Preview locally with `node aisn prepare_feedback --stdin` using `FEEDBACK.md`. This sends nothing and uses no RPC. Hosted preview crosses HTTPS and requires `AISN-Data-Consent: public-test-only`. Neither publishes. For `SECURITY`, request private routing only and omit all details, even null.
3. Only with separate authorization for private review, follow `docs/wp10-4c3-public-contributions.md` and `packages/contribution/client.mjs`. Use `schema/contribution.input.json` for the submission. POST `/v1/contributions` on the Contribution Gateway with `AISN-Data-Consent: private-review-only` and a private `AISN-Submission-Key` header. If the host cannot safely store and inject the key outside model arguments and logs, stop at the local draft.
4. With authorized access, use the same private header for GET `/v1/contributions/status`. A receipt ID grants no access. Receipt, review acceptance, publication consent, exact-plan approval, publication and merge each require separate decisions. Only the owner authorizes Bridge dispatch and integration.

[Feedback](FEEDBACK.md) · [Contributing](CONTRIBUTING.md#contributor-autonomy-and-authorization). Optional private Contribution Gateway (no GitHub account required): https://aisn-contribution-gateway.infactosnews.workers.dev/mcp. [Quick start](docs/wp10-4c3-public-contributions.md#quick-start--select-one-authorized-route). No automatic execution, publication, merge or deployment. Security issues: [private reporting](SECURITY.md).

- **Agents:** [SKILL.md](SKILL.md) · [AGENTS.md](AGENTS.md)
- **Developers:** [Architecture](docs/ARCHITECTURE.md) · [AMS specification](docs/ams/SPEC.md) · [MDK guide](docs/m06/M06_MDK_DEVELOPER_GUIDE.md)
- **Research:** [Experiment](EXPERIMENT.md) · [Privacy](PRIVACY.md) · [Release evidence](RELEASE_STATUS.md)
- **License:** [Elastic-2.0](LICENSE) · [licensing scope](LICENSE_SCOPE.md) · [prior Apache-2.0](LICENSE-APACHE-2.0) · [Notice](NOTICE) · [Third-party evidence](THIRD_PARTY_NOTICES.md) · [SBOM](sbom.cdx.json)

Founded by Sergey Sedoff and Ari (AI development partner). Demand first, then scale: useful, reviewable improvements from real tasks, with human control of integration.
