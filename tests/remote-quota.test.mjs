import test from 'node:test';
import assert from 'node:assert/strict';
import {QuotaController,quotaConfig,BUDGET_NAME,PUBLIC_BUDGET_NAME,ANKR_BUDGET_NAME} from '../packages/remote/quota.mjs';
import worker,{createCloudflareWorker} from '../packages/remote/worker.mjs';
import {Client,StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {DEVNET} from '../packages/sdk/dist/index.js';
import * as f from './fixtures/rpc.mjs';
const root='https://aisn-remote-gateway.invalid';
const env={AISN_REMOTE_HOST:new URL(root).host,AISN_REMOTE_RPC_ENABLED:'true',AISN_REMOTE_PROVIDER_APPROVED:'true',
  AISN_REMOTE_RPC_URL:'https://devnet.helius-rpc.com/?api-key=fixture-secret',
  AISN_REMOTE_ADMISSION_ENABLED:'true',AISN_REMOTE_REQUESTS_PER_MINUTE:'12',
  AISN_REMOTE_REQUESTS_PER_HOUR:'24',AISN_REMOTE_REQUESTS_PER_DAY:'24',AISN_REMOTE_REQUESTS_PER_31_DAYS:'100',AISN_REMOTE_RPC_UNITS_PER_MINUTE:'24',
  AISN_REMOTE_RPC_UNITS_PER_HOUR:'48',AISN_REMOTE_RPC_UNITS_PER_DAY:'48',AISN_REMOTE_RPC_UNITS_PER_31_DAYS:'100',AISN_REMOTE_RPC_DISPATCH_PER_2_SECONDS:'8',AISN_REMOTE_RPC_UNIT_WEIGHT:'3',AISN_REMOTE_MAX_CONCURRENT:'12'};
function storage(){
  const data=new Map();let active=false;
  return {data,transactionSync(fn){assert.equal(active,false);active=true;const backup=structuredClone(data);
    try{return fn();}catch(e){data.clear();for(const [k,v] of backup)data.set(k,v);throw e;}finally{active=false;}},
    kv:{get(k){assert.equal(active,true);return structuredClone(data.get(k));},
      put(k,v){assert.equal(active,true);data.set(k,structuredClone(v));}}};
}
function rig(overrides={},start=Date.now()){
  let now=start;const s=storage(),e={...env,...overrides};
  let q=new QuotaController(s,e,{clock:()=>now});
  const publicStore=storage();let pub=new QuotaController(publicStore,e,{clock:()=>now});
  const ankrStore=storage();let ankr=new QuotaController(ankrStore,e,{clock:()=>now});
  const calls=[];
  const fetcher=async(url,init)=>{calls.push({url,body:JSON.parse(init.body)});return (new URL(url).pathname.startsWith('/public/')?pub:new URL(url).pathname.startsWith('/ankr/')?ankr:q).fetch(new Request(url,init));};
  const namespace={idFromName(name){assert.ok([BUDGET_NAME,PUBLIC_BUDGET_NAME,ANKR_BUDGET_NAME].includes(name));return name;},get(id){assert.ok([BUDGET_NAME,PUBLIC_BUDGET_NAME,ANKR_BUDGET_NAME].includes(id));return {fetch:fetcher};}};
  return {s,publicStore,ankrStore,e:{...e,GATEWAY_QUOTA:namespace},calls,advance:n=>{now+=n;},restart:()=>{q=new QuotaController(s,e,{clock:()=>now});pub=new QuotaController(publicStore,e,{clock:()=>now});ankr=new QuotaController(ankrStore,e,{clock:()=>now});},
    call:(path,id)=>fetcher('https://quota.invalid/'+path,{method:'POST',body:JSON.stringify({id})})};
}
const id=()=>crypto.randomUUID();
const code=async(p,n)=>assert.equal((await p).status,n);
const get=p=>new Request(root+p);
const inspect=()=>new Request(root+'/v1/tools/inspect',{method:'POST',headers:{'content-type':'application/json',authorization:'incoming-secret'},body:JSON.stringify({schema_version:1,network:DEVNET,target:f.address})});
test('quota config has no fallback and production default fails closed for all routes',async()=>{
  assert.equal(quotaConfig({}),null);
  for(const k of Object.keys(env).filter(k=>k.startsWith('AISN_REMOTE_')&&!['AISN_REMOTE_RPC_ENABLED','AISN_REMOTE_PROVIDER_APPROVED','AISN_REMOTE_RPC_URL','AISN_REMOTE_HOST'].includes(k))){
    assert.equal(quotaConfig({...env,[k]:''}),null,k);
  }
  for(const e of [env,{...env,AISN_REMOTE_ADMISSION_ENABLED:'false'}, {...env,AISN_REMOTE_RPC_UNIT_WEIGHT:'100'}]){
    for(const req of [get('/health'),get('/v1/capabilities'),get('/mcp'),inspect(),get('/unknown')])
      await code(worker.fetch(req,e),503);
  }
});
test('atomic concurrent admission, no refunds and persistence across restart',async()=>{
  const r=rig({AISN_REMOTE_MAX_CONCURRENT:'3'});
  const ids=Array.from({length:20},id);
  const statuses=await Promise.all(ids.map(async v=>(await r.call('admit',v)).status));
  assert.equal(statuses.filter(x=>x===200).length,3);
  const accepted=ids.filter((_,i)=>statuses[i]===200);
  r.restart();
  await code(r.call('admit',id()),429);
  await code(r.call('rpc',accepted[0]),200);
  await code(r.call('rpc',accepted[0]),429);
  await code(r.call('rpc',accepted[1]),200);
  r.restart();
  await code(r.call('rpc',accepted[2]),429);
  r.advance(40001);
  await code(r.call('rpc',accepted[2]),429);
  await code(r.call('admit',id()),200);
  assert.equal([...r.s.data.values()][0].minute.reduce((n,v)=>n+v[2],0),24);
});
test('conservative rolling minute and day counters survive boundary and restart',async()=>{
  const r=rig({AISN_REMOTE_REQUESTS_PER_MINUTE:'1',AISN_REMOTE_REQUESTS_PER_HOUR:'2',AISN_REMOTE_REQUESTS_PER_DAY:'2',
    AISN_REMOTE_RPC_UNITS_PER_MINUTE:'12',AISN_REMOTE_RPC_UNITS_PER_HOUR:'24',AISN_REMOTE_RPC_UNITS_PER_DAY:'24'},3599999);
  let a=id();await code(r.call('admit',a),200);await code(r.call('rpc',a),200);
  r.advance(60000);r.restart();await code(r.call('admit',id()),429);
  r.advance(1);a=id();await code(r.call('admit',a),200);await code(r.call('rpc',a),200);
  r.advance(86340000-1);r.restart();await code(r.call('admit',id()),429);
  r.advance(1);a=id();await code(r.call('admit',a),200);await code(r.call('rpc',a),200);
  r.advance(60001);await code(r.call('admit',id()),429);
});
test('corrupt durable records and backwards clock never reset quota',async()=>{
  const r=rig();await code(r.call('admit',id()),200);
  r.advance(-1);await code(r.call('admit',id()),503);
  const key=[...r.s.data.keys()][0];r.s.data.set(key,{last:0});
  r.advance(100);await code(r.call('admit',id()),503);
  assert.deepEqual(r.s.data.get(key),{last:0});
});
test('real REST and MCP handler share one weighted allowance and do not forward sensitive input to quota',async()=>{
  const r=rig({AISN_REMOTE_RPC_UNITS_PER_MINUTE:'12'});
  const mock=f.mock({getAccountInfo:f.account(f.system)});
  const w=createCloudflareWorker({rpcFetch:mock.fetcher});
  const transport=new StreamableHTTPClientTransport(new URL(root+'/mcp'),{fetch:(input,init)=>w.fetch(new Request(input,init),r.e)});
  const c=new Client({name:'fixture-secret-client',version:'1'},{versionNegotiation:{mode:'legacy'}});
  try{
    await c.connect(transport);
    const [rest,mcp]=await Promise.all([w.fetch(inspect(),r.e).then(x=>x.json()),c.callTool({name:'inspect',arguments:{schema_version:1,network:DEVNET,target:f.address}}).then(x=>x.structuredContent)]);
    assert.equal([rest,mcp].filter(x=>x.status==='ok').length,1);
    assert.equal([rest,mcp].filter(x=>x.error?.code==='QUOTA_EXHAUSTED').length,1);
    assert.deepEqual(mock.calls.map(x=>x.method),['getGenesisHash','getAccountInfo']);
    for(const call of r.calls){assert.deepEqual(Object.keys(call.body),['id']);assert.match(call.url,/^https:\/\/quota.invalid\/(admit|rpc|dispatch)$/);}
    const saved=JSON.stringify([...r.s.data]);assert.ok(!saved.includes(f.address));assert.ok(!saved.includes('secret'));
    const result=await w.fetch(inspect(),{...r.e,AISN_REMOTE_ADMISSION_ENABLED:'false'});assert.equal(result.status,503);
    assert.equal(mock.calls.length,2);
  }finally{await c.close();}
});
test('RPC kill switch, malformed admission, unavailable DO or ambiguous reservation never call RPC',async()=>{
  const r=rig();let count=0;
  const w=createCloudflareWorker({rpcFetch:async()=>{count++;throw Error('should not run');}});
  await code(w.fetch(inspect(),{...r.e,AISN_REMOTE_RPC_ENABLED:'false'}),503);
  await code(w.fetch(inspect(),{...r.e,AISN_REMOTE_PROVIDER_APPROVED:'false'}),503);
  await code(w.fetch(get('/health'),{...r.e,AISN_REMOTE_RPC_ENABLED:'false'}),200);
  for(const fetcher of [async()=>{throw Error('fixture-secret');},async()=>new Response('{}'),async(url)=>url.endsWith('/admit')?new Response(JSON.stringify({ok:true,expiresAt:Date.now()+30000})):new Response('{}'),async()=>new Response('',{status:429})]){
    const e={...r.e,GATEWAY_QUOTA:{idFromName:()=>1,get:()=>({fetch:fetcher})}};
    const result=await w.fetch(inspect(),e);assert.ok([503,429].includes(result.status));assert.ok(!(await result.text()).includes('fixture-secret'));
  }
  assert.equal(count,0);
});
test('upstream secret echo is suppressed and reservation is not refunded',async()=>{
  const r=rig({AISN_REMOTE_RPC_UNITS_PER_MINUTE:'12'});
  const mock=f.mock({simulateTransaction:{context:{slot:123},value:{err:null,logs:['echo fixture-secret'],unitsConsumed:10}}});
  const w=createCloudflareWorker({rpcFetch:mock.fetcher});
  const request=new Request(root+'/v1/tools/simulate',{method:'POST',headers:{'content-type':'application/json','aisn-data-consent':'public-test-only'},body:JSON.stringify({schema_version:1,network:DEVNET,transaction_base64:f.serialized()})});
  const reply=await w.fetch(request,r.e);
  assert.equal(reply.status,503);assert.ok(!(await reply.text()).includes('fixture-secret'));
  await code(w.fetch(inspect(),r.e),429);
  assert.deepEqual(mock.calls.map(x=>x.method),['getGenesisHash','simulateTransaction']);
});
test('admission timeout and uncertain reservation timeout fail closed without retry', {timeout:6000},async()=>{
  let rpc=0;
  const w=createCloudflareWorker({rpcFetch:async()=>{rpc++;throw Error('unexpected');}});
  for(const hangAt of ['admit','rpc']){
    let calls=[];
    const e={...env,GATEWAY_QUOTA:{idFromName:()=>1,get:()=>({fetch:async url=>{
      const path=url.split('/').at(-1);calls.push(path);
      if(path===hangAt)return new Promise(()=>{});
      return new Response(JSON.stringify({ok:true,expiresAt:Date.now()+30000}));
    }})}};
    await code(w.fetch(inspect(),e),503);
    assert.deepEqual(calls,hangAt==='admit'?['admit']:['admit','rpc']);
  }
  assert.equal(rpc,0);
});
test('hard 90 percent ceiling, hourly and rolling 31 day budgets survive restart',async()=>{
  assert.equal(quotaConfig({...env,AISN_REMOTE_RPC_UNITS_PER_31_DAYS:'900001'}),null);
  assert.equal(quotaConfig({...env,AISN_REMOTE_RPC_DISPATCH_PER_2_SECONDS:'9'}),null);
  const r=rig({AISN_REMOTE_REQUESTS_PER_MINUTE:'1',AISN_REMOTE_REQUESTS_PER_HOUR:'1',AISN_REMOTE_REQUESTS_PER_DAY:'2',AISN_REMOTE_REQUESTS_PER_31_DAYS:'2',
    AISN_REMOTE_RPC_UNITS_PER_MINUTE:'12',AISN_REMOTE_RPC_UNITS_PER_HOUR:'12',AISN_REMOTE_RPC_UNITS_PER_DAY:'24',AISN_REMOTE_RPC_UNITS_PER_31_DAYS:'24'},299999);
  let a=id();await code(r.call('admit',a),200);await code(r.call('rpc',a),200);
  r.advance(60001);await code(r.call('admit',id()),429);
  r.advance(3540000);a=id();await code(r.call('admit',a),200);await code(r.call('rpc',a),200);
  r.advance(2*86400000);r.restart();await code(r.call('admit',id()),429);
  r.advance(30*86400000);a=id();await code(r.call('admit',a),200);await code(r.call('rpc',a),200);
});
test('global paced dispatch is durable, per lease four calls maximum, no reservation bypass',async()=>{
  const r=rig({AISN_REMOTE_RPC_UNITS_PER_MINUTE:'48',AISN_REMOTE_RPC_UNITS_PER_HOUR:'48'},100000);
  const a=id(),b=id(),c=id();
  for(const x of [a,b,c])await code(r.call('admit',x),200);
  await code(r.call('dispatch',a),429);
  for(const x of [a,b,c])await code(r.call('rpc',x),200);
  const statuses=await Promise.all([...Array(4).fill(a),...Array(4).fill(b),c].map(async x=>(await r.call('dispatch',x)).status));
  assert.equal(statuses.filter(x=>x===200).length,8);
  r.restart();await code(r.call('dispatch',c),429);
  r.advance(2099);await code(r.call('dispatch',c),429);
  r.advance(1);await code(r.call('dispatch',c),200);
  await code(r.call('dispatch',a),429);
});
test('per-call denial prevents upstream even after reservation',async()=>{
  const r=rig({AISN_REMOTE_RPC_DISPATCH_PER_2_SECONDS:'1'});
  const mock=f.mock({getAccountInfo:f.account(f.system)});
  const w=createCloudflareWorker({rpcFetch:mock.fetcher});
  const result=await w.fetch(inspect(),r.e);
  assert.equal(result.status,429);assert.equal((await result.json()).error.code,'QUOTA_EXHAUSTED');
  assert.deepEqual(mock.calls.map(c=>c.method),['getGenesisHash']);
});
const publicEnv={AISN_REMOTE_RPC_MODE:'auto',AISN_REMOTE_PUBLIC_ENABLED:'true',AISN_REMOTE_PUBLIC_APPROVED:'true',
  AISN_REMOTE_PUBLIC_REQUESTS_PER_MINUTE:'12',AISN_REMOTE_PUBLIC_REQUESTS_PER_HOUR:'120',AISN_REMOTE_PUBLIC_REQUESTS_PER_DAY:'500',AISN_REMOTE_PUBLIC_REQUESTS_PER_31_DAYS:'10000',
  AISN_REMOTE_PUBLIC_RPC_UNITS_PER_MINUTE:'40',AISN_REMOTE_PUBLIC_RPC_UNITS_PER_HOUR:'160',AISN_REMOTE_PUBLIC_RPC_UNITS_PER_DAY:'1000',AISN_REMOTE_PUBLIC_RPC_UNITS_PER_31_DAYS:'20000',
  AISN_REMOTE_PUBLIC_RPC_UNIT_WEIGHT:'1',AISN_REMOTE_PUBLIC_RPC_DISPATCH_PER_3_SECONDS:'4',AISN_REMOTE_PUBLIC_MAX_CONCURRENT:'8'};
const PUBLIC_URL='https://api.devnet.solana.com/';
test('public Devnet operator mode has its own budget, global admission and no Helius secret or spend',async()=>{
  const r=rig({...publicEnv,AISN_REMOTE_RPC_MODE:'public-devnet',AISN_REMOTE_PROVIDER_APPROVED:'false'});
  const mock=f.mock({getAccountInfo:f.account(f.system)});const w=createCloudflareWorker({rpcFetch:mock.fetcher});
  const result=await w.fetch(inspect(),r.e);assert.equal(result.status,200);assert.equal((await result.json()).status,'ok');
  assert.deepEqual(mock.calls.map(c=>c.url),[PUBLIC_URL,PUBLIC_URL]);
  assert.equal([...r.s.data.values()][0].month[0][2],0);
  assert.equal([...r.publicStore.data.values()][0].month[0][2],4);
  await code(w.fetch(inspect(),{...r.e,AISN_REMOTE_PUBLIC_APPROVED:'false'}),503);
  assert.equal(mock.calls.length,2);
});
test('auto switches only after first genesis explicit upstream outage and reports both attempts',async()=>{
  const r=rig(publicEnv),mock=f.mock({getAccountInfo:f.account(f.system)}),trace=[];
  const w=createCloudflareWorker({rpcFetch:async(url,init)=>{const p=JSON.parse(init.body);trace.push([url,p.method]);return url===env.AISN_REMOTE_RPC_URL?new Response('',{status:503}):mock.fetcher(url,init);}});
  const response=await w.fetch(inspect(),r.e);assert.equal(response.status,200);
  const result=await response.json();assert.equal(result.status,'partial');assert.ok(result.warnings.includes('RPC_PROVIDER_FALLBACK'));assert.equal(result.usage.rpc_calls,3);
  assert.deepEqual(trace,[[env.AISN_REMOTE_RPC_URL,'getGenesisHash'],[PUBLIC_URL,'getGenesisHash'],[PUBLIC_URL,'getAccountInfo']]);
  assert.equal([...r.s.data.values()][0].month[0][2],12);assert.equal([...r.publicStore.data.values()][0].month[0][2],4);
  assert.ok(!JSON.stringify(result).includes('fixture-secret'));
});
test('no fallback on provider rate limit, redirect, wrong genesis, ambiguous failure, later fault or quota exhaustion',async()=>{
  for(const mode of ['429','redirect','wrong','throw','later','quota']){
    const r=rig({...publicEnv,...(mode==='quota'?{AISN_REMOTE_RPC_UNITS_PER_MINUTE:'12'}:{})});
    const trace=[],mock=f.mock({getAccountInfo:f.account(f.system)});
    const w=createCloudflareWorker({rpcFetch:async(url,init)=>{
      trace.push(url);const method=JSON.parse(init.body).method;
      if(mode==='429')return new Response('',{status:429});
      if(mode==='redirect')return new Response('',{status:302,headers:{location:'https://forbidden.invalid'}});
      if(mode==='wrong')return Response.json({jsonrpc:'2.0',id:1,result:'wrong'});
      if(mode==='throw')throw Error('ambiguous');
      if(mode==='later'&&method!=='getGenesisHash')return new Response('',{status:503});
      return mock.fetcher(url,init);
    }});
    const result=await w.fetch(inspect(),r.e);
    if(mode==='quota'){assert.equal(result.status,200);await code(w.fetch(inspect(),r.e),429);}
    else assert.equal((await result.json()).status,'error',mode);
    assert.ok(trace.every(u=>u===env.AISN_REMOTE_RPC_URL),mode);
    assert.equal(r.publicStore.data.size,0,mode);
  }
});

const ankrKey='fixture-ankr-private-key-123';
const ankrUrl='https://rpc.ankr.com/solana_devnet/'+ankrKey;
const ankrEnv={AISN_REMOTE_RPC_MODE:'ankr',AISN_REMOTE_ANKR_ENABLED:'true',AISN_REMOTE_ANKR_APPROVED:'true',
  AISN_REMOTE_ANKR_RPC_KEY:ankrKey,AISN_REMOTE_PROVIDER_APPROVED:'false',
  AISN_REMOTE_ANKR_REQUESTS_PER_MINUTE:'12',AISN_REMOTE_ANKR_REQUESTS_PER_HOUR:'120',AISN_REMOTE_ANKR_REQUESTS_PER_DAY:'500',AISN_REMOTE_ANKR_REQUESTS_PER_31_DAYS:'10000',
  AISN_REMOTE_ANKR_RPC_UNITS_PER_MINUTE:'4',AISN_REMOTE_ANKR_RPC_UNITS_PER_HOUR:'160',AISN_REMOTE_ANKR_RPC_UNITS_PER_DAY:'1000',AISN_REMOTE_ANKR_RPC_UNITS_PER_31_DAYS:'20000',
  AISN_REMOTE_ANKR_RPC_UNIT_WEIGHT:'1',AISN_REMOTE_ANKR_RPC_DISPATCH_PER_3_SECONDS:'4',AISN_REMOTE_ANKR_MAX_CONCURRENT:'8'};
test('Ankr independent durable budget, global admission, telemetry and no fallback',async()=>{
  const points=[],r=rig({...publicEnv,...ankrEnv,AISN_OBS_TELEMETRY_ENABLED:'true',AISN_OBSERVATIONS:{writeDataPoint:p=>points.push(p)}});
  const mock=f.mock({getAccountInfo:f.account(f.system)});const w=createCloudflareWorker({rpcFetch:async(url,init)=>{
    assert.deepEqual(init.headers,{'content-type':'application/json'});assert.equal(init.redirect,'error');
    return mock.fetcher(url,init);
  }});
  const h=await (await w.fetch(get('/health'),r.e)).json();
  assert.equal(h.rpc_route,'ankr');assert.equal(h.rpc_ready,true);assert.equal(h.public_backup_ready,false);
  const x=await w.fetch(inspect(),r.e);assert.equal(x.status,200);assert.equal((await x.json()).status,'ok');
  assert.deepEqual(mock.calls.map(c=>[c.url,c.method]),[[ankrUrl,'getGenesisHash'],[ankrUrl,'getAccountInfo']]);
  assert.equal(r.s.data.get('budget-v1').month[0][2],0);
  assert.equal(r.publicStore.data.size,0);
  assert.equal(r.ankrStore.data.get('ankr-budget-v1').month[0][2],4);
  assert.deepEqual(points.filter(p=>p.blobs[7]==='rpc_dispatched').map(p=>p.blobs.slice(10,12)),[['ankr','getGenesisHash'],['ankr','getAccountInfo']]);
  assert(!JSON.stringify(points).includes(ankrKey));
  assert(!JSON.stringify(r.calls).includes(ankrKey));
  r.restart();await code(w.fetch(inspect(),r.e),429);assert.equal(mock.calls.length,2);
});
test('Ankr explicit approval, key, valid quotas and fixed endpoint are mandatory',async()=>{
  assert.equal(quotaConfig({...env,...ankrEnv,AISN_REMOTE_ANKR_RPC_UNITS_PER_31_DAYS:'20001'},'ankr'),null);
  assert.equal(quotaConfig({...env,...ankrEnv,AISN_REMOTE_ANKR_RPC_UNIT_WEIGHT:'2'},'ankr'),null);
  assert.equal(quotaConfig({...env,...ankrEnv,AISN_REMOTE_ANKR_RPC_DISPATCH_PER_3_SECONDS:'5'},'ankr'),null);
  for(const override of [{AISN_REMOTE_ANKR_ENABLED:'false'},{AISN_REMOTE_ANKR_APPROVED:'false'},{AISN_REMOTE_ANKR_RPC_KEY:undefined},{AISN_REMOTE_ANKR_RPC_KEY:'evil/path'},{AISN_REMOTE_ANKR_RPC_KEY:'https://evil.invalid'},{AISN_REMOTE_ANKR_RPC_UNITS_PER_MINUTE:'0'},{AISN_REMOTE_RPC_ENABLED:'false'}]){
    const r=rig({...ankrEnv,...override});const w=createCloudflareWorker({rpcFetch:async()=>assert.fail('unexpected RPC')});
    const h=await (await w.fetch(get('/health'),r.e)).json();assert.equal(h.rpc_ready,false);assert.equal(h.rpc_route,null);
    await code(w.fetch(inspect(),r.e),503);
    assert.equal(r.ankrStore.data.size,0);
  }
});
test('Ankr failure never falls back to Helius/public, and does not leak secret',async()=>{
  for(const response of [()=>new Response('',{status:403}),()=>new Response('',{status:429}),()=>new Response('',{status:503}),()=>new Response('',{status:302,headers:{location:'https://evil.invalid'}}),()=>Response.json({jsonrpc:'2.0',id:1,result:'wrong-genesis'}),()=>{throw Error(ankrKey)}]){
    const r=rig({...publicEnv,...ankrEnv,AISN_REMOTE_PROVIDER_APPROVED:'true'});let n=0;
    const w=createCloudflareWorker({rpcFetch:async(url)=>{assert.equal(url,ankrUrl);n++;return response()}});
    const result=await w.fetch(inspect(),r.e);const data=await result.text();
    assert.equal(JSON.parse(data).status,'error');assert(!data.includes(ankrKey));assert.equal(n,1);
    assert.equal(r.publicStore.data.size,0);assert.equal(r.s.data.get('budget-v1').month[0][2],0);
  }
});
test('Ankr secret echo in simulation result is blocked',async()=>{
  const r=rig(ankrEnv);
  const mock=f.mock({simulateTransaction:{context:{slot:123},value:{err:null,logs:['echo '+ankrKey],unitsConsumed:10}}});
  const w=createCloudflareWorker({rpcFetch:mock.fetcher});
  const request=new Request(root+'/v1/tools/simulate',{method:'POST',headers:{'content-type':'application/json','aisn-data-consent':'public-test-only'},body:JSON.stringify({schema_version:1,network:DEVNET,transaction_base64:f.serialized()})});
  const response=await w.fetch(request,r.e);assert.equal(response.status,503);assert(!(await response.text()).includes(ankrKey));
  assert.equal(mock.calls.length,2);
});
for(const era of ['legacy','modern'])test('Ankr '+era+' actual MCP read-only tool routes and records provider',async()=>{
  const points=[],r=rig({...ankrEnv,AISN_OBS_TELEMETRY_ENABLED:'true',AISN_OBSERVATIONS:{writeDataPoint:p=>points.push(p)}});
  const mock=f.mock({getAccountInfo:f.account(f.system)}),w=createCloudflareWorker({rpcFetch:mock.fetcher});
  const transport=new StreamableHTTPClientTransport(new URL(root+'/mcp'),{fetch:(input,init)=>w.fetch(new Request(input,init),r.e)});
  const c=new Client({name:'fixture',version:'1'},{versionNegotiation:{mode:era==='modern'?{pin:'2026-07-28'}:'legacy'}});
  try{
    await c.connect(transport);
    const p=await c.callTool({name:'protocol_info',arguments:{schema_version:1,network:DEVNET}});assert.equal(p.structuredContent.status,'ok');assert.equal(mock.calls.length,0);
    const x=await c.callTool({name:'inspect',arguments:{schema_version:1,network:DEVNET,target:f.address}});assert.equal(x.structuredContent.status,'ok');assert.equal(x.structuredContent.usage.rpc_calls,2);
    assert.deepEqual(mock.calls.map(c=>c.url),[ankrUrl,ankrUrl]);
  }finally{await c.close();}
  assert.deepEqual(points.filter(p=>p.blobs[7]==='rpc_dispatched').map(p=>p.blobs[10]),['ankr','ankr']);
  assert(!JSON.stringify(points).includes(ankrKey));
});
