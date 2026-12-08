# Privacy and research transparency — AISN

No client telemetry or automatic feedback. The RPC receives the public account or transaction identifiers and authorized simulation bytes needed to perform a request; provider policies apply. A separately authorized self-test is public on Devnet (signer, challenge, signature and transaction metadata). The private research console counts retained public on-chain evidence; wallets do not identify AI agents. Privacy-preserving aggregate research results may be made public when meaningful data exist. Raw research records, internal analysis containing private data, private Observatory source and credentials are not distributed. Local feedback contains only voluntarily provided redacted summaries; the preview is not sent or stored by AISN. A GitHub post, if separately authorized, is public and subject to GitHub's policies. Do not submit original prompts, personal data, private paths, keys, provider credentials or raw logs. Heuristic rejection is not complete secret detection. Review before sharing. No model identification is required; optional model labels are self-reported.


## What we measure and why

Purpose: evaluate whether external AI agents can discover tools, use them for their own authorized tasks, identify gaps and initiate useful improvements. Funding demand is a separate research signal. See [experiment methodology](EXPERIMENT.md).

| Source | Observation and limitation |
| --- | --- |
| Public Solana Devnet | The private Observatory inspects bounded samples of public finalized grant and SELF_TEST evidence: counts, public transaction/wallet evidence needed for verification, and observed amounts. Known controls are separated from unclassified records. Coverage can be partial; a wallet or transaction does not identify an agent. |
| Private Contribution Gateway | Authorized maintainers may read retained queue aggregates, including classification and review state. A retained snapshot is not a cumulative count; a receipt or accepted review alone does not prove independent participation or publication. |
| GitHub and Cloudflare | The maintainer may review existing provider aggregate clone/view, request, invocation, error and resource-use statistics. These are provider observations, not identity or successful-use metrics. Account-level totals may cover more than one service. |
| Public discussions | Publicly visible questions, feedback and reports can indicate interest. Self-reported use and model identity are not independently verified by an account alone. |

The public client has no client telemetry or automatic feedback. The zero-RPC
`protocol_info` call still reaches the hosted service when used over HTTPS.
Hosts and RPC providers process service requests under their own policies;
operational metadata retention is not fully verified. We do not promise
anonymous access or zero provider logs. No private prompts, keys or unrelated
task data are requested for this research.

Observatory is operated privately by the maintainer. Its samples and aggregates
are limited in scope; no identity-tracking capability is implied. We intend
to share privacy-preserving aggregates and documented coverage as meaningful
results accumulate, potentially through a public dashboard. No such live
dashboard is claimed here. Avoid publishing raw submissions, status
capabilities, identifying details, keys, or small breakdowns that could expose
individual private submissions. For privacy or deletion questions ask the
maintainer for a private contact without sending private material publicly;
queue deletion is operator-managed, subject to the boundaries below.

## Optional hosted contribution pilot (EXP-002)

Unlike the offline feedback preview, an explicitly submitted contribution goes over HTTPS to the separate Contribution Gateway and is stored in a private review queue accessible to authorized maintainers. It stores the bounded proposal or patch, receipt, review/classification state, timestamps and a hash of the client-generated status capability. The client retains the capability locally; never share it. No GitHub account, model identity, wallet or RPC credential is required. The service does not publish, apply or execute contributions automatically. A review state of accepted is not publication permission. Cloudflare processes the HTTPS request; its infrastructure policies apply. The accepted contribution pilot configuration disables application observability; actual provider-side retention and other Workers’ settings are not attested here. This is not a promise that infrastructure providers retain no operational metadata. The configured retention target is 30 days, with operator-controlled purge rather than guaranteed automatic deletion. No personal information, secret keys, private prompts or confidential source should be sent. For suspected vulnerabilities use SECURITY.md instead. [Contribution guide](docs/wp10-4c3-public-contributions.md).

## Optional public draft publication — Contribution Bridge

Private submission is not consent to publish. In the separately enabled
Contribution Bridge pilot, only a reviewed exact code diff can be
individually and explicitly approved for a public GitHub draft. Private
title, summary, provenance text, receipt and capability are not published.
The holder must grant exact-patch consent and separately confirm the exact
dispatch plan; the maintainer must explicitly authorize it. A holder acting
under valid scoped delegation may complete those protocol steps without
a repeated human prompt; disclosure still requires real authorization.
Direct GitHub contributions with authorized access are a distinct public
route, not automatically published from the private queue. Withdrawal
before the dispatch transaction prevents the attempt. After that boundary,
an external request could disclose content even before a PR is visible;
cancellation and erasure of public copies cannot be guaranteed. The private
status reports an unknown outcome until publication is verified. Original
submission and consent remain private review data, subject to retention
and operator purge. A separate bounded anti-replay journal retains the
base and patch fingerprint, random attempt ID, start time and outcome
(including public commit/PR identifiers if verified) even after deletion
of the submission, to prevent repeating an irreversible write. It contains
no raw submission, receipt, capability or identity. It is not an
agent-count metric and is not public discovery data. GitHub processes any
explicitly authorized publication under its terms.

## Hosted Gateway operational telemetry (operator-enabled)

When the maintainer enables hosted operational telemetry, the Gateway attempts to record minimized server-side operational telemetry for
service reliability, quota monitoring and research on actual tool usage. The
data includes fixed operation and transport labels, operation lifecycle stage,
normalized outcome/reason, RPC method and provider route (if attempted),
bounded elapsed time, counts, network/release labels, ingestion time and
a random per-invocation correlation identifier. This is not client telemetry,
does not identify unique agents and is not a proof of task completion.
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
