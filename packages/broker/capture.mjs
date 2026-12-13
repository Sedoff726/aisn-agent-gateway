import { isDeepStrictEqual } from "node:util";
import { AMS_VERSION, parseRecord, validateObservationStart } from "#aisn/ams";
import { dataBytes, EPOCH, identityFor, jsonBytes, MAX_EVENTS, MAX_RECORDS, rangeRef, recordRef, STREAM } from "./journal/model.mjs";
import { digest } from "./wire.mjs";

export function createBrokerCapture(admitted, byteLimit, durable) {
  const { binding, contract } = admitted;
  let records = new Map();
  const events = [];
  let notes = new Set();
  const gaps = [];
  let sequences = new Map();
  let total = 0;
  let incomplete = false;
  let failed = false;
  let nextAttempt = 0;
  const totalLimit = dataBytes(byteLimit);

  function batch(stage, action, detail = {}) {
    if (!durable) return action();
    if (failed) return;
    const saved = { records: new Map(records), sequences: new Map(sequences), notes: new Set(notes),
      events: events.length, gaps: gaps.length, total, nextAttempt, incomplete };
    try {
      const value = action();
      const observed = events.slice(saved.events);
      const issues = [...notes].filter((code) => !saved.notes.has(code));
      const missing = gaps.slice(saved.gaps);
      if (!observed.length && stage !== "EXPECT") {
        // A failed observation can commit diagnostics without leaving an orphan body.
        records = saved.records;
        total = saved.total;
        for (const gap of missing) if (gap.prefix_ref) delete gap.prefix_ref;
        if (issues.length || missing.length) durable.append({ stage: "GAP", at: new Date().toISOString(), issues, gaps: missing }, []);
        return;
      }
      const added = [...records].filter(([key]) => !saved.records.has(key)).map(([, row]) => row);
      durable.append({ stage, at: new Date().toISOString(), ...detail,
        ...(value?.requestRef ? { reservation_ref: value.requestRef } : {}), events: observed, issues, gaps: missing }, added);
      return value;
    } catch (error) {
      records = saved.records;
      sequences = saved.sequences;
      notes = saved.notes;
      events.length = saved.events;
      gaps.length = saved.gaps;
      total = saved.total;
      nextAttempt = saved.nextAttempt;
      incomplete = saved.incomplete;
      failed = true;
      gap(error?.code === "JOURNAL_LIMIT" ? "RETENTION_LIMIT" : "JOURNAL_WRITE_FAILED", detail.attempt_id);
    }
  }

  function gap(code, attempt_id, status, prefix_ref) {
    incomplete = true;
    notes.add(code);
    if (attempt_id && gaps.length < MAX_EVENTS) gaps.push({
      code, attempt_id, ...(status === undefined ? {} : { status }), ...(prefix_ref ? { prefix_ref } : {}),
    });
  }

  function retain(source_id, format_id, bytes, media_type) {
    if (records.size >= MAX_RECORDS || total + bytes.length > totalLimit) {
      gap("RETENTION_LIMIT");
      return;
    }
    const opaque_id = binding.start_digest + "." + (records.size + 1);
    const ref = Object.freeze({
      kind: "RECORD", backend_id: contract.registry.backend_id, namespace: contract.registry.namespace,
      source_id, opaque_id, content_digest: digest(bytes), format_id, format_version: AMS_VERSION, media_type,
    });
    const copy = Buffer.from(bytes);
    records.set(opaque_id, { ref, bytes: copy });
    total += copy.length;
    return ref;
  }

  function resolve(ref) {
    const entry = ref && records.get(ref.opaque_id);
    if (!entry || !isDeepStrictEqual(entry.ref, ref) || digest(entry.bytes) !== ref.content_digest) return;
    return Buffer.from(entry.bytes);
  }

  function emit(event) {
    const number = events.length + 1;
    const sequence = durable ? (sequences.get(event.source_id) ?? 0) + 1 : number;
    if (number > MAX_EVENTS) {
      gap("EVENT_LIMIT");
      return;
    }
    const value = { ...event, event_id: "broker-event." + number, sequence,
      observed_at: new Date().toISOString() };
    const parsed = parseRecord(value);
    if (parsed.status !== "VALID") {
      gap("EVENT_UNAVAILABLE");
      return;
    }
    if (durable && validateObservationStart(parsed.value, admitted.start, binding.start_digest).length) {
      gap("OUTSIDE_START_WINDOW", event.binding.attempt_id);
      return;
    }
    events.push(parsed.value);
    if (durable) sequences.set(event.source_id, sequence);
    return parsed.value;
  }

  function header(kind, route, effectId) {
    const attempt_id = "broker-attempt." + ++nextAttempt;
    return {
      kind: "WITNESS_EVENT", schema_version: AMS_VERSION, operation_kind: kind,
      binding: { ...binding, operation_id: kind, attempt_id, ...(effectId ? { effect_id: effectId } : {}) },
      correlation_id: attempt_id, stream_id: durable ? STREAM : "t31-broker", epoch: EPOCH,
      source_id: route.source_id, boundary_id: route.boundary_id, issuer: contract.authorities.witness,
    };
  }

  function attempt(kind, route, effectId, wire_request_id, bytes) {
    if (durable && (records.size + 2 > MAX_RECORDS || total + bytes.length + byteLimit > totalLimit || events.length + 3 > MAX_EVENTS)) {
      batch("GAP", () => gap("RETENTION_LIMIT"));
      return;
    }
    const base = { ...header(kind, route, effectId), operation: { mode: "DECLARED", destination_id: route.destination_id } };
    const attempt_id = base.binding.attempt_id;
    return batch("RESERVATION", () => {
      const request_ref = retain(route.source_id, "broker-json-rpc-request", bytes, "application/json");
      if (!request_ref || !emit({ ...base, event_kind: "RESERVATION" })) return;
      return {
        attemptId: attempt_id, requestRef: request_ref,
        dispatch: () => batch("DISPATCH", () => emit({ ...base, event_kind: "DISPATCH", wire_request_id, request_ref }), { attempt_id }),
        response: (outcome) => emit({ ...base, event_kind: "RESPONSE", wire_request_id, request_ref, outcome }),
        loseResponse: (status) => recordLostResponse(route, attempt_id, status),
      };
    }, { attempt_id, wire_request_id });
  }

  function recordLostResponse(route, attempt_id, status) {
    if (!durable) { gap("RESPONSE_CAPTURE_LOST", attempt_id, status); return; }
    // The full bounded HTTP reply has arrived. Reserve its one observation slot before recording the gap.
    const { source_id, boundary_id } = route;
    const sequence = (sequences.get(source_id) ?? 0) + 1;
    const expected = { source_id, boundary_id, stream_id: STREAM, epoch: EPOCH, sequence, attempt_id, status };
    if (!batch("EXPECT", () => { sequences.set(source_id, sequence); return true; }, { expected })) return;
    batch("LOSS", () => {
      const bytes = jsonBytes({ kind: "LOSS", expected });
      const suffix = `loss${events.length + 1}`;
      const ref = recordRef(identityFor(contract.registry, binding), source_id, suffix, "broker-loss-index", bytes);
      records.set(ref.opaque_id, { ref, bytes });
      total += bytes.length;
      gap("RESPONSE_CAPTURE_LOST", attempt_id, status);
      return emit({ kind: "WITNESS_EVENT", schema_version: AMS_VERSION, binding, event_kind: "LOSS",
        stream_id: STREAM, epoch: EPOCH, source_id, boundary_id, issuer: contract.authorities.witness,
        range: rangeRef(ref, sequence, sequence) });
    }, { attempt_id });
  }

  function deny(route, reason) {
    if (durable && incomplete) return;
    batch("DENIED", () => {
      const observation_ref = retain(route.source_id, "broker-denial", jsonBytes({ reason }), "application/json");
      if (observation_ref) emit({
        ...header("broker.unapproved-operation", route), event_kind: "DENIED", reason,
        operation: { mode: "OBSERVED", category: "UNKNOWN", reason: "FORBIDDEN_OPERATION", observation_ref },
      });
    });
  }

  return {
    retain, resolve, attempt, deny, gap, batch, incomplete: () => incomplete,
    snapshot: () => ({ authority: "UNVERIFIED", state: incomplete ? "INCOMPLETE" : "INTACT",
      scope: "BROKER_ROUTE_ONLY", events, diagnostics: [...notes], gaps, retainedRecords: records.size, retainedBytes: total }),
  };
}
