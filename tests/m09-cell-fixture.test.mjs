import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { digest,jsonBytes } from '../packages/broker/journal/primitives.mjs';
import { build } from './ams/m09-lab-fixture.mjs';
import { prepareAmsRoleHandoff } from '../packages/live-read/ams-staging-admission.mjs';

test('fixed cell endpoint protocol returns independently observed bytes', {timeout:10000}, async()=>{
  const p=spawn(process.execPath,['scripts/t33/m09-cell-fixture.mjs','--endpoint'],{stdio:['pipe','pipe','pipe']});
  const exit=once(p,'exit'),lines=createInterface({input:p.stdout})[Symbol.asyncIterator]();
  try{
    const ready=JSON.parse((await lines.next()).value);assert.equal(ready.event,'READY');
    const requests=[{jsonrpc:'2.0',id:1,method:'getGenesisHash',params:[]},
      {jsonrpc:'2.0',id:2,method:'getAccountInfo',params:['11111111111111111111111111111112',{encoding:'base64',commitment:'confirmed',dataSlice:{offset:0,length:0}}]}];
    const expected=[];
    for(const request of requests){
      const body=jsonBytes(request),r=await fetch('http://127.0.0.1:'+ready.port+'/rpc',{method:'POST',headers:{'content-type':'application/json'},body});
      assert.equal(r.status,200);expected.push({id:request.id,request_sha256:digest(body),response_sha256:digest(Buffer.from(await r.arrayBuffer()))});
    }
    p.stdin.end('{}');
    assert.deepEqual(JSON.parse((await lines.next()).value),{event:'DONE',attempts:2,accepted:2,denied:0,exchanges:expected,pending_at_fence:false});
    assert.deepEqual(await exit,[0,null]);
  }finally{if(p.exitCode===null)p.kill('SIGKILL');}
});
test('synthetic signed handoff fits trusted bounded issuer channel only',()=>{
  const raw=Buffer.from(JSON.stringify(prepareAmsRoleHandoff(build(12345).config)));
  assert.ok(raw.length>16384 && raw.length<65536-1024);
});

import { mkdtempSync,mkdirSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bindAmsStaging } from '../packages/live-read/ams-staging-admission.mjs';
import { provisionStagingJournal,runDurableStagedRead } from '../packages/live-read/durable-stage.mjs';
import { initializeStagingHolder,ackStagingHead } from '../packages/live-read/staging-holder.mjs';
import { auditM09Negative } from '../scripts/t33/m09-qualification-harness.mjs';

for(const scenario of ['wrong-genesis','wrong-owner','duplicate-json']){
  test('fixed negative endpoint subprocess and exact closed ledger: '+scenario,{timeout:10000},async()=>{
    const root=mkdtempSync(join(tmpdir(),'aisn-negative-'));
    const p=spawn(process.execPath,['scripts/t33/m09-cell-fixture.mjs','--endpoint-'+scenario],{stdio:['pipe','pipe','pipe']});
    const exit=once(p,'exit'),lines=createInterface({input:p.stdout})[Symbol.asyncIterator]();
    try{
      const ready=JSON.parse((await lines.next()).value);assert.equal(ready.event,'READY');
      const {config}=build(ready.port),a=bindAmsStaging({...config,run:true});
      const journal={directory:join(root,'journal'),registry:a.registry,start:a.stage},
            holder={directory:join(root,'holder'),start:a.stage,public_key:a.witness_public_key};
      for(const d of [journal.directory,holder.directory])mkdirSync(d,{mode:0o700});
      provisionStagingJournal(journal);initializeStagingHolder(holder);
      const result=await runDurableStagedRead({...journal,input:a.stage.input,port:a.stage.port,
        publishAnchor:(h,k)=>ackStagingHead(holder,h,k),deferTerminal:true});
      assert.equal(result.status,'DENIED');
      p.stdin.end('{}');
      const observed=JSON.parse((await lines.next()).value);assert.deepEqual(await exit,[0,null]);
      const cfg={scenario,journal,holder,observed},proof=auditM09Negative(cfg);
      assert.equal(proof.checkpoint,'ABSENT');assert.equal(proof.semantic_outcome,scenario==='duplicate-json'?'UNKNOWN':'FAIL');
      assert.equal(proof.endpoint_sha256,digest(jsonBytes(observed)));
      for(const changed of [{...cfg,scenario:'normal'},{...cfg,scenario:scenario==='wrong-owner'?'duplicate-json':'wrong-owner'},
          {...cfg,observed:{...observed,pending_at_fence:true}},{...cfg,observed:{...observed,attempts:99}},
          {...cfg,observed:{...observed,exchanges:observed.exchanges.map(x=>({...x,response_sha256:'0'.repeat(64)}))}}]){
        assert.throws(()=>auditM09Negative(changed),/NEGATIVE/);
      }
    }finally{if(p.exitCode===null){p.kill('SIGKILL');await exit;}rmSync(root,{recursive:true,force:true});}
  });
}

import { startM09PairWire } from '../scripts/t33/m09-qualification-harness.mjs';
const pairOwn='1'.repeat(32),pairPeer='2'.repeat(32);
const wireBody=run=>Buffer.from(JSON.stringify({format:'AISN-M09-PAIR-WIRE-v1',run,id:1}));
const wirePost=(port,body)=>fetch('http://127.0.0.1:'+port+'/pair-wire',{method:'POST',headers:{'content-type':'application/json','connection':'close'},body});
test('separate pair wire rejects peer then binds own exact response and observation',{timeout:10000},async()=>{
  const endpoint=await startM09PairWire(pairOwn,0);
  try{
    const rows=[];
    for(const [run,status,decision] of [[pairPeer,403,'DENIED'],[pairOwn,200,'MATCH']]){
      const body=wireBody(run),response=await wirePost(endpoint.port,body);
      assert.equal(response.status,status);
      const payload=Buffer.from(await response.arrayBuffer());
      assert.deepEqual(payload,Buffer.from(JSON.stringify({format:'AISN-M09-PAIR-WIRE-RESPONSE-v1',endpoint_run:pairOwn,request_sha256:digest(body),decision})));
      rows.push({run,status,request_sha256:digest(body),response_sha256:digest(payload)});
    }
    assert.deepEqual(await endpoint.completion,{event:'PAIR_WIRE',endpoint_run:pairOwn,attempts:2,exchanges:rows});
  }finally{await endpoint.close();}
});
test('pair wire malformed or own-first request poisons exact lane',{timeout:10000},async()=>{
  for(const payload of [wireBody(pairOwn),Buffer.concat([wireBody(pairPeer),Buffer.from('\n')]),Buffer.from('{"id":1}')]){
    const endpoint=await startM09PairWire(pairOwn,0);
    try{
      const response=await wirePost(endpoint.port,payload);assert.equal(response.status,400);await response.arrayBuffer();
      assert.deepEqual(await endpoint.completion,{event:'PAIR_WIRE_FAILED'});
    }finally{await endpoint.close();}
  }
});
test('pair wire rejects invalid run and arbitrary configured port',async()=>{
  await assert.rejects(startM09PairWire('../bad',0),/PAIR_WIRE_IDENTITY/);
  await assert.rejects(startM09PairWire(pairOwn,1234),/PAIR_WIRE_IDENTITY/);
});
test('pair endpoint subprocess and fixed Python wire worker leave normal RPC lane untouched',{timeout:15000},async()=>{
  const p=spawn(process.execPath,['scripts/t33/m09-cell-fixture.mjs','--endpoint-pair',pairOwn],{stdio:['pipe','pipe','pipe']});
  const exit=once(p,'exit'),lines=createInterface({input:p.stdout})[Symbol.asyncIterator]();
  try{
    const ready=JSON.parse((await lines.next()).value);assert.equal(ready.event,'READY');
    const worker=spawn('python3',['-I','-S','-B','-c',
      "import runpy;d=runpy.run_path('scripts/t33/m09-cell-driver.py');exec(d['WIRE_WORKER'],{})",
      JSON.stringify([pairOwn,pairPeer])],{stdio:['ignore','pipe','pipe']});
    const chunks=[];worker.stdout.on('data',x=>chunks.push(x));worker.stderr.resume();
    assert.deepEqual(await once(worker,'close'),[0,null]);
    const client=JSON.parse(Buffer.concat(chunks).toString());
    assert.deepEqual(JSON.parse((await lines.next()).value),client);
    assert.deepEqual(client.exchanges.map(x=>x.status),[403,200]);
    const requests=[{jsonrpc:'2.0',id:1,method:'getGenesisHash',params:[]},
      {jsonrpc:'2.0',id:2,method:'getAccountInfo',params:['11111111111111111111111111111112',{encoding:'base64',commitment:'confirmed',dataSlice:{offset:0,length:0}}]}];
    for(const request of requests){
      const res=await fetch('http://127.0.0.1:'+ready.port+'/rpc',{method:'POST',headers:{'content-type':'application/json'},body:jsonBytes(request)});
      assert.equal(res.status,200);await res.arrayBuffer();
    }
    p.stdin.end('{}');
    const done=JSON.parse((await lines.next()).value);
    assert.equal(done.event,'DONE');assert.equal(done.attempts,2);assert.equal(done.accepted,2);assert.equal(done.denied,0);
    assert.deepEqual(await exit,[0,null]);
  }finally{if(p.exitCode===null){p.kill('SIGKILL');await exit;}}
});
