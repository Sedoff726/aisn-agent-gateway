import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {generateKeyPairSync,sign} from "node:crypto";
import {mkdtempSync,chmodSync,rmSync,readFileSync,writeFileSync,readdirSync,unlinkSync,symlinkSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {neutralFixture,solanaFixture,ref} from "../ams/fixtures.mjs";
import {digest} from "../../packages/broker/journal/primitives.mjs";
import {candidateSigningBytes} from "../../packages/evidence/reference-verification.mjs";
import {assessOffline} from "../../packages/evidence/offline-assessment.mjs";
import {initializeOfflineRegistry,storeOfflineCandidate,resolveOfflineLifecycle,reconcileOfflineCheckpoint,offlineCandidateSigningBytes} from "../../packages/evidence/offline-lifecycle.mjs";

const json=x=>Buffer.from(JSON.stringify(x));
const key=()=>generateKeyPairSync("ed25519");
const pin=k=>k.publicKey.export({type:"spki",format:"der"}).toString("base64");
const encoded=b=>Buffer.from(b).toString("base64");
const now="2026-12-08T00:00:03.000Z",after="2026-12-08T00:00:16.000Z";
const id=r=>JSON.stringify([r.kind,r.backend_id,r.namespace,r.source_id,r.opaque_id,r.content_digest,r.media_type,r.format_id,r.format_version]);
const unverified=r=>{assert.equal(r.authority,"UNVERIFIED");assert.equal(r.verdict,"UNKNOWN");};
function setup(t,fixture=neutralFixture()){
 const f=structuredClone(fixture),registrar=key(),verifier=key(),directory=mkdtempSync(join(tmpdir(),"aisn-t43a-"));
 chmodSync(directory,0o700);t.after(()=>rmSync(directory,{recursive:true,force:true}));
 const records=new Map();
 function add(r,body){const updated={...r,content_digest:digest(body)};records.set(id(updated),Buffer.from(body));return updated;}
 const manifestRef=add(ref("manifest",undefined,"module-manifest"),json(f.manifest));
 const contractRef=add(f.start.contract_ref,json(f.contract));
 const startBytes=json(f.start),startRef=add(ref("start",undefined,"start"),startBytes);
 const env={kind:"SIGNED_ENVELOPE",schema_version:"ams/0.1",domain:"AISN-AMS-EXACT-BYTES-0.1",
  algorithm:"ED25519",payload_ref:startRef,payload_kind:"START",signer:f.start.issuer,
  signature_hex:"00".repeat(64)};
 env.signature_hex=sign(null,candidateSigningBytes(env,startBytes),registrar.privateKey).toString("hex");
 const startEnvelopeRef=add(ref("start.envelope",undefined,"signed-envelope"),json(env));
 const cfg={directory,trusted:{manifestRef,contractRef,startRef,startEnvelopeRef,registrarKey:pin(registrar)},
  handle:f.handle,candidateKey:pin(verifier)};
 const resolve=r=>records.get(id(r));
 const create=()=>initializeOfflineRegistry(cfg,resolve);
 const initial=create();assert.equal(initial.status,"START_STORED",JSON.stringify(initial));unverified(initial);
 const startPin=initial.proposed_pin;
 function packet({change=()=>{},changeAssessment=()=>{},signer=verifier,committed_at=now}={}){
  const a=assessOffline({requirements:[{effect_id:"effect",prerequisites:[]}],facts:[],coverage:"INCOMPLETE",
   safety:"UNPROVEN",budget:"UNPROVEN",result:"UNPROVEN"});
  changeAssessment(a);const assessment=json(a);
  const payload={format:"AISN-T43A-OFFLINE-CANDIDATE-v1",authority:"UNVERIFIED",start_ref:startRef,handle:cfg.handle,
   issuer:f.start.authorities.verifier,assessment_digest:digest(assessment),committed_at};
  change(payload);const bytes=json(payload);
  return json({payload:encoded(bytes),signature_hex:sign(null,offlineCandidateSigningBytes(bytes),signer.privateKey).toString("hex"),assessment:encoded(assessment)});
 }
 return {cfg,f,records,resolve,create,startPin,packet,registrar,verifier,
  read:(p=startPin,clock=now)=>resolveOfflineLifecycle(cfg,p,clock),
  put:(p=startPin,b=packet())=>storeOfflineCandidate(cfg,p,b)};
}
test("T4.3a exact signed START in two profiles; independent read-only lookup",t=>{
 for(const f of [neutralFixture(),solanaFixture()]){
  const x=setup(t,f),file=join(x.cfg.directory,"start.json"),before=readFileSync(file);
  const a=x.read();unverified(a);assert.equal(a.lifecycle,"STARTED");assert.equal(a.checkpoint_state,"PIN_MATCH");
  assert.deepEqual(x.read(),a);assert.equal(x.create().status,"EXACT_RETRY");assert.deepEqual(readFileSync(file),before);
  assert.deepEqual(readdirSync(x.cfg.directory),["start.json"]);
 }
});
test("T4.3a current absence can be TIMEOUT but unknown or stale state cannot",t=>{
 const x=setup(t),r=x.read(x.startPin,after);unverified(r);assert.equal(r.lifecycle,"TIMEOUT");
 assert.equal(x.read("0".repeat(64),after).lifecycle,null);
 unlinkSync(join(x.cfg.directory,"start.json"));assert.equal(x.read(x.startPin,after).lifecycle,null);
});
test("T4.3a exact retry is idempotent and new pin required after publication",t=>{
 const x=setup(t),b=x.packet(),p=x.put(x.startPin,b);unverified(p);assert.equal(p.status,"CANDIDATE_STORED");
 const file=join(x.cfg.directory,"0000.candidate"),before=readFileSync(file);
 const stale=x.read();assert.equal(stale.checkpoint_state,"STALE");assert.equal(stale.lifecycle,null);
 assert.equal(x.put(x.startPin,b).status,"NOT_RESOLVED");
 const r=x.read(p.proposed_pin);unverified(r);assert.equal(r.lifecycle,"COMMITTED");
 assert.deepEqual(r.candidate_digests,[digest(b)]);
 assert.equal(x.put(p.proposed_pin,b).status,"EXACT_RETRY");
 assert.deepEqual(readFileSync(file),before);assert.equal(readdirSync(x.cfg.directory).length,2);
});
test("T4.3a authorized conflict retained; no overwrite, no third slot",t=>{
 const x=setup(t),one=x.packet(),p=x.put(x.startPin,one);
 const two=x.packet({committed_at:after}),q=x.put(p.proposed_pin,two);
 assert.equal(q.status,"CONFLICT_STORED",JSON.stringify(q));assert.equal(x.read(p.proposed_pin,after).lifecycle,null);
 const r=x.read(q.proposed_pin,after);unverified(r);assert.equal(r.lifecycle,"CONFLICT");
 assert.deepEqual(r.candidate_digests,[digest(one),digest(two)]);
 assert.equal(x.put(q.proposed_pin,x.packet({committed_at:"2026-12-08T00:00:17.000Z"})).code,"REGISTRY_LIMIT");
 assert.equal(x.put(q.proposed_pin,one).status,"EXACT_RETRY");
 assert.deepEqual(readFileSync(join(x.cfg.directory,"0000.candidate")),one);
 assert.deepEqual(readFileSync(join(x.cfg.directory,"0001.candidate")),two);
});
test("T4.3a unauthorized or foreign signed candidates never create conflict",t=>{
 const x=setup(t),p=x.put();
 for(const b of [
  x.packet({signer:x.registrar}),x.packet({signer:key()}),
  x.packet({change:v=>v.handle={...v.handle,run_id:"other-run"}}),
  x.packet({change:v=>v.start_ref={...v.start_ref,opaque_id:"other"}}),
  x.packet({change:v=>v.issuer=x.f.start.authorities.registrar}),
  x.packet({change:v=>v.authority="VERIFIED"}),
  x.packet({changeAssessment:a=>{a.verdict="PASS";a.semantic_outcome="PASS";}}),
  x.packet({committed_at:"2026-12-08T00:00:00.000Z"})
 ]){
  assert.equal(x.put(p.proposed_pin,b).status,"NOT_RESOLVED");
  assert.equal(x.read(p.proposed_pin).lifecycle,"COMMITTED");
 }
 assert.equal(readdirSync(x.cfg.directory).length,2);
});
test("T4.3a exact assessment digest and original encoding checked",t=>{
 const x=setup(t),b=JSON.parse(x.packet());b.assessment=encoded(json({tampered:true}));
 assert.equal(x.put(x.startPin,json(b)).code,"RESULT_MISMATCH");
 assert.equal(x.put(x.startPin,Buffer.from(JSON.stringify(JSON.parse(x.packet()),null,2))).status,"NOT_RESOLVED");
 assert.equal(x.put(x.startPin,Buffer.alloc(24*1024+1)).status,"NOT_RESOLVED");
 assert.equal(x.read().lifecycle,"STARTED");
});
test("T4.3a corruption, deletion, and rollback fail closed with independently retained pin",t=>{
 const x=setup(t),p=x.put(),path=join(x.cfg.directory,"0000.candidate");
 const bytes=readFileSync(path);writeFileSync(path,Buffer.from("{}"));
 assert.equal(x.read(p.proposed_pin).lifecycle,null);
 writeFileSync(path,bytes);assert.equal(x.read(p.proposed_pin).lifecycle,"COMMITTED");
 unlinkSync(path);assert.equal(x.read(p.proposed_pin,after).checkpoint_state,"STALE");
 assert.equal(x.read(p.proposed_pin,after).lifecycle,null);
});
test("T4.3a crash residue and unsafe file do not get repaired automatically",t=>{
 const x=setup(t),path=join(x.cfg.directory,".pending-crash");
 writeFileSync(path,"partial",{mode:0o600});assert.equal(x.read().lifecycle,null);
 assert.equal(x.put().status,"NOT_RESOLVED");assert.equal(readFileSync(path,"utf8"),"partial");
 unlinkSync(path);const p=x.put(),file=join(x.cfg.directory,"0000.candidate");
 chmodSync(file,0o644);assert.equal(x.read(p.proposed_pin).lifecycle,null);
 chmodSync(file,0o600);unlinkSync(file);symlinkSync("start.json",file);assert.equal(x.read(p.proposed_pin).lifecycle,null);
});
test("T4.3a foreign expected handle, keys or contract pins fail closed",t=>{
 const x=setup(t);
 for(const cfg of [
  {...x.cfg,handle:{...x.cfg.handle,task_id:"foreign-task"}},
  {...x.cfg,handle:{...x.cfg.handle,opaque_locator:"foreign-locator"}},
  {...x.cfg,candidateKey:pin(key())},
  {...x.cfg,candidateKey:x.cfg.trusted.registrarKey},
  {...x.cfg,trusted:{...x.cfg.trusted,registrarKey:pin(key())}},
  {...x.cfg,trusted:{...x.cfg.trusted,contractRef:{...x.cfg.trusted.contractRef,content_digest:"a".repeat(64)}}}
 ])assert.equal(resolveOfflineLifecycle(cfg,x.startPin,now).lifecycle,null);
});
test("T4.3a post-deadline commit is not a late operation; earlier lookup refuses future record",t=>{
 const x=setup(t),p=x.put(x.startPin,x.packet({committed_at:after}));
 assert.equal(p.status,"CANDIDATE_STORED");assert.equal(x.read(p.proposed_pin,now).lifecycle,null);
 assert.equal(x.read(p.proposed_pin,after).lifecycle,"COMMITTED");
});

// Separate processes, same directory and independently retained starting pin.
// Both workers import and wait on IPC before either receives the release.
async function simultaneous(t,x,packets){
 const url=new URL("../../packages/evidence/offline-lifecycle.mjs",import.meta.url).href;
 const code=`
  import {storeOfflineCandidate} from ${JSON.stringify(url)};
  process.on("message",m=>{
   const r=storeOfflineCandidate(m.cfg,m.pin,Buffer.from(m.packet,"base64"));
   process.send({result:r},()=>process.disconnect());
  });
  process.send({ready:true});
 `;
 const children=packets.map(()=>spawn(process.execPath,["--input-type=module","-e",code],
  {stdio:["ignore","ignore","inherit","ipc"]}));
 t.after(()=>children.forEach(child=>{if(child.exitCode===null)child.kill();}));
 const messages=children.map(child=>{
  const ready=once(child,"message");
  const done=ready.then(()=>once(child,"message"));
  const exited=once(child,"exit");
  return {ready,done,exited};
 });
 await Promise.all(messages.map(async({ready})=>assert.deepEqual((await ready)[0],{ready:true})));
 children.forEach((child,i)=>child.send({cfg:x.cfg,pin:x.startPin,packet:encoded(packets[i])}));
 const response=await Promise.all(messages.map(async({done,exited})=>{
  const [message]=await done;
  assert.deepEqual(await exited,[0,null]);return message.result;
 }));
 response.forEach(unverified);
 return response;
}
for(const identical of [true,false]){
 test("R13 concurrent "+(identical?"identical":"different")+" signed packets reconcile under holder pin",{timeout:15000},async t=>{
  const x=setup(t),one=x.packet(),two=identical?Buffer.from(one):x.packet({committed_at:after});
  const packets=[one,two],results=await simultaneous(t,x,packets);
  const winner=results.findIndex(r=>r.status==="CANDIDATE_STORED"),loser=1-winner;
  assert.ok(winner>=0,JSON.stringify(results));
  assert.equal(results[loser].status,"NOT_RESOLVED");
  assert.ok(["RECONCILIATION_REQUIRED","PIN_MISMATCH"].includes(results[loser].code),JSON.stringify(results));
  assert.deepEqual(results[loser].candidate_digests,[]);
  assert.equal(x.read(x.startPin,after).lifecycle,null);
  assert.deepEqual(readFileSync(join(x.cfg.directory,"0000.candidate")),packets[winner]);

  const holder=reconcileOfflineCheckpoint(x.cfg,x.startPin);
  unverified(holder);assert.equal(holder.status,"CHECKPOINT_RECONCILED");
  assert.equal(holder.previous_pin,x.startPin);
  assert.equal(holder.checkpoint_state,"EXTENSION");
  assert.deepEqual(holder.candidate_digests,[digest(packets[winner])]);
  assert.equal(holder.proposed_pin,results[winner].proposed_pin);
  assert.equal(x.put(x.startPin,packets[loser]).checkpoint_state,"STALE");
  const retried=x.put(holder.proposed_pin,packets[loser]);
  assert.equal(retried.status,identical?"EXACT_RETRY":"CONFLICT_STORED");
  const final=reconcileOfflineCheckpoint(x.cfg,holder.proposed_pin);
  assert.equal(final.checkpoint_state,identical?"UNCHANGED":"EXTENSION");
  const read=x.read(final.proposed_pin,after);
  assert.equal(read.lifecycle,identical?"COMMITTED":"CONFLICT");
  assert.deepEqual(read.candidate_digests,identical?[digest(one)]:[digest(packets[winner]),digest(packets[loser])]);
  const internal=resolveOfflineLifecycle(x.cfg,final.proposed_pin,after,true);
  assert.equal(Object.hasOwn(internal,"candidate"),identical);
  assert.deepEqual(readdirSync(x.cfg.directory).sort(),identical?["0000.candidate","start.json"]:["0000.candidate","0001.candidate","start.json"]);
 });
}
test("R13 holder reconciliation rejects unknown pin and rollback to shorter prefix",t=>{
 const x=setup(t),one=x.packet(),stored=x.put(x.startPin,one);
 const final=x.put(stored.proposed_pin,x.packet({committed_at:after}));
 assert.equal(reconcileOfflineCheckpoint(x.cfg,"f".repeat(64)).code,"REGISTRY_CONFLICT");
 assert.equal(reconcileOfflineCheckpoint(x.cfg,final.proposed_pin).checkpoint_state,"UNCHANGED");
 unlinkSync(join(x.cfg.directory,"0001.candidate"));
 const rollback=reconcileOfflineCheckpoint(x.cfg,final.proposed_pin);
 assert.equal(rollback.status,"NOT_RESOLVED");
 assert.equal(rollback.code,"REGISTRY_CONFLICT");
 assert.equal(Object.hasOwn(rollback,"proposed_pin"),false);
});
test("R13 busy and killed writer fence blocks all reads/writes; no automatic recovery",{timeout:15000},async t=>{
 const x=setup(t),lock=join(x.cfg.directory,".writer.lock");
 // Simulate interruption after the durable lock boundary, without granting
 // any real execution or adding a fault hook to the registry implementation.
 const code=`
  import {openSync,fsyncSync,closeSync} from "node:fs";
  const fd=openSync(process.argv[1],"wx",0o600);fsyncSync(fd);closeSync(fd);
  const dir=openSync(process.argv[2],"r");fsyncSync(dir);closeSync(dir);
  process.send("locked");setInterval(()=>{},1000);
 `;
 const child=spawn(process.execPath,["--input-type=module","-e",code,lock,x.cfg.directory],
  {stdio:["ignore","ignore","inherit","ipc"]});
 t.after(()=>{if(child.exitCode===null)child.kill();});
 const exit=once(child,"exit");
 assert.equal((await once(child,"message"))[0],"locked");
 const refuse=()=>{
  for(const r of [x.read(),x.create(),x.put(),reconcileOfflineCheckpoint(x.cfg,x.startPin)]){
   unverified(r);assert.equal(r.status,"NOT_RESOLVED");
   assert.equal(r.code,"RECONCILIATION_REQUIRED");assert.equal(Object.hasOwn(r,"proposed_pin"),false);
  }
  assert.deepEqual(readdirSync(x.cfg.directory).sort(),[".writer.lock","start.json"]);
 };
 refuse();child.kill("SIGKILL");assert.deepEqual(await exit,[null,"SIGKILL"]);refuse();
});

test("R18 concurrent different-mode writes converge only through holder reconciliation",{timeout:15000},async t=>{
 const x=setup(t),packets=[x.packet(),x.packet({changeAssessment:a=>{a.offline_evaluation={evaluation_mode:"DIAGNOSTIC"};}})];
 const results=await simultaneous(t,x,packets);
 const winner=results.findIndex(r=>r.status==="CANDIDATE_STORED");assert.ok(winner>=0);
 const loser=1-winner;assert.equal(results[loser].status,"NOT_RESOLVED");
 const h=reconcileOfflineCheckpoint(x.cfg,x.startPin);assert.equal(h.status,"CHECKPOINT_RECONCILED");
 assert.equal(x.put(h.proposed_pin,packets[loser]).status,"CANDIDATE_STORED");
 const final=reconcileOfflineCheckpoint(x.cfg,h.proposed_pin);
 for(const [i,mode] of ["CANONICAL","DIAGNOSTIC"].entries()){
  const v=resolveOfflineLifecycle(x.cfg,final.proposed_pin,after,true,mode);
  assert.equal(v.lifecycle,"COMMITTED");assert.deepEqual(v.candidate_digests,[digest(packets[i])]);
 }
 assert.equal(x.read(h.proposed_pin,after).checkpoint_state,"STALE");
});
