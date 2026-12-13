import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { FIRST_RUN_FD, MAX_RUNS } from "./ipc.mjs";
import { anchorShape } from "./journal/model.mjs";

const CONTROL_MS = 4000;

export async function launchBroker(manifest, { journal, onAnchor } = {}) {
  let child;
  try {
    child = fork(fileURLToPath(new URL("./worker.mjs", import.meta.url)), [], {
      stdio: ["ignore", "ignore", "ignore", "ipc", ...Array(MAX_RUNS).fill("pipe")],
      serialization: "advanced", execArgv: [],
      env: { TZ: "UTC" },
    });
  } catch {
    throw new Error("Broker startup failed.");
  }
  const channels = child.stdio.slice(FIRST_RUN_FD);
  for (const channel of channels) channel.on("error", () => channel.destroy());
  let next = 0;
  let pending;
  let closing;
  const anchors = new Map();
  function finish(id, value) {
    if (pending?.id !== id) return;
    const { timer, resolve } = pending;
    pending = undefined;
    clearTimeout(timer);
    resolve(value);
  }
  const exited = new Promise((resolve) => {
    const end = () => {
      if (pending) finish(pending.id, { code: "EVIDENCE_UNAVAILABLE" });
      resolve();
    };
    child.once("exit", end);
    child.once("error", end);
  });
  child.on("message", ({ id, result, anchor, stage }) => {
    if (anchor) {
      const parsed = anchorShape.safeParse(anchor);
      if (!journal || !parsed.success) return;
      const value = parsed.data;
      anchors.set(value.identity.start_digest, value);
      onAnchor?.(structuredClone(value), stage);
    } else finish(id, result);
  });
  function call(action, data) {
    if (pending || !child.connected) return Promise.resolve({ code: "EVIDENCE_UNAVAILABLE" });
    const id = ++next;
    return new Promise((resolve) => {
      const timer = setTimeout(() => finish(id, { code: "RPC_TIMEOUT" }), CONTROL_MS);
      pending = { id, timer, resolve };
      child.send({ id, action, data }, (error) => {
        if (error) finish(id, { code: "EVIDENCE_UNAVAILABLE" });
      });
    });
  }
  function close() {
    closing ??= (async () => {
      const response = await call("close", {});
      if (!response.closed && child.connected) child.disconnect();
      const emergency = setTimeout(() => child.kill("SIGKILL"), CONTROL_MS);
      try { await exited; }
      finally {
        clearTimeout(emergency);
        for (const channel of channels) channel.destroy();
      }
    })();
    return closing;
  }
  const boot = await call("boot", { manifest, journal });
  if (!boot.ready) {
    await close();
    throw Object.assign(new Error("Broker startup failed."), { code: boot.code });
  }
  return Object.freeze({
    pid: child.pid,
    async register(approved, plan) {
      const { slot, ...grant } = await call("register", { approved: {
        manifest: approved.manifest, contract: approved.contract, start: approved.start,
        binding: approved.binding, sourcePolicy: approved.sourcePolicy,
      }, plan });
      if ("code" in grant) return grant;
      const channel = channels[slot];
      if (!channel) return { code: "EVIDENCE_UNAVAILABLE" };
      return Object.freeze({ ...grant, channel });
    },
    snapshot: (handle) => call("snapshot", { handle }),
    resolve: (handle, ref) => call("resolve", { handle, ref }),
    anchor: (startDigest) => structuredClone(anchors.get(startDigest)),
    close,
  });
}
