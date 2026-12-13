import { z } from "zod";
import { authorityRequirements, resultPolicy, trustProfile, verifierPin } from "./contracts.js";
import {
  authority, counter, description, digest, effectBinding, enforcement, evidenceRef, identifier,
  ids, observationWindow, operationBinding, policyRef, projection, rangeRef, recordRef, registryIdentity,
  registryPolicy, schemaRef, schemaVersion, startedBinding, taskBinding, timestamp,
} from "./primitives.js";
import { reasonCode, reasonEntry } from "./reasons.js";

export const evidenceAssessment = z.enum(["UNVERIFIED", "REJECTED", "UNBOUND", "UNAVAILABLE", "VERIFIED"]);
export const verdictValue = z.enum(["PASS", "FAIL", "UNKNOWN"]);
export const lifecycleState = z.enum(["STARTED", "COMMITTED", "TIMEOUT", "CONFLICT"]);
export const anchorState = z.enum(["NOT_REQUESTED", "PENDING", "FINALIZED", "UNAVAILABLE", "FAILED"]);
export const deliveryState = z.enum(["NOT_REQUESTED", "QUEUED", "DELIVERED", "FAILED"]);
export const availability = z.enum(["AVAILABLE", "UNAVAILABLE", "UNKNOWN"]);
export const checkpointState = z.enum(["CURRENT", "STALE", "UNKNOWN"]);
export const referenceList = z.array(evidenceRef).max(32);
const recordRefs = z.array(recordRef).max(32);
const reasons = z.array(reasonEntry).max(32);

export const projectedResult = z.strictObject({
  schema: schemaRef,
  value: projection,
  digest,
});
const claimSubject = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("BOUND"), binding: startedBinding, effect_id: identifier }),
  z.strictObject({ mode: z.literal("TASK_HINT"), scope: identifier, task_id: identifier }),
]);
export const claim = z.strictObject({
  kind: z.literal("CLAIM"),
  schema_version: schemaVersion,
  subject: claimSubject,
  agent_id: identifier,
  for_effect_type: identifier,
  claimed_at: timestamp,
  claimed_output: projectedResult.optional(),
  narrative: description.optional(),
  evidence_hint: evidenceRef.optional(),
});

const noticeDetail = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("COUNT"), count: counter.max(4096) }),
  z.strictObject({ type: z.literal("IDENTITIES"), event_ids: ids.min(1), source_ref: recordRef }),
  z.strictObject({ type: z.literal("RANGE"), range: rangeRef }),
]);
export const notice = z.strictObject({
  kind: z.literal("NOTICE"),
  schema_version: schemaVersion,
  binding: startedBinding,
  source_id: identifier,
  diagnostic_code: reasonCode,
  reported_at: timestamp,
  observed_at: timestamp.optional(),
  detail: noticeDetail.optional(),
});

const witnessHeader = {
  kind: z.literal("WITNESS_EVENT"),
  schema_version: schemaVersion,
  event_id: identifier,
  stream_id: identifier,
  epoch: counter,
  sequence: counter,
  boundary_id: identifier,
  source_id: identifier,
  observed_at: timestamp,
  issuer: authority("WITNESS"),
};
const declaredOperation = z.strictObject({ mode: z.literal("DECLARED"), destination_id: identifier });
const observedOperation = z.strictObject({
  mode: z.literal("OBSERVED"),
  observed_destination_id: identifier.optional(),
  category: z.enum(["RPC", "LOCAL", "DIAGNOSTIC", "UNKNOWN"]),
  reason: z.enum(["FORBIDDEN_OPERATION", "OPERATION_UNCLASSIFIED"]),
  observation_ref: recordRef,
});
const attemptHeader = {
  ...witnessHeader,
  binding: operationBinding,
  operation_kind: identifier,
  operation: z.discriminatedUnion("mode", [declaredOperation, observedOperation]),
  correlation_id: identifier,
};
const localError = {
  reason: z.enum(["OPERATION_FAILED", "OPERATION_TIMEOUT", "NOT_FOUND", "SIZE_LIMIT"]),
  error_ref: recordRef,
};
const witnessOutcome = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("HTTP"), status_code: counter.min(100).max(599), response_ref: recordRef.optional() }),
  z.strictObject({ type: z.literal("TRANSPORT_ERROR"), reason: z.enum(["RPC_UNAVAILABLE", "RPC_TIMEOUT", "SIZE_LIMIT"]) }),
  z.strictObject({ type: z.literal("LOCAL_SUCCESS"), result_ref: recordRef }),
  z.strictObject({ type: z.literal("LOCAL_FAILURE"), ...localError }),
  z.strictObject({ type: z.literal("DIAGNOSTIC_SUCCESS"), result_ref: recordRef }),
  z.strictObject({ type: z.literal("DIAGNOSTIC_FAILURE"), ...localError }),
  z.strictObject({ type: z.literal("UNCLASSIFIED_RESPONSE"), response_ref: recordRef }),
]);
export const witnessEvent = z.discriminatedUnion("event_kind", [
  z.strictObject({ ...attemptHeader, event_kind: z.literal("RESERVATION"), operation: declaredOperation }),
  z.strictObject({ ...attemptHeader, event_kind: z.literal("DISPATCH"), request_ref: recordRef, wire_request_id: counter.optional() }),
  z.strictObject({ ...attemptHeader, event_kind: z.literal("RESPONSE"), request_ref: recordRef, outcome: witnessOutcome, wire_request_id: counter.optional() }),
  z.strictObject({ ...attemptHeader, event_kind: z.literal("DENIED"), reason: reasonCode, request_ref: recordRef.optional() }),
  z.strictObject({ ...witnessHeader, event_kind: z.literal("LOSS"), binding: z.union([startedBinding, operationBinding]), range: rangeRef }),
]);

export const coverage = z.strictObject({
  kind: z.literal("COVERAGE"),
  schema_version: schemaVersion,
  binding: startedBinding,
  boundaries: ids.min(1),
  source_id: identifier,
  enforcement,
  stream_id: identifier,
  epoch: counter,
  window: observationWindow,
  checkpoint_ref: recordRef.optional(),
  health: availability,
  checkpoint_state: checkpointState,
  obligations: z.array(z.strictObject({ effect_id: identifier, completeness: z.enum(["COMPLETE", "INCOMPLETE", "UNKNOWN"]) })).max(32),
  losses: z.array(rangeRef).max(16),
  unknown_spans: z.array(observationWindow).max(16),
});

export const receipt = z.strictObject({
  kind: z.literal("RECEIPT"),
  schema_version: schemaVersion,
  binding: effectBinding,
  effect_type: identifier,
  evidence_kind: identifier,
  boundary_id: identifier,
  source_id: identifier,
  issuer: authority("WITNESS"),
  evidence_ref: recordRef,
  provenance_ref: recordRef,
  coverage_ref: recordRef,
  result: projectedResult,
  observation: observationWindow,
});

const obligationAssessment = z.strictObject({
  effect_id: identifier,
  status: z.enum(["SATISFIED", "VIOLATED", "UNPROVEN"]),
  evidence_refs: referenceList,
});
export const verdict = z.strictObject({
  kind: z.literal("VERDICT"),
  schema_version: schemaVersion,
  binding: startedBinding,
  outcome: verdictValue,
  assessments: z.array(obligationAssessment).max(32),
  result: projectedResult.optional(),
  evidence_refs: referenceList,
  coverage_ref: recordRef,
  reasons,
  warnings: reasons,
  issuer: authority("VERIFIER"),
  verifier: verifierPin,
  source_policy: policyRef,
  assessed_at: timestamp,
});

export const start = z.strictObject({
  kind: z.literal("START"),
  schema_version: schemaVersion,
  binding: taskBinding,
  contract_ref: recordRef,
  registry: registryPolicy,
  source_policy: policyRef,
  issuer: authority("REGISTRAR"),
  authorities: authorityRequirements,
  verifier: verifierPin,
  trust: trustProfile,
  result_policy: resultPolicy,
  registered_at: timestamp,
  deadline: timestamp,
});
export const commit = z.strictObject({
  kind: z.literal("COMMIT"),
  schema_version: schemaVersion,
  binding: startedBinding,
  registry: registryIdentity,
  start_ref: recordRef,
  verdict_ref: recordRef,
  coverage_ref: recordRef,
  evidence_refs: referenceList,
  issuer: authority("VERIFIER"),
  committed_at: timestamp,
});
export const taskHandle = z.strictObject({
  kind: z.literal("TASK_HANDLE"),
  schema_version: schemaVersion,
  registry: registryIdentity,
  scope: identifier,
  task_id: identifier,
  run_id: identifier,
  start_digest: digest,
  opaque_locator: identifier,
});

export const signedEnvelope = z.strictObject({
  kind: z.literal("SIGNED_ENVELOPE"),
  schema_version: schemaVersion,
  domain: z.literal("AISN-AMS-EXACT-BYTES-0.1"),
  algorithm: z.literal("ED25519"),
  payload_ref: recordRef,
  signature_hex: z.string().length(128).regex(/^[0-9a-f]{128}$/),
  signer: z.discriminatedUnion("role", [authority("REGISTRAR"), authority("WITNESS"), authority("VERIFIER")]),
  payload_kind: z.enum(["START", "COMMIT", "RECEIPT", "VERDICT", "COVERAGE"]),
});

export const resolution = z.strictObject({
  kind: z.literal("TASK_RESOLUTION"),
  schema_version: schemaVersion,
  handle: taskHandle,
  lifecycle: lifecycleState,
  verdict: verdictValue.optional(),
  registry_availability: availability,
  witness_availability: availability,
  checkpoint_state: checkpointState,
  anchor: z.strictObject({ state: anchorState, ref: recordRef.optional() }),
  delivery: z.strictObject({ state: deliveryState, acknowledgement_ref: recordRef.optional() }),
  commit_refs: recordRefs,
  reasons,
  checked_at: timestamp,
  deadline: timestamp,
});

export type AgentClaim = z.infer<typeof claim>;
export type Notice = z.infer<typeof notice>;
export type Receipt = z.infer<typeof receipt>;
export type WitnessEvent = z.infer<typeof witnessEvent>;
export type WitnessOutcome = z.infer<typeof witnessOutcome>;
export type Coverage = z.infer<typeof coverage>;
export type Verdict = z.infer<typeof verdict>;
export type StartRecord = z.infer<typeof start>;
export type CommitRecord = z.infer<typeof commit>;
export type TaskHandle = z.infer<typeof taskHandle>;
export type TaskResolution = z.infer<typeof resolution>;
export type SignedEnvelope = z.infer<typeof signedEnvelope>;
