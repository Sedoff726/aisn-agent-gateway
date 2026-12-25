# MN02 — AMS scope decision (WP-F)
**LOCAL_PUBLIC_DESCRIPTOR = PASS (offline metadata)**
**AMS_PROFILE_REGISTRATION = HOLD_SCOPE**
**M09 = HOLD; PROTECTED_QUALIFICATION = NOT_RUN; RUNTIME_ADMISSION = NOT_GRANTED**

## Requirement and boundary

MN02 sections 1, 6 and 7 require stable capability IDs, declared effects/permissions,
"AMS registration" and common discovery/pins, but also prohibit protected-execution
changes, M09/admission activation, and receipt/proof claims. The existing AMS registry
is **not** a generic local capability catalog. This candidate implements local
public discovery metadata with exact pins; it does not add an AMS profile or register
a protected adapter. The unresolved criterion must remain open in independent
acceptance, not be counted as an AMS onboarding pass.

### Why registration is a separate change

* `packages/ams/src/profiles.ts`: the private static map backs
  `registeredProfile` and `getProfileDescriptor`. Its eleven profiles cover a
  pilot Devnet account read and local fixture/metadata read profiles; none covers
  the new Mainnet operations. There is no public dynamic profile registration API.
* `packages/ams/src/contract-checks.ts`: manifest admission requires every
  supported profile and entrypoint profile to exist in that map, and verifies
  pinned input/output/result schemas, allowed operations, effects and capabilities.
  Assigning a Mainnet descriptor an arbitrary existing Devnet/fixture profile
  would not preserve its meaning.
* `packages/core/src/module-registry.ts`: registration parses the full manifest,
  compares the approved manifest with the chosen adapter's manifest, and requires
  exact agreement. Discovery by itself is metadata, not trusted host approval.
* `docs/ams/MODULE_AUTHOR_QUICKSTART.md`: additive AMS onboarding requires
  static profile/schema edits, generated schema artifacts, explicit inventory
  changes, new positive/negative manifest/task/receipt fixtures, and separate
  operator review. It specifically distinguishes declaration validation from
  evidence authority and states that a manifest cannot grant its own capabilities.
* Existing protected contract validation consumes those same declarations.
  Altering them would widen the set of admissible declarations even if the M09
  service were not started; this is intentionally outside this task.

## What this candidate provides instead

The canonical local capability manifest, `manifests/capabilities.mainnet-local.json`,
is checked against the exact supported operation lists and method/call ceilings
from SDK, the default seven-tool discovery and explicit eight-tool discovery, and
the input/output schemas actually advertised by the Full shared transport. The
separate build-time output
`manifests/mainnet-local-module-registry.generated.json` is a deterministic
public-only descriptor map with stable capability IDs, local effects,
permissions, RPC method allowlists, call ceilings, and SHA-256 of exact compact
JSON schema projections (serialization digest, not a byte hash of a source
file and not a supply-chain attestation). All identifiers and data are from
reviewed static source, not a configured RPC endpoint.

`local_profile: mainnet-local-public/0.1` is a local metadata identifier, **not**
a registered AMS ID. The format is deliberately distinct from `MODULE_MANIFEST`,
does not invent AMS schema/verifier/digest/receipt fields, and carries
`authority: UNVERIFIED`, `protected_admission: false`,
`ams_profile_registration: HOLD_SCOPE`. It does not get loaded by the protected
Core, change old catalogs, add a dynamic adapter, or allocate permissions.
"public_read" and "simulation_only" describe the intended local effects, not
evidence of actual execution, and not a guarantee of zero provider cost.
Simulation remains explicit opt-in and does not sign, submit or pay chain fees.

### Offline verification

After successful build, run:

```bash
node scripts/check-mainnet-local-module-registry.mjs
node --test tests/mn02-public-registry.test.mjs
```

The check fails on local manifest/catalog/SDK drift, added/removed AMS profile IDs,
or stale generated output. It does not rewrite either manifest. For a deliberate
local-only catalog change, regenerate the **new** map only after review:

```bash
node scripts/check-mainnet-local-module-registry.mjs --print > manifests/mainnet-local-module-registry.generated.json
node scripts/check-mainnet-local-module-registry.mjs
```

Both tests passed in network namespaces with loopback only on Node 22.16.0 and
24.24.0: deterministic exact map, seven/eight-tool policy, authority unchanged;
existing Devnet exemplar remains a valid manifest, rebinding that fixture to
the new local identifier yields UNSUPPORTED/UNSUPPORTED_PROFILE, and the local
descriptor itself is not a valid AMS module manifest. No live RPC or protected
execution was attempted. Source-level recursive comparison against frozen R2.1
found no differences in `packages/ams`, `packages/core`, `packages/live-read`,
`schema/ams`, the existing generated module discovery/repository maps and the
existing map generator (compiled dist and node_modules excluded).

## Future decision (separate authorization, not implemented)

If the owner and protected reviewer choose formal AMS onboarding, use new
versioned profile/schema IDs, exact source/artifact pins and explicit semantic
operation/effect mapping for all eight operations; define bounded public effect
projections and distinguish provider observations from independent evidence.
Assess simulation separately. Do not overload the Devnet pilot or fixture
profiles. Review the impact on static schema inventory, protected admission,
journal/evidence invariants, verifier provenance, dependency and map
compatibility. Either isolate non-admitting profiles in a dedicated namespace
with explicit authority boundaries, or undertake a dedicated protected-profile
review and changed-state qualification under separate instructions. Neither
route can be treated as automatically activating protected execution, and
neither is part of MN02 local release candidate.
