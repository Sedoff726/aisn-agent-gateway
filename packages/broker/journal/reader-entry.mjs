import { resolveJournal } from "./resolver.mjs";

// One private operator request per process. Public and caller IPC never invoke this entrypoint.
if (typeof process.send === "function") process.once("message", (request) => {
  const result = resolveJournal(request);
  process.send(result, () => { if (process.connected) process.disconnect(); });
});
