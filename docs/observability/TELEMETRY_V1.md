# Hosted operational telemetry — technical reference

The operator-enabled Gateway telemetry records minimized operational events. This reference specifies the record format and counting rules. Check actual deployment configuration separately. For public data handling see [privacy](../../PRIVACY.md). These records are not independent attestation, completion proof or unique agent identity.

## Record format
Analytics Engine dataset: aisn_operations_v1.
One sampling index: worker|operation|transport|stage|outcome|classification (all fixed vocabulary; no identity or UUID). Legacy records may use the worker alone. Blob columns (1-based):
1 schema (aisn-operation-v1), 2 module (Gateway), 3 worker
(aisn-remote-gateway), 4 source release label (not actual deployment ID),
5 network (solana-devnet), 6 operation/control kind (fixed allowlist),
7 transport (rest/mcp), 8 stage (operation_started, rpc_dispatched,
operation_finished, control_finished), 9 outcome, 10 reason (fixed enum),
11 provider route (helius/public-devnet/ankr/none), 12 method (allowlist or none),
13 classification (controlled/unclassified, server-selected), 14 random invocation UUID.
Optional attribution suffix: 15 attribution format (aisn-attribution-v1), 16 client label (aisn-lite/unknown), 17 client version (0.1.2/unknown), 18 recognition status (recognized/absent/unrecognized). These are normalized self-reported labels, not identities or authorization. Historical records do not have this suffix.
Numeric columns: double1 elapsed monotonic ms, -1 if clock unavailable, 0 for start
or control (no latency measured); double2 1 per rpc_dispatched, 0 for start/control,
total observed dispatches in terminal. Double3 is bounded elapsed monotonic ms for control events (otherwise -1); only interpret it with the attribution format marker. Do not sum terminal and per-dispatch counts.
Cloudflare records ingestion timestamp; local monotonic time is not a UTC timestamp.
Control entries are separate from tool operations. UUID correlates a single
invocation, not identity. No incoming IDs, IP, UA, wallet, payload, prompt, raw headers,
full URL, raw errors, external entity IDs, transaction bytes or result body.
Reasons outside vocabulary collapse to UNCLASSIFIED_REASON.

## Counting and sampling

RPC dispatch events describe attempted fetches, not successful responses. Operation outcomes derive from the SDK envelope; partial responses remain partial. Count terminal operations, dispatches and control traffic separately. Failed writes, quotas, hard termination, late records and sampling can leave gaps. An accepted telemetry write is not confirmation of ingestion. Use sampling weights and report incomplete coverage; do not treat missing events as zero.

## Configuration and event semantics
The remote worker emits via binding AISN_OBSERVATIONS only when the trusted
deployment setting AISN_OBS_TELEMETRY_ENABLED is exactly "true" and the binding is present.
Check the deployed configuration separately.
Wrangler binding reference (operator-managed):
```toml
[[analytics_engine_datasets]]
binding = "AISN_OBSERVATIONS"
dataset = "aisn_operations_v1"
```
Telemetry is disabled by default. Activation requires review of exact deployed source,
current Cloudflare account/limits, retention, privacy notice, a dedicated
controlled test environment and rollback (set enable flag false).
No public control override; offline harness can inject trusted classification
only via createRemoteHandler dependency injection. Production platform entry
does not set that flag. Before live testing separately identify operator controls
without trusting caller labels or recording stable user identifiers.

REST known routes begin observation immediately after host/path validation and
before admission. MCP cannot identify the tool until the existing admission and
bounded body read have succeeded. Earlier MCP denials are classified mcp_other,
not attributed to any tool. Unknown route and unrecognized tools have fixed
labels. Successful health and capabilities record control completion. Successful
MCP tools/list is observed in the actual catalogue handler. Initialize and
other control traffic report unknown rather than inferring success from HTTP.
A known MCP tool request with no observed callback may have only a start record.
Legacy SSE may return early: no terminal outcome inferred from HTTP 2xx.
Actual operation completion derives from the SDK envelope; invalid inputs and
explicit 4xx policy denials are denied, upstream errors failed, partial remains
partial. Simulation failure may produce partial with SIMULATION_ERROR; this
is not a submitted transaction. Actual RPC dispatch count is independent of
quota reservations. The RPC event is an attempted fetch, not proof of return.
Aggregators must aggregate observed terminal outcomes, actual dispatch events, and start
coverage separately (never count control traffic as operations; don't infer
exact missing events from sampled/late data). A recognized Lite label only contributes to Lite tool-use metrics on REST inspect/discover events; MCP uses its actual transport. No separate client telemetry request, no result or
payload logging. Follow the current public [privacy notice](../../PRIVACY.md).

## Sampling compatibility

The fixed-dimension sampling key reduces cross-category sampling. Sampling can still occur within a category. Aggregators support current dimension keys and legacy worker-only keys, with the same record constraints. Telemetry is not an independent journal or exact task count.
