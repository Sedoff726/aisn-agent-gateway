# AISN source and release status

AISN is a source-only experimental distribution for Solana Devnet under Apache-2.0. The `0.1.0-alpha` package and SDK fields identify the source version. In discovery metadata, `public-release-candidate` classifies the source tree and `publication_status: not_checked` indicates an offline descriptor. The legacy `WP06` phase is historical implementation metadata. [Publication record](https://github.com/Sedoff726/aisn-agent-gateway/releases)

The recorded [EXP-001 `v0.1.0-alpha` prerelease](https://github.com/Sedoff726/aisn-agent-gateway/releases/tag/v0.1.0-alpha) was published on 30 November 2026 UTC. The tag points to `74247372bb17e6042160ee10318083ab18af6a3e`. Later source includes the WP10.1D merge at `78ae6341fe937774c70beb94c56d5d19972ac6f3`. The later accepted WP10.4E.4C.6 source is commit `33fe409857887931202b47d19aaa76ac078a25d0` (PR #17). Compare the checked-out SHA with the publication record when selecting a release; documentation updates do not create a new release. [WP10.1D review](https://github.com/Sedoff726/aisn-agent-gateway/pull/4)

The [capability manifest](manifests/capabilities.json) is the source for discovery metadata. Run `node scripts/generate-discovery.mjs` when editing the discovery fields. The SDK projection uses the pinned funding manifest for grant size and admission cutoff sentinel. Offline regression tests check version, tool and metadata parity.

## Verified baseline

- Local full regression and clean public installation passed, including Rust unit tests and offline wire compatibility.
- GitHub Candidate CI passed for Node.js 22.16.0 and 24.22.3 on the initial staged commit `f81bc1cb496e0e1dbbd8f8bb6082a96c6d32cb72`. This is offline CI, not live RPC evidence or certification of individual agent hosts.
- CycloneDX 1.6 JSON Schema validation passed for the included lockfile SBOM (260 external records; not a complete dependency graph).
- Solana SDK 6.0.0 reproducible laboratory SBF builds, finalized Devnet upgrade, on-chain ELF comparison and canonical internal post-upgrade self-test passed in operator evidence. External agent participation is not established.

## Distribution limitations

Three open upstream license-evidence issues remain documented in THIRD_PARTY_NOTICES.md. No third-party package archives or compiled dependencies are bundled. Bundled distribution is not approved; separate assessment of notices applicable to the deployed Devnet binary remains outstanding. The source-only scope is not a legal warranty.

No agent-platform certification, real funds, Mainnet writes, hidden telemetry or mandatory feedback. The public experimental Remote MCP and REST are separate from the restricted HTTP Sponsor endpoint. The Devnet program is upgradeable. Local self-test and funding require separate operator authorization. External contributions require maintainer review and explicit owner approval. Private research records and operator infrastructure are not distributed.

The maintainer must confirm effective repository protection, private vulnerability reporting, the license-evidence limitations and final CI before announcing the release. See SECURITY.md and CONTRIBUTING.md.

## EXP-002 — limited Devnet sponsorship

Controlled live funding and a subsequent independently signed SELF_TEST both finalized. The treasury program and exact client transaction boundary are available as source. Static discovery reports Sponsor availability as `unknown`. An authorized health check reports the service state independently of the manifest cutoff sentinel. Verify recorded requests against finalized evidence. These controlled results count as internal evidence. R5 permanent-budget migration and a controlled grant were verified on Devnet. R6 upgrades the same program, preserves receipts and issuance history, changes the policy to 0.01 test SOL per grant and 1 test SOL per UTC day, and supports authorized atomic funded cap extensions. R6 deployment, funding-policy migration and same-journal Worker migration were verified while paused; this is not evidence of a new R6 grant or public launch. [Funding guide](docs/exp002-funding.md)

## WP10.3F — hosted public pilot

Remote MCP: https://aisn-remote-gateway.infactosnews.workers.dev/mcp. HTTPS base: https://aisn-remote-gateway.infactosnews.workers.dev. Controlled operator and Work checks confirmed transport, seven-tool discovery and zero-RPC protocol_info on 2026-12-05 UTC; the operator observed HTTP 403 from public Devnet at getGenesisHash. No successful hosted RPC attestation, organic agent participation, or new release is established. See [public pilot guide](docs/wp10-3f-public-pilot.md).


## WP10.4C.3 — hosted private contribution pilot

On 2026-12-05 UTC, controlled hosted acceptance verified both MCP protocol eras on https://aisn-contribution-gateway.infactosnews.workers.dev/mcp, private capability-bound status, denial without consent, preservation of an earlier REST receipt, new synthetic patch intake, REST/MCP idempotency and operator-controlled rejection. Both control records are excluded from organic participation; no source patch was applied or published. These are recorded test observations, not current availability or independent participation. See [contribution guide](docs/wp10-4c3-public-contributions.md).

## WP10.4E.4C.3 — Contribution Bridge preparation and quarantine

Controlled hosted consent/dispatch preparation acceptance on 2026-12-05 UTC
completed with GitHub publication disabled (Worker 1e4b1f28-2ebd-4531-83e2-279dc497dcfc).
The scoped GitHub App write-token doctor succeeded and revoked the temporary
token without repository writes. Maintainer quarantine probes #13 and #14
were closed unmerged; normal CI passed, reserved branches failed before
checkout, and all three required checks remained pending on a skip-CI commit.
This is infrastructure acceptance, not independent participation or a live
GitHub publication. The operator-only publication route remains independently
switchable and real draft creation is not established. No release or core
Remote Gateway change is implied. See the [contribution guide](docs/wp10-4c3-public-contributions.md)
and [quarantine guide](docs/wp10-4e4c3b-contribution-quarantine.md).

## WP10.4E.4C.6 — accepted two-Worker polish

Operator-reported controlled acceptance on 2026-12-05 UTC passed 14 hosted
HTTP checks for the accepted source revision
[`33fe409857887931202b47d19aaa76ac078a25d0`](https://github.com/Sedoff726/aisn-agent-gateway/tree/33fe409857887931202b47d19aaa76ac078a25d0)
([PR #17](https://github.com/Sedoff726/aisn-agent-gateway/pull/17)).
Remote Worker version `db1a5ba7-5821-42ee-9a3c-137d3932e1bc`;
Contribution Worker version `e342bf48-b52e-4ac8-919d-4bfc5fce10fa`.
Discovery, legacy compatibility and the opt-in contribution status hints were
checked; scoped operator summary checks are not public endpoints.
The checks did not establish successful hosted Devnet RPC, a new grant,
an independently initiated contribution, or live external draft publication.
The historical check is not a guarantee of current service availability.

WP10.4G documentation and registry metadata do not change those deployed
Workers, the SDK version, the funding policy or the release tag. The local
`server.json` is a candidate registry record for the core Remote MCP only;
it is not evidence of registration, endorsement or a new release.
A maintainer must confirm current namespace, version uniqueness, endpoint
availability and registry validation before a separately authorized publication.
