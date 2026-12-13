// Fixed synthetic role process. Only trusted owner launches this script.
import assert from "node:assert/strict";
import {readFileSync,openSync,closeSync} from "node:fs";
import {createInterface} from "node:readline";
import {openScopedRunChannel,connectScopedRunChannel} from "../../packages/broker/platform/scoped-channel.mjs";
import {exchange} from "../../packages/broker/ipc.mjs";
import {createDurableFixtureCollector,provisionFixtureJournal,readFixtureJournal} from "../../packages/broker/collector/fixture-storage.mjs";
import {createFixtureRoleIngress} from "../../packages/broker/collector/fixture-ingress.mjs";
import {openFixtureHttp,postFixture,dispatchFixture} from "../../packages/broker/platform/fixture-http.mjs";
import {fixtureRequest} from "../../packages/broker/wire.mjs";
import {prepareAdmittedFixture} from "../../packages/broker/collector/admitted-fixture.mjs";
import {createHoldoutPipePublisher} from "../../packages/broker/collector/fixture-holdout-pipe.mjs";
import {issueIntegratedFixture} from "./integrated-fixture-plan.mjs";
const cfg=JSON.parse(readFileSync(process.argv[2],"utf8"));
const emit=(event,fields={})=>console.log(JSON.stringify({event,...fields}));
const status=Object.fromEntries(readFileSync("/proc/self/status","utf8").split("\n").filter(l=>l.includes(":")).map(l=>{const i=l.indexOf(":");return [l.slice(0,i),l.slice(i+1).trim()];}));
assert.equal(process.getuid(),cfg.uid);assert.equal(process.getgid(),cfg.uid);
assert.deepEqual(process.getgroups().sort((a,b)=>a-b),[...new Set([cfg.uid,...(cfg.groups??[])])].sort((a,b)=>a-b));
for(const cap of ["CapInh","CapPrm","CapEff","CapBnd","CapAmb"])assert.match(status[cap],/^0+$/);
assert.equal(status.NoNewPrivs,"1");assert.equal(status.Seccomp,"2");
const stop=createInterface({input:process.stdin,crlfDelay:Infinity});
// Exact supervisor commands, not agent-facing IPC. Preserve queued input and
// distinguish EOF from a valid command; no listener accumulation.
const commands=[],waiters=[];let ended=false;
stop.on("line",line=>{const next=waiters.shift();if(next)next(line);else commands.push(line);});
stop.on("close",()=>{ended=true;for(const next of waiters.splice(0))next(null);});
const wait=()=>commands.length?Promise.resolve(commands.shift()):ended?Promise.resolve(null):new Promise(ok=>waiters.push(ok));
const command=async expected=>assert.equal(await wait(),expected,"unexpected supervisor command");
const f01=cfg.scenario.startsWith("f01-");
const deniedFile=(path,mode)=>{try{const fd=openSync(path,mode);closeSync(fd);return false;}catch(e){return ["EACCES","EPERM"].includes(e.code);}};
async function denySocket(path){
 // Explicit kernel denial, not just protocol rejection or missing path.
 const {createConnection}=await import("node:net");
 return new Promise(ok=>{const s=createConnection({path});s.once("connect",()=>{s.destroy();ok(false);});s.once("error",e=>ok(["EACCES","EPERM"].includes(e.code)));s.setTimeout(1000,()=>{s.destroy();ok(false);});});
}
async function client(own,handle){
 const peer=await connectScopedRunChannel(own);
 async function raw(op,fields,override=handle){return exchange(peer,{action:"submit",handle:override,op,...fields});}
 async function report(op,fields){const r=await raw(op,fields);if(op==="reserve"&&r.type==="PERMIT")return r.ticket;
  if(r.type!=="ACK")throw Error(r.code??"NO_ACK");}
 return {raw,report,close:()=>peer.destroy()};
}
const reply=n=>({status:200,bytes:Buffer.from(cfg.replies[n-1],"base64")});
const extraAcl=()=>Object.fromEntries(Object.entries(cfg.denied??{}).flatMap(([k,p])=>[[k+"Read",deniedFile(p,"r")],[k+"Write",deniedFile(p,"r+")]]));
async function collector(){
 const checks=extraAcl();assert.ok(Object.values(checks).every(Boolean));emit("acl",{checks,uid:cfg.uid});
 const input=cfg.liveInput??issueIntegratedFixture(cfg.scenario),invalid=structuredClone(input);
 assert.equal(input.approved.binding.run_id,cfg.scenario);invalid.approved.binding.start_digest="0".repeat(64);
 assert.equal((await prepareAdmittedFixture(invalid)).code,"START_MISMATCH");
 const a=await prepareAdmittedFixture(input);assert.equal(a.code,undefined);
 emit("admitted",{registration:a.registration,context:a.context,replies:[1,2].map(n=>a.reply(n).bytes.toString("base64")),invalidStartDenied:true});
 await wait(); // Owner starts holder before opening journal.
 const heads=[],ack=createHoldoutPipePublisher(cfg.pipe);
 let w,b,e;
 try{
  w=a.open({directory:cfg.directory,initialize:true,publishAnchor:(h,k)=>{if(!ack(h,k))return false;heads.push({head:h,kind:k});emit("anchor",{head:h,kind:k});return true;}});
  const roles=createFixtureRoleIngress({broker:w.broker,endpoint:w.endpoint,brokerHandle:cfg.brokerHandle,endpointHandle:cfg.endpointHandle});
  const lifetimeMs=Math.max(1,Math.min(30000,a.registration.approval.deadline-Date.now()));
  b=await openScopedRunChannel({root:cfg.brokerRoot,handle:cfg.brokerHandle,callerGid:cfg.groups[0],run:roles.broker,lifetimeMs});
  e=await openScopedRunChannel({root:cfg.endpointRoot,handle:cfg.endpointHandle,callerGid:cfg.groups[1],run:roles.endpoint,lifetimeMs});
  emit("ready",{broker:b.path,endpoint:e.path});
  if(f01){
   await command("fence");w.control.fence();emit("fenced",{summary:w.control.summary()});
   if(cfg.scenario==="f01-timeout"){
    await command("timeout");
    w.control.markDrainUnresolved("DRAIN_TIMEOUT");
    emit("marked",{summary:w.control.summary()});
   }
   // The PID-namespace supervisor sends this only after checking BOTH owned
   // role processes have exited (waitpid); no role report can trigger it.
   await command("finalize");
   const {terminateFixtureRun}=await import("../../packages/broker/collector/fixture-termination.mjs");
   const result=await terminateFixtureRun({control:w.control,timeoutMs:1000,quiesce:async()=>{
    await Promise.all([b.close(),e.close()]);return true;
   }});
   assert.ok(["FINALIZED_DRAINED","FINALIZED_UNRESOLVED"].includes(result.status));emit("terminated",result);
  }else{
   await wait();await Promise.all([b.close(),e.close()]);w.control.revoke();
  }
  const summary=w.control.summary();w.close();
  const result=readFixtureJournal({directory:cfg.directory,...a.registration,expected:heads.at(-1).head,expectedHistory:heads});
  assert.deepEqual(result.summary,summary);emit("final",{summary,integrity:result.integrity,authority:result.authority,head:result.head});
 }finally{await Promise.allSettled([b?.close(),e?.close()]);w?.close();closeSync(cfg.pipe.inputFd);closeSync(cfg.pipe.outputFd);}
}
async function role(){
 const checks={otherUnix:await denySocket(cfg.other),dbRead:deniedFile(cfg.db,"r"),dbWrite:deniedFile(cfg.db,"r+"),otherConfig:deniedFile(cfg.otherConfig,"r"),collectorConfig:deniedFile(cfg.collectorConfig,"r"),...extraAcl()};
 if(cfg.role==="broker"){try{process.kill(cfg.endpointPid,0);checks.endpointSignal=false;}catch(e){checks.endpointSignal=e.code==="EPERM";}}
 assert.ok(Object.values(checks).every(Boolean));emit("acl",{checks,uid:cfg.uid});
 const c=await client(cfg.own,cfg.handle);
 let server,endpointReady;const endpointDrainReady=new Promise(ok=>endpointReady=ok);try{
  const bogus={wireId:1,permit:"0".repeat(64),startDigest:cfg.startDigest};
  if(cfg.role==="endpoint"){
   assert.equal((await c.raw("response",{ticket:bogus,status:200,body:""})).code,"FORBIDDEN_OPERATION");
   server=await openFixtureHttp({report:async(op,fields)=>{
    if(f01&&cfg.scenario!=="f01-pending"&&op==="produced"){
     emit("return_pending");await command("release");
    }
    await c.report(op,fields);
    if(op==="produced")endpointReady();
   },reply});emit("ready",{port:server.port});
   if(f01){
    // For late/timeout the report callback consumes release first; the
    // main endpoint waits on a distinct completion promise, not same queue.
    if(cfg.scenario!=="f01-pending")await endpointDrainReady;
    await command("stop");await server.quiesce();
   }else await wait();
  }else{
   assert.equal((await c.raw("produced",{ticket:bogus,status:200,body:""})).code,"FORBIDDEN_OPERATION");
   const body=n=>Buffer.from(fixtureRequest(n,n===1?"getGenesisHash":"getAccountInfo",cfg.address));
   // Actual unauthorized HTTP request must not execute a fixture effect.
   const bad=await postFixture({port:cfg.port,ticket:bogus,body:body(1),signal:AbortSignal.timeout(3000)});
   assert.equal(bad.status,403);
   const send=(ticket,body)=>postFixture({port:cfg.port,ticket,body,signal:AbortSignal.timeout(3000)});
   if(cfg.scenario==="f01-pending"){
    const ticket=await c.report("reserve",{body:body(1).toString("base64")});
    await c.report("handoff",{ticket});emit("pending");await command("send");
    const denied=await send(ticket,body(1));assert.equal(denied.status,403);
    await assert.rejects(c.report("reserve",{body:body(2).toString("base64")}),/FORBIDDEN_OPERATION/);
    emit("f01_observed",{postFenceDenied:true});
   }else if(cfg.scenario==="f01-late"){
    assert.deepEqual(await dispatchFixture({report:c.report,body:body(1),send}),reply(1));
    await assert.rejects(c.report("reserve",{body:body(2).toString("base64")}),/FORBIDDEN_OPERATION/);
    emit("f01_observed",{acceptedReturn:true});
   }else if(cfg.scenario==="f01-timeout"){
    // The supervisor kills the owned endpoint while its accepted return is
    // paused. No fabricated response or retry is reported by the broker.
    await assert.rejects(dispatchFixture({report:c.report,body:body(1),send}));
    await assert.rejects(c.report("reserve",{body:body(2).toString("base64")}),/FORBIDDEN_OPERATION/);
    emit("f01_observed",{returnLost:true});
   }else if(cfg.scenario==="conflict"){
    // Real endpoint returns exact fixture bytes; deliberately corrupt only broker report.
    const result=await dispatchFixture({report:c.report,body:body(1),send:async(t,b)=>{
      const actual=await send(t,b);assert.deepEqual(actual,reply(1));return {...actual,bytes:Buffer.from("false broker report")};
    }});
    assert.equal(result.status,200);
    await assert.rejects(c.report("reserve",{body:body(2).toString("base64")}),/UNRESOLVED_ATTEMPT/);
   }else{
    for(const n of [1,2]){
     if(n===2)await assert.rejects(c.report("reserve",{body:Buffer.from(fixtureRequest(2,"getAccountInfo","1".repeat(32))).toString("base64")}),/APPROVAL_MISMATCH/);
     assert.deepEqual(await dispatchFixture({report:c.report,body:body(n),send}),reply(n));
    }
   }
   emit("done",{unauthorizedHttpDenied:true,scenario:cfg.scenario});
  }
 }finally{await server?.close();c.close();}
}
try{await (cfg.role==="collector"?collector():role());}finally{stop.close();}
