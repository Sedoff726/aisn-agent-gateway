import { createPublicKey, randomBytes, sign } from "node:crypto";
import { closeSync, fsyncSync, linkSync, openSync, unlinkSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { CHECKPOINT_FORMAT, readCheckpoint, signingBytes, snapshotSummary } from "./checkpoint-format.mjs";
import { anchorShape, digest, failure, jsonBytes, MAX_CHECKPOINT_BYTES, requireJournal } from "./model.mjs";
import { loadSnapshot, observedRanges } from "./snapshot.mjs";
import { appendEntry, openJournal, privateDirectory, transaction } from "./storage.mjs";

function publish(directory, name, bytes) {
  const temporary = join(directory, `.checkpoint-${randomBytes(12).toString("hex")}`);
  const fd = openSync(temporary, "wx", 0o600);
  try {
    try { writeFileSync(fd, bytes); fsyncSync(fd); }
    finally { closeSync(fd); }
    linkSync(temporary, join(directory, name));
  } finally { unlinkSync(temporary); }
  const dir = openSync(directory, "r");
  try { fsyncSync(dir); } finally { closeSync(dir); }
}

// Invoke after broker.close() or observed worker exit for a terminal commit. An OPEN checkpoint only reads.
export function sealCheckpoint({ journal, directory, identity, anchor, privateKey, previous, terminal }) {
  let committed;
  try {
    requireJournal(anchorShape.safeParse(anchor).success && isDeepStrictEqual(anchor.identity, identity), "JOURNAL_ANCHOR_UNAVAILABLE");
    requireJournal(privateKey?.type === "private" && privateKey.asymmetricKeyType === "ed25519", "CHECKPOINT_KEY_INVALID");
    requireJournal(terminal === undefined || ["CLOSED", "RECOVERED"].includes(terminal), "JOURNAL_CONFIG");
    const target = privateDirectory(directory);
    const location = relative(privateDirectory(journal.directory), target);
    requireJournal(location.startsWith(".." + sep), "UNSAFE_JOURNAL_PATH");
    const publicKey = createPublicKey(privateKey).export({ type: "spki", format: "der" });
    const public_key = publicKey.toString("base64");
    const prior = previous ? readCheckpoint(previous, identity) : undefined;
    requireJournal(!previous || previous.public_key === public_key, "CHECKPOINT_KEY_INVALID");

    const db = openJournal(journal, terminal ? "recovery" : "reader");
    let snapshot;
    try {
      snapshot = transaction(db, () => loadSnapshot(db, identity), false);
      requireJournal(isDeepStrictEqual(snapshot.head, anchor), "JOURNAL_ANCHOR_MISMATCH");
      if (prior) {
        const base = prior.statement.anchor;
        requireJournal(isDeepStrictEqual(snapshot.heads[base.ordinal], base) &&
          (terminal || base.ordinal < snapshot.head.ordinal), "CHECKPOINT_PREDECESSOR_MISMATCH");
      }
      if (terminal) {
        requireJournal(!snapshot.terminal, "JOURNAL_CONFLICT");
        requireJournal(terminal === "RECOVERED" || snapshot.workerClosed, "JOURNAL_UNFINISHED");
        const index = observedRanges(snapshot);
        committed = appendEntry(db, snapshot.head, { stage: "TERMINAL", mode: terminal, at: new Date().toISOString(), ranges: index.ranges },
          index.records);
        snapshot = transaction(db, () => loadSnapshot(db, identity), false);
        requireJournal(isDeepStrictEqual(snapshot.head, committed), "JOURNAL_ANCHOR_MISMATCH");
      }
    } finally { db.close(); }

    const statement = {
      format: CHECKPOINT_FORMAT, issuer: snapshot.registration.start.authorities.witness,
      signer_key_digest: digest(publicKey), previous_id: prior?.id ?? null,
      anchor: snapshot.head, summary: snapshotSummary(snapshot), sealed_at: new Date().toISOString(),
    };
    const payload = jsonBytes(statement);
    requireJournal(payload.length <= 16 * 1024, "CHECKPOINT_LIMIT");
    const artifact = jsonBytes({ payload: payload.toString("base64"), signature: sign(null, signingBytes(payload), privateKey).toString("base64") });
    requireJournal(artifact.length <= MAX_CHECKPOINT_BYTES, "CHECKPOINT_LIMIT");
    const id = digest(artifact);
    const file = `${id}.checkpoint`;
    try { publish(target, file, artifact); }
    catch { return { authority: "UNVERIFIED", checkpoint_state: "UNKNOWN", code: "CHECKPOINT_PUBLICATION_FAILED", anchor: snapshot.head }; }
    return { authority: "UNVERIFIED", integrity: "SEALED", anchor: snapshot.head,
      trust: { id, file, directory: target, public_key }, summary: statement.summary };
  } catch (error) {
    return { ...failure(error), ...(committed ? { anchor: committed } : {}) };
  }
}
