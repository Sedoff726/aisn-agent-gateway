import type { z } from "zod";
import { checkManifest, checkTask, checkTrust } from "./contract-checks.js";
import { collect, rangeOK } from "./checks.js";
import { checkObjectBudget, safeIssuePath } from "./object-boundary.js";
import { AMS_VERSION, LIMITS } from "./primitives.js";
import { profileSchema, registeredProfile } from "./profiles.js";
import {
  checkClaim, checkCommit, checkCoverage, checkNotice, checkReceipt, checkResolution, checkSignedEnvelope,
  checkStart, checkVerdict, checkWitness,
} from "./record-checks.js";
import { issue, type ValidationIssue } from "./reasons.js";
import { portableSchemas, recordSchemas, type AmsRecord, type PortableSchemaId, type RecordKind } from "./schemas.js";

export type Invalid = { readonly status: "INVALID" | "UNSUPPORTED"; readonly issues: readonly ValidationIssue[] };
export type Valid<T> = { readonly status: "VALID"; readonly authority: "UNVERIFIED"; readonly value: T };
export type ValidationResult<T> = Valid<T> | Invalid;

function rejected(issues: readonly ValidationIssue[]): Invalid {
  return {
    status: issues.some(({ code }) => code === "UNSUPPORTED_SCHEMA" || code === "UNSUPPORTED_PROFILE" || code === "RAW_ADMISSION_UNSUPPORTED")
      ? "UNSUPPORTED" : "INVALID",
    issues: issues.slice(0, LIMITS.issues),
  };
}

function validateShape<S extends z.ZodType>(schema: S, input: unknown): ValidationResult<z.infer<S>> {
  const parsed = schema.safeParse(input);
  if (parsed.success) return { status: "VALID", authority: "UNVERIFIED", value: parsed.data };
  return rejected(parsed.error.issues.map((problem) => issue(
    problem.path.at(-1) === "role" ? "WRONG_KEY_ROLE" : "MALFORMED_INPUT",
    safeIssuePath(problem.path),
  )));
}

function semantics(value: AmsRecord): ValidationIssue[] {
  switch (value.kind) {
    case "MODULE_MANIFEST": return checkManifest(value);
    case "TASK_CONTRACT": return checkTask(value);
    case "CLAIM": return checkClaim(value);
    case "NOTICE": return checkNotice(value);
    case "WITNESS_EVENT": return checkWitness(value);
    case "COVERAGE": return checkCoverage(value);
    case "RECEIPT": return checkReceipt(value);
    case "VERDICT": return checkVerdict(value);
    case "START": return checkStart(value);
    case "COMMIT": return checkCommit(value);
    case "TASK_RESOLUTION": return checkResolution(value);
    case "SIGNED_ENVELOPE": return checkSignedEnvelope(value);
    case "TASK_HANDLE": return [];
  }
}

export function parseRecord(input: unknown): ValidationResult<AmsRecord> {
  const unsafe = checkObjectBudget(input);
  if (unsafe) return rejected([unsafe]);
  if (input === null || typeof input !== "object" || Array.isArray(input)) return rejected([issue("MALFORMED_INPUT", [])]);
  const header = input as Record<string, unknown>;
  if (typeof header.schema_version !== "string") return rejected([issue("MALFORMED_INPUT", ["schema_version"])]);
  if (header.schema_version !== AMS_VERSION) return rejected([issue("UNSUPPORTED_SCHEMA", ["schema_version"])]);
  if (typeof header.kind !== "string" || !Object.hasOwn(recordSchemas, header.kind)) {
    return rejected([issue("UNSUPPORTED_SCHEMA", ["kind"])]);
  }
  const parsed = validateShape(recordSchemas[header.kind as RecordKind], input);
  if (parsed.status !== "VALID") return parsed;
  if ("binding" in parsed.value && !registeredProfile(parsed.value.binding.profile_id)) {
    return rejected([issue("UNSUPPORTED_PROFILE", ["binding", "profile_id"])]);
  }
  if (parsed.value.kind === "CLAIM" && parsed.value.subject.mode === "BOUND" &&
      !registeredProfile(parsed.value.subject.binding.profile_id)) {
    return rejected([issue("UNSUPPORTED_PROFILE", ["subject", "binding", "profile_id"])]);
  }
  const checks = semantics(parsed.value);
  return checks.length ? rejected(checks) : parsed;
}

function parseKind<K extends RecordKind>(kind: K, input: unknown): ValidationResult<Extract<AmsRecord, { kind: K }>> {
  const result = parseRecord(input);
  if (result.status !== "VALID") return result;
  if (result.value.kind !== kind) return rejected([issue("MALFORMED_INPUT", ["kind"])]);
  return { ...result, value: result.value as Extract<AmsRecord, { kind: K }> };
}

export const parseModuleManifest = (input: unknown) => parseKind("MODULE_MANIFEST", input);
export const parseTaskContract = (input: unknown) => parseKind("TASK_CONTRACT", input);
export const parseMessage = parseRecord;

export function parseProfileValue(profile: string, direction: "input" | "output", input: unknown): ValidationResult<unknown> {
  if (direction !== "input" && direction !== "output") return rejected([issue("MALFORMED_INPUT", ["direction"])]);
  const schema = profileSchema(profile, direction);
  if (!schema) return rejected([issue("UNSUPPORTED_PROFILE", ["profile_id"])]);
  const unsafe = checkObjectBudget(input);
  return unsafe ? rejected([unsafe]) : validateShape(schema, input);
}

export function parseStandaloneSchema(
  id: "evidence-ref" | "schema-ref" | "task-binding" | "trust-profile",
  input: unknown,
): ValidationResult<unknown> {
  const unsafe = checkObjectBudget(input);
  if (unsafe) return rejected([unsafe]);
  // Dispatch explicitly because JS callers may ignore the declared TypeScript union.
  switch (id) {
    case "evidence-ref": {
      const value = validateShape(portableSchemas[id], input);
      if (value.status !== "VALID" || value.value.kind === "RECORD") return value;
      const ref = value.value;
      const checks = collect((must) => rangeOK(ref, [], must));
      return checks.length ? rejected(checks) : value;
    }
    case "trust-profile": {
      const value = validateShape(portableSchemas[id], input);
      if (value.status !== "VALID") return value;
      const trust = value.value;
      const checks = collect((must) => checkTrust(trust, [], must));
      return checks.length ? rejected(checks) : value;
    }
    case "task-binding": {
      const value = validateShape(portableSchemas[id], input);
      if (value.status !== "VALID" || registeredProfile(value.value.profile_id)) return value;
      return rejected([issue("UNSUPPORTED_PROFILE", ["profile_id"])]);
    }
    case "schema-ref":
      return validateShape(portableSchemas[id], input);
    default:
      return rejected([issue("UNSUPPORTED_SCHEMA", [])]);
  }
}

// Bytes must pass an independent raw admission layer before object validation.
export function admitRaw(_bytes: unknown): Invalid {
  return rejected([issue("RAW_ADMISSION_UNSUPPORTED", [])]);
}
