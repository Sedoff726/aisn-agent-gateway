// Internal Linux pathname IPC candidate. This is not a protected-runtime admission gate.
// Existing P0 fork/pipe transport is unchanged. No caller-supplied path, command or admin API.
import { createServer, createConnection } from "node:net";
import { chmod, chown, lstat, mkdtemp, realpath, rmdir, unlink } from "node:fs/promises";
import { join, isAbsolute, resolve } from "node:path";
import { encodeFrame, readFrame, REQUEST_FRAME_BYTES, FRAME_TIMEOUT_MS, IpcError } from "../ipc.mjs";
const HANDLE = /^[0-9a-f]{32}$/;
const MAX_RESPONSE = Math.ceil(2 * 1024 * 1024 * 4 / 3) + 32_768;

function requireScope(ok) { if (!ok) throw new IpcError("FORBIDDEN_OPERATION"); }
function validGid(gid) { return Number.isSafeInteger(gid) && gid >= 0 && gid <= 0x7fffffff; }

// Framed protocol logic is independently testable without socket/listen privileges.
// Trusted transport owner supplies the connected peer and controls the enclosing lifetime.
export function serveScopedPeer(peer, { handle, run, frameLimit, signal, abort }) {
  return (async () => {
      for (let count = 0; count < frameLimit && !signal.aborted; count++) {
        const request = await readFrame(peer, REQUEST_FRAME_BYTES, FRAME_TIMEOUT_MS, true);
        peer.pause();
        // Keep the frame syntax and validate the run handle here; run.submit retains semantic authority.
        if (request?.action !== "submit" || request.handle !== handle) throw new IpcError("FORBIDDEN_OPERATION");
        if (signal.aborted) return;
        // Pipelining is forbidden: reject before starting another operation.
        const extra = () => { abort(); peer.destroy(); };
        peer.once("data", extra);
        peer.resume();
        let reply;
        try { reply = await run.submit(request, signal); }
        finally { peer.pause(); peer.off("data", extra); }
        if (signal.aborted || peer.destroyed) return;
        const frame = encodeFrame(reply);
        if (frame.length > MAX_RESPONSE) throw new IpcError("SIZE_LIMIT");
        await new Promise((ok, fail) => peer.write(frame, error => error ? fail(error) : ok()));
      }
      peer.end();
  })().catch(() => peer.destroy());
}

export async function openScopedRunChannel({ root, handle, callerGid, run, lifetimeMs = 30_000, frameLimit = 8 }) {
  // Trusted provisioner only. The root must be private and already validated within its owned mount.
  requireScope(process.platform === "linux" && typeof root === "string" && isAbsolute(root) && resolve(root) === root &&
    typeof handle === "string" && HANDLE.test(handle) && validGid(callerGid) && typeof run?.submit === "function" &&
    Number.isInteger(lifetimeMs) && lifetimeMs > 0 && lifetimeMs <= 30_000 &&
    Number.isInteger(frameLimit) && frameLimit >= 1 && frameLimit <= 8);
  const base = await lstat(root);
  requireScope(base.isDirectory() && base.uid === process.getuid() &&
    (base.mode & 0o777) === 0o710 && base.gid === callerGid && await realpath(root) === root);
  const dir = await mkdtemp(join(root, "r-"));
  const path = join(dir, "submit.sock");
  let socket, used = false, ended = false, task, timer, closing;
  const deadline = performance.now() + lifetimeMs;
  const controller = new AbortController();
  const server = createServer({ pauseOnConnect: true }, (peer) => {
    peer.on("error", () => peer.destroy());
    if (used || ended || performance.now() >= deadline) { peer.destroy(); return; }
    used = true;
    socket = peer;
    peer.once("close", () => { void close(); });
    task = serveScopedPeer(peer, { handle, run, frameLimit, signal: controller.signal, abort: () => controller.abort() });
    task.finally(() => { void close(); });
  });
  server.on("error", () => { void close(); });

  function close() {
    if (closing) return closing;
    ended = true; controller.abort(); clearTimeout(timer);
    socket?.destroy();
    closing = (async () => {
      await new Promise(ok => server.close(() => ok()));
      // Never delete an unexpected replacement. The trusted root must not be writable by the caller.
      const current = await lstat(path).catch(e => e.code === "ENOENT" ? null : Promise.reject(e));
      if (current) { requireScope(current.isSocket() && current.uid === process.getuid()); await unlink(path); }
      await rmdir(dir);
    })();
    // Event-driven cleanup failures remain observable via close(), with no unhandled rejection.
    closing.catch(() => {});
    return closing;
  }
  try {
    requireScope(Buffer.byteLength(path) <= 100);
    await chmod(dir, 0o700);
    // Keep parent/directory closed to caller during bind and permission setup.
    await new Promise((ok, fail) => {
      server.once("error", fail);
      server.listen(path, () => { server.off("error", fail); ok(); });
    });
    await chown(path, process.getuid(), callerGid);
    await chmod(path, 0o660);
    await chown(dir, process.getuid(), callerGid);
    await chmod(dir, 0o710);
    requireScope(!ended && performance.now() < deadline);
    timer = setTimeout(() => { void close(); }, Math.max(1, deadline - performance.now()));
    return Object.freeze({ path, handle, close, get revoked() { return ended; } });
  } catch (error) {
    await close().catch(() => {});
    throw error;
  }
}

export function connectScopedRunChannel(path) {
  // Internal trusted adapter, never a planner-provided path.
  requireScope(process.platform === "linux" && typeof path === "string" && isAbsolute(path) &&
    resolve(path) === path && !path.includes("\0") && Buffer.byteLength(path) <= 100);
  return new Promise((ok, fail) => {
    const peer = createConnection({ path });
    const timer = setTimeout(() => peer.destroy(new IpcError("RPC_TIMEOUT")), FRAME_TIMEOUT_MS);
    const error = () => { clearTimeout(timer); peer.destroy(); fail(new IpcError("RPC_UNAVAILABLE")); };
    peer.once("error", error);
    peer.once("connect", () => { clearTimeout(timer); peer.off("error", error); peer.on("error", () => peer.destroy()); ok(peer); });
  });
}
