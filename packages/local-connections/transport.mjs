// LC01/v1. Operator-only capability factory. Never publish this as an MCP tool.
// Wire bytes go only to one origin/path and one reviewed service. The SDK supplies
// request shapes, method ceilings, genesis provenance, projection and result schemas.
import { MN02_CALLS, MN02_METHODS } from '../sdk/dist/mn02-policy.js';
import { MAINNET_GENESIS } from '../sdk/dist/mainnet-read.js';
import { parseRpcJson } from '../sdk/dist/rpc-json.js';
import { solanaDescriptor } from './descriptors.mjs';
import { makeProfile } from './registry.mjs';
import { isEphemeralBinding } from './ephemeral-source.mjs';
import { syntheticAdapter } from './synthetic-adapter.mjs';

const solana=Object.freeze({
  ...solanaDescriptor,operations:MN02_METHODS,ceilings:MN02_CALLS,checkProbe:value=>value===MAINNET_GENESIS,
});
const adapters=Object.freeze({'solana-rpc-v1':solana,'synthetic-read-v1':syntheticAdapter});
const localRoute='https://lc01.invalid/rpc',maxWire=2*1024*1024;
const invalid=(code='LC01_POLICY_DENIED')=>{throw new Error(code);};
const has=(x,key)=>Object.hasOwn(x,key);
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const keys=(x,allowed)=>object(x)&&Object.keys(x).length===allowed.length&&allowed.every(k=>has(x,k));
const okToken=s=>typeof s==='string' && /^[!-~]{1,2048}$/.test(s) && !/[\s]/.test(s);
function selected(p,service){
  // Only live, process-issued immutable identities from the operator factory.
  // Registry/JSON copies must still pass the original persistent binding checks.
  if(isEphemeralBinding(p)){if(service!==solana.id||p.adapter!==service)return invalid();return solana;}
  // Rebuild the registry binding: a caller cannot transplant an env/store handle
  // to a different alias, service, network, scope, auth mode or route.
  try{if(!object(p)||!keys(p,['alias','adapter','network','scope','origin','path','auth','source','version','enabled','credentialRef','entryId'])||makeProfile(p).credentialRef!==p.credentialRef)return invalid();}catch{return invalid();}
  if(!object(p)||!has(adapters,service)||p.adapter!==service)return invalid();
  const a=adapters[service];
  if(a.network!==p.network||!a.scopes.includes(p.scope)||!a.auth.includes(p.auth)||
      p.enabled!==true||(p.auth==='none' ? (p.source!=='none'||p.credentialRef!==null) :
      (!['env','secret-service'].includes(p.source)||typeof p.credentialRef!=='string'||!p.credentialRef)))return invalid();
  return a;
}
function target(p){
  let u;
  try {
    if(typeof p.origin!=='string'||p.origin.length>384||typeof p.path!=='string'||p.path.length>256||
       !/^\/(?:[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*\/?)?$/.test(p.path)||
       p.path.split('/').some(s=>s==='.'||s==='..'))return invalid();
    u=new URL(p.origin+p.path);
    if(u.protocol!=='https:'||u.username||u.password||u.hash||u.search||u.origin!==p.origin||
       u.pathname!==p.path||u.href!==p.origin+p.path||u.hostname.endsWith('.'))return invalid();
    return u.href;
  }catch{return invalid();}
}
export function validateConnectionProfile(p){ selected(p,p?.adapter);target(p);return true; }

function credentials(p,base,s){
  if(p.auth==='none')return {url:base,headers:{'content-type':'application/json'},needles:[base]};
  if(typeof s!=='string'||s.length>4096||!s||/[\u0000-\u0020\u007f]/.test(s))return invalid('LC01_CREDENTIAL_UNAVAILABLE');
  if(p.auth==='query-url'){
    let u;try{u=new URL(s);}catch{return invalid();}
    const entries=[...u.searchParams];
    if(u.protocol!=='https:'||u.username||u.password||u.hash||u.origin!==p.origin||u.pathname!==p.path||
       !s.startsWith(base+'?')||entries.length!==1||entries[0][0]!=='api-key'||!okToken(entries[0][1])||
       !/^\?api-key=[^#&]+$/.test(u.search)||s!==u.href)return invalid();
    const raw=u.search.slice('?api-key='.length);
    return {url:u.href,headers:{'content-type':'application/json'},needles:[u.href,base,entries[0][1],raw]};
  }
  if(!okToken(s))return invalid('LC01_CREDENTIAL_UNAVAILABLE');
  return {url:base,headers:{'content-type':'application/json',...(p.auth==='bearer'?{authorization:'Bearer '+s}:{'x-api-key':s})},needles:[base,s]};
}
function hasEcho(value,substrings){
  const stack=[value];while(stack.length){const v=stack.pop();if(typeof v==='string'||typeof v==='number'||typeof v==='bigint'){
    if(substrings.some(s=>s&&String(v).includes(s)))return true;
  }else if(v!==null&&typeof v==='object'){
    for(const k of Object.keys(v)){if(substrings.some(s=>s&&k.includes(s)))return true;stack.push(v[k]);}
  }}return false;
}
function abortable(promise,signal){
  if(signal.aborted){Promise.resolve(promise).catch(()=>{});return Promise.reject(new Error('LC01_DEADLINE'));}
  return new Promise((resolve,reject)=>{
    const stop=()=>reject(new Error('LC01_DEADLINE'));signal.addEventListener('abort',stop,{once:true});
    Promise.resolve(promise).then(resolve,reject).finally(()=>signal.removeEventListener('abort',stop));
  });
}
function discard(response){try{void response?.body?.cancel().catch(()=>{});}catch{/* not public */}}
async function boundedBody(response,signal){
  const reader=response.body?.getReader();
  if(!reader)return invalid();
  const chunks=[];let total=0,ended=false;
  try{
    while(true){
      const {done,value}=await abortable(reader.read(),signal);if(done){ended=true;break;}
      if(!(value instanceof Uint8Array)||(total+=value.byteLength)>maxWire)return invalid('LC01_RESPONSE_LIMIT');
      chunks.push(value);
    }
    const bytes=new Uint8Array(total);let n=0;
    for(const item of chunks){bytes.set(item,n);n+=item.byteLength;}
    return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  }finally{if(!ended){try{void reader.cancel().catch(()=>{});}catch{}}try{reader.releaseLock();}catch{}}
}
export function createConnectionTransport({profile,resolveCredential,fetcher=globalThis.fetch,service='solana-rpc-v1',allowSimulation=false,leaseGuard}={}){
  const a=selected(profile,service),ephemeral=isEphemeralBinding(profile),p=ephemeral?profile:Object.freeze({...profile}),base=target(p);
  const checkSource=()=>{if(ephemeral&&!isEphemeralBinding(p))invalid();};
  if(typeof fetcher!=='function'||(p.auth!=='none'&&typeof resolveCredential!=='function'))return invalid();
  let active=null,lastUsage=null;
  // Counts are observations at the guard and actual fetch invocation boundaries.
  // Never claim that a provider received/billed a request merely because fetch ran.
  const snapshot=s=>Object.freeze({guard_attempts:s.attempts,upstream_fetch_attempts:s.dispatched,
    blocked_before_fetch:s.attempts-s.dispatched});
  // The SDK treats exactly the two token-program reads as independent branches.
  // Only a valid provider error on the first token-program read permits the second.
  // An ambiguous fetch rejection might be a redirect/TLS failure: do not recover it.
  const independentBranch=(state,x)=>state.operation==='portfolio'&&state.genesis&&
    state.seq===3&&state.left===1&&x.method==='getTokenAccountsByOwner';
  async function guarded(input,init){
    const state=active;
    if(state)state.attempts++;
    if(input!==localRoute||!state||state.busy||state.failed||state.left<=0||state.deadline.aborted||
        !object(init)||Object.keys(init).some(k=>!['method','headers','body','signal','redirect'].includes(k))||
        init.method!=='POST'||init.redirect!=='error'||!(init.signal instanceof AbortSignal)||init.signal.aborted||
        !keys(init.headers,['content-type'])||init.headers['content-type']!=='application/json'||
        typeof init.body!=='string'||new TextEncoder().encode(init.body).length>8704)return invalid();
    let x;try{x=parseRpcJson(init.body);}catch{return invalid();}
    if(!keys(x,['jsonrpc','id','method','params'])||x.jsonrpc!=='2.0'||x.id!==state.seq+1||!Array.isArray(x.params)||
        !state.methods.includes(x.method)||(state.seq===0 ? (x.method!==a.probe||x.params.length!==0) :
        (!state.genesis||x.method===a.probe)))return invalid();
    const signal=AbortSignal.any(leaseGuard?[state.deadline,init.signal,leaseGuard.signal]:[state.deadline,init.signal]);
    state.busy=true;state.left--;state.seq++;
    try{
      if(leaseGuard?.refresh)await abortable(leaseGuard.refresh(),signal);
      checkSource();
      leaseGuard?.beforeResolve(state.operation);
      const secret=typeof resolveCredential==='function'?await abortable(resolveCredential(p),signal):null;
      if(active!==state||signal.aborted||process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0')return invalid();
      if(leaseGuard?.refresh)await abortable(leaseGuard.refresh(),signal);
      if(active!==state||signal.aborted||process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0')return invalid();
      const {url,headers,needles}=credentials(p,base,secret);
      // A returned Promise here would create a TOCTOU gap. Only the private, synchronous guard is used.
      checkSource();
      leaseGuard?.beforeDispatch(state.operation);
      state.dispatched++;
      const pending=Promise.resolve(fetcher(url,{method:'POST',headers,body:init.body,redirect:'error',signal}));
      void pending.then(r=>{if(signal.aborted||active!==state)discard(r);},()=>{});
      const res=await abortable(pending,signal);
      if(ephemeral&&!isEphemeralBinding(p)){discard(res);return invalid();}
      if(!res||res.redirected||res.type==='opaqueredirect'||(res.status>=300&&res.status<400)||(res.url&&res.url!==url)){
        discard(res);return invalid();
      }
      if(!res.ok){
        discard(res);
        const validStatus=Number.isInteger(res.status)&&res.status>=400&&res.status<=599;
        const code=validStatus?res.status:502;
        state.failed=!(validStatus&&code>=500&&independentBranch(state,x));
        return new Response(null,{status:code}); // no upstream headers, URL, Location, body, or statusText exposed
      }
      const raw=await boundedBody(res,signal),decoded=parseRpcJson(raw);
      checkSource();
      if(!object(decoded)||decoded.jsonrpc!=='2.0'||decoded.id!==x.id||has(decoded,'error')===has(decoded,'result'))return invalid();
      if(has(decoded,'error')){
        const e=decoded.error;
        if(!object(e)||!Number.isSafeInteger(e.code)||typeof e.message!=='string')return invalid();
        if(leaseGuard && hasEcho(e.code,needles))return invalid(); // Unlike message/body, numeric code is forwarded.
        state.failed=!(e.code!==-32015&&independentBranch(state,x));
        return Response.json({jsonrpc:'2.0',id:x.id,error:{code:e.code,message:'RPC rejected request.'}});
      }
      // Scan decoded keys and strings, including JSON escape sequences. Do not stringify
      // success values: unchanged bytes preserve u64 integer tokens for the SDK.
      if(leaseGuard && p.auth!=='none'){
        // Defensive checks for common literal re-encodings; not a covert-channel guarantee.
        for(const v of [...needles]){const b=Buffer.from(v,'utf8');needles.push(b.toString('base64'),b.toString('base64url'),b.toString('hex'),encodeURIComponent(v));}
      }
      if(hasEcho(decoded,needles)||needles.some(s=>s.length>=8&&raw.includes(s)))return invalid();
      if(state.seq===1)state.genesis=Boolean(a.checkProbe(decoded.result));
      if(!state.genesis)state.failed=true;
      return new Response(raw,{headers:{'content-type':'application/json'}});
    }catch{state.failed=true;return invalid('LC01_TRANSPORT_UNAVAILABLE');}
    finally{state.busy=false;}
  }
  return Object.freeze({rpcUrl:localRoute,fetcher:guarded,lastTransportUsage:()=>active?null:lastUsage,
    async run(operation,fn){
      if(active||typeof fn!=='function'||(operation!=='__probe'&&!has(a.operations,operation))||
       (operation==='simulate'&&(p.scope!=='read-simulate'||allowSimulation!==true)))return invalid();
      const stop=new AbortController(),deadline=AbortSignal.any([stop.signal,AbortSignal.timeout(operation==='__probe'?5000:30000)]);
      lastUsage=null;
      const state={operation,attempts:0,dispatched:0,methods:operation==='__probe'?[a.probe]:a.operations[operation],
        left:operation==='__probe'?1:a.ceilings[operation],seq:0,busy:false,genesis:false,failed:false,deadline};
      active=state;
      try{return await abortable(fn(),deadline);}finally{stop.abort();lastUsage=snapshot(state);active=null;}
    },
  });
}
// Private operator command. One RPC, once; no durable "verified" claim or account identity.
export async function testConnection({profile,resolveCredential,fetcher,confirmed=false}={}){
  if(confirmed!==true)return {ok:false,status:'unverified',code:'CONFIRMATION_REQUIRED'};
  try{
    const a=selected(profile,profile?.adapter),t=createConnectionTransport({profile,resolveCredential,fetcher,service:a.id});
    const ok=await t.run('__probe',async()=>{
      const res=await t.fetcher(t.rpcUrl,{method:'POST',headers:{'content-type':'application/json'},redirect:'error',
        signal:AbortSignal.timeout(4800),body:JSON.stringify({jsonrpc:'2.0',id:1,method:a.probe,params:[]})});
      if(!res.ok)return false;
      const decoded=parseRpcJson(await res.text());return a.checkProbe(decoded.result)===true;
    });
    return ok?{ok:true,status:'verified',code:'PROBE_MATCH'}:{ok:false,status:'unverified',code:'PROBE_UNCONFIRMED'};
  }catch{return {ok:false,status:'unverified',code:'PROBE_UNCONFIRMED'};}
}
