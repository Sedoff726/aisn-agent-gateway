# WP04-COMPAT B — runtime compatibility and controlled agent acceptance


## Offline readiness check

After authorized installation of pinned dependencies and build, run `node scripts/runtime-check.mjs`. No network calls, installs, wallet creation or writes to the chain. Uses absolute paths for CLI/Python subprocesses and a clean basic OS environment, excluding RPC credentials and injected runtime flags. Runs the existing official MCP stdio test when its SDK is resolvable. Output is one JSON object; child output is not included. Exit 0 = all eight checks pass, 2 = unavailable optional route(s), 1 = a check failed. This is a local smoke test, not a platform certification or network sandbox. It does not establish that an agent can execute subprocesses or access the network in its own runtime.

Node version support remains 22.16+ in major 22 or 24.14+ in major 24. A missing Python or MCP SDK is reported, not installed automatically. From a Python-only environment, run `python3 -I /absolute/path/to/aisn_read.py environment` (a copy of this standalone file is sufficient). `probe` performs live read-only RPC, only when network access is authorized.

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

| Environment | Verified evidence as of this baseline |
|---|---|
| WSL Node 24.14.0 | 55 Gateway tests, 20 Funding tests, 3 Web3.js wire checks; prior finalized local self-test |
| WSL Python 3.12.3 | 12 offline tests, live probe and account header through public Devnet RPC |
| Linux Node 22 | Offline core subset; full MCP requires pinned SDK |
| Linux Python 3.13 | Offline tests; not a separate live RPC result |
| Native Windows / macOS | Not yet tested |
| ChatGPT Work / Codex / Claude Code / Gemini CLI / other hosts | Not yet tested; no claimed official integration |
| Browser-only | Evidence/docs route, no claim of tool execution |

