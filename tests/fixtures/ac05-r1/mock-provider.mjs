// Test-only preload. No real network and no inherited credentials. Verification is inside the
// synthetic transport: events contain boolean verdicts and fixed labels, never request bytes.
import {readFileSync,writeSync} from 'node:fs';
import {createHash} from 'node:crypto';
const cfg=JSON.parse(readFileSync(Number(process.env.FIXTURE_INPUT_FD),'utf8'));
export const event=(type,fields={})=>writeSync(Number(process.env.FIXTURE_EVENTS_FD),JSON.stringify({type,...fields})+'\n');
export const {scenario,origin,path,auth}=cfg;
const sum=v=>createHash('sha256').update(v).digest('hex');
const isProfile=scenario.startsWith('profile');
const profileSecret=isProfile?'scoped-'+cfg.profileSeed+'%+&=#':null;
export function getStoredCredential(){
 event('resolved');
 return auth==='query-url'?origin+path+'?api-key='+encodeURIComponent(profileSecret):profileSecret;
}
let calls=0;
globalThis.fetch=async (url,init)=>{
 calls++;
 const u=new URL(url),q=JSON.parse(init.body),h=new Headers(init.headers);
 let key;
 if(auth==='query-url')key=u.searchParams.get('api-key');
 if(auth==='bearer')key=h.get('authorization')?.replace(/^Bearer /,'');
 if(auth==='x-api-key')key=h.get('x-api-key');
 const proof=auth==='none'||(typeof key==='string' && sum(key)===cfg.expected);
 const target=u.origin===origin && u.pathname===path && !u.hash && !u.username && !u.password &&
   (auth==='query-url' ? [...u.searchParams.keys()].join() === 'api-key' && u.search==='?api-key='+encodeURIComponent(key) : u.search==='');
 const headers=Array.from(h.keys()).sort().join(',') === (auth==='bearer'?'authorization,content-type':auth==='x-api-key'?'content-type,x-api-key':'content-type');
 const policy=q.method===(calls===1?'getGenesisHash':'getAccountInfo') && calls<=2 &&
    init.method==='POST' && init.redirect==='error' && q.jsonrpc==='2.0';
 event('post',{ok:proof&&target&&headers&&policy,step:calls});
 if(!(proof&&target&&headers&&policy))throw Error('fixture invariant');
 if(scenario==='redirect')return new Response(null,{status:307,headers:{location:'https://never.invalid/rpc'}});
 const genesis='5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
 return Response.json({jsonrpc:'2.0',id:q.id,result:q.method==='getGenesisHash'?
   (scenario==='wrong-genesis'?'11111111111111111111111111111111':genesis):
   {context:{slot:1},value:{owner:'11111111111111111111111111111111',lamports:42,space:0,executable:false,data:['','base64']}}});
};
