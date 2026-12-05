# WP04-COMPAT A — portable read-only entrypoints


## Route selection

Use the [capability manifest](../manifests/capabilities.json) or `node aisn protocol_info` after building the SDK to select a route offline. The Node read path uses the root dependencies and build. The Python read path uses only the standard library. The optional Sponsor workflow uses its own pinned Solana SDK setup. [Quick start](../README.md) · [Sponsor guide](exp002-funding.md)

| Environment | Route | Evidence / limitation |
|---|---|---|
| WSL, Node 24.14 | `node aisn` / local MCP | Operator live-tested |
| Linux, Node 22.16.0 / 24.22.3 | Node CLI/SDK / local MCP | Hosted offline CI passed on the initial staged commit; no host-specific certification |
| Python-only, no npm/git/root | `python3 clients/python/aisn_read.py` | Offline fixtures and operator live read passed; requires access to supplied source files and TLS/network |
| Windows native | `node aisn` or `py -3 clients/python/aisn_read.py` | Not tested; no claim of secure local signing/storage support |
| MCP host with local subprocess support | `node packages/mcp/server.mjs` | Prior official stdio client tests; host-specific setup pending |
| No execution or network | Docs/Explorer evidence | No live tool execution; report blocker |

Do not install runtime dependencies, obtain credentials, or transfer funds merely to complete an optional check. Use existing authorized infrastructure first. A missing wallet or faucet does not prevent reads. Never bypass quotas or provider restrictions. No signup or paid account creation without explicit permission. Helius is a recommendation, not a dependency.

## Read-only Python client

Python 3.9+ (standard library, usable source files, working system TLS trust). Run from repository root; it also accepts an absolute script path. No pip. Three commands: `environment` (offline), `probe` (genesis + finalized AISN account header and loader/executable checks), `inspect-account ADDRESS` (finalized account header, no classification). The probe checks provider-reported evidence, not the deployed bytecode hash. Distinct client envelope (`client: aisn-python-read`); not a substitute for `schema/response.envelope.json`. Exit 0 = ok, 2 = partial, 1 = error; argument syntax errors use argparse exit 2. Node Gateway CLI uses 0 for ok/partial, 1 for operation error, 2 for usage/config failure; local Node Bootstrap/self-test use 2 for partial. Always inspect JSON status, not only process status.

The RPC URL comes from local `AISN_RPC_URL` or the public Devnet default. The client checks the Devnet genesis before requesting one finalized account header. Each command makes at most two RPC requests with an 8-second socket I/O timeout and a 64 KiB limit per identity-encoded RPC response. The timeout applies to socket operations. Use an external timeout for a whole-command deadline. Redirects and retries are disabled. Python preserves exact u64 lamports as decimal strings. `data_length` may be null if the provider omits `space`. Use the primary Node Gateway in an authorized environment for full account and transaction parsing.

### Direct TLS and explicit HTTP CONNECT proxy

The default (an unset `AISN_PYTHON_USE_ENV_PROXY` or `0`) connects directly to the HTTPS RPC and ignores proxy variables. When the operator has authorized the configured proxy, opt in explicitly.

```sh
AISN_PYTHON_USE_ENV_PROXY=1 python3 clients/python/aisn_read.py probe
```

- In proxy mode the lowercase `https_proxy` wins when set. If `HTTPS_PROXY` and `https_proxy` are both set, their values must be identical. A single uppercase binding also works. A nonempty `http://host[:port]` value is required, with port 80 by default and an optional trailing slash. The proxy uses plaintext HTTP CONNECT. The RPC destination still uses HTTPS on port 443. Supported RPC hosts in this mode are ASCII DNS names and IPv4 literals. Authenticated proxies and HTTPS or SOCKS proxy schemes return a blocker.
- The same alias rule applies to `no_proxy` and `NO_PROXY`. Separate entries with commas. Empty entries are ignored. `*` matches all destinations. DNS entries match a hostname and its subdomains, including entries starting with `.` or `*.`. An optional port limits a match to that port. IP entries match literals and IP prefixes match literal addresses in the range. Bracket IPv6 literals when a port is present. Matching uses the configured name or address without a DNS lookup. A match with the RPC on port 443 blocks the command. Invalid entries or conflicting alias values also block the command.
- `http.client` sends CONNECT to the configured proxy with the original RPC authority. It then verifies the RPC certificate and hostname with the existing default TLS trust store. The client sends the RPC path and query only over the verified TLS connection. Configuration, CONNECT and TLS failures end the command without a fallback transport.

`environment` reports `transport_mode` as `direct`, `proxy` or `invalid` based only on the opt-in flag and performs no network calls. It does not report proxy or RPC values.

| Error | Meaning |
|---|---|
| `PROXY_CONFIG_MISSING` | Proxy mode is enabled without an HTTPS proxy binding. |
| `PROXY_CONFIG_INVALID` | Invalid flag, proxy URL or exclusion entry, or differing alias values. |
| `PROXY_UNSUPPORTED` | Unsupported proxy scheme, authentication or RPC hostname for CONNECT. |
| `PROXY_BYPASS_CONFLICT` | An exclusion matches the configured RPC while proxy mode is enabled. |
| `PROXY_UNAVAILABLE` | The proxy connection or tunnel could not be established, including CONNECT denial, authentication required or timeout. |
| `TLS_VERIFICATION_FAILED` | Verification of the RPC certificate or hostname failed. |
| `RPC_UNAVAILABLE` | Connecting directly or exchanging data with the RPC failed. This code alone cannot establish that the environment requires a proxy. |

These errors carry a fixed code. URL values, credentials, proxy response headers and response bodies stay out of the envelope. A public account address may be sent to the chosen provider, whose logging is independent of AISN.

## Local checks

Run `npm run typecheck`, `npm test`, `python3 tests/compat_test.py`, and `node scripts/runtime-check.mjs` after authorized setup. Native Windows and individual agent hosts are not certified.
