# M08.3a — SPL Token Mint fixture adapter

Private candidate on owner-accepted M08.2. New module
`solana.token.mint.fixture.inspect`, profile `spl-token-mint-fixture/0.1`.
Calls the existing SDK inspect with a fixed in-process transport, exact ordered
getGenesisHash and getAccountInfo bodies, no retry and zero external RPC.
Host-selected target is separately pinned: an account response does not itself
identify the requested address. The input also binds the exact transaction-free
account response bytes by SHA-256. The adapter retains the exact fixture response
and canonical local result, and enforces the declared LOCAL effect, payload and
deadline. The output preserves u64 supply and lamports as strings, nullable mint
and freeze authorities, decimals, initialized flag, exact slot and owner.

Scope: classic SPL Token program, non-executable parsed mint, 82-byte layout.
Token accounts, multisig, Token-2022/extensions, executable programs, other owners
and unsupported/partial results are excluded. This is a local synthetic replay,
not a real-chain read, independently authenticated evidence or deployment.
The result remains UNVERIFIED_RESULT, authority UNVERIFIED. The LOCAL effect is
not two observed live RPC effects; simulated_rpc_calls=2, external_rpc_calls=0.
No independent verifier or coverage for this profile yet. SDK/CLI/MCP, Core,
Broker, existing Inspector, Evidence Engine and prior individual schema pins
are unchanged. A future live path requires its own approved profile, witnessed
RPC, correlated result and host qualification.

Build and run the existing reference vertical and tests/token-mint-module.test.mjs.
Next M08.3b: separate classic token account profile; program/transaction profiles
and Token-2022 are deliberately deferred. No privileges accrue from discovery.
