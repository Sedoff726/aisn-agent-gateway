# AISN Lite v0.1.1 — optional public-read stdio client

Experimental public-read client for AISN Gateway 0.2.0-alpha. Runtime version 0.1.1 contains the LITE-01 response envelope validation fix; integration package revision 0.1.2 carried the same runtime. Distributed under the repository license scope (see [LICENSE](../LICENSE), [LICENSE_SCOPE](../LICENSE_SCOPE.md) and [NOTICE](../NOTICE)). No npm dependencies, build, wallet, API key, RPC credentials or M09 dependency. Node 22.16+ (22) or 24.14+ (24), consistent with Next.

## Choose a route

- Streamable HTTP MCP: existing hosted Gateway, no download. Example: [remote TOML](../examples/aisn-lite-codex-remote.toml).
- Local MCP stdio: one file [aisn-lite.mjs](../clients/aisn-lite.mjs). Example: [stdio TOML](../examples/aisn-lite-codex-stdio.toml). Replace the placeholder with the absolute path; merge only that section into your Codex config manually. Do not overwrite the config. No automatic registration. Restart the host after approval.
- REST: use the existing [first read](../README.md#first-read-in-one-https-request).

Lite advertises only inspect and discover for Solana Devnet. It POSTs public targets to the fixed hosted /v1/tools/inspect or /v1/tools/discover routes, with bounded frames/response, no redirect, no retry and a request timeout. Use only with explicitly authorized HTTPS. No alternate endpoint, direct RPC, simulation, signing, funding, Mainnet, feedback, or protected operation. It is not an offline data source, not a local replacement for the Worker, and does not provide independent validation of returned evidence. It validates the pinned response envelope (exact version, fields, nested types, enums, ranges, uniqueness and status/result/error relationship), plus the separately shaped HTTP denials of this Worker; it does not validate result-specific semantics or authenticate RPC. Slots and usage require safe nonnegative integers to avoid accepting imprecise numbers. Unknown or invalid parsed envelopes return UPSTREAM_INVALID_RESPONSE; unknown non-JSON HTTP denials retain HTTP status. Treat remote data as untrusted; partial is not complete.

LITE-02: Legacy MCP handshake only (2025-11-25 and 2025-06-18); no modern server/discover implementation. Native host compatibility is not established by the offline suite; service availability is not guaranteed. A quota or network error is not successful reading. Real fetch redirect:error can surface as TRANSPORT_UNAVAILABLE; no redirect is followed. Requests are sequential; in-flight notification cancellation is not implemented. The remote profile exposes a different, broader catalog. Only the test fixture injects an alternate request function; production CLI has no runtime endpoint override.

## Offline local checks from root

```sh
node --test tests/aisn-lite.test.mjs tests/aisn-lite-response.test.mjs
```

Standalone tests cover the actual stdio entrypoint (handshake/catalog only) and subprocess calls with synthetic responses. Input schema comparison uses current canonical schema files, not Lite's duplicate schema fixtures. The response suite covers seven independent negative groups, six historical AC04 replays on both revisions, and diagnostics. Exact historical fixture bytes and hashes are pinned in tests/fixtures/aisn-lite-ac04-provenance.json; not live evidence. Node 24 was locally exercised; Node 22 compatibility is subject to CI and host testing.

After the pinned Next dependencies are already available and built:

```sh
node --test tests/aisn-lite-worker-contract.test.mjs
```

The second suite connects Lite to the real Next Worker handler with in-memory requests and mocked RPC/quota. Both suites are included automatically in existing npm test glob. No live calling in either suite. Ordinary Next acceptance profile (typecheck, npm test, AMS schema/map/discovery checks) remains unchanged.

## Live smoke evidence and limitations

Owner-run WSL smoke: the real stdio client negotiated MCP 2025-11-25, listed exactly two read-only tools, and inspected the Solana Devnet System Program through the hosted Worker. The result was partial (IDL_UNAVAILABLE), isError=false, two RPC calls, confirmed slot 535300941. This is a bounded public-read observation, not sustained availability, native Codex UI compatibility, independent RPC verification or protected qualification. Tests of discover and the second protocol revision use fixtures unless separately documented.

Keep the remote and local profiles separate; use a single explicitly authorized read for host acceptance, without retries. The existing Worker was not redeployed. Protected qualification NOT_RUN; runtime admission DENIED.
