# WP04-COMPAT A — portable read-only entrypoints


## Route selection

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

RPC URL from local `AISN_RPC_URL` or default public Devnet. HTTPS TLS verification, no implicit proxy or redirects, no retries, at most two RPC requests per command, 64 KiB response limit per request, 8-second socket I/O timeout (not a whole-operation deadline). No request URL, credentials or provider-supplied error text in output. Use an external runtime timeout if strict wall-clock limits are required. A public account address may be sent to the chosen provider; provider logs are outside AISN control. Python preserves exact u64 lamports as decimal strings. `data_length` may be null if the provider omits `space`. No full account/transaction parsing, signing, submission, funding or AI identity claim. If these features are needed, use the primary Node Gateway in an authorized environment or report unsupported.

## Local checks

Run `npm run typecheck`, `npm test`, `python3 tests/compat_test.py`, and `node scripts/runtime-check.mjs` after authorized setup. Native Windows and individual agent hosts are not certified.
