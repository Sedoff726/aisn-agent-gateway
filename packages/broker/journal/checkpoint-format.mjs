import { createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { anchorShape, digest, hex, internalJson, MAX_CHECKPOINT_BYTES, requireJournal } from "./model.mjs";
import { privateDirectory, privateFile } from "./storage.mjs";

export const CHECKPOINT_FORMAT = "AISN-T32-JOURNAL-CHECKPOINT-v1";

export function signingBytes(payload) { return Buffer.concat([Buffer.from(CHECKPOINT_FORMAT + "\0"), payload]); }

export function snapshotSummary(snapshot) {
  const { registration, terminal, events } = snapshot;
  const attempts = [...snapshot.attempts.values()];
  const ended = terminal?.at ?? events.at(-1)?.event.observed_at ?? registration.registered_at;
  const withinDeadline = ended < registration.start.deadline ? ended : registration.start.deadline;
  const ended_at = withinDeadline > registration.registered_at ? withinDeadline : registration.registered_at;
  return {
    state: terminal?.mode ?? "OPEN",
    counts: {
      batches: snapshot.head.ordinal, events: events.length, records: snapshot.records.size,
      charged: attempts.length, dispatched: attempts.filter((a) => a.dispatch).length,
      responded: attempts.filter((a) => a.response).length, known_losses: snapshot.losses.length,
      unknown_sends: attempts.filter((a) => !a.dispatch).length,
      unknown_responses: attempts.filter((a) => a.dispatch && !a.response && !a.loss).length,
    },
    streams: snapshot.streams,
    window: { started_at: registration.registered_at, ended_at },
  };
}

function fromBase64(encoded, max, code) {
  requireJournal(typeof encoded === "string" && encoded.length <= Math.ceil(max * 4 / 3) + 4, code);
  const bytes = Buffer.from(encoded, "base64");
  requireJournal(bytes.length <= max && bytes.toString("base64") === encoded, code);
  return bytes;
}

export function readCheckpoint(trust, identity) {
  requireJournal(hex.safeParse(trust?.id).success && typeof trust?.file === "string" &&
    /^[a-f0-9]{64}\.checkpoint$(?![\s\S])/.test(trust.file) && typeof trust?.public_key === "string", "CHECKPOINT_UNPINNED");
  const keyBytes = fromBase64(trust.public_key, 128, "CHECKPOINT_KEY_INVALID");
  let key;
  try { key = createPublicKey({ key: keyBytes, type: "spki", format: "der" }); }
  catch { requireJournal(false, "CHECKPOINT_KEY_INVALID"); }
  requireJournal(key.asymmetricKeyType === "ed25519", "CHECKPOINT_KEY_INVALID");
  const path = join(privateDirectory(trust.directory), trust.file);
  requireJournal(privateFile(path, MAX_CHECKPOINT_BYTES), "CHECKPOINT_UNAVAILABLE");
  const bytes = readFileSync(path);
  const data = internalJson(bytes, MAX_CHECKPOINT_BYTES, "CHECKPOINT_CORRUPT");
  requireJournal(data && Object.keys(data).length === 2, "CHECKPOINT_CORRUPT");
  const payload = fromBase64(data.payload, 16 * 1024, "CHECKPOINT_CORRUPT");
  const sig = fromBase64(data.signature, 64, "CHECKPOINT_CORRUPT");
  requireJournal(sig.length === 64 && verify(null, signingBytes(payload), key, sig), "CHECKPOINT_SIGNATURE_INVALID");
  const statement = internalJson(payload, 16 * 1024, "CHECKPOINT_CORRUPT");
  requireJournal(statement?.format === CHECKPOINT_FORMAT && anchorShape.safeParse(statement.anchor).success &&
    statement.signer_key_digest === digest(keyBytes) && (statement.previous_id === null || hex.safeParse(statement.previous_id).success),
    "CHECKPOINT_CORRUPT");
  requireJournal(isDeepStrictEqual(statement.anchor.identity, identity), "RUN_MISMATCH");
  const id = digest(bytes);
  requireJournal(id === trust.id, "CHECKPOINT_STALE");
  return { id, bytes, statement };
}

export function checkSnapshot(checkpoint, snapshot) {
  const { statement } = checkpoint;
  requireJournal(isDeepStrictEqual(statement.anchor, snapshot.head) &&
    isDeepStrictEqual(statement.issuer, snapshot.registration.start.authorities.witness) &&
    isDeepStrictEqual(statement.summary, snapshotSummary(snapshot)), "CHECKPOINT_DATA_MISMATCH");
}
