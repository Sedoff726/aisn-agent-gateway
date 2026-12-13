import {
  dataBytes, identityFor, identityKey, internalJson, jsonBytes, MAX_APPROVAL_BYTES, MAX_BATCHES,
  MAX_RECORDS, MAX_RUNS, registrationHead, registryShape, requireJournal, sameRegistry, SERVICE_BYTES,
} from "./model.mjs";
import { openJournalCore, transaction, appendEntry } from "./storage-core.mjs";
export { privateDirectory, privateFile, transaction, appendEntry } from "./storage-core.mjs";

const faults = new Set(["RESERVATION_ROLLBACK", "DISPATCH_ROLLBACK", "RESPONSE_ROLLBACK", "PAUSE_RESERVATION"]);
export function openJournal(config, mode) {
  return openJournalCore(config, mode, value => registryShape.safeParse(value).success);
}
export function provisionJournal(config) { openJournal(config, "initialize").close(); }

export function openBrokerJournal(config, publishAnchor) {
  requireJournal(config.fault === undefined || faults.has(config.fault), "JOURNAL_CONFIG");
  const db = openJournal(config, "broker");
  return {
    close: () => db.close(),
    register(approved, admitted, plan, limits) {
      const { binding, contract } = admitted;
      const identity = identityFor(contract.registry, binding);
      requireJournal(sameRegistry(identity, config.registry), "REGISTRY_MISMATCH");
      const registration = jsonBytes({ approved, plan, limits, registered_at: new Date().toISOString() });
      requireJournal(registration.length <= MAX_APPROVAL_BYTES, "JOURNAL_LIMIT");
      const start = identity.start_digest;
      transaction(db, () => {
        const duplicate = db.prepare("SELECT start, length(registration) AS size FROM runs WHERE start=? OR run_key=?").get(start, identityKey(identity));
        if (duplicate) {
          requireJournal(duplicate.start === start && duplicate.size <= MAX_APPROVAL_BYTES, "JOURNAL_CONFLICT");
          const bytes = db.prepare("SELECT registration FROM runs WHERE start=?").get(start).registration;
          const { approved: accepted, plan: acceptedPlan, limits: acceptedLimits } = internalJson(bytes, MAX_APPROVAL_BYTES);
          const original = jsonBytes([accepted, acceptedPlan, acceptedLimits]);
          requireJournal(false, original.equals(jsonBytes([approved, plan, limits])) ? "DUPLICATE_ID" : "JOURNAL_CONFLICT");
        }
        requireJournal(db.prepare("SELECT count(*) AS n FROM runs").get().n < MAX_RUNS, "JOURNAL_LIMIT");
        db.prepare("INSERT INTO runs VALUES (?,?,?)").run(start, identityKey(identity), registration);
      });
      let head = registrationHead(identity, registration);
      let bodyBytes = 0;
      let bodyCount = 0;
      let serviceBytes = 0;
      let serviceCount = 0;
      let closed = false;
      publishAnchor(head, "REGISTER");
      return {
        pauseReservation: config.fault === "PAUSE_RESERVATION",
        append(detail, records) {
          const service = detail.stage === "LOSS";
          const size = records.reduce((total, row) => total + row.bytes.length, 0);
          // Leave separate slots for the writer's close marker and operator's terminal commit.
          const bound = MAX_BATCHES - (detail.stage === "WORKER_CLOSED" ? 1 : 2);
          requireJournal(!closed && head.ordinal < bound && (service ?
            serviceCount + records.length <= 4 && serviceBytes + size <= SERVICE_BYTES / 4 :
            bodyCount + records.length <= MAX_RECORDS && bodyBytes + size <= dataBytes(limits.byteLimit)), "JOURNAL_LIMIT");
          head = appendEntry(db, head, detail, records, () => {
            requireJournal(config.fault !== `${detail.stage}_ROLLBACK`, "JOURNAL_WRITE_FAILED");
          });
          if (service) { serviceBytes += size; serviceCount += records.length; }
          else { bodyBytes += size; bodyCount += records.length; }
          closed = detail.stage === "WORKER_CLOSED";
          publishAnchor(head, detail.stage);
        },
      };
    },
  };
}
