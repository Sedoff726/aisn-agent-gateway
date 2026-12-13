# M08.3b — SPL Token Account fixture adapter

Private candidate on owner-accepted M08.3a. New module
`solana.token.account.fixture.inspect`, profile `spl-token-account-fixture/0.1`.
Reuses the existing SDK inspect with exactly two ordered in-process synthetic
responses (getGenesisHash and getAccountInfo); no retry or external network.
Host-pinned target and exact fixture digest bind the input separately. The
adapter retains fixture bytes and canonical local result, enforces one LOCAL
operation, payload limit and deadline. Output preserves exact u64 amount and
lamports as strings, mint, token owner, decimals, account state, nullable
delegate and close authority, slot and program owner. Token owner is not a
claim of signing authority, and delegate presence is not a spend allowance.

Scope: classic SPL Token program, non-executable parsed account, 165-byte
layout; distinct mint, multisig, Token-2022/extensions and partial results are
excluded. Raw state must agree with the SDK projection and the exact supported
state enum. Synthetic replay is not a live balance read or independent proof.
UNVERIFIED_RESULT, authority UNVERIFIED, protected qualification NOT_RUN.
No modification of SDK/CLI/MCP, Core, Broker, Evidence Engine or prior individual
schema pins. Discovery grants no privileges. Program and transaction profiles
remain separate candidates for later work.

Build and run the reference vertical and tests/token-account-module.test.mjs.
