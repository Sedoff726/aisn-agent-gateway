import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, chmod, rm, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openScopedRunChannel, connectScopedRunChannel } from "../../packages/broker/platform/scoped-channel.mjs";
import { exchange } from "../../packages/broker/ipc.mjs";
const handle = "a".repeat(32);
async function setup(t, opts = {}) {
  const root = await mkdtemp(join(tmpdir(), "aisn-b2-"));
  await chmod(root, 0o710);
  let calls = 0;
  const run = { async submit(request, signal) { calls++; return { type: "HTTP", status: 200, body: request.body, aborted: signal.aborted }; } };
  let cell;
  t.after(async () => { try { await cell?.close(); } finally { await rm(root, { recursive: true, force: true }); } });
  cell = await openScopedRunChannel({ root, handle, callerGid: process.getgid(), run, ...opts });
  return { root, cell, count: () => calls };
}
const msg = (h = handle) => ({ action: "submit", handle: h, body: "synthetic" });
test("scoped submit reuses framed exchange; exact socket mode; revoke removes endpoint", async t => {
  const { cell, count } = await setup(t);
  assert.equal((await stat(cell.path)).mode & 0o777, 0o660);
  const peer = await connectScopedRunChannel(cell.path);
  assert.deepEqual(await exchange(peer, msg()), { type: "HTTP", status: 200, body: "synthetic", aborted: false });
  assert.equal(count(), 1);
  await cell.close();
  assert.equal(cell.revoked, true);
  await assert.rejects(stat(cell.path), { code: "ENOENT" });
  await assert.rejects(connectScopedRunChannel(cell.path));
});
test("wrong run handle and admin action never reach semantic submit", async t => {
  const a = await setup(t), b = await setup(t);
  await assert.rejects(exchange(await connectScopedRunChannel(a.cell.path), msg("b".repeat(32))));
  await assert.rejects(exchange(await connectScopedRunChannel(b.cell.path), { ...msg(), action: "snapshot" }));
  assert.equal(a.count() + b.count(), 0);
});
test("one peer only, no reconnect, parallel runs separate", async t => {
  const a = await setup(t), b = await setup(t, { handle: "b".repeat(32) });
  const first = await connectScopedRunChannel(a.cell.path);
  await exchange(first, msg());
  await assert.rejects(exchange(await connectScopedRunChannel(a.cell.path), msg()));
  const other = await connectScopedRunChannel(b.cell.path);
  await exchange(other, msg("b".repeat(32)));
  assert.equal(a.count(), 1); assert.equal(b.count(), 1);
});
test("deadline revokes even if no peer connects", async t => {
  const { cell } = await setup(t, { lifetimeMs: 40 });
  await new Promise(ok => setTimeout(ok, 100));
  assert.equal(cell.revoked, true);
  await cell.close();
  await assert.rejects(connectScopedRunChannel(cell.path));
});
test("revoke aborts in-flight callback and closes client", async t => {
  let entered, aborted;
  const start = new Promise(ok => { entered = ok; });
  const stop = new Promise(ok => { aborted = ok; });
  const { cell } = await setup(t, { run: { async submit(_msg, signal) {
    entered(); await new Promise(ok => signal.addEventListener("abort", ok, { once: true })); aborted(); return {};
  } } });
  const peer = await connectScopedRunChannel(cell.path);
  const reply = exchange(peer, msg()); const rejected = assert.rejects(reply);
  await start; await cell.close(); await stop; await rejected;
});
test("frame cap and unsupported root fail closed", async t => {
  const { cell, count, root } = await setup(t, { frameLimit: 1 });
  const peer = await connectScopedRunChannel(cell.path);
  await exchange(peer, msg());
  await assert.rejects(exchange(peer, msg()));
  assert.equal(count(), 1);
  const alias = join(root, "alias"); await symlink(root, alias);
  await assert.rejects(openScopedRunChannel({ root: alias, handle, callerGid: process.getgid(), run: {submit() {}} }));
});
