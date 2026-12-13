import { generateKeyPairSync } from "node:crypto";
import { EventEmitter } from "node:events";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { launchBroker } from "../../packages/broker/host.mjs";
import { exchange } from "../../packages/broker/ipc.mjs";
import { sealCheckpoint } from "../../packages/broker/journal/checkpoint.mjs";
import { identityFor } from "../../packages/broker/journal/model.mjs";
import { resolveIndependently } from "../../packages/broker/journal/reader.mjs";
import { provisionJournal } from "../../packages/broker/journal/storage.mjs";
import { accountStep, genesisStep } from "../t2/fixtures.mjs";
import { brokerCore, loopbackFixture, newApproval, planFor, submission } from "../t31/fixtures.mjs";

export const registry = Object.freeze({ backend_id: "fixture-store", namespace: "fixture-namespace" });
export const databasePath = (journal) => join(journal.directory, "broker.sqlite");

export function operator(t, expectedRegistry = registry) {
  const root = mkdtempSync(join(tmpdir(), "aisn-t32-test-"));
  const journal = { directory: join(root, "journal"), registry: expectedRegistry };
  const directory = join(root, "checkpoints");
  for (const path of [journal.directory, directory]) mkdirSync(path, { mode: 0o700 });
  const { privateKey } = generateKeyPairSync("ed25519");
  const cleanups = [];
  const close = async () => {
    try { for (const cleanup of cleanups.reverse()) await cleanup(); }
    finally { rmSync(root, { recursive: true, force: true }); }
  };
  let closed;
  t.after(() => (closed ??= close()));
  provisionJournal(journal);
  return { root, journal, directory, privateKey, addCleanup: (callback) => cleanups.push(callback), close: () => (closed ??= close()) };
}

export function copyJournal(op) {
  const journal = { directory: mkdtempSync(join(op.root, "copy-")), registry: op.journal.registry };
  copyFileSync(databasePath(op.journal), databasePath(journal));
  return journal;
}

export function withDatabase(journal, operation, readOnly = true) {
  const db = new DatabaseSync(databasePath(journal), { readOnly, enableForeignKeyConstraints: false });
  try { return operation(db); } finally { db.close(); }
}

export function splitAccountSource(body) {
  const source_id = "fixture-account-source";
  body.safety.sources.push(source_id);
  const account = body.safety.operations.find(({ operation_kind }) => operation_kind === "rpc.account.read");
  account.source_id = source_id;
  body.coverage.scopes.push({ source_id, boundary_id: account.boundary_id });
}

export async function journalFixture(t, {
  issued = newApproval(), steps = [genesisStep(), accountStep()], adjust = () => {}, fault,
} = {}) {
  const op = operator(t);
  const server = await loopbackFixture(steps);
  op.addCleanup(server.close);
  const phases = new EventEmitter();
  const anchors = [];
  const host = await launchBroker(issued.host.manifest, { journal: { ...op.journal, fault }, onAnchor: (head, stage) => {
    anchors.push({ head, stage });
    phases.emit(stage, head);
  } });
  op.addCleanup(host.close);
  const plan = planFor(issued, server, steps);
  adjust(plan);
  const grant = await host.register(issued.host, plan);
  if (grant.code) throw new Error("Journal fixture registration refused: " + grant.code);
  const identity = identityFor(op.journal.registry, issued.host.binding);
  const core = brokerCore(issued.host.manifest, grant, host);
  const seal = (terminal = undefined, previous = undefined) => sealCheckpoint({ ...op, identity,
    anchor: host.anchor(identity.start_digest), terminal, previous });
  return { ...op, identity, issued, host, phases, anchors, server, steps, plan, grant, seal,
    async finish() { await host.close(); return seal("CLOSED"); },
    run: () => core.run(issued.request, issued.host),
    resolve: (trust, action = "snapshot", ref = undefined, override = {}) =>
      resolveIndependently({ journal: op.journal, identity, trust, action, ref, ...override }),
    send: (frame = submission(grant), signal) => exchange(grant.channel, frame, signal),
  };
}
