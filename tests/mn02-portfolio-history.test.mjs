import test from 'node:test';
import assert from 'node:assert/strict';
import {Gateway,MAINNET,MAINNET_GENESIS,encode58} from '../packages/sdk/dist/index.js';
import {isMainnetLocalDomainResponse as domain} from '../packages/transport/mainnet-local-contract.mjs';
import {portfolioMatches} from '../packages/transport/mn02-portfolio.mjs';
import * as f from './fixtures/rpc.mjs';
const id=(n,bytes=32)=>encode58(new Uint8Array(bytes).fill(n));
const wallet=id(42),mk=(extra={})=>({schema_version:1,network:MAINNET,address:wallet,...extra});
const argv=(amount='1',mint=id(9),decimals=6,prog=f.TOKEN,num=1,other={})=>({pubkey:id(num),account:f.token('account',
 {owner:wallet,mint,tokenAmount:{amount,decimals},...(prog===f.TOKEN22?{extensions:[]}:{}),...other},prog)});
const historyRow=(i,slot=100)=>({signature:id(i,64),slot,err:null,blockTime:null,confirmationStatus:'confirmed'});
const routes=(spl=[],t22=[],bal=1)=>({getBalance:f.account(bal),getTokenAccountsByOwner:p=>
 p.params[1].programId===f.TOKEN?f.account(spl):f.account(t22)});
function setup(route,opt={}){
 const m=f.mock({getGenesisHash:MAINNET_GENESIS,...route});
 const g=new Gateway({network:MAINNET,mainnetLocal:true,rpcUrl:'https://mn02-wallet.invalid/api?key=SYNTHETIC_CANARY',fetcher:m.fetcher,maxResponseBytes:32768,...opt});
 return {...m,run:async(op,req=mk())=>{
   const body=await g.run(op,req);
   assert.ok(domain(op,req,body),JSON.stringify(body));
   if(body.status!=='error')assert.equal(portfolioMatches(op,req,body.result,body.evidence,body.warnings),true,JSON.stringify(body));
   assert.ok(!JSON.stringify(body).includes('SYNTHETIC_CANARY'));return body;
 }};
}
test('MN02/B wallet: both token programs, raw u64 precision, retained zero, duplicate mint sum above u64',async()=>{
 const max='18446744073709551615',spl=[argv(max),argv('0',id(7),6,f.TOKEN,2)],t22=[argv(max,id(9),6,f.TOKEN22,3)];
 const m=setup({...routes(spl,t22),getBalance:p=>new Response('{"jsonrpc":"2.0","id":'+p.id+',"result":{"context":{"slot":100},"value":18446744073709551615}}')});
 const b=await m.run('portfolio');assert.equal(b.status,'ok');assert.equal(b.result.sol_lamports,max);
 assert.deepEqual(b.result.positions.map(x=>x.raw_amount),[max,'0',max]);assert.equal(b.result.totals[0].raw_amount,'36893488147419103230');
 assert.deepEqual(m.calls.map(c=>c.method),['getGenesisHash','getBalance','getTokenAccountsByOwner','getTokenAccountsByOwner']);
 assert.deepEqual(m.calls[2].params,[wallet,{programId:f.TOKEN},{encoding:'jsonParsed',commitment:'confirmed'}]);assert.equal(m.calls[3].params[1].programId,f.TOKEN22);
 const altered=structuredClone(b.result);altered.totals[0].raw_amount='0';assert.equal(domain('portfolio',mk(),{...b,result:altered}),false);assert.equal(portfolioMatches('portfolio',mk(),altered,b.evidence,b.warnings),false);
});
test('MN02/B wallet: empty observations vs unavailable token branch; SOL retained; no fabricated rows or retries',async()=>{
 const e=await setup(routes([],[],0)).run('portfolio');assert.deepEqual(e.result.positions,[]);assert.ok(e.result.branches.every(x=>x.observed_rows===0));
 const m=setup({...routes(),getTokenAccountsByOwner:p=>p.params[1].programId===f.TOKEN?Response.json({jsonrpc:'2.0',id:p.id,error:{code:-32002,message:'private raw provider data'}}):f.account([])});
 const p=await m.run('portfolio');assert.equal(p.status,'partial');assert.equal(p.result.branches[0].observed_rows,null);assert.equal(p.result.branches[1].observed_rows,0);
 assert.ok(p.warnings.includes('TOKEN_PROGRAM_UNAVAILABLE'));assert.ok(!JSON.stringify(p).includes('private raw'));assert.equal(m.calls.length,4);
});
test('MN02/B wallet: output cap documents source counts; withholds aggregation on truncation',async()=>{
 const a=Array.from({length:22},(_,i)=>argv('1',id(22),6,f.TOKEN,i+1));
 const b=await setup(routes(a)).run('portfolio');assert.equal(b.status,'partial');assert.equal(b.result.positions.length,20);
 assert.equal(b.result.branches[0].observed_rows,22);assert.equal(b.result.truncated,true);assert.deepEqual(b.result.totals,[]);
});
test('MN02/B wallet: do not aggregate conflicting decimals; unsupported extension and mixed slot are partial',async()=>{
 const x=argv('5',id(9),9,f.TOKEN22,2,{extensions:[{extension:'unknownExtension',state:{ignored:'do not expose'}}]});
 const b=await setup({...routes([argv()],[x]),getBalance:f.account(1,99)}).run('portfolio');
 assert.equal(b.status,'partial');assert.deepEqual(b.result.totals,[]);assert.deepEqual(b.result.conflicting_mints,[id(9)]);
 assert.deepEqual(b.evidence.slots,[99,100]);for(const w of ['NON_ATOMIC_SLOTS','TOKEN_EXTENSIONS_NOT_VERIFIED','MINT_DECIMALS_CONFLICT'])assert.ok(b.warnings.includes(w));
});
test('MN02/B wallet: binary fallback stays undecoded, amount zero never inferred',async()=>{
 let row=argv();row.account.data=['AA==','base64'];const b=await setup(routes([row])).run('portfolio');
 assert.equal(b.status,'partial');assert.deepEqual(b.result.positions,[]);assert.equal(b.result.branches[0].observed_rows,1);assert.equal(b.result.branches[0].undecoded_rows,1);
});
test('MN02/B wallet: owner mismatch, invalid decimals, duplicate row, incorrect program, unsafe amounts rejected',async()=>{
 for(const a of [[argv('1',id(9),256)],[argv('18446744073709551616')],[argv(),argv()],[argv('1',id(9),6,f.TOKEN,1,{owner:id(1)})],[argv('1',id(9),6,f.TOKEN22)]])
  assert.equal((await setup(routes(a)).run('portfolio')).status,'error');
 const d=await setup(routes([argv()], [argv('1',id(9),6,f.TOKEN22,1)])).run('portfolio');assert.equal(d.status,'error');
});
test('MN02/B wallet: transport size/429 stop, no second token branch on 429/oversize; low output limit typed',async()=>{
 const r=setup({...routes(),getTokenAccountsByOwner:()=>new Response('',{status:429})});
 assert.equal((await r.run('portfolio')).error.code,'RPC_RATE_LIMIT');assert.equal(r.calls.length,3);
 const large=setup({...routes(),getTokenAccountsByOwner:()=>new Response(' '.repeat(2*1024*1024+1))});
 assert.equal((await large.run('portfolio')).error.code,'RESPONSE_LIMIT');assert.equal(large.calls.length,3);
 const low=setup(routes(Array.from({length:20},(_,i)=>argv('1',id(22),6,f.TOKEN,i+1))),{maxResponseBytes:1024});
 assert.equal((await low.run('portfolio')).error.code,'RESPONSE_LIMIT');
});
test('MN02/B history: default bounded one page; slots are transaction slots not query-context evidence',async()=>{
 const m=setup({getSignaturesForAddress:[]});const b=await m.run('history');
 assert.equal(b.status,'ok');assert.equal(b.result.limit,10);assert.equal(b.result.next_before,null);assert.deepEqual(b.evidence.slots,[]);
 assert.deepEqual(m.calls[1].params,[wallet,{limit:10,commitment:'confirmed'}]);assert.deepEqual(m.calls.map(c=>c.method),['getGenesisHash','getSignaturesForAddress']);
});
test('MN02/B history: before/until, stable order, null/missing time, real tail cursor, sanitized known error',async()=>{
 const one=historyRow(1,11),two={...historyRow(2,11),err:{InstructionError:[1,{Custom:5}]}};delete two.blockTime;delete two.confirmationStatus;
 const m=setup({getSignaturesForAddress:[one,two]});const q=mk({before:id(55,64),until:id(56,64),limit:2});const b=await m.run('history',q);
 assert.deepEqual(b.result.entries.map(x=>x.signature),[one.signature,two.signature]);assert.equal(b.result.entries[1].block_time,null);
 assert.equal(b.result.entries[1].transaction_error,'TRANSACTION_ERROR');assert.equal(b.result.next_before,two.signature);assert.equal(b.result.entries[1].confirmation_status,null);
 assert.deepEqual(m.calls[1].params,[wallet,{limit:2,commitment:'confirmed',before:q.before,until:q.until}]);assert.equal(m.calls.length,2);
 const altered=structuredClone(b.result);altered.next_before=one.signature;assert.equal(domain('history',q,{...b,result:altered}),false);assert.equal(portfolioMatches('history',q,altered,b.evidence,b.warnings),false);
});
test('MN02/B history: future error yields explicitly unknown outcome, no raw error or memo projected',async()=>{
 const m=setup({getSignaturesForAddress:[{...historyRow(1),err:{UnknownFutureVariant:'sensitive'},memo:'confidential'}]});
 const b=await m.run('history');assert.equal(b.status,'partial');assert.equal(b.result.entries[0].execution_status,'unknown');
 for(const s of ['sensitive','confidential'])assert.ok(!JSON.stringify(b).includes(s));
});
test('MN02/B history: duplicates, ascending slots, oversized row count, malformed/echoed cursor or wrong response shape rejected',async()=>{
 const q=mk({limit:2,before:id(19,64),until:id(20,64)});
 for(const rows of [[historyRow(1),historyRow(1)],[historyRow(1,2),historyRow(2,3)],[historyRow(1),historyRow(2),historyRow(3)],[historyRow(19)],[historyRow(20)],[{...historyRow(1),signature:wallet}],[{...historyRow(1),err:7}]]){
   const b=await setup({getSignaturesForAddress:rows}).run('history',q);assert.equal(b.status,'error');
 }
});
test('MN02/B input failures precede every RPC; wrong genesis precedes portfolio/history business reads',async()=>{
 for(const q of [mk({limit:0}),mk({limit:51}),mk({before:id(1)}),mk({until:'not-a-signature'}),mk({before:id(1,64),until:id(1,64)}),mk({rpcUrl:'https://other.invalid'})]){
   const m=setup({});assert.equal((await m.run('history',q)).status,'error');assert.equal(m.calls.length,0);
 }
 for(const op of ['history','portfolio']){const m=setup({getGenesisHash:f.address});assert.equal((await m.run(op)).error.code,'NETWORK_MISMATCH');assert.equal(m.calls.length,1);}
});
