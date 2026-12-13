import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, chmodSync, rmSync, readFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { GENESIS } from '#aisn/sdk';
import { createStagingStart, provisionStagingJournal, runDurableStagedRead, readStagedCapture } from '../packages/live-read/durable-stage.mjs';
import { LIVE_TRANSPORT_POLICY, dispatchPublicRead } from '../packages/live-read/host-transport.mjs';
const input={address:'11111111111111111111111111111112',network:'solana-devnet',commitment:'confirmed'};
const g=JSON.stringify({jsonrpc:'2.0',id:1,result:GENESIS});
const a=JSON.stringify({jsonrpc:'2.0',id:2,result:{context:{slot:123},value:{owner:'11111111111111111111111111111111',executable:false,lamports:42,space:0,rentEpoch:0,data:['','base64']}}});
const sql=(file,fn)=>{const db=new DatabaseSync(file);try{return fn(db);}finally{db.close();}};
async function setup(t, respond=(req,res,n)=>res.writeHead(200,{'content-type':'application/json'}).end(n===1?g:a), lifetime=5000) {
  const directory=mkdtempSync(join(tmpdir(),'aisn-m09-'));chmodSync(directory,0o700);
  const registry={backend_id:'m09-stage',namespace:'test'}, file=join(directory,'broker.sqlite');
  provisionStagingJournal({directory,registry});
  const requests=[], anchors=[];
  const server=createServer((req,res)=>{const chunks=[];req.on('data',c=>chunks.push(c));req.on('end',()=>{
    requests.push({method:req.method,url:req.url,headers:req.headers,body:Buffer.concat(chunks).toString(),entries:sql(file,db=>db.prepare('SELECT count(*) n FROM entries').get().n)});
    respond(req,res,requests.length);
  });});
  t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));rmSync(directory,{recursive:true,force:true});});
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const port=server.address().port, now=Date.now();
  const start=createStagingStart({registry,scope:'stage',task_id:'task',run_id:'r1',input,issued_at_ms:now,expires_at_ms:now+lifetime,port});
  const config={directory,registry,start,port,input,publishAnchor:(h,k)=>{anchors.push({h,k});return true;}};
  return {config,file,anchors,requests,run:overrides=>runDurableStagedRead({...config,...overrides}),read:expected=>readStagedCapture({...config,expected:expected??anchors.at(-1)?.h})};
}
test('fixed public TLS policy, live execution denied regardless of fabricated flags',async()=>{
  assert.equal(LIVE_TRANSPORT_POLICY.hostname,'api.devnet.solana.com');assert.equal(LIVE_TRANSPORT_POLICY.rejectUnauthorized,true);
  assert.equal(LIVE_TRANSPORT_POLICY.minVersion,'TLSv1.2');assert.equal(LIVE_TRANSPORT_POLICY.redirects,0);assert.equal(LIVE_TRANSPORT_POLICY.retries,0);
  assert.equal((await dispatchPublicRead({qualified:true,endpoint:'https://evil.invalid'})).code,'LIVE_QUALIFICATION_REQUIRED');
});
test('real loopback: durable reserve before ingress, exact raw bytes retained and re-read against held-out pin',async t=>{
  const x=await setup(t), result=await x.run();assert.equal(result.status,'UNVERIFIED_RESULT');assert.equal(result.capture_state,'STAGING_COMMITTED');
  assert.equal(result.value.lamports,'42');assert.equal(result.authority,'UNVERIFIED');assert.equal(result.live_execution,'NOT_RUN');
  assert.deepEqual(x.anchors.map(x=>x.k),['REGISTER','RESERVE','HTTP','RESERVE','HTTP','TERMINAL']);
  assert.deepEqual(x.requests.map(r=>r.entries),[1,3]);
  assert.deepEqual(x.requests.map(r=>JSON.parse(r.body).method),['getGenesisHash','getAccountInfo']);
  assert.ok(x.requests.every(r=>r.url==='/rpc'&&r.method==='POST'&&r.headers['accept-encoding']==='identity'));
  const stored=sql(x.file,db=>db.prepare('SELECT bytes FROM bodies ORDER BY ordinal').all()).map(r=>Buffer.from(r.bytes).toString());
  assert.deepEqual(stored,[x.requests[0].body,g,x.requests[1].body,a]);
  const before=readFileSync(x.file),read=await x.read();assert.equal(read.capture_state,'STAGING_REPLAY_MATCH');assert.deepEqual(read.value,result.value);
  assert.deepEqual(read.head,result.head);assert.deepEqual(readFileSync(x.file),before);assert.equal(Object.hasOwn(read,'responses'),false);
});
test('durable replay after writer closed, same run ID with another START denied',async t=>{
  const x=await setup(t);await x.run();assert.equal((await x.run()).code,'DUPLICATE_ID');
  const changed={...x.config.start,expires_at_ms:x.config.start.expires_at_ms+1};assert.equal((await x.run({start:changed})).code,'DUPLICATE_ID');assert.equal(x.requests.length,2);
});
test('concurrent same START permits only one writer',async t=>{
  const x=await setup(t);const [one,two]=await Promise.all([x.run(),x.run()]);assert.equal(one.status,'UNVERIFIED_RESULT');assert.equal(two.code,'DUPLICATE_ID');assert.equal(x.requests.length,2);
});
test('input mismatch consumes START with no dispatch',async t=>{
  const x=await setup(t);assert.equal((await x.run({input:{...input,address:'11111111111111111111111111111113'}})).code,'INPUT_MISMATCH');
  assert.equal(x.requests.length,0);assert.equal((await x.read()).capture_state,'INCOMPLETE');assert.equal((await x.run()).code,'DUPLICATE_ID');
});
test('changed host port refused before registration; original still usable',async t=>{
  const x=await setup(t);assert.equal((await x.run({port:x.config.port===65535?65534:x.config.port+1})).status,'DENIED');assert.equal(x.requests.length,0);assert.equal((await x.run()).status,'UNVERIFIED_RESULT');
});
test('expired stage denied before dispatch',async t=>{
  const x=await setup(t);const start={...x.config.start,issued_at_ms:Date.now()-400,expires_at_ms:Date.now()-1};assert.equal((await x.run({start})).code,'START_EXPIRED');assert.equal(x.requests.length,0);
});
for(const kind of ['REGISTER','RESERVE','HTTP','TERMINAL'])test(`lost ${kind} anchor ACK blocks success and never retries`,async t=>{
  const x=await setup(t);const outcome=await x.run({publishAnchor:(h,k)=>{if(k===kind)return false;x.anchors.push({h,k});return true;}});
  assert.equal(outcome.status,'DENIED');assert.equal(x.requests.length,kind==='REGISTER'||kind==='RESERVE'?0:kind==='HTTP'?1:2);
  if(x.anchors.length)await assert.rejects(x.read());assert.equal((await x.run()).code,'DUPLICATE_ID');
});
for(const [name,respond] of [
  ['wrong genesis',(req,res)=>res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id:1,result:'wrong'}))],
  ['429',(req,res)=>res.writeHead(429,{'content-type':'application/json'}).end('{}')],
  ['redirect',(req,res)=>res.writeHead(302,{location:'https://evil.invalid'}).end()],
  ['overflow',(req,res)=>res.writeHead(200,{'content-type':'application/json'}).end('x'.repeat(8193))],
  ['compressed',(req,res)=>res.writeHead(200,{'content-type':'application/json','content-encoding':'gzip'}).end('{}')],
  ['truncated',(req,res)=>{res.writeHead(200,{'content-type':'application/json','content-length':'100'});res.write('x');res.destroy();}],
])test(`${name}: one request, no successful capture`,async t=>{
  const x=await setup(t,respond);const result=await x.run();assert.equal(result.status,'DENIED');assert.equal(x.requests.length,1);const read=await x.read();assert.equal(read.capture_state,'INCOMPLETE');assert.equal(Object.hasOwn(read,'value'),false);
});
test('stalled response cannot claim result',async t=>{
  const x=await setup(t,(req,res)=>{res.writeHead(200,{'content-type':'application/json'});res.write(' ');},300);
  assert.equal((await x.run()).status,'DENIED');assert.equal(x.requests.length,1);assert.equal((await x.read()).capture_state,'INCOMPLETE');
});
test('missing, foreign, stale or fabricated checkpoint fails closed',async t=>{
  const x=await setup(t);await x.run();const final=x.anchors.at(-1).h;
  await assert.rejects(readStagedCapture(x.config));await assert.rejects(x.read({...final,root:'0'.repeat(64)}));await assert.rejects(x.read(x.anchors[0].h));
  await assert.rejects(x.read({...final,identity:{...final.identity,run_id:'other'}}));
});
test('tampered original response bytes cannot resolve against pin',async t=>{
  const x=await setup(t);await x.run();sql(x.file,db=>db.prepare('UPDATE bodies SET bytes=? WHERE ordinal=4').run(Buffer.from('tampered')));await assert.rejects(x.read());
});
test('database rollback copy cannot satisfy latest held-out head',async t=>{
  const x=await setup(t);let copied=false;const backup=join(x.config.directory,'old.sqlite');
  await x.run({publishAnchor:(h,k)=>{x.anchors.push({h,k});if(k==='RESERVE'&&!copied){copyFileSync(x.file,backup);copied=true;}return true;}});
  copyFileSync(backup,x.file);chmodSync(x.file,0o600);await assert.rejects(x.read());
});
test('unsafe journal permissions fail closed',async t=>{
  const x=await setup(t);chmodSync(x.file,0o644);assert.equal((await x.run()).status,'DENIED');assert.equal(x.requests.length,0);
});
