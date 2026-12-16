// One durable budget per deployment/environment. No caller identifiers or payloads.
export const BUDGET_NAME='aisn-remote-budget-v1';
export const PUBLIC_BUDGET_NAME='aisn-remote-public-devnet-v1';
export const ANKR_BUDGET_NAME='aisn-remote-ankr-devnet-v1';
const KEY='budget-v1',LEASE_MS=40000,MINUTE=60000,HOUR=3600000,DAY=86400000,MONTH=31*DAY;
const WINDOWS={minute:[10000,MINUTE],hour:[300000,HOUR],day:[HOUR,DAY],month:[DAY,MONTH]};
// Free plan hard ceiling; operator must lower it for already consumed/shared usage.
const MAX_EXTERNAL_CREDITS=900000,MAX_DISPATCH=8;
const RPC_CALLS=4,UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const positive=(v,max=1000000000)=>typeof v==='string'&&/^[1-9][0-9]{0,9}$/.test(v)&&Number(v)<=max?Number(v):null;
export function quotaConfig(env,scope='helius'){
  if(env?.AISN_REMOTE_ADMISSION_ENABLED!=='true')return null;
  if(!['helius','public','ankr'].includes(scope))return null;
  const pub=scope==='public',ankr=scope==='ankr',dedicated=pub||ankr;
  const prefix=pub?'AISN_REMOTE_PUBLIC_':ankr?'AISN_REMOTE_ANKR_':'AISN_REMOTE_';
  if(dedicated&&(env[prefix+'ENABLED']!=='true'||env[prefix+'APPROVED']!=='true'))return null;
  // Ankr units are reserved RPC calls, NOT provider billing credits. Explicit
  // conservative pilot ceiling; the operator must set lower verified limits.
  const c={limits:{},weight:positive(env[prefix+'RPC_UNIT_WEIGHT'],dedicated?1:250000000),
    concurrent:positive(env[prefix+'MAX_CONCURRENT'],dedicated?8:128),
    dispatch:positive(env[prefix+(dedicated?'RPC_DISPATCH_PER_3_SECONDS':'RPC_DISPATCH_PER_2_SECONDS')],dedicated?4:MAX_DISPATCH),paceWindow:dedicated?3000:2000};
  for(const [name,label] of [['minute','MINUTE'],['hour','HOUR'],['day','DAY'],['month','31_DAYS']]){
    c.limits[name]={req:positive(env[prefix+'REQUESTS_PER_'+label],dedicated?10000:1000000000),
      rpc:positive(env[prefix+'RPC_UNITS_PER_'+label],dedicated?20000:MAX_EXTERNAL_CREDITS)};
  }
  if(c.weight===null||c.concurrent===null||c.dispatch===null)return null;
  let prev={req:0,rpc:0};
  for(const {req,rpc} of Object.values(c.limits)){
    if(req===null||rpc===null||req<prev.req||rpc<prev.rpc||rpc<c.weight*RPC_CALLS)return null;
    prev={req,rpc};
  }
  return c;
}
const integer=v=>Number.isSafeInteger(v)&&v>=0;
const exact=(v,keys)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const validBuckets=(b,step,max,last)=>Array.isArray(b)&&b.length<=max&&b.every((r,i)=>
  Array.isArray(r)&&r.length===3&&r.every(integer)&&r[0]%step===0&&r[0]<=last&&
  (i===0||r[0]>b[i-1][0]));
function state(raw,now,paceWindow){
  const keys=Object.keys(WINDOWS);
  if(raw===undefined)return {last:now,minute:[],hour:[],day:[],month:[],pace:[],leases:[]};
  // Pre-deployment schema extension: old or corrupt stored state must not reset.
  if(!exact(raw,['last',...keys,'pace','leases'])||!integer(raw.last)||raw.last>now||
    keys.some(k=>!validBuckets(raw[k],WINDOWS[k][0],WINDOWS[k][1]/WINDOWS[k][0]+1,raw.last))||
    !validBuckets(raw.pace,100,paceWindow/100+1,raw.last)||
    !Array.isArray(raw.leases)||raw.leases.length>128||
    !raw.leases.every(r=>Array.isArray(r)&&r.length===4&&typeof r[0]==='string'&&UUID.test(r[0])&&integer(r[1])&&r[1]>raw.last&&r[1]<=raw.last+LEASE_MS&&typeof r[2]==='boolean'&&integer(r[3])&&r[3]<=RPC_CALLS&&(r[2]||r[3]===0))||
    new Set(raw.leases.map(r=>r[0])).size!==raw.leases.length)throw Error('Invalid quota state');
  const out={last:now,pace:raw.pace.filter(r=>r[0]+100>now-paceWindow),leases:raw.leases.filter(r=>r[1]>now)};
  for(const k of keys)out[k]=raw[k].filter(r=>r[0]+WINDOWS[k][0]>now-WINDOWS[k][1]);
  return out;
}
const sum=(rows,i)=>rows.reduce((n,r)=>n+r[i],0);
function add(rows,step,now,req,rpc){
  const start=Math.floor(now/step)*step;
  let row=rows.at(-1);
  if(!row||row[0]!==start){row=[start,0,0];rows.push(row);}
  row[1]+=req;row[2]+=rpc;
}
const reply=(status,expiresAt)=>new Response(JSON.stringify(status===200?{ok:true,expiresAt}:{ok:false}),{status,headers:{'content-type':'application/json','cache-control':'no-store'}});
export class QuotaController{
  constructor(storage,env,{clock=Date.now}={}){this.storage=storage;this.env=env;this.clock=clock;}
  async fetch(request){
    try{
      const u=new URL(request.url),pub=u.pathname.startsWith('/public/'),ankr=u.pathname.startsWith('/ankr/'),action=pub?u.pathname.slice(7):ankr?u.pathname.slice(5):u.pathname;
      if(u.origin!=='https://quota.invalid'||u.search||request.method!=='POST'||!['/admit','/rpc','/dispatch'].includes(action))return reply(503);
      const c=quotaConfig(this.env,pub?'public':ankr?'ankr':'helius'),key=pub?'public-budget-v1':ankr?'ankr-budget-v1':KEY;
      if(!c)return reply(503);
      const body=await request.text();
      if(body.length>256)return reply(503);
      const p=JSON.parse(body);
      if(!exact(p,['id'])||typeof p.id!=='string'||!UUID.test(p.id))return reply(503);
      const result=this.storage.transactionSync(()=>{
        const now=this.clock();
        if(!integer(now))throw Error('Invalid clock');
        const s=state(this.storage.kv.get(key),now,c.paceWindow);
        const admit=action==='/admit',dispatch=action==='/dispatch';
        let lease=s.leases.find(r=>r[0]===p.id);
        if(dispatch){
          if(!lease||!lease[2]||lease[3]>=RPC_CALLS||lease[1]-now<16000||sum(s.pace,1)>=c.dispatch)return [429];
          lease[3]++;add(s.pace,100,now,1,0);
        }else{
          const req=admit?1:0,rpc=admit?0:RPC_CALLS*c.weight;
          if(admit?(lease||s.leases.length>=c.concurrent):(!lease||lease[2]||lease[1]-now<16000))return [429];
          for(const k of Object.keys(WINDOWS)){
            if(sum(s[k],1)+req>c.limits[k].req||sum(s[k],2)+rpc>c.limits[k].rpc)return [429];
          }
          if(admit){lease=[p.id,now+LEASE_MS,false,0];s.leases.push(lease);}
          else lease[2]=true;
          for(const k of Object.keys(WINDOWS))add(s[k],WINDOWS[k][0],now,req,rpc);
        }
        this.storage.kv.put(key,s);
        return [200,lease[1]];
      });
      return reply(...result);
    }catch{return reply(503);}
  }
}
// Called exclusively from the platform Worker. Never accept lease IDs from clients.
export function makeAdmission(env,scope='helius'){
  return async()=>{
    if(!quotaConfig(env,scope)||!env.GATEWAY_QUOTA)throw Error('Quota unavailable');
    const id=crypto.randomUUID(),ns=env.GATEWAY_QUOTA;
    const pub=scope==='public',ankr=scope==='ankr',stub=ns.get(ns.idFromName(pub?PUBLIC_BUDGET_NAME:ankr?ANKR_BUDGET_NAME:BUDGET_NAME));
    const call=async(path)=>{
      const r=await stub.fetch('https://quota.invalid/'+(pub?'public/':ankr?'ankr/':'')+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id})});
      if(r.status===429)return false;
      if(r.status!==200)throw Error('Quota unavailable');
      const body=await r.json();
      if(!exact(body,['ok','expiresAt'])||body.ok!==true||!integer(body.expiresAt)||body.expiresAt<=Date.now()||body.expiresAt>Date.now()+LEASE_MS)throw Error('Quota unavailable');
      return body.expiresAt;
    };
    const expiry=await call('admit');
    if(expiry===false)return false;
    return {expiresAt:expiry,publicLease:scope==='helius'?makeAdmission(env,'public'):null,ankrLease:scope==='helius'?makeAdmission(env,'ankr'):null,reserve:async n=>{
      if(n!==RPC_CALLS||expiry-Date.now()<16000)return false;
      const reserved=await call('rpc');
      if(reserved===false)return false;
      if(reserved!==expiry)throw Error('Quota unavailable');
      return true;
    },dispatch:async()=>{
      if(expiry-Date.now()<16000)return false;
      const start=Date.now();
      let timer;
      try{
        const result=await Promise.race([call('dispatch'),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Dispatch deadline')),500);})]);
        // A permit arriving too late cannot be spent. No retry.
        if(result===false||Date.now()-start>=500)return false;
        if(result!==expiry)throw Error('Quota unavailable');
        return true;
      }finally{clearTimeout(timer);}
    }};
  };
}
