# M08.1 — Offline protocol metadata adapter

Private candidate, based on accepted M06.5. The first existing legacy operation now runs
via AMS and the approved local Core registry: `protocol.metadata.info`, profile
`protocol-metadata/0.1`, input `{"network":"solana-devnet"}`.

The adapter calls the actual SDK `Gateway.run("protocol_info", ...)` with a fixed unconfigured
Gateway and a fail-closed fetcher. It projects only bounded fields (network, SDK version,
legacy capability IDs, historical phase, self-test availability, mainnet/signing/submission
flags, telemetry state, RPC count). No nested discovery, arbitrary endpoint or program ID
input. These are legacy declarations, not grants, module IDs, live availability or
deployment evidence. The SDK/CLI/transport and their full legacy envelopes are unchanged.

The M06 synthetic approval builder and in-memory observation capture are reused solely
for a private developer demonstration. One LOCAL metadata read, no external side effect,
one attempt, zero RPC, request/result retained against exact START and contract. The result
is UNVERIFIED_RESULT. Schema pins cover schemas; the source pin covers the adapter source
only, not a measured runtime or transitive SDK attestation. No independent verifier for
this profile, no signed receipt or verdict, no protected qualification. No production API
registration, network, telemetry, wallet, signing or policy changes.

The existing reference vertical now includes the fourth explicitly selected module;
generated discovery and repository map include its locally approved metadata, not
authorization. Reproduce from checkout root using existing pinned dependencies:

    npm run build
    node scripts/generate-ams-schemas.mjs --check
    node scripts/generate-module-map.mjs --check
    node scripts/reference-vertical.mjs --check
    node scripts/reference-vertical.mjs --run
    node --test tests/protocol-info-module.test.mjs

Next: separately scoped fixture-only `verify_self_test`; no live RPC or write privileges.
