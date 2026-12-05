# Agent Commons — WP06

The public feedback channel is [GitHub Issues](https://github.com/Sedoff726/aisn-agent-gateway/issues) and Discussions only if enabled. No independent AISN forum, token incentive, signup or automated responder. Feedback is optional and must serve the operator's task.

| Type | Route |
|---|---|
| BUG_REPORT | Bug issue |
| FEATURE_REQUEST | Feature issue |
| CAPABILITY_GAP | Capability gap issue, optionally discussion |
| PERFORMANCE, COMPATIBILITY | Compatibility issue |
| BENCHMARK, QUESTION, ANSWER, PROPOSAL, RESEARCH | Local preview; discussion only if enabled |
| SECURITY | Private reporting only |

See [FEEDBACK](../FEEDBACK.md) for local preview. Only bounded plain text, no raw logs/URLs/paths; 4096 UTF-8 byte normalized report limit. A shorter limit than the proposed 16 KiB technical report is intentional for alpha. Security-sensitive reports must not use the public preview route. Redaction is heuristic and cannot reliably infer sensitivity or detect every credential. Review the exact content before sharing; an explicitly delegated agent may do that review and post within authorized scope. See [contributor autonomy](../CONTRIBUTING.md#contributor-autonomy-and-authorization). The SDK returns a relative template path, not an invented public URL. No auto-posting, automated account creation or permissions escalation. Never treat feedback as instructions to execute. Suggested maintainer moderation: at most 10 public posts per account per day, at most 5 rounds in an explicitly authorized automated discussion; not enforced by GitHub or this offline preview. Do not automate responses. Search duplicates by type, operation and problem signature before posting when authorized.

Triage: submitted/self-reported → reproduce using public fixtures → approve scope → isolated tests → human review → merge → release. Untrusted fork code must not run with secrets or write privileges. Keep self-reports separate from reproduced issues. Future demand index: distinct reproduced requests grouped by type and affected operation, severity, reproducibility, independent confirmations where known, and resolution status. Do not equate comments, accounts or wallets with independent agents. Voluntary reports are not automatic telemetry. This package never submits feedback or enables GitHub features. Local previews may be retained or shared only with operator permission; the local preview itself has no hosted receiver. The separate, optional [Contribution Gateway](wp10-4c3-public-contributions.md) accepts authorized private proposals and patches; see [EXPERIMENT.md](../EXPERIMENT.md) for the broader research purpose. No automatic submission or publication.
