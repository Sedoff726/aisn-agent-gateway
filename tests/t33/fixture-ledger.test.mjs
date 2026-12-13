import test from "node:test";
import assert from "node:assert/strict";
import { createFixtureCollector,replayFixtureLedger } from "../../packages/broker/collector/fixture-ledger.mjs";
import { digest,fixtureRequest } from "../../packages/broker/wire.mjs";
const G="getGenesisHash", A="getAccountInfo", address="1".repeat(32);
const g=Buffer.from("synthetic genesis result"), a=Buffer.from("synthetic account result"), busy=Buffer.from("synthetic busy");
const step=(method,body,status=200,retryOn=[])=>({method,status,responseDigest:digest(body),retryOn});
const config=(steps=[step(G,g),step(A,a)])=>({startDigest:"a".repeat(64),runId:"run-1",address,deadline:100,
  byteLimit:1024,maxCalls:4,sources:{collector:"collector",broker:"broker",endpoint:"fixture"},steps});
const request=(n,m=G)=>Buffer.from(fixtureRequest(n,m,address));
function setup(approval=config(),sink) {
  let time=10; const events=[];
  const c=createFixtureCollector({approval,now:()=>time,append:event=>{events.push(event);return sink?sink(event):true;}});
  return {c,events,approval,time:n=>{time=n;}};
}
function complete(c,t,body,status=200) {c.broker.handoff(t);c.endpoint.receive(t,request(t.wireId,t.wireId===1?G:A));c.endpoint.produced(t,status,body);c.broker.response(t,status,body);}
const code=(fn,c)=>assert.throws(fn,{code:c});
test("reservation committed before permit; independent receipt and exact bytes; read-only replay",()=>{
  const {c,events,approval}=setup();
  const t=c.broker.reserve(request(1));
  assert.equal(events.at(-1).kind,"RESERVE");
  complete(c,t,g);
  const u=c.broker.reserve(request(2,A));complete(c,u,a);
  const s=c.control.summary(); assert.equal(s.endpointReceived,2);assert.equal(s.endpointProduced,2);
  assert.deepEqual(s.attempts.map(x=>[x.comparison,x.expectedMatch]),[["MATCH",true],["MATCH",true]]);
  assert.deepEqual(replayFixtureLedger(approval,events),s);
  assert.equal(s.authority,"UNVERIFIED");
});
test("reserve append failure never returns permit, poisons instance",()=>{
  const {c}=setup(config(),e=>e.kind!=="RESERVE");
  code(()=>c.broker.reserve(request(1)),"JOURNAL_WRITE_FAILED");
  assert.equal(c.control.summary().fault,true);
  code(()=>c.broker.reserve(request(1)),"EVIDENCE_UNAVAILABLE");
});
test("ambiguous ACK after persisted reserve cannot issue fresh slot",()=>{
  const {c,events,approval}=setup(config(),e=>{if(e.kind==="RESERVE")throw Error("lost ACK");return true;});
  code(()=>c.broker.reserve(request(1)),"JOURNAL_WRITE_FAILED");
  assert.equal(replayFixtureLedger(approval,events).reserved,1);
  assert.equal(replayFixtureLedger(approval,events).attempts[0].comparison,"UNKNOWN");
});
test("wrong exact request and wrong method are refused before commit",()=>{
  const {c,events}=setup();
  code(()=>c.broker.reserve(request(1,A)),"APPROVAL_MISMATCH");
  code(()=>c.broker.reserve(Buffer.from(request(1).toString()+" ")),"APPROVAL_MISMATCH");
  assert.equal(events.length,1);
});
test("independent endpoint denies wrong bytes, reused permit, and other run",()=>{
  const {c}=setup(), t=c.broker.reserve(request(1));
  code(()=>c.endpoint.receive({...t,startDigest:"b".repeat(64)},request(1)),"RUN_MISMATCH");
  code(()=>c.endpoint.receive(t,request(1,A)),"FORBIDDEN_OPERATION");
  c.endpoint.receive(t,request(1));
  code(()=>c.endpoint.receive(t,request(1)),"FORBIDDEN_OPERATION");
  assert.equal(c.control.summary().endpointDenied,3); assert.equal(c.control.summary().endpointReceived,1);
});
test("broker assertion alone remains unknown and no new reserve",()=>{
  const {c}=setup(),t=c.broker.reserve(request(1));
  c.broker.handoff(t);c.broker.response(t,200,g);
  assert.equal(c.control.summary().attempts[0].comparison,"UNKNOWN");
  assert.equal(c.control.summary().endpointReceived,0);
  code(()=>c.broker.reserve(request(2,A)),"UNRESOLVED_ATTEMPT");
});
test("independent mismatch blocks further effect even if broker reports expected",()=>{
  const {c}=setup(),t=c.broker.reserve(request(1));
  c.endpoint.receive(t,request(1));c.endpoint.produced(t,200,a);
  c.broker.handoff(t);c.broker.response(t,200,g);
  assert.equal(c.control.summary().attempts[0].comparison,"CONFLICT");
  code(()=>c.broker.reserve(request(2,A)),"UNRESOLVED_ATTEMPT");
});
test("matching unpinned response does not authorize next effect",()=>{
  const {c}=setup(),t=c.broker.reserve(request(1));complete(c,t,a);
  const s=c.control.summary().attempts[0];assert.equal(s.comparison,"MATCH");assert.equal(s.expectedMatch,false);
  code(()=>c.broker.reserve(request(2,A)),"UNRESOLVED_ATTEMPT");
});
test("known pinned transient 503 allows one exact planned retry",()=>{
  const {c}=setup(config([step(G,busy,503,[503]),step(G,g),step(A,a)]));
  const t=c.broker.reserve(request(1));complete(c,t,busy,503);
  const r=c.broker.reserve(request(2));c.endpoint.receive(r,request(2));c.endpoint.produced(r,200,g);c.broker.handoff(r);c.broker.response(r,200,g);
  assert.equal(c.broker.reserve(request(3,A)).wireId,3);
});
test("unknown send cannot retry even if plan allows 503",()=>{
  const {c}=setup(config([step(G,busy,503,[503]),step(G,g)]));
  const t=c.broker.reserve(request(1));c.broker.handoff(t);
  code(()=>c.broker.reserve(request(2)),"UNRESOLVED_ATTEMPT");
});
test("unapproved transient and repeated retry are refused",()=>{
  const x=setup(config([step(G,busy,503),step(G,g)]));complete(x.c,x.c.broker.reserve(request(1)),busy,503);
  code(()=>x.c.broker.reserve(request(2)),"RETRY_FORBIDDEN");
  const {c}=setup(config([step(G,busy,503,[503]),step(G,busy,503,[503]),step(G,g)]));
  complete(c,c.broker.reserve(request(1)),busy,503);
  const t=c.broker.reserve(request(2));c.endpoint.receive(t,request(2));c.endpoint.produced(t,503,busy);c.broker.handoff(t);c.broker.response(t,503,busy);
  code(()=>c.broker.reserve(request(3)),"RETRY_FORBIDDEN");
});
test("revoke and deadline prevent reception, preserve already received facts",()=>{
  const {c}=setup(),t=c.broker.reserve(request(1));c.control.revoke();
  code(()=>c.endpoint.receive(t,request(1)),"FORBIDDEN_OPERATION");
  const y=setup(),u=y.c.broker.reserve(request(1));y.time(100);
  code(()=>y.c.endpoint.receive(u,request(1)),"FORBIDDEN_OPERATION");
  const z=setup(),v=z.c.broker.reserve(request(1));z.c.endpoint.receive(v,request(1));z.c.control.revoke();z.c.endpoint.produced(v,200,g);
  assert.equal(z.c.control.summary().endpointProduced,1);
});
test("failed endpoint durable receipt does not authorize execution",()=>{
  const {c}=setup(config(),e=>e.kind!=="ENDPOINT_RECEIVED");const t=c.broker.reserve(request(1));
  code(()=>c.endpoint.receive(t,request(1)),"JOURNAL_WRITE_FAILED");
  assert.equal(c.control.summary().endpointReceived,0);
  assert.equal(c.control.summary().fault,true);
});
test("replay rejects changed source, sequence, bytes, foreign start and reordered events",()=>{
  const {c,events,approval}=setup();complete(c,c.broker.reserve(request(1)),g);
  for(const mutate of [e=>e[1].source="fixture",e=>e[1].sequence+=1,e=>e[1].body[0]^=1,
    e=>e[1].startDigest="b".repeat(64),e=>e[2].detail.wireId="1",e=>[e[2],e[3]]=[e[3],e[2]]]) {
    const changed=structuredClone(events);mutate(changed);assert.throws(()=>replayFixtureLedger(approval,changed));
  }
});
test("per-run permits cannot be transplanted even if wire IDs are equal",()=>{
  const x=setup(), y=setup({...config(),startDigest:"b".repeat(64),runId:"run-2"});
  const one=x.c.broker.reserve(request(1)),two=y.c.broker.reserve(request(1));
  assert.notEqual(one.permit,two.permit);
  code(()=>y.c.endpoint.receive({...one,startDigest:two.startDigest},request(1)),"RUN_MISMATCH");
});
test("records and responses are bounded; sink cannot mutate state; no asynchronous ACK",()=>{
  const {c}=setup(config(),event=>{event.detail={};event.body?.fill(0);return true;});
  code(()=>c.broker.reserve(Buffer.alloc(1025)),"SIZE_LIMIT");
  const t=c.broker.reserve(request(1));c.endpoint.receive(t,request(1));
  assert.equal(c.control.summary().endpointReceived,1);
  assert.throws(()=>createFixtureCollector({approval:config(),append:()=>Promise.resolve(true),now:()=>10}),{code:"JOURNAL_WRITE_FAILED"});
});

test("R06b exact denied broker operation is replayed, no permit, tampering rejected",()=>{
 const {c,events,approval}=setup();
 const probe=Buffer.from(JSON.stringify({jsonrpc:"2.0",id:1,method:"getSlot",params:[]}));
 code(()=>c.broker.reserve(probe),"FORBIDDEN_OPERATION");
 assert.equal(c.control.summary().reserved,0);
 assert.equal(events.at(-1).kind,"BROKER_POLICY_DENIED");
 assert.equal(events.at(-1).source,"broker");
 assert.equal(digest(events.at(-1).body),digest(probe));
 assert.deepEqual(replayFixtureLedger(approval,events),c.control.summary());
 for(const mutate of [e=>{e.source="fixture";},e=>{e.detail.bodyDigest="0".repeat(64);},e=>{e.body=Buffer.from("fake");}]){
  const copy=structuredClone(events);mutate(copy.at(-1));assert.throws(()=>replayFixtureLedger(approval,copy));
 }
 c.control.fence();
 code(()=>c.broker.reserve(probe),"FORBIDDEN_OPERATION");
 assert.equal(events.at(-1).kind,"FENCE");
});
test("R06b failed durable denial never grants permit and poisons collector",()=>{
 const {c}=setup(config(),e=>e.kind!=="BROKER_POLICY_DENIED");
 const probe=Buffer.from(JSON.stringify({jsonrpc:"2.0",id:1,method:"getSlot",params:[]}));
 code(()=>c.broker.reserve(probe),"JOURNAL_WRITE_FAILED");
 assert.equal(c.control.summary().fault,true);
 code(()=>c.broker.reserve(request(1)),"EVIDENCE_UNAVAILABLE");
});
