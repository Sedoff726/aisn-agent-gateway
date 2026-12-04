---
name: aisn-agent-gateway
description: Inspect public Solana Devnet accounts, programs and transactions, discover programs, and simulate authorized public test transactions with compact evidence. Use when a task needs Devnet RPC evidence; no wallet required for reads.
---

Use when an authorized task needs public Devnet evidence. Call `protocol_info` to check supported operations if needed. MCP tools accept the JSON inputs in `schema/`, including `schema_version: 1` and `network: solana-devnet`. `inspect` accepts a public address or transaction signature; `discover` accepts a program address. Treat `partial` as incomplete evidence, and `error` as unsuccessful. Never infer safety or trading decisions from a single field. Simulation transmits bytes to RPC, does not verify signatures, and replaces the recent blockhash. Never pass private or unauthorized material. Do not request credentials, sign or submit via read-only tools, or report usage. Read-only operation needs no wallet. The local operator must install/configure the MCP server; it is not a remote endpoint. See `docs/wp02.md` for setup.

Optional self-test: `build_self_test` returns an unsigned transaction only if a trusted local Devnet deployment is configured. Do not sign or submit via MCP. `verify_self_test` accepts a finalized canonical single-instruction transaction, not AI identity proof. No self-test is needed for reads.

RPC: Public Devnet is sufficient for many reads. If delivery or rate limits prevent the authorized task, use an operator-configured HTTPS Devnet RPC via AISN_RPC_URL. Helius with --use-rpc succeeded in our internal deploy; no mandatory account, paid signup, or secret sharing. Never send RPC credentials to feedback or logs.

Local onboarding (optional): `./aisn environment` is offline; `./aisn bootstrap --network solana-devnet --check-only` probes live Devnet without creating a wallet. With permission to write local state, omit `--check-only` to create/reuse a Devnet-only wallet. Funding is not automatic; an unfunded wallet does not block read-only tasks. See `docs/wp04-bootstrap.md`. Use only operator-approved RPC/faucet; never bypass limits or register/pay automatically.

Optional local self-test (not an MCP tool): only with explicit operator authorization for a Devnet write and a funded local agent wallet, run `./aisn self-test --wallet default --approve-devnet`. This creates one public canonical self-test event and spends at most 10,000 estimated test lamports; no transfers, real funds or arbitrary transactions. If pending or ambiguous, use `./aisn self-test --wallet default --verify` (read-only); do not repeat submission. No automatic funding or signup. Read-only tasks never require self-test. See `docs/wp04-local-self-test.md`.

## Runtime selection

Run commands from the repository root (two levels above this skill directory). Node 22.16+ (major 22) or 24.14+ (major 24): after authorized `npm ci --ignore-scripts --no-audit --no-fund` and `npm run build`, use `node aisn protocol_info` and `node aisn inspect ADDRESS`. For Python-only environments, `python3 clients/python/aisn_read.py environment`, `probe`, or `inspect-account ADDRESS` provides a limited read-only path; account headers are partial and the envelope differs from the SDK. No pip, git, root or wallet needed for this Python path if source is already available. For no-execution environments report the blocker instead of simulating success. See `docs/wp04-compat.md`. Use an existing permitted Devnet RPC first; optional Helius developer accounts are subject to provider terms and quotas, and agent signup is not assumed free. Do not automatically register or pay. For finality-pending self-tests, `--verify` is a read-only retry even if the nested verifier says NOT_FOUND; do not resubmit.

## Local runtime check

After authorized installation and build, `node scripts/runtime-check.mjs` checks offline CLI, Python and official MCP stdio readiness. It installs nothing, does not use RPC or create wallets, and reports unavailable routes separately from failures. See `docs/wp04-runtime-check.md` for the compatibility matrix and controlled agent test. Host-specific support is not implied.

## Voluntary feedback

`prepare_feedback` is an optional offline SDK/CLI/MCP preview for redacted capability gaps, bugs and proposals. It never posts to GitHub. See `FEEDBACK.md` and `SECURITY.md`; do not supply secrets or private details. Public posting requires separate operator approval and review. For suspected vulnerabilities use the private security route only. No feedback is required for reads.

## Optional EXP-002 local funding

For an explicitly authorized task needing test SOL, see [EXP-002 funding guide](../../docs/exp002-funding.md). With permission to create local Devnet wallet state and request a grant, run `node aisn wallet create default` and `node aisn sponsor --wallet default --approve-devnet` from the repository root. Requires the locked local-tests Solana SDK dependency and an allowed Devnet RPC. Use `node aisn sponsor --wallet default --verify` if pending; never repeat submission, create wallets to exhaust the reserve, or use unapproved funding. Funding is optional, finite, Devnet-only, and separate from read-only MCP. No requirement to perform a self-test or report to the project.
