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
import {createFixtureHolderPublisher} from "../../packages/broker/collector/fixture-holder-publisher.mjs";
import {createDurableFixtureCollector,readFixtureJournal} from "../../packages/broker/collector/fixture-storage.mjs";
import {signFixtureArtifact,publishFixtureLatest,resolveFixtureCheckpoint} from "../../packages/broker/collector/fixture-checkpoint.mjs";

function dirs(t) {
 const root=mkdtempSync(join(tmpdir(),"aisn-b5b-"));chmodSync(root,0o700);
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 return Object.fromEntries(["journal","holder","proof"].map(n=>{const p=join(root,n);mkdirSync(p,{mode:0o700});return [n,p];}));
}
function keys(){const {privateKey,publicKey}=generateKeyPairSync("ed25519");return {privateKey,public_key:publicKey.export({type:"spki",format:"der"}).toString("base64")};}
const bh="2".repeat(32),eh="3".repeat(32);
const msg=(handle,op,fields={})=>({action:"submit",handle,op,...fields});
async function open(t,scenario="normal",rejectAnchor=()=>false,issued=Date.now()){
 const d=dirs(t),a=await prepareAdmittedFixture(issueIntegratedFixture(scenario,issued));assert.equal(a.code,undefined);
 const {privateKey,public_key}=keys();
 const journal={directory:d.journal,...a.registration},holder={directory:d.holder,identity:journal.identity,approval:journal.approval,public_key};
 initializeFixtureHolder(holder);const h=openFixtureHolder(holder);
 const w=a.open({directory:d.journal,initialize:true,publishAnchor:(head,kind)=>rejectAnchor(kind)?false:h.ack(head,kind)});
 const roles=createFixtureRoleIngress({broker:w.broker,endpoint:w.endpoint,brokerHandle:bh,endpointHandle:eh});
 const raw=(role,handle)=>(op,fields,signal)=>role.submit(msg(handle,op,fields),signal);
 const b=raw(roles.broker,bh),e=raw(roles.endpoint,eh);
 const report=f=>async(op,fields,signal)=>{const r=await f(op,fields,signal);if(r.type==="PERMIT")return r.ticket;if(r.type!=="ACK")throw Error(r.code);};
 let effects=0;
 const server=await openFixtureHttp({report:report(e),reply:n=>{effects++;return a.reply(n);}});
 t.after(async()=>{await server.close();w.close();});
 const send=(ticket,body)=>postFixture({port:server.port,ticket,body,signal:AbortSignal.timeout(2000)});
 const body=n=>Buffer.from(fixtureRequest(n,journal.approval.steps[n-1].method,journal.approval.address));
 const reserve=(n=1,signal)=>b("reserve",{body:body(n).toString("base64")},signal);
 const seal=()=>signFixtureArtifact({journal,holder,directory:d.proof,privateKey});
 function finish(){
  w.control.revoke();const summary=w.control.summary();w.close();
  const s=seal();assert.equal(s.checkpoint_state,"UNKNOWN");assert.equal(s.integrity,"SEALED");
  assert.equal(publishFixtureLatest({journal,holder,directory:d.proof,id:s.id}).checkpoint_state,"CURRENT");
  const resolved=resolveFixtureCheckpoint({journal,holder,directory:d.proof,expectedId:s.id});
  assert.equal(resolved.checkpoint_state,"CURRENT");assert.equal(resolved.authority,"UNVERIFIED");assert.deepEqual(resolved.summary,summary);
  return resolved;
 }
 return {a,d,journal,holder,w,b,e,body,reserve,send,report:report(b),seal,finish,stopTransport:()=>server.close(),effects:()=>effects};
}
test("B5b simultaneous admitted runs: same wire ID with distinct permit, cross-run HTTP blocked and one reservation per run",async t=>{
 const [x,y]=await Promise.all([open(t,"normal"),open(t,"conflict")]);
 const [p,dup,q]=await Promise.all([x.reserve(),x.reserve(),y.reserve()]);
 assert.equal(p.type,"PERMIT");assert.equal(q.type,"PERMIT");assert.equal(dup.type,"ERROR");
 assert.equal(p.ticket.wireId,q.ticket.wireId);assert.notEqual(p.ticket.permit,q.ticket.permit);assert.notEqual(p.ticket.startDigest,q.ticket.startDigest);
 assert.deepEqual((await Promise.all([x.send(q.ticket,x.body(1)),y.send(p.ticket,y.body(1))])).map(z=>z.status),[403,403]);
 assert.equal(x.effects(),0);assert.equal(y.effects(),0);
 await Promise.all([x.report("handoff",{ticket:p.ticket}),y.report("handoff",{ticket:q.ticket})]);
 const [r,s]=await Promise.all([x.send(p.ticket,x.body(1)),y.send(q.ticket,y.body(1))]);
 assert.deepEqual(r,x.a.reply(1));assert.deepEqual(s,y.a.reply(1));
 await Promise.all([x.report("response",{ticket:p.ticket,status:r.status,body:r.bytes.toString("base64")}),y.report("response",{ticket:q.ticket,status:s.status,body:s.bytes.toString("base64")})]);
 assert.deepEqual((await Promise.all([x.send(p.ticket,x.body(1)),y.send(q.ticket,y.body(1))])).map(z=>z.status),[403,403]);
 assert.equal(x.effects(),1);assert.equal(y.effects(),1);
 const xr=x.finish(),yr=y.finish();assert.notEqual(xr.id,yr.id);assert.notEqual(xr.summary.startDigest,yr.summary.startDigest);
 for(const v of [xr,yr]){assert.equal(v.summary.reserved,1);assert.equal(v.summary.endpointReceived,1);assert.equal(v.summary.endpointDenied,2);assert.equal(v.summary.attempts[0].comparison,"MATCH");}
 assert.notEqual(resolveFixtureCheckpoint({journal:x.journal,holder:x.holder,directory:x.d.proof,expectedId:yr.id}).checkpoint_state,"CURRENT");
});
test("B5b cancellation before reserve and revoke after durable handoff block actual endpoint effect",async t=>{
 const x=await open(t);
 assert.equal((await x.reserve(1,AbortSignal.abort())).code,"RPC_TIMEOUT");assert.equal(x.w.control.summary().reserved,0);
 const {ticket}=await x.reserve();await x.report("handoff",{ticket});
 x.w.control.revoke();
 assert.equal((await x.send(ticket,x.body(1))).status,403);assert.equal(x.effects(),0);
 assert.equal((await x.reserve(2)).code,"FORBIDDEN_OPERATION");
 // Holder treats REVOKE as terminal: late denial commits in SQLite but cannot be ACKed.
 assert.equal(x.w.control.summary().fault,true);x.w.close();const h=readFixtureHolder(x.holder);
 assert.equal(h.history.at(-1).kind,"REVOKE");
 assert.throws(()=>readFixtureJournal({...x.journal,expected:h.history.at(-1).head,expectedHistory:h.history}),{code:"PIN_HISTORY_MISMATCH"});
 assert.notEqual(x.seal().checkpoint_state,"CURRENT");assert.equal(h.latest,null);
 assert.deepEqual(readdirSync(x.d.proof),[]);
});
test("B5b orderly cancellation closes endpoint transport before terminal revoke and seals pending UNKNOWN",async t=>{
 const x=await open(t);const {ticket}=await x.reserve();await x.report("handoff",{ticket});
 await x.stopTransport();
 // No concurrent transport remains; terminal revoke closes the journal and allows exact proof.
 const v=x.finish();assert.equal(v.summary.revoked,true);assert.equal(v.summary.reserved,1);
 assert.equal(v.summary.endpointReceived,0);assert.equal(v.summary.attempts[0].comparison,"UNKNOWN");
 assert.equal(x.effects(),0);
});
test("B5b actual admitted deadline denies pending permit at real HTTP endpoint without executing effect",async t=>{
 const x=await open(t,"normal",()=>false,Date.now()-10500);
 const {ticket}=await x.reserve();assert.ok(ticket);await x.report("handoff",{ticket});
 const wait=x.journal.approval.deadline-Date.now()+30;assert.ok(wait>0&&wait<4000);
 await new Promise(ok=>setTimeout(ok,wait));
 assert.equal((await x.send(ticket,x.body(1))).status,403);assert.equal(x.effects(),0);
 assert.equal((await x.reserve(2)).code,"FORBIDDEN_OPERATION");
 const s=x.finish().summary;assert.equal(s.endpointReceived,0);assert.equal(s.attempts[0].comparison,"UNKNOWN");
 assert.equal(s.endpointDenied,1);
});
test("B5b lost broker return after actual endpoint effect remains UNKNOWN; no retry or next effect",async t=>{
 const x=await open(t);
 await assert.rejects(dispatchFixture({report:x.report,body:x.body(1),send:async(ticket,body)=>{
  const reply=await x.send(ticket,body);assert.deepEqual(reply,x.a.reply(1));throw Error("SYNTHETIC_RETURN_LOST");
 }}),/SYNTHETIC_RETURN_LOST/);
 assert.equal(x.effects(),1);
 assert.equal((await x.reserve(2)).code,"UNRESOLVED_ATTEMPT");
 const s=x.finish().summary;assert.equal(s.reserved,1);assert.equal(s.endpointReceived,1);assert.equal(s.endpointProduced,1);assert.equal(s.brokerReported,0);
 assert.equal(s.attempts[0].comparison,"UNKNOWN");assert.equal(s.attempts[0].expectedMatch,true);
});
test("B5b exhausted approved budget denies third reservation, independent count remains two",async t=>{
 const x=await open(t);
 for(const n of [1,2])assert.deepEqual(await dispatchFixture({report:x.report,body:x.body(n),send:x.send}),x.a.reply(n));
 assert.equal((await x.b("reserve",{body:x.body(1).toString("base64")})).code,"HARD_BUDGET_EXCEEDED");
 assert.equal(x.effects(),2);const s=x.finish().summary;assert.equal(s.reserved,2);assert.equal(s.endpointReceived,2);
});
test("B5b durable reserve without external ACK poisons admitted writer, cannot issue permit or checkpoint",async t=>{
 const x=await open(t,"normal",k=>k==="RESERVE");
 assert.equal((await x.reserve()).code,"JOURNAL_WRITE_FAILED");
 assert.equal((await x.reserve()).code,"EVIDENCE_UNAVAILABLE");
 assert.equal(x.effects(),0);x.w.close();
 const h=readFixtureHolder(x.holder);
 assert.equal(h.history.length,1);assert.equal(h.latest,null);
 assert.throws(()=>readFixtureJournal({...x.journal,expected:h.history[0].head}),{code:"PIN_MISMATCH"});
 assert.notEqual(x.seal().checkpoint_state,"CURRENT");
 assert.deepEqual(readdirSync(x.d.proof),[]);
 assert.throws(()=>createDurableFixtureCollector({...x.journal,publishAnchor:()=>true}),{code:"JOURNAL_WRITE_FAILED"});
});
test("B5b real abrupt subprocess termination after externally ACKed reserve preserves exact pinned prefix and no resume",t=>{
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
 // Child output is context only; independent holder records exact durable anchor.
 process.stdout.write(JSON.stringify({journal,holder})+"\\n");
 const w=a.open({directory:dirs.journal,initialize:true,publishAnchor:(head,kind)=>{
  if(!publish(head,kind))return false;
  if(kind==="RESERVE")process.kill(process.pid,"SIGKILL");
  return true;
 }});
 w.broker.reserve(Buffer.from(fixtureRequest(1,"getGenesisHash",journal.approval.address)));process.exit(99);
 `;
 const p=spawnSync(process.execPath,["--input-type=module","-e",script,JSON.stringify([d,k.public_key])],{encoding:"utf8",timeout:10000,maxBuffer:16384});
 assert.equal(p.signal,"SIGKILL",p.stderr);const {journal,holder}=JSON.parse(p.stdout),h=readFixtureHolder(holder);
 assert.deepEqual(h.history.map(x=>x.kind),["REGISTER","RESERVE"]);assert.equal(h.latest,null);
 const r=readFixtureJournal({...journal,expected:h.history.at(-1).head,expectedHistory:h.history});
 assert.equal(r.integrity,"PIN_MATCH");assert.equal(r.summary.reserved,1);assert.equal(r.summary.endpointReceived,0);assert.equal(r.summary.attempts[0].comparison,"UNKNOWN");
 assert.equal(signFixtureArtifact({journal,holder,directory:d.proof,privateKey:k.privateKey}).code,"JOURNAL_UNFINISHED");
 assert.throws(()=>createDurableFixtureCollector({...journal,publishAnchor:createFixtureHolderPublisher(holder)}),{code:"JOURNAL_WRITE_FAILED"});
 assert.equal(readFixtureHolder(holder).history.length,2);
});
