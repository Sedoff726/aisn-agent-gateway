# AISN — release record and evidence

## Current source release

- [`v0.2.0-alpha`](https://github.com/Sedoff726/aisn-agent-gateway/releases/tag/v0.2.0-alpha) is the source alpha tag, pointing to `2c1d970bd87913ef9e2fb1cf8cb20c7481567bd1` (RP09; Git tree `2aed51a8a755e8ba5e34811b6667820cbd95d5d5`). The earlier [v0.1.0-alpha](https://github.com/Sedoff726/aisn-agent-gateway/releases/tag/v0.1.0-alpha) tag points to `74247372bb17e6042160ee10318083ab18af6a3e`.
- Source distribution only. [License scope](LICENSE_SCOPE.md) and [third-party notices](THIRD_PARTY_NOTICES.md) apply; maintainer rights confirmation is recorded, not independent legal clearance. The source tag does not establish a registry publication, a new hosted deployment or current service availability.
- [PR #22](https://github.com/Sedoff726/aisn-agent-gateway/pull/22) merged after successful Candidate CI (Node 22/24) and Contribution Quarantine. [Main CI](https://github.com/Sedoff726/aisn-agent-gateway/actions/runs/49117381052) passed. Local acceptance results were reported by the owner; they are not independent attestation.

## Operational scope

- Gateway MCP: https://aisn-remote-gateway.infactosnews.workers.dev/mcp · Contribution MCP: https://aisn-contribution-gateway.infactosnews.workers.dev/mcp. Use the actual tool response and service health to assess a current request; source metadata is not live monitoring.
- Public read/simulation tools and separate opt-in Devnet funding are distinct from the **protected module runtime**, which remains locked: `authority=UNVERIFIED`, `coverage=UNPROVEN`, `runtime_admission=DENIED`, `protected_qualification=NOT_RUN`, `live_execution=NOT_RUN`, `verdict=UNKNOWN`. Dedicated delegation, approved runtime references, protected evidence custody, real integrated isolation/resource/I/O enforcement and independent qualification are outstanding. Do not bypass these gates.
- Helius is an option for an authorized local RPC connection; it is not approved for the public hosted AISN Gateway without explicit provider authorization.
- No Mainnet writes, real funds or custody. No claim of independently verified completion, adoption or token savings without measured evidence. [Architecture](docs/ARCHITECTURE.md).

## Hosted Core update — AC03 / AC04 (2026-12-16 UTC)

- Owner deployment/readback: Core Worker version `525265a4-31d4-4a8e-8b69-47c95cdfddc4`, deployment `760f3b62-ccf9-4982-92c2-9a92de811fec`, bundle SHA-256 `5f5b5122d76bf2760936abc8d78d8b15f914a411d2e26aefb6b6caf13fbf9b2f`. At acceptance, eight live checks passed; Ankr inspect reported four RPC calls, partial with IDL_UNAVAILABLE and NON_ATOMIC_SLOTS. Not a current uptime guarantee or independent upstream attestation.
- Independent Dot AC04: one HTTPS request to inspect the System Program, two reported RPC calls; legacy and modern MCP wire checks, projected feedback schema, invalid fee payer with zero reported RPC, inspect/discover and unsigned build verified. GO_WITH_LIMITATIONS. Native host import and external Count API not run. Simulation returned failed execution; historical self-test signature not found. Token savings, signing, submission and Mainnet support not established.
- Additional Dot T5A: five live REST feedback-preview cases passed (ordinary, SECURITY, forbidden null detail, missing actual, missing consent). No private intake, publication, merge or Contribution Worker deployment. No protected qualification, independent cross-provider attestation or actual production rollback.
- This records a dated hosted observation, not a new source tag or release. Protected admission remains denied.

## Historical evidence (not a current service status)

| Scope | Recorded result and limitation |
| --- | --- |
| R21 / RP02–RP09 | Owner-reported regression, archive, source-export, unsigned offline draft and local CI PASS. Protected qualification not run. |
| Devnet program | Historical finalized SDK 6.0.0 upgrade, reproducible SBF build/on-chain ELF comparison, internal canonical self-test; see [deployment manifest](manifests/deployment.devnet.json). |
| Remote Gateway | Historical transport/discovery and zero-RPC protocol_info checks passed; the pilot did not establish hosted RPC availability. Detailed dated observations are preserved in the original [tagged release record](https://github.com/Sedoff726/aisn-agent-gateway/blob/v0.2.0-alpha/RELEASE_STATUS.md). |
| Sponsor | Historical finalized controlled grant and canonical self-test; R6 resource-bounded policy is recorded in [funding manifest](manifests/funding.exp002.devnet.json). |
| Contribution Gateway | Historical controlled Modern/Legacy MCP, private intake/status, cross-transport retry, consent, operator quarantine/review and two-Worker checks passed. Test records were not applied or published; publication disabled during acceptance. No verified live draft creation or organic adoption claim. |

Evidence and original documents are retained in the tagged tree. The release reconciles the older public main at `0c4967be9d100704f688b159089906f09ca9c311` (R6 policy and operational telemetry). The three open upstream license-evidence issues and metadata-only remote toolchain inventory (133 records) are documented in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md); SBOM is a lockfile inventory. Review applicable notices and rights for each new distribution; no bundled third-party binaries or package archives.
