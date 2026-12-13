# M08.3d — Solana Transaction Inspector fixture adapter

Private candidate on owner-accepted M08.3c. Module
`solana.transaction.fixture.inspect`, profile `solana-transaction-fixture/0.1`.
Invokes legacy SDK inspect for a host-pinned synthetic signature, with exactly
two in-process replies (Devnet genesis and confirmed getTransaction). Exact
fixture digest and response signature bind the requested target. One approved
LOCAL operation, no external RPC, retry, signing or submission.

Supports legacy and v0 with known metadata, success or failure, fee, slot,
account addresses, signer/writable/source flags, and exact signed lamport
deltas. The AMS projection supports only bounded scalar arrays: account arrays
are index-aligned; outer instruction arrays are index-aligned, inner group
indices refer to outer instruction positions and inner parent indices link
each flattened inner instruction to its group. Max 32 accounts, outer
instructions, inner groups and flattened inner instructions. Oversized or
inconsistent data is rejected, never silently truncated.

Instructions are SDK summaries/discriminators, not complete decoded effects.
Missing inner instructions are explicit UNAVAILABLE, not empty completed
coverage. Token balance changes are explicitly NOT_IMPLEMENTED when nonempty
token balance arrays exist; EMPTY_IN_FIXTURE means both arrays are empty,
not proof of no token transfers. Missing transaction meta or absent token
balance arrays fail closed. Legacy warning/status is preserved; no signature
cryptography, account ownership, chain execution proof or live data claimed.
UNVERIFIED_RESULT; authority UNVERIFIED; protected qualification NOT_RUN.
Legacy SDK/CLI/MCP, Core, Broker, Evidence Engine and prior individual schema
pins are unchanged. Run the synthetic reference vertical and conformance tests.
