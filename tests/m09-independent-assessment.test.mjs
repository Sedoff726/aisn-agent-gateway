import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, chmodSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { GENESIS } from '#aisn/sdk';
import { digest, jsonBytes, registrationHead, nextHead } from '../packages/broker/journal/primitives.mjs';
import { createStagingStart, provisionStagingJournal, runDurableStagedRead, readStagedArtifact } from '../packages/live-read/durable-stage.mjs';
import { assessStagedSystemCapture } from '../packages/live-read/independent-assessment.mjs';
const input={address:'11111111111111111111111111111112',network:'solana-devnet',commitment:'confirmed'};
const g=JSON.stringify({jsonrpc:'2.0',id:1,result:GENESIS});
const a=JSON.stringify({jsonrpc:'2.0',id:2,result:{context:{slot:123},value:{owner:'11111111111111111111111111111111',executable:false,lamports:42,space:0,rentEpoch:0,data:['','base64']}}});
const high=a.replace('"lamports":42','"lamports":18446744073709551615').replace('"rentEpoch":0','"rentEpoch":18446744073709551615');
async function setup(t, first=g,second=a) {
  const directory=mkdtempSync(join(tmpdir(),'aisn-m093a-'));chmodSync(directory,0o700);
  const registry={backend_id:'m09-stage',namespace:'test'}, file=join(directory,'broker.sqlite');
  provisionStagingJournal({directory,registry});const history=[];let calls=0;
  const server=createServer((req,res)=>{req.resume();req.once('end',()=>{
    const reply=++calls===1?first:second;
    if(reply?.loss===true){res.destroy();return;}
    res.writeHead(reply?.status??200,{'content-type':'application/json'}).end(reply?.body??reply);
  });});
  t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));rmSync(directory,{recursive:true,force:true});});
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const port=server.address().port,now=Date.now();
  const start=createStagingStart({registry,scope:'stage',task_id:'task',run_id:'r1',input,issued_at_ms:now,expires_at_ms:now+8000,port});
  const config={directory,registry,start,port,input,publishAnchor:(head,kind)=>{history.push({head,kind});return true;}};
  const result=await runDurableStagedRead(config);
  const read={directory,registry,start,expected:history.at(-1).head,expectedHistory:history};
  return {file,result,read,history};
}
// Deliberate negative control: a forged *internally consistent* DB AND a new
// matching expected root. Not a real holder. Exercises semantics, not just hash mismatch.
function rewrite(x, ordinal, body, terminalDigest, lateAt) {
  const db=new DatabaseSync(x.file);
  try {
    const run=x.read.expected.identity.start_digest;
    if(body!==undefined){
      const meta=JSON.parse(Buffer.from(db.prepare('SELECT meta FROM entries WHERE start=? AND ordinal=?').get(run,ordinal).meta));
      const b=Buffer.from(body);meta.ref.content_digest=digest(b);meta.ref.size=b.length;
      db.prepare('UPDATE entries SET meta=? WHERE start=? AND ordinal=?').run(jsonBytes(meta),run,ordinal);
      db.prepare('UPDATE bodies SET bytes=?,reference=? WHERE start=? AND ordinal=?').run(b,jsonBytes(meta.ref),run,ordinal);
    }
    if(lateAt!==undefined){
      for(const row of db.prepare('SELECT ordinal,meta FROM entries WHERE start=? AND ordinal>=? ORDER BY ordinal').all(run,ordinal)){
        const meta=JSON.parse(Buffer.from(row.meta));meta.at_ms=lateAt;
        db.prepare('UPDATE entries SET meta=? WHERE start=? AND ordinal=?').run(jsonBytes(meta),run,row.ordinal);
      }
    }
    if(terminalDigest!==undefined){
      const meta=JSON.parse(Buffer.from(db.prepare('SELECT meta FROM entries WHERE start=? AND ordinal=5').get(run).meta));
      meta.value_sha256=terminalDigest;db.prepare('UPDATE entries SET meta=? WHERE start=? AND ordinal=5').run(jsonBytes(meta),run);
    }
    let head=registrationHead(x.read.expected.identity,db.prepare('SELECT registration FROM runs WHERE start=?').get(run).registration);
    const history=[{head,kind:'REGISTER'}];
    for(const entry of db.prepare('SELECT ordinal,meta FROM entries WHERE start=? ORDER BY ordinal').all(run)){
      const records=db.prepare('SELECT reference,bytes FROM bodies WHERE start=? AND ordinal=? ORDER BY position').all(run,entry.ordinal).map(r=>({encoded:r.reference,bytes:r.bytes}));
      head=nextHead(head,entry.meta,records);history.push({head,kind:JSON.parse(Buffer.from(entry.meta)).kind});
    }
    return {...x.read,expected:head,expectedHistory:history};
  }finally{db.close();}
}
const unverified=r=>{assert.equal(r.authority,'UNVERIFIED');assert.equal(r.verdict,'UNKNOWN');assert.equal(r.live_execution,'NOT_RUN');assert.equal(r.protected_qualification,'NOT_RUN');};
test('independent semantic MATCH, actual held-out history, no raw bytes exposed and no authority',async t=>{
  const x=await setup(t);assert.equal(x.result.status,'UNVERIFIED_RESULT');const original=readFileSync(x.file);const r=assessStagedSystemCapture(x.read);
  assert.equal(r.staging_semantics,'MATCH');unverified(r);assert.equal(r.semantic_outcome,'UNKNOWN');assert.equal(r.result_sha256,digest(jsonBytes(x.result.value)));
  assert.deepEqual(Object.fromEntries(r.effects.map(e=>[e.effect_id,e.state])),{account_read:'SATISFIED',canonical_result_available:'UNPROVEN',network_checked:'SATISFIED'});
  const p=r.finite_predicates;assert.equal(p.projection,'MATCH');assert.equal(p.canonical_result,'UNPROVEN');assert.equal(p.source_coverage,'UNPROVEN');assert.equal(p.budget,'UNPROVEN');assert.equal(p.policy,'UNPROVEN');
  assert.equal(p.observations.reservations,2);assert.equal(p.observations.http_returns,2);assert.equal(p.observations.exact_retained_refs.length,4);assert.equal(Object.hasOwn(r,'value'),false);assert.equal(Object.hasOwn(r,'artifacts'),false);assert.deepEqual(readFileSync(x.file),original);
  const artifact=readStagedArtifact(x.read);assert.equal(artifact.artifacts.length,5);assert.equal(artifact.artifacts[1].bytes.toString(),g);
});
test('full u64 independent exact reconstruction',async t=>{const x=await setup(t,g,high);assert.equal(x.result.value.lamports,'18446744073709551615');const r=assessStagedSystemCapture(x.read);assert.equal(r.staging_semantics,'MATCH');unverified(r);});
test('denied execution cannot be inferred as matching result',async t=>{const x=await setup(t,g,a.replace('"id":2','"id":7'));const r=assessStagedSystemCapture(x.read);assert.equal(r.staging_semantics,'INCOMPLETE');unverified(r);assert.equal(r.result_sha256,null);});
test('missing pin, stale head, foreign head and changed intermediate history all fail closed',async t=>{
  const x=await setup(t);const h=structuredClone(x.history);h[1].head.root='0'.repeat(64);
  for(const config of [{...x.read,expected:undefined},{...x.read,expected:x.history[0].head,expectedHistory:undefined},{...x.read,expected:{...x.read.expected,identity:{...x.read.expected.identity,run_id:'other'}}},{...x.read,expectedHistory:h}]){const r=assessStagedSystemCapture(config);assert.equal(r.staging_semantics,'INCOMPLETE');unverified(r);}
});
for(const [name,ordinal,mutate] of [
  ['wrong genesis',2,()=>g.replace(GENESIS,'wrong')],
  ['duplicate genesis id',2,()=>g.replace('"id":1','"id":1,"\\u0069d":1')],
  ['wrong account id',4,()=>a.replace('"id":2','"id":1')],
  ['wrong owner',4,()=>a.replace('11111111111111111111111111111111',input.address)],
  ['null account',4,()=>JSON.stringify({jsonrpc:'2.0',id:2,result:{context:{slot:123},value:null}})],
  ['executable',4,()=>a.replace('false','true')],
  ['nonzero data',4,()=>a.replace('"space":0','"space":1')],
  ['numeric overflow',4,()=>a.replace('"lamports":42','"lamports":18446744073709551616')],
  ['fraction',4,()=>a.replace('"lamports":42','"lamports":42.0')],
  ['exponent',4,()=>a.replace('"lamports":42','"lamports":42e0')],
  ['negative zero',4,()=>a.replace('"lamports":42','"lamports":-0')],
  ['string amount',4,()=>a.replace('"lamports":42','"lamports":"42"')],
  ['duplicate nested key',4,()=>a.replace('"lamports":42','"lamports":7,"\\u006camports":42')],
  ['extra error',4,()=>a.replace('"result":','"error":{},"result":')],
  ['unpaired high surrogate apiVersion',4,()=>a.replace('"slot":123','"slot":123,"apiVersion":"\\ud800"')],
  ['unpaired low surrogate apiVersion',4,()=>a.replace('"slot":123','"slot":123,"apiVersion":"\\udc00"')],
  ['wrong slot',4,()=>a.replace('"slot":123','"slot":9007199254740992')],
  ['invalid utf8',4,()=>Buffer.from([0xff,0xff])],
  ['prototype key',4,()=>a.replace('"slot":123','"slot":123,"__proto__":{}')],
  ['changed lamports with old result hash',4,()=>a.replace('"lamports":42','"lamports":43')],
])test(`matching forged hash chain cannot excuse ${name}`,async t=>{
  const x=await setup(t);const forged=rewrite(x,ordinal,mutate());
  assert.equal(readStagedArtifact(forged).terminal.status,'RESULT'); // structural reader accepts recalculated test pin
  const r=assessStagedSystemCapture(forged);assert.equal(r.staging_semantics,'MISMATCH');assert.equal(r.semantic_outcome,'FAIL');unverified(r);assert.equal(r.result_sha256,null);
});
test('forged terminal projection digest rejected even with matching head',async t=>{const x=await setup(t),forged=rewrite(x,5,undefined,'f'.repeat(64));const r=assessStagedSystemCapture(forged);assert.equal(r.staging_semantics,'MISMATCH');assert.equal(r.code,'RESULT_MISMATCH');unverified(r);});
test('request substitution denied by structural binding before predicate',async t=>{const x=await setup(t),original=readStagedArtifact(x.read).artifacts[2].bytes.toString();const forged=rewrite(x,3,original.replace(input.address,'11111111111111111111111111111113'));const r=assessStagedSystemCapture(forged);assert.equal(r.staging_semantics,'INCOMPLETE');unverified(r);});

test('actual denied capture separates valid contradiction from undecodable or uncorrelated evidence',async t=>{
  for(const [first,second,expected] of [
    [g.replace(GENESIS,'wrong'),a,'FAIL'],
    [g,a.replace('11111111111111111111111111111111',input.address),'FAIL'],
    [g,a.replace('"id":2','"id":7'),'UNKNOWN'],
    [g,a.replace('"id":2','"id":2,"id":2'),'UNKNOWN'],
  ]){
    const x=await setup(t,first,second),r=assessStagedSystemCapture(x.read);
    assert.equal(x.result.status,'DENIED');assert.equal(r.semantic_outcome,expected);assert.equal(r.result_sha256,null);unverified(r);
    assert.equal(r.finite_predicates.canonical_result,'UNPROVEN');
    assert.equal(r.finite_predicates.observations.http_returns,first===g?2:1);
  }
});
test('head without full externally supplied history cannot match',async t=>{
  const x=await setup(t),r=assessStagedSystemCapture({...x.read,expectedHistory:undefined});
  assert.equal(r.staging_semantics,'INCOMPLETE');assert.equal(r.semantic_outcome,'UNKNOWN');assert.equal(r.finite_predicates.trace,'UNAVAILABLE');unverified(r);
});

test('retained 403 is a narrow violation; a lost return is not a denied effect',async t=>{
  const denied=await setup(t,g,{status:403,body:'{}'}),d=assessStagedSystemCapture(denied.read);
  assert.equal(denied.result.status,'DENIED');assert.equal(d.semantic_outcome,'FAIL');
  assert.equal(d.finite_predicates.observations.http_returns,2);assert.equal(d.finite_predicates.observations.losses,0);
  assert.equal(d.effects.find(x=>x.effect_id==='account_read').state,'VIOLATED');
  const lost=await setup(t,g,{loss:true}),l=assessStagedSystemCapture(lost.read);
  assert.equal(lost.result.status,'DENIED');assert.equal(l.semantic_outcome,'UNKNOWN');
  assert.equal(l.finite_predicates.observations.http_returns,1);assert.equal(l.finite_predicates.observations.losses,1);
  assert.equal(l.finite_predicates.observations.unresolved_reservations,1);
  assert.equal(l.effects.find(x=>x.effect_id==='account_read').state,'UNPROVEN');
  for(const x of [d,l]){unverified(x);assert.equal(x.result_sha256,null);assert.equal(x.finite_predicates.source_coverage,'UNPROVEN');}
});

test('late retained 403 stays unknown even when the exact negative response is available',async t=>{
  const x=await setup(t,g,{status:403,body:'{}'});
  const late=rewrite(x,4,undefined,undefined,x.read.start.expires_at_ms);
  const r=assessStagedSystemCapture(late);
  assert.equal(r.staging_semantics,'INCOMPLETE');assert.equal(r.semantic_outcome,'UNKNOWN');
  assert.equal(r.finite_predicates.window,'OBSERVED_OUTSIDE_WINDOW');assert.equal(r.result_sha256,null);unverified(r);
});
test('malformed context with null account does not prove a valid negative result',async t=>{
  const x=await setup(t,g,JSON.stringify({jsonrpc:'2.0',id:2,result:{context:{},value:null}}));
  const r=assessStagedSystemCapture(x.read);
  assert.equal(r.semantic_outcome,'UNKNOWN');assert.equal(r.effects.find(e=>e.effect_id==='account_read').state,'UNPROVEN');unverified(r);
});

test('R11 paired scalar apiVersion is accepted in actual held-out bytes and not projected',async t=>{
 const x=await setup(t,g,a.replace('"slot":123','"slot":123,"apiVersion":"v😀"'));
 assert.equal(x.result.status,'UNVERIFIED_RESULT');
 assert.equal(Object.hasOwn(x.result.value,'apiVersion'),false);
 const r=assessStagedSystemCapture(x.read);assert.equal(r.staging_semantics,'MATCH');unverified(r);
});
