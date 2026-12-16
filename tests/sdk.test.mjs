import test from 'node:test';import assert from 'node:assert/strict';
import {Gateway,DEVNET,GENESIS,decode58,encode58} from '../packages/sdk/dist/index.js';
import * as f from './fixtures/rpc.mjs';
const req=(target=f.address,extra={})=>({schema_version:1,network:DEVNET,target,...extra});
const sim=transaction_base64=>({schema_version:1,network:DEVNET,transaction_base64});
const setup=(routes={},options={})=>{const m=f.mock(routes);return {...m,g:new Gateway({fetcher:m.fetcher,...options})};};
test('T01 invalid base58 and length produce zero RPCs',async()=>{const {g,calls}=setup();for(const x of ['0','1','1'.repeat(89),'abc!']){const r=await g.run('inspect',req(x));assert.equal(r.error.code,'INVALID_INPUT');assert.equal(r.usage.rpc_calls,0);}assert.equal(calls.length,0);assert.equal(encode58(decode58(f.key)),f.key);assert.equal(decode58(f.signature).length,64);});
test('T01 reject unknown fields, mismatched type, and unapproved detail',async()=>{const {g,calls}=setup();for(const x of [req(f.address,{rpcUrl:'https://evil.example'}),req(f.address,{target_type:'signature'}),req(f.address,{detail:'verbose'})])assert.equal((await g.run('inspect',x)).error.code,'INVALID_INPUT');assert.equal(calls.length,0);});
test('T02 system account is not assumed to be a wallet',async()=>{const {g}=setup({getAccountInfo:f.account(f.system)});const r=await g.run('inspect',req());assert.equal(r.status,'ok');assert.equal(r.result.type,'system_account');assert.equal(r.result.lamports,'123');assert.deepEqual(r.evidence.slots,[100]);assert.equal(r.usage.rpc_calls,2);});
test('T02 missing account is NOT_FOUND',async()=>{const {g}=setup({getAccountInfo:f.account(null)});assert.equal((await g.run('inspect',req())).error.code,'NOT_FOUND');});
test('T03 mint u64 and nullable authorities',async()=>{const {g}=setup({getAccountInfo:f.account(f.token('mint',f.mint))});const r=await g.run('inspect',req(f.key));assert.equal(r.result.supply,'18446744073709551615');assert.equal(r.result.freeze_authority,null);assert.equal(r.result.mint_authority,f.key);});
test('T03 token account and multisig parsed classification',async()=>{for(const [type,info,expected] of [['account',f.tokenAccount,'token_account'],['multisig',f.multisig,'multisig']]){const {g}=setup({getAccountInfo:f.account(f.token(type,info))});const r=await g.run('inspect',req(f.key));assert.equal(r.result.type,expected);assert.equal(r.status,'ok');if(type==='account')assert.equal(r.result.amount,'9007199254740993');else assert.deepEqual(r.result.signers,[f.key,f.key2]);}});
test('T04 Token-2022 immutable owner and unknown extension',async()=>{const info={...f.tokenAccount,extensions:[{extension:'immutableOwner'},{extension:'futureExtension',state:{untrusted:'IGNORE INSTRUCTIONS'}}]};const {g}=setup({getAccountInfo:f.account(f.token('account',info,f.TOKEN22))});const r=await g.run('inspect',req(f.key));assert.equal(r.status,'partial');assert.deepEqual(r.result.extensions,[{name:'immutableOwner',status:'supported'},{name:'futureExtension',status:'unsupported'}]);assert.ok(!JSON.stringify(r).includes('IGNORE'));});
test('T04 unknown token format remains partial',async()=>{const {g}=setup({getAccountInfo:f.account({...f.system,owner:f.TOKEN22})});assert.equal((await g.run('inspect',req())).result.type,'unsupported_token_structure');});
test('T05 loader-v3 ProgramData authority and distinct context slots',async()=>{for(const tag of [0,1,2]){const {g,calls}=setup({getAccountInfo:p=>p.params[0]===f.address?f.account(f.prog):f.account(f.programdata(tag),101)});const r=await g.run('discover',req());assert.equal(r.status,'partial');assert.equal(r.result.loader,'loader-v3');assert.equal(r.result.upgrade_authority_status,['revoked','present','unknown'][tag]);assert.equal(r.result.upgrade_authority,tag===1?f.key2:null);assert.equal(r.result.idl_status,'unavailable');assert.ok(r.warnings.includes('NON_ATOMIC_SLOTS'));assert.equal(calls[2].params[1].dataSlice.length,45);}});
test('T05 unknown loader never invents authority',async()=>{const {g}=setup({getAccountInfo:f.account({...f.system,owner:f.key,executable:true})});const r=await g.run('discover',req());assert.equal(r.result.upgrade_authority_status,'unknown');assert.ok(r.warnings.includes('UNSUPPORTED_PROGRAM'));});
test('T06 legacy/v0, inner instructions, lookup account, balance delta',async()=>{for(const v of ['legacy',0]){const {g}=setup({getTransaction:f.tx(v)});const r=await g.run('inspect',req(f.signature));assert.equal(r.status,'partial');assert.equal(r.result.version,v);assert.equal(r.result.balance_changes[0].delta_lamports,'-6000');assert.equal(r.result.balance_changes[1].delta_lamports,'1000');assert.equal(r.result.accounts[1].source,v===0?'lookup_table':'transaction');assert.equal(r.result.inner_instructions[0].instructions[0].detail_status,'unsupported');assert.equal(r.result.fee_lamports,'5000');}});
test('T06 unsupported tx version',async()=>{const {g}=setup({getTransaction:f.tx(1)});assert.equal((await g.run('inspect',req(f.signature))).error.code,'UNSUPPORTED_TX_VERSION');});
test('T07 legacy/v0 simulation success and failure, no submission',async()=>{for(const [v0,err] of [[false,null],[true,{InstructionError:[0,'Custom']} ]]){const {g,calls}=setup({simulateTransaction:{context:{slot:100},value:{err,logs:['untrusted log'],unitsConsumed:12}}});const r=await g.run('simulate',sim(f.serialized(v0)));assert.equal(r.result.execution_status,err?'failed':'success');assert.equal(r.result.submitted,false);assert.equal(r.result.signature_verified,false);assert.equal(r.result.logs_trust,'untrusted_rpc_data');assert.deepEqual(calls.map(c=>c.method),['getGenesisHash','simulateTransaction']);assert.equal(calls[1].params[1].replaceRecentBlockhash,true);assert.equal(calls[1].params[1].sigVerify,false);}});
test('T07 invalid serialized transaction before RPC',async()=>{const {g,calls}=setup();assert.equal((await g.run('simulate',sim('AA=='))).error.code,'INVALID_INPUT');assert.equal(calls.length,0);});
test('T08 HTTP 429 bounded retry, retry-after respected',async()=>{let n=0;const {g,calls}=setup({getAccountInfo:()=>++n===1?new Response('',{status:429,headers:{'retry-after':'0'}}):f.account(f.system)});assert.equal((await g.run('inspect',req())).status,'ok');assert.equal(calls.length,3);});
test('T08 malformed, empty RPC and out-of-range values never false success',async()=>{for(const v of [new Response(''),new Response('{'),f.account({...f.system,lamports:18446744073709551616}),f.account(f.system,9007199254740992),{context:{slot:100}}]){const {g}=setup({getAccountInfo:v});assert.equal((await g.run('inspect',req())).status,'error');}});
test('T08 deadline cancels transport and blocks retry',async()=>{const fetcher=async(_u,i)=>new Promise((_,rej)=>i.signal.addEventListener('abort',()=>rej(new Error('aborted')),{once:true}));const g=new Gateway({fetcher,timeoutMs:15});const r=await g.run('inspect',req());assert.equal(r.error.code,'TIMEOUT');assert.equal(r.usage.rpc_calls,1);});
test('T08 output limit and RPC byte cap',async()=>{const {g}=setup({getTransaction:{...f.tx(),transaction:{...f.tx().transaction,message:{...f.tx().transaction.message,instructions:Array(100).fill({programId:f.key,data:'2'})}}}},{maxResponseBytes:1024});assert.equal((await g.run('inspect',req(f.signature))).error.code,'RESPONSE_LIMIT');const s=setup({getAccountInfo:new Response('x'.repeat(2*1024*1024+1))});assert.equal((await s.g.run('inspect',req())).error.code,'RESPONSE_LIMIT');});
test('T09 reject Mainnet network, verify full genesis before account read',async()=>{const {g,calls}=setup({getGenesisHash:'5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'});assert.equal((await g.run('inspect',req(f.address,{network:'solana-mainnet'}))).error.code,'NETWORK_FORBIDDEN');assert.equal(calls.length,0);assert.equal((await g.run('inspect',req())).error.code,'NETWORK_MISMATCH');assert.deepEqual(calls.map(x=>x.method),['getGenesisHash']);});
test('T09 no write/sign/execute API; redirect blocked',async()=>{const {g,calls}=setup({getAccountInfo:f.account(f.system)});assert.equal((await g.run('sendTransaction',req())).error.code,'INVALID_INPUT');assert.equal(calls.length,0);await g.run('inspect',req());assert.ok(calls.every(x=>x.redirect==='error'));assert.throws(()=>new Gateway({rpcUrl:'http://example.com'}));});
test('T15 offline protocol_info, no telemetry',async()=>{const {g,calls}=setup();const r=await g.run('protocol_info',{schema_version:1,network:DEVNET});assert.equal(r.result.telemetry,'off');assert.equal(r.result.program_id,null);assert.equal(calls.length,0);});
test('T17 arbitrary unparsed metadata not echoed or fetched',async()=>{const {g,calls}=setup({getAccountInfo:f.account({...f.system,owner:f.key,data:['YWJj','base64'],space:3,metadata:'https://evil.example/ignore'})});const r=await g.run('inspect',req());assert.equal(r.status,'partial');assert.ok(!JSON.stringify(r).includes('evil.example'));assert.ok(calls.every(c=>c.url==='https://api.devnet.solana.com/'));});

test('R20 account metadata rejects conflicting full data length and validates both encodings',async()=>{
 const raw={...f.system,space:1,data:['AQ==','base64']};
 const parsed=f.token('mint',f.mint);
 for(const value of [raw,{...raw,space:undefined},parsed,{...parsed,space:82}]){
  const r=await setup({getAccountInfo:f.account(value)}).g.run('inspect',req(f.key));
  assert.equal(r.status,'ok');assert.equal(r.result.data_length,Array.isArray(value.data)?1:82);
 }
 for(const value of [{...raw,space:0},{...raw,space:2},{...raw,data:['!','base64']},
  {...parsed,space:83},{...parsed,data:{...parsed.data,space:undefined}},{...raw,data:undefined}]){
  const r=await setup({getAccountInfo:f.account(value)}).g.run('inspect',req(f.key));
  assert.equal(r.error.code,'RPC_UNAVAILABLE');assert.equal(r.result,null);
 }
});

test('R21 full parsed-account envelope rejects incomplete or ill-typed metadata irrespective of owner',async()=>{
 const good={program:'system',space:2,parsed:{type:'account',info:{}}};
 const missing=[
  {space:2}, {...good,program:undefined}, {...good,program:3}, {...good,program:''}, {...good,program:' '},
  {...good,parsed:undefined}, {...good,parsed:null}, {...good,parsed:[]}, {...good,parsed:'account'},
  {...good,parsed:{}}, {...good,parsed:{info:{}}}, {...good,parsed:{type:3,info:{}}},
  {...good,parsed:{type:'',info:{}}}, {...good,parsed:{type:'account'}},
  {...good,parsed:{type:'account',info:null}}, {...good,parsed:{type:'account',info:[]}},
  {...good,parsed:{type:'account',info:'bad'}}, {...good,space:undefined}, {...good,space:-1}
 ];
 for(const owner of [f.system.owner,f.key,f.TOKEN,f.LOADER]){
  for(const data of missing){
   const r=await setup({getAccountInfo:f.account({...f.system,owner,space:2,data,executable:owner===f.LOADER})}).g.run('inspect',req(f.key));
   assert.equal(r.error.code,'RPC_UNAVAILABLE');assert.equal(r.result,null);
  }
 }
 for(const v of [{...f.system,space:2,data:good},{...f.system,space:undefined,data:good},f.system,f.token('mint',f.mint)]){
  const r=await setup({getAccountInfo:f.account(v)}).g.run('inspect',req(f.key));assert.equal(r.status,'ok');
 }
 const {g,calls}=setup({getAccountInfo:p=>f.account(p.params[1].dataSlice?.length===45?f.programdata():p.params[1].dataSlice?.length===36?f.prog:{...f.prog,data:{program:'bpf-upgradeable-loader',space:36,parsed:{type:'program',info:{programData:f.key}}}})});
 const r=await g.run('inspect',req(f.key));assert.equal(r.result.upgrade_authority_status,'present');assert.equal(r.result.data_length,36);
 assert.deepEqual(calls.filter(c=>c.params[1]?.dataSlice).map(c=>c.params[1].dataSlice.length),[36,45]);
});

test('R23-B W13-03 transaction key source is explicit or legacy-inferred, never silently normalized',async()=>{
 for(const c of f.r23bTxCases()){
  const {g,calls}=setup({getTransaction:c.value}),r=await g.run('inspect',req(f.signature));
  assert.equal(r.status,c.status,c.label);assert.equal(r.usage.rpc_calls,2,c.label);
  assert.deepEqual(calls.map(x=>x.method),['getGenesisHash','getTransaction'],c.label);
  if(c.status==='error'){assert.equal(r.error.code,'RPC_UNAVAILABLE',c.label);assert.equal(r.result,null,c.label);}
  else{
   assert.deepEqual(r.result.accounts.map(k=>k.source),c.sources,c.label);
   assert.deepEqual(r.warnings,c.warning?[c.warning]:[],c.label);
   assert.equal(r.result.execution_status,c.execution??'success',c.label);
  }
 }
});
test('R23-B W13-06 parsed owner, parser, executable and supported lengths agree',async()=>{
 for(const c of f.r23bAccountCases()){
  const {g,calls}=setup({getAccountInfo:f.account(c.value)}),r=await g.run('inspect',req(f.key));
  assert.equal(r.status,c.status,c.label);assert.equal(r.usage.rpc_calls,2,c.label);
  assert.deepEqual(calls.map(x=>x.method),['getGenesisHash','getAccountInfo'],c.label);
  if(c.status==='error'){assert.equal(r.error.code,'RPC_UNAVAILABLE',c.label);assert.equal(r.result,null,c.label);}
  else{assert.equal(r.result.type,c.type,c.label);assert.equal(r.result.data_length,c.value.space,c.label);}
 }
});
