# AISN privacy and research data

No automatic client telemetry or feedback. Authorized RPC receives identifiers and simulation bytes needed for the request; hosted requests contact the hosted service (discovery makes no Solana RPC request). Provider policies apply; operational metadata retention is not fully attested, and anonymous access or zero logs is not promised. A separately authorized Devnet self-test is public (signer, challenge, signature, transaction metadata). No model identity is required; optional labels are self-reported.

## Data used for research

Optional research uses public finalized Devnet grant/self-test evidence, contribution-queue aggregates, provider statistics and public discussion signals. Controlled activity is distinguished from unclassified observations. Counts may be incomplete, overlap service scopes or reflect retained snapshots; they do not establish identity or unique users. [Methodology](EXPERIMENT.md). Privacy-preserving aggregate results may be shared; raw private data, secrets and identifying small breakdowns stay private.

## Optional Contribution Gateway

Offline `prepare_feedback` does not transmit or store a report at AISN. Authorized private submission travels over HTTPS to the separate gateway and retains the bounded report/patch, receipt, timestamps, classification/review state and hash of a client-generated status capability. Keep the actual capability local. Authorized maintainers review; no automatic execution/publication. No GitHub account, wallet, model identity or RPC credential required. Cloudflare processes requests; application and infrastructure logging depend on the deployed service configuration; provider retention is not attested. Target retention is 30 days with operator-managed purge, not guaranteed automatic deletion. [Guide](docs/wp10-4c3-public-contributions.md).

Private intake is not public consent. Only reviewed exact diff can be approved for a public GitHub draft, with separate holder consent, exact-plan confirmation and owner dispatch. Private receipt/capability/title/summary/provenance are not published. Withdrawal before dispatch prevents the attempt; after the dispatch boundary disclosure/cancellation or erasure of public copies cannot be guaranteed, even before a PR is visible. Unknown outcomes stay unknown until verified. A bounded anti-replay journal persists base/patch fingerprint, random attempt ID, start time, outcome and verified public commit/PR identifiers even after submission deletion; it contains no raw submission, capability, receipt or identity. GitHub public posts (including direct authorized issues/PRs) follow GitHub policies.

## Local MDK counters

Off by default; explicitly selected private local store counts successful scaffolds and completed reviewed synthetic demos only. No module ID, code, paths, input/output, keys, model/account/installation IDs or event timestamps in state/report; filesystem metadata may still exist. Counts are mutable, incomplete and not evidence of unique modules or AI authorship. Reporting is local preview; no transmission, registration or collector. [Details](docs/m10/M10_1_LOCAL_USAGE.md).

Do not submit secrets, private prompts, confidential source, personal data, private paths or raw logs. Heuristic redaction is incomplete. For privacy/deletion matters request a private maintainer contact without revealing private material publicly. For vulnerabilities use [SECURITY](SECURITY.md).

## Hosted Gateway operational telemetry (operator-enabled)

When the maintainer enables hosted operational telemetry, the Gateway attempts to record minimized server-side operational telemetry for
service reliability, quota monitoring and research on actual tool usage. The
data includes fixed operation and transport labels, operation lifecycle stage,
normalized outcome/reason, RPC method and provider route (if attempted),
bounded elapsed time, counts, network/release labels, ingestion time and
a random per-invocation correlation identifier. A supported client may include
its fixed client label and version on existing HTTPS requests. The Gateway
records only normalized, allowlisted values when server analytics is enabled;
these self-reported labels do not change access, quotas or provider routing.
No heartbeat or installation identifier is required. This is not independent
client identification or proof of task completion.
No prompts, wallet addresses, account identifiers, keys, RPC input/output,
transaction bytes, IP addresses, user-agent strings, arbitrary URLs or raw
errors are intentionally included in these application telemetry records.
Cloudflare processes these records under its service policies; its Analytics
Engine documentation describes a three-month retention period for ingested
data. Separate infrastructure logs may have different retention. Private
local aggregates are available only to authorized maintainers and retained
until operator-managed removal; a local retention policy must be reviewed.
Public reporting, if any, uses reviewed aggregates, not invocation IDs, raw
records or private payloads. Counts may be sampled or incomplete.
Source: https://developers.cloudflare.com/analytics/analytics-engine/limits/

## Local Mainnet and connection credentials

Local Mainnet requests go directly to the configured provider, not to an AISN Worker. The local connection module does not add telemetry. The operator may use a supported local secret service, a trusted configured environment or an in-memory temporary credential. Do not send provider keys, credential URLs or private input to AISN or to the model. A selected provider receives the authorized RPC parameters and any required credential and may log or charge requests under its own policies. Closing an ephemeral session drops the local reference; it does not revoke the provider token, erase external records, or attest to process isolation. See [operator boundaries](docs/AC05_LOCAL_LEASE.md). The separate Devnet route of Mainnet Lite uses the existing hosted Devnet client path and its self-declared version label; it does not add heartbeat or installation tracking.
