import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,copyFileSync,rmSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Gateway,MAINNET,MAINNET_GENESIS,encode58,decode58} from '../packages/sdk/dist/index.js';
import {isMainnetLocalDomainResponse as accepts} from '../packages/transport/mainnet-local-contract.mjs';
import {mock} from './fixtures/rpc.mjs';

const endpoint='https://owner-fixture.invalid/r1-history', address=encode58(new Uint8Array(32).fill(255));
const bytes=(s)=>Buffer.byteLength(JSON.stringify(s)), cap=Number.MAX_SAFE_INTEGER;
const signature=i=>{const a=new Uint8Array(64).fill(255);a[63]=i;return encode58(a);};
const query=(extra={})=>({schema_version:1,network:MAINNET,address,...extra});
const rows=Array.from({length:53},(_,i)=>({signature:signature(i),slot:cap,blockTime:-cap,confirmationStatus:'confirmed',err:'FutureVariant'}));
const methods=['getGenesisHash','getSignaturesForAddress'];
const errorRow={signature:signature(0),slot:cap,block_time:-cap,confirmation_status:'confirmed',
  execution_status:'unknown',transaction_error:'UNRECOGNIZED_ERROR'};
function fixture(page,options={}){
  const m=mock({getGenesisHash:MAINNET_GENESIS,getSignaturesForAddress:page});
  const g=new Gateway({network:MAINNET,mainnetLocal:true,rpcUrl:endpoint,fetcher:m.fetcher,...options});
  return {calls:m.calls,run:async q=>{const body=await g.run('history',q);assert.ok(accepts('history',q,body));return body;}};
}
test('MN02-R1 history: maximal normalized page fits its operation budget; 1, default 10 and 50 retain every row',async()=>{
  for(const n of [1,10,50]){
    const q=query(n===10?{}:{limit:n}), page=rows.slice(0,n), f=fixture(page), body=await f.run(q);
    assert.equal(body.status,'partial');assert.deepEqual(body.warnings,['HISTORY_UNRECOGNIZED_ERROR']);
    assert.equal(body.result.limit,n);
    assert.deepEqual(body.result.entries,page.map(r=>({...errorRow,signature:r.signature})));
    for(const entry of body.result.entries){assert.equal(entry.signature.length,88);assert.equal(decode58(entry.signature).length,64);}
    assert.equal(body.result.next_before,page.at(-1).signature); assert.deepEqual(f.calls.map(x=>x.method),methods);
    if(n===50){
      // Max field widths simultaneously: 44-byte address, 88-byte signatures/tail cursor,
      // 16-digit slots, signed 17-byte time, longest enums + the only history warning.
      // Permit 16-digit elapsed even though the operation normally completes in <=30s.
      assert.equal(address.length,44);assert.ok(bytes(body)>8192);
      const envelopeUpperBound=bytes({...body,usage:{...body.usage,elapsed_ms:cap}});
      assert.ok(envelopeUpperBound<=16384, 'bound: '+envelopeUpperBound);
    }
  }
});
test('MN02-R1 history: exclusive before/until, stable repeated page, short and empty terminal observations',async()=>{
  const bounded=rows.slice(0,53), f=fixture(p=>{
    const {before,until,limit}=p.params[1], start=before?bounded.findIndex(x=>x.signature===before)+1:0;
    const end=until?bounded.findIndex(x=>x.signature===until):bounded.length;
    return bounded.slice(start,end).slice(0,limit);
  });
  const first=query({limit:50,before:rows[0].signature,until:rows[52].signature}), a=await f.run(first), again=await f.run(first);
  assert.deepEqual(again.result,a.result); assert.equal(a.result.next_before,rows[50].signature);
  const second=await f.run({...first,before:a.result.next_before});
  assert.equal(second.result.next_before,null);
  assert.deepEqual([...a.result.entries,...second.result.entries].map(x=>x.signature),rows.slice(1,52).map(x=>x.signature));
  {
    const last=await f.run({...first,before:rows[51].signature});assert.deepEqual(last.result.entries,[]);assert.equal(last.result.next_before,null);
  }
  assert.deepEqual(f.calls.filter(c=>c.method===methods[1]).map(c=>c.params[1]),[first,first,{...first,before:rows[50].signature},{...first,before:rows[51].signature}].map(q=>({commitment:'confirmed',limit:q.limit,before:q.before,until:q.until})));
  assert.deepEqual(f.calls.map(x=>x.method),Array.from({length:4},()=>methods).flat());
});
test('MN02-R1 history: hard trusted budget inclusive, one byte over rejects whole page without cursor or replay',async t=>{
  t.mock.method(performance,'now',()=>100);
  const q=query({limit:50}), page=rows.slice(0,50), expected=await fixture(page).run(q), N=bytes(expected);
  assert.ok(N>8192&&N<16384);
  const equal=fixture(page,{maxResponseBytes:N});assert.deepEqual(await equal.run(q),expected);
  for(const limit of [8192,N-1]){
    const tooSmall=fixture(page,{maxResponseBytes:limit}), e=await tooSmall.run(q);
    assert.equal(e.error.code,'RESPONSE_LIMIT');assert.equal(e.result,null);assert.deepEqual(tooSmall.calls.map(x=>x.method),methods);
  }
  const interrupted=fixture(()=>new Response('',{status:503})), stop=await interrupted.run(q);
  assert.equal(stop.error.code,'RPC_UNAVAILABLE');assert.equal(stop.result,null);assert.deepEqual(interrupted.calls.map(x=>x.method),methods);
});
test('MN02-R1 history: native Full CLI and sterile standalone Lite return same complete 50-row page, two calls each',()=>{
  const dir=mkdtempSync(join(tmpdir(),'aisn-history-')),lite=join(dir,'lite.mjs'), log=join(dir,'trace'), preload=join(dir,'fixture.mjs');
  const root=fileURLToPath(new URL('../',import.meta.url)), q=query({limit:50});
  try {
    copyFileSync(join(root,'clients/aisn-mainnet-local.mjs'),lite);writeFileSync(log,'');
    writeFileSync(preload,`import {appendFileSync} from 'node:fs'; globalThis.fetch=async (url,init)=>{
      if(url!==${JSON.stringify(endpoint)}||init.redirect!=='error')throw Error('wrong transport');
      const p=JSON.parse(init.body);appendFileSync(${JSON.stringify(log)},p.method+'\\n');
      let result;if(p.method==='getGenesisHash')result=${JSON.stringify(MAINNET_GENESIS)};
      else if(p.method==='getSignaturesForAddress'&&p.params[1].limit===50)result=${JSON.stringify(rows.slice(0,50))};
      else throw Error('unexpected RPC');return Response.json({jsonrpc:'2.0',id:p.id,result})}`);
    const opts={cwd:dir,env:{PATH:process.env.PATH,AISN_MAINNET_RPC_URL:endpoint},encoding:'utf8',timeout:8000};
    const full=spawnSync(process.execPath,['--import',preload,join(root,'aisn'),'mainnet-local','history','--stdin'],{...opts,input:JSON.stringify(q)});
    assert.equal(full.status,0,full.stderr);const a=JSON.parse(full.stdout);assert.equal(a.result.entries.length,50);
    const input=[{id:1,method:'initialize',params:{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'history-boundary',version:'1'}}},{method:'notifications/initialized'},{id:2,method:'tools/call',params:{name:'history',arguments:q}}].map(x=>JSON.stringify({jsonrpc:'2.0',...x})).join('\n')+'\n';
    const portable=spawnSync(process.execPath,['--import',preload,lite,'--network','solana-mainnet'],{...opts,input});
    assert.equal(portable.status,0,portable.stderr);const reply=portable.stdout.trim().split('\n').map(JSON.parse).find(x=>x.id===2).result;
    assert.equal(reply.isError,false);const b=reply.structuredContent;assert.deepEqual(JSON.parse(reply.content[0].text),b);
    const stable=b=>({...b,usage:{...b.usage,elapsed_ms:0}});assert.deepEqual(stable(a),stable(b));assert.equal(a.result.next_before,rows[49].signature);
    assert.deepEqual(readFileSync(log,'utf8').trim().split('\n'),[...methods,...methods]);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
