import test from "node:test";
import assert from "node:assert/strict";
import { Duplex } from "node:stream";
import { serveScopedPeer } from "../../packages/broker/platform/scoped-channel.mjs";
import { exchange } from "../../packages/broker/ipc.mjs";
const handle = "a".repeat(32);
function pair() {
  let a, b;
  const make = other => new Duplex({
    read() {},
    write(chunk, _enc, cb) { const p = other(); if (p.destroyed) return cb(new Error("closed")); p.push(Buffer.from(chunk)); cb(); },
    final(cb) { other().push(null); cb(); },
    destroy(_err, cb) { const p = other(); if (p && !p.destroyed) p.destroy(); cb(); }
  });
  a = make(() => b); b = make(() => a);
  return [a, b];
}
function setup(t, opts = {}) {
  const [client, peer] = pair();
  const control = new AbortController();
  let calls = 0;
  const run = { async submit(req) { calls++; return { type: "HTTP", status: 200, body: req.body }; } };
  const task = serveScopedPeer(peer, { handle, run, frameLimit: 4, signal: control.signal, abort: () => control.abort(), ...opts });
  t.after(() => { control.abort(); client.destroy(); peer.destroy(); return task; });
  return { client, peer, calls: () => calls, control, task };
}
const msg = (h=handle) => ({action:"submit",handle:h,body:"fixture"});
test("existing exchange reads exact reply from scoped peer", async t => {
  const s = setup(t);
  assert.deepEqual(await exchange(s.client,msg()), {type:"HTTP",status:200,body:"fixture"});
  assert.equal(s.calls(),1);
});
test("wrong handle is terminal; no semantic dispatch", async t => {
  const s = setup(t);
  await assert.rejects(exchange(s.client,msg("b".repeat(32))));
  assert.equal(s.calls(),0);
});
test("admin action refused before semantic dispatch", async t => {
  const s = setup(t);
  await assert.rejects(exchange(s.client,{...msg(),action:"snapshot"}));
  assert.equal(s.calls(),0);
});
test("bounded frame budget", async t => {
  const s=setup(t,{frameLimit:1});
  await exchange(s.client,msg());
  await assert.rejects(exchange(s.client,msg()));
  assert.equal(s.calls(),1);
});
test("malformed frame rejected", async t => {
  const s=setup(t); s.client.write(Buffer.from('not-json\n')); await s.task;
  assert.equal(s.calls(),0);
});
test("cancellation prevents further submit and suppresses response", async t => {
  let start, stop;
  const entered=new Promise(ok=>{start=ok;});
  const stopped=new Promise(ok=>{stop=ok;});
  const s=setup(t,{run:{async submit(_req,signal){start();await new Promise(ok=>signal.addEventListener("abort",ok,{once:true}));stop();return {type:"HTTP"};}}});
  const rejected=assert.rejects(exchange(s.client,msg()));
  await entered; s.control.abort();s.peer.destroy(); await stopped;await rejected;
});
