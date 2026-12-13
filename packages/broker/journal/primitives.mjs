import { createHash } from "node:crypto";

export const MAX_RUNS = 4;
export const MAX_EVENTS = 48;
export const MAX_RECORDS = 32;
export const MAX_SERVICE_RECORDS = 16;
export const SERVICE_BYTES = 128 * 1024;
export const MAX_BATCHES = 64;
export const MAX_META_BYTES = 24 * 1024;
export const MAX_APPROVAL_BYTES = 128 * 1024;
export const MAX_CHECKPOINT_BYTES = 24 * 1024;
export const MAX_BODY = 2 * 1024 * 1024;
export const STREAM = "t32-broker";
export const EPOCH = 1;

export const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const jsonBytes = (value) => Buffer.from(JSON.stringify(value), "utf8");
export const dataBytes = (bound) => 4 * bound + 16_384;

export class JournalError extends Error {
  constructor(code) { super(code); this.code = code; }
}

export function requireJournal(condition, code = "JOURNAL_CORRUPT") {
  if (!condition) throw new JournalError(code);
}

export function failure(error) {
  const reason = error instanceof JournalError ? error.code :
    [11, 26].includes(error?.errcode) ? "JOURNAL_CORRUPT" : "JOURNAL_UNAVAILABLE";
  return { authority: "UNVERIFIED", checkpoint_state: reason === "CHECKPOINT_STALE" ? "STALE" : "UNKNOWN", code: reason };
}

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
export function internalJson(bytes, limit, code = "JOURNAL_CORRUPT") {
  requireJournal(bytes instanceof Uint8Array && bytes.length <= limit, code);
  try {
    const text = utf8.decode(bytes);
    const value = JSON.parse(text);
    requireJournal(JSON.stringify(value) === text, code);
    return value;
  } catch { throw new JournalError(code); }
}

export function identityFor(registry, binding) {
  return {
    backend_id: registry.backend_id, namespace: registry.namespace,
    scope: binding.scope, task_id: binding.task_id, run_id: binding.run_id, start_digest: binding.start_digest,
  };
}

export function identityKey({ backend_id, namespace, scope, task_id, run_id }) {
  return JSON.stringify([backend_id, namespace, scope, task_id, run_id]);
}

export function sameRegistry(a, b) { return a.backend_id === b.backend_id && a.namespace === b.namespace; }

// Every field is length-delimited. Record order is the write order within a transaction.
function commitment(domain, parts) {
  const hash = createHash("sha256").update(domain + "\0");
  for (const part of parts) {
    const bytes = typeof part === "string" ? Buffer.from(part, "utf8") : part;
    const length = Buffer.alloc(4);
    length.writeUInt32BE(bytes.length);
    hash.update(length).update(bytes);
  }
  return hash.digest("hex");
}

export function registrationHead(identity, registration) {
  return { identity, ordinal: 0, root: commitment("AISN-T32-REGISTRATION-v1", [jsonBytes(identity), registration]) };
}

export function nextHead(previous, meta, records) {
  const ordinal = previous.ordinal + 1;
  const parts = [previous.root, String(ordinal), meta];
  for (const record of records) parts.push(record.encoded, record.bytes);
  return { identity: previous.identity, ordinal, root: commitment("AISN-T32-APPEND-v1", parts) };
}

