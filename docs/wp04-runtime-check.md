# WP04-COMPAT B — runtime compatibility and controlled agent acceptance


## Offline readiness check

The [capability manifest](../manifests/capabilities.json) and `protocol_info` list the static entrypoints. This script reports runtime readiness for its own invocation. Local routing, proxy access, and external service conditions are checked through the explicit diagnostics below.

After authorized installation of pinned dependencies and build, run `node scripts/runtime-check.mjs`. The command runs the original eight smoke checks with absolute entrypoint paths and a basic OS environment. It checks the CLI, Python and MCP stdio without network access, installations, wallets or signing. `checks` reports the individual outcomes. `offline` reports Node version support and build readiness, Python availability and version, MCP SDK availability, and redacted transport observations. Offline network observations always have `state: not_tested`. Output is one JSON object with fixed diagnostics. Child stdout, stderr, connection strings and environment values stay out of the envelope.

Node version support remains 22.16+ in major 22 or 24.14+ in major 24. A missing Python or MCP SDK is reported, not installed automatically. From a Python-only environment, run `python3 -I /absolute/path/to/aisn_read.py environment` (a copy of this standalone file is sufficient). `probe` performs live read-only RPC, only when network access is authorized.

## Explicit live diagnostics

Select the network route only when the operator has authorized the destination and the host permits the transport.

```sh
node scripts/runtime-check.mjs --live-read-only --route node
node scripts/runtime-check.mjs --live-read-only --route python
node scripts/runtime-check.mjs --live-read-only --route both
node scripts/runtime-check.mjs --live-read-only --route node --sponsor-health
```

Both routes use the approved `AISN_RPC_URL` or the public Devnet default. Each tries `getGenesisHash` first. Only the exact Devnet genesis allows one `getAccountInfo` for the pinned AISN SELF_TEST program, using `finalized` and a zero-length data slice. A successful result verifies the program account is executable and owned by the upgradeable loader. Bytecode or ELF attestation is outside this check. `both` selects two independent checks. Each reports its own evidence and transport failures without retries, redirects or a fallback route.

| Route | Request budget | Response cap | Time budget |
| --- | ---: | ---: | --- |
| Node | 2 RPC calls | 64 KiB per response | 8 seconds per request, 19 seconds for the child |
| Python | 2 RPC calls | 64 KiB per response | 8-second socket I/O timeout, 25 seconds for the child |
| Sponsor health | 1 GET | 16 KiB | 8 seconds for the request, 11 seconds for the child |

The Node helper uses `node:https` with a dedicated agent and TLS certificate and hostname verification. Python runs the existing standalone `probe` with `-I` and keeps [its CONNECT and TLS rules](wp04-compat.md#direct-tls-and-explicit-http-connect-proxy). A verified Python result requires the matching client envelope, exit 0, the exact two-method trace, the pinned program and `finalized` evidence. The wrapper bounds live child output to 16 KiB and reports only the authorized method trace and projected facts.

### Transport and trust

With no configured proxy, the default is direct HTTPS. When proxy configuration exists, Node requires `NODE_USE_ENV_PROXY=1` and Python requires `AISN_PYTHON_USE_ENV_PROXY=1` for the respective route. The operator-approved HTTPS proxy binding comes from `HTTPS_PROXY` or `https_proxy`. Both spellings must agree when present. `HTTP_PROXY` and `ALL_PROXY` can signal that direct access should be blocked, but they supply no HTTPS hop for these diagnostics. Each live child receives only its selected RPC binding, proxy settings and supported trust variables in addition to the basic OS environment. The health child receives no `AISN_RPC_URL`.

The Node route uses the documented built-in `Agent` proxy option, available in Node 22.21+ or 24.5+. The project accepts Node 24 from 24.14 onward. Node 22.16 can run direct Node diagnostics and offline checks. Selected proxy mode on Node 22.16 reports `PROXY_RUNTIME_UNSUPPORTED` before connecting. The Node route supports unauthenticated `http://` CONNECT proxies. Other schemes and authenticated proxies report `PROXY_UNSUPPORTED`. [Node 22.21 documentation](https://nodejs.org/download/release/v22.21.0/docs/api/http.html#built-in-proxy-support) · [Node 24 documentation](https://nodejs.org/docs/latest-v24.x/api/http.html#built-in-proxy-support)

Node checks `NO_PROXY` and `no_proxy` for equality when both are set, then evaluates the selected destination before using the proxy. Comma-separated entries can include `*`, DNS names or suffixes, IP literals, IP ranges and CIDR prefixes. DNS exclusions also cover subdomains. A named or bracketed IP entry may specify a port. IP and range checks apply to literal destination addresses without resolving DNS. A matching entry produces `PROXY_BYPASS_CONFLICT`. Unrecognized rules produce `PROXY_CONFIG_INVALID`. Python validates its own exclusion syntax before issuing RPC. A supplied Node extra CA must have been loaded by Node. Python checks access to its configured cert file or directory and uses its regular TLS trust setup. TLS certificate failures are reported separately from unavailable connections.

### Sponsor evidence and exit status

`--sponsor-health` explicitly selects one GET to the pinned public Sponsor `/health` endpoint. A Python RPC selection can include this flag when the separately checked Node transport is available. The response is checked for AISN Sponsor, EXP-002 and `solana-devnet`. Only recognized `online` or `disabled` status, `configured` or `disabled` funding, and the reported journal and RPC readiness indicators appear in `health`. Unrecognized optional indicators are `null`. The offline `admission_window` comes from the pinned local manifest and clock as `no_deadline` (sentinel zero), `before_stop`, `expired` or `unknown`. A successful GET reports service health only. Admission, grants, balances, solvency, deployment integrity and identity are outside the check.

| Exit | Meaning |
| ---: | --- |
| 0 | All selected checks passed. |
| 2 | An optional runtime, live prerequisite or service was unavailable. Network denials, rate limits, timeouts and disabled Sponsor health are unavailable outcomes. |
| 1 | Invalid flags, a failed smoke or live check, invalid or conflicting settings, a TLS verification failure, wrong network or unsafe response. |

`live` records `not_requested`, `pass`, `unavailable` or `fail` per route. `attempted: false` means no probe was attempted. `attempted: null` means a hard child deadline, output overflow or unusable envelope prevents confirming the attempt. RPC counts and GET counts are `null` in that case. `network_tested` becomes true only when at least one route reports an attempt. A `finalized` commitment describes the second RPC request; verify `program_executable` and `state` for its outcome. Local configuration conflicts are still visible during an offline run. Missing live prerequisites affect exit status only when their route is requested.

The result describes this run, with `agent_platform_verified: false`, `live_writes: false` and `telemetry: off`. Platforms without Node or subprocess support can use the Python command independently where available.

### Native Windows / PowerShell (candidate, not yet validated)

Use a native source copy, not WSL paths, and authorized Node and npm installations. From repository root:

```powershell
npm.cmd ci --ignore-scripts --no-audit --no-fund
npm.cmd run build
node .\scripts\runtime-check.mjs
node .\aisn protocol_info
py -3 -I .\clients\python\aisn_read.py environment
```

For local MCP use the native absolute Node executable and absolute path to `packages/mcp/server.mjs` in the host's supported stdio configuration. JSON paths need escaped backslashes or forward slashes. Check host support before installing/configuring anything. Native Windows wallet creation/signing is not supported by the existing secure POSIX storage implementation; use WSL or another supported authorized environment for those operations. Do not work around file permissions.

## Acceptance matrix

| Environment | Recorded acceptance evidence |
|---|---|
| WSL Node 24.14.0 | 55 Gateway tests, 20 Funding tests, 3 Web3.js wire checks; prior finalized local self-test |
| WSL Python 3.12.3 | 12 offline tests, live probe and account header through public Devnet RPC |
| Linux Node 22 | Offline core subset; full MCP requires pinned SDK |
| Linux Python 3.13 | Offline tests; not a separate live RPC result |
| Native Windows / macOS | Not yet tested |
| ChatGPT Work | WP10.1D limited diagnostics passed on Node 24.22.3 and Python 3.12.16 with approved Devnet access. [Review](https://github.com/Sedoff726/aisn-agent-gateway/pull/4) |
| Other agent hosts | Check local execution and authorized access separately. |
| Browser-only | Evidence/docs route, no claim of tool execution |

