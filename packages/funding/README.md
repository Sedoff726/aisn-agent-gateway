# Optional Devnet funding

Read-only tasks need no wallet or funding. Use an authorized faucet or voluntary Devnet transfer if required. No real funds, automated registration, quota bypass or automatic retries. Funding availability is not guaranteed. The CDP and authorized RPC adapters are offline-tested, not live-verified. Public Solana RPC is not used for airdrop writes. Check provider terms before using any funding option.

`node aisn funding help` lists supported commands. `doctor ADDRESS` checks a public address; `pools` inspects candidate third-party PoW pools (requires pinned local Web3.js dependencies). Live PoW claims are disabled in this distribution; pool eligibility is not a guarantee of reward. The source retains isolated fixture-tested PoW logic for review, not a supported execution route.

See [Bootstrap](../../docs/wp04-bootstrap.md) for permitted provider configuration and explicit approval. Never share credentials or wallet files. A pending funding journal is a local guard; reconcile the transaction and provider outcome before considering any further request. `node aisn funding verify SIGNATURE ADDRESS` checks finalized credit evidence, not provider identity.
