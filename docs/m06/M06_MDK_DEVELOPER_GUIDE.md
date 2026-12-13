# AISN Module Development Kit (MDK) — M06.3b

Private candidate; M06.3a owner WSL acceptance reported `M06.3a TESTS PASS; protected qualification NOT_RUN; authority UNVERIFIED`. The complete local vertical slice now has a third independent reference profile, the explicit host registry and a reproducible starter workflow. It is not a loader, marketplace, approval system or arbitrary agent sandbox.

## Quickstart: create a local synthetic module

Use the locked root dependencies and supported Node runtime. Work in a **disposable development copy** of the repository; the accepted AISN Next patch guard rejects unapproved source additions by design. Run from that copy's root:

```bash
npm run build
npm run mdk -- scaffold my-catalog
node packages/modules/my-catalog/fixture.mjs --check
node packages/modules/my-catalog/fixture.mjs --describe
node node_modules/typescript/bin/tsc -p packages/modules/my-catalog
node scripts/mdk.mjs build-check my-catalog
# Review the capture; independently retain its sha256.
node packages/modules/my-catalog/demo.mjs --run --build-sha256 REVIEWED_BUILD_SHA256
```

`scaffold` is a filesystem-only action. It accepts a lowercase ASCII slug (letters/digits, single hyphens, first character a letter, length 1–40). Target is exactly `packages/modules/<slug>`; an existing directory/file/symlink is refused, no overwrite or dynamic code execution. It copies the reviewed local catalog adapter shape and TypeScript config, assigns module ID `fixture.mdk.<slug>.lookup`, and writes a fixed source SHA-256 pin, fixture configuration, explicit demo and README. It registers nothing, runs nothing, changes no root files, and installs no packages. If an I/O failure leaves a partial new folder, review it manually; no automatic deletion.

`fixture.mjs --check` validates the source pin, existing profile schema refs, manifest, contract, exact START/binding and caller input through AMS and Core admission. It does **not** import the adapter and works before adapter compilation (root AMS/Core must be built). `--describe` renders deterministic sample manifest, contract, START, request and profile metadata; all are synthetic, no credentials. Check failures stop with bounded reason codes; no raw external JSON admission. An edited source must be reviewed and its fixed `APPROVED_SOURCE_SHA256` deliberately updated by the operator; no automatic repinning. A source pin does not measure compiled artifacts or prove provenance.

The `tsc` command builds only the selected module using the locked local toolchain. The build-check inventory must be independently reviewed after the build. The generated demo requires --run and the retained build pin, validates the source and build before loading the measured entry bytes, constructs a static operator fixture, and registers it using `createApprovedModuleRegistry`; existing `Core.run` checks the issued approval. This is a trusted reviewed sample only, not a way to run arbitrary third-party code. Expected result is `UNVERIFIED_RESULT`, item-alpha, 7 units, three synthetic observations, zero production operations. The user/agent does not get signer, journal, verifier or admin handles from the registry/discovery or the adapter's public interface.

## Anatomy of a module

| File | Purpose |
|---|---|
| `src/index.ts` | Explicit `ModuleAdapter`; domain logic, exact input/profile checks, scoped operation, typed errors, bounded payload/deadline, synthetic observations |
| `tsconfig.json` | Independent strict TS build using existing root settings |
| `fixture.mjs` | Source pin, supported profile, synthetic manifest/contract/START/request and check/describe |
| `demo.mjs` | Explicit reviewed host registration and local synthetic run |
| `README.md` | Commands and boundaries |

Use the existing profile only when it matches the intended semantics. For new input/output shapes or declared effects, follow [AMS module author quickstart](../ams/MODULE_AUTHOR_QUICKSTART.md): reviewed new profile, new schema IDs, portable schema registration, regenerate with `scripts/generate-ams-schemas.mjs --write`, rebuild and `--check`, conformance, operator approval. Do not silently change old profile IDs/digest pins. See [catalog fixture](M06_MDK_CATALOG_FIXTURE.md) for a concrete new profile; [registry](M06_MODULE_REGISTRY.md) for static host registration. The legacy fixture-record and Inspector remain reference examples.

The starter implements one local read, so no external resource to clean up. Other modules need explicit scoped ports, cleanup behavior, operation budget, deadline, declared allowed side effects, bounded error details and deterministic fixtures. Do not expose keys/credentials or private telemetry by default. A module manifest is not a capability grant. For new real sources, approved adapter selection, provenance, independent observations and profile-aware trusted evaluation are separate work. The current evidence engine does not cover the new catalog profile for authoritative evaluation; local results remain `UNVERIFIED`, no trusted receipt/verdict. External code and arbitrary inputs remain unsupported for protected execution.

## Quality gate

```bash
npm run build
node --test tests/mdk-scaffold.test.mjs tests/mdk-catalog.test.mjs tests/module-registry.test.mjs
node scripts/generate-ams-schemas.mjs --check
npm run typecheck
```

Scaffold conformance creates a uniquely named disposable starter, tests invalid/traversal names, existing and symbolic targets, deterministic metadata, no adapter build/import at check time, source-pin mismatch, successful independent build and explicit local registry/run. It deletes only its own test directory in `finally`; no source/core/schema changes. M06.4 will add deterministic repository map/catalog export and read-only drift check; no network discovery, dependency installation or CI publication in this stage. Protected qualification and resource stress remain NOT_RUN.


## Optional local usage measurement (M10.1)

The default commands above are unchanged and do not record usage. An explicit,
per-invocation opt-in can count successful local scaffold and demo events in a
private directory outside the repository. No module ID or network transmission.
See [local usage counters](../m10/M10_1_LOCAL_USAGE.md).

## Optional source package (M10.2)

Export only the reviewed starter's exact five source files with declared
license and rights, then verify the portable package offline. No upload,
registration or publication follows from export. See [module package](../m10/M10_2_MODULE_PACKAGE.md).

## Optional private review proposal (M10.3)

A checked package with an explicit license and exact bundle pin can be
converted offline to an existing Bridge code_patch proposal. See
[private Bridge mapping](../m10/M10_3_CONTRIBUTION_BRIDGE.md). No automatic
submission, publication or registry admission.

## External artifact trust (M10.4)

An accepted Bridge proposal is private review only. The offline
[artifact review contract](../m10/M10_4_ARTIFACT_REVIEW.md) binds exact
built bytes, source, receipt, six review evidence records and separate
reviewer/owner signatures. Local free use is unchanged. No external
module is admitted to managed execution, publication or registry by
this candidate; protected qualification remains NOT_RUN.

## Managed trust policy (M10.5)

Only the future managed external module lane consults the
[operator trust registry](../m10/M10_5_MANAGED_TRUST.md).
Signed monotonic policies revoke artifacts without inspecting user intentions;
local creation, private execution and public tools remain unchanged.
Existing AMS/Core contract checks are reused in a dry-run, not a live grant.

## Full local lifecycle fixture (M10.6)

Run the [offline integration harness](../m10/M10_6_LIFECYCLE_INTEGRATION.md)
in a trusted built checkout to verify the joined local author, private
Bridge, synthetic artifact review and managed trust paths. The test
includes revocation without interference in local module use. It never
qualifies managed external execution or publishes a module.
