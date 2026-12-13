import { createServer } from "node:http";
import { once } from "node:events";
import { createCore } from "#aisn/core";
import { launchBroker } from "../../packages/broker/host.mjs";
import { prepareBrokerTransport, createBrokerRequestCapture } from "../../packages/broker/client.mjs";
import { createBrokerInspectorAdapter } from "../../packages/modules/solana-inspect/dist/index.js";
import { accountStep, digestValue, genesisStep, inspectorFixture, issuedCase } from "../t2/fixtures.mjs";

export function newApproval(revise = () => {}) {
  const now = Date.now();
  const issued = issuedCase("inspector", (body, manifest) => {
    body.issued_at = new Date(now - 100).toISOString();
    body.deadline = new Date(now + 15_000).toISOString();
    revise(body, manifest);
  });
  issued.host.start.registered_at = new Date(now - 50).toISOString();
  const start_digest = digestValue(issued.host.start);
  issued.host.binding.start_digest = start_digest;
  issued.request.binding.start_digest = start_digest;
  issued.host.now = Date.now;
  return issued;
}

// Separate HTTP witness used only by tests. It records what the server actually received.
export async function loopbackFixture(steps) {
  const requests = [];
  const sockets = new Set();
  const waiters = new Set();
  const delays = new Set();
  let closedResponses = 0;
  let closing;
  function notify() {
    for (const waiter of waiters) waiter();
  }
  const server = createServer((request, response) => {
    response.on("close", () => { closedResponses++; notify(); });
    void (async () => {
      const chunks = [];
      let total = 0;
      for await (const chunk of request) {
        total += chunk.length;
        if (total > 8192) { request.destroy(); return; }
        chunks.push(chunk);
      }
      const served = steps[requests.length]?.actual ?? steps[requests.length]?.reply;
      requests.push({ bytes: Buffer.concat(chunks, total), method: request.method, path: request.url, headers: request.headers });
      notify();
      if (!served) { response.writeHead(500).end(); return; }
      if (served.kind === "TIMEOUT") return;
      if (served.kind === "TRUNCATED") {
        response.writeHead(200, { "content-length": 200 });
        response.write("fixture prefix");
        const timer = setTimeout(() => { delays.delete(timer); response.destroy(); }, 30);
        delays.add(timer);
        return;
      }
      if (served.kind === "CHUNKED") {
        response.writeHead(200);
        for (const chunk of served.chunks) response.write(chunk);
        response.end();
        return;
      }
      response.writeHead(served.status, {
        ...(served.status === 429 || served.status === 503 ? { "retry-after": "0" } : {}),
        ...(served.location ? { location: served.location } : {}),
      });
      response.end(Buffer.from(served.bytes));
    })().catch(() => response.destroy());
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  const ready = once(server, "listening");
  server.listen(0, "127.0.0.1");
  await ready;
  function close() {
    closing ??= new Promise((resolve) => {
      for (const timer of delays) clearTimeout(timer);
      for (const socket of sockets) socket.destroy();
      server.close(resolve);
    });
    return closing;
  }
  function waitFor(condition) {
    if (condition()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { waiters.delete(check); reject(new Error("Fixture wait expired.")); }, 3000);
      function check() {
        if (!condition()) return;
        clearTimeout(timer);
        waiters.delete(check);
        resolve();
      }
      waiters.add(check);
    });
  }
  return {
    port: server.address().port, address: server.address().address, requests, close,
    waitRequests: (count) => waitFor(() => requests.length >= count),
    waitResponsesClosed: (count) => waitFor(() => closedResponses >= count),
  };
}

export function planFor(issued, server, steps) {
  return {
    port: server.port,
    routes: inspectorFixture(issued, []).routes,
    steps: steps.map(({ method, reply }) => ({
      method,
      expected: reply.kind === "HTTP" ? {
        status: reply.status, digest: reply.digest, ...(reply.pin ? { pin: reply.pin } : {}),
      } : null,
    })),
  };
}

export function brokerCore(manifest, grant, host) {
  return createCore([createBrokerInspectorAdapter(manifest, (ctx) => prepareBrokerTransport(grant, ctx))], createBrokerRequestCapture(host, grant));
}

export async function runningFixture(t, {
  issued = newApproval(), steps = [genesisStep(), accountStep()], adjust = () => {},
} = {}) {
  const server = await loopbackFixture(steps);
  t.after(() => server.close());
  const host = await launchBroker(issued.host.manifest);
  t.after(() => host.close());
  const plan = planFor(issued, server, steps);
  adjust(plan);
  const grant = await host.register(issued.host, plan);
  if ("code" in grant) throw new Error("Fixture registration refused: " + grant.code);
  const core = brokerCore(issued.host.manifest, grant, host);
  return { server, host, plan, grant, core, issued, run: () => core.run(issued.request, issued.host),
    async close() { try { await host.close(); } finally { await server.close(); } } };
}

// Canonical request from the fixed Inspector fixture. Used only on the private run channel.
export function submission(grant, method = "getGenesisHash", id = 1, params = []) {
  return {
    action: "submit", handle: grant.handle, path: "/rpc", method: "POST",
    headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  };
}
