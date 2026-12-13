# AMS 0.1 schema and API map

All JSON Schema file names below are in [schema/ams/v0.1](../../schema/ams/v0.1/). The [registry](../../schema/ams/v0.1/registry.json) lists `schema_id`, `schema_version`, URI, file name and SHA-256 over exact generated UTF-8 bytes. The URI form is `urn:aisn:ams:0.1:<schema_id>`. `getSchemaRef(schemaId)` is a lookup for statically registered IDs.

| Schema file | Type | Zod source |
|---|---|---|
| `module-manifest.json` | `ModuleManifest` | `contracts.ts` |
| `task-contract.json` | `TaskContract`, includes coverage mode and boundary/source pairs | `contracts.ts` |
| `trust-profile.json` | `TrustProfile` | `contracts.ts` |
| `task-binding.json` | `TaskBinding` | `primitives.ts` |
| `evidence-ref.json` | `EvidenceRef` | `primitives.ts` |
| `schema-ref.json` | `SchemaRef` | `primitives.ts` |
| `claim.json` | `AgentClaim` | `records.ts` |
| `notice.json` | `Notice` | `records.ts` |
| `witness-event.json` | `WitnessEvent`, embeds `OperationBinding` and `WitnessOutcome` | `records.ts`, `primitives.ts` |
| `coverage.json` | `Coverage` | `records.ts` |
| `receipt.json` | `Receipt` | `records.ts` |
| `verdict.json` | `Verdict` | `records.ts` |
| `start.json` | `StartRecord` | `records.ts` |
| `commit.json` | `CommitRecord` | `records.ts` |
| `task-handle.json` | `TaskHandle` | `records.ts` |
| `task-resolution.json` | `TaskResolution` | `records.ts` |
| `signed-envelope.json` | `SignedEnvelope` | `records.ts` |
| `solana-inspector-input.json` | Profile input | `profiles/specimens.ts` |
| `solana-inspector-result.json` | Profile result | `profiles/specimens.ts` |
| `solana-genesis-result.json` | Genesis result | `profiles/specimens.ts` |
| `fixture-record-input.json` | Profile input | `profiles/specimens.ts` |
| `fixture-record-result.json` | Profile result | `profiles/specimens.ts` |
| `fixture-catalog-input.json` | Profile input | `profiles/catalog.ts` |
| `fixture-catalog-result.json` | Profile result | `profiles/catalog.ts` |
| `protocol-metadata-input.json` | Profile input | `profiles/protocol-info.ts` |
| `protocol-metadata-result.json` | Bounded offline SDK metadata | `profiles/protocol-info.ts` |
| `self-test-fixture-input.json` | Pinned synthetic response and expected identity | `profiles/verify-self-test.ts` |
| `self-test-fixture-result.json` | Local fixture match only | `profiles/verify-self-test.ts` |
| `token-mint-fixture-input.json` | Host-bound synthetic mint response | `profiles/token-mint.ts` |
| `token-mint-fixture-result.json` | Legacy SPL Token mint projection | `profiles/token-mint.ts` |
| `token-account-fixture-input.json` | Host-bound synthetic token account response | `profiles/token-account.ts` |
| `token-account-fixture-result.json` | Legacy SPL Token account projection | `profiles/token-account.ts` |
| `program-fixture-input.json` | Host-bound synthetic Program and ProgramData responses | `profiles/program.ts` |
| `program-fixture-result.json` | Legacy loader-v3 metadata projection | `profiles/program.ts` |
| `transaction-fixture-input.json` | Host-bound synthetic transaction response | `profiles/transaction.ts` |
| `transaction-fixture-result.json` | Legacy bounded transaction summary | `profiles/transaction.ts` |
| `sponsor-status-fixture-input.json` | Host-bound synthetic sponsor status response | `profiles/sponsor-status.ts` |
| `sponsor-status-fixture-result.json` | Legacy unverified sponsor status report | `profiles/sponsor-status.ts` |
| `contribution-status-fixture-input.json` | Host-bound synthetic contribution status response | `profiles/contribution-status.ts` |
| `contribution-status-fixture-result.json` | Unverified contribution review report | `profiles/contribution-status.ts` |

| Path relative to `packages/ams/src/` | Responsibilities |
|---|---|
| `index.ts` | Public entry point and inferred types. Built at `packages/ams/dist/index.js` with declaration files. |
| `schemas.ts`, `schema-digests.generated.ts` | Static schema dispatch and exact artifact digests. |
| `primitives.ts` | Version, IDs, canonical values, references and shared limits. |
| `contracts.ts` | Manifest, task, effects, budget, safety and trust definitions. |
| `records.ts` | Evidence types and distinct lifecycle, verdict, anchor and delivery vocabularies. |
| `reasons.ts` | Static reason definitions and validation issue shape. |
| `profiles.ts`, `profiles/specimens.ts` | Reviewed static profile definitions and profile shapes. |
| `object-boundary.ts`, `validation.ts` | Plain object limits, safe issues, typed parse/dispatch and unsupported raw boundary. |
| `checks.ts`, `contract-checks.ts`, `record-checks.ts` | Semantic checks and pure comparisons between parsed input values. |

| Function | Inputs and output |
|---|---|
| `parseRecord`, `parseMessage` | Ordinary unknown data to `ValidationResult<AmsRecord>`. |
| `parseModuleManifest`, `parseTaskContract` | Ordinary unknown data to the corresponding typed validation result. |
| `parseStandaloneSchema` | ID `task-binding`, `schema-ref`, `evidence-ref` or `trust-profile` and data to validation result. |
| `parseProfileValue` | Registered profile, `"input"` or `"output"`, and data to validation result. |
| `admitRaw` | Any bytes to `UNSUPPORTED / RAW_ADMISSION_UNSUPPORTED`. |
| `validateContractRelations` | Contract then manifest, to comparison issues. |
| `validateBinding` | Expected then actual binding, to mismatch issues. Expected binding determines whether START/effect/operation/attempt fields must match. |
| `validateStartLink`, `validateCommitLink` | START and contract, or COMMIT, START and independently supplied `startDigest`, to consistency issues. |
| `validateReceiptContext`, `validateVerdictRelations` | Receipt and contract plus expected `EffectBinding`, or verdict and contract plus expected `StartedBinding`, to consistency issues. |
| `validateLocalReceiptLink` | Receipt, local success response and contract, to exact attempt, result ref and declared route consistency issues. |
| `validateObservationStart` | Witness event or receipt, independently resolved START and digest, to binding, witness issuer and registered-window consistency issues. |
| `validateWitnessPair`, `validateWitnessSequence` | Compare dispatch/response identities, exact request ref, context and ordered event sequences. |
| `compareEventIdentities` | Expected and observed bounded event IDs to duplicate, missing and unexpected identities or an invalid input result. |

The schema generator is `scripts/generate-ams-schemas.mjs`. Build with `tsconfig.ams.json` from the root script. Existing SDK and transport entry points remain available for independent adapters.
