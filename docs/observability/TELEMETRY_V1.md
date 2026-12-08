# OBS-01B/T1 — server-side telemetry envelope (candidate)
Scope: inactive building block only. Existing Gateway worker, runtime, RPC policy,
AMS, MDK, auth and Observatory remain unchanged. No actual provider write or
configuration, no token, dependency, deployment, new quota or privacy-policy
activation. Cloudflare Analytics Engine is the intended first adapter.
This is operational self-observation by a trusted service, not an AMS Witness,
an independent attestation, proof of task completion or agent identity.

## Record format
Analytics Engine dataset proposal: aisn_operations_v1 (created/configured in T2/C only).
One sampling index: worker|operation|transport|stage|outcome|classification (all fixed vocabulary; no identity or UUID). Older candidates used the worker alone. Blob columns (1-based):
1 schema (aisn-operation-v1), 2 module (Gateway), 3 worker
(aisn-remote-gateway), 4 source release (0.1.0-alpha; not actual deployment ID),
5 network (solana-devnet), 6 operation/control kind (fixed allowlist),
7 transport (rest/mcp), 8 stage (operation_started, rpc_dispatched,
operation_finished, control_finished), 9 outcome, 10 reason (fixed enum),
11 provider route (helius/public-devnet/none), 12 method (allowlist or none),
13 classification (controlled/unclassified, server-selected), 14 random invocation UUID.
Numeric columns: double1 elapsed monotonic ms, -1 if clock unavailable, 0 for start
or control (no latency measured); double2 1 per rpc_dispatched, 0 for start/control,
total observed dispatches in terminal. Do not sum terminal and per-dispatch counts.
Cloudflare records ingestion timestamp; local monotonic time is not a UTC timestamp.
Control entries are separate from tool operations. UUID correlates a single
invocation, not identity. No incoming IDs, IP, UA, wallet, payload, prompt, headers,
full URL, raw errors, external entity IDs, transaction bytes or result body.
Reasons outside vocabulary collapse to UNCLASSIFIED_REASON.

## Integration task T2
Pin exact deployed source before release. REST and MCP converge in execute();
hook begin and finish there plus route/pre-execute denials (avoid double count).
At guardedFetcher observe immediately before real fetcher dispatch, after quota
reservation, dispatch admission and policy checks. No additional fetch calls.
Distinguish successful metadata, preview, read, simulation, unsigned build;
partial remains partial, policy denial distinct from failure. Inspect actual SDK
envelope and early validation failures; do not infer outcome from HTTP 200 or
from rpc_calls reported in a result. Preserve response framing and exact semantics.
Instrument control events separately, track provider/fallback, classify owner
tests via trusted internal test settings or separate dataset; caller cannot alter
classification. Deployment/version identity and early denials to be verified in T2.
No default enablement. Binding exception does not throw to the application;
successful writeDataPoint call is not ingestion confirmation. SDK/Worker hard
termination, failed writes, quotas, late and sampled records can cause coverage
gaps. Never infer exact unknown counts from unmatched sampled rows. T3 collector
must treat data as estimates or incomplete when coverage is unverified, handle
_sample_interval and boundaries, and never silently report missing data as zero.
No retention or analytics provider permissions changed at T1.

## T2 — integrated candidate (not deployed)
The remote worker now emits via binding AISN_OBSERVATIONS only when the trusted
deployment setting AISN_OBS_TELEMETRY_ENABLED is exactly "true". No config file
or deployment changed; no binding present means writes cannot be recorded.
Planned Wrangler binding (configuration reference only; do not apply at T2):
```toml
[[analytics_engine_datasets]]
binding = "AISN_OBSERVATIONS"
dataset = "aisn_operations_v1"
```
T2 default is disabled. Activation requires review of exact deployed source,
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
T3 must aggregate observed terminal outcomes, actual dispatch events, and start
coverage separately (never count control traffic as operations; don't infer
exact missing events from sampled/late data). No client telemetry, no result or
payload logging. Existing public privacy notice must be revised and approved
before live activation, not changed by this offline candidate.

## T4B sampling refinement
The first controlled hosted probe returned five successful local sink dispatches;
the SQL query returned three rows with weights 2, 2, 1. This proves ingestion
but not five individually reconciled events. Partitioning by fixed dimensions
reduces cross-category sampling during bursts. Sampling can still occur within
a category; no exact per-operation guarantee, and no replacement for an
independent journal. Collector must accept the worker-prefixed new key and
legacy worker-only key with the same blob constraints.
