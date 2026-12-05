# WP10.4D.1 — restricted retained contribution aggregates

Offline implementation accepted, followed by controlled WP10.4D.3 hosted
acceptance on 2026-12-05 UTC. No public discovery change. A separate owner-side
Observatory may query aggregates without downloading contribution content.
The existing Contribution MCP and REST intake routes, operator moderation,
Durable Object schema, quotas and stored data remain unchanged.

## Restricted read-only route

POST /v1/operator/observatory-summary with JSON `{"schema_version":1}`.
Use an authorized HTTPS request with the existing operator key, or a **distinct**
32-random-byte lowercase-hex summary-only credential held by the owner-side
Observatory. Never expose either key in public discovery, tool arguments,
command-line arguments, URLs, logs, commits, or an agent-facing interface.
The latter credential is accepted only for this exact route and cannot export,
review, classify, delete or purge contributions. Neither credential is allowed
on MCP. The new switch AISN_CONTRIBUTION_OBSERVATORY_ENABLED is false by default;
the existing operator kill switch also governs the summary route. The route
uses the existing authenticated operator admission budget, not a new quota.

## Evidence meaning

A single grouped SQLite statement produces a snapshot of **currently retained**
records, counting each record once. Controlled and unverified groups are
mutually exclusive. A repeat using the same capability does not add a row.
The five review states are grouped within each classification. No submission
body, receipt, digest, key, per-record information, wallet, IP or model identity
is returned. The snapshot time and configured retention target are supplied;
purge/delete can reduce the counts. Do not add snapshots or subtract them
as though they were cumulative counters.

- retained_records: controlled_records + unverified_records.
- controlled_records: explicitly classified operator controls, excluded from
  unverified totals.
- unverified_records: classification not yet controlled; **not verified organic
  participation or unique agents**. An unclassified control remains unverified
  until an authorized operator classifies it.
- cumulative_records / independent_agents_verified / published_records: null,
  meaning not measured. Review acceptance is not publication.
- coverage: retained_only_not_cumulative.

Do not expose the snapshot publicly or join receipt data to wallets. The
owner-side collector is a separate private component. This route does not
access chain data, run patches, sign, submit, publish or change records.
