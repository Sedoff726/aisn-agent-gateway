import test from 'node:test';
import assert from 'node:assert/strict';
import {Gateway, MAINNET, MAINNET_GENESIS, preflightMainnetRead, mainnetPreflightErrorEnvelope} from '../packages/sdk/dist/index.js';
import {isMainnetReadRequest} from '../packages/transport/mainnet-read-contract.mjs';
import * as f from './fixtures/rpc.mjs';

const request=(target=f.key,opts={})=>({network:MAINNET,schema_version:1,target,...opts});
const fixture=()=>{const m=f.mock({getGenesisHash:MAINNET_GENESIS,getAccountInfo:f.account(f.system),getTransaction:f.tx()});
 return {calls:m.calls,g:new Gateway({network:MAINNET,rpcUrl:'https://synthetic.invalid',fetcher:m.fetcher})};};

test('MN-R02 pure preflight keeps an immutable own-data snapshot before the quota boundary',async()=>{
 const raw=request(),pre=preflightMainnetRead('inspect',raw);
 assert.equal(pre.ok,true);assert(Object.isFrozen(pre)&&Object.isFrozen(pre.request)&&Object.isFrozen(pre.target));
 assert.notEqual(raw,pre.request);assert.equal(Object.getPrototypeOf(pre.request),null);
 assert.deepEqual({...pre.request},raw);assert.deepEqual(pre.target,{kind:'address',value:f.key});
 raw.network='solana-devnet';raw.target=f.signature;
 const {g,calls}=fixture();assert.equal((await g.run('inspect',pre.request)).result.type,'system_account');
 assert.deepEqual(calls.map(x=>x.method),['getGenesisHash','getAccountInfo']);assert.equal(calls[1].params[0],f.key);
});

test('MN-R02 classifiers, preflight envelope and SDK agree on malformed JSON-domain requests without RPC',async()=>{
 const {g,calls}=fixture();let reads=0;
 const accessor={...request(),get target(){reads++;throw Error('must not inspect getter')}};
 const coercible={toString(){reads++;throw Error('must not coerce')}};
 const inputCases=[
  ['inspect',null],['inspect',[]],['inspect',false],['inspect',Object.create(request())],
  ['inspect',{network:MAINNET,target:f.key}],['inspect',{schema_version:1,network:MAINNET}],
  ['inspect',request(f.key,{schema_version:'1'})],['inspect',request(f.key,{schema_version:2})],
  ['inspect',request(f.key,{network:'solana-devnet'}),'NETWORK_FORBIDDEN'],['discover',{target:f.key},'NETWORK_FORBIDDEN'],
  ['inspect',request(f.key,{url:'synthetic'})],['inspect',request(f.key,{target_type:42})],
  ['inspect',request(f.key,{target_type:coercible})],['inspect',request(f.key,{target_type:undefined})],
  ['inspect',request(f.key,{detail:undefined})],['inspect',request(f.key,{detail:'full'})],['inspect',request(f.key,{detail:null})],
  ['inspect',request('1'.repeat(44))],['inspect',request('1'.repeat(63))],['inspect',request('1'.repeat(89))],
  ['inspect',request('')],['inspect',request('0'.repeat(32))],['inspect',request(f.key,{target_type:'signature'})],
  ['inspect',request(f.signature,{target_type:'address'})],['discover',request(f.signature)],
  ['discover',request(f.key,{target_type:'address'})],['discover',request(f.key,{detail:'compact'})],
  ['inspect',request(f.key,{[Symbol('extra')]:1})],
  ['inspect',Object.defineProperty(request(),'target',{enumerable:false})],['inspect',accessor],
  ['inspect',JSON.parse('{"network":"solana-mainnet","schema_version":1,"__proto__":{},"target":"'+f.key+'"}')],
  ['inspect',{...request(),target:coercible}],
 ];
 for(const [op,raw,code='INVALID_INPUT'] of inputCases){
  const before=preflightMainnetRead(op,raw);
  assert.equal(before.ok,false);assert.equal(before.code,code);assert.equal(isMainnetReadRequest(op,raw),false);
  const witness=mainnetPreflightErrorEnvelope(op,before), actual=await g.run(op,raw);
  assert.equal(witness.usage.elapsed_ms,0);assert(witness.error.message.length<=96);
  assert.deepEqual({...actual,usage:{...actual.usage,elapsed_ms:0}},witness);
  assert.equal(witness.status,'error');assert.equal(witness.usage.rpc_calls,0);
  assert.deepEqual(witness.evidence,{commitment:null,rpc_methods:[],slots:[]});
 }
 assert.equal(calls.length,0);assert.equal(reads,0);
});

test('MN-R02 decoded byte width determines operation/target compatibility rather than text length',()=>{
 for(const [op,val,opts,kind] of [
  ['inspect','1'.repeat(32),{},'address'],['inspect','1'.repeat(64),{},'signature'],
  ['inspect',f.key,{target_type:'address',detail:'compact'},'address'],
  ['inspect',f.signature,{target_type:'signature'},'signature'],['inspect',f.signature,{target_type:'auto'},'signature'],
  ['discover',f.key,{},'address']
 ]){
  const doc=Object.assign(Object.create(null),request(val,opts)),entry=preflightMainnetRead(op,doc);
  assert.equal(entry.ok,true);assert.deepEqual(entry.target,{kind,value:val});assert(isMainnetReadRequest(op,doc));
 }
 for(const op of [false,null,{},'simulate','protocol_info','constructor','sendTransaction']){
  assert.equal(isMainnetReadRequest(op,request()),false);assert.equal(preflightMainnetRead(op,request()).code,'NETWORK_FORBIDDEN');
 }
});
