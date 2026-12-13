import { checkSnapshot, readCheckpoint } from "./checkpoint-format.mjs";
import { coverageFor, unresolvedAttempts } from "./coverage.mjs";
import { exactRef, failure, internalJson, refSchema, requireJournal, SERVICE_BYTES } from "./model.mjs";
import { loadSnapshot } from "./snapshot.mjs";
import { openJournal, privateDirectory, transaction } from "./storage.mjs";

function exactRecord(snapshot, ref, coverage, checkpoint) {
  if (coverage.some(({ checkpoint_ref }) => exactRef(checkpoint_ref, ref))) return Buffer.from(checkpoint.bytes);
  const stored = snapshot.records.get(ref.opaque_id);
  requireJournal(stored && exactRef(stored.ref, ref), "INVALID_REFERENCE");
  return Buffer.from(stored.bytes);
}

export function resolveJournal({ journal, identity, trust, action, ref }) {
  try {
    const checkpoint = readCheckpoint(trust, identity);
    requireJournal(privateDirectory(trust.directory) !== privateDirectory(journal.directory), "UNSAFE_JOURNAL_PATH");
    const db = openJournal(journal, "reader");
    let snapshot;
    try { snapshot = transaction(db, () => loadSnapshot(db, identity), false); }
    finally { db.close(); }
    checkSnapshot(checkpoint, snapshot);
    const coverage = coverageFor(snapshot, checkpoint);
    const base = { authority: "UNVERIFIED", checkpoint_state: "CURRENT", health: "AVAILABLE", scope: "BROKER_ROUTE_ONLY" };
    if (action === "snapshot") return {
      ...base, summary: checkpoint.statement.summary, checkpoint_id: checkpoint.id, coverage,
      whole_environment: "UNKNOWN", local_result: "UNOBSERVED", diagnostics: [...snapshot.issues], gaps: snapshot.gaps,
      pending: unresolvedAttempts(snapshot), events: snapshot.events.map(({ event }) => event),
      ranges: snapshot.terminal?.ranges ?? [], losses: snapshot.losses,
    };
    const parsed = refSchema.safeParse(ref);
    requireJournal(parsed.success, "INVALID_REFERENCE");
    if (action === "resolveRecord" && ref.kind === "RECORD") return { ...base, bytes: exactRecord(snapshot, ref, coverage, checkpoint) };
    if (action === "resolveRange" && ref.kind === "EVENT_RANGE") {
      const declared = [...(snapshot.terminal?.ranges ?? []), ...snapshot.losses].find((candidate) => exactRef(candidate, ref));
      requireJournal(declared, "INVALID_REFERENCE");
      const bytes = exactRecord(snapshot, declared.resolver_ref, coverage, checkpoint);
      const index = internalJson(bytes, SERVICE_BYTES);
      if (index.kind === "LOSS") return { ...base, range: declared, range_state: "LOSS", bytes };
      const events = snapshot.events.filter(({ event }) => event.source_id === declared.source_id &&
        event.stream_id === declared.stream_id && event.epoch === declared.epoch &&
        event.sequence >= declared.first_sequence && event.sequence <= declared.last_sequence);
      requireJournal(index.kind === "OBSERVED" && events.length === declared.count);
      return { ...base, range: declared, range_state: "OBSERVED", bytes, event_bytes: events.map((row) => row.bytes) };
    }
    requireJournal(false, "INVALID_REFERENCE");
  } catch (error) { return failure(error); }
}
