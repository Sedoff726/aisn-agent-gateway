import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {addProfile} from '../packages/local-connections/registry.mjs';
import {selectedLocalSurface} from '../packages/local-connections/session.mjs';
import {localSurface} from '../packages/transport/mainnet-local-surface.mjs';

const genesis='5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const addr='1'.repeat(32), origin='https://lc01-r1-fixture.invalid', secret='SYNTHETIC_LC01_R1_CANARY_6pJ3';
const args={schema_version:1,network:'solana-mainnet',address:addr};
const methods=['getGenesisHash','getBalance','getTokenAccountsByOwner','getTokenAccountsByOwner'];
const clean=v=>({...v,usage:{...v.usage,elapsed_ms:0}});
async function setup(t,mode,{credential=true}={}){
 const home=await fs.mkdtemp(join(tmpdir(),'lc01-r1-'));
 t.after(()=>fs.rm(home,{recursive:true,force:true}));
 const env={AISN_CONNECTIONS_DIR:join(home,'private'),HOME:home};
 const p=await addProfile({alias:'portfolio',origin,path:'/rpc',auth:'x-api-key',source:'env'},{env});
 if(credential)env[p.credentialRef]=secret;
 const make=profile=>{
  const trace=[];
  const fetcher=async(url,o)=>{
   const x=JSON.parse(o.body);trace.push(x.method);
   assert.equal(url,origin+'/rpc');assert.equal(o.redirect,'error');
   if(profile)assert.equal(new Headers(o.headers).get('x-api-key'),secret);
   const answer=v=>Response.json({jsonrpc:'2.0',id:x.id,result:v});
   if(x.method==='getGenesisHash')return answer(mode==='genesis-mismatch'?addr:genesis);
   if(x.method==='getBalance')return answer({context:{slot:110},value:42});
   if(x.method==='getTokenAccountsByOwner'){
    if(trace.length===3){
     if(mode==='503')return new Response('private fixture',{status:503});
     if(mode==='json-error')return Response.json({jsonrpc:'2.0',id:x.id,error:{code:-32000,message:secret}});
     if(mode==='429')return new Response(null,{status:429});
     if(mode==='401')return new Response(null,{status:401});
     if(mode==='redirect')return new Response(null,{status:307,headers:{location:'https://reject.invalid'}});
     if(mode==='echo')return answer({context:{slot:110},value:[secret]});
     if(mode==='throw')throw Error('arbitrary transport rejection '+secret);
     if(mode==='malformed')return new Response('{');
     if(mode==='rotate-away')delete env[p.credentialRef];
    }
    return answer({context:{slot:110},value:[]});
   }
   throw Error('unexpected fixture request');
  };
  return {trace,fetcher};
 };
 const bound=make(true), direct=make(false);
 const surface=await selectedLocalSurface({profileAlias:p.alias,env,fetcher:bound.fetcher});
 const legacy=localSurface({env:{AISN_MAINNET_RPC_URL:origin+'/rpc'},fetcher:direct.fetcher});
 return {surface,legacy,bound,direct,p,env};
}
for(const mode of ['503','json-error'])test('LC01-R1: portfolio '+mode+' continues independent second token program; exact parity with trusted direct RPC',async t=>{
 const h=await setup(t,mode);
 const got=await h.surface.run('portfolio',args),want=await h.legacy.run('portfolio',args);
 assert.deepEqual(h.bound.trace,methods);assert.deepEqual(h.direct.trace,methods);
 assert.deepEqual(clean(got),clean(want));
 assert.equal(got.status,'partial');assert.equal(got.result.branches[0].status,'unavailable');
 assert.equal(got.result.branches[1].status,'observed');
 assert.equal(got.usage.rpc_calls,4);
 assert.deepEqual(h.surface.lastTransportUsage(),{guard_attempts:4,upstream_fetch_attempts:4,blocked_before_fetch:0});
 assert.ok(!JSON.stringify(got).includes(secret));
});
for(const mode of ['429','401','redirect','echo','throw','malformed'])test('LC01-R1: '+mode+' does not authorize next external call; report separate counters',async t=>{
 const h=await setup(t,mode);const got=await h.surface.run('portfolio',args);
 assert.deepEqual(h.bound.trace,methods.slice(0,3));
 const u=h.surface.lastTransportUsage();
 assert.equal(u.upstream_fetch_attempts,3);
 assert.equal(u.guard_attempts,got.usage.rpc_calls);assert.equal(u.blocked_before_fetch,u.guard_attempts-3);
 assert.ok(!JSON.stringify(got).includes(secret));assert.ok(got.status!=='ok');
});
test('LC01-R1: missing credential, wrong genesis and local preflight are not billed/network evidence',async t=>{
 const a=await setup(t,'healthy',{credential:false});
 assert.equal(a.surface.lastTransportUsage(),null);
 const r=await a.surface.run('portfolio',args);assert.equal(r.status,'error');assert.equal(a.bound.trace.length,0);
 assert.deepEqual(a.surface.lastTransportUsage(),{guard_attempts:1,upstream_fetch_attempts:0,blocked_before_fetch:1});
 const b=await setup(t,'genesis-mismatch');
 const bad=await b.surface.run('portfolio',args);assert.equal(bad.error.code,'NETWORK_MISMATCH');
 assert.deepEqual(b.surface.lastTransportUsage(),{guard_attempts:1,upstream_fetch_attempts:1,blocked_before_fetch:0});
 await b.surface.run('portfolio',{...args,rpc_url:'https://other.invalid'});
 assert.deepEqual(b.surface.lastTransportUsage(),{guard_attempts:0,upstream_fetch_attempts:0,blocked_before_fetch:0});
});
test('LC01-R1: credential disappearance after first token read blocks remaining external dispatch; counts reflect guard boundary',async t=>{
 const h=await setup(t,'rotate-away');const r=await h.surface.run('portfolio',args);
 assert.equal(r.status,'partial');assert.deepEqual(h.bound.trace,methods.slice(0,3));
 assert.deepEqual(h.surface.lastTransportUsage(),{guard_attempts:4,upstream_fetch_attempts:3,blocked_before_fetch:1});
});
