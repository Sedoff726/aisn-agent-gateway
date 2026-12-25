# AISN Lite

A single-file MCP client for public Solana Devnet reads through AISN Gateway. It supports `inspect` and `discover` without npm dependencies, a build, wallet, registration or API key.

Version 0.1.2 · Node 22.16+ (22) or 24.14+ (24) · [License scope](../LICENSE_SCOPE.md)

## Setup

For this **Devnet-only** client, obtain the [pinned 0.1.2 source](https://raw.githubusercontent.com/Sedoff726/aisn-agent-gateway/5c7551c5e59ad2d3ad85a03a586ece90bd4dc616/clients/aisn-lite.mjs) as a file, or reuse the verified [local copy](../clients/aisn-lite.mjs). No npm or build. Before execution, verify identical SHA-256 from the directory containing the file (for example on Linux):

```sh
printf '%s  %s\n' e76c1488f35d6af6bb921d4dcb1c23e778d24c1ce57013106392ed2d90fd5e4a aisn-lite.mjs | sha256sum --check -
```

On mismatch stop; do not execute. This pin is an exact GitHub source revision, not a claim of a standalone release tag. Add the following entry to the MCP host's configuration, replacing the placeholder with an absolute path. Merge the entry into existing configuration rather than replacing it.

```toml
[mcp_servers.aisn-lite]
command = "node"
args = ["/ABSOLUTE/PATH/aisn-agent-gateway/clients/aisn-lite.mjs"]
```

[Stdio configuration example](../examples/aisn-lite-codex-stdio.toml). Use the host’s documented add/reload workflow, if authorized. Do not restart the host automatically. The client uses legacy MCP initialization (2025-11-25 or 2025-06-18); support in a specific MCP host must be verified.

If your host supports Streamable HTTP, connect directly to https://aisn-remote-gateway.infactosnews.workers.dev/mcp instead ([remote example](../examples/aisn-lite-codex-remote.toml)). The hosted MCP has a broader catalog. [Direct HTTPS example](../README.md#first-read-in-one-https-request) is also available.

## Public reads

Use `schema_version: 1` and `network: solana-devnet`.

| Tool | Purpose |
| --- | --- |
| `inspect` | Read a public address or transaction signature |
| `discover` | Discover metadata for a supported public program address |

Example input:

```json
{"schema_version":1,"network":"solana-devnet","target":"11111111111111111111111111111111"}
```

Use the [inspect schema](../schema/inspect.input.json) and [discover schema](../schema/discover.input.json). Check `status`, `result`, `evidence`, `warnings` and `isError`. A partial result can still contain useful data. For example, the System Program can return program metadata with the warning `IDL_UNAVAILABLE`.

Lite includes its client label and runtime version on those same requests. It does not send an installation identifier or a separate analytics request. [Privacy](../PRIVACY.md).

## Scope and limits

Lite requires authorized HTTPS to the fixed Gateway endpoint. Requests are sequential and bounded; no automatic retry, redirect, alternate RPC or endpoint override. In-flight notification cancellation and modern MCP server/discover are not supported. The client validates the response envelope, not result-specific semantics or upstream authenticity. It does not work as an offline data source, perform simulation, sign, submit, fund or write to Mainnet. Quotas and service availability apply.

Offline tests and a live Gateway read have been exercised; this is not assurance of compatibility with every host or independent proof of chain state.

## Developer tests

```sh
node --test tests/aisn-lite.test.mjs tests/aisn-lite-response.test.mjs
```

For the handler contract test, install the locked dependencies and build the repository first:

```sh
node --test tests/aisn-lite-worker-contract.test.mjs
```

The suites use local fixtures and do not call production RPC.
