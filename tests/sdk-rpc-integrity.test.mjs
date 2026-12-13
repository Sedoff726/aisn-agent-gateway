import test from 'node:test';
import assert from 'node:assert/strict';
import {Gateway,DEVNET} from '../packages/sdk/dist/index.js';
import * as f from './fixtures/rpc.mjs';
const request={schema_version:1,network:DEVNET,target:f.key};
const simulation={schema_version:1,network:DEVNET,transaction_base64:f.serialized()};
const raw=(transform)=>p=>new Response(transform(JSON.stringify({jsonrpc:'2.0',id:p.id,result:f.account(f.system)})));
const setup=(routes,options={})=>{const m=f.mock(routes);return {...m,g:new Gateway({fetcher:m.fetcher,retries:0,...options})};};
const assertError=(out,code='RPC_UNAVAILABLE')=>{assert.equal(out.status,'error');assert.equal(out.error.code,code);assert.equal(out.result,null);};
test('N-01 duplicate decoded keys at every level and ambiguous integer lexemes fail closed',async()=>{
 for(const bad of [
  '"lamports":111,"lamports":123',
  String.raw`"lamports":111,"lamp\u006frts":123`,
  '"lamports":123.000000000000001',
  '"lamports":123.0',
  '"lamports":123e0',
  '"lamports":-0',
  '"lamports":-1',
  '"lamports":18446744073709551616',
  '"lamports":"18446744073709551616"',
  '"lamports":"00123"',
  '"lamports":0.00000000000000000001',
  '"lamports":01',
  '"lamports":123,"nested":{"a":1,"a":2}',
  '"lamports":123,"nested":{"__proto__":1,"__proto__":2}',
 ]){
  const {g,calls}=setup({getAccountInfo:raw(s=>s.replace('"lamports":123',bad))});
  assertError(await g.run('inspect',request));assert.equal(calls.length,2,bad);
 }
 for(const transform of [
  s=>s.replace('"id":2','"id":1,"id":2'),
  s=>s.replace('"id":2','"id":2.0'),
  s=>s.replace('"slot":100','"slot":100.000000000000000001'),
  s=>s.replace('"slot":100','"slot":9007199254740993'),
  s=>s.replace('"slot":100','"slot":100,"s\\u006cot":100'),
  s=>s+' {}',
  s=>'\uFEFF'+s,
  s=>s.replace('"jsonrpc":"2.0"','"jsonrpc":"2.0","error":{"code":-1}'),
 ]){
  const {g}=setup({getAccountInfo:raw(transform)});assertError(await g.run('inspect',request));
 }
});
test('N-01 exact u64 values retain all digits across both numeric and string encodings',async()=>{
 for(const val of ['0','123','9007199254740991','9007199254740992','9007199254740993','18446744073709551615']){
  for(const token of [val,JSON.stringify(val)]){
   const {g}=setup({getAccountInfo:raw(s=>s.replace('"lamports":123','"lamports":'+token))});
   const r=await g.run('inspect',request);assert.equal(r.status,'ok');assert.equal(r.result.lamports,val);
  }
 }
 const {g}=setup({getAccountInfo:raw(s=>s.replace('"lamports":123',String.raw`"lamp\u006frts":123,"metadata":{"uiAmount":1.25,"unicode":"\uD83D\uDE00","__proto__":{"prototype":"inert"}}`))});
 assert.equal((await g.run('inspect',request)).result.lamports,'123');
});
test('N-01 transaction balance arrays use exact uint64 arithmetic; fractional fee fails',async()=>{
 const route=bad=>p=>new Response(JSON.stringify({jsonrpc:'2.0',id:p.id,result:f.tx()})
 .replace('"preBalances":[10000,5]','"preBalances":[18446744073709551615,5]')
 .replace('"postBalances":[4000,1005]','"postBalances":[18446744073709551614,1005]')
 .replace('"fee":5000','"fee":'+(bad?'5000.000000000000001':'5000')));
 const tx={...request,target:f.signature};
 const {g}=setup({getTransaction:route(false)});assert.equal((await g.run('inspect',tx)).result.balance_changes[0].delta_lamports,'-1');
 assertError(await setup({getTransaction:route(true)}).g.run('inspect',tx));
});
test('N-01 parser rejects excessive nesting and unpaired escaped surrogates',async()=>{
 for(const metadata of ['['.repeat(70)+'0'+']'.repeat(70),String.raw`"\uD800"`]){
  const {g}=setup({getAccountInfo:raw(s=>s.replace('"lamports":123','"lamports":123,"metadata":'+metadata))});
  assertError(await g.run('inspect',request));
 }
});
test('N-02 late headers from abort-ignoring fetcher cannot become a result or retry',async()=>{
 let release;let lateCancel=false;
 const {g,calls}=setup({getAccountInfo:()=>new Promise(r=>{release=r;})},{timeoutMs:100,retries:2});
 const running=g.run('inspect',request);
 const r=await running;assertError(r,'TIMEOUT');assert.equal(calls.length,2);
 release(new Response(new ReadableStream({cancel(){lateCancel=true;}})));
 await new Promise(r=>setImmediate(r));assert.equal(lateCancel,true);assert.equal(calls.length,2);
});
test('N-02 a stalled body, including a noncooperative cancel, cannot defeat deadline',async()=>{
 let cancelled=false;
 const {g,calls}=setup({getAccountInfo:()=>new Response(new ReadableStream({pull(){return new Promise(()=>{});},cancel(){cancelled=true;return new Promise(()=>{});}}))},{timeoutMs:100,retries:2});
 const r=await g.run('inspect',request);assertError(r,'TIMEOUT');assert.equal(calls.length,2);assert.equal(cancelled,true);
});
test('N-02 HTTP error body cancel is best effort; bounded retry succeeds',async()=>{
 let n=0;
 const {g,calls}=setup({getAccountInfo:()=>++n===1?new Response(new ReadableStream({cancel(){return new Promise(()=>{});}}),{status:429,headers:{'retry-after':'0'}}):f.account(f.system)},{timeoutMs:1000,retries:1});
 assert.equal((await g.run('inspect',request)).status,'ok');assert.equal(calls.length,3);
});
test('N-02 optional program lookup must not hide an expired operation',async()=>{
 const {g,calls}=setup({getAccountInfo:p=>p.params[0]===f.address?f.account(f.prog):new Promise(()=>{})},{timeoutMs:100,retries:1});
 assertError(await g.run('discover',{...request,target:f.address}),'TIMEOUT');assert.equal(calls.length,3);
});
test('N-03 absent, unknown or malformed simulation outcome is provider error, not failed transaction',async()=>{
 for(const v of [{logs:[]},{err:false,logs:[]},{err:7,logs:[]},{err:'FutureUnknown',logs:[]},{err:{},logs:[]},{err:{InstructionError:[0]},logs:[]},{err:{InstructionError:[0,{Custom:-1}]},logs:[]},{err:{InstructionError:[0,'Typo']},logs:[]},{err:{InstructionError:[0,'Custom'],extra:1},logs:[]}]) {
  const {g}=setup({simulateTransaction:{context:{slot:2},value:v}});assertError(await g.run('simulate',simulation));
 }
 const {g}=setup({simulateTransaction:new Response('{"jsonrpc":"2.0","id":2,"result":')});assertError(await g.run('simulate',simulation));
});
test('N-03 valid simulation outcomes retain no-submission semantics',async()=>{
 for(const err of [null,'BlockhashNotFound',{InstructionError:[0,{Custom:42}]},{InstructionError:[1,'InvalidInstructionData']}]){
  const {g,calls}=setup({simulateTransaction:{context:{slot:2},value:{err,logs:[]}}});
  const r=await g.run('simulate',simulation);
  assert.equal(r.result.execution_status,err===null?'success':'failed');
  assert.equal(r.result.transaction_error,err===null?null:'SIMULATION_ERROR');
  assert.equal(r.result.submitted,false);assert.equal(r.result.signature_verified,false);
  assert.deepEqual(calls.map(c=>c.method),['getGenesisHash','simulateTransaction']);
 }
 const tx=f.tx();delete tx.meta.err;
 assertError(await setup({getTransaction:tx}).g.run('inspect',{...request,target:f.signature}));
});
test('N-01/N-03 shared transport and MCP envelope preserve rejection and exact amount',async()=>{
 const {invoke,asMcpResult}=await import('../packages/transport/core.mjs');
 for(const [operation,args,routes] of [
  ['inspect',request,{getAccountInfo:raw(s=>s.replace('"lamports":123','"lamports":111,"lamports":123'))}],
  ['simulate',simulation,{simulateTransaction:{context:{slot:2},value:{logs:[]}}}],
 ]){
  const out=asMcpResult(await invoke(setup(routes).g,operation,args));
  assert.equal(out.isError,true);assertError(out.structuredContent);
  assert.deepEqual(JSON.parse(out.content[0].text),out.structuredContent);
 }
 const out=asMcpResult(await invoke(setup({getAccountInfo:raw(s=>s.replace('"lamports":123','"lamports":18446744073709551615'))}).g,'inspect',request));
 assert.equal(out.isError,false);assert.equal(JSON.parse(out.content[0].text).result.lamports,'18446744073709551615');
});
