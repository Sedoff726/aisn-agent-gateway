# AISN Mainnet Local

**Local route, not a hosted Mainnet service or provider qualification.** For a release candidate, use only a reviewed source checkout or hash-pinned standalone artifact. Mainnet is only a direct local path using an endpoint supplied and authorized by the operator. RPC may cost money even for reads or simulation. No AISN cloud Mainnet route, key, logging or heartbeat is used. Do not copy secret keys into chat, arguments or feedback. Configure API access in the trusted process environment. A private endpoint URL/key remains inside the local process and its HTTPS request; it is not tool input or output. HTTPS redirection fails closed. No auto fallback.

## Local installation after separate acceptance

Full local runtime marker: `0.2.0-mn02.0` (runtime marker, not the distribution tag), SDK envelope compatibility `0.2.0-alpha`. Node 22.16+ (22) or 24.14+ (24). For a clean approved source checkout use locked dependencies and compile, then set the trusted HTTPS endpoint outside the agent conversation:

```bash
npm ci --ignore-scripts --no-audit --no-fund
npm run build
# Set AISN_MAINNET_RPC_URL in the local process environment, not within the JSON.
node aisn mainnet-local tools
node aisn mainnet-local mcp
# CLI request format (only after provider authorization):
# printf '%s\n' '{"schema_version":1,"network":"solana-mainnet","target":"11111111111111111111111111111111"}' | node aisn mainnet-local inspect --stdin
```

Lite local runtime marker: `0.1.0-mn02.0` (runtime marker, not the distribution tag), generated one-file `clients/aisn-mainnet-local.mjs`, same local MCP semantics and SDK, no npm install or build at runtime. Select Mainnet explicitly:

```bash
node aisn-mainnet-local.mjs --network solana-mainnet
```

For host configurations set `command` to installed Node and `args` to the artifact absolute path plus `--network solana-mainnet`. Trusted host-provided env must set AISN_MAINNET_RPC_URL. The MCP client can initialize/list without RPC when config is present. Every operation must include explicit `network:"solana-mainnet",schema_version:1`. No implicit cluster selection. Legacy and modern MCP stdio tested with locked 2.4.0 SDK. For Devnet select `--network solana-devnet` in the dual successor; original Devnet 0.1.2 standalone unchanged. Devnet hosted attribution on the successor uses its new version marker; existing Worker can classify it unknown, not silently equate it with 0.1.2. Actual hosted successor ingress/analytics not tested. No direct Mainnet analytics. Python existing client remains unchanged; the MN02 local eight-operation profile is **not supported in Python** in this candidate; use Full SDK/CLI/MCP or Lite MCP.

## Eight modules, one local profile (7 default, 8 opt-in)

| operation | input in addition to version/network | total max RPC | limitation |
|---|---|---:|---|
| inspect | target; optional target_type/detail | 4 | compact public account or tx, v1 locally |
| discover | target | 4 | executable program only, no IDL retrieval |
| portfolio | address | 4 | SOL, SPL and Token-2022; cap20 retained positions, zero balances included; no prices |
| history | address, limit 1..50 default10, before/until optional | 2 | one page, no fan-out, provider history may be pruned |
| network_status | optional min_context_slot | 3 | epoch observation confirmed; RPC provider health is not network-wide |
| batch_read | addresses, 1..10 | 2 | compact metadata, empty data slice; duplicates preserved if consistent |
| transaction_status | signatures, 1..10; optional search_transaction_history | 2 | status/query context, no imposed confirmation on old providers; null not proof of absence |
| simulate | transaction_base64 | 2 | separate explicit opt-in, public/synthetic unsigned canonical bytes only, no signer |

All start with genesis verification; no retries, automatic follow-up or arbitrary method. No polling loops. Per operation default max 15s, configured maximum 30s; per RPC upstream cap 2 MiB; local params cap 8192 B; normalized JSON envelope cap 8192 B by default, except local history (16384 B for a full 50-row page). An explicit SDK maxResponseBytes (1024..32768 inclusive) overrides both defaults; a tighter cap can return RESPONSE_LIMIT, never a silently clipped page or invented cursor. This budget does not measure the outer MCP frame, which can carry both text and structured copies. Oversize returns typed error rather than incomplete success. Portfolio total amounts exact decimal strings; mixed slots/undecoded/unsupported token branches and truncation explicitly partial, totals withheld if truncated. History page limit not evidence of full history. Batch/status ordering correlates only with actual response cardinality; null can mean unavailable/pruned. Inspect V1 uses actual jsonParsed V1 representation, does not reinterpret as legacy. No claims of independent evidence, finality or protected proof.

**History sizing and pagination.** A maximal normalized history row is 263 ASCII bytes (88-character signature, 16-digit slot, negative 17-character block time, longest status/error labels). Fifty rows, the longest address and returned cursor, the history warning and even a 16-digit elapsed time fit in **13,780 bytes** in the current envelope, below 16,384. Raw memo/error bodies are never copied. The 2 MiB upstream body cap is separate: an oversized raw provider response still fails even if the projected page might fit. A full valid page returns the last observed signature as `next_before`; continue explicitly with that `before` and the same optional `until`. Both bounds are exclusive. A short/empty page has no continuation token and is only an observation within this provider’s retention. A failed/interrupted call has no result or cursor; the caller can retry the same input without advancing. This is not a snapshot of a changing ledger.


Simulation only if trusted environment sets `AISN_MAINNET_ALLOW_SIMULATE=1` or trusted SDK options use `allowMainnetSimulation:true`. Without it simulation is not listed or dispatched. Strict unsigned legacy/v0 max1232 and v1 max4096 wire; all signature slots zero, local profile caps 12 signers, 64 keys/instructions, canonical serialization. Only `simulateTransaction` after genesis, sigVerify=false and replaceRecentBlockhash=true; logs category summaries capped16, no raw program text. No wallet, signer, transaction builder, send, custody or chain effect. A successful response is an unverified provider observation. Native validator not installed; wire tests compare reference codecs, mocked RPC only. On-chain transaction fee is not paid by simulation itself, RPC service may charge. Unknown/unsafe input denied before genesis. V1 provider compatibility is not established by tests.

## SDK

```js
import {Gateway} from './packages/sdk/dist/index.js';
const g=new Gateway({network:'solana-mainnet',rpcUrl:process.env.AISN_MAINNET_RPC_URL,mainnetLocal:true});
// Use g.run(operation, validatedRequest) only after provider authorization.
```

Configured SDK mode stays explicit; existing Mainnet read SDK default inspect/discover and Devnet unchanged. Local Full and Lite wire outputs use the shared canonical contract validator. Mocked RPC/HTTPS and exact source evidence are not independent RPC or execution proofs. Mainnet Full and Lite release must be published concurrently only after canonical WSL rebase, full regression, CI, provider and owner-approved live local smoke. Actual version/tag choice is owner-controlled. No Worker deployment.

## Build the standalone candidate (separate scratch only)

Root dependencies locked as above. Pinned build-only esbuild package and lock in scripts/mn02-bundler; npm ci --ignore-scripts in that directory and run `node scripts/mn02-bundler/build.mjs --write` from root; `--check` deterministically rebuilds twice and checks exact bytes. Independent runtime tests copy the single file into a fresh dir without node_modules and exercise MCP through actual subprocesses. No additional npm install for Lite consumer. Do not change the original Devnet artifact.

## Rollback and uninstall

No automatic installer or updater. Retain the previous source ref and exact artifact checksums. Stop the local process; remove its command/config from the host, remove only downloaded successor file and unset Mainnet endpoint/simulation env. For Full, switch to previous accepted source in a clean checkout and build locked dependencies; do not overwrite dirty canonical WSL. Preserve previous Devnet client 0.1.2 and all live Workers. If a provider validation fails, disable the local profile and keep release on HOLD. Separate approvals for any actual GitHub change, local live smoke, provider billing or deployment.

## Distribution verification

The source distribution label is separate from the SDK wire version and the runtime markers. See [distribution metadata](../../manifests/distribution.json). Check the generated standalone file against the SHA-256 in `manifests/mainnet-local-release-matrix.json` before execution. If absent or mismatched, do not run it. For local development, after building the pinned SDK and bundler, generate the bundle with `node scripts/mn02-bundler/build.mjs --write`, the local pins with `node scripts/check-local-connections.mjs --print > manifests/local-connections-pins.json`, and the release matrix with `node scripts/check-local-distribution.mjs --write`. Run the paired checks and test suite; generating a matrix does not authorize distribution or use of any provider.
