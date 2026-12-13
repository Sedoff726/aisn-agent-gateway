export const MAX_RPC_BYTES = 2 * 1024 * 1024;
export const REQUEST_FRAME_BYTES = 8192;
export const MAX_RUNS = 4;
export const FIRST_RUN_FD = 4;
const RESPONSE_FRAME_BYTES = Math.ceil(MAX_RPC_BYTES * 4 / 3) + 32_768;
export const FRAME_TIMEOUT_MS = 2000;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const pending = new WeakSet();

export class IpcError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

export function encodeFrame(value) {
  return Buffer.from(JSON.stringify(value) + "\n");
}

// Single canonical JSON envelope, capped before decoding. The RPC body is an opaque string.
export function readFrame(socket, limit, timeout, allowIdle = false) {
  if (socket.destroyed || socket.readableEnded) return Promise.reject(new IpcError("RPC_UNAVAILABLE"));
  return new Promise((resolve, reject) => {
    const parts = [];
    let size = 0;
    const expire = () => setTimeout(() => finish(new IpcError("RPC_TIMEOUT")), timeout);
    let timer = allowIdle ? undefined : expire();
    const closed = () => finish(new IpcError("RPC_UNAVAILABLE"));
    function finish(error, value) {
      clearTimeout(timer);
      socket.off("data", receive).off("error", closed).off("end", closed).off("close", closed);
      if (error) reject(error);
      else resolve(value);
    }
    function receive(chunk) {
      timer ??= expire();
      const newline = chunk.indexOf(10);
      if (size + chunk.length > limit) return finish(new IpcError("SIZE_LIMIT"));
      if (newline === -1) {
        parts.push(chunk);
        size += chunk.length;
        return;
      }
      if (newline !== chunk.length - 1) return finish(new IpcError("MALFORMED_INPUT"));
      parts.push(chunk.subarray(0, newline));
      try {
        const text = utf8.decode(Buffer.concat(parts, size + newline));
        const value = JSON.parse(text);
        if (JSON.stringify(value) !== text) throw new IpcError("MALFORMED_INPUT");
        finish(null, value);
      } catch {
        finish(new IpcError("MALFORMED_INPUT"));
      }
    }
    socket.on("data", receive).once("error", closed).once("end", closed).once("close", closed);
    socket.resume();
  });
}

export async function exchange(channel, message, signal) {
  const frame = encodeFrame(message);
  if (frame.length > REQUEST_FRAME_BYTES) throw new IpcError("SIZE_LIMIT");
  if (signal?.aborted) throw new IpcError("RPC_TIMEOUT");
  if (!channel || channel.destroyed || channel.readableEnded) throw new IpcError("RPC_UNAVAILABLE");
  if (pending.has(channel)) throw new IpcError("FORBIDDEN_OPERATION");
  pending.add(channel);
  const cancel = () => channel.destroy();
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    const read = readFrame(channel, RESPONSE_FRAME_BYTES, 17_000);
    channel.write(frame, (error) => { if (error) cancel(); });
    return await read;
  } catch (error) {
    cancel();
    if (signal?.aborted) throw new IpcError("RPC_TIMEOUT");
    throw error;
  } finally {
    signal?.removeEventListener("abort", cancel);
    pending.delete(channel);
  }
}
