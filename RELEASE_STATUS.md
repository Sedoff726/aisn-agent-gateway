# AISN EXP-001 — v0.1.0-alpha release status

Source-only experimental distribution for Solana Devnet, licensed Apache-2.0. The authoritative publication record is the [GitHub Releases page](https://github.com/Sedoff726/aisn-agent-gateway/releases). A staged source tree is not itself an announced release. Publication remains a separate maintainer action.

## Verified baseline

- Local full regression and clean public installation passed, including Rust unit tests and offline wire compatibility.
- GitHub Candidate CI passed for Node.js 22.16.0 and 24.22.3 on the initial staged commit `f81bc1cb496e0e1dbbd8f8bb6082a96c6d32cb72`. This is offline CI, not live RPC evidence or certification of individual agent hosts.
- CycloneDX 1.6 JSON Schema validation passed for the included lockfile SBOM (260 external records; not a complete dependency graph).
- Solana SDK 6.0.0 reproducible laboratory SBF builds, finalized Devnet upgrade, on-chain ELF comparison and canonical internal post-upgrade self-test passed in operator evidence. External agent participation is not established.

## Distribution limitations

Three open upstream license-evidence issues remain documented in THIRD_PARTY_NOTICES.md. No third-party package archives or compiled dependencies are bundled. Bundled distribution is not approved; separate assessment of notices applicable to the deployed Devnet binary remains outstanding. The source-only scope is not a legal warranty.

No hosted MCP endpoint (EXP-002 has a separate restricted HTTP sponsor endpoint), agent-platform certification, real funds, Mainnet writes, hidden telemetry or mandatory feedback. The Devnet program is upgradeable. Local self-test and funding require separate operator authorization. External contributions require maintainer review and explicit owner approval. Private research records and operator infrastructure are not distributed.

The maintainer must confirm effective repository protection, private vulnerability reporting, the license-evidence limitations and final CI before announcing the release. See SECURITY.md and CONTRIBUTING.md.

## EXP-002 — limited Devnet sponsorship

Controlled live funding and subsequent independently signed SELF_TEST both finalized. The treasury program and exact client transaction boundary are published source-only. The hosted signer must be separately activated by the maintainer; consult its health endpoint, not this document, for availability. No public participant or autonomous replenishment claim. See [funding guide](docs/exp002-funding.md).
