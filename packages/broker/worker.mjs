import { randomBytes } from "node:crypto";
import { Socket } from "node:net";
import { parseModuleManifest } from "#aisn/ams";
import { encodeFrame, FIRST_RUN_FD, FRAME_TIMEOUT_MS, MAX_RUNS, readFrame, REQUEST_FRAME_BYTES } from "./ipc.mjs";
import { failure } from "./journal/model.mjs";
import { registerRun } from "./run.mjs";

const runs = new Map();
let manifest;
let busy = false;
let closing;
let journal;

function openChannel(slot, run) {
  const channel = new Socket({ fd: FIRST_RUN_FD + slot, readable: true, writable: true });
  const peer = new AbortController();
  const close = () => { peer.abort(); channel.destroy(); };
  channel.on("error", close).once("end", close).once("close", close);
  const done = (async () => {
    while (!channel.destroyed) {
      let request;
      try { request = await readFrame(channel, REQUEST_FRAME_BYTES, FRAME_TIMEOUT_MS, true); }
      catch (error) {
        if (channel.destroyed) return;
        const code = error.code;
        const response = run.rejectFrame(code === "SIZE_LIMIT" || code === "RPC_TIMEOUT" ||
          code === "MALFORMED_INPUT" ? code : "RPC_UNAVAILABLE");
        channel.pause();
        channel.end(encodeFrame(response), close);
        return;
      }
      channel.once("data", close);
      const response = await run.submit(request, peer.signal);
      channel.off("data", close);
      if (channel.destroyed) return;
      channel.pause();
      await new Promise((resolve, reject) => channel.write(encodeFrame(response), (error) => {
        if (error) reject(error);
        else resolve();
      }));
    }
  })().catch(close);
  return { close, done };
}

function shutdown(graceful = false) {
  closing ??= (async () => {
    for (const { close } of runs.values()) close();
    try {
      await Promise.all([...runs.values()].map(({ done }) => done));
      if (graceful) for (const { run } of runs.values()) {
        try { run.finishCapture(); } catch { /* Missing close marker must be handled as recovery. */ }
      }
    } finally { journal?.close(); }
  })();
  return closing;
}

async function control(action, data) {
  if (action === "boot" && !manifest) {
    const parsed = parseModuleManifest(data.manifest);
    if (parsed.status !== "VALID" || parsed.value.module.module_id !== "solana.account.inspect") return { code: "APPROVAL_MISMATCH" };
    if (data.journal !== undefined) {
      const { openBrokerJournal } = await import("./journal/storage.mjs");
      if (closing || !process.connected) return { code: "EVIDENCE_UNAVAILABLE" };
      journal = openBrokerJournal(data.journal, (anchor, stage) => {
        if (process.connected) process.send({ anchor, stage }, () => {});
      });
    }
    manifest = parsed.value;
    return { ready: true };
  }
  if (action === "close") {
    await shutdown(true);
    return { closed: true };
  }
  if (!manifest || closing) return { code: "EVIDENCE_UNAVAILABLE" };
  if (action === "register") {
    if (runs.size >= MAX_RUNS) return { code: "SIZE_LIMIT" };
    const handle = randomBytes(16).toString("hex");
    const run = await registerRun(data.approved, manifest, data.plan, handle, journal);
    if ("code" in run) return run;
    if (closing || !process.connected) return { code: "EVIDENCE_UNAVAILABLE" };
    if ([...runs.values()].some((entry) => entry.run.binding.start_digest === run.binding.start_digest)) {
      return { code: "DUPLICATE_ID" };
    }
    const slot = runs.size;
    runs.set(handle, { run, ...openChannel(slot, run) });
    return { handle, slot, binding: run.binding, maxCalls: run.maxCalls, retries: run.retries, resultRoute: run.resultRoute };
  }
  const entry = runs.get(data?.handle);
  if (!entry) return { code: "START_MISMATCH" };
  if (action === "snapshot") return { snapshot: entry.run.snapshot() };
  if (action === "resolve") {
    const bytes = entry.run.resolve(data.ref);
    return bytes ? { bytes } : { code: "INVALID_REFERENCE" };
  }
  return { code: "FORBIDDEN_OPERATION" };
}

process.on("disconnect", () => { void shutdown().catch(() => {}); });
process.on("message", ({ id, action, data }) => {
  if (busy) {
    if (process.connected) process.send({ id, result: { code: "FORBIDDEN_OPERATION" } }, () => {});
    return;
  }
  busy = true;
  void (async () => {
    let result;
    try { result = await control(action, data); }
    catch (error) { result = { code: action === "boot" || action === "register" ? failure(error).code : "EVIDENCE_UNAVAILABLE" }; }
    busy = false;
    if (process.connected) process.send({ id, result }, () => {
      if (action === "close" && process.connected) process.disconnect();
    });
  })();
});
