import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createConnectionTransport,testConnection} from '../packages/local-connections/transport.mjs';
import {makeProfile} from '../packages/local-connections/registry.mjs';
import {MAINNET_GENESIS} from '../packages/sdk/dist/mainnet-read.js';

const make=(o={})=>makeProfile({alias:'one',origin:'https://rpc-a.invalid',path:'/rpc',auth:'x-api-key',...o});
const key=()=>randomUUID();
const response=(x,v)=>Response.json({jsonrpc:'2.0',id:x.id,result:v});
const ok=(t,method,id=1,params=[],changes={})=>t.fetcher(t.rpcUrl,{method:'POST',
  headers:{'content-type':'application/json'},redirect:'error',signal:AbortSignal.timeout(2000),
  body:JSON.stringify({jsonrpc:'2.0',id,method,params}),...changes});
const ctx=(profile,secret,getResult=(x)=>x.method==='getGenesisHash'?MAINNET_GENESIS:{ok:true})=>{
  const seen=[],reads=[];
  const t=createConnectionTransport({profile,allowSimulation:true,service:profile.adapter,resolveCredential:p=>{reads.push(p.credentialRef);return secret;},
    fetcher:async(url,init)=>{const x=JSON.parse(init.body);seen.push({url,headers:init.headers,redirect:init.redirect,method:x.method});return response(x,await getResult(x));}});
  return {t,seen,reads};
};
test('LC01 transport: four auth modes are pinned to one sender with no credential resolution at construction',async()=>{
 for(const mode of ['none','bearer','x-api-key','query-url']){
  const p=make({auth:mode}),token=key(),url=p.origin+p.path,raw=mode==='query-url'?url+'?api-key='+token:token;
  const {t,seen,reads}=ctx(p,raw);assert.equal(seen.length,0);assert.equal(reads.length,0);assert.ok(!JSON.stringify(t).includes(token));
  await t.run('history',async()=>{await ok(t,'getGenesisHash');await ok(t,'getSignaturesForAddress',2,['public']);});
  assert.equal(seen.length,2);assert.equal(reads.length,2);
  for(const s of seen){assert.equal(s.url,mode==='query-url'?raw:url);assert.equal(s.redirect,'error');
   assert.deepEqual(s.headers,{'content-type':'application/json',...(mode==='bearer'?{authorization:'Bearer '+token}:mode==='x-api-key'?{'x-api-key':token}:{})});}
 }
});
test('LC01 transport: wrong method/host/profile, scope and injected headers deny before credential resolver or upstream',async()=>{
 const p=make(), {t,seen,reads}=ctx(p,key());
 await assert.rejects(ok(t,'getGenesisHash'));
 await assert.rejects(t.run('simulate',()=>{}));
 await assert.rejects(t.run('network_status',()=>ok(t,'getEpochInfo')));
 await assert.rejects(t.run('history',()=>ok(t,'getGenesisHash',1,[],{headers:{'content-type':'application/json',authorization:'forbidden'}})));
 await assert.rejects(t.run('history',()=>t.fetcher('https://different.invalid/',{})));
 await assert.rejects(t.run('history',()=>ok(t,'arbitrary-method')));
 const secret2=key(), q=make({alias:'other',origin:'https://other.invalid'});
 for(const forged of [{...p,credentialRef:q.credentialRef},{...p,path:'/status'},{...p,network:'other'},
  {...p,scope:'read-simulate'},{...p,enabled:false},{...p,origin:'https://user:pass@rpc-a.invalid'},
  {...p,origin:'https://rpc-a.invalid#test'},{...p,adapter:'unknown-service'},{...p,source:'none'}]){
  assert.throws(()=>createConnectionTransport({profile:forged,resolveCredential:()=>secret2}));
 }
 assert.equal(seen.length,0);assert.equal(reads.length,0);
});
test('LC01 transport: query credentials cannot move to another path, host, another query shape or userinfo; no HTTP',async()=>{
 const p=make({auth:'query-url'}),token=key();
 for(const url of ['https://other.invalid/rpc?api-key=','https://rpc-a.invalid/x?api-key=','https://a@rpc-a.invalid/rpc?api-key=',
  'https://rpc-a.invalid/rpc?foo=','https://rpc-a.invalid/rpc?api-key=a&api-key=','https://rpc-a.invalid/rpc?api-key=a#']){
  const {t,seen}=ctx(p,url+token);
  await assert.rejects(t.run('history',()=>ok(t,'getGenesisHash')),e=>!e.message.includes(token)); assert.equal(seen.length,0);
 }
});
test('LC01 transport: genesis response actually gates the second method; budget and verb measured',async()=>{
 const p=make(),{t,seen}=ctx(p,key(),()=>'wrong-network');
 await t.run('batch_read',async()=>{await ok(t,'getGenesisHash');await assert.rejects(ok(t,'getMultipleAccounts',2));});
 assert.deepEqual(seen.map(x=>x.method),['getGenesisHash']);
 const c=ctx(p,key());await c.t.run('history',async()=>{await ok(c.t,'getGenesisHash');await assert.rejects(ok(c.t,'getAccountInfo',2));
  await ok(c.t,'getSignaturesForAddress',2);await assert.rejects(ok(c.t,'getSignaturesForAddress',3));});
 assert.equal(c.seen.length,2);
});
test('LC01 transport: redirects, exception, HTTP body/headers and JSON error echo redact complete endpoint and key',async()=>{
 const p=make(),tok=key();
 for(const sample of ['redirect','followed','throw','unavailable','json-error','result-escaped']){
  let num=0;
  const t=createConnectionTransport({profile:p,resolveCredential:()=>tok,fetcher:async(url,init)=>{
   num++;const x=JSON.parse(init.body);
   if(sample==='redirect')return new Response(null,{status:307,headers:{location:'https://different.invalid/?key='+tok}});
   if(sample==='followed')return {redirected:true,url:'https://different.invalid/?key='+tok};
   if(sample==='throw')throw Error('fetch '+url+' '+tok);
   if(sample==='unavailable')return new Response(url+tok,{status:429,statusText:tok,headers:{'x-secret':tok}});
   if(sample==='json-error')return Response.json({jsonrpc:'2.0',id:x.id,error:{code:-30000,message:url+tok,data:{secret:tok}}});
   if(x.method==='getGenesisHash')return response(x,MAINNET_GENESIS);
   const esc='\\u'+tok.charCodeAt(0).toString(16).padStart(4,'0');
   return new Response('{"jsonrpc":"2.0","id":2,"result":{"owner":"'+esc+tok.slice(1)+'"}}');
  }});
  const obs=await t.run('history',async()=>{
   try{let res=await ok(t,'getGenesisHash');if(sample==='result-escaped')res=await ok(t,'getSignaturesForAddress',2);
     return JSON.stringify([res.status,res.statusText,[...res.headers],await res.text()]);}catch(e){return e.message;}
  });
  assert.equal(obs.includes(tok),false);assert.equal(obs.includes(p.origin),false);assert.equal(num,sample==='result-escaped'?2:1);
  if(sample==='json-error')assert.ok(obs.includes('RPC rejected request.'));else if(sample==='unavailable')assert.ok(obs.includes('429'));
  else assert.equal(obs,'LC01_TRANSPORT_UNAVAILABLE');
 }
});
test('LC01 transport: test requires explicit confirmation, one read and exact genesis; false, mismatch or missing key never verified',async()=>{
 const p=make(),token=key();let calls=0,reads=0;
 const opts={profile:p,resolveCredential:()=>{reads++;return token;},fetcher:async(url,i)=>{calls++;return response(JSON.parse(i.body),MAINNET_GENESIS);}};
 assert.deepEqual(await testConnection(opts),{ok:false,status:'unverified',code:'CONFIRMATION_REQUIRED'}); assert.equal(calls,0);assert.equal(reads,0);
 assert.equal((await testConnection({...opts,confirmed:true})).status,'verified');assert.equal(calls,1);
 assert.equal((await testConnection({...opts,confirmed:true,fetcher:async()=>response({id:1},'wrong')})).status,'unverified');
 assert.equal((await testConnection({...opts,confirmed:true,resolveCredential:()=>undefined})).status,'unverified');
 assert.equal(calls,1);
});
test('LC01 transport: independently scoped synthetic read extension, no borrowed Solana handle/probe/verb',async()=>{
 const ps=make({alias:'nonchain',adapter:'synthetic-read-v1',auth:'bearer',origin:'https://other.invalid'}),sol=make(),tok=key();
 const {t,seen}=ctx(ps,tok,()=>({version:1}));
 await assert.rejects(t.run('portfolio',()=>{}));
 await assert.rejects(t.run('version',()=>ok(t,'getGenesisHash')));
 assert.throws(()=>createConnectionTransport({profile:ps,service:'solana-rpc-v1',resolveCredential:()=>tok}));
 assert.throws(()=>createConnectionTransport({profile:{...ps,credentialRef:sol.credentialRef},service:'synthetic-read-v1',resolveCredential:()=>tok}));
 await t.run('version',async()=>{const r=await ok(t,'fixture.version');assert.deepEqual((await r.json()).result,{version:1});});
 assert.deepEqual(seen.map(x=>x.method),['fixture.version']);
});
test('LC01 transport: allows native integer precision, rejects provider response above bounded size without a retry',async()=>{
 let huge=false,calls=0;
 const p=make(),tok=key(),t=createConnectionTransport({profile:p,resolveCredential:()=>tok,fetcher:async(u,i)=>{
  calls++;const x=JSON.parse(i.body);if(x.id===1)return response(x,MAINNET_GENESIS);
  if(huge)return new Response('x'.repeat(2*1024*1024+1));
  return new Response('{"jsonrpc":"2.0","id":2,"result":{"amount":18446744073709551615}}');
 }});
 const once=()=>t.run('inspect',async()=>{await ok(t,'getGenesisHash');return (await ok(t,'getAccountInfo',2)).text();});
 assert.match(await once(),/18446744073709551615/);huge=true;await assert.rejects(once());assert.equal(calls,4);
});

test('LC01 transport: even short numeric API keys echoed as RPC integer values are rejected',async()=>{
 const p=make(),s=String(4*6*5+3);
 const {t}=ctx(p,s,x=>x.method==='getGenesisHash'?MAINNET_GENESIS:{value:Number(s)});
 await assert.rejects(t.run('portfolio',async()=>{await ok(t,'getGenesisHash');await ok(t,'getBalance',2);}),e=>e.message==='LC01_TRANSPORT_UNAVAILABLE');
});
test('LC01 transport: abort while resolving, disabled TLS verification and permissive redirect settings cannot dispatch',async()=>{
 const p=make(),token=key(),ac=new AbortController();let release,started,wire=0;
 const entered=new Promise(r=>{started=r;});
 const t=createConnectionTransport({profile:p,resolveCredential:async()=>{started();return new Promise(r=>{release=r;});},fetcher:()=>{wire++;throw Error('not reached');}});
 const pending=t.run('inspect',()=>ok(t,'getGenesisHash',1,[],{signal:ac.signal}));
 await entered;ac.abort();
 await assert.rejects(pending);release(token);await new Promise(r=>setImmediate(r));assert.equal(wire,0);
 const d=ctx(p,token),prev=process.env.NODE_TLS_REJECT_UNAUTHORIZED;
 try{
  process.env.NODE_TLS_REJECT_UNAUTHORIZED='0';
  await assert.rejects(d.t.run('inspect',()=>ok(d.t,'getGenesisHash')));assert.equal(d.seen.length,0);
 }finally{if(prev===undefined)delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;else process.env.NODE_TLS_REJECT_UNAUTHORIZED=prev;}
 await assert.rejects(d.t.run('inspect',()=>ok(d.t,'getGenesisHash',1,[],{redirect:'follow'})));assert.equal(d.seen.length,0);
});
