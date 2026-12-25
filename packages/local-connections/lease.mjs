// Private operator plane, never register as an MCP tool. Object identity rather
// than a string token. The authority must live in a trusted process, not a model.
import {validateConnectionProfile,createConnectionTransport} from './transport.mjs';
import {readProfile,resolveCredential} from './registry.mjs';
import {MN02_METHODS} from '../sdk/dist/mn02-policy.js';
import {localSurface} from '../transport/mainnet-local-surface.mjs';

export const AC05_LEASE_CONTRACT='aisn.operator.local-lease/v1';
const deny=(s='DENIED')=>{throw Error('AC05_LEASE_'+s);};
const ref=x=>x!==null && typeof x==='object';
const keys=['alias','entryId','adapter','network','scope','origin','path','auth','source','version','enabled','credentialRef'];
const profilesMatch=(a,b)=>a&&b&&(a.source!=='ephemeral'||a===b)&&b.enabled===true&&keys.every(k=>Object.hasOwn(b,k)&&b[k]===a[k]);
const integer=(v,max)=>Number.isSafeInteger(v)&&v>=1&&v<=max;
const callable=x=>typeof x==='function';

export function createLocalLeaseAuthority({binding,resolveBound,readBinding,refreshBinding,readFreshBinding,readContext,confirmGrant,
  fetcher=globalThis.fetch,now=()=>performance.now(),env=process.env}={}){
  if(env.AISN_CONNECTION_PROFILE!==undefined||env.AISN_MAINNET_RPC_URL!==undefined)deny('AMBIGUOUS_CONFIGURATION');
  const simulationEnabled=env.AISN_MAINNET_ALLOW_SIMULATE==='1';
  validateConnectionProfile(binding);
  if(binding.adapter!=='solana-rpc-v1'||!callable(readBinding)||!callable(readContext)||
    (refreshBinding!==undefined&&!callable(refreshBinding))||(readFreshBinding!==undefined&&!callable(readFreshBinding))||
    (readFreshBinding&&refreshBinding)||!callable(confirmGrant)||!callable(fetcher)||!callable(now)||(binding.auth!=='none'&&!callable(resolveBound)))deny('TRUSTED_HANDLER_REQUIRED');
  const p=binding.source==='ephemeral'?binding:Object.freeze({...binding}),issued=new WeakMap();
  const asyncSource=Boolean(readFreshBinding||refreshBinding);
  const assertCurrent=(subject,session)=>{
    // Synchronous snapshots from trusted host, NEVER a caller/agent JSON assertion.
    let ctx,q;
    try{ctx=readContext();q=readBinding();}catch{deny('CONTEXT_UNAVAILABLE');}
    if(!ctx||ctx.subject!==subject||ctx.session!==session)deny('WRONG_CONTEXT');
    if(!profilesMatch(p,q))deny('BINDING_CHANGED');
  };
  const time=()=>{const t=now();if(!Number.isFinite(t)||t<0)deny('CLOCK');return t;};
  const get=h=>issued.get(h)??deny('UNKNOWN_HANDLE');
  const closeState=(s,reason)=>{
    if(!s.closed){s.closed=reason;clearTimeout(s.timer);s.stop.abort();}
  };
  const check=(s,operation=null,requireCredit=false)=>{
    if(s.closed)deny(s.closed);
    try{assertCurrent(s.subject,s.session);}catch(e){
      const reason=e?.message==='AC05_LEASE_BINDING_CHANGED'?'BINDING_CHANGED':e?.message==='AC05_LEASE_WRONG_CONTEXT'?'WRONG_CONTEXT':'CONTEXT_UNAVAILABLE';
      closeState(s,reason);deny(s.closed);
    }
    let t;
    try{t=time();}catch{closeState(s,'CLOCK');deny('CLOCK');}
    if(t<s.last||t>=s.until){closeState(s,t<s.last?'CLOCK':'EXPIRED');deny(s.closed);}
    s.last=t;
    if(operation!==null&&!s.operations.includes(operation))deny('SCOPE');
    if(requireCredit && s.left<1)deny('BUDGET');
  };
  // Every read is independent. A late read cannot overwrite an authority cache or
  // reopen a terminal grant. Bound the operator source even if it ignores abort.
  async function boundedSource(fn,s=null){
    const signal=s?.stop.signal;
    if(signal?.aborted)deny(s.closed);
    let cancel,timer;
    try{
      const interrupted=new Promise((_,reject)=>{
        cancel=()=>reject(null);signal?.addEventListener('abort',cancel,{once:true});
        timer=setTimeout(cancel,2000);
      });
      const value=await Promise.race([fn(),interrupted]);
      if(s?.closed)deny(s.closed);
      return value;
    }catch{
      if(s){closeState(s,'SOURCE_UNAVAILABLE');deny(s.closed);}
      deny('SOURCE_UNAVAILABLE');
    }finally{clearTimeout(timer);if(cancel)signal?.removeEventListener('abort',cancel);}
  }
  async function readFresh(s=null,verifySource=false){
    if(!asyncSource)return;
    const snapshot=await boundedSource(()=>readFreshBinding?readFreshBinding(verifySource):refreshBinding(),s);
    if(readFreshBinding&&!profilesMatch(p,snapshot)){
      if(s)closeState(s,'BINDING_CHANGED');deny('BINDING_CHANGED');
    }
  }
  async function revalidate(s,verifySource=false){
    check(s);await readFresh(s,verifySource);check(s);
  }
  const statusFields=s=>Object.freeze({state:s.closed??(s.left?'OPEN':'BUDGET_EXHAUSTED'),remaining_calls:s.left,provider_key_revoked:false});
  const freshStatus=async handle=>{
    const s=get(handle);if(!s.closed){try{await revalidate(s,true);check(s);}catch{if(!s.closed)deny('UNAVAILABLE');}}
    return statusFields(s);
  };
  async function issue(request){
    if(!ref(request)||Object.keys(request).some(k=>!['subject','session','operations','mode','ttlMs','callLimit','purpose'].includes(k)))deny('INVALID_REQUEST');
    const {subject,session,operations,mode='SESSION',ttlMs,callLimit,purpose}=request;
    if(!ref(subject)||!ref(session)||!['SESSION','TEMPORARY'].includes(mode)||!integer(ttlMs,mode==='SESSION'?300000:3600000)||
      !integer(callLimit,64)||!Array.isArray(operations)||!operations.length||operations.length>8)deny('INVALID_REQUEST');
    const ops=Object.freeze([...operations]);
    if(new Set(ops).size!==ops.length||ops.some(x=>typeof x!=='string'||!Object.hasOwn(MN02_METHODS,x))||
      (ops.includes('simulate')&&(p.scope!=='read-simulate'||!simulationEnabled))||purpose!==(ops.includes('simulate')?'unsigned-simulation':'public-chain-read'))deny('INVALID_SCOPE');
    if(asyncSource)await readFresh();
    assertCurrent(subject,session);
    const summary=Object.freeze({contract:AC05_LEASE_CONTRACT,alias:p.alias,entryId:p.entryId,version:p.version,adapter:p.adapter,network:p.network,origin:p.origin,path:p.path,
      auth:p.auth,scope:p.scope,operations:ops,purpose,mode,ttlMs,callLimit,cost:'provider may charge per dispatched RPC; no monetary ceiling is guaranteed',
      retention:p.source==='ephemeral'?'temporary key reference (if any) discarded when this session ends; not stored by the launcher; provider key not revoked':
        'grant in this process only; existing provider credential and profile are not deleted',trust:'TRUSTED_OPERATOR'});
    let decision;
    try{decision=await confirmGrant(summary);}catch{deny('NOT_APPROVED');}
    if(decision!==summary)deny('NOT_APPROVED');
    if(asyncSource)await readFresh();
    assertCurrent(subject,session);
    const start=time(),stop=new AbortController(),s={subject,session,operations:ops,left:callLimit,until:start+ttlMs,last:start,stop,closed:null};
    const guard=Object.freeze({signal:stop.signal,refresh:asyncSource?()=>revalidate(s):undefined,beforeResolve:op=>check(s,op,true),
      beforeDispatch:op=>{check(s,op,true);s.left--;}});
    const canSimulate=ops.includes('simulate');
    const route=createConnectionTransport({profile:p,allowSimulation:canSimulate,resolveCredential:p.auth==='none'?undefined:async()=>{
      const key=await boundedSource(()=>resolveBound(p),s);
      if(typeof key!=='string'||!key){closeState(s,'SOURCE_UNAVAILABLE');deny(s.closed);}
      return key;
    },
      fetcher,leaseGuard:guard});
    const tools=localSurface({env:{AISN_MAINNET_ALLOW_SIMULATE:canSimulate?'1':'0'},trustedConnection:{
      rpcUrl:route.rpcUrl,fetcher:route.fetcher,canSimulate,
      run:(op,fn)=>{check(s,op,true);return route.run(op,fn);}
    }});
    s.surface=Object.freeze({
      tools:()=>{check(s);return tools.tools().filter(t=>ops.includes(t.name));},
      has:name=>{check(s);return ops.includes(name)&&tools.has(name);},
      async run(name,args){
        check(s,name,true);
        let result,failed=false;
        try{result=await tools.run(name,args);}catch{failed=true;}
        // No provider value or error is released until a fresh authoritative
        // read followed by a synchronous context/clock/grant check at release.
        if(asyncSource)await revalidate(s,true);
        check(s,name);
        if(failed)deny('OPERATION_FAILED');
        return result;
      }
    });
    s.timer=setTimeout(()=>closeState(s,'EXPIRED'),ttlMs);s.timer.unref?.();
    const handle=Object.freeze(Object.create(null));issued.set(handle,s);return handle;
  }
  return Object.freeze({issue,
    open(handle,context){const s=get(handle);if(!context||context.subject!==s.subject||context.session!==s.session)deny('WRONG_CONTEXT');check(s);return s.surface;},
    close(handle){closeState(get(handle),'CLOSED');return Object.freeze({application_grant_closed:true,provider_key_revoked:false,host_secret_deleted:false});},
    closedSignal(handle){return get(handle).stop.signal;},
    freshStatus,
    // For registry-backed authorities callers MUST await status (or freshStatus).
    // Only sync-only host bindings can report status synchronously.
    status(handle){if(asyncSource)return freshStatus(handle);
      const s=get(handle);if(!s.closed){try{check(s);}catch{if(!s.closed)deny('UNAVAILABLE');}}return statusFields(s);}
  });
}

// Read-only bridge to an already provisioned LC01 registry. No key enumeration,
// prompt, add/rotate/delete, fallback launcher, telemetry or persistent lease.
export async function createRegisteredLeaseAuthority({profileAlias,env=process.env,readContext,confirmGrant,fetcher,now}={}){
  if(env.AISN_CONNECTION_PROFILE!==undefined||env.AISN_MAINNET_RPC_URL!==undefined)deny('AMBIGUOUS_CONFIGURATION');
  const binding=await readProfile(profileAlias,{env});
  // No shared writable "current" snapshot: every checkpoint authenticates its
  // own registry read. Disabled/removed aliases map to binding invalidation;
  // unreadable/malformed registries are source failure without leaking details.
  const readFreshBinding=async verifySource=>{
    try{
      if(verifySource&&binding.auth!=='none'){
        // Check only this exact, previously approved secret source and discard
        // its value here. Metadata is re-read AFTER asynchronous vault access.
        const q=await readProfile(profileAlias,{env});
        if(!profilesMatch(binding,q))return null;
        await resolveCredential(binding,{env});
      }
      return await readProfile(profileAlias,{env});
    }
    catch(e){if(['LC01_PROFILE_NOT_FOUND','LC01_PROFILE_DISABLED','LC01_STALE_PROFILE'].includes(e?.message))return null;throw e;}
  };
  return createLocalLeaseAuthority({binding,env,readBinding:()=>binding,readFreshBinding,readContext,confirmGrant,fetcher,now,
    resolveBound:p=>resolveCredential(p,{env})});
}
