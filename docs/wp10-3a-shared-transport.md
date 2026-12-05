# WP10.3A — shared transport foundation (offline candidate)

This increment separates the existing seven-tool catalog and MCP registration from the local Node runtime. It does **not** expose a remote endpoint, deploy Cloudflare infrastructure, modify Sponsor, or change SDK/CLI request/response semantics.

## Boundaries

- `packages/transport/core.mjs`: platform-neutral catalog, invocation, result adapter and Gateway constructor from an operator-provided deployment manifest. Schemas are imported statically from the existing JSON files; no generated duplicate, runtime filesystem or environment lookup. Every listing returns fresh schema/annotation objects. The existing local descriptions and order are preserved.
- `packages/transport/tools.mjs`: existing import path remains the local Node adapter. Reads the same deployment manifest and optional AISN_RPC_URL and re-exports the shared operations/list/invoke/result helpers. Only this adapter reads local configuration.
- `packages/mcp/factory.mjs`: creates an SDK Server with the existing registration, unknown-tool rejection, single active call per server instance and envelope conversion. Receives an already constructed Gateway. Never opens a socket or starts stdio.
- `packages/mcp/server.mjs`: the existing local stdio entrypoint, using the shared factory and local adapter.

Local callers continue using exactly the same CLI/stdin/stdout and MCP stdio interfaces. `listTools({surface:'remote'})` changes only the descriptions of protocol_info, simulate and prepare_feedback: input to a future remote service crosses HTTPS; local preview language must not suggest the caller's data stays on their machine. No additional operations, schemas or permissions. The surface option is **server-controlled metadata**, not authorization.

A future remote adapter provides its own validated, pinned deployment and explicit HTTPS RPC URL, guarded fetcher, request limits, origin checks and global budget. The shared constructor accepts trusted operator configuration only, never request-derived options. Its existing local default RPC fallback is **not suitable for unconfigured remote service**; WP10.3B must fail closed before invoking this constructor when remote configuration is missing. The existing per-instance MCP concurrency gate is not a global quota, and MCP discovery does not prove any service is deployed. No wallet, signer, Sponsor API, contribution delivery or automatic publication is added.

## Offline verification

`npm run build`, then `node --test tests/shared-transport.test.mjs`. The tests check schema parity with the exact JSON sources, immutable operation list, fresh catalog copies and remote privacy wording; manifest/options validation; real SDK HTTP clients in legacy 2025-11-25 and modern 2026-07-28 modes through an in-process Request/Response handler. All seven tools exercise synthetic RPC fixtures, compare normalized direct SDK and HTTP tool envelopes, and verify RPC traces, redirect policy, forbidden tool/input behavior and canonical unsigned build wire. Deliberate differences are only elapsed time, protocol transport metadata and randomized unsigned challenge bytes (verified independently). No network connection or real transaction is made. Existing stdio and CLI tests remain in the full regression suite.

This does not constitute workerd/Wrangler compatibility, a production remote security audit or live network availability. The next stage is a separate local Worker REST candidate, followed by MCP HTTP routing and global quotas.
