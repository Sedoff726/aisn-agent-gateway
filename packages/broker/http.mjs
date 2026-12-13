import { request } from "node:http";
import { RPC_PATH } from "./wire.mjs";

// Literal IPv4 loopback, direct connection, a fixed path and no redirect handler.
export function sendFixtureHttp({ port, bytes, byteLimit, signal, onFinish }) {
  return new Promise((resolve) => {
    let status;
    let done = false;
    const parts = [];
    let total = 0;
    const bytesReceived = () => Buffer.concat(parts, total);
    function finish(outcome) {
      if (done) return;
      done = true;
      resolve(outcome);
    }
    const failed = (code = signal.aborted ? "RPC_TIMEOUT" : "RPC_UNAVAILABLE") => finish({
      code, partial: status !== undefined, status, ...(total ? { prefix: bytesReceived() } : {}),
    });
    const req = request({
      hostname: "127.0.0.1", family: 4, port, path: RPC_PATH, method: "POST",
      agent: false, signal, maxHeaderSize: 4096,
      headers: { "content-type": "application/json", "content-length": bytes.length },
    }, (response) => {
      status = response.statusCode;
      const retryAfter = response.headers["retry-after"];
      response.on("data", (chunk) => {
        const remaining = byteLimit - total;
        if (remaining > 0) {
          const stored = chunk.subarray(0, remaining);
          parts.push(stored);
          total += stored.length;
        }
        if (chunk.length > remaining) {
          failed("SIZE_LIMIT");
          response.destroy();
        }
      });
      response.once("end", () => {
        if (!response.complete) { failed(); return; }
        if (done) return;
        finish({ status, bytes: bytesReceived(),
          ...(typeof retryAfter === "string" && /^(?:[0-9]|1[0-5])$/.test(retryAfter) ? { retryAfter } : {}) });
      });
      response.once("error", () => failed());
      response.once("close", () => { if (!response.complete) failed(); });
    });
    req.once("finish", onFinish);
    req.on("error", () => failed());
    req.end(bytes);
  });
}
