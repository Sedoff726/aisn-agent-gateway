import { z } from "zod";

export const AMS_VERSION = "ams/0.1";
export const LIMITS = Object.freeze({
  depth: 16,
  nodes: 4096,
  textUnits: 65_536,
  fields: 64,
  items: 64,
  issues: 16,
  taskWindowMs: 86_400_000,
  payloadBytes: 2_097_152,
});

export const schemaVersion = z.literal(AMS_VERSION);
// Explicit end-of-input also works in validators whose $ allows a trailing newline.
export const identifier = z.string().max(80).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*(?![\s\S])/);
export const profileId = z.string().max(96).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*\/[0-9]+\.[0-9]+(?![\s\S])/);
export const version = z.string().max(48).regex(/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?(?![\s\S])/);
export const digest = z.string().length(64).regex(/^[0-9a-f]{64}$/);
export const taskNonce = z.string().length(32).regex(/^[0-9a-f]{32}$/);
export const counter = z.int().nonnegative();
export const timestamp = z.string().length(24).regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$/)
  .refine((value) => {
    const time = Date.parse(value);
    return Number.isFinite(time) && new Date(time).toISOString() === value;
  });
export const u64 = z.string().regex(/^(0|[1-9][0-9]{0,19})(?![\s\S])/)
  .refine((value) => value.length < 20 || value <= "18446744073709551615");

export const description = z.string().min(1).max(512);
export const ids = z.array(identifier).max(32);
export const dataClass = z.enum(["PUBLIC_TEST_DATA", "PRIVATE_TASK_METADATA", "REDACTED_INTERNAL"]);
export const dataClasses = z.array(dataClass).min(1).max(3);

const fieldName = z.string().max(64).regex(/^(?!(?:__proto__|prototype|constructor)$)[A-Za-z][A-Za-z0-9_]*(?![\s\S])/);
const scalar = z.union([z.string().max(1024), z.int(), z.boolean(), z.null()]);
const fieldValue = z.union([scalar, z.array(scalar).max(32), z.record(fieldName, scalar)]);
// Bounded JSON-shaped projections. Profile schemas specify which fields are meaningful.
export const projection = z.record(fieldName, fieldValue);

export const schemaRef = z.strictObject({
  schema_id: identifier,
  schema_version: schemaVersion,
  digest,
});
export const policyRef = z.strictObject({
  policy_id: identifier,
  policy_version: version,
  digest,
});
export const moduleIdentity = z.strictObject({
  module_id: identifier,
  module_version: version,
  module_digest: digest,
  digest_scope: z.enum(["SOURCE", "ARTIFACT"]),
});

export const role = z.enum(["REGISTRAR", "WITNESS", "VERIFIER", "REGISTRY_READER", "AGENT"]);
export function authority<R extends z.infer<typeof role>>(roleName: R) {
  return z.strictObject({ role: z.literal(roleName), principal_id: identifier, key_id: identifier });
}
export const registryIdentity = z.strictObject({
  backend_id: identifier,
  namespace: identifier,
});
export const registryPolicy = registryIdentity.extend({ locator_policy: z.literal("OPAQUE_ID") });

export const runFields = {
  scope: identifier,
  task_id: identifier,
  run_id: identifier,
  nonce: taskNonce,
  module_digest: digest,
  input_digest: digest,
  profile_id: profileId,
};
export const taskBinding = z.strictObject({ ...runFields, contract_digest: digest });
export const startedBinding = taskBinding.extend({ start_digest: digest });
export const operationBinding = startedBinding.extend({
  effect_id: identifier.optional(),
  operation_id: identifier,
  attempt_id: identifier,
});
export const effectBinding = operationBinding.extend({ effect_id: identifier });
export type TaskBinding = z.infer<typeof taskBinding>;
export type StartedBinding = z.infer<typeof startedBinding>;
export type OperationBinding = z.infer<typeof operationBinding>;
export type EffectBinding = z.infer<typeof effectBinding>;

export const recordRef = registryIdentity.extend({
  kind: z.literal("RECORD"),
  source_id: identifier,
  opaque_id: identifier,
  content_digest: digest,
  media_type: z.enum(["application/json", "application/octet-stream"]),
  format_id: identifier,
  format_version: schemaVersion,
});
export const rangeRef = registryIdentity.extend({
  kind: z.literal("EVENT_RANGE"),
  source_id: identifier,
  stream_id: identifier,
  epoch: counter,
  first_sequence: counter,
  last_sequence: counter,
  count: counter.min(1).max(4096),
  resolver_ref: recordRef,
});
export const evidenceRef = z.discriminatedUnion("kind", [recordRef, rangeRef]);
export const observationWindow = z.strictObject({ started_at: timestamp, ended_at: timestamp });
export const enforcement = z.enum(["ENFORCED", "OBSERVED_ONLY", "UNOBSERVED"]);

export type EvidenceRef = z.infer<typeof evidenceRef>;
export type RecordRef = z.infer<typeof recordRef>;
export type RangeRef = z.infer<typeof rangeRef>;
export type SchemaRef = z.infer<typeof schemaRef>;
