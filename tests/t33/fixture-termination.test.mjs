import test from "node:test";
import assert from "node:assert/strict";
import {generateKeyPairSync} from "node:crypto";
import {mkdtempSync,mkdirSync,chmodSync,rmSync,readdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {spawnSync} from "node:child_process";
import {issueIntegratedFixture} from "../../scripts/t33/integrated-fixture-plan.mjs";
import {prepareAdmittedFixture} from "../../packages/broker/collector/admitted-fixture.mjs";
import {createFixtureRoleIngress} from "../../packages/broker/collector/fixture-ingress.mjs";
import {openFixtureHttp,postFixture,dispatchFixture} from "../../packages/broker/platform/fixture-http.mjs";
import {fixtureRequest} from "../../packages/broker/wire.mjs";
import {initializeFixtureHolder,openFixtureHolder,readFixtureHolder} from "../../packages/broker/collector/fixture-holdout.mjs";
import {createDurableFixtureCollector,readFixtureJournal} from "../../packages/broker/collector/fixture-storage.mjs";
import {signFixtureArtifact,publishFixtureLatest,resolveFixtureCheckpoint} from "../../packages/broker/collector/fixture-checkpoint.mjs";
import {terminateFixtureRun} from "../../packages/broker/collector/fixture-termination.mjs";

function dirs(t){
 const root=mkdtempSync(join(tmpdir(),"aisn-f01a-"));chmodSync(root,0o700);
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 return Object.fromEntries(["journal","holder","proof"].map(n=>{const p=join(root,n);mkdirSync(p,{mode:0o700});return [n,p];}));
}
function keys(){const {privateKey,publicKey}=generateKeyPairSync("ed25519");return {privateKey,public_key:publicKey.export({type:"spki",format:"der"}).toString("base64")};}
function deferred(){let release;const promise=new Promise(ok=>release=ok);return {promise,release};}
const bh="2".repeat(32),eh="3".repeat(32);
async function setup(t,{pauseReturn=false,rejectAnchor=()=>false}={}){
 const d=dirs(t),a=await prepareAdmittedFixture(issueIntegratedFixture("normal"));assert.equal(a.code,undefined);
 const {privateKey,public_key}=keys(),journal={directory:d.journal,...a.registration};
 const holder={directory:d.holder,identity:journal.identity,approval:journal.approval,public_key};
 initializeFixtureHolder(holder);const h=openFixtureHolder(holder);
 const w=a.open({directory:d.journal,initialize:true,publishAnchor:(head,kind)=>rejectAnchor(kind)?false:h.ack(head,kind)});
 const roles=createFixtureRoleIngress({broker:w.broker,endpoint:w.endpoint,brokerHandle:bh,endpointHandle:eh});
 const raw=(role,handle)=>(op,fields={})=>role.submit({action:"submit",handle,op,...fields});
 const b=raw(roles.broker,bh),e=raw(roles.endpoint,eh);
 const report=f=>async(op,fields)=>{const r=await f(op,fields);if(r.type==="PERMIT")return r.ticket;if(r.type!=="ACK")throw Error(r.code);};
 const reached=deferred(),resume=deferred();
 let effects=0;
 const server=await openFixtureHttp({report:async(op,fields)=>{
  if(pauseReturn&&op==="produced"){reached.release();await resume.promise;}
  return report(e)(op,fields);
 },reply:n=>{effects++;return a.reply(n);}});
 t.after(async()=>{resume.release();await server.close();await server.quiesce();w.close();});
 const send=(ticket,body)=>postFixture({port:server.port,ticket,body,signal:AbortSignal.timeout(2000)});
 const body=n=>Buffer.from(fixtureRequest(n,journal.approval.steps[n-1].method,journal.approval.address));
 const reserve=(n=1)=>b("reserve",{body:body(n).toString("base64")});
 const seal=()=>signFixtureArtifact({journal,holder,directory:d.proof,privateKey});
 const resolve=id=>resolveFixtureCheckpoint({journal,holder,directory:d.proof,expectedId:id});
 const history=()=>readFixtureHolder(holder);
 const prefix=()=>{const h=history();return readFixtureJournal({...journal,expected:h.history.at(-1).head,expectedHistory:h.history});};
 function finish(){
  const s=seal();assert.equal(s.integrity,"SEALED",JSON.stringify(s));assert.equal(s.checkpoint_state,"UNKNOWN");
  assert.equal(publishFixtureLatest({journal,holder,directory:d.proof,id:s.id}).checkpoint_state,"CURRENT");
  const v=resolve(s.id);assert.equal(v.checkpoint_state,"CURRENT");assert.deepEqual(v.summary,w.control.summary());return v;
 }
 const stop=(quiesce=()=>server.quiesce(),timeoutMs=1000)=>terminateFixtureRun({control:w.control,quiesce,timeoutMs});
 return {a,d,journal,holder,w,b,e,body,reserve,send,report:report(b),seal,finish,resolve,history,prefix,
  stop,server,reached,resume,effects:()=>effects};
}
test("F01a durable fence denies new admission, keeps actual late denial, marks pending and seals exact UNKNOWN",async t=>{
 const x=await setup(t),{ticket}=await x.reserve();await x.report("handoff",{ticket});
 x.w.control.fence();
 assert.equal((await x.reserve(2)).code,"FORBIDDEN_OPERATION");
 assert.equal((await x.send(ticket,x.body(1))).status,403);assert.equal(x.effects(),0);
 assert.equal(x.w.control.summary().fault,false);
 assert.equal(x.w.control.summary().endpointDenied,1);
 assert.equal(x.seal().code,"JOURNAL_UNFINISHED");
 assert.throws(()=>x.w.control.finalize(),{code:"UNRESOLVED_ATTEMPT"});
 assert.throws(()=>x.w.control.revoke(),{code:"FORBIDDEN_OPERATION"});
 const stopped=await x.stop();assert.equal(stopped.status,"FINALIZED_UNRESOLVED");
 const v=x.finish();assert.deepEqual(v.summary.termination,{state:"FINALIZED",unresolved:{reason:"PENDING_AFTER_STOP",wireIds:[1]},pending_wire_ids:[1]});
 assert.equal(v.summary.attempts[0].comparison,"UNKNOWN");
 assert.deepEqual(x.history().history.map(r=>r.kind),["REGISTER","RESERVE","HANDOFF","FENCE","ENDPOINT_DENIED","DRAIN_UNRESOLVED","FINALIZE"]);
 assert.equal(v.authority,"UNVERIFIED");
});
test("F01a real HTTP accepted observation drains after fence and before terminal",async t=>{
 const x=await setup(t,{pauseReturn:true}),run=dispatchFixture({report:x.report,body:x.body(1),send:x.send});
 await x.reached.promise;
 const stopping=x.stop(async()=>{await Promise.all([x.server.quiesce(),run]);return true;});
 assert.equal(x.w.control.summary().termination.state,"FENCED");
 assert.equal(x.w.control.summary().endpointReceived,1);
 assert.equal(x.w.control.summary().endpointProduced,0);
 assert.equal(x.seal().code,"JOURNAL_UNFINISHED");
 x.resume.release();
 assert.equal((await stopping).status,"FINALIZED_DRAINED");
 const v=x.finish();assert.equal(v.summary.attempts[0].comparison,"MATCH");
 assert.equal(v.summary.termination.unresolved,null);assert.equal(x.effects(),1);
 assert.deepEqual(x.history().history.map(r=>r.kind),["REGISTER","RESERVE","HANDOFF","ENDPOINT_RECEIVED","FENCE","ENDPOINT_RETURN","BROKER_RESPONSE","FINALIZE"]);
});
test("F01a bounded drain timeout durably marks uncertainty, no terminal until explicitly confirmed stop",async t=>{
 const x=await setup(t,{pauseReturn:true}),run=dispatchFixture({report:x.report,body:x.body(1),send:x.send});
 await x.reached.promise;
 let signaled=false;
 const stopped=await x.stop(async signal=>{signal.addEventListener("abort",()=>signaled=true,{once:true});await Promise.all([x.server.quiesce(),run]);return true;},30);
 assert.equal(stopped.status,"BLOCKED_NO_TERMINAL");assert.equal(stopped.reason,"DRAIN_TIMEOUT");assert.equal(signaled,true);
 const prefix=x.prefix();assert.equal(prefix.summary.revoked,false);
 assert.deepEqual(prefix.summary.termination.unresolved,{reason:"DRAIN_TIMEOUT",wireIds:[1]});
 assert.equal(x.seal().code,"JOURNAL_UNFINISHED");
 x.resume.release();await run;
 assert.equal(x.w.control.summary().attempts[0].comparison,"MATCH");
 const again=await x.stop(async()=>{await x.server.quiesce();return true;});
 assert.equal(again.status,"FINALIZED_UNRESOLVED");
 const v=x.finish();assert.deepEqual(v.summary.termination,{state:"FINALIZED",unresolved:{reason:"DRAIN_TIMEOUT",wireIds:[1]},pending_wire_ids:[]});
 assert.equal(v.summary.attempts[0].comparison,"MATCH");
});
test("F01a false or failed stop cannot finalize even with no attempts; durable marker retained",async t=>{
 for(const quiesce of [async()=>false,async()=>{throw Error("ROLE_LOST");}]){
  const x=await setup(t);const r=await x.stop(quiesce);assert.equal(r.reason,"STOP_UNCONFIRMED");
  assert.equal(x.prefix().summary.termination.unresolved.reason,"STOP_UNCONFIRMED");
  assert.equal(x.seal().code,"JOURNAL_UNFINISHED");
  assert.equal((await x.stop()).status,"FINALIZED_UNRESOLVED");
  assert.equal(x.finish().summary.termination.unresolved.reason,"STOP_UNCONFIRMED");
 }
});
test("F01a unexpected trusted observation after terminal invalidates checkpoint, never silently dropped",async t=>{
 const x=await setup(t),{ticket}=await x.reserve();
 await x.report("handoff",{ticket});
 assert.equal((await x.e("receive",{ticket,body:x.body(1).toString("base64")})).type,"ACK");
 // Simulate incorrect supervisor stop assertion; true protected quiescence is future gate.
 assert.equal((await x.stop()).status,"FINALIZED_UNRESOLVED");
 const pin=x.finish().id;
 const reply=x.a.reply(1),late=await x.e("produced",{ticket,status:reply.status,body:reply.bytes.toString("base64")});
 assert.equal(late.code,"JOURNAL_WRITE_FAILED");assert.equal(x.w.control.summary().fault,true);
 assert.equal(x.history().history.at(-1).kind,"FINALIZE");
 assert.notEqual(x.resolve(pin).checkpoint_state,"CURRENT");
 assert.throws(()=>x.prefix(),{code:"PIN_HISTORY_MISMATCH"});
});
test("F01a lost ACK on fence, marker or terminal blocks valid publication; stop still attempted",async t=>{
 for(const kind of ["FENCE","DRAIN_UNRESOLVED","FINALIZE"]){
  const x=await setup(t,{rejectAnchor:k=>k===kind});
  if(kind==="DRAIN_UNRESOLVED")await x.reserve();
  let called=false;
  const r=await x.stop(async()=>{called=true;return x.server.quiesce();});
  assert.equal(called,true);assert.equal(r.status,"BLOCKED_NO_TERMINAL");
  assert.equal(x.w.control.summary().fault,true);assert.equal(x.history().latest,null);
  assert.notEqual(x.seal().integrity,"SEALED");assert.deepEqual(readdirSync(x.d.proof),[]);
 }
});
test("F01a role ingress cannot issue fence, marker, finalize or arbitrary control; holder refuses unfenced terminal",async t=>{
 const x=await setup(t);
 for(const call of [x.b,x.e])for(const op of ["fence","markDrainUnresolved","finalize","revoke"])
  assert.equal((await call(op)).code,"FORBIDDEN_OPERATION");
 const head=x.history().history.at(-1).head;
 const fake={...head,ordinal:head.ordinal+1,root:"a".repeat(64)};
 assert.equal(openFixtureHolder(x.holder).ack(fake,"FINALIZE"),false);
 assert.equal(x.history().history.length,1);
 assert.equal((await x.stop()).status,"FINALIZED_DRAINED");
 assert.equal(x.finish().summary.termination.state,"FINALIZED");
});
test("R06c independent holder rejects post-fence broker policy denial",async t=>{
 const x=await setup(t);
 x.w.control.fence();
 const head=x.history().history.at(-1).head;
 const fake={...head,ordinal:head.ordinal+1,root:"a".repeat(64)};
 assert.equal(openFixtureHolder(x.holder).ack(fake,"BROKER_POLICY_DENIED"),false);
 assert.deepEqual(x.history().history.at(-1).head,head);
 assert.equal((await x.stop()).status,"FINALIZED_DRAINED");
});
test("F01a SIGKILL after independent durable fence leaves unresolved prefix, no resume or seal",t=>{
 const d=dirs(t),k=keys();
 const script=`
 import {prepareAdmittedFixture} from ${JSON.stringify(new URL("../../packages/broker/collector/admitted-fixture.mjs",import.meta.url).href)};
 import {issueIntegratedFixture} from ${JSON.stringify(new URL("../../scripts/t33/integrated-fixture-plan.mjs",import.meta.url).href)};
 import {initializeFixtureHolder} from ${JSON.stringify(new URL("../../packages/broker/collector/fixture-holdout.mjs",import.meta.url).href)};
 import {createFixtureHolderPublisher} from ${JSON.stringify(new URL("../../packages/broker/collector/fixture-holder-publisher.mjs",import.meta.url).href)};
 import {fixtureRequest} from ${JSON.stringify(new URL("../../packages/broker/wire.mjs",import.meta.url).href)};
 const [dirs,key]=JSON.parse(process.argv[1]),a=await prepareAdmittedFixture(issueIntegratedFixture("normal"));
 if(a.code)throw Error(a.code);
 const journal={directory:dirs.journal,...a.registration},holder={directory:dirs.holder,identity:journal.identity,approval:journal.approval,public_key:key};
 initializeFixtureHolder(holder);const publish=createFixtureHolderPublisher(holder);
 process.stdout.write(JSON.stringify({journal,holder})+"\\n");
 const w=a.open({directory:dirs.journal,initialize:true,publishAnchor:(head,kind)=>{
  if(!publish(head,kind))return false;
  if(kind==="FENCE")process.kill(process.pid,"SIGKILL");
  return true;
 }});
 w.broker.reserve(Buffer.from(fixtureRequest(1,"getGenesisHash",journal.approval.address)));w.control.fence();process.exit(99);
 `;
 const p=spawnSync(process.execPath,["--input-type=module","-e",script,JSON.stringify([d,k.public_key])],{encoding:"utf8",timeout:10000,maxBuffer:16384});
 assert.equal(p.signal,"SIGKILL",p.stderr);const {journal,holder}=JSON.parse(p.stdout),h=readFixtureHolder(holder);
 assert.deepEqual(h.history.map(r=>r.kind),["REGISTER","RESERVE","FENCE"]);
 const prefix=readFixtureJournal({...journal,expected:h.history.at(-1).head,expectedHistory:h.history});
 assert.equal(prefix.summary.termination.state,"FENCED");assert.deepEqual(prefix.summary.termination.pending_wire_ids,[1]);assert.equal(prefix.summary.revoked,false);
 assert.equal(signFixtureArtifact({journal,holder,directory:d.proof,privateKey:k.privateKey}).code,"JOURNAL_UNFINISHED");
 assert.throws(()=>createDurableFixtureCollector({...journal,publishAnchor:()=>true}),{code:"JOURNAL_WRITE_FAILED"});
 assert.equal(readFixtureHolder(holder).history.length,3);
});
test("F01a fence blocks handoff of reserved-but-undispatched ticket",async t=>{
 const x=await setup(t),{ticket}=await x.reserve();x.w.control.fence();
 assert.equal((await x.b("handoff",{ticket})).code,"INVALID_OBSERVATION");
 assert.equal((await x.send(ticket,x.body(1))).status,403);assert.equal(x.effects(),0);
 assert.equal((await x.stop()).status,"FINALIZED_UNRESOLVED");
 assert.deepEqual(x.finish().summary.termination.unresolved.wireIds,[1]);
});
test("F01a exhausted evidence capacity cannot fabricate terminal or recovery",async t=>{
 const x=await setup(t);
 const bogus={wireId:1,permit:"0".repeat(64),startDigest:x.journal.identity.start_digest};
 // 47 denials plus REGISTER exhaust the existing bounded event format.
 for(let i=0;i<47;i++)assert.equal((await x.e("receive",{ticket:bogus,body:x.body(1).toString("base64")})).type,"ERROR");
 assert.equal(x.prefix().summary.endpointDenied,47);
 let stopped=false;const r=await x.stop(async()=>{stopped=true;return x.server.quiesce();});
 assert.equal(stopped,true);assert.equal(r.status,"BLOCKED_NO_TERMINAL");
 assert.equal(x.seal().code,"JOURNAL_UNFINISHED");
 assert.equal(x.history().history.at(-1).kind,"ENDPOINT_DENIED");
});
