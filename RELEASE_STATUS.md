# AISN — release and evidence status

**Current source:** `0.2.0-alpha`, source-only, proposed Elastic-2.0 distribution with prior Apache-2.0 grants preserved ([scope](LICENSE_SCOPE.md)); rights review remains a publication gate. Next/R21 is an unpublished candidate; the source version and legacy WP06 phase are not deployment or release proof. Discovery `publication_status: not_checked` is offline metadata. The published [v0.1.0-alpha](https://github.com/Sedoff726/aisn-agent-gateway/releases/tag/v0.1.0-alpha) prerelease (2026-11-30 UTC) points to `74247372bb17e6042160ee10318083ab18af6a3e`. [Publication record](https://github.com/Sedoff726/aisn-agent-gateway/releases).

The product source version identifies this candidate only. Protocol/schema versions, deployed Solana program and treasury versions, and the separate Contribution Gateway service version are unchanged. Registry publication and hosted deployment are not attested.

## Evidence ledger

| Scope | Recorded result | Limit |
| --- | --- | --- |
| R21 / RP02 owner WSL | Regression and unsigned offline draft checks passed; RP02 exact document archive accepted | No root/protected qualification or live execution |
| RP05 / RP06 owner WSL | Owner-reported regression and unsigned combined draft PASS; exact source export verified before CI preparation | Not independent attestation; protected qualification NOT_RUN |
| RP07 / RP08 owner WSL | Owner-reported local CI and reconciliation checks PASS; RP08 exact source export verified | No final GitHub CI, protected qualification or new deployment |
| Devnet program | Historical finalized SDK 6.0.0 upgrade, reproducible SBF builds and on-chain ELF comparison, internal canonical self-test | Not new deployment or independent agent use; details in [deployment manifest](manifests/deployment.devnet.json) |
| Remote Gateway | Controlled 2026-12-05 transport, seven-tool discovery and zero-RPC protocol_info accepted | Historical transport acceptance, not current RPC health; check live operation results and provider limits. Historical RPC observation is recorded in the public pilot guide. |
| Sponsor | Historical controlled finalized funding and canonical self-test | Static live state unknown; R6 pinned policy v2 has no calendar deadline; resource caps, pauses and service availability apply; no promise of new grants; [funding manifest](manifests/funding.exp002.devnet.json) |
| Contribution Gateway / Bridge | Controlled 2026-12-05 private intake/status, consent, idempotency, operator quarantine and two-Worker checks | Publication disabled during acceptance; no verified live draft creation, external adoption or current availability claim |

Remote MCP https://aisn-remote-gateway.infactosnews.workers.dev/mcp · separate Contribution MCP https://aisn-contribution-gateway.infactosnews.workers.dev/mcp. Details: [public pilot](docs/wp10-3f-public-pilot.md) · [contribution guide](docs/wp10-4c3-public-contributions.md) · [quarantine guide](docs/wp10-4e4c3b-contribution-quarantine.md). Pilot records are historical, not present service health.

The release candidate reconciles the public main snapshot at `0c4967be9d100704f688b159089906f09ca9c311` (R6 funded Devnet policy and hosted operational telemetry). This is source reconciliation, not a new deployment or current service attestation.

## Protected module pipeline — NOT qualified

R21 and RP02 passed ordinary acceptance; evidence, admission, observation, faults, resource and isolation paths remain candidates. `authority=UNVERIFIED`, `coverage=UNPROVEN`, `runtime_admission=DENIED`, `protected_qualification=NOT_RUN`, `live_execution=NOT_RUN`, `verdict=UNKNOWN`. Dedicated delegated parent, approved/pinned references, independent review, protected evidence custody, real integrated isolation/resource/I/O and live provider tests remain outstanding. Locked pending review; do not bypass. No Mainnet writes, real funds, custody or authority claims. [Architecture](docs/ARCHITECTURE.md).

## Release gates

Source-only: three open upstream license-evidence issues and a separate metadata-only remote toolchain inventory (133 records) in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md); no third-party archives or compiled dependencies bundled. SBOM is a lockfile inventory, not a complete dependency graph. Prior CI and controlled tests do not attest a particular agent host. `server.json` is a candidate registry record, not registration/endorsement. Candidate CI now includes extended T3.3/T4 and Python checks (offline/fixture/static only); final GitHub CI on this candidate is NOT_RUN. Before publication verify exact release source, final CI, confirmed rights scope and required notices, effective repository protection, private vulnerability reporting and registry metadata. No deployment, publication or license change follows from documentation cleanup.
