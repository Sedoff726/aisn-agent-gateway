# M08.2 — Verify Self Test: synthetic fixture replay

Private development candidate. M08.1 owner WSL acceptance PASS. Module
`solana.self-test.fixture.verify`, profile `self-test-fixture-verify/0.1`, invokes
the existing SDK verify_self_test unchanged. Fixed synthetic program ID, required
expected signature, signer, challenge and exact SHA-256 of host-selected synthetic
transaction response bytes. The SDK's two request bodies, order, URL, headers,
deadline and no-retry limit are enforced by the in-process fetcher; no network
client or live endpoint is used. Raw fixture bytes are retained and correlated
with the run input digest and result ref. The synthetic genesis reply is fixed.
The single LOCAL effect represents a replay evaluation, not two observed RPC
effects. Simulated RPC count=2, external RPC count=0; no signing or submission.
A matching canonical fixture is UNVERIFIED_RESULT (fixture_match=true), never
an authenticated transaction, proof of identity, receipt or protected verdict.
Neither source digest nor supplied fixture digest attests origin or on-chain reality.
A separate trusted evidence profile and independent observation/verification
qualification are prerequisites for any live verification. Existing public
SDK, CLI and MCP still return their unchanged legacy envelopes.

The reference registry is explicitly selected in a developer fixture; no
automatic admission or external loading. Run the existing reference vertical
and tests/self-test-module.test.mjs after building. M08.3: separate Inspector
profile scope. No production operations, wallets, keys, host-policy or deployment.
