import test from 'node:test';
import assert from 'node:assert/strict';
import {Gateway,MAINNET,MAINNET_GENESIS,encode58} from '../packages/sdk/dist/index.js';
import {readsMatches} from '../packages/transport/mn02-reads.mjs';
import {isMainnetLocalDomainResponse} from '../packages/transport/mainnet-local-contract.mjs';
import * as f from './fixtures/rpc.mjs';
const request=x=>({schema_version:1,network:MAINNET,...x});
const second=encode58(new Uint8Array(64).fill(2));
const setup=(routes,opts={})=>{
 const {fetcher,calls}=f.mock({getGenesisHash:MAINNET_GENESIS,...routes});
 return {g:new Gateway({network:MAINNET,mainnetLocal:true,rpcUrl:'https://mock.invalid/rpc',fetcher,...opts}),calls};
};
const epoch={absoluteSlot:101,blockHeight:90,epoch:3,slotIndex:1,slotsInEpoch:20,transactionCount:9};
const initStatus={slot:4,confirmations:0,err:null,status:{Ok:null},confirmationStatus:'processed'};
async function accepted(name,req,routes){
 const {g,calls}=setup(routes);const body=await g.run(name,req);
 assert.notEqual(body.status,'error',JSON.stringify(body));assert.equal(body.usage.rpc_calls,calls.length);
 assert.equal(readsMatches(name,req,body.result,body.evidence,body.warnings),true);
 assert.equal(isMainnetLocalDomainResponse(name,req,body),true,name+' full output contract');
 return {body,calls};
}
test('MN02-C network_status: confirmed epoch + node-specific health; no fabricated timestamps',async()=>{
 const req=request({min_context_slot:100});
 const x=await accepted('network_status',req,{getEpochInfo:epoch,getHealth:'ok'});
 assert.equal(x.body.status,'ok');assert.deepEqual(x.body.evidence.slots,[101]);assert.equal(x.body.result.health_slot,null);
 assert.equal(x.body.result.health_timestamp,null);assert.equal(x.body.result.provider_health,'ok');
 assert.deepEqual(x.calls.map(v=>v.method),['getGenesisHash','getEpochInfo','getHealth']);
 assert.deepEqual(x.calls[1].params,[{commitment:'confirmed',minContextSlot:100}]);assert.deepEqual(x.calls[2].params,[]);
 assert.equal(readsMatches('network_status',request({min_context_slot:102}),x.body.result,x.body.evidence,[]),false);
});
test('MN02-C network_status: stale/malformed epoch, rate limit, timeout, malformed health and wrong genesis fail closed',async()=>{
 for(const [routes,code,n,opts] of [
  [{getGenesisHash:f.address},'NETWORK_MISMATCH',1],
  [{getEpochInfo:{...epoch,absoluteSlot:40}},'RPC_UNAVAILABLE',2],
  [{getEpochInfo:{...epoch,slotIndex:20}},'RPC_UNAVAILABLE',2],
  [{getEpochInfo:{...epoch,blockHeight:'9000'}},'RPC_UNAVAILABLE',2],
  [{getEpochInfo:epoch,getHealth:'fine'},'RPC_UNAVAILABLE',3],
  [{getEpochInfo:epoch,getHealth:()=>new Response('bad json')},'RPC_UNAVAILABLE',3],
  [{getEpochInfo:epoch,getHealth:()=>new Response(new Uint8Array([0xFF]))},'RPC_UNAVAILABLE',3],
  [{getEpochInfo:epoch,getHealth:()=>new Response(null,{status:429})},'RPC_RATE_LIMIT',3],
  [{getEpochInfo:()=>new Promise(()=>{})},'TIMEOUT',2,{timeoutMs:75}],
 ]){
  const {g,calls}=setup(routes,opts),r=await g.run('network_status',request({min_context_slot:100}));
  assert.equal(r.error?.code,code,JSON.stringify(r));assert.equal(calls.length,n);
  if(code==='NETWORK_MISMATCH'){
   assert.equal(r.evidence.commitment,null);
   assert.equal(isMainnetLocalDomainResponse('network_status',request({min_context_slot:100}),r),true);
   const forged=structuredClone(r);forged.evidence.commitment='confirmed';
   assert.equal(isMainnetLocalDomainResponse('network_status',request({min_context_slot:100}),forged),false);
  }
 }
});
test('MN02-C network_status: useful partial epoch never claims unavailable health or optional transaction count',async()=>{
 const {body}=await accepted('network_status',request({}),{getEpochInfo:{...epoch,transactionCount:null},
 getHealth:p=>Response.json({jsonrpc:'2.0',id:p.id,error:{code:-32005,message:'unhealthy secret diagnostic'}})});
 assert.equal(body.result.provider_health,'unknown');assert.equal(body.result.transaction_count,null);
 assert.deepEqual(new Set(body.warnings),new Set(['PROVIDER_HEALTH_UNAVAILABLE','TRANSACTION_COUNT_UNAVAILABLE']));
 assert.doesNotMatch(JSON.stringify(body),/secret diagnostic/);
});
test('MN02-C batch_read: one zero-byte sliced call, null at slot and duplicate positions; exact wire u64 without rounding',async()=>{
 const addresses=[f.address,f.key,f.address], req=request({addresses});
 const {body,calls}=await accepted('batch_read',req,{getMultipleAccounts:p=>{
  const str=JSON.stringify({jsonrpc:'2.0',id:p.id,result:f.account([{...f.system,lamports:76543},null,{...f.system,lamports:76543}])}).replaceAll('76543','18446744073709551615');
  return new Response(str);
 }});
 assert.deepEqual(calls.map(c=>c.method),['getGenesisHash','getMultipleAccounts']);
 assert.deepEqual(calls[1].params,[addresses,{encoding:'base64',commitment:'confirmed',dataSlice:{offset:0,length:0}}]);
 assert.deepEqual(body.result.accounts.map(({index,address})=>[index,address]),addresses.map((a,i)=>[i,a]));
 assert.deepEqual(body.result.accounts[1],{index:1,address:f.key,state:'not_found_at_context'});
 assert.equal(body.result.accounts[0].lamports,'18446744073709551615');
 const bad=structuredClone(body.result);bad.accounts[2].lamports='0';assert.equal(readsMatches('batch_read',req,bad,body.evidence,[]),false);
 assert.equal(readsMatches('batch_read',req,body.result,{...body.evidence,slots:[99]},[]),false);
});
test('MN02-C batch partial space missing; provider exceeding dataSlice or returning impossible cardinality never creates rows',async()=>{
 const req=request({addresses:[f.key]});
 const {body}=await accepted('batch_read',req,{getMultipleAccounts:f.account([{...f.system,space:null}])});
 assert.equal(body.result.accounts[0].data_length,null);assert.equal(body.status,'partial');
 for(const value of [[],[null,null],[{...f.system,data:['AA==','base64']}],[{...f.system,owner:'1'.repeat(33)}],[{...f.system,lamports:-1}]]){
  const {g}=setup({getMultipleAccounts:f.account(value)});const d=await g.run('batch_read',req);assert.equal(d.status,'error');assert.equal(d.result,null);
 }
 const down=setup({getMultipleAccounts:()=>new Response(null,{status:503})});
 assert.equal((await down.g.run('batch_read',req)).error?.code,'RPC_UNAVAILABLE');assert.equal(down.calls.length,2);
 const dup=setup({getMultipleAccounts:f.account([null,f.system])});
 assert.equal((await dup.g.run('batch_read',request({addresses:[f.key,f.key]}))).status,'error');
 const limit=setup({getMultipleAccounts:()=>new Response(' '.repeat(2*1024*1024+1))});
 assert.equal((await limit.g.run('batch_read',req)).error?.code,'RESPONSE_LIMIT');assert.equal(limit.calls.length,2);
});
test('MN02-C transaction_status: cache/history separate, null not absent/failed, per signature order, no polling',async()=>{
 const keys=[second,f.signature,second],req=request({signatures:keys,search_transaction_history:true});
 const ok={...initStatus,confirmations:null,confirmationStatus:'finalized'};
 const {body,calls}=await accepted('transaction_status',req,{getSignatureStatuses:f.account([ok,null,ok],12)});
 assert.equal(body.status,'partial');assert.equal(body.evidence.commitment,null);assert.deepEqual(body.evidence.slots,[12]);
 assert.deepEqual(calls.map(c=>c.method),['getGenesisHash','getSignatureStatuses']);assert.deepEqual(calls[1].params,[keys,{searchTransactionHistory:true}]);
 assert.equal(body.result.statuses[0].outcome,'rpc_reported_success');assert.equal(body.result.statuses[0].confirmation_status,'finalized');
 assert.deepEqual(body.result.statuses[1],{index:1,signature:f.signature,state:'not_observed'});
 assert.equal(readsMatches('transaction_status',req,body.result,body.evidence,[]),false);
});
test('MN02-C transaction_status: pending/confirmed/execution-failed/confirmation unknown stay distinct',async()=>{
 for(const value of [initStatus,{...initStatus,confirmations:1,confirmationStatus:'confirmed'},
  {...initStatus,confirmationStatus:null},{...initStatus,err:'AccountInUse',status:{Err:'AccountInUse'}}]){
  const req=request({signatures:[f.signature]});
  const {body,calls}=await accepted('transaction_status',req,{getSignatureStatuses:f.account([value])});
  assert.equal(body.result.statuses[0].outcome,value.err?'rpc_reported_error':'rpc_reported_success');
  assert.equal(body.result.statuses[0].confirmation_status,value.confirmationStatus);assert.equal(calls[1].params[1].searchTransactionHistory,false);
 }
});
test('MN02-C transaction_status: cardinality, error/status mirrors, invalid slot and finalization mismatch fail closed',async()=>{
 for(const value of [[],[initStatus,null],[{...initStatus,status:{Err:'oops'}}],[{...initStatus,confirmationStatus:'finalized'}],
 [{...initStatus,err:'AccountInUse',status:{Err:'AlreadyProcessed'}}],[{...initStatus,slot:1.5}],[{...initStatus,confirmationStatus:'pending-ish'}]]){
  const {g}=setup({getSignatureStatuses:f.account(value)}),r=await g.run('transaction_status',request({signatures:[f.signature]}));
  assert.equal(r.status,'error');assert.equal(r.result,null);
 }
});
test('MN02-C preflight rejects malformed width, 11 entries, wrong network, extra keys and invalid history before genesis',async()=>{
 for(const [n,b] of [['batch_read',{addresses:[]}],['batch_read',{addresses:[f.signature]}],['batch_read',{addresses:Array(11).fill(f.address)}],
 ['transaction_status',{signatures:[f.address]}],['transaction_status',{signatures:[f.signature],search_transaction_history:1}],
 ['network_status',{min_context_slot:-1}],['network_status',{rpcUrl:'https://not-allowed.invalid'}],['network_status',{network:'solana-devnet'}]]){
  const {g,calls}=setup({});assert.equal((await g.run(n,request(b))).status,'error');assert.equal(calls.length,0);
 }
});
test('MN02-C configured call ceiling below full operation budget rejects before genesis (zero dispatch)',async()=>{
 for(const [name,fields,maxCalls] of [
  ['network_status',{},2],['batch_read',{addresses:[f.address]},1],
  ['transaction_status',{signatures:[f.signature]},1],
 ]){
  const {g,calls}=setup({}, {maxCalls}),res=await g.run(name,request(fields));
  assert.equal(res.status,'error');assert.equal(res.result,null);assert.equal(calls.length,0,name);
  assert.equal(res.usage.rpc_calls,0);assert.deepEqual(res.evidence.rpc_methods,[]);
  assert.equal(isMainnetLocalDomainResponse(name,request(fields),res),true,'budget failures must traverse local surface');
 }
});
test('MN02-C malformed JSON-RPC error object is never partial provider health',async()=>{
 for(const error of [{},{message:'no code'},{code:-32005},{message:'float',code:1.5}]){
  const {g}=setup({getEpochInfo:epoch,getHealth:p=>Response.json({jsonrpc:'2.0',id:p.id,error})});
  const res=await g.run('network_status',request({}));
  assert.equal(res.status,'error',JSON.stringify(res));assert.equal(res.result,null);
 }
});
