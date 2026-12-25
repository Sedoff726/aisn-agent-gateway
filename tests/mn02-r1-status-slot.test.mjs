import test from 'node:test';
import assert from 'node:assert/strict';
import {Gateway,MAINNET,MAINNET_GENESIS,encode58} from '../packages/sdk/dist/index.js';
import {isMainnetLocalDomainResponse} from '../packages/transport/mainnet-local-contract.mjs';
import * as f from './fixtures/rpc.mjs';

const op='transaction_status', warning='SIGNATURE_STATUS_SLOT_AFTER_CONTEXT', absent='SIGNATURE_STATUS_NOT_OBSERVED';
const b=encode58(new Uint8Array(64).fill(2));
const finalRow=(slot)=>({slot,confirmations:null,confirmationStatus:'finalized',err:null,status:{Ok:null}});
async function read(signatures,rows,history=false){
 const req={schema_version:1,network:MAINNET,signatures,search_transaction_history:history};
 const {fetcher,calls}=f.mock({getGenesisHash:MAINNET_GENESIS,getSignatureStatuses:f.account(rows,110)});
 const g=new Gateway({network:MAINNET,mainnetLocal:true,rpcUrl:'https://synthetic.invalid',fetcher});
 const body=await g.run(op,req);
 assert.deepEqual(calls.map(x=>x.method),['getGenesisHash','getSignatureStatuses']);
 assert.equal(isMainnetLocalDomainResponse(op,req,body),true);
 return {body,req};
}
test('MN02-R1-01 equal and earlier transaction slots do not introduce a warning',async()=>{
 const {body,req}=await read([b,f.signature],[finalRow(110),{...finalRow(109),confirmations:2,confirmationStatus:'confirmed'}]);
 assert.equal(body.status,'ok');assert.deepEqual(body.warnings,[]);
 assert.deepEqual(body.result.statuses.map(x=>x.slot),[110,109]);
 const forged=structuredClone(body);forged.status='partial';forged.warnings=[warning];
 assert.equal(isMainnetLocalDomainResponse(op,req,forged),false);
});
test('MN02-R1-01 later finalized slot stays distinct from a missing row in both search modes',async()=>{
 for(const history of [false,true]){
  const {body,req}=await read([f.signature,b,b],[null,finalRow(111),finalRow(111)],history);
  assert.equal(body.status,'partial');assert.deepEqual(new Set(body.warnings),new Set([absent,warning]));
  assert.equal(body.result.context_slot,110);assert.deepEqual(body.evidence.slots,[110]);
  assert.equal(body.evidence.commitment,null);
  assert.deepEqual(body.result.statuses[0],{index:0,signature:f.signature,state:'not_observed'});
  for(const [i,row] of body.result.statuses.slice(1).entries())assert.deepEqual(row,
   {index:i+1,signature:b,state:'observed',slot:111,confirmations:null,confirmation_status:'finalized',outcome:'rpc_reported_success'});
  for(const mutation of [
   x=>{x.warnings=[absent];},x=>{x.warnings=[warning];},x=>{x.status='ok';x.warnings=[];},
   x=>{x.result.statuses[1].slot=110;}, x=>{x.warnings.push(warning);},
  ]){
   const x=structuredClone(body);mutation(x);assert.equal(isMainnetLocalDomainResponse(op,req,x),false);
  }
 }
});
test('MN02-R1-01 later slot alone requires partial; row confirmation knowledge is orthogonal',async()=>{
 for(const [confirmationStatus,confirmations] of [['finalized',null],['confirmed',2],['processed',0],[null,0]]){
  const row={...finalRow(111),confirmationStatus,confirmations,err:'AccountInUse',status:{Err:'AccountInUse'}};
  const {body,req}=await read([b],[row]);
  assert.equal(body.status,'partial');assert.equal(body.result.statuses[0].outcome,'rpc_reported_error');
  assert.deepEqual(new Set(body.warnings),new Set(confirmationStatus===null?[warning,'CONFIRMATION_STATUS_UNAVAILABLE']:[warning]));
  const x=structuredClone(body);x.result.statuses[0].slot=110;assert.equal(isMainnetLocalDomainResponse(op,req,x),false);
 }
});
test('MN02-R1-01 slot warning cannot excuse inconsistent duplicates or a finalized confirmation count',async()=>{
 const {body:a}=await read([b,b],[finalRow(111),finalRow(112)]);assert.equal(a.status,'error');assert.equal(a.result,null);
 const {body:c}=await read([b],[{...finalRow(111),confirmations:0}]);assert.equal(c.status,'error');assert.equal(c.result,null);
});
test('MN02-R1-01 actual Full CLI and dependency-free native Lite return identical qualified mixed-slot evidence',async(t)=>{
 const {spawnSync}=await import('node:child_process');
 const {mkdtempSync,writeFileSync,copyFileSync,rmSync}=await import('node:fs');
 const {tmpdir}=await import('node:os');const {join,resolve}=await import('node:path');
 const {fileURLToPath}=await import('node:url');
 const repo=fileURLToPath(new URL('../',import.meta.url));
 const tmp=mkdtempSync(join(tmpdir(),'aisn-r1-status-'));t.after(()=>rmSync(tmp,{force:true,recursive:true}));
 const req={schema_version:1,network:MAINNET,signatures:[f.signature,b]};
 const wire=[{jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'offline',version:'1'}}},{jsonrpc:'2.0',method:'notifications/initialized'},{jsonrpc:'2.0',id:2,method:'tools/call',params:{name:op,arguments:req}}].map(v=>JSON.stringify(v)).join('\n')+'\n';
 const fixture=join(tmp,'fixture.mjs');
 writeFileSync(fixture,`const rows=${JSON.stringify([null,finalRow(111)])};const order=['getGenesisHash','getSignatureStatuses'];globalThis.fetch=async (url,init)=>{const p=JSON.parse(init.body);if(url!=='https://synthetic.invalid/'||order.shift()!==p.method)throw Error('unexpected fixture call');return Response.json({jsonrpc:'2.0',id:p.id,result:p.method==='getGenesisHash'?${JSON.stringify(MAINNET_GENESIS)}:{context:{slot:110},value:rows}})};`);
 const lite=join(tmp,'aisn-lite.mjs');copyFileSync(resolve(repo,'clients/aisn-mainnet-local.mjs'),lite);
 const run=(argv,input)=>{const p=spawnSync(process.execPath,['--import',fixture,...argv],{cwd:tmp,encoding:'utf8',timeout:12000,input,env:{PATH:process.env.PATH,HOME:tmp,AISN_MAINNET_RPC_URL:'https://synthetic.invalid/'}});assert.equal(p.status,0,p.stderr);return p.stdout;};
 const full=JSON.parse(run([resolve(repo,'aisn'),'mainnet-local',op,'--stdin'],JSON.stringify(req)+'\n'));
 const rep=run([lite,'--network','solana-mainnet'],wire).trim().split('\n').map(s=>JSON.parse(s)).find(x=>x.id===2);
 assert.equal(rep?.error,undefined);const native=rep?.result?.structuredContent;
 for(const x of [full,native]){
  assert.equal(x.status,'partial');assert.deepEqual(new Set(x.warnings),new Set([warning,absent]));
  assert.equal(isMainnetLocalDomainResponse(op,req,x),true);
  delete x.usage.elapsed_ms;
 }
 assert.deepEqual(native,full);
});
