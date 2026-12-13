import { closeSync, constants, lstatSync, openSync, readdirSync, realpathSync } from "node:fs";
import { isAbsolute, join, parse, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  internalJson, jsonBytes, MAX_BATCHES, MAX_BODY, MAX_META_BYTES, MAX_SERVICE_RECORDS, nextHead,
  requireJournal, sameRegistry,
} from "./primitives.mjs";

const PAGE = 4096;
const MAX_PAGES = 16_384;
const MAX_DB = PAGE * MAX_PAGES;
const MAX_ROLLBACK = 65 * 1024 * 1024;
const APP_ID = 0x4149534e;
const VERSION = 302;
const DB_FILE = "broker.sqlite";

export function privateDirectory(directory) {
  requireJournal(typeof directory === "string" && directory.length <= 512 && isAbsolute(directory) &&
    resolve(directory) === directory && realpathSync(directory) === directory, "UNSAFE_JOURNAL_PATH");
  let path = parse(directory).root;
  for (const component of directory.slice(path.length).split(sep)) {
    path = join(path, component);
    const stat = lstatSync(path);
    requireJournal(stat.isDirectory(), "UNSAFE_JOURNAL_PATH");
    if (path === directory) requireJournal(stat.uid === process.getuid() && (stat.mode & 0o7777) === 0o700, "UNSAFE_JOURNAL_PATH");
    else requireJournal(!(stat.mode & 0o022) || (stat.mode & 0o1000), "UNSAFE_JOURNAL_PATH");
  }
  return directory;
}

function statIfPresent(path) {
  try { return lstatSync(path); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
}

export function privateFile(path, limit) {
  const stat = statIfPresent(path);
  if (!stat) return;
  requireJournal(stat.isFile() && stat.uid === process.getuid() && (stat.mode & 0o7777) === 0o600 && stat.nlink === 1,
    "UNSAFE_JOURNAL_PATH");
  requireJournal(stat.size <= limit, "JOURNAL_LIMIT");
  return stat;
}

function checkFiles(path) {
  requireJournal(!statIfPresent(path + "-wal") && !statIfPresent(path + "-shm"), "JOURNAL_FORMAT");
  privateFile(path + "-journal", MAX_ROLLBACK);
  return privateFile(path, MAX_DB);
}

export function transaction(db, work, write = true) {
  db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
  try {
    const value = work();
    db.exec("COMMIT");
    return value;
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch { /* SQLite may already have rolled back after an I/O failure. */ }
    throw error;
  }
}

function initialize(db, registry) {
  db.exec(`PRAGMA page_size=${PAGE}; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;`);
  transaction(db, () => {
    db.exec(`CREATE TABLE settings (id INTEGER PRIMARY KEY CHECK(id=1), registry BLOB NOT NULL) STRICT;
      CREATE TABLE runs (start TEXT PRIMARY KEY, run_key TEXT NOT NULL UNIQUE, registration BLOB NOT NULL) STRICT;
      CREATE TABLE entries (start TEXT NOT NULL REFERENCES runs(start), ordinal INTEGER NOT NULL CHECK(ordinal BETWEEN 1 AND ${MAX_BATCHES}),
        meta BLOB NOT NULL, PRIMARY KEY(start, ordinal)) STRICT;
      CREATE TABLE bodies (start TEXT NOT NULL, ordinal INTEGER NOT NULL, position INTEGER NOT NULL,
        opaque_id TEXT NOT NULL, reference BLOB NOT NULL, bytes BLOB NOT NULL,
        PRIMARY KEY(start, opaque_id), UNIQUE(start, ordinal, position),
        FOREIGN KEY(start, ordinal) REFERENCES entries(start, ordinal)) STRICT;
      PRAGMA application_id=${APP_ID}; PRAGMA user_version=${VERSION};`);
    db.prepare("INSERT INTO settings (id, registry) VALUES (1, ?)").run(jsonBytes(registry));
  });
}

export function openJournalCore({ directory, registry }, mode, validateRegistry) {
  requireJournal(validateRegistry(registry), "REGISTRY_MISMATCH");
  const file = join(privateDirectory(directory), DB_FILE);
  const present = checkFiles(file);
  const create = mode === "initialize";
  if (create) requireJournal(!present && readdirSync(directory).length === 0, "JOURNAL_CONFLICT");
  requireJournal(present || create, "JOURNAL_UNAVAILABLE");
  if (create) closeSync(openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600));
  const db = new DatabaseSync(file, { readOnly: mode === "reader" });
  try {
    db.exec("PRAGMA busy_timeout=250; PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY;");
    if (mode === "reader") db.exec("PRAGMA query_only=ON;");
    if (create) initialize(db, registry);
    requireJournal(db.prepare("PRAGMA application_id").get().application_id === APP_ID &&
      db.prepare("PRAGMA user_version").get().user_version === VERSION && db.prepare("PRAGMA page_size").get().page_size === PAGE &&
      db.prepare("PRAGMA journal_mode").get().journal_mode === "delete", "JOURNAL_FORMAT");
    const stored = internalJson(db.prepare("SELECT registry FROM settings WHERE id=1").get()?.registry, 256);
    requireJournal(validateRegistry(stored) && sameRegistry(stored, registry), "REGISTRY_MISMATCH");
    if (mode !== "reader") {
      db.exec(`PRAGMA synchronous=FULL; PRAGMA cache_spill=OFF; PRAGMA cache_size=-8192;`);
      requireJournal(db.prepare(`PRAGMA max_page_count=${MAX_PAGES}`).get().max_page_count === MAX_PAGES, "JOURNAL_LIMIT");
    }
    checkFiles(file);
    return db;
  } catch (error) { db.close(); throw error; }
}

export function appendEntry(db, head, detail, records, beforeCommit) {
  const meta = jsonBytes(detail);
  const encoded = records.map(({ ref, bytes }) => ({ ref, encoded: jsonBytes(ref), bytes }));
  requireJournal(head.ordinal < MAX_BATCHES && meta.length <= MAX_META_BYTES &&
    encoded.length <= MAX_SERVICE_RECORDS && encoded.every((row) => row.bytes.length <= MAX_BODY && row.encoded.length <= 1024),
    "JOURNAL_LIMIT");
  const next = nextHead(head, meta, encoded);
  const start = head.identity.start_digest;
  transaction(db, () => {
    const last = db.prepare("SELECT coalesce(max(ordinal),0) AS ordinal FROM entries WHERE start=?").get(start);
    requireJournal(last.ordinal === head.ordinal, "JOURNAL_CONFLICT");
    db.prepare("INSERT INTO entries VALUES (?,?,?)").run(start, next.ordinal, meta);
    const put = db.prepare("INSERT INTO bodies VALUES (?,?,?,?,?,?)");
    encoded.forEach((row, index) => put.run(start, next.ordinal, index, row.ref.opaque_id, row.encoded, row.bytes));
    beforeCommit?.();
  });
  return next;
}

