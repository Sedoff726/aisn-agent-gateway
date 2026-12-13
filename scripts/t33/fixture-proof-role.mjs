// Fixed synthetic P1 proof-role process, launched only by trusted WSL lab owner.
import assert from "node:assert/strict";
import {createPrivateKey,generateKeyPairSync} from "node:crypto";
import {closeSync,openSync,readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {createDurableFixtureCollector,provisionFixtureJournal} from "../../packages/broker/collector/fixture-storage.mjs";
import {initializeFixtureHolder,openFixtureHolder} from "../../packages/broker/collector/fixture-holdout.mjs";
import {createHoldoutPipePublisher,serveHoldoutPipe} from "../../packages/broker/collector/fixture-holdout-pipe.mjs";
import {signFixtureArtifact,publishFixtureLatest,resolveFixtureCheckpoint} from "../../packages/broker/collector/fixture-checkpoint.mjs";
import {privateDirectory,privateFile} from "../../packages/broker/journal/storage-core.mjs";
import {fixtureRequest} from "../../packages/broker/wire.mjs";
const cfg=JSON.parse(readFileSync(process.argv[2],"utf8"));
const emit=(event,fields={})=>console.log(JSON.stringify({event,...fields}));
const status=Object.fromEntries(readFileSync("/proc/self/status","utf8").split("\n").filter(l=>l.includes(":")).map(l=>{const i=l.indexOf(":");return [l.slice(0,i),l.slice(i+1).trim()];}));
assert.equal(process.getuid(),cfg.uid);assert.equal(process.getgid(),cfg.uid);
assert.deepEqual(process.getgroups(),[cfg.uid]);
for(const cap of ["CapInh","CapPrm","CapEff","CapBnd","CapAmb"])assert.match(status[cap],/^0+$/);
assert.equal(status.NoNewPrivs,"1");assert.equal(status.Seccomp,"2");
const denied=(path,mode)=>{try{const fd=openSync(path,mode);closeSync(fd);return false;}catch(e){return ["EACCES","EPERM"].includes(e.code);}};
const checks={};
for(const [name,path] of Object.entries(cfg.denied??{})){
 checks[name+"Read"]=denied(path,"r");checks[name+"Write"]=denied(path,"r+");
}
assert.ok(Object.values(checks).every(Boolean));emit("acl",{checks,uid:cfg.uid});
if(cfg.role==="keygen"){
 const {privateKey,publicKey}=generateKeyPairSync("ed25519");
 const bytes=privateKey.export({type:"pkcs8",format:"der"});
 try{writeFileSync(join(privateDirectory(cfg.keyDirectory),"signer.pk8"),bytes,{mode:0o600,flag:"wx"});}finally{bytes.fill(0);}
 emit("key",{public_key:publicKey.export({type:"spki",format:"der"}).toString("base64")});
}else if(cfg.role==="hold"){
 initializeFixtureHolder(cfg.holder);const h=openFixtureHolder(cfg.holder);
 try{const count=serveHoldoutPipe({...cfg.pipe,ack:h.ack});emit("held",{count});}
 finally{closeSync(cfg.pipe.inputFd);closeSync(cfg.pipe.outputFd);}
}else if(cfg.role==="collector"){
 let w;
 try{
  provisionFixtureJournal(cfg.journal);
  w=createDurableFixtureCollector({...cfg.journal,publishAnchor:createHoldoutPipePublisher(cfg.pipe)});
  const count=cfg.scenario==="conflict"?1:2;
  for(let n=1;n<=count;n++){
   const body=Buffer.from(fixtureRequest(n,n===1?"getGenesisHash":"getAccountInfo","1".repeat(32)));
   const bytes=Buffer.from(n===1?"genesis":"account");
   const ticket=w.broker.reserve(body);w.broker.handoff(ticket);w.endpoint.receive(ticket,body);w.endpoint.produced(ticket,200,bytes);
   w.broker.response(ticket,200,cfg.scenario==="conflict"?Buffer.from("false"):bytes);
  }
  if(cfg.scenario==="conflict")assert.throws(()=>w.broker.reserve(Buffer.from(fixtureRequest(2,"getAccountInfo","1".repeat(32)))),{code:"UNRESOLVED_ATTEMPT"});
  w.control.revoke();emit("collected",{summary:w.control.summary()});
 }finally{w?.close();closeSync(cfg.pipe.inputFd);closeSync(cfg.pipe.outputFd);}
}else if(cfg.role==="sign"){
 const file=join(privateDirectory(cfg.keyDirectory),"signer.pk8");assert.ok(privateFile(file,256));
 const bytes=readFileSync(file);let privateKey;try{privateKey=createPrivateKey({key:bytes,type:"pkcs8",format:"der"});}finally{bytes.fill(0);}
 const result=signFixtureArtifact({...cfg.request,privateKey});
 assert.equal(result.integrity,"SEALED");assert.equal(result.checkpoint_state,"UNKNOWN");emit("signed",{result});
}else if(cfg.role==="publish"){
 const result=publishFixtureLatest(cfg.request);
 assert.equal(result.checkpoint_state,"CURRENT");assert.equal(result.authority,"UNVERIFIED");emit("published",{result});
}else if(cfg.role==="read"){
 const result=resolveFixtureCheckpoint(cfg.request);
 assert.equal(result.checkpoint_state,"CURRENT");assert.equal(result.authority,"UNVERIFIED");
 assert.equal(resolveFixtureCheckpoint({...cfg.request,expectedId:"0".repeat(64)}).checkpoint_state,"STALE");
 assert.equal(resolveFixtureCheckpoint({...cfg.request,expectedId:undefined}).checkpoint_state,"UNKNOWN");
 emit("resolved",{result,staleDenied:true,missingDenied:true});
}else throw Error("INVALID_ROLE");
