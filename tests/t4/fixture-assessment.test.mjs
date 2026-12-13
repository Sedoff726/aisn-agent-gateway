import test from "node:test";
import assert from "node:assert/strict";
import {generateKeyPairSync} from "node:crypto";
import {mkdtempSync,mkdirSync,chmodSync,rmSync,readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {provisionFixtureJournal,createDurableFixtureCollector} from "../../packages/broker/collector/fixture-storage.mjs";
import {initializeFixtureHolder,openFixtureHolder} from "../../packages/broker/collector/fixture-holdout.mjs";
import {sealFixtureCheckpoint} from "../../packages/broker/collector/fixture-checkpoint.mjs";
import {digest,fixtureRequest} from "../../packages/broker/wire.mjs";
import {assessB6Fixture} from "../../packages/evidence/fixture-assessment.mjs";
const g=Buffer.from("genesis"),a=Buffer.from("account"),address="1".repeat(32);
function fixture(t,variant="normal"){
 const root=mkdtempSync(join(tmpdir(),"aisn-t4-"));chmodSync(root,0o700);
 const dirs=Object.fromEntries(["journal","holder","checkpoint"].map(n=>{const p=join(root,n);mkdirSync(p,{mode:0o700});return [n,p];}));
 const {privateKey,publicKey}=generateKeyPairSync("ed25519");
 const public_key=publicKey.export({type:"spki",format:"der"}).toString("base64");
 const registry={backend_id:"fixture",namespace:"test"},startDigest="1".repeat(64),runId="run";
 const identity={...registry,scope:"scope",task_id:"task",run_id:runId,start_digest:startDigest};
 const approval={startDigest,runId,address,deadline:10000,byteLimit:4096,maxCalls:2,
 sources:{collector:"collector",broker:"broker",endpoint:"endpoint"},
 steps:[{method:"getGenesisHash",status:200,responseDigest:digest(g),retryOn:[]},
 {method:"getAccountInfo",status:200,responseDigest:digest(a),retryOn:[]}]};
 const journal={directory:dirs.journal,registry,identity,approval},holder={directory:dirs.holder,identity,approval,public_key};
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 provisionFixtureJournal(journal);initializeFixtureHolder(holder);
 const w=createDurableFixtureCollector({...journal,publishAnchor:openFixtureHolder(holder).ack,now:()=>1});
 try{
  for(let i=1;i<=(variant==="normal"?2:1);i++){
   const method=approval.steps[i-1].method,body=Buffer.from(fixtureRequest(i,method,address));
   const permit=w.broker.reserve(body);w.broker.handoff(permit);
   if(variant==="pending")break;
   w.endpoint.receive(permit,body);
   const produced=variant==="mismatch"?Buffer.from("wrong"):i===1?g:a;
   w.endpoint.produced(permit,200,produced);
   w.broker.response(permit,200,variant==="conflict"?Buffer.from("false"):produced);
  }
  w.control.revoke();
 }finally{w.close();}
 const directory=dirs.checkpoint;
 const seal=sealFixtureCheckpoint({journal,holder,directory,privateKey});
 assert.equal(seal.checkpoint_state,"CURRENT");
 return {req:{journal,holder,directory,expectedId:seal.id},file:join(dirs.journal,"broker.sqlite")};
}
const unknown=r=>{assert.equal(r.authority,"UNVERIFIED");assert.equal(r.verdict,"UNKNOWN");};
test("actual SQLite + holder + signed checkpoint: deterministic read-only assessment, never trusted PASS",t=>{
 const {req,file}=fixture(t),before=readFileSync(file),r=assessB6Fixture(req);
 unknown(r);assert.equal(r.semantic_outcome,"UNKNOWN");assert.equal(r.checkpoint_state,"CURRENT");
 assert.deepEqual(r.observations.map(x=>x.comparison),["MATCH","MATCH"]);
 assert.deepEqual(r.effects.map(x=>[x.effect_id,x.state]),[["account_read","SATISFIED"],["canonical_result_available","UNPROVEN"],["network_checked","SATISFIED"]]);
 assert.ok(r.refs.length>0);assert.deepEqual(assessB6Fixture(req),r);assert.deepEqual(readFileSync(file),before);
});
test("conflict remains visible without inventing evidence of a failed endpoint",t=>{
 const {req}=fixture(t,"conflict"),r=assessB6Fixture(req);unknown(r);
 assert.equal(r.semantic_outcome,"UNKNOWN");assert.equal(r.observations[0].comparison,"CONFLICT");
 assert.ok(r.effects.every(e=>e.state==="UNPROVEN"));
});
test("actual wrong pinned response is a synthetic semantic violation",t=>{
 const {req}=fixture(t,"mismatch"),r=assessB6Fixture(req);unknown(r);
 assert.equal(r.checkpoint_state,"CURRENT");assert.equal(r.semantic_outcome,"FAIL");
 assert.equal(r.observations[0].expected_match,false);
});
test("pending send leaves effect unproven",t=>{
 const {req}=fixture(t,"pending"),r=assessB6Fixture(req);unknown(r);
 assert.equal(r.semantic_outcome,"UNKNOWN");assert.ok(r.effects.every(e=>e.state==="UNPROVEN"));
});
test("stale pin, missing pin, cross-run or tampering fail closed",t=>{
 const {req}=fixture(t);
 for(const x of [{...req,expectedId:"0".repeat(64)},{...req,expectedId:undefined},
  {...req,journal:{...req.journal,identity:{...req.journal.identity,run_id:"other"}}}]){
  const r=assessB6Fixture(x);unknown(r);assert.notEqual(r.checkpoint_state,"CURRENT");assert.equal(r.refs.length,0);
 }
 const path=join(req.directory,req.expectedId+".checkpoint"),b=readFileSync(path);b[0]^=1;writeFileSync(path,b);
 const r=assessB6Fixture(req);unknown(r);assert.notEqual(r.checkpoint_state,"CURRENT");
});
