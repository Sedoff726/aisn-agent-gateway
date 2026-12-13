# M06.4 — Repository Map and offline quality gate

Private candidate. M06.3b owner WSL acceptance reported `M06.3b TESTS PASS; protected qualification NOT_RUN; authority UNVERIFIED`. This map is a build-time inventory of the three explicitly selected synthetic reference modules, **not** a production registry, an approval record, or a claim that arbitrary module execution is safe.

## Files and commands

| File | Audience / content |
|---|---|
| `docs/m06/repository-map.generated.json` | Internal source inventory: module identity, profile, source files and exact SHA-256, source pin algorithm, manifest factory paths, schema files/pins, build config, tests, documentation, tooling and dependency lock/license metadata |
| `manifests/module-discovery.generated.json` | Exportable metadata subset: exact source identity/version, supported profiles, schema refs, entrypoints, declared operations/effects/capabilities/permissions, profile descriptors; no private paths, route config or implementation handles |

From repository root, using the existing locked dependencies:

```bash
npm run build
npm run module-map -- --check
# A maintainer deliberately updates the two generated files after review:
npm run module-map -- --write
npm run module-map -- --check
node --test tests/module-map.test.mjs
```

The generator uses a finite, explicit list of the Inspector, Fixture Record and Catalog Lookup reference sources. It never searches for executable modules, imports an adapter or performs network/RPC calls. The two older synthetic manifests reuse the existing AMS fixture definitions; the third uses the narrow MDK synthetic fixture helper. Their digest is identical to the actual fixture registry source pin; `referenceSourcePin` preserves the old T2 framing algorithm, not a new identity scheme. The shared `describeModuleManifest` API validates through existing AMS and reuses the exact Registry metadata projection without registration or execution. No new manifest grammar or dispatcher. A profile descriptor describes permitted kinds, not a grant. All modules have `SYNTHETIC_REFERENCE` status and `UNVERIFIED` authority; the safe subset is opt-in exportable after review, not published by this command.

`--check` is read-only. It checks generated map bytes, current portable AMS schemas and digest map, consistency of the existing legacy public discovery generator, the explicit source/document/test files, root dependency lock versions and license metadata. `--write` intentionally regenerates only the two map files after these checks; no automatic commit/publish/CI/deploy. Explicit path traversal and symlinks are refused for inventory/output paths, and no private files, `.env`, or arbitrary local state are scanned. The exported subset excludes internal relative paths, private config, source URLs/credentials, policies, boundary IDs, key/role handles, arbitrary descriptions and evidence. The internal map uses only repository-relative reviewed paths; do not export it as a public manifest. IDs are reviewed fixture labels, not secret containers. Legacy SDK/MCP discovery/zero-RPC protocol_info bytes remain unchanged.

## Provenance and limitations

Dependency inventory records the locked root runtime/development dependencies and npm lock package license categories, plus hashes of lock/license/notices. This is a minimal local metadata consistency check, **not** a licensing determination, vulnerability assessment, SBOM or attestation; M07 remains separate. Source hashes are exact byte pins, not measurements of compiled/runtime code. No new dependency or platform introduced. No protected journal/verifier changes, no live Devnet or production operation, no privileged probes. Existing evidence/authority limitations remain unchanged. The conformance test blocks adapter and network imports in an independent child, checks deterministic output and stale output rejection, checks exact parity with the real in-memory fixture registry without executing it, and independently hashes every listed file. No network publisher or CI workflow added.

After adding an approved module, extend the explicitly reviewed reference list and paths, regenerate maps and rerun checks. Do not treat scaffold output or arbitrary executable packages as approved. M06.5 will integrate the reference adapter paths and inventory remaining operations for M08.
