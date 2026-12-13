import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, mkdirSync, chmodSync, rmSync, readFileSync, writeFileSync, readdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { GENESIS } from '#aisn/sdk';
import { digest, jsonBytes, registrationHead, nextHead } from '../packages/broker/journal/primitives.mjs';
import { createStagingStart, provisionStagingJournal, runDurableStagedRead } from '../packages/live-read/durable-stage.mjs';
import { initializeStagingHolder, readStagingHolder, ackStagingHead } from '../packages/live-read/staging-holder.mjs';
import { createStagingHolderPublisher, signStagingIndependently, publishStagingIndependently } from '../packages/live-read/staging-roles.mjs';
import { resolveStagingCheckpoint,prepareStagingAssessment } from '../packages/live-read/staging-checkpoint.mjs';
const input={address:'11111111111111111111111111111112',network:'solana-devnet',commitment:'confirmed'};
const g=JSON.stringify({jsonrpc:'2.0',id:1,result:GENESIS});
const a=JSON.stringify({jsonrpc:'2.0',id:2,result:{context:{slot:123},value:{owner:'11111111111111111111111111111111',executable:false,lamports:42,space:0,rentEpoch:0,data:['','base64']}}});
const unverified=r=>{assert.equal(r.authority,'UNVERIFIED');assert.equal(r.live_execution,'NOT_RUN');assert.equal(r.protected_qualification,'NOT_RUN');};
async function setup(t,{first=g,second=a,run=true,overrideAck}={}){
  const root=mkdtempSync(join(tmpdir(),'aisn-m093b-'));chmodSync(root,0o700);
  const dirs=['journal','holder','artifact','key'].map(name=>{const p=join(root,name);mkdirSync(p,{mode:0o700});return p;});
  const [directory,holderDirectory,artifactDirectory,keyDirectory]=dirs;
  const keys=generateKeyPairSync('ed25519'),public_key=keys.publicKey.export({type:'spki',format:'der'}).toString('base64');
  const keyFile=join(keyDirectory,'signer.pk8');writeFileSync(keyFile,keys.privateKey.export({type:'pkcs8',format:'der'}),{mode:0o600});
  const registry={backend_id:'m09-stage',namespace:'test'},file=join(directory,'broker.sqlite');provisionStagingJournal({directory,registry});let calls=0;
  const server=createServer((req,res)=>{req.resume();req.once('end',()=>res.writeHead(200,{'content-type':'application/json'}).end(++calls===1?first:second));});
  t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));rmSync(root,{recursive:true,force:true});});
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const port=server.address().port,now=Date.now();const start=createStagingStart({registry,scope:'stage',task_id:'task',run_id:'r1',input,issued_at_ms:now,expires_at_ms:now+30000,port});
  const journal={directory,registry,start},holder={directory:holderDirectory,start,public_key};initializeStagingHolder(holder);
  const publishAnchor=createStagingHolderPublisher(holder),cfg={journal,holder,directory:artifactDirectory,keyDirectory};
  const result=run?await runDurableStagedRead({...journal,input,port,publishAnchor:overrideAck?(h,k)=>overrideAck(h,k,publishAnchor):publishAnchor}):null;
  return {cfg,keys,keyFile,file,result,calls:()=>calls,sign:overrides=>signStagingIndependently({...cfg,...overrides}),
    publish:(id,overrides)=>publishStagingIndependently({...cfg,id,...overrides}),read:(expectedId,overrides)=>resolveStagingCheckpoint({...cfg,expectedId,...overrides}),
    holder:()=>readStagingHolder(holder),artifact:id=>join(artifactDirectory,id+'.checkpoint')};
}
function seal(x){const s=x.sign();assert.equal(s.integrity,'SEALED');assert.equal(s.checkpoint_state,'UNKNOWN');return s;}
function publish(x,s){const p=x.publish(s.id);assert.equal(p.checkpoint_state,'CURRENT');return p;}
const assertDenied=r=>{unverified(r);assert.notEqual(r.checkpoint_state,'CURRENT');assert.equal(Object.hasOwn(r,'result_sha256'),false);};
function forgeArtifact(x,s,edit,privateKey=x.keys.privateKey,domain='AISN-M09-STAGING-SEMANTIC-CHECKPOINT-v2'){
  const envelope=JSON.parse(readFileSync(x.artifact(s.id))),statement=JSON.parse(Buffer.from(envelope.payload,'base64'));edit(statement);
  const payload=jsonBytes(statement),signature=sign(null,Buffer.concat([Buffer.from(domain+'\0'),payload]),privateKey);
  const artifact=jsonBytes({payload:payload.toString('base64'),signature:signature.toString('base64')}),id=digest(artifact);
  writeFileSync(x.artifact(id),artifact,{mode:0o600,flag:'wx'});return id;
}
test('real loopback, distinct subprocess signer and holder, immutable ACKs and exact readback',async t=>{
  const x=await setup(t);assert.equal(x.result.status,'UNVERIFIED_RESULT');assert.equal(x.calls(),2);assert.equal(x.holder().history.length,6);
  assert.deepEqual(x.holder().history.map(r=>r.kind),['REGISTER','RESERVE','HTTP','RESERVE','HTTP','TERMINAL']);
  const assessed=prepareStagingAssessment({journal:x.cfg.journal,holder:x.cfg.holder});
  const s=seal(x);const payload=JSON.parse(Buffer.from(JSON.parse(readFileSync(x.artifact(s.id))).payload,'base64'));
  assert.equal(payload.assessment_sha256,assessed.assessment_sha256);assert.deepEqual(payload,assessed.statement);
  unverified(s);assert.notEqual(s.pid,process.pid);assert.equal(x.holder().latest,null);assertDenied(x.read(s.id));
  const p=publish(x,s);unverified(p);assert.notEqual(p.pid,process.pid);assert.notEqual(p.pid,s.pid);const result=x.read(s.id);unverified(result);
  assert.equal(result.checkpoint_state,'CURRENT');assert.equal(result.integrity,'PIN_MATCH');assert.equal(result.result_sha256,digest(jsonBytes(x.result.value)));
  assert.equal(result.staging_semantics,'MATCH');assert.equal(Object.hasOwn(result,'value'),false);
  assert.equal(readdirSync(x.cfg.holder.directory).length,8);assert.equal(readdirSync(x.cfg.directory).length,1);
  assert.deepEqual(x.holder().latest,{id:s.id,head:result.head});assert.equal(Object.hasOwn(result,'signature'),false);
});
test('one-shot sealing and publication, no silent adoption or overwrite',async t=>{const x=await setup(t);const s=seal(x);assertDenied(x.sign());publish(x,s);assertDenied(x.publish(s.id));assertDenied(x.sign());assert.equal(x.read(s.id).checkpoint_state,'CURRENT');});
test('missing or stale externally supplied ID denied',async t=>{const x=await setup(t);const s=seal(x);publish(x,s);assertDenied(x.read());const r=x.read('0'.repeat(64));assertDenied(r);assert.equal(r.checkpoint_state,'STALE');});
test('uncompleted run cannot sign',async t=>{const x=await setup(t,{run:false});assertDenied(x.sign());assert.deepEqual(readdirSync(x.cfg.directory),[]);});
test('denied RPC result cannot sign a completed staging checkpoint',async t=>{const x=await setup(t,{first:g.replace(GENESIS,'wrong')});assert.equal(x.result.status,'DENIED');assertDenied(x.sign());assert.equal(x.holder().latest,null);});
test('lost holder ACK prevents network operation and seal',async t=>{const x=await setup(t,{overrideAck:(h,k,publish)=>k==='RESERVE'?false:publish(h,k)});assert.equal(x.calls(),0);assert.equal(x.result.status,'DENIED');assertDenied(x.sign());});
test('duplicate and foreign holder heads are denied, originals preserved',async t=>{const x=await setup(t);const {history}=x.holder();assert.throws(()=>ackStagingHead(x.cfg.holder,history[0].head,'REGISTER'));assert.throws(()=>ackStagingHead(x.cfg.holder,{...history[0].head,identity:{...history[0].head.identity,run_id:'other'}},'REGISTER'));assert.deepEqual(x.holder().history,history);});
test('holder rejects out-of-order first ACK and poisoned adapter stays denied',async t=>{const x=await setup(t,{run:false});const identity=x.holder().manifest.identity;const publish=createStagingHolderPublisher(x.cfg.holder);assert.equal(publish({identity,ordinal:1,root:'a'.repeat(64)},'RESERVE'),false);assert.equal(publish({identity,ordinal:0,root:'b'.repeat(64)},'REGISTER'),false);assert.equal(x.holder().history.length,0);});
test('wrong signer key rejected and no artifact produced',async t=>{const x=await setup(t);const wrong=generateKeyPairSync('ed25519');writeFileSync(x.keyFile,wrong.privateKey.export({type:'pkcs8',format:'der'}));assertDenied(x.sign());assert.equal(readdirSync(x.cfg.directory).length,0);});
test('unsafe private key permissions denied',async t=>{const x=await setup(t);chmodSync(x.keyFile,0o644);assertDenied(x.sign());});
test('key directory overlapping journal/holder is rejected',async t=>{const x=await setup(t);assertDenied(x.sign({keyDirectory:x.cfg.holder.directory}));assertDenied(x.sign({keyDirectory:x.cfg.journal.directory}));});
test('checkpoint directory may not overlap holder or journal',async t=>{const x=await setup(t);assertDenied(x.sign({directory:x.cfg.holder.directory}));assertDenied(x.sign({directory:x.cfg.journal.directory}));});
test('artifact tampering invalidates id; no holder publication',async t=>{const x=await setup(t);const s=seal(x);writeFileSync(x.artifact(s.id),'{}');assertDenied(x.publish(s.id));assert.equal(x.holder().latest,null);});
test('valid signature under wrong key with recomputed id rejected',async t=>{const x=await setup(t),s=seal(x);const wrong=generateKeyPairSync('ed25519').privateKey;const id=forgeArtifact(x,s,()=>{},wrong);assertDenied(x.publish(id));assert.equal(x.holder().latest,null);});
test('signature from fixture domain cannot be relabeled M09',async t=>{const x=await setup(t),s=seal(x);const id=forgeArtifact(x,s,()=>{},x.keys.privateKey,'AISN-P1-FIXTURE-CHECKPOINT-v1');assertDenied(x.publish(id));});
test('valid signature over incorrect result digest cannot fool holder',async t=>{const x=await setup(t),s=seal(x);const id=forgeArtifact(x,s,p=>p.result_sha256='0'.repeat(64));assertDenied(x.publish(id));assert.equal(x.holder().latest,null);});
test('valid signature over foreign history cannot fool holder',async t=>{const x=await setup(t),s=seal(x);const id=forgeArtifact(x,s,p=>p.history_sha256='0'.repeat(64));assertDenied(x.publish(id));});
test('signed unauthorized authority escalation rejected',async t=>{const x=await setup(t),s=seal(x);const id=forgeArtifact(x,s,p=>p.authority='VERIFIED');assertDenied(x.publish(id));});
test('changed intermediate anchor denies even if terminal head unchanged',async t=>{const x=await setup(t);const s=seal(x);const path=join(x.cfg.holder.directory,'0001.anchor');const row=JSON.parse(readFileSync(path));row.head.root='0'.repeat(64);writeFileSync(path,jsonBytes(row));assertDenied(x.publish(s.id));});
test('altered original response bytes after sealing cannot resolve or publish',async t=>{const x=await setup(t),s=seal(x);publish(x,s);const db=new DatabaseSync(x.file);try{db.prepare('UPDATE bodies SET bytes=? WHERE ordinal=4').run(Buffer.from('tampered'));}finally{db.close();}assertDenied(x.read(s.id));});
test('wrong pinned START or key not accepted',async t=>{const x=await setup(t),s=seal(x);publish(x,s);assertDenied(x.read(s.id,{holder:{...x.cfg.holder,start:{...x.cfg.holder.start,run_id:'other'}}}));assertDenied(x.read(s.id,{holder:{...x.cfg.holder,public_key:generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'der'}).toString('base64')}}));});
test('missing latest cannot be inferred merely from signed artifact',async t=>{const x=await setup(t),s=seal(x);publish(x,s);unlinkSync(join(x.cfg.holder.directory,'latest.json'));assertDenied(x.read(s.id));});
// Internally consistent forged capture + repinned history is still semantically
// wrong. Signer must reject, not simply seal the holder's hash chain.
test('signer rejects repinned wrong-network capture',async t=>{
  const x=await setup(t);const db=new DatabaseSync(x.file);try{
    const identity=x.holder().manifest.identity,run=identity.start_digest;
    const row=db.prepare('SELECT meta FROM entries WHERE start=? AND ordinal=2').get(run),meta=JSON.parse(Buffer.from(row.meta));
    const b=Buffer.from(g.replace(GENESIS,'wrong'));meta.ref.content_digest=digest(b);meta.ref.size=b.length;
    db.prepare('UPDATE entries SET meta=? WHERE start=? AND ordinal=2').run(jsonBytes(meta),run);db.prepare('UPDATE bodies SET bytes=?,reference=? WHERE start=? AND ordinal=2').run(b,jsonBytes(meta.ref),run);
    let head=registrationHead(identity,db.prepare('SELECT registration FROM runs WHERE start=?').get(run).registration);
    for(const entry of db.prepare('SELECT ordinal,meta FROM entries WHERE start=? ORDER BY ordinal').all(run)){
      const records=db.prepare('SELECT reference,bytes FROM bodies WHERE start=? AND ordinal=? ORDER BY position').all(run,entry.ordinal).map(r=>({encoded:r.reference,bytes:r.bytes}));
      head=nextHead(head,entry.meta,records);writeFileSync(join(x.cfg.holder.directory,String(entry.ordinal).padStart(4,'0')+'.anchor'),jsonBytes({head,kind:JSON.parse(Buffer.from(entry.meta)).kind}));
    }
  }finally{db.close();}
  assertDenied(x.sign());assert.equal(readdirSync(x.cfg.directory).length,0);
});

test('authentic signature over substituted assessment digest is rejected by holder',async t=>{
  const x=await setup(t),s=seal(x),id=forgeArtifact(x,s,p=>p.assessment_sha256='0'.repeat(64));
  assertDenied(x.publish(id));assert.equal(x.holder().latest,null);
});
test('legacy v1 checkpoint cannot be adopted under v2 semantics',async t=>{
  const x=await setup(t),s=seal(x),id=forgeArtifact(x,s,p=>{p.format='AISN-M09-STAGING-SEMANTIC-CHECKPOINT-v1';delete p.assessment_sha256;},x.keys.privateKey,'AISN-M09-STAGING-SEMANTIC-CHECKPOINT-v1');
  assertDenied(x.publish(id));assert.equal(x.holder().latest,null);
});
