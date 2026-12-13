import { AMS_VERSION, parseRecord } from "#aisn/ams";
import { pinnedReplyBytes } from "../wire.mjs";
import { snapshotSummary } from "./checkpoint-format.mjs";
import { EPOCH, recordRef, requireJournal, STREAM } from "./model.mjs";

export function unresolvedAttempts(snapshot) {
  const pending = [];
  for (const [attempt_id, attempt] of snapshot.attempts) {
    if (!attempt.dispatch) pending.push({ attempt_id, code: "SEND_UNKNOWN" });
    else if (!attempt.response && !attempt.loss) pending.push({ attempt_id,
      code: attempt.expected ? "EXPECTED_SLOT_UNRESOLVED" : "RESPONSE_UNKNOWN" });
  }
  return pending;
}

function acceptedObservation(attempt, snapshot) {
  const event = attempt.response?.event;
  const expected = snapshot.registration.plan.steps[attempt.wire - 1]?.expected;
  if (!event || event.outcome.type !== "HTTP" || event.outcome.status_code !== 200 || expected?.status !== 200 || !expected.pin) return false;
  const body = snapshot.records.get(event.outcome.response_ref.opaque_id);
  return expected.digest === body.ref.content_digest && pinnedReplyBytes(attempt.wire, expected.pin).equals(body.bytes);
}

export function coverageFor(snapshot, checkpoint) {
  const { contract, binding } = snapshot.registration;
  const summary = snapshotSummary(snapshot);
  const pending = unresolvedAttempts(snapshot);
  const incomplete = pending.length > 0 || snapshot.issues.size > 0 || snapshot.gaps.length > 0 || summary.state !== "CLOSED";
  const responseAttempts = [...snapshot.attempts.values()].filter((attempt) => acceptedObservation(attempt, snapshot));
  const accountReached = responseAttempts.some(({ response }) => response.event.operation_kind === "rpc.account.read");
  const records = [];
  for (const { source_id, boundary_id } of contract.coverage.scopes) {
    const scoped = snapshot.events.filter(({ event }) => event.source_id === source_id && event.boundary_id === boundary_id);
    const losses = scoped.filter(({ event }) => event.event_kind === "LOSS").map(({ event }) => event.range);
    const obligations = contract.effects.effects.filter((effect) => contract.coverage.required_obligations.includes(effect.effect_id) &&
      contract.safety.operations.some((operation) => effect.operation_kinds.includes(operation.operation_kind) &&
        operation.source_id === source_id && operation.boundary_id === boundary_id)).map((effect) => {
      const observed = scoped.some(({ event }) => event.binding.effect_id === effect.effect_id);
      const covered = accountReached && effect.operation_kinds.every((kind) => responseAttempts.some(({ response }) =>
        response.event.operation_kind === kind && response.event.source_id === source_id && response.event.boundary_id === boundary_id &&
        response.event.binding.effect_id === effect.effect_id));
      return { effect_id: effect.effect_id, completeness: incomplete ? (observed ? "INCOMPLETE" : "UNKNOWN") :
        (covered ? "COMPLETE" : "UNKNOWN") };
    });
    const parsed = parseRecord({
      kind: "COVERAGE", schema_version: AMS_VERSION, binding, boundaries: [boundary_id], source_id,
      stream_id: STREAM, epoch: EPOCH, window: summary.window, health: "AVAILABLE", checkpoint_state: "CURRENT",
      checkpoint_ref: recordRef(snapshot.identity, source_id, "checkpoint", "broker-checkpoint", checkpoint.bytes),
      enforcement: scoped.length ? "OBSERVED_ONLY" : "UNOBSERVED",
      obligations, losses, unknown_spans: incomplete ? [summary.window] : [],
    });
    requireJournal(parsed.status === "VALID");
    records.push(parsed.value);
  }
  return records;
}
