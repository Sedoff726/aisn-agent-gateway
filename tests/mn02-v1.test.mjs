import test from 'node:test';
import assert from 'node:assert/strict';
import {Gateway,DEVNET,GENESIS,MAINNET,MAINNET_GENESIS} from '../packages/sdk/dist/index.js';
import {listMainnetReadTools,isMainnetReadDomainResponse} from '../packages/transport/mainnet-read-contract.mjs';
import * as f from './fixtures/rpc.mjs';
// Locally authored JSON parsed RPC fixture; keys, signature and states synthetic.
// Shape: Agave 4.2.2 (UiTransactionConfig, parse_v1_message_accounts).
const req={schema_version:1,network:MAINNET,target:f.signature};
const config=()=>({computeUnitLimit:30_000,heapSize:null,loadedAccountsDataSizeLimit:200_000,priorityFee:5_000});
function v1(){const input=f.tx(1),msg=input.transaction.message;msg.transactionConfig=config();msg.recentBlockhash=f.key;
 msg.accountKeys.push({pubkey:f.address,signer:false,writable:false,source:'transaction'});
 input.meta.preBalances.push(1);input.meta.postBalances.push(1);input.blockTime=null;return input;}
const localOpts={mainnetLocal:true};
async function inspect(raw,{local=true,dev=false,rawJson=false,maxResponseBytes}={}){
 const network=dev?DEVNET:MAINNET;const m=f.mock({getGenesisHash:dev?GENESIS:MAINNET_GENESIS,
 getTransaction:rawJson?(p)=>new Response('{"jsonrpc":"2.0","id":'+p.id+',"result":'+raw+'}'):raw});
 const gateway=new Gateway({network,rpcUrl:'https://mn02-fixture.invalid',fetcher:m.fetcher,...(local?localOpts:{}),...(maxResponseBytes?{maxResponseBytes}:{})});
 return {body:await gateway.run('inspect',{...req,network}),calls:m.calls};
}
test('MN02 v1: only local Mainnet opts in; Devnet and existing two-tool profile preserve version 0',async()=>{
 for(const [local,dev,max,ver] of [[true,false,1,1],[false,false,0,1],[false,true,0,1],[true,false,1,0],[true,false,1,'legacy']]){
  const {body,calls}=await inspect(ver===1?v1():f.tx(ver),{local,dev});
  assert.equal(calls.find(c=>c.method==='getTransaction').params[1].maxSupportedTransactionVersion,max);
  assert.equal(body.error?.code??null,max===0&&ver===1?'UNSUPPORTED_TX_VERSION':null);
 }
 const old=listMainnetReadTools(), current=listMainnetReadTools(localOpts);
 assert.deepEqual(old[1],current[1]);assert.notDeepEqual(old[0],current[0]);
 assert.deepEqual(listMainnetReadTools({surface:'remote',...localOpts}),listMainnetReadTools({surface:'remote'}));
});
test('MN02 v1: config priority fee is total lamports, fee is independently observed, unknown instructions stay partial',async()=>{
 const raw=v1();raw.meta.fee=9900;
 const {body,calls}=await inspect(raw);assert.equal(body.status,'partial');assert.equal(body.result.version,1);
 assert.deepEqual(body.result.transaction_config,{priority_fee_lamports:'5000',compute_unit_limit:30000,loaded_accounts_data_size_limit:200000,heap_size:null});
 assert.equal(body.result.fee_lamports,'9900');assert.equal(body.result.block_time,null);
 assert.equal(body.result.instructions[1].detail_status,'unsupported');
 assert.deepEqual(calls.map(c=>c.method),['getGenesisHash','getTransaction']);assert.equal(body.usage.rpc_calls,2);
 assert.equal(isMainnetReadDomainResponse('inspect',req,body,localOpts),true);
 assert.equal(isMainnetReadDomainResponse('inspect',req,body),false);
 const huge=JSON.stringify(raw).replace('"priorityFee":5000','"priorityFee":18446744073709551615');
 assert.equal((await inspect(huge,{rawJson:true})).body.result.transaction_config.priority_fee_lamports,'18446744073709551615');
 const over=huge.replace('18446744073709551615','18446744073709551616');
 assert.equal((await inspect(over,{rawJson:true})).body.status,'error');
});
test('MN02 v1: distinguish absent and zero request; null meta does not fabricate fees/status; failed execution and warnings',async()=>{
 const raw=v1(),m=raw.transaction.message;
 raw.meta=null; m.instructions=[]; m.transactionConfig={priorityFee:null,heapSize:null,computeUnitLimit:null,loadedAccountsDataSizeLimit:null};
 const {body}=await inspect(raw);assert.equal(body.status,'partial');assert.ok(body.warnings.includes('TRANSACTION_META_UNAVAILABLE'));assert.ok(!('fee_lamports' in body.result));
 assert.deepEqual(Object.values(body.result.transaction_config),[null,null,null,null]);assert.equal(isMainnetReadDomainResponse('inspect',req,body,localOpts),true);
 const val=v1();val.transaction.message.transactionConfig.priorityFee=0;val.meta.err='AccountInUse';
 assert.equal((await inspect(val)).body.result.transaction_config.priority_fee_lamports,'0');assert.equal((await inspect(val)).body.result.execution_status,'failed');
 val.transaction.message.transactionConfig.newPrivateOption='unknown';const b=(await inspect(val)).body;
 assert.ok(b.warnings.includes('V1_CONFIG_EXTENSION_UNPROJECTED'));assert.equal(b.status,'partial');assert.ok(!JSON.stringify(b).includes('newPrivateOption'));assert.equal(isMainnetReadDomainResponse('inspect',req,b,localOpts),true);
});
test('MN02 v1: unsupported and contradictory JSON, wrong shape, lookup tables, precision errors and version mismatch fail closed',async()=>{
 for(const mutate of [x=>delete x.transaction.message.transactionConfig,x=>x.version='1',x=>x.version=2,x=>x.version=0,x=>x.version='legacy',
 x=>x.transaction.message.transactionConfig.priorityFee='0',x=>x.transaction.message.transactionConfig.priorityFee=-2,x=>x.transaction.message.transactionConfig.priorityFee=3.5,
 x=>delete x.transaction.message.transactionConfig.heapSize,x=>x.transaction.message.transactionConfig.heapSize=32999,
 x=>x.transaction.message.transactionConfig.computeUnitLimit=2**32,x=>x.transaction.message.addressTableLookups=[{}],x=>x.meta.loadedAddresses={writable:[f.key],readonly:[]},
 x=>x.transaction.message.accountKeys[0].source='lookupTable',x=>x.transaction.message.accountKeys[2].pubkey=f.key,x=>x.transaction.signatures.push(f.signature)]){
  const r=v1();mutate(r);const {body}=await inspect(r);assert.equal(body.status,'error');assert.equal(body.result,null);
 }
 const future=v1();future.version=2;assert.equal((await inspect(future)).body.error.code,'UNSUPPORTED_TX_VERSION');
 const raw=v1();raw.transaction.message.instructions=Array.from({length:60},()=>({programId:f.key2,data:'2'}));
 const limit=(await inspect(raw,{maxResponseBytes:1024})).body;assert.equal(limit.error.code,'RESPONSE_LIMIT');
});
test('MN02 v1: predicates reject malformed cross-version and config claims',async()=>{
 const {body}=await inspect(v1());
 for(const mutate of [o=>o.result.version=0,o=>delete o.result.transaction_config,o=>o.result.transaction_config.heap_size=32769,
 o=>o.result.transaction_config.priority_fee_lamports='18446744073709551616',o=>o.result.transaction_config.compute_unit_limit=2**32,
 o=>o.result.accounts[1].source='lookup_table',o=>o.result.accounts[1].address=o.result.accounts[0].address]){
  const m=structuredClone(body);mutate(m);assert.equal(isMainnetReadDomainResponse('inspect',req,m,localOpts),false);
 }
});
