import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,chmodSync,rmSync,readFileSync,copyFileSync,statSync,readdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {spawnSync} from "node:child_process";
import {DatabaseSync} from "node:sqlite";
import {provisionFixtureJournal,createDurableFixtureCollector,readFixtureJournal} from "../../packages/broker/collector/fixture-storage.mjs";
import {openJournalCore,transaction,appendEntry} from "../../packages/broker/journal/storage-core.mjs";
import {registrationHead,nextHead,jsonBytes} from "../../packages/broker/journal/primitives.mjs";
import {digest,fixtureRequest} from "../../packages/broker/wire.mjs";

const G="getGenesisHash", A="getAccountInfo", address="1".repeat(32);
const g=Buffer.from("synthetic genesis result"), a=Buffer.from("synthetic account result");
const step=(method,body,status=200,retryOn=[])=>({method,status,responseDigest:digest(body),retryOn});
const config=(run="r1",start="a".repeat(64),limit=1024,steps=[step(G,g),step(A,a)])=>({
  registry:{backend_id:"backend",namespace:"ns"},
  identity:{backend_id:"backend",namespace:"ns",scope:"scope",task_id:"task",run_id:run,start_digest:start},
  approval:{startDigest:start,runId:run,address,deadline:100,byteLimit:limit,maxCalls:4,
    sources:{collector:"collector",broker:"broker",endpoint:"fixture"},steps}
});
const request=(n,m=G)=>Buffer.from(fixtureRequest(n,m,address));
function setup(t,opts={}) {
  const directory=mkdtempSync(join(tmpdir(),"aisn-p1-"));chmodSync(directory,0o700);
  const c={directory,...config(),...opts}; const anchors=[];
  provisionFixtureJournal(c);
  const writers=[];
  function open(extra={}) {
    const w=createDurableFixtureCollector({...c,now:()=>10,publishAnchor:(h,k)=>{anchors.push({h,k});return true;},...extra});
    writers.push(w);return w;
  }
  t.after(()=>{for(const w of writers)w.close();rmSync(directory,{recursive:true,force:true});});
  return {c,anchors,open,file:join(directory,"broker.sqlite"),read:(expected=anchors.at(-1)?.h)=>readFixtureJournal({...c,expected})};
}
function complete(w,t,body,m=G,status=200){w.broker.handoff(t);w.endpoint.receive(t,request(t.wireId,m));w.endpoint.produced(t,status,body);w.broker.response(t,status,body);}
function sql(file,fn){const db=new DatabaseSync(file);try{return fn(db);}finally{db.close();}}
const code=(f,c)=>assert.throws(f,{code:c});
test("real SQLite commit before permit, exact replay after close, no extra DB",t=>{
 const x=setup(t),w=x.open(); const p=w.broker.reserve(request(1));
 assert.equal(sql(x.file,db=>db.prepare("SELECT count(*) n FROM entries").get().n),1);
 complete(w,p,g);const q=w.broker.reserve(request(2,A));complete(w,q,a,A);
 const s=w.control.summary();w.close();
 const v=x.read();assert.equal(v.integrity,"PIN_MATCH");assert.deepEqual(v.summary,s);
 assert.equal(v.refs.length,8);assert.equal(v.authority,"UNVERIFIED");
 assert.deepEqual(readdirSync(x.c.directory),["broker.sqlite"]);
 assert.equal(statSync(x.file).mode&0o777,0o600);
});
test("reserve rollback: no entry/no permit; exact previous pin remains resolvable",t=>{
 const x=setup(t),w=x.open({fault:"RESERVE_ROLLBACK"});
 code(()=>w.broker.reserve(request(1)),"JOURNAL_WRITE_FAILED");
 assert.equal(w.control.summary().fault,true);w.close();
 assert.equal(x.read().summary.reserved,0);assert.equal(sql(x.file,db=>db.prepare("SELECT count(*) n FROM entries").get().n),0);
});
test("commit followed by lost ACK: old pin rejected; cannot resume or duplicate",t=>{
 const x=setup(t),w=x.open({fault:"RESERVE_ACK_LOST"});
 code(()=>w.broker.reserve(request(1)),"JOURNAL_WRITE_FAILED");
 code(()=>w.broker.reserve(request(1)),"EVIDENCE_UNAVAILABLE");w.close();
 assert.equal(sql(x.file,db=>db.prepare("SELECT count(*) n FROM entries").get().n),1);
 code(()=>x.read(),"PIN_MISMATCH");
 code(()=>x.open(),"JOURNAL_WRITE_FAILED");
});
test("failed endpoint receipt rolls back and never permits effect",t=>{
 const x=setup(t),w=x.open({fault:"ENDPOINT_RECEIVED_ROLLBACK"}),p=w.broker.reserve(request(1));
 code(()=>w.endpoint.receive(p,request(1)),"JOURNAL_WRITE_FAILED");w.close();
 const v=x.read();assert.equal(v.summary.endpointReceived,0);assert.equal(v.summary.attempts[0].comparison,"UNKNOWN");
});
test("failed return commit preserves receipt but not result",t=>{
 const x=setup(t),w=x.open({fault:"ENDPOINT_RETURN_ROLLBACK"}),p=w.broker.reserve(request(1));
 w.endpoint.receive(p,request(1));code(()=>w.endpoint.produced(p,200,g),"JOURNAL_WRITE_FAILED");w.close();
 const v=x.read();assert.equal(v.summary.endpointReceived,1);assert.equal(v.summary.endpointProduced,0);
});
test("missing or wrong pin fails closed; reading is byte-identical",t=>{
 const x=setup(t),w=x.open();w.close();
 code(()=>readFixtureJournal(x.c),"EXPECTED_PIN_REQUIRED");
 code(()=>x.read({...x.anchors.at(-1).h,root:"0".repeat(64)}),"PIN_MISMATCH");
 const before=readFileSync(x.file);x.read();assert.deepEqual(readFileSync(x.file),before);
});
test("older valid DB copy cannot resolve against latest independent pin",t=>{
 const x=setup(t),w=x.open(),old=join(x.c.directory,"old.sqlite");
 copyFileSync(x.file,old);w.broker.reserve(request(1));w.close();
 copyFileSync(old,x.file);chmodSync(x.file,0o600);code(()=>x.read(),"PIN_MISMATCH");
});
test("tampered body bytes rejected",t=>{
 const x=setup(t),w=x.open();w.broker.reserve(request(1));w.close();
 sql(x.file,db=>db.prepare("UPDATE bodies SET bytes=?").run(Buffer.from("tampered")));
 assert.throws(()=>x.read());
});
test("registration profile cannot be silently reinterpreted",t=>{
 const x=setup(t),w=x.open();w.close();
 sql(x.file,db=>db.prepare("UPDATE runs SET registration=?").run(jsonBytes({format:"OTHER",event:{}})));
 code(()=>x.read(),"JOURNAL_FORMAT");
});
test("distinct runs coexist, scoped refs and foreign pins denied",t=>{
 const x=setup(t),w=x.open();w.broker.reserve(request(1));w.close();
 const one=x.anchors.at(-1).h;
 const cfg={directory:x.c.directory,...config("r2","b".repeat(64))};
 const v=x.open(cfg);v.broker.reserve(request(1));v.close();
 const two=x.anchors.at(-1).h;
 code(()=>x.read(two),"EXPECTED_PIN_REQUIRED");
 assert.equal(x.read(one).refs[0].ref.opaque_id.startsWith("a".repeat(64)),true);
 assert.equal(readFixtureJournal({...cfg,expected:two}).refs[0].ref.opaque_id.startsWith("b".repeat(64)),true);
});
test("existing M05 quota enforced; no ACK after exhaustion",t=>{
 const body=Buffer.alloc(8192);
 const x=setup(t,{...config("r1","a".repeat(64),8192,[step(G,body,503,[503]),step(G,body),step(A,body)])});
 const w=x.open();complete(w,w.broker.reserve(request(1)),body,G,503);
 complete(w,w.broker.reserve(request(2)),body,G);
 const q=w.broker.reserve(request(3,A));w.broker.handoff(q);w.endpoint.receive(q,request(3,A));w.endpoint.produced(q,200,body);
 code(()=>w.broker.response(q,200,body),"JOURNAL_WRITE_FAILED");
 const size=sql(x.file,db=>db.prepare("SELECT sum(length(bytes)) n FROM bodies").get().n);
 assert.ok(size<=4*8192+16384);w.close();assert.equal(x.read().summary.endpointProduced,3);
 assert.equal(x.read().summary.attempts[2].comparison,"UNKNOWN");
});
test("unsafe file permissions rejected",t=>{
 const x=setup(t);chmodSync(x.file,0o644);
 code(()=>x.open(),"UNSAFE_JOURNAL_PATH");
});
test("common storage and commitment remain M05 v302, same schema",t=>{
 const x=setup(t),w=x.open();w.close();
 const facts=sql(x.file,db=>({version:db.prepare("PRAGMA user_version").get().user_version,
  id:db.prepare("PRAGMA application_id").get().application_id,
  tables:db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(r=>r.name)}));
 assert.deepEqual(facts,{version:302,id:0x4149534e,tables:["bodies","entries","runs","settings"]});
});
test("anchor publication failed after commit: exact stored prefix is not claimed current",t=>{
 const x=setup(t);let head;
 const w=x.open({publishAnchor:(h,k)=>{if(k==="REGISTER"){head=h;return true;}return false;}});
 code(()=>w.broker.reserve(request(1)),"JOURNAL_WRITE_FAILED");w.close();code(()=>x.read(head),"PIN_MISMATCH");
});

test("process exits immediately after committed reserve; reopen with external test pin, no resume",t=>{
 const x=setup(t);
 const output=join(x.c.directory,"test-anchor.json");
 const url=new URL("../../packages/broker/collector/fixture-storage.mjs",import.meta.url).href;
 const body=Array.from(request(1));
 const script=`import {createDurableFixtureCollector} from ${JSON.stringify(url)};
 import {writeFileSync} from "node:fs";
 const c=createDurableFixtureCollector({...JSON.parse(process.argv[1]),now:()=>10,publishAnchor:(h,k)=>{
  writeFileSync(process.argv[2],JSON.stringify(h),{mode:0o600});
  if(k==="RESERVE")process.exit(91);return true;
 }});
 c.broker.reserve(Buffer.from(${JSON.stringify(body)}));process.exit(99);`;
 const p=spawnSync(process.execPath,["--input-type=module","-e",script,JSON.stringify(x.c),output],{encoding:"utf8",timeout:5000});
 assert.equal(p.status,91,p.stderr);
 const pinned=JSON.parse(readFileSync(output,"utf8"));
 assert.equal(x.read(pinned).summary.reserved,1);
 assert.equal(x.read(pinned).summary.attempts[0].comparison,"UNKNOWN");
 code(()=>x.open(),"JOURNAL_WRITE_FAILED");
});

test("role-scoped submit adapters cannot cross-claim producer or control",async t=>{
 const x=setup(t),w=x.open();
 const {createFixtureRoleIngress}=await import("../../packages/broker/collector/fixture-ingress.mjs");
 const b="a".repeat(32),e="b".repeat(32);
 const roles=createFixtureRoleIngress({broker:w.broker,endpoint:w.endpoint,brokerHandle:b,endpointHandle:e});
 const msg=(h,op,fields={})=>({action:"submit",handle:h,op,...fields});
 const body=request(1).toString("base64");
 const reserve=await roles.broker.submit(msg(b,"reserve",{body}));
 assert.equal(reserve.type,"PERMIT");
 const ticket=reserve.ticket;
 assert.equal((await roles.broker.submit(msg(b,"receive",{ticket,body}))).code,"FORBIDDEN_OPERATION");
 assert.equal((await roles.endpoint.submit(msg(e,"reserve",{body}))).code,"FORBIDDEN_OPERATION");
 assert.equal((await roles.endpoint.submit(msg(b,"receive",{ticket,body}))).code,"FORBIDDEN_OPERATION");
 assert.equal((await roles.endpoint.submit(msg(e,"receive",{ticket,body,source:"collector"}))).code,"FORBIDDEN_OPERATION");
 assert.equal((await roles.endpoint.submit(msg(e,"revoke"))).code,"FORBIDDEN_OPERATION");
 assert.equal((await roles.endpoint.submit(msg(e,"receive",{ticket,body}))).type,"ACK");
 assert.equal((await roles.endpoint.submit(msg(e,"produced",{ticket,status:200,body:g.toString("base64")}))).type,"ACK");
 assert.equal((await roles.broker.submit(msg(b,"handoff",{ticket}))).type,"ACK");
 assert.equal((await roles.broker.submit(msg(b,"response",{ticket,status:200,body:g.toString("base64")}))).type,"ACK");
 w.close();assert.equal(x.read().summary.attempts[0].comparison,"MATCH");
});
test("role adapters require distinct handles and reject malformed or cancelled requests",async t=>{
 const x=setup(t),w=x.open();
 const {createFixtureRoleIngress}=await import("../../packages/broker/collector/fixture-ingress.mjs");
 const b="a".repeat(32),e="b".repeat(32);
 assert.throws(()=>createFixtureRoleIngress({broker:w.broker,endpoint:w.endpoint,brokerHandle:b,endpointHandle:b}));
 const {broker}=createFixtureRoleIngress({broker:w.broker,endpoint:w.endpoint,brokerHandle:b,endpointHandle:e});
 const base={action:"submit",handle:b,op:"reserve"};
 assert.equal((await broker.submit({...base,body:"not base64"})).code,"MALFORMED_INPUT");
 assert.equal((await broker.submit({...base,body:Buffer.alloc(4097).toString("base64")})).code,"MALFORMED_INPUT");
 assert.equal((await broker.submit({...base,body:request(1).toString("base64")},AbortSignal.abort())).code,"RPC_TIMEOUT");
 assert.equal(w.control.summary().reserved,0);
});

test("B2 framed exchange routes independent role handlers into real SQLite",async t=>{
 const x=setup(t),w=x.open();
 const {Duplex}=await import("node:stream");
 const {serveScopedPeer}=await import("../../packages/broker/platform/scoped-channel.mjs");
 const {exchange}=await import("../../packages/broker/ipc.mjs");
 const {createFixtureRoleIngress}=await import("../../packages/broker/collector/fixture-ingress.mjs");
 const b="a".repeat(32),e="b".repeat(32);
 const roles=createFixtureRoleIngress({broker:w.broker,endpoint:w.endpoint,brokerHandle:b,endpointHandle:e});
 function channel(handle,run) {
   let a,z;
   const make=other=>new Duplex({read(){},write(chunk,_enc,cb){const p=other();if(p.destroyed)return cb(Error("closed"));p.push(Buffer.from(chunk));cb();},
     final(cb){other().push(null);cb();},destroy(_err,cb){const p=other();if(p&&!p.destroyed)p.destroy();cb();}});
   a=make(()=>z);z=make(()=>a);const c=new AbortController();
   const task=serveScopedPeer(z,{handle,run,frameLimit:8,signal:c.signal,abort:()=>c.abort()});
   t.after(()=>{c.abort();a.destroy();z.destroy();return task;});
   return (op,fields={})=>exchange(a,{action:"submit",handle,op,...fields});
 }
 const broker=channel(b,roles.broker),endpoint=channel(e,roles.endpoint),body=request(1).toString("base64");
 const {ticket}=await broker("reserve",{body});
 assert.equal((await broker("receive",{ticket,body})).code,"FORBIDDEN_OPERATION");
 assert.equal((await endpoint("receive",{ticket,body})).type,"ACK");
 assert.equal((await endpoint("produced",{ticket,status:200,body:g.toString("base64")})).type,"ACK");
 assert.equal((await broker("handoff",{ticket})).type,"ACK");
 assert.equal((await broker("response",{ticket,status:200,body:g.toString("base64")})).type,"ACK");
 w.close();assert.equal(x.read().summary.attempts[0].comparison,"MATCH");
});

test("historical M05 commitment domains retain golden byte vectors",()=>{
 const head=registrationHead(config().identity,Buffer.from("registration"));
 assert.equal(head.root,"2f312eeda2f0bbaf71611679130e5a0e832d5bea24cebf0b590c696b49ac3f29");
 const next=nextHead(head,Buffer.from("meta"),[{encoded:Buffer.from("ref"),bytes:Buffer.from([0,255,42])}]);
 assert.equal(next.root,"70e727407953f1a4665468750a7f2f5e458c9f8fb392df0d4c18a39ee869f822");
});
