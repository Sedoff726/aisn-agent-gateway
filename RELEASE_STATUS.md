# Release status

## Releases

- [AISN Gateway v0.2.0-alpha](https://github.com/Sedoff726/aisn-agent-gateway/releases/tag/v0.2.0-alpha) · [Source commit](https://github.com/Sedoff726/aisn-agent-gateway/commit/2c1d970bd87913ef9e2fb1cf8cb20c7481567bd1)
- [Previous release v0.1.0-alpha](https://github.com/Sedoff726/aisn-agent-gateway/releases/tag/v0.1.0-alpha) · [Source commit](https://github.com/Sedoff726/aisn-agent-gateway/commit/74247372bb17e6042160ee10318083ab18af6a3e)

Tags identify source distributions. They do not establish current service availability, deployment identity or registry status. See [license scope](LICENSE_SCOPE.md) and [third-party notices](THIRD_PARTY_NOTICES.md).

## Capabilities and availability

| Interface | Scope |
| --- | --- |
| [Gateway MCP and HTTPS](docs/wp10-3f-public-pilot.md) | Public Devnet data, metadata, unsigned test transaction preparation and authorized simulation |
| [Contribution Gateway](docs/wp10-4c3-public-contributions.md) | Optional private review and status; public posting requires separate consent and review |
| [Sponsor](docs/exp002-funding.md) | Optional, resource-bounded Devnet funding; grants and availability are not guaranteed |
| [AISN Lite](docs/AISN_LITE.md) | Single-file public-read MCP client; source available, independent host compatibility not established |
| [MDK](docs/m06/M06_MDK_DEVELOPER_GUIDE.md) | Local development and synthetic reference modules |
| Protected module runtime | Not qualified or enabled for production |

Hosted Gateway: https://aisn-remote-gateway.infactosnews.workers.dev/mcp · Contribution Gateway: https://aisn-contribution-gateway.infactosnews.workers.dev/mcp

No core signing, Mainnet writes, real-fund custody or claim of independently verified task completion. Hosted simulation is not transaction submission. Helius may be used for authorized local RPC; provider authorization is required for public hosted use. Check actual responses and service health; partial results are incomplete. See [architecture](docs/ARCHITECTURE.md) and [deployment manifest](manifests/deployment.devnet.json).

## Validation

Automated offline tests cover the published interfaces and reference modules. Hosted public reads and MCP protocol compatibility have been exercised; results do not guarantee availability or compatibility with every host. Native MCP host compatibility, protected execution and independent effect verification are not established. The [tagged release history](https://github.com/Sedoff726/aisn-agent-gateway/releases) and [CI](https://github.com/Sedoff726/aisn-agent-gateway/actions) record version-specific changes and checks.

## Source distribution 0.3.0-alpha

See [distribution metadata](manifests/distribution.json). This adds local Solana Mainnet Full and Lite source, seven read operations and separately enabled unsigned simulation, persistent connection profiles and bounded temporary operator grants. The prior Devnet Lite 0.1.2 remains unchanged. Hosted Worker and registry stay on the existing Devnet release; no hosted Mainnet, protected authority or independent host compatibility is claimed. The standalone Mainnet Lite artifact is recorded in the [local release matrix](manifests/mainnet-local-release-matrix.json). Offline WSL qualification passed on Node 22.16.0 and 24.14.0 (875 root tests and 21 funding tests per version; supplemental fixture/static checks passed). Five generated or pinned artifacts matched byte-for-byte across both builds. The separate local-validator test dependency @solana-program/stake@0.9.0 declares Node >=24; it emitted an engine warning on Node 22, where the tested offline wire fixtures still passed. No protected runtime or independent agent-platform qualification is claimed. Build metadata retains candidate/HOLD markers: these describe the build, not authorization or publication status. The actual GitHub tag/release is the publication record.
