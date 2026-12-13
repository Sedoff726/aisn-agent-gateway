import { z } from "zod";
import { identifier } from "./primitives.js";

function reason(
  category: "SCHEMA" | "BINDING" | "SOURCE" | "EVIDENCE" | "COVERAGE" | "POLICY" | "RPC" | "LIFECYCLE",
  message: string,
  severity: "ERROR" | "WARNING" | "INFO" = "ERROR",
  retry: "NEVER" | "POLICY_REQUIRED" = "NEVER",
) {
  return Object.freeze({ category, severity, retry, message });
}

export const REASONS = Object.freeze({
  MALFORMED_INPUT: reason("SCHEMA", "Input does not match the declared shape."),
  UNSUPPORTED_SCHEMA: reason("SCHEMA", "Schema version or record kind is unsupported."),
  UNSUPPORTED_PROFILE: reason("SCHEMA", "Profile is not registered."),
  RAW_ADMISSION_UNSUPPORTED: reason("SCHEMA", "Raw-byte admission is not implemented."),
  SIZE_LIMIT: reason("SCHEMA", "Input exceeds the object budget."),
  UNSAFE_FIELD: reason("SCHEMA", "Input contains a restricted property or object type."),
  UNSAFE_RANGE: reason("SCHEMA", "Numeric value or interval exceeds its allowed range."),
  INVALID_REFERENCE: reason("SCHEMA", "Reference does not resolve in the declared catalog."),
  DUPLICATE_ID: reason("SCHEMA", "An identifier occurs more than once."),
  EFFECT_CYCLE: reason("POLICY", "Effect prerequisites contain a cycle."),
  INVALID_COMBINATION: reason("POLICY", "Fields describe an inconsistent state."),
  SCOPE_MISMATCH: reason("BINDING", "Scope does not match."),
  TASK_MISMATCH: reason("BINDING", "Task identifier does not match."),
  RUN_MISMATCH: reason("BINDING", "Run identifier does not match."),
  NONCE_MISMATCH: reason("BINDING", "Task nonce does not match."),
  MODULE_MISMATCH: reason("BINDING", "Module identity does not match."),
  INPUT_MISMATCH: reason("BINDING", "Input digest does not match."),
  CONTRACT_MISMATCH: reason("BINDING", "Contract digest does not match."),
  START_MISMATCH: reason("BINDING", "START digest does not match."),
  PROFILE_MISMATCH: reason("BINDING", "Profile does not match."),
  EFFECT_MISMATCH: reason("BINDING", "Effect identity does not match."),
  OPERATION_MISMATCH: reason("BINDING", "Operation identity does not match."),
  ATTEMPT_MISMATCH: reason("BINDING", "Attempt identity does not match."),
  REGISTRY_MISMATCH: reason("BINDING", "Registry or namespace does not match."),
  WRONG_ISSUER: reason("SOURCE", "Declared issuer does not match the expected principal or key."),
  WRONG_KEY_ROLE: reason("SOURCE", "Declared authority role is incompatible with the record."),
  UNVERIFIED_SOURCE: reason("SOURCE", "Source authority has not been verified.", "INFO"),
  UNVERIFIED_CLAIM: reason("EVIDENCE", "Claim is an unverified assertion.", "INFO"),
  EVIDENCE_UNAVAILABLE: reason("EVIDENCE", "Evidence could not be resolved.", "WARNING", "POLICY_REQUIRED"),
  MISSING_EFFECT: reason("EVIDENCE", "A required effect is missing."),
  DUPLICATE_ATTEMPT: reason("EVIDENCE", "An event or attempt identity occurs more than once."),
  REPLAYED_ATTEMPT: reason("EVIDENCE", "Attempt belongs to a different registered operation."),
  RESULT_MISMATCH: reason("EVIDENCE", "Result does not match the expected projection."),
  COVERAGE_GAP: reason("COVERAGE", "Relevant observation is incomplete.", "WARNING"),
  SOFT_BUDGET_EXCEEDED: reason("POLICY", "A soft budget threshold was exceeded.", "WARNING"),
  HARD_BUDGET_EXCEEDED: reason("POLICY", "A hard budget limit was exceeded."),
  FORBIDDEN_OPERATION: reason("POLICY", "Operation is outside the declared policy."),
  OPERATION_UNCLASSIFIED: reason("POLICY", "The observed operation is not classified in the approved profile.", "INFO"),
  OPERATION_FAILED: reason("EVIDENCE", "The operation reported a failure."),
  OPERATION_TIMEOUT: reason("EVIDENCE", "The operation reported a timeout.", "WARNING", "POLICY_REQUIRED"),
  RPC_FORBIDDEN: reason("RPC", "Configured RPC denied the request."),
  RPC_UNAVAILABLE: reason("RPC", "Configured RPC is unavailable.", "WARNING", "POLICY_REQUIRED"),
  RPC_RATE_LIMITED: reason("RPC", "Configured RPC is rate limited.", "WARNING", "POLICY_REQUIRED"),
  RPC_TIMEOUT: reason("RPC", "Configured RPC timed out.", "WARNING", "POLICY_REQUIRED"),
  NETWORK_MISMATCH: reason("RPC", "Observed network does not match the expected network."),
  NOT_FOUND: reason("RPC", "Requested value is absent."),
  DEADLINE_EXCEEDED: reason("LIFECYCLE", "The registered deadline elapsed."),
  REGISTRY_UNAVAILABLE: reason("LIFECYCLE", "Canonical registry is unavailable.", "WARNING", "POLICY_REQUIRED"),
  WITNESS_UNAVAILABLE: reason("LIFECYCLE", "Witness is unavailable.", "WARNING", "POLICY_REQUIRED"),
  STALE_CHECKPOINT: reason("LIFECYCLE", "Checkpoint freshness is insufficient.", "WARNING", "POLICY_REQUIRED"),
  COMMIT_CONFLICT: reason("LIFECYCLE", "Canonical commit candidates conflict."),
});

export type ReasonCode = keyof typeof REASONS;
export const reasonCode = z.enum(Object.keys(REASONS) as [ReasonCode, ...ReasonCode[]]);
export const reasonEntry = z.strictObject({
  code: reasonCode,
  subject: z.enum(["RECORD", "EFFECT", "ATTEMPT", "TASK", "COVERAGE", "REGISTRY"]),
  subject_id: identifier.optional(),
});

export type IssuePath = readonly (string | number)[];
export interface ValidationIssue {
  readonly code: ReasonCode;
  readonly path: IssuePath;
  readonly message: string;
}

export function issue(code: ReasonCode, path: IssuePath): ValidationIssue {
  return { code, path, message: REASONS[code].message };
}
