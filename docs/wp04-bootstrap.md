# Local wallet and funding setup

Run from the installed repository on Linux/WSL. Wallet creation uses no additional npm dependencies: wallet creation uses Node's Ed25519 crypto. Node 22.16+ (22.x) or 24.14+ (24.x) is the accepted baseline. The launcher is not globally installed and needs no root. The full Gateway still requires its existing build and MCP dependencies; bootstrap itself does not need Solana CLI, Rust or Web3.js. Other OS/runtime compatibility has not been established.

```sh
./aisn environment
./aisn bootstrap --network solana-devnet --check-only
./aisn bootstrap --network solana-devnet
./aisn wallet list
./aisn wallet balance default
./aisn protocol_info
```

Optional for the current shell only: `export PATH="$PWD:$PATH"` (run in the trusted repository root), then `aisn bootstrap --network solana-devnet`.

`environment` checks local executable availability, module resolution and build presence, not execution or network accessibility. `bootstrap` validates the Devnet genesis, finalized executable program metadata and finalized wallet balance. It creates/reuses the default local test wallet unless `--check-only`; optional `--wallet NAME` selects a named wallet. `wallet create [NAME]` is local only. No private key is printed. No automatic funding; no signing or self-test submission in these commands. Read-only operations are usable without SOL or a wallet. The check does not attest current program byte integrity, all RPC methods, or actual transaction delivery.

Wallet files: `~/.config/aisn/agent-wallets/devnet/NAME.keypair.json`, standard Solana 64-byte array, POSIX 0600; private directories 0700. They are separate from deployment keys under `~/.config/aisn/devnet/`. These are unencrypted test keys, readable by processes running as the same OS user, not a sandbox boundary or production wallet. Never reuse on Mainnet or export, share, or commit these files. Import, export and deletion commands are not supported. `--check-only` does not write files; local generation may succeed even when RPC is unavailable.

A trusted operator can configure `AISN_RPC_URL` with an HTTPS Devnet endpoint via local environment. Helius is optional; its free account may be created by the operator under provider terms. No automated registration or subscription; never pass credentials in arguments, URLs in logs, or feedback. Public RPC remains the default. `bootstrap` prints only provider class (public/helius/custom), no URL or secret. Direct legacy Gateway commands keep their existing interface.

Funding target: 1,000,000 lamports (0.001 test SOL) is a conservative onboarding target, not an exact fee requirement. When balance is below target the response is `partial`; `read_only_ready` indicates a built Gateway plus validated RPC/program metadata, `self_test_funding_ready` indicates target met, not a guarantee of successful signing/submission. Exit 0 = target met and read-only-ready; 2 = partial; 1 = error. `environment`/wallet local commands use 0 or 1. No telemetry.

If an operator has a **permitted free Devnet faucet** with an explicit approval, choose exactly one:

```sh
# Configure CDP_API_KEY_ID and CDP_API_KEY_SECRET securely first.
./aisn bootstrap --network solana-devnet --funding cdp --approve-funding
# Or configure AISN_FUNDING_RPC with a provider that explicitly permits free requestAirdrop.
./aisn bootstrap --network solana-devnet --funding rpc --approve-funding
```

The funding adapter makes at most one request, exact finalized credit verification, no automatic retry. Same per-provider pending journal as `aisn funding` under `~/.config/aisn/devnet/`. A journal remains even after success; review the actual previous transaction and provider limits before any deliberate new request. Do not delete blindly or switch providers to bypass limits. CDP live funding is unverified; public Solana RPC airdrop is excluded. Live PoW claims are disabled in this release. Manual transfer or official faucet is a valid alternative. A zero-balance wallet is not an error in itself.

The seven SDK/MCP tools never sign or submit. The separate local [self-test command](wp04-local-self-test.md) requires explicit approval. Do not infer AI identity from a wallet or transaction.
