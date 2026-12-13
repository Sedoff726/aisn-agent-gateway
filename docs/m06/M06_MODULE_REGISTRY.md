# M06.2 — Operator-approved module catalog (candidate v0.1)

## Boundary and API

M06.1 owner WSL acceptance reported `M06.1 TESTS PASS; protected qualification NOT_RUN; authority UNVERIFIED`. The new baseline pins that exact source snapshot, not any public main or unrelated checkout.

`createApprovedModuleRegistry(registrations)` is a **trusted host setup** API in `#aisn/core`. It receives a finite explicit list of independently operator-approved full AMS manifests and already selected `ModuleAdapter` objects. It parses both manifests through existing AMS validation, compares exact identity (ID, version, digest and digest scope) and the entire approved manifest, and rejects duplicate module IDs including different versions. It snapshots the validated manifest and selected execute function. No dynamic loading, external raw input, semantic version ranges, fallback, grants, new dispatcher, network, or verifier.

```ts
const registry = createApprovedModuleRegistry([
  { approvedManifest: reviewedInspectorManifest, adapter: inspectorAdapter },
  { approvedManifest: reviewedFixtureManifest, adapter: fixtureAdapter },
]);
// Metadata may be exported by the host after review of approved public labels.
const discovery = registry.discovery;
// Trusted host keeps core and ApprovedRun separately from caller/discovery.
const candidate = await registry.core.run(callerRequest, issuedApprovedRun);
```

The operator must supply independent approved data, not derive approvals from caller payloads or unreviewed adapters. The manifest digest is a declared, exact source/artifact **pin**, not an independent measurement of loaded JavaScript or a supply-chain attestation; M07 will address provenance/measurement. The actual approved adapter and execution environment must be selected by the operator. Do not pass an arbitrary module, Proxy or untrusted executable into this trusted host API. `admitRaw` remains unsupported for external bytes. Discovery is not a permission grant or receipt. `authority` stays `UNVERIFIED`.

## Discovery and routing

- Stable lexical order of module IDs and all set-like metadata lists; deeply frozen projection, exact same bytes on repeated JSON serialization and reordered registrations. The projection deliberately includes only module identity, schema version, type, supported profiles, entrypoints with pinned input/output schemas, declared effects, evidence kinds, capabilities/permissions and operations. Profile-wide required effects/prerequisites are available via AMS `getProfileDescriptor` (not a module grant).
- Omit free-form descriptions, private policy refs, boundaries, source/destination configuration, dependencies, verifier/retention, provenance and implementation references. IDs/digests in the allowlist are operator-reviewed public metadata; do not encode secrets in IDs. No auto-publication; external public export is M06.4.
- `registry.core` is the unchanged `createCore` router using selected frozen adapters. Every run still requires independently issued `ApprovedRun` with exact manifest, task, START, binding, source policy and deadline. Discovery has no execute or administration handles. One version for each ID per registry; no semver selection or silent fallback. Existing `createCore` callers retain their old API and insertion order. Legacy SDK/transport/MCP discovery is unchanged, including zero RPC `protocol_info`.
- Registration throws `ModuleRegistryError` with typed existing AMS reason codes or `APPROVAL_MISMATCH`. Identity mismatch -> `MODULE_MISMATCH`; otherwise exact manifest mismatch -> `APPROVAL_MISMATCH`; duplicates -> `DUPLICATE_ID`; unregistered profiles/schema refs/invalid permission/effect/getter -> existing typed failure. Error messages contain codes only, not configuration values. Runtime candidate failures remain existing Core results.

## Conformance and remaining scope

`tests/module-registry.test.mjs`: deterministic discovery and nested immutability; exact pins, duplicate versions, capability/effect/profile/schema rejection; accessor and malformed data rejection; redacted metadata and no invocation; both existing fixtures through same Core in parallel and negative run/profile/version/digest/operator mismatches without dispatch. Run `npm run build && node --test tests/module-registry.test.mjs`. The complete guard repeats historic ordinary suites. No new runtime dependencies, AMS schema changes, protected journal or Evidence Engine changes. No privileged qualification, new agent execution, live Devnet or production operation. M06.3 adds the actual new independent fixture and MDK; M06.4 adds deterministic repository map/export; M06.5 adapts and integrates reference modules.
