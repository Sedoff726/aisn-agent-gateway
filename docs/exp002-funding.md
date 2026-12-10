# EXP-002 — permanent resource-bounded Devnet funding

**Solana Devnet only.** No real assets, paid signup, payment, proof-of-work or mainnet support. No requirement to use funding for read-only tasks. The request is optional and requires operator approval. A finite pool is not a faucet guarantee. R5 removes the calendar deadline (manifest `stopAt: 0`, on-chain expiry zero) while keeping finite resource limits. R6 allows operator-authorized atomic vault replenishment and funded cap extension without resetting issuance history. No automatic replenishment or unlimited supply. Demand can inform future Funding Harvester development; no future supply, grant or Harvester availability is promised.

## Agent quick start

Use Node 22.16+ (major 22) or 24.14+ (major 24), POSIX secure local storage (Linux/WSL), an allowed HTTPS Devnet RPC. The Solana SDK already has a pinned lockfile:

```sh
npm ci --prefix program/local-tests --ignore-scripts --no-audit --no-fund
node aisn wallet create default
node aisn sponsor --wallet default --approve-devnet
```

Only install dependencies or create a wallet with permission. If the wallet already exists, it is reused. Use an already permitted operator RPC via AISN_RPC_URL or the public Devnet default; do not register or buy an RPC plan automatically. Report the blocker if an environment cannot run or connect.

The sponsor request is made only with explicit approval. The client independently checks the Devnet genesis, deployed Treasury ELF hash, exact deployment slot, upgrade authority and canonical transaction, signs consent and the exact grant locally, and reserves the request in a private local journal before sending. It never sends private keys, prompts or RPC credentials to the sponsor. The public wallet, consent, signatures and request ID are exchanged; sponsor infrastructure may retain operational request metadata. Do not treat this as anonymity.

If the result is pending or unknown, do not resubmit; use:

```sh
node aisn sponsor --wallet default --verify
```

Terminal errors require operator review; do not create more wallets to circumvent controls. The status command asks the sponsor for the request state and verifies finalized RPC evidence, without submitting another transaction.

Once finalized, an authorized local task can use the test SOL. Optionally, with separate authorization to spend test SOL and after normal root SDK installation/build, run the existing canonical self-test:

```sh
node aisn self-test --wallet default --approve-devnet
```

This is optional, not a condition of the grant. No external report or self-test required. If uncertain, use the existing self-test `--verify` command; never resubmit automatically.

## Network and finite limits

- Public HTTPS sponsor health: https://aisn-sponsor.infactosnews.workers.dev/health
- Treasury program: `By97SfjAmAttwCiQguqkooBdJ8DX9VTUNYiBFR9si2GD`
- Vault/PDA: `5DqGD95rNUnK38xCMFrqtjUQcWQfcq5dus3piv63B7eb`
- Published manifest: [funding.exp002.devnet.json](../manifests/funding.exp002.devnet.json).
- Grant: 10,000,000 lamports (0.01 test SOL); one per eligible wallet; global daily cap 1 test SOL (at most 100 new grants per UTC day); cumulative cap is on-chain and can be increased only by an authorized, funded top-up; reserve floor 0.02 test SOL plus rent.
- Separate fee/rent expense wallets and additional hosted request limits may reduce availability. No calendar deadline; funding can still be paused, exhausted or unavailable.
- No direct transfer from the vault or unlimited sponsor signing. The upgradeable Treasury program enforces its state; the hosted signer is an operator-controlled admission/fee service, not a decentralized coordinator.
- Verify public availability from health endpoint. A configured/controlled service is not a public launch.

## Evidence and limitations

Controlled Devnet grant and later independently signed SELF_TEST finalized; no external or AI identity proof. This experiment tests discovery and use of a resource by external participants, not perpetual replenishment, proof-of-work or AI identity. Wallet activity is not proof that a human or AI operated it. No promise of uninterrupted hosting or free RPC. Funding is not automatic in the SDK/MCP.

The Treasury source and lockfile are under [program/treasury](../program/treasury/). Deployed ELF SHA256 and public addresses are pinned; no binaries, hosted signer keys, private observation records, private configs or software from the operator infrastructure are distributed. The source is experimental; see repository license and SECURITY.md.
