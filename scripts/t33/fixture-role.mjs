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
const cfg=JSON.parse(readFileSync(process.argv[2],"utf8"));
const emit=(event,fields={})=>console.log(JSON.stringify({event,...fields}));
const status=Object.fromEntries(readFileSync("/proc/self/status","utf8").split("\n").filter(l=>l.includes(":")).map(l=>{const i=l.indexOf(":");return [l.slice(0,i),l.slice(i+1).trim()];}));
assert.equal(process.getuid(),cfg.uid);assert.equal(process.getgid(),cfg.uid);
assert.deepEqual(process.getgroups().sort((a,b)=>a-b),[...new Set([cfg.uid,...(cfg.groups??[])])].sort((a,b)=>a-b));
for(const cap of ["CapInh","CapPrm","CapEff","CapBnd","CapAmb"])assert.match(status[cap],/^0+$/);
assert.equal(status.NoNewPrivs,"1");assert.equal(status.Seccomp,"2");
const stop=createInterface({input:process.stdin,crlfDelay:Infinity});
const wait=()=>new Promise(ok=>stop.once("line",ok).once("close",ok));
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
const reply=n=>({status:200,bytes:Buffer.from(JSON.stringify({fixture:n,value:n===1?"synthetic-genesis":"synthetic-account"}))});
async function collector(){
 const c=cfg.journal,heads=[];provisionFixtureJournal(c);
 const w=createDurableFixtureCollector({...c,publishAnchor:(h,k)=>{heads.push(h);emit("anchor",{head:h,kind:k});return true;}});
 let b,e;
 try{
  const roles=createFixtureRoleIngress({broker:w.broker,endpoint:w.endpoint,brokerHandle:cfg.brokerHandle,endpointHandle:cfg.endpointHandle});
  b=await openScopedRunChannel({root:cfg.brokerRoot,handle:cfg.brokerHandle,callerGid:cfg.groups[0],run:roles.broker});
  e=await openScopedRunChannel({root:cfg.endpointRoot,handle:cfg.endpointHandle,callerGid:cfg.groups[1],run:roles.endpoint});
  emit("ready",{broker:b.path,endpoint:e.path});await wait();
  await Promise.all([b.close(),e.close()]);
  w.control.revoke();const summary=w.control.summary();w.close();
  const result=readFixtureJournal({...c,expected:heads.at(-1)});
  assert.deepEqual(result.summary,summary);emit("final",{summary,integrity:result.integrity,authority:result.authority,head:result.head});
 }finally{await Promise.allSettled([b?.close(),e?.close()]);w.close();}
}
async function role(){
 const checks={otherUnix:await denySocket(cfg.other),dbRead:deniedFile(cfg.db,"r"),dbWrite:deniedFile(cfg.db,"r+"),otherConfig:deniedFile(cfg.otherConfig,"r"),collectorConfig:deniedFile(cfg.collectorConfig,"r")};
 if(cfg.role==="broker"){try{process.kill(cfg.endpointPid,0);checks.endpointSignal=false;}catch(e){checks.endpointSignal=e.code==="EPERM";}}
 assert.ok(Object.values(checks).every(Boolean));emit("acl",{checks,uid:cfg.uid});
 const c=await client(cfg.own,cfg.handle);
 let server;try{
  const bogus={wireId:1,permit:"0".repeat(64),startDigest:cfg.startDigest};
  if(cfg.role==="endpoint"){
   assert.equal((await c.raw("response",{ticket:bogus,status:200,body:""})).code,"FORBIDDEN_OPERATION");
   server=await openFixtureHttp({report:c.report,reply});emit("ready",{port:server.port});await wait();
  }else{
   assert.equal((await c.raw("produced",{ticket:bogus,status:200,body:""})).code,"FORBIDDEN_OPERATION");
   const body=n=>Buffer.from(fixtureRequest(n,n===1?"getGenesisHash":"getAccountInfo","1".repeat(32)));
   // Actual unauthorized HTTP request must not execute a fixture effect.
   const bad=await postFixture({port:cfg.port,ticket:bogus,body:body(1),signal:AbortSignal.timeout(3000)});
   assert.equal(bad.status,403);
   const send=(ticket,body)=>postFixture({port:cfg.port,ticket,body,signal:AbortSignal.timeout(3000)});
   if(cfg.scenario==="conflict"){
    // Real endpoint returns exact fixture bytes; deliberately corrupt only broker report.
    const result=await dispatchFixture({report:c.report,body:body(1),send:async(t,b)=>{
      const actual=await send(t,b);assert.deepEqual(actual,reply(1));return {...actual,bytes:Buffer.from("false broker report")};
    }});
    assert.equal(result.status,200);
    await assert.rejects(c.report("reserve",{body:body(2).toString("base64")}),/UNRESOLVED_ATTEMPT/);
   }else{
    for(const n of [1,2])assert.deepEqual(await dispatchFixture({report:c.report,body:body(n),send}),reply(n));
   }
   emit("done",{unauthorizedHttpDenied:true,scenario:cfg.scenario});
  }
 }finally{await server?.close();c.close();}
}
try{await (cfg.role==="collector"?collector():role());}finally{stop.close();}
