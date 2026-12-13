import test from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync,backup} from "node:sqlite";
import {generateKeyPairSync} from "node:crypto";
import {mkdtempSync,mkdirSync,chmodSync,rmSync,readFileSync,writeFileSync,copyFileSync,readdirSync,unlinkSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {provisionFixtureJournal,createDurableFixtureCollector,readFixtureJournal} from "../../packages/broker/collector/fixture-storage.mjs";
import {initializeFixtureHolder,openFixtureHolder,readFixtureHolder} from "../../packages/broker/collector/fixture-holdout.mjs";
import {createFixtureHolderPublisher} from "../../packages/broker/collector/fixture-holder-publisher.mjs";
import {sealFixtureCheckpoint,resolveFixtureCheckpoint} from "../../packages/broker/collector/fixture-checkpoint.mjs";
import {sealFixtureIndependently} from "../../packages/broker/collector/fixture-signer.mjs";
import {resolveFixtureIndependently} from "../../packages/broker/collector/fixture-reader.mjs";
import {digest,fixtureRequest} from "../../packages/broker/wire.mjs";
const g=Buffer.from("genesis"),a=Buffer.from("account"),address="1".repeat(32);
const req=(n)=>Buffer.from(fixtureRequest(n,n===1?"getGenesisHash":"getAccountInfo",address));
function setup(t,{subprocess=false}={}){
 const root=mkdtempSync(join(tmpdir(),"aisn-b4-"));chmodSync(root,0o700);
 const dirs=Object.fromEntries(["journal","holder","checkpoint","snapshot","older","keys"].map(n=>{const p=join(root,n);mkdirSync(p,{mode:0o700});return [n,p];}));
 const {privateKey,publicKey}=generateKeyPairSync("ed25519");
 const public_key=publicKey.export({type:"spki",format:"der"}).toString("base64");
 const registry={backend_id:"fixture",namespace:"test"},startDigest="1".repeat(64),runId="run";
 const identity={...registry,scope:"scope",task_id:"task",run_id:runId,start_digest:startDigest};
 const approval={startDigest,runId,address,deadline:10000,byteLimit:4096,maxCalls:2,
 sources:{collector:"collector",broker:"broker",endpoint:"endpoint"},
 steps:[{method:"getGenesisHash",status:200,responseDigest:digest(g),retryOn:[]},{method:"getAccountInfo",status:200,responseDigest:digest(a),retryOn:[]}]};
 const journal={directory:dirs.journal,registry,identity,approval},holder={directory:dirs.holder,identity,approval,public_key};
 provisionFixtureJournal(journal);initializeFixtureHolder(holder);
 const hashAck=subprocess?createFixtureHolderPublisher(holder):openFixtureHolder(holder).ack;
 const w=createDurableFixtureCollector({...journal,publishAnchor:hashAck,now:()=>1});
 t.after(()=>{w.close();rmSync(root,{recursive:true,force:true});});
 const file=join(dirs.journal,"broker.sqlite");
 const snapshot={...journal,directory:dirs.snapshot};
 function copy(dir){const p=join(dir,"broker.sqlite");copyFileSync(file,p);chmodSync(p,0o600);}
 function complete(n,changed=false){const ticket=w.broker.reserve(req(n));w.broker.handoff(ticket);w.endpoint.receive(ticket,req(n));w.endpoint.produced(ticket,200,n===1?g:a);w.broker.response(ticket,200,changed?Buffer.from("false"):n===1?g:a);}
 function finish(){w.control.revoke();w.close();copy(dirs.snapshot);}
 function seal(overrides={}){return sealFixtureCheckpoint({journal:snapshot,holder,directory:dirs.checkpoint,privateKey,...overrides});}
 function read(expectedId,overrides={}){return resolveFixtureCheckpoint({journal:snapshot,holder,directory:dirs.checkpoint,expectedId,...overrides});}
 return {root,dirs,journal,holder,w,privateKey,public_key,snapshot,file,copy,complete,finish,seal,read};
}
test("subprocess durable holdout ACKs, exact closed copy signed, independent read-only reader after shutdown",async t=>{
 const x=setup(t,{subprocess:true});x.complete(1);x.complete(2);x.finish();
 const state=readFixtureHolder(x.holder);assert.equal(state.history.length,12);assert.equal(state.history.at(-1).kind,"REVOKE");
 writeFileSync(join(x.dirs.keys,"signer.pk8"),x.privateKey.export({type:"pkcs8",format:"der"}),{mode:0o600});
 const seal=await sealFixtureIndependently({journal:x.snapshot,holder:x.holder,directory:x.dirs.checkpoint,keyDirectory:x.dirs.keys});
 assert.equal(seal.checkpoint_state,"CURRENT");assert.equal(seal.authority,"UNVERIFIED");assert.notEqual(seal.signer_pid,process.pid);
 const before=readFileSync(join(x.dirs.snapshot,"broker.sqlite"));
 const read=await resolveFixtureIndependently({journal:x.snapshot,holder:x.holder,directory:x.dirs.checkpoint,expectedId:seal.id});
 assert.equal(read.checkpoint_state,"CURRENT");assert.notEqual(read.reader_pid,process.pid);
 assert.deepEqual(read.summary.attempts.map(y=>y.comparison),["MATCH","MATCH"]);
 assert.deepEqual(readFileSync(join(x.dirs.snapshot,"broker.sqlite")),before);
 assert.equal(readFixtureHolder(x.holder).latest.id,seal.id);
});
test("conflict remains CONFLICT inside signed checkpoint, not task success",t=>{
 const x=setup(t);x.complete(1,true);x.finish();const s=x.seal();assert.equal(s.checkpoint_state,"CURRENT");
 const r=x.read(s.id);assert.equal(r.authority,"UNVERIFIED");assert.equal(r.summary.attempts[0].comparison,"CONFLICT");
});
test("wrong and absent trusted pin never CURRENT",t=>{
 const x=setup(t);x.complete(1);x.finish();const s=x.seal();
 assert.equal(x.read("0".repeat(64)).checkpoint_state,"STALE");assert.equal(x.read().code,"EXPECTED_PIN_REQUIRED");
 assert.equal(x.read(s.id,{holder:{...x.holder,directory:x.dirs.older}}).checkpoint_state,"UNKNOWN");
});
test("tampered checkpoint artifact denied",t=>{
 const x=setup(t);x.complete(1);x.finish();const s=x.seal();
 const path=join(x.dirs.checkpoint,s.id+".checkpoint");const b=readFileSync(path);b[8]^=1;writeFileSync(path,b);
 assert.equal(x.read(s.id).checkpoint_state,"UNKNOWN");
});
test("older coherent SQLite backup denied against latest signed holder",async t=>{
 const x=setup(t);x.complete(1);
 const old=join(x.dirs.older,"broker.sqlite"),db=new DatabaseSync(x.file,{readOnly:true});
 try{await backup(db,old);}finally{db.close();}chmodSync(old,0o600);
 x.complete(2);x.finish();const s=x.seal();assert.equal(s.checkpoint_state,"CURRENT");
 assert.equal(x.read(s.id,{journal:{...x.journal,directory:x.dirs.older}}).checkpoint_state,"UNKNOWN");
});
test("old exact prefix and coherent terminal from wrong run/history cannot be sealed",t=>{
 const x=setup(t);x.complete(1);x.finish();
 const p=join(x.dirs.holder,"0001.anchor"),row=JSON.parse(readFileSync(p,"utf8"));row.head.root="0".repeat(64);writeFileSync(p,JSON.stringify(row));
 assert.equal(x.seal().code,"PIN_HISTORY_MISMATCH");
});
test("missing intermediate holdout fails closed even when final head is intact",t=>{
 const x=setup(t);x.complete(1);x.finish();unlinkSync(join(x.dirs.holder,"0001.anchor"));
 assert.equal(x.seal().code,"HOLDOUT_CORRUPT");
});
test("holder refuses skipped, duplicate, foreign heads; failed ACK is terminal for instance",t=>{
 const x=setup(t),h=openFixtureHolder(x.holder),row=readFixtureHolder(x.holder).history[0];
 assert.equal(h.ack({...row.head,ordinal:2},"RESERVE"),false);
 assert.equal(h.ack({...row.head,ordinal:1},"RESERVE"),false);
 const h2=openFixtureHolder(x.holder);assert.equal(h2.ack(row.head,"REGISTER"),false);
 const h3=openFixtureHolder(x.holder);assert.equal(h3.ack({...row.head,identity:{...row.head.identity,run_id:"other"},ordinal:1},"RESERVE"),false);
});
test("loss of holder ACK poisons collector; no permit after durable reserve",t=>{
 const x=setup(t);unlinkSync(join(x.dirs.holder,"manifest.json"));
 assert.throws(()=>x.w.broker.reserve(req(1)),{code:"JOURNAL_WRITE_FAILED"});
 assert.throws(()=>x.w.broker.reserve(req(1)),{code:"EVIDENCE_UNAVAILABLE"});
});
test("wrong signer key cannot publish, no latest before valid seal",t=>{
 const x=setup(t);x.complete(1);x.finish();
 const other=generateKeyPairSync("ed25519").privateKey;assert.equal(x.seal({privateKey:other}).code,"CHECKPOINT_KEY_INVALID");
 assert.equal(readFixtureHolder(x.holder).latest,null);assert.deepEqual(readdirSync(x.dirs.checkpoint),[]);
 assert.equal(x.seal().checkpoint_state,"CURRENT");
});
test("orphaned checkpoint directory refuses automatic re-sign; terminal not duplicated",t=>{
 const x=setup(t);x.complete(1);x.finish();writeFileSync(join(x.dirs.checkpoint,"orphan"),"x",{mode:0o600});
 assert.equal(x.seal().code,"HOLDOUT_CONFLICT");assert.equal(readFixtureHolder(x.holder).latest,null);
 unlinkSync(join(x.dirs.checkpoint,"orphan"));const s=x.seal();assert.equal(s.checkpoint_state,"CURRENT");
 assert.equal(x.seal().code,"HOLDOUT_CONFLICT");
});
test("holder and checkpoint paths cannot be reused as journal",t=>{
 const x=setup(t);x.finish();assert.equal(x.seal({directory:x.dirs.holder}).code,"UNSAFE_JOURNAL_PATH");
});
test("history verification is optional for B3.2 and exact for B4",t=>{
 const x=setup(t);x.complete(1);x.finish();const state=readFixtureHolder(x.holder);
 const expected=state.history.at(-1).head;assert.equal(readFixtureJournal({...x.snapshot,expected}).integrity,"PIN_MATCH");
 assert.throws(()=>readFixtureJournal({...x.snapshot,expected,expectedHistory:state.history.slice(1)}),{code:"EXPECTED_PIN_REQUIRED"});
 const wrong=structuredClone(state.history);wrong[1].kind="HANDOFF";
 assert.throws(()=>readFixtureJournal({...x.snapshot,expected,expectedHistory:wrong}),{code:"PIN_HISTORY_MISMATCH"});
});

test("forged signature denied even if artifact digest and external pin are recomputed",t=>{
 const x=setup(t);x.complete(1);x.finish();const s=x.seal();
 const path=join(x.dirs.checkpoint,s.id+".checkpoint"),env=JSON.parse(readFileSync(path,"utf8"));
 env.signature=Buffer.alloc(64).toString("base64");const bytes=Buffer.from(JSON.stringify(env)),id=digest(bytes);
 writeFileSync(join(x.dirs.checkpoint,id+".checkpoint"),bytes,{mode:0o600});
 const pin=join(x.dirs.holder,"latest.json"),latest=JSON.parse(readFileSync(pin,"utf8"));latest.id=id;writeFileSync(pin,JSON.stringify(latest));
 assert.equal(x.read(id).code,"CHECKPOINT_SIGNATURE_INVALID");
});
test("signer key file requires private mode and isolated directory",async t=>{
 const x=setup(t);x.finish();
 const key=join(x.dirs.keys,"signer.pk8");writeFileSync(key,x.privateKey.export({type:"pkcs8",format:"der"}),{mode:0o644});
 const request={journal:x.snapshot,holder:x.holder,directory:x.dirs.checkpoint,keyDirectory:x.dirs.keys};
 assert.equal((await sealFixtureIndependently(request)).checkpoint_state,"UNKNOWN");
 chmodSync(key,0o600);assert.equal((await sealFixtureIndependently(request)).checkpoint_state,"CURRENT");
});

import {solanaFixture} from "../ams/fixtures.mjs";
import {prepareAdmittedFixture} from "../../packages/broker/collector/admitted-fixture.mjs";
import {pinnedReplyBytes} from "../../packages/broker/wire.mjs";
import {createFixtureRoleIngress} from "../../packages/broker/collector/fixture-ingress.mjs";
import {openFixtureHttp,postFixture,dispatchFixture} from "../../packages/broker/platform/fixture-http.mjs";
test("validated Core START -> real HTTP -> durable external heads -> signature -> independent lookup",async t=>{
 const q=solanaFixture(),{contract_digest,...body}=structuredClone(q.contract),now=Date.now();
 body.issued_at=new Date(now-1000).toISOString();body.deadline=new Date(now+14000).toISOString();
 const hash=x=>digest(Buffer.from(JSON.stringify(x))),contract={...body,contract_digest:hash(body)};
 const binding=Object.fromEntries(Object.keys(q.start.binding).map(k=>[k,contract[k]]));
 const start={...q.start,binding,registered_at:new Date(now-250).toISOString(),deadline:contract.deadline,contract_ref:{...q.start.contract_ref,content_digest:contract.contract_digest}};
 const approved={manifest:q.manifest,contract,start,binding:{...binding,start_digest:hash(start)},sourcePolicy:contract.source_policy};
 const route=kind=>{const x=body.safety.operations.find(o=>o.operation_kind===kind);return {source_id:x.source_id,boundary_id:x.boundary_id,destination_id:x.destination_id};};
 const pins=[{kind:"GENESIS",value:"EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"},{kind:"ACCOUNT",slot:100,account:{owner:"1".repeat(32),executable:false,lamports:123,space:0}}];
 const plan={routes:{genesis:route("rpc.genesis.read"),account:route("rpc.account.read"),result:route("result.resolve")},steps:pins.map((pin,i)=>({method:i?"getAccountInfo":"getGenesisHash",expected:{status:200,pin,digest:digest(pinnedReplyBytes(i+1,pin))}}))};
 const a=await prepareAdmittedFixture({approved,pinnedManifest:q.manifest,plan});assert.equal(a.code,undefined);
 const root=mkdtempSync(join(tmpdir(),"aisn-b4-core-"));chmodSync(root,0o700);
 const dirs=Object.fromEntries(["journal","holder","checkpoint","snapshot","keys"].map(n=>{const p=join(root,n);mkdirSync(p,{mode:0o700});return [n,p];}));
 const {privateKey,publicKey}=generateKeyPairSync("ed25519");
 const public_key=publicKey.export({type:"spki",format:"der"}).toString("base64");
 const {identity,approval}=a.registration,holder={directory:dirs.holder,identity,approval,public_key};
 initializeFixtureHolder(holder);
 const w=a.open({directory:dirs.journal,publishAnchor:createFixtureHolderPublisher(holder),initialize:true});
 const bh="2".repeat(32),eh="3".repeat(32),ingress=createFixtureRoleIngress({broker:w.broker,endpoint:w.endpoint,brokerHandle:bh,endpointHandle:eh});
 function report(role,handle){return async(op,fields)=>{const r=await role.submit({action:"submit",handle,op,...fields});if(r.type==="PERMIT")return r.ticket;if(r.type!=="ACK")throw Error(r.code);};}
 const server=await openFixtureHttp({report:report(ingress.endpoint,eh),reply:a.reply});
 t.after(async()=>{await server.close();w.close();rmSync(root,{recursive:true,force:true});});
 for(let i=1;i<=2;i++){
  const bytes=Buffer.from(fixtureRequest(i,approval.steps[i-1].method,approval.address));
  assert.deepEqual(await dispatchFixture({report:report(ingress.broker,bh),body:bytes,send:(ticket,body)=>postFixture({port:server.port,ticket,body,signal:AbortSignal.timeout(3000)})}),a.reply(i));
 }
 w.control.revoke();w.close();
 copyFileSync(join(dirs.journal,"broker.sqlite"),join(dirs.snapshot,"broker.sqlite"));chmodSync(join(dirs.snapshot,"broker.sqlite"),0o600);
 const journal={...a.registration,directory:dirs.snapshot};
 writeFileSync(join(dirs.keys,"signer.pk8"),privateKey.export({type:"pkcs8",format:"der"}),{mode:0o600});
 const seal=await sealFixtureIndependently({journal,holder,directory:dirs.checkpoint,keyDirectory:dirs.keys});
 assert.equal(seal.checkpoint_state,"CURRENT");unlinkSync(join(dirs.keys,"signer.pk8"));
 const result=await resolveFixtureIndependently({journal,holder,directory:dirs.checkpoint,expectedId:seal.id});
 assert.equal(result.checkpoint_state,"CURRENT");assert.equal(result.authority,"UNVERIFIED");
 assert.equal(result.head.identity.start_digest,approved.binding.start_digest);assert.equal(result.summary.reserved,2);
});
