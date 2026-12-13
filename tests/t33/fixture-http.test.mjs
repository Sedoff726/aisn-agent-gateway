import test from "node:test";
import assert from "node:assert/strict";
import {Readable} from "node:stream";
import {encodeTicket,decodeTicket,collectBody,observeFixture,dispatchFixture} from "../../packages/broker/platform/fixture-http.mjs";
const ticket={wireId:1,permit:"a".repeat(64),startDigest:"b".repeat(64)},body=Buffer.from("exact request"),bytes=Buffer.from("fixture response");
test("ticket header exact canonical round trip and malformed rejection",()=>{
 assert.deepEqual(decodeTicket(encodeTicket(ticket)),ticket);
 for(const x of ["",encodeTicket(ticket)+"=",Buffer.from(JSON.stringify({...ticket,source:"broker"})).toString("base64url"),"a".repeat(257)])assert.throws(()=>decodeTicket(x));
});
test("bounded actual body bytes",async()=>{
 assert.deepEqual(await collectBody(Readable.from([body.subarray(0,4),body.subarray(4)])),body);
 await assert.rejects(collectBody(Readable.from([Buffer.alloc(4097)])),/SIZE_LIMIT/);
});
test("endpoint receipt before independent effect, return commit before response",async()=>{
 const order=[];
 const result=await observeFixture({ticket,body,report:async(op,x)=>{order.push(op);assert.equal(x.ticket,ticket);},
 reply:()=>{order.push("effect");return {status:200,bytes};}});
 assert.deepEqual(order,["receive","effect","produced"]);assert.deepEqual(result,{status:200,bytes});
});
test("uncommitted receipt never invokes fixture effect",async()=>{
 await assert.rejects(observeFixture({ticket,body,report:async()=>{throw Error("no ACK");},reply:()=>assert.fail("effect")}),/no ACK/);
});
test("uncommitted return never releases response",async()=>{
 await assert.rejects(observeFixture({ticket,body,report:async op=>{if(op==="produced")throw Error("no ACK");},reply:()=>({status:200,bytes})}),/no ACK/);
});
test("broker ordering and exact bytes",async()=>{
 const order=[]; const result=await dispatchFixture({body,report:async(op,x)=>{order.push(op);if(op==="reserve"){assert.equal(x.body,body.toString("base64"));return ticket;}if(op==="response")assert.equal(x.body,bytes.toString("base64"));},
 send:async(t,b)=>{order.push("http");assert.equal(t,ticket);assert.equal(b,body);return {status:200,bytes};}});
 assert.deepEqual(order,["reserve","handoff","http","response"]);assert.deepEqual(result,{status:200,bytes});
});
test("reserve/handoff failure never dispatches, ambiguous send never retries",async()=>{
 for(const failure of ["reserve","handoff","http"]){
  const order=[];await assert.rejects(dispatchFixture({body,report:async op=>{order.push(op);if(op===failure)throw Error("failed");return ticket;},
  send:async()=>{order.push("http");throw Error("failed");}}),/failed/);
  assert.deepEqual(order,["reserve","handoff","http"].slice(0,["reserve","handoff","http"].indexOf(failure)+1));
 }
});

import {openFixtureHttp,postFixture} from "../../packages/broker/platform/fixture-http.mjs";
import {createDurableFixtureCollector,provisionFixtureJournal,readFixtureJournal} from "../../packages/broker/collector/fixture-storage.mjs";
import {createFixtureRoleIngress} from "../../packages/broker/collector/fixture-ingress.mjs";
import {fixtureRequest,digest} from "../../packages/broker/wire.mjs";
import {mkdtempSync,rmSync,chmodSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
async function actual(t,fault){
 const directory=mkdtempSync(join(tmpdir(),"aisn-http-"));chmodSync(directory,0o700);
 const address="1".repeat(32),startDigest="1".repeat(64),registry={backend_id:"fixture",namespace:"test"};
 const replies=[Buffer.from("genesis"),Buffer.from("account")];
 const approval={startDigest,runId:"run",address,deadline:Date.now()+10000,byteLimit:4096,maxCalls:2,
 sources:{collector:"collector",broker:"broker",endpoint:"endpoint"},
 steps:["getGenesisHash","getAccountInfo"].map((method,i)=>({method,status:200,responseDigest:digest(replies[i]),retryOn:[]}))};
 const cfg={directory,registry,identity:{...registry,scope:"test",task_id:"task",run_id:"run",start_digest:startDigest},approval};
 provisionFixtureJournal(cfg);let expected;
 const w=createDurableFixtureCollector({...cfg,fault,publishAnchor:h=>{expected=h;return true;}});
 t.after(()=>{w.close();rmSync(directory,{recursive:true,force:true});});
 const bh="2".repeat(32),eh="3".repeat(32),ingress=createFixtureRoleIngress({broker:w.broker,endpoint:w.endpoint,brokerHandle:bh,endpointHandle:eh});
 function report(role,handle){return async(op,fields)=>{
  const r=await role.submit({action:"submit",handle,op,...fields});
  if(r.type==="PERMIT")return r.ticket;if(r.type!=="ACK")throw Error(r.code);
 };}
 let effects=0;
 const server=await openFixtureHttp({report:report(ingress.endpoint,eh),reply:n=>{effects++;return {status:200,bytes:replies[n-1]};}});
 t.after(()=>server.close());
 const send=(ticket,body)=>postFixture({port:server.port,ticket,body,signal:AbortSignal.timeout(3000)});
 const request=n=>Buffer.from(fixtureRequest(n,approval.steps[n-1].method,address));
 return {w,send,request,dispatch:(n,transport=send)=>dispatchFixture({report:report(ingress.broker,bh),body:request(n),send:transport}),
 effects:()=>effects,read:()=>readFixtureJournal({...cfg,expected}),startDigest};
}
test("real loopback HTTP + SQLite: unreserved request refused, two actual independent observations match",async t=>{
 const x=await actual(t);
 const bad=await x.send({wireId:1,permit:"0".repeat(64),startDigest:x.startDigest},x.request(1));
 assert.equal(bad.status,403);assert.equal(x.effects(),0);
 await x.dispatch(1);await x.dispatch(2);assert.equal(x.effects(),2);
 const s=x.read().summary;assert.equal(s.endpointDenied,1);assert.equal(s.reserved,2);assert.equal(s.endpointProduced,2);
 assert.deepEqual(s.attempts.map(y=>y.comparison),["MATCH","MATCH"]);
});
test("real HTTP: broker falsely reports bytes, independent conflict blocks next effect",async t=>{
 const x=await actual(t);
 await x.dispatch(1,async(ticket,body)=>({...await x.send(ticket,body),bytes:Buffer.from("forged")}));
 await assert.rejects(x.dispatch(2),/UNRESOLVED_ATTEMPT/);
 assert.equal(x.effects(),1);assert.equal(x.read().summary.attempts[0].comparison,"CONFLICT");
});
test("real HTTP: endpoint receipt commit failure suppresses actual effect",async t=>{
 const x=await actual(t,"ENDPOINT_RECEIVED_ROLLBACK");
 await assert.rejects(x.dispatch(1),/EVIDENCE_UNAVAILABLE/);
 assert.equal(x.effects(),0);assert.equal(x.read().summary.endpointReceived,0);
});
