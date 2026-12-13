import { AMS_VERSION, LIMITS, parseRecord, type RecordRef, type StartedBinding, type TaskContract,
  type WitnessEvent } from "#aisn/ams";
import { fixtureBytes, freezeData, sameData, sha256 } from "./data.js";
import type { ExecutionObservations } from "./types.js";

export function createFixtureCapture(binding: StartedBinding, contract: TaskContract, now: () => number) {
  const events: WitnessEvent[] = [];
  const retained = new Map<string, { ref: RecordRef; bytes: Uint8Array; retainedAfter: number }>();
  const captureId = crypto.randomUUID();
  let nextRecord = 0;
  let nextAttempt = 0;

  const retain: ExecutionObservations["retain"] = async (source_id, format_id, bytes, binary = false) => {
    if (retained.size >= LIMITS.items || bytes.length > LIMITS.payloadBytes + 1) throw new Error("Fixture record limit.");
    const snapshot = new Uint8Array(bytes);
    const opaque_id = binding.start_digest.slice(0, 32) + "." + captureId + "." + ++nextRecord;
    const ref: RecordRef = freezeData({
      kind: "RECORD", backend_id: contract.registry.backend_id, namespace: contract.registry.namespace,
      source_id, opaque_id, content_digest: await sha256(snapshot), format_id, format_version: AMS_VERSION,
      media_type: binary ? "application/octet-stream" : "application/json",
    });
    retained.set(opaque_id, { ref, bytes: snapshot, retainedAfter: events.length });
    return ref;
  };

  const resolve: ExecutionObservations["resolve"] = (ref) => {
    const found = retained.get(ref.opaque_id);
    return found && sameData(found.ref, ref) ? new Uint8Array(found.bytes) : undefined;
  };

  const identifiers = () => {
    const sequence = events.length + 1;
    return { event_id: "fixture-event." + sequence, sequence, observed_at: new Date(now()).toISOString() };
  };
  function emit(event: WitnessEvent): WitnessEvent {
    if (events.length >= LIMITS.items) throw new Error("Fixture event limit.");
    const parsed = parseRecord(event);
    if (parsed.status !== "VALID" || parsed.value.kind !== "WITNESS_EVENT") throw new Error("Invalid fixture event.");
    const value = freezeData(parsed.value);
    events.push(value);
    return value;
  }

  const header = (kind: string, route: Parameters<ExecutionObservations["attempt"]>[1], effectId?: string) => {
    const attempt_id = "fixture-attempt." + ++nextAttempt;
    return {
      kind: "WITNESS_EVENT" as const, schema_version: AMS_VERSION, operation_kind: kind,
      binding: { ...binding, operation_id: kind, attempt_id, ...(effectId === undefined ? {} : { effect_id: effectId }) },
      correlation_id: attempt_id, stream_id: "t2-fixture", epoch: 1,
      source_id: route.source_id, boundary_id: route.boundary_id, issuer: contract.authorities.witness,
    } as const;
  };
  const attempt: ExecutionObservations["attempt"] = (kind, route, effectId) => {
    const base = { ...header(kind, route, effectId), operation: { mode: "DECLARED" as const, destination_id: route.destination_id } };
    return {
      reserve: () => emit({ ...base, ...identifiers(), event_kind: "RESERVATION" }),
      dispatch: (request_ref, wireId) => emit({ ...base, ...identifiers(), event_kind: "DISPATCH", request_ref,
        ...(wireId === undefined ? {} : { wire_request_id: wireId }) }),
      respond: (request_ref, outcome, wireId) => emit({ ...base, ...identifiers(), event_kind: "RESPONSE", request_ref, outcome,
        ...(wireId === undefined ? {} : { wire_request_id: wireId }) }),
    };
  };
  const deny: ExecutionObservations["deny"] = async (kind, route, reason) => {
    const observation_ref = await retain(route.source_id, "fixture-policy-denial", fixtureBytes({ reason }));
    emit({
      ...header(kind, route), ...identifiers(), event_kind: "DENIED", reason,
      operation: { mode: "OBSERVED", category: "UNKNOWN", reason: "FORBIDDEN_OPERATION", observation_ref },
    });
  };

  // Core-only chronology: adapters cannot assert that a record existed at an earlier event.
  const retainedAt = (ref: RecordRef, sequence: number) => {
    const found = retained.get(ref.opaque_id);
    return !!found && sameData(found.ref, ref) && found.retainedAfter < sequence;
  };
  const referenceBytes = (ref: RecordRef) => {
    const found = retained.get(ref.opaque_id);
    return found && sameData(found.ref, ref) ? fixtureBytes(found.ref) : undefined;
  };
  return { port: Object.freeze({ retain, resolve, attempt, deny }), retainedAt, referenceBytes, events: () => Object.freeze([...events]) };
}
