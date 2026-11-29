# WP04 local agent self-test (candidate)

Only the local launcher, not the seven SDK/MCP tools, may perform this explicitly authorized action. The agent wallet must already exist and have at least 1,000,000 finalized Devnet lamports (the Bootstrap target, not the actual fee). Operator-approved HTTPS Devnet RPC only; Helius is optional. No new npm dependencies or Solana CLI needed for signing. No real money, automatic faucet, arbitrary transactions, owner key access, transfers or telemetry.

```
./aisn self-test --wallet default --approve-devnet
./aisn self-test --wallet default --verify
```

The first command builds via the existing SDK, verifies the fixed deployment manifest, Devnet genesis, executable program owner, finalized wallet funding, exact one-instruction legacy wire, fee estimate <=10,000 lamports and blockhash height. The local signer only accepts the exact canonical instruction to the fixed program with that wallet as sole signer. The signature and receipt are saved with exclusive creation and fsync before one sendTransaction with preflight and maxRetries=0. The RPC receives signed public test transaction bytes, not keys. Verification uses the existing finalized SDK verifier. The program is upgradeable; this command checks metadata, not a fresh byte-for-byte attestation. RPC is an operator-trusted data source.

Exit 0 means finalized canonical evidence; 2 means submission or verification incomplete; 1 means failure/precondition. The receipt remains at `~/.config/aisn/agent-wallets/devnet/NAME.self-test.json` even after successful verification. One attempt per named wallet in this candidate; a second send is refused, including after a timeout. `--verify` never signs or submits. Do not delete the receipt to force retries; deliberate repeat/reset workflow is not implemented. A failed or expired transaction requires operator review. Never reuse these unencrypted keys on Mainnet.

The receipt classification is not a claim of AI identity or organic use. `protocol_info` signing/submission flags describe the SDK/MCP, not this separate local authorized command.
