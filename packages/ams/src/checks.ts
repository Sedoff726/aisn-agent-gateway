import { LIMITS, type EvidenceRef, type RangeRef, type RecordRef } from "./primitives.js";
import { issue, type IssuePath, type ReasonCode, type ValidationIssue } from "./reasons.js";

export type Check = (condition: unknown, code: ReasonCode, path: IssuePath) => void;

export function collect(check: (must: Check) => void): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  check((condition, code, path) => {
    if (!condition && issues.length < LIMITS.issues) issues.push(issue(code, path));
  });
  return issues;
}

export function unique<T>(
  values: readonly T[], identify: (value: T) => string, path: IssuePath, must: Check,
  code: ReasonCode = "DUPLICATE_ID",
): void {
  const seen = new Set<string>();
  values.forEach((value, index) => {
    const key = identify(value);
    must(!seen.has(key), code, [...path, index]);
    seen.add(key);
  });
}

export function uniqueIds(values: readonly string[], path: IssuePath, must: Check): void {
  unique(values, (id) => id, path, must);
}

export function memberIds(
  values: readonly string[], allowed: readonly string[], path: IssuePath, must: Check,
  code: ReasonCode = "INVALID_REFERENCE",
): void {
  uniqueIds(values, path, must);
  values.forEach((id, index) => must(allowed.includes(id), code, [...path, index]));
}

export function rangeOK(ref: RangeRef, path: IssuePath, must: Check): void {
  must(ref.last_sequence >= ref.first_sequence, "UNSAFE_RANGE", [...path, "last_sequence"]);
  must(ref.last_sequence - ref.first_sequence === ref.count - 1, "UNSAFE_RANGE", [...path, "count"]);
  must(ref.resolver_ref.source_id === ref.source_id, "INVALID_REFERENCE", [...path, "resolver_ref", "source_id"]);
  must(ref.resolver_ref.backend_id === ref.backend_id && ref.resolver_ref.namespace === ref.namespace,
    "REGISTRY_MISMATCH", [...path, "resolver_ref"]);
}

export function recordIdentity(ref: RecordRef): string {
  return JSON.stringify([ref.backend_id, ref.namespace, ref.source_id, ref.opaque_id]);
}

export function checkReferences(refs: readonly EvidenceRef[], path: IssuePath, must: Check): void {
  unique(refs, (ref) => ref.kind === "RECORD"
    ? recordIdentity(ref)
    : JSON.stringify([ref.backend_id, ref.namespace, ref.source_id, ref.stream_id, ref.epoch, ref.first_sequence, ref.last_sequence]),
  path, must);
  refs.forEach((ref, index) => {
    if (ref.kind === "EVENT_RANGE") rangeOK(ref, [...path, index], must);
  });
}

export function sameRecord(left: RecordRef, right: RecordRef): boolean {
  return recordIdentity(left) === recordIdentity(right) && left.content_digest === right.content_digest &&
    left.media_type === right.media_type && left.format_id === right.format_id && left.format_version === right.format_version;
}
