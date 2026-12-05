// Only trusted operator configuration. All missing/malformed values fail closed.
import {ContributionError} from '../contract.mjs';
export const tokenOK=t=>typeof t==='string'&&/^[0-9a-f]{64}$/.test(t);
export const uuidOK=t=>typeof t==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(t);
export const digest=async text=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))),x=>x.toString(16).padStart(2,'0')).join('');
export const fail=(code,status=400)=>{throw new ContributionError(code,status);};
export const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer'}});
export const error=(code,status)=>json({schema_version:1,status:'error',error:{code}},status);
export function target(req,env){
  const host=env.AISN_CONTRIBUTION_HOST,u=new URL(req.url);
  if(typeof host!=='string'||!(/^[a-z0-9]+(?:[a-z0-9.-]*[a-z0-9])?\.[a-z0-9]+$/.test(host)))fail('CONFIG_UNAVAILABLE',503);
  if(u.protocol!=='https:'||u.host!==host||u.username||u.password||u.search||u.hash||u.href.includes('?')||
    (req.headers.has('host')&&req.headers.get('host')!==host)||
    (req.headers.has('origin')&&req.headers.get('origin')!=='https://'+host))fail('TARGET_FORBIDDEN',403);
  return u.pathname;
}
export function limits(env){
  const n=(suffix,lo,hi)=>{
    const raw=env['AISN_CONTRIBUTION_'+suffix];
    if(typeof raw!=='string'||!/^\d{1,9}$/.test(raw)||Number(raw)<lo||Number(raw)>hi)fail('CONFIG_UNAVAILABLE',503);
    return Number(raw);
  };
  return {minute:n('REQUESTS_PER_MINUTE',1,120),hour:n('REQUESTS_PER_HOUR',1,2000),day:n('REQUESTS_PER_DAY',1,10000),
    month:n('REQUESTS_PER_31_DAYS',1,100000),concurrent:n('MAX_CONCURRENT',1,32),maxRows:n('MAX_ROWS',1,1000),
    maxBytes:n('MAX_BYTES',32768,8388608),maxPerDay:n('MAX_NEW_PER_DAY',1,100),retentionDays:n('RETENTION_DAYS',7,90),
    adminMinute:n('ADMIN_REQUESTS_PER_MINUTE',1,60),adminDay:n('ADMIN_REQUESTS_PER_DAY',1,1000)};
}
async function authorized(req,secret){
  const auth=req.headers.get('authorization');
  if(!tokenOK(secret)||!auth?.startsWith('Bearer ')||!tokenOK(auth.slice(7)))return false;
  const [a,b]=await Promise.all([digest(secret),digest(auth.slice(7))]);let delta=0;
  for(let i=0;i<a.length;i++)delta|=a.charCodeAt(i)^b.charCodeAt(i);
  return delta===0;
}
export async function operatorAuthorized(req,env){
  return env.AISN_CONTRIBUTION_OPERATOR_ENABLED==='true'&&authorized(req,env.AISN_CONTRIBUTION_OPERATOR_KEY);
}
export async function observatoryAuthorized(req,env){
  const secret=env.AISN_CONTRIBUTION_OBSERVATORY_KEY;
  return env.AISN_CONTRIBUTION_OPERATOR_ENABLED==='true'&&env.AISN_CONTRIBUTION_OBSERVATORY_ENABLED==='true'&&
    secret!==env.AISN_CONTRIBUTION_OPERATOR_KEY&&authorized(req,secret);
}
