# M08.3c — Solana Program Inspector fixture adapter

Private candidate on owner-accepted M08.3b. Module
`solana.program.fixture.inspect`, profile `solana-program-fixture/0.1`.
Uses the existing SDK discover with exactly three in-process replies: Devnet
genesis, executable Program account, and a 45-byte ProgramData header slice.
The host pins both addresses separately from the exact digest-bound bundle
of two synthetic account-response JSON texts. The SDK decodes the pointer
from the Program account; the next request must match the pinned ProgramData
address and exact slice. No retry, external RPC or side effect. Only one
approved LOCAL operation is observed.

Scope: loader-v3, 36-byte executable Program, non-executable ProgramData
with valid header, known authority status (present/revoked). Output preserves
both observation slots, deployment slot, lamports, program owner, loader,
ProgramData address and nullable upgrade authority. Different or equal
context slots do not prove an atomic snapshot. IDL unavailable is an explicit
legacy partial result, not a complete interface; other partial outcomes,
unknown loader/authority, malformed data or inconsistent slots are rejected.
No bytecode, IDL, signing authority claim, or live chain verification.
UNVERIFIED_RESULT; authority UNVERIFIED; protected qualification NOT_RUN.
Legacy SDK, CLI, MCP, Core, Broker, Evidence Engine and prior individual
schema pins unchanged.

Build and run the reference vertical and tests/program-module.test.mjs.
