import test from 'node:test';
import assert from 'node:assert/strict';
import {Gateway, DEVNET, GENESIS, MAINNET, MAINNET_GENESIS} from '../packages/sdk/dist/index.js';
import * as f from './fixtures/rpc.mjs';

const endpoint='https://mainnet-read.invalid/rpc';
const req=(target=f.address,extra={})=>({schema_version:1,network:MAINNET,target,...extra});
const mk=(routes={},options={})=>{
  const m=f.mock({getGenesisHash:MAINNET_GENESIS,...routes});
  return {...m,g:new Gateway({network:MAINNET,rpcUrl:endpoint,fetcher:m.fetcher,...options})};
};
const methods=m=>m.calls.map(c=>c.method);

test('MN-SDK profile is explicit, offline/Devnet default preserved; untrusted or ambiguous configuration fails closed',async()=>{
  for(const network of [null,'mainnet','mainnet-beta',''])assert.throws(()=>new Gateway({network,rpcUrl:endpoint}));
  assert.throws(()=>new Gateway({network:MAINNET}));
  for(const rpcUrl of ['','https:mainnet-read.invalid','http://mainnet-read.invalid','https://user:pass@mainnet-read.invalid','https://mainnet-read.invalid/#',' HTTPS://mainnet-read.invalid'])assert.throws(()=>new Gateway({network:MAINNET,rpcUrl}));
  assert.throws(()=>new Gateway({network:MAINNET,rpcUrl:endpoint,programId:f.key}));
  assert.throws(()=>new Gateway({network:MAINNET,rpcUrl:endpoint,retries:1}));
  assert.throws(()=>new Gateway({network:MAINNET,rpcUrl:endpoint,maxCalls:5}));
  const defaultRoute=f.mock();const legacy=new Gateway({fetcher:defaultRoute.fetcher});
  assert.equal((await legacy.run('inspect',req())).error.code,'NETWORK_FORBIDDEN');assert.equal(defaultRoute.calls.length,0);
  assert.equal((await legacy.run('protocol_info',{network:DEVNET,schema_version:1})).result.mainnet_execution,false);
});

test('MN-SDK no alternate operation, target/network override, wrong request or ambiguous network can dispatch',async()=>{
  const {g,calls}=mk();
  for(const op of ['simulate','build_self_test','verify_self_test','protocol_info','prepare_feedback','sendTransaction','requestAirdrop','unknown']){
    const r=await g.run(op,req());assert.equal(r.error.code,'NETWORK_FORBIDDEN');assert.deepEqual(r.evidence.rpc_methods,[]);
  }
  for(const body of [req(f.key,{network:DEVNET}),req(f.key,{network:'mainnet-beta'}),{target:f.key,schema_version:1},
    Object.assign(Object.create({network:MAINNET}),{schema_version:1,target:f.key}),req(f.key,{rpcUrl:endpoint}),req(f.key,{commitment:'processed'}),req('bad')]){
    assert.equal((await g.run('inspect',body)).status,'error');
  }
  assert.equal((await g.run('discover',req(f.signature))).error.code,'INVALID_INPUT');
  assert.equal(calls.length,0);
});

test('MN-SDK full genesis is session-bound and checked before any account/history read, with no cross-network retry',async()=>{
  let turn=0;const m=mk({getGenesisHash:()=>turn++===0?MAINNET_GENESIS:GENESIS,getAccountInfo:f.account(f.system)});
  assert.equal((await m.g.run('inspect',req())).status,'ok');
  const next=await m.g.run('inspect',req(f.signature));assert.equal(next.error.code,'NETWORK_MISMATCH');
  assert.deepEqual(next.evidence,{commitment:null,slots:[],rpc_methods:['getGenesisHash']});
  assert.deepEqual(methods(m),['getGenesisHash','getAccountInfo','getGenesisHash']);
  assert.ok(m.calls.every(c=>c.url===endpoint&&c.redirect==='error'));
  for(const wrong of [MAINNET_GENESIS.slice(0,32),null,'unknown',{}]){
    const x=mk({getGenesisHash:wrong});const r=await x.g.run('discover',req());assert.equal(r.error.code,'RPC_UNAVAILABLE');
    assert.equal(r.error.message,'Malformed or unsafe RPC response.');
    assert.deepEqual(methods(x),['getGenesisHash']);
  }
});

test('MN-SDK one account/projection engine: SOL, SPL mint/u64, SPL account, unsupported data',async()=>{
  for(const v of [f.system,f.token('mint',f.mint),f.token('account',f.tokenAccount),{...f.system,owner:f.key}]){
    const parsed=!Array.isArray(v.data);
    const m=mk({getAccountInfo:p=>parsed&&p.params[1].dataSlice?
      f.account({...v,space:v.data.space,data:f.binary(new Uint8Array(36))}):f.account(v)});
    const d=f.mock({getAccountInfo:f.account(v)});
    const main=await m.g.run('inspect',req());const dev=await new Gateway({fetcher:d.fetcher}).run('inspect',req(f.address,{network:DEVNET}));
    assert.equal(main.network,MAINNET);assert.equal(dev.network,DEVNET);assert.notEqual(main.status,'error');
    for(const k of ['result','status','warnings','error'])assert.deepEqual(main[k],dev[k]);
    for(const k of ['slots','commitment'])assert.deepEqual(main.evidence[k],dev.evidence[k]);
    if(main.result.type==='mint')assert.equal(main.result.supply,'18446744073709551615');
    assert.deepEqual(methods(m),parsed?['getGenesisHash','getAccountInfo','getAccountInfo']:['getGenesisHash','getAccountInfo']);
    assert.deepEqual(m.calls[1].params[1].dataSlice,{offset:0,length:36});
    assert.equal(m.calls[1].params[1].commitment,'confirmed');
  }
});

test('MN-SDK discover uses bounded ProgramData projection, preserves mixed-slot evidence, rejects non-programs',async()=>{
  const m=mk({getAccountInfo:p=>p.params[0]===f.address?f.account(f.prog):f.account(f.programdata(1),101)});
  const r=await m.g.run('discover',req());assert.equal(r.status,'partial');assert.equal(r.result.type,'program');assert.equal(r.result.upgrade_authority,f.key2);assert.deepEqual(r.evidence.slots,[100,101]);assert.ok(r.warnings.includes('NON_ATOMIC_SLOTS'));
  assert.deepEqual(methods(m),['getGenesisHash','getAccountInfo','getAccountInfo']);assert.equal(m.calls[2].params[1].dataSlice.length,45);
  const x=await mk({getAccountInfo:f.account(f.system)}).g.run('discover',req());assert.equal(x.error.code,'UNSUPPORTED_PROGRAM');assert.equal(x.result,null);
});

test('MN-SDK historical transaction read is not execution: legacy/v0, unavailable history, unsupported version',async()=>{
  for(const version of ['legacy',0,1]){
    const m=mk({getTransaction:{...f.tx(version),blockTime:1700000000}});const r=await m.g.run('inspect',req(f.signature));
    if(version===1)assert.equal(r.error.code,'UNSUPPORTED_TX_VERSION');
    else{assert.equal(r.result.type,'transaction');assert.equal(r.result.fee_lamports,'5000');assert.equal(r.result.version,version);assert.equal(r.result.block_time,1700000000);}
    assert.deepEqual(methods(m),['getGenesisHash','getTransaction']);assert.equal(m.calls[1].params[1].maxSupportedTransactionVersion,0);
  }
  const m=mk({getTransaction:null});const r=await m.g.run('inspect',req(f.signature));assert.equal(r.error.code,'NOT_FOUND');assert.match(r.error.message,/non-execution is not established/);
});

test('MN-SDK failure budgets: rate limits, 5xx, denied, malformed, oversized, timeout, dispatch caps; no replay',async()=>{
  for(const [code,handler] of [
    ['RPC_RATE_LIMIT',new Response('',{status:429})],['RPC_UNAVAILABLE',new Response('',{status:503})],
    ['RPC_UNAVAILABLE',new Response('',{status:403})],['RPC_UNAVAILABLE',new Response('{')],
    ['RESPONSE_LIMIT',new Response('x'.repeat(2*1024*1024+1))],
    ['NOT_FOUND',f.account(null)]
  ]){
    const m=mk({getAccountInfo:handler});const r=await m.g.run('inspect',req());assert.equal(r.error.code,code);assert.equal(r.result,null);
    assert.deepEqual(methods(m),['getGenesisHash','getAccountInfo']);
  }
  const b=mk({getAccountInfo:f.account(f.system)},{maxCalls:1});const r=await b.g.run('inspect',req());assert.equal(r.error.code,'RPC_UNAVAILABLE');assert.deepEqual(methods(b),['getGenesisHash']);
  const t=mk({getGenesisHash:()=>new Promise(()=>{})},{timeoutMs:10});assert.equal((await t.g.run('inspect',req())).error.code,'TIMEOUT');assert.deepEqual(methods(t),['getGenesisHash']);
});

test('MN-SDK selective account data: large binary or oversized token never triggers full fetch; malformed slices do not fabricate size',async()=>{
  for(const [owner,expected] of [[f.key,'unknown_account'],[f.TOKEN22,'unsupported_token_structure']]){
    const x=mk({getAccountInfo:f.account({...f.system,owner,space:20*1024*1024,data:f.binary(new Uint8Array(36))})});
    const r=await x.g.run('inspect',req());assert.equal(r.status,'partial');assert.equal(r.result.type,expected);
    assert.equal(r.result.data_length,20*1024*1024);assert.deepEqual(methods(x),['getGenesisHash','getAccountInfo']);
    assert.deepEqual(x.calls[1].params[1].dataSlice,{offset:0,length:36});
  }
  for(const value of [{...f.system,space:1024},{...f.system,space:undefined}]){
    const x=mk({getAccountInfo:f.account(value)});assert.equal((await x.g.run('inspect',req())).error.code,'RPC_UNAVAILABLE');
  }
  const header={...f.system,owner:f.TOKEN,space:82,data:f.binary(new Uint8Array(36))};
  const x=mk({getAccountInfo:p=>p.params[1].dataSlice?f.account(header):f.account(f.system,101)});
  const r=await x.g.run('inspect',req());assert.equal(r.error.code,'RPC_UNAVAILABLE');assert.equal(r.result,null);
});

test('MN-SDK history timestamp is nullable, not inferred; malformed provider timestamp is not presented as evidence',async()=>{
  for(const value of [undefined,null,12345,'oops']){
    const x=mk({getTransaction:{...f.tx(),blockTime:value}});const r=await x.g.run('inspect',req(f.signature));
    if(value==='oops')assert.equal(r.error.code,'RPC_UNAVAILABLE');
    else assert.equal(r.result.block_time,value??null);
  }
});
