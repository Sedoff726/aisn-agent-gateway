import { z } from "zod";
import {
  authority, counter, dataClasses, description, digest, enforcement, identifier, ids, LIMITS,
  moduleIdentity, policyRef, profileId, projection, recordRef, registryPolicy, role,
  runFields, schemaRef, schemaVersion, timestamp, version,
} from "./primitives.js";

const requiredRoles = z.array(role).min(1).max(5);
const trustOrigin = { authority_origin: z.literal("OPERATOR_POLICY"), required_roles: requiredRoles };
export const trustProfile = z.discriminatedUnion("level", [
  z.strictObject({ ...trustOrigin, level: z.literal("L0"), observation: z.literal("SELF_REPORT"), signatures: z.literal("NONE"), lookup: z.literal("NONE"), anchor: z.literal("NONE") }),
  z.strictObject({ ...trustOrigin, level: z.literal("L1"), observation: z.literal("BOUNDED"), signatures: z.literal("NONE"), lookup: z.literal("NONE"), anchor: z.literal("NONE") }),
  z.strictObject({ ...trustOrigin, level: z.literal("L2"), observation: z.literal("BOUNDED"), signatures: z.literal("START_COMMIT"), lookup: z.literal("INDEPENDENT"), anchor: z.literal("NONE") }),
  z.strictObject({ ...trustOrigin, level: z.literal("L3"), observation: z.literal("BOUNDED"), signatures: z.literal("START_COMMIT"), lookup: z.literal("INDEPENDENT"), anchor: z.literal("FINALIZED") }),
]);
export const authorityRequirements = z.strictObject({
  registrar: authority("REGISTRAR"),
  witness: authority("WITNESS"),
  verifier: authority("VERIFIER"),
  reader_principal_id: identifier,
});
export const verifierPin = z.strictObject({ verifier_id: identifier, verifier_version: version, verifier_digest: digest });
export const retention = z.strictObject({
  max_retention_ms: counter.min(1).max(2_592_000_000),
  data_classes: dataClasses,
});
export const operationCategory = z.enum(["RPC", "LOCAL", "DIAGNOSTIC"]);
export const sideEffect = z.enum(["NONE", "CHAIN_WRITE", "TRANSACTION_SIGN", "PUBLICATION", "EXTERNAL_DELIVERY"]);
export const operationDeclaration = z.strictObject({
  operation_kind: identifier,
  category: operationCategory,
  capability_id: identifier,
  side_effect: sideEffect,
});
const effectDeclaration = z.strictObject({
  effect_type: identifier,
  evidence_kind: identifier,
  result_schema: schemaRef,
  operation_kinds: ids.min(1),
});
const entrypoint = z.strictObject({
  entrypoint_id: identifier,
  profile_id: profileId,
  input_schema: schemaRef,
  output_schema: schemaRef,
});
const capability = z.strictObject({
  capability_id: identifier,
  permission_id: identifier,
  boundary_ids: ids.min(1),
});

export const moduleManifest = z.strictObject({
  kind: z.literal("MODULE_MANIFEST"),
  schema_version: schemaVersion,
  module: moduleIdentity,
  module_type: z.enum(["READ_ONLY", "COMPUTE", "EXTERNAL_EFFECT"]),
  description,
  entrypoints: z.array(entrypoint).min(1).max(8),
  effects: z.array(effectDeclaration).min(1).max(32),
  evidence_kinds: ids.min(1),
  capabilities: z.array(capability).min(1).max(32),
  permissions: ids.min(1),
  boundary_ids: ids.min(1),
  operations: z.array(operationDeclaration).min(1).max(32),
  dependencies: z.array(z.strictObject({ dependency_id: identifier, dependency_version: version, source_digest: digest })).max(32),
  default_policy: policyRef,
  supported_profiles: z.array(profileId).min(1).max(8),
  trust: trustProfile,
  verifier: verifierPin,
  tests: z.array(z.strictObject({ test_id: identifier, fixture_id: identifier })).min(1).max(32),
  retention,
  compatibility: z.strictObject({ minimum_ams_version: schemaVersion }),
  provenance: z.strictObject({
    assessment: z.literal("UNVERIFIED"),
    provenance_ref: recordRef.optional(),
    license_ref: recordRef.optional(),
    sbom_ref: recordRef.optional(),
  }).optional(),
});

export const effectRequirement = z.strictObject({
  effect_id: identifier,
  effect_type: identifier,
  required: z.boolean(),
  input_digest: digest,
  evidence_kind: identifier,
  result_schema: schemaRef,
  verifier_profile_id: profileId,
  operation_kinds: ids.min(1),
  prerequisites: ids,
});
export const effectContract = z.strictObject({ effects: z.array(effectRequirement).min(1).max(32) });

export const retryReason = z.enum(["RPC_RATE_LIMITED", "RPC_UNAVAILABLE", "RPC_TIMEOUT"]);
const operationAllowance = z.strictObject({
  operation_kind: identifier,
  category: operationCategory,
  max_attempts_per_call: counter.min(1).max(32),
  max_retries_per_call: counter.max(31),
  retry_on: z.array(retryReason).max(3),
});
export const operationBudget = z.strictObject({
  hard_max_dispatch_attempts: counter.min(1).max(256),
  hard_max_rpc_dispatch_attempts: counter.max(256),
  soft_dispatch_threshold: counter.max(256),
  max_elapsed_ms: counter.min(1).max(LIMITS.taskWindowMs),
  max_payload_bytes: counter.min(1).max(LIMITS.payloadBytes),
  operations: z.array(operationAllowance).min(1).max(32),
});

const safetyAllowance = z.strictObject({
  operation_kind: identifier,
  boundary_id: identifier,
  source_id: identifier,
  destination_id: identifier,
  permission_id: identifier,
  data_classes: dataClasses,
  allowed_side_effects: z.array(sideEffect).min(1).max(5),
});
export const safetyContract = z.strictObject({
  default_policy: z.literal("DENY"),
  scope_enforcement: enforcement,
  forbidden_attempt_is_violation: z.boolean(),
  permissions: ids.min(1),
  sources: ids.min(1),
  boundaries: ids.min(1),
  destinations: ids.min(1),
  operations: z.array(safetyAllowance).min(1).max(32),
});

const coverageScope = z.strictObject({ boundary_id: identifier, source_id: identifier });
export const coverageRequirement = z.strictObject({
  mode: z.enum(["REQUIRED_EFFECTS", "FULL_SAFETY"]),
  boundaries: ids.min(1),
  scopes: z.array(coverageScope).min(1).max(32),
  minimum_enforcement: enforcement,
  required_obligations: ids.min(1),
});
export const resultPolicy = z.strictObject({
  claim_required: z.boolean(),
  canonical_result_required: z.boolean(),
  agent_delivery_required: z.boolean(),
});

export const taskContract = z.strictObject({
  kind: z.literal("TASK_CONTRACT"),
  schema_version: schemaVersion,
  ...runFields,
  module: moduleIdentity,
  contract_digest: digest,
  input: z.strictObject({ schema: schemaRef, value: projection }),
  output_schema: schemaRef,
  source_policy: policyRef,
  issued_at: timestamp,
  deadline: timestamp,
  max_observation_age_ms: counter.min(1).max(LIMITS.taskWindowMs),
  authorities: authorityRequirements,
  verifier: verifierPin,
  registry: registryPolicy,
  effects: effectContract,
  budget: operationBudget,
  safety: safetyContract,
  trust: trustProfile,
  coverage: coverageRequirement,
  result_policy: resultPolicy,
  retention,
});

export type ModuleManifest = z.infer<typeof moduleManifest>;
export type TaskContract = z.infer<typeof taskContract>;
export type EffectRequirement = z.infer<typeof effectRequirement>;
export type OperationBudget = z.infer<typeof operationBudget>;
export type SafetyContract = z.infer<typeof safetyContract>;
export type TrustProfile = z.infer<typeof trustProfile>;
