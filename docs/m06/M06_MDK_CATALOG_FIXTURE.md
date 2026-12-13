# M06.3a — MDK reference fixture and additive AMS profile

Private candidate. M06.2 owner WSL acceptance reported `M06.2 TESTS PASS; protected qualification NOT_RUN; authority UNVERIFIED`. This slice proves actual independent module/profile onboarding before adding scaffold automation in M06.3b.

## Reference module

- Module ID `fixture.catalog.lookup`, version `0.1.0`, profile `fixture-catalog-lookup/0.1`.
- New strict input schema `fixture-catalog-input` (`item_code`) and result schema `fixture-catalog-result` (same input key, bounded `display_name`, nonnegative integer `units_available`). No prior schema ID/digest/bytes changed. Generated registry and digest map extended additively from 22 to 24 entries; inventory assertions explicitly extended, not relaxed. No new AMS version.
- Required effect `catalog.item.observed`, evidence kind `fixture.catalog.item`, operation `catalog.item.read`, category LOCAL, side effect NONE, no prerequisite. Adapter reads a fixed synthetic two-item catalog; no file/HTTP/RPC/credential access during execution.
- Reuses `approvedOperation`, Core admission, in-memory fixture observation port and Module Registry. Valid input maps to candidate output with one reservation, dispatch and response; missing item -> observed `NOT_FOUND`, zero stock remains a valid result, expired deadline/size/denied route fail before dispatch. No retry or external call.
- `packages/mdk/local-fixture.mjs` provides a deliberately narrow build-time synthetic fixture authoring helper for a supported one-op, one-required-effect LOCAL/NONE profile. It builds existing AMS manifest/contract/START/binding with fixed synthetic role IDs and source pin, bounded budget, deny-by-default safety, and reuses `admitRun` for check. It is not a registrar or operator approval service, never reads raw external JSON, never signs, never grants real permissions. Trusted host selects actual adapters/approved manifests independently from caller. Source hash reflects the selected reference source bytes, not runtime measurement; no attestation.

```bash
npm run build
node scripts/generate-ams-schemas.mjs --check
node packages/modules/fixture-catalog/demo.mjs --check
node packages/modules/fixture-catalog/demo.mjs --run
node --test tests/mdk-catalog.test.mjs
```

Expected `--check`: `{"status":"VALID","authority":"UNVERIFIED"}`. Expected `--run`: `UNVERIFIED_RESULT`, item-alpha, 7 units, three observations and zero production operations. This script explicitly composes a trusted fixed synthetic fixture using the existing registry; it accepts no external task parameters or executable code.

## Conformance and limits

Six focused tests cover deterministic manifest/contract/START, exact pins, three separate modules concurrently through the same Core, missing/zero item, foreign input/run, wrong route, payload budget, deadline, malformed output and missing refs. Structural synthetic receipt fixture checks exact schema, input and response binding; it does not create an authoritative receipt. M06.1 generic descriptor conformance now checks all three profiles, historical T1 corpus still checked. Existing protected Evidence Engine is fixture-specific and **does not support this profile for authoritative evaluation**. No protected journal/verifier changes, no arbitrary module runtime, no claim of trusted evidence or runtime security. The adapter returns only candidate values and refs. Profile/schema onboarding follows the operator-controlled build-time path. M06.3b will add the scaffold and end-to-end template conformance; M06.4 map/export and M06.5 reference integration remain separate.
