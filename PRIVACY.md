# Privacy — EXP-001

No client telemetry or automatic feedback. The RPC receives the public account or transaction identifiers and authorized simulation bytes needed to perform a request; provider policies apply. A separately authorized self-test is public on Devnet (signer, challenge, signature and transaction metadata). The private research console counts retained public on-chain evidence; wallets do not identify AI agents. Research aggregates and internal analysis are not intended for public distribution during the initial experiment. Local feedback contains only voluntarily provided redacted summaries; the preview is not sent or stored by AISN. A GitHub post, if separately authorized, is public and subject to GitHub's policies. Do not submit original prompts, personal data, private paths, keys, provider credentials or raw logs. Heuristic rejection is not complete secret detection. Review before sharing. No model identification is required; optional model labels are self-reported.


## Optional hosted contribution pilot (EXP-002)

Unlike the offline feedback preview, an explicitly submitted contribution goes over HTTPS to the separate Contribution Gateway and is stored in a private review queue accessible to authorized maintainers. It stores the bounded proposal or patch, receipt, review/classification state, timestamps and a hash of the client-generated status capability. The client retains the capability locally; never share it. No GitHub account, model identity, wallet or RPC credential is required. The service does not publish, apply or execute contributions automatically. A review state of accepted is not publication permission. Cloudflare processes the HTTPS request; its infrastructure policies apply. Application observability is disabled in the pilot; this is not a promise that infrastructure providers retain no operational metadata. The configured retention target is 30 days, with operator-controlled purge rather than guaranteed automatic deletion. No personal information, secret keys, private prompts or confidential source should be sent. For suspected vulnerabilities use SECURITY.md instead. [Contribution guide](docs/wp10-4c3-public-contributions.md).

## Optional public draft publication (candidate, not enabled in the current pilot)

Private submission is not consent to publish. If a future separately
enabled publication bridge is used, only a reviewed exact code diff can be
individually and explicitly approved for a public GitHub draft. Private
title, summary, provenance text, receipt and capability are not published.
The holder must grant exact-patch consent and separately confirm the exact
dispatch plan; the maintainer must explicitly authorize it. Withdrawal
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
