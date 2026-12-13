import { isDeepStrictEqual } from "node:util";
import {
  parseModuleManifest, parseRecord, parseTaskContract, portableSchemas, validateBinding, validateContractRelations,
  validateObservationStart, validateStartLink, validateWitnessPair, validateWitnessSequence,
} from "#aisn/ams";
import { fixtureRequest } from "../wire.mjs";
import {
  dataBytes, digest, EPOCH, exactRef, identityFor, identityKey, identityShape, internalJson, jsonBytes,
  MAX_APPROVAL_BYTES, MAX_BATCHES, MAX_BODY, MAX_EVENTS, MAX_META_BYTES, MAX_RECORDS, MAX_SERVICE_RECORDS,
  nextHead, rangeRef, recordRef, refSchema, registrationHead, requireJournal, SERVICE_BYTES, STREAM,
} from "./model.mjs";

const operations = new Map([["getGenesisHash", "rpc.genesis.read"], ["getAccountInfo", "rpc.account.read"]]);
const diagnostic = new Set(["RETENTION_LIMIT", "EVENT_LIMIT", "EVENT_UNAVAILABLE", "OUTSIDE_START_WINDOW",
  "SEND_UNOBSERVED", "BODY_INCOMPLETE", "CLIENT_CANCELLED", "RESPONSE_CAPTURE_LOST"]);

function readRegistration(db, identity) {
  requireJournal(identityShape.safeParse(identity).success, "RUN_MISMATCH");
  const row = db.prepare("SELECT start, length(registration) AS size FROM runs WHERE run_key=?").get(identityKey(identity));
  requireJournal(row, "RUN_NOT_FOUND");
  requireJournal(row.start === identity.start_digest, "RUN_MISMATCH");
  requireJournal(row.size > 0 && row.size <= MAX_APPROVAL_BYTES);
  const bytes = db.prepare("SELECT registration FROM runs WHERE start=?").get(row.start).registration;
  const value = internalJson(bytes, MAX_APPROVAL_BYTES);
  const { approved, plan, limits, registered_at } = value;
  const manifest = parseModuleManifest(approved?.manifest);
  const parsed = parseTaskContract(approved?.contract);
  const start = parseRecord(approved?.start);
  const binding = approved?.binding;
  requireJournal(manifest.status === "VALID" && parsed.status === "VALID" && start.status === "VALID" &&
    start.value.kind === "START" && binding && limits && plan && Array.isArray(plan.steps));
  const contract = parsed.value;
  const { contract_digest, ...body } = approved.contract;
  requireJournal(isDeepStrictEqual(identityFor(contract.registry, binding), identity) &&
    digest(jsonBytes(approved.start)) === binding.start_digest && digest(jsonBytes(body)) === contract_digest &&
    digest(jsonBytes(body.input.value)) === binding.input_digest &&
    isDeepStrictEqual(contract.source_policy, approved.sourcePolicy) &&
    !validateStartLink(start.value, contract).length && !validateBinding(contract, binding).length &&
    !validateContractRelations(contract, manifest.value).length &&
    limits.byteLimit === Math.min(contract.budget.max_payload_bytes, MAX_BODY) &&
    limits.maxCalls === Math.min(4, contract.budget.hard_max_rpc_dispatch_attempts, contract.budget.hard_max_dispatch_attempts) &&
    typeof registered_at === "string" && registered_at >= start.value.registered_at && registered_at <= start.value.deadline);
  return { bytes, contract, start: start.value, binding, plan, limits, registered_at };
}

function readRows(db, start, byteLimit) {
  const limits = db.prepare(`SELECT count(*) AS count, coalesce(max(length(meta)),0) AS size FROM entries WHERE start=?`).get(start);
  requireJournal(limits.count <= MAX_BATCHES && limits.size <= MAX_META_BYTES);
  const bodies = db.prepare(`SELECT count(*) AS count, coalesce(max(length(bytes)),0) AS size,
    coalesce(sum(length(bytes)),0) AS total, coalesce(max(length(reference)),0) AS ref_size FROM bodies WHERE start=?`).get(start);
  requireJournal(bodies.count <= MAX_RECORDS + MAX_SERVICE_RECORDS && bodies.size <= MAX_BODY &&
    bodies.total <= dataBytes(byteLimit) + SERVICE_BYTES && bodies.ref_size <= 1024);
  return {
    entries: db.prepare("SELECT ordinal, meta FROM entries WHERE start=? ORDER BY ordinal").all(start),
    bodies: db.prepare("SELECT ordinal, position, opaque_id, reference, bytes FROM bodies WHERE start=? ORDER BY ordinal, position").all(start),
  };
}

function refRecord(ref, records, format, source) {
  const row = records.get(ref?.opaque_id);
  requireJournal(row && exactRef(row.ref, ref) && row.ref.format_id === format && row.ref.source_id === source);
  return row;
}

function attemptKey(reservation, event) {
  return isDeepStrictEqual(reservation.binding, event.binding) && reservation.correlation_id === event.correlation_id &&
    reservation.operation_kind === event.operation_kind && isDeepStrictEqual(reservation.operation, event.operation) &&
    reservation.source_id === event.source_id && reservation.boundary_id === event.boundary_id;
}

function addObservation(snapshot, detail, row) {
  const event = row.event;
  const { identity, registration, attempts, records } = snapshot;
  const id = event.binding.attempt_id;
  if (event.event_kind === "LOSS") {
    const attempt = attempts.get(detail.attempt_id);
    const expected = attempt?.expected;
    requireJournal(expected && !attempt.loss && expected.sequence === event.range.first_sequence &&
      event.range.count === 1 && expected.source_id === event.source_id && expected.boundary_id === event.boundary_id &&
      event.range.last_sequence === expected.sequence);
    const manifest = refRecord(event.range.resolver_ref, records, "broker-loss-index", event.source_id);
    requireJournal(manifest.ordinal === row.ordinal && manifest.bytes.equals(jsonBytes({ kind: "LOSS", expected })));
    attempt.loss = row;
    snapshot.losses.push(event.range);
    return;
  }
  if (event.event_kind === "DENIED") {
    const denied = refRecord(event.operation.observation_ref, records, "broker-denial", event.source_id);
    requireJournal(denied.ordinal === row.ordinal && denied.bytes.equals(jsonBytes({ reason: event.reason })));
    return;
  }
  requireJournal(id === detail.attempt_id && event.operation.mode === "DECLARED");
  if (event.event_kind === "RESERVATION") {
    const wire = detail.wire_request_id;
    const step = registration.plan.steps[wire - 1];
    const route = registration.contract.safety.operations.find((candidate) => candidate.operation_kind === event.operation_kind);
    requireJournal(!attempts.has(id) && wire === attempts.size + 1 && wire <= registration.limits.maxCalls &&
      step && operations.get(step.method) === event.operation_kind && route && event.source_id === route.source_id &&
      event.boundary_id === route.boundary_id && event.operation.destination_id === route.destination_id &&
      registration.contract.effects.effects.some((effect) => effect.required && effect.effect_id === event.binding.effect_id &&
        effect.operation_kinds.includes(event.operation_kind)));
    const request = refRecord(detail.reservation_ref, records, "broker-json-rpc-request", event.source_id);
    requireJournal(request.ordinal === row.ordinal && request.bytes.length <= registration.limits.byteLimit &&
      request.bytes.equals(Buffer.from(fixtureRequest(wire, step.method, registration.contract.input.value.address))));
    attempts.set(id, { reservation: row, wire, request: request.ref });
    return;
  }
  const attempt = attempts.get(id);
  requireJournal(attempt && attemptKey(attempt.reservation.event, event) && event.wire_request_id === attempt.wire &&
    isDeepStrictEqual(attempt.request, event.request_ref) && event.request_ref.backend_id === identity.backend_id);
  if (event.event_kind === "DISPATCH") {
    requireJournal(!attempt.dispatch);
    attempt.dispatch = row;
    return;
  }
  requireJournal(attempt.dispatch && !attempt.response && !attempt.expected &&
    !validateWitnessPair(attempt.dispatch.event, event).length);
  if (event.outcome.type === "HTTP") {
    const body = refRecord(event.outcome.response_ref, records, "broker-json-rpc-response", event.source_id);
    requireJournal(body.ordinal === row.ordinal && body.bytes.length <= registration.limits.byteLimit);
  } else requireJournal(event.outcome.type === "TRANSPORT_ERROR");
  attempt.response = row;
}

function addExpectation(snapshot, expected, sequences) {
  const attempt = snapshot.attempts.get(expected?.attempt_id);
  requireJournal(attempt?.dispatch && !attempt.response && !attempt.expected &&
    snapshot.registration.plan.dropResponseAt === attempt.wire && Number.isInteger(expected.status) &&
    expected.status >= 100 && expected.status <= 599 && expected.epoch === EPOCH && expected.stream_id === STREAM);
  const { event } = attempt.dispatch;
  requireJournal(expected.source_id === event.source_id && expected.boundary_id === event.boundary_id &&
    expected.sequence === (sequences.get(event.source_id) ?? 0) + 1);
  sequences.set(event.source_id, expected.sequence);
  attempt.expected = expected;
}

export function observedRanges(snapshot) {
  const grouped = new Map();
  for (const row of snapshot.events) {
    const source = row.event.source_id;
    if (!grouped.has(source)) grouped.set(source, []);
    grouped.get(source).push(row);
  }
  const ranges = [];
  const records = [];
  function append(source, segment) {
    const events = segment.map(({ event, bytes, ordinal }) => ({ ordinal, sequence: event.sequence, event_id: event.event_id, digest: digest(bytes) }));
    const bytes = jsonBytes({ kind: "OBSERVED", events });
    const ref = recordRef(snapshot.identity, source, `range${ranges.length + 1}`, "broker-range-index", bytes);
    ranges.push(rangeRef(ref, events[0].sequence, events.at(-1).sequence));
    records.push({ ref, bytes });
  }
  for (const [source, rows] of grouped) {
    let segment = [];
    for (const row of rows) {
      if (segment.length && segment.at(-1).event.sequence + 1 !== row.event.sequence) {
        append(source, segment);
        segment = [];
      }
      segment.push(row);
    }
    append(source, segment);
  }
  return { ranges, records };
}

export function loadSnapshot(db, identity) {
  const registration = readRegistration(db, identity);
  const head = registrationHead(identity, registration.bytes);
  const result = { identity, registration, head, heads: [head], records: new Map(), attempts: new Map(),
    events: [], gaps: [], losses: [], issues: new Set(), workerClosed: undefined, terminal: undefined, streams: [] };
  const rows = readRows(db, identity.start_digest, registration.limits.byteLimit);
  const sequences = new Map();
  const streamWindow = new Map();
  let index = 0;
  let ordinaryCount = 0;
  let ordinaryBytes = 0;
  let serviceCount = 0;
  let serviceBytes = 0;
  for (const { ordinal, meta } of rows.entries) {
    requireJournal(ordinal === result.head.ordinal + 1 && !result.terminal);
    const detail = internalJson(meta, MAX_META_BYTES);
    requireJournal(typeof detail?.at === "string" && Number.isFinite(Date.parse(detail.at)));
    requireJournal(!result.workerClosed || detail.stage === "TERMINAL");
    const added = [];
    while (rows.bodies[index]?.ordinal === ordinal) {
      const { opaque_id, position, reference, bytes } = rows.bodies[index++];
      const ref = internalJson(reference, 1024);
      const parsed = refSchema.safeParse(ref);
      requireJournal(parsed.success && ref.kind === "RECORD" && ref.opaque_id === opaque_id && position === added.length &&
        opaque_id.startsWith(identity.start_digest + ".") && ref.backend_id === identity.backend_id &&
        ref.namespace === identity.namespace && digest(bytes) === ref.content_digest && !result.records.has(opaque_id));
      const body = { ref, ordinal, bytes: Buffer.from(bytes), encoded: reference };
      added.push(body);
      result.records.set(opaque_id, body);
      if (detail.stage === "TERMINAL" || detail.stage === "LOSS") { serviceCount++; serviceBytes += bytes.length; }
      else { ordinaryCount++; ordinaryBytes += bytes.length; }
    }
    result.head = nextHead(result.head, meta, added);
    result.heads.push(result.head);
    if (detail.stage === "WORKER_CLOSED") {
      requireJournal(added.length === 0 && typeof detail.intact === "boolean");
      result.workerClosed = detail;
      if (!detail.intact) result.issues.add("WORKER_CAPTURE_INCOMPLETE");
      continue;
    }
    if (detail.stage === "TERMINAL") {
      const expected = observedRanges(result);
      requireJournal((detail.mode === "RECOVERED" || (detail.mode === "CLOSED" && result.workerClosed)) &&
        isDeepStrictEqual(detail.ranges, expected.ranges) &&
        expected.records.length === added.length && expected.records.every(({ ref, bytes }, i) =>
          exactRef(added[i].ref, ref) && added[i].bytes.equals(bytes)));
      result.terminal = detail;
      continue;
    }
    const events = detail.events ?? [];
    requireJournal(Array.isArray(events) && Array.isArray(detail.issues) && Array.isArray(detail.gaps) &&
      detail.issues.every((code) => diagnostic.has(code)) && detail.gaps.every((gap) => diagnostic.has(gap.code)));
    for (const code of detail.issues) result.issues.add(code);
    for (const gap of detail.gaps) {
      if (gap.prefix_ref) {
        const prefix = refRecord(gap.prefix_ref, result.records, "broker-json-rpc-prefix", gap.prefix_ref.source_id);
        requireJournal(prefix.ordinal === ordinal && prefix.bytes.length <= registration.limits.byteLimit);
      }
      result.gaps.push(gap);
    }
    if (detail.stage === "GAP" || detail.stage === "EXPECT") {
      requireJournal(events.length === 0 && added.length === 0);
      if (detail.stage === "EXPECT") addExpectation(result, detail.expected, sequences);
      continue;
    }
    requireJournal(events.length === 1 && result.events.length < MAX_EVENTS);
    const parsed = parseRecord(events[0]);
    requireJournal(parsed.status === "VALID" && parsed.value.kind === "WITNESS_EVENT");
    const event = parsed.value;
    const { source_id, sequence, observed_at } = event;
    requireJournal(event.event_kind === detail.stage && event.stream_id === STREAM && event.epoch === EPOCH &&
      sequence === (sequences.get(source_id) ?? 0) + 1 &&
      !validateObservationStart(event, registration.start, identity.start_digest).length);
    sequences.set(source_id, sequence);
    const range = streamWindow.get(source_id);
    requireJournal(!range || observed_at >= range.ended_at);
    streamWindow.set(source_id, { source_id, stream_id: STREAM, epoch: EPOCH, high_water: sequence,
      started_at: range?.started_at ?? observed_at, ended_at: observed_at });
    const row = { ordinal, event, bytes: jsonBytes(events[0]) };
    addObservation(result, detail, row);
    const newRefs = [detail.reservation_ref, event.operation?.observation_ref, event.outcome?.response_ref,
      event.range?.resolver_ref, ...detail.gaps.map(({ prefix_ref }) => prefix_ref)].filter(Boolean);
    requireJournal(newRefs.length === added.length && newRefs.every((ref, i) => exactRef(ref, added[i].ref)));
    result.events.push(row);
  }
  requireJournal(index === rows.bodies.length && ordinaryCount <= MAX_RECORDS && ordinaryBytes <= dataBytes(registration.limits.byteLimit) &&
    serviceCount <= MAX_SERVICE_RECORDS && serviceBytes <= SERVICE_BYTES &&
    !validateWitnessSequence(result.events.map(({ event }) => event)).length);
  result.streams = [...sequences].map(([source_id, high_water]) => ({ ...streamWindow.get(source_id), high_water }));
  return result;
}
