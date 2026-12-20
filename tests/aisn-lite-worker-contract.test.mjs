import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Readable, Writable } from 'node:stream';
import { run } from '../clients/aisn-lite.mjs';

// This file is run in its own Node test process. Reject accidental real fetches.
globalThis.fetch = async () => { throw Error('UNEXPECTED_REAL_FETCH'); };
const { createRemoteHandler } = await import('../packages/remote/worker.mjs');
const f = await import('./fixtures/rpc.mjs');
const host = 'aisn-remote-gateway.infactosnews.workers.dev';
const env = { AISN_REMOTE_HOST: host, AISN_REMOTE_RPC_ENABLED: 'true',
  AISN_REMOTE_RPC_URL: 'https://devnet.helius-rpc.com/?api-key=fixture-canary' };
const base = { schema_version: 1, network: 'solana-devnet' };
const frame = (id, method, params) => ({jsonrpc:'2.0', ...(id === undefined ? {} : {id}), method, ...(params === undefined ? {} : {params})});

async function invoke(name, args, allow = true) {
  const mock = f.mock({ getAccountInfo:p=>f.account(p.params[0]===f.address?f.system:p.params[0]===f.key2?f.prog:f.programdata()) });
  const reserves=[], outbound=[], bodies=[];
  const handler = createRemoteHandler({rpcFetch:mock.fetcher, reserve:async n=>{reserves.push(n);return allow;}});
  const input = Readable.from([Buffer.from([
    frame(1,'initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'next-fixture',version:'1'}}),
    frame(undefined,'notifications/initialized'),
    frame(2,'tools/call',{name,arguments:args}),
  ].map(x=>JSON.stringify(x)).join('\n')+'\n')]);
  const chunks=[];
  const output = new Writable({write(chunk,_encoding,done){chunks.push(Buffer.from(chunk));done();}});
  await run({input,output,request:async(url,init)=>{
    outbound.push({url,method:init.method,redirect:init.redirect});
    assert.equal(url,'https://'+host+'/v1/tools/'+name);
    assert.deepEqual(JSON.parse(init.body),args);
    const r=await handler(new Request(url,init),env);
    bodies.push({status:r.status,body:await r.clone().json()});
    return r;
  }});
  const rows=Buffer.concat(chunks).toString().trim().split('\n').map(JSON.parse);
  assert.deepEqual(rows.map(x=>x.id),[1,2]);
  assert.equal(outbound.length,1);
  assert.deepEqual(outbound[0],{url:'https://'+host+'/v1/tools/'+name,method:'POST',redirect:'error'});
  const result=rows[1].result;
  assert.ok(result);
  assert.deepEqual(result.structuredContent,bodies[0].body);
  assert.deepEqual(JSON.parse(result.content[0].text),bodies[0].body);
  assert.doesNotMatch(JSON.stringify(rows),/fixture-canary/);
  return {result,body:bodies[0],methods:mock.calls.map(x=>x.method),reserves};
}
test('Lite -> current Next Worker handler -> synthetic inspect RPC', async()=>{
  const x=await invoke('inspect',{...base,target:f.address,target_type:'address',detail:'compact'});
  assert.equal(x.body.status,200);assert.equal(x.result.isError,false);
  assert.equal(x.body.body.status,'ok');assert.equal(x.body.body.usage.rpc_calls,2);
  assert.deepEqual(x.methods,['getGenesisHash','getAccountInfo']);assert.deepEqual(x.reserves,[4]);
});
test('Lite preserves current Next Worker partial discover and evidence',async()=>{
  const x=await invoke('discover',{...base,target:f.key2});
  assert.equal(x.body.status,200);assert.equal(x.result.isError,false);
  assert.equal(x.body.body.status,'partial');assert.equal(x.body.body.usage.rpc_calls,3);
  assert.deepEqual(x.methods,['getGenesisHash','getAccountInfo','getAccountInfo']);assert.deepEqual(x.reserves,[4]);
});
test('Lite preserves current Next Worker quota denial without RPC',async()=>{
  const x=await invoke('inspect',{...base,target:f.address},false);
  assert.equal(x.body.status,429);assert.equal(x.result.isError,true);
  assert.equal(x.body.body.error.code,'QUOTA_EXHAUSTED');
  assert.deepEqual(x.methods,[]);assert.deepEqual(x.reserves,[4]);
});
