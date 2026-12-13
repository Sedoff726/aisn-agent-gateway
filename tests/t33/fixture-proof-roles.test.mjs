import test from "node:test";
import assert from "node:assert/strict";
import {generateKeyPairSync} from "node:crypto";
import {mkdtempSync,mkdirSync,chmodSync,rmSync,readFileSync,writeFileSync,copyFileSync,readdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {provisionFixtureJournal,createDurableFixtureCollector} from "../../packages/broker/collector/fixture-storage.mjs";
import {initializeFixtureHolder,openFixtureHolder,readFixtureHolder} from "../../packages/broker/collector/fixture-holdout.mjs";
import {signFixtureArtifact,publishFixtureLatest,resolveFixtureCheckpoint} from "../../packages/broker/collector/fixture-checkpoint.mjs";
import {digest} from "../../packages/broker/wire.mjs";

function setup(t){
 const root=mkdtempSync(join(tmpdir(),"aisn-b4b-"));chmodSync(root,0o700);
 const dirs=Object.fromEntries(["journal","holder","sign-db","sign-hold","sign-out","hold-db","hold-artifact"].map(n=>{const p=join(root,n);mkdirSync(p,{mode:0o700});return [n,p];}));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const {privateKey,publicKey}=generateKeyPairSync("ed25519");
 const public_key=publicKey.export({type:"spki",format:"der"}).toString("base64");
 const registry={backend_id:"fixture",namespace:"test"},startDigest="1".repeat(64),runId="run";
 const identity={...registry,scope:"scope",task_id:"task",run_id:runId,start_digest:startDigest};
 const approval={startDigest,runId,address:"1".repeat(32),deadline:10000,byteLimit:4096,maxCalls:1,
  sources:{collector:"collector",broker:"broker",endpoint:"endpoint"},steps:[{method:"getGenesisHash",status:200,responseDigest:digest(Buffer.from("genesis")),retryOn:[]}]};
 const journal=n=>({directory:dirs[n],registry,identity,approval}),holder=n=>({directory:dirs[n],identity,approval,public_key});
 provisionFixtureJournal(journal("journal"));initializeFixtureHolder(holder("holder"));
 function prepare(){
  const w=createDurableFixtureCollector({...journal("journal"),publishAnchor:openFixtureHolder(holder("holder")).ack,now:()=>1});
  w.control.revoke();w.close();
  for(const n of ["sign-db","hold-db"]){copyFileSync(join(dirs.journal,"broker.sqlite"),join(dirs[n],"broker.sqlite"));chmodSync(join(dirs[n],"broker.sqlite"),0o600);}
  for(const n of readdirSync(dirs.holder)){copyFileSync(join(dirs.holder,n),join(dirs["sign-hold"],n));chmodSync(join(dirs["sign-hold"],n),0o600);}
 }
 function sign(){return signFixtureArtifact({journal:journal("sign-db"),holder:holder("sign-hold"),directory:dirs["sign-out"],privateKey});}
 function deliver(id){const n=id+".checkpoint";copyFileSync(join(dirs["sign-out"],n),join(dirs["hold-artifact"],n));chmodSync(join(dirs["hold-artifact"],n),0o600);}
 function publish(id){return publishFixtureLatest({journal:journal("hold-db"),holder:holder("holder"),directory:dirs["hold-artifact"],id});}
 return {dirs,holder,journal,prepare,sign,deliver,publish,identity};
}
test("signer cannot assert CURRENT; holder verifies original history before publishing independently",t=>{
 const x=setup(t);x.prepare();const s=x.sign();assert.equal(s.integrity,"SEALED");assert.equal(s.checkpoint_state,"UNKNOWN");
 assert.equal(readFixtureHolder(x.holder("holder")).latest,null);
 assert.equal(readFixtureHolder(x.holder("sign-hold")).latest,null);
 x.deliver(s.id);const r=x.publish(s.id);assert.equal(r.checkpoint_state,"CURRENT");
 assert.equal(readFixtureHolder(x.holder("sign-hold")).latest,null);
 assert.equal(resolveFixtureCheckpoint({journal:x.journal("hold-db"),holder:x.holder("holder"),directory:x.dirs["hold-artifact"],expectedId:s.id}).checkpoint_state,"CURRENT");
 assert.equal(x.publish(s.id).code,"HOLDOUT_CONFLICT");
});
test("independent holder rejects signed artifact when its original history is inconsistent",t=>{
 const x=setup(t);x.prepare();const s=x.sign();x.deliver(s.id);
 const p=join(x.dirs.holder,"0000.anchor"),r=JSON.parse(readFileSync(p,"utf8"));r.head.root="0".repeat(64);writeFileSync(p,JSON.stringify(r));
 assert.equal(x.publish(s.id).code,"PIN_HISTORY_MISMATCH");
 assert.equal(readFixtureHolder(x.holder("holder")).latest,null);
});
test("independent holder rejects missing or altered artifact and retains no latest",t=>{
 const x=setup(t);x.prepare();const s=x.sign();assert.equal(x.publish(s.id).checkpoint_state,"UNKNOWN");
 x.deliver(s.id);const p=join(x.dirs["hold-artifact"],s.id+".checkpoint");writeFileSync(p,"corrupt");
 assert.equal(x.publish(s.id).checkpoint_state,"UNKNOWN");assert.equal(readFixtureHolder(x.holder("holder")).latest,null);
});
test("actual inherited blocking pipe: holder commits before ACK; rejected frame poisons collector",t=>{
 const x=setup(t),holder=x.holder("holder");
 const module=fileURLToPath(new URL("../../packages/broker/collector/fixture-holdout-pipe.mjs",import.meta.url));
 const hold=fileURLToPath(new URL("../../packages/broker/collector/fixture-holdout.mjs",import.meta.url));
 const python=String.raw`
import os,subprocess,sys,json
node,module,hold,config=sys.argv[1:]
rr,rw=os.pipe();ar,aw=os.pipe()
server="import {serveHoldoutPipe} from "+json.dumps(module)+";import {openFixtureHolder} from "+json.dumps(hold)+";const c=JSON.parse(process.argv[1]);const h=openFixtureHolder(c);try{serveHoldoutPipe({inputFd:"+str(rr)+",outputFd:"+str(aw)+",ack:h.ack})}catch{process.exitCode=2}"
client="import {createHoldoutPipePublisher} from "+json.dumps(module)+";const c=JSON.parse(process.argv[1]);const a=createHoldoutPipePublisher({inputFd:"+str(ar)+",outputFd:"+str(rw)+"});const h={identity:c.identity,ordinal:0,root:'a'.repeat(64)};console.log(JSON.stringify([a(h,'REGISTER'),a({...h,ordinal:2},'RESERVE'),a({...h,ordinal:1},'REVOKE')]))"
h=c=None
try:
 h=subprocess.Popen([node,"--input-type=module","-e",server,config],pass_fds=(rr,aw),stdout=subprocess.PIPE,stderr=subprocess.PIPE)
 c=subprocess.Popen([node,"--input-type=module","-e",client,config],pass_fds=(ar,rw),stdout=subprocess.PIPE,stderr=subprocess.PIPE)
 for fd in (rr,rw,ar,aw):os.close(fd)
 out,err=c.communicate(timeout=5);assert c.returncode==0,err
 _,err=h.communicate(timeout=5);assert h.returncode==2,err
 print(out.decode().strip())
finally:
 for p in (c,h):
  if p is not None and p.poll() is None:p.kill();p.wait()
`;
 const r=spawnSync("python3",["-I","-S","-c",python,process.execPath,module,hold,JSON.stringify(holder)],{encoding:"utf8",timeout:10000});
 assert.equal(r.status,0,r.stderr);assert.deepEqual(JSON.parse(r.stdout),[true,false,false]);
 const state=readFixtureHolder(holder);assert.equal(state.history.length,1);assert.equal(state.history[0].kind,"REGISTER");
});
