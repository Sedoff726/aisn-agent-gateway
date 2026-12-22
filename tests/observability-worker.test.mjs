import test from 'node:test';
import assert from 'node:assert/strict';
import {Client,StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {createRemoteHandler} from '../packages/remote/worker.mjs';
import {DEVNET} from '../packages/sdk/dist/index.js';
import * as f from './fixtures/rpc.mjs';

const root='https://aisn-remote-gateway.invalid',envBase={AISN_REMOTE_HOST:new URL(root).host,AISN_REMOTE_RPC_ENABLED:'true',AISN_REMOTE_PROVIDER_APPROVED:'true',AISN_REMOTE_RPC_URL:'https://devnet.helius-rpc.com/?api-key=fixture-secret'};
const req=(path,init)=>new Request(root+path,init);
const post=(op,args={},headers={})=>req('/v1/tools/'+op,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify({schema_version:1,network:DEVNET,...args})});
const stage=(p)=>p.blobs[7],op=(p)=>p.blobs[5],outcome=(p)=>p.blobs[8],reason=(p)=>p.blobs[9];
const finished=points=>points.filter(p=>stage(p)==='operation_finished');
const dispatches=points=>points.filter(p=>stage(p)==='rpc_dispatched');
function rig({routes={},options={},overrides={},sink}={}){
 const points=[],mock=f.mock({getAccountInfo:f.account(f.system),...routes}),reserves=[];
 const handler=createRemoteHandler({rpcFetch:mock.fetcher,reserve:async n=>{reserves.push(n);return true},...options});
 const env={...envBase,AISN_OBS_TELEMETRY_ENABLED:'true',AISN_OBSERVATIONS:sink??{writeDataPoint:p=>points.push(p)},...overrides};
 return {points,mock,reserves,handler,env,call:(r)=>handler(r,env)};
}
test('real REST worker: discovery separated, protocol_info zero RPC, inspect observes actual upstream methods, no secrets',async()=>{
 const r=rig();
 assert.equal((await r.call(req('/health'))).status,200);
 assert.equal((await r.call(req('/v1/capabilities'))).status,200);
 assert.equal((await (await r.call(post('protocol_info'))).json()).status,'ok');
 const v=await (await r.call(post('inspect',{target:f.address},{authorization:'Bearer PRIVATE_CANARY','x-aisn-control':'controlled'}))).json();assert.equal(v.status,'ok');
 assert.deepEqual(r.points.filter(p=>stage(p)==='control_finished').map(op),['health','capabilities']);
 assert.deepEqual(finished(r.points).map(p=>[op(p),outcome(p),p.doubles[1]]),[['protocol_info','completed',0],['inspect','completed',2]]);
 assert.deepEqual(dispatches(r.points).map(p=>p.blobs[11]),r.mock.calls.map(x=>x.method));
 assert.deepEqual(r.reserves,[4]);assert(r.points.every(p=>p.blobs[12]==='unclassified'));
 const raw=JSON.stringify(r.points);for(const secret of ['PRIVATE_CANARY','fixture-secret',f.address])assert(!raw.includes(secret));
});
test('actual denial before dispatch, invalid input and application error inside HTTP 200',async()=>{
 const r=rig({routes:{getGenesisHash:new Response('',{status:503})}});
 assert.equal((await r.call(post('simulate',{transaction_base64:'not allowed'}))).status,403);
 assert.equal((await r.call(post('inspect',{target:'not-a-key'}))).status,200);
 const resp=await r.call(post('inspect',{target:f.address}));assert.equal(resp.status,200);assert.equal((await resp.json()).status,'error');
 assert.deepEqual(finished(r.points).map(p=>[outcome(p),reason(p),p.doubles[1]]),[['denied','DATA_CONSENT_REQUIRED',0],['denied','INVALID_INPUT',0],['failed','RPC_UNAVAILABLE',1]]);
 assert.equal(dispatches(r.points).length,1);
});
test('actual dispatch guard denial is not a reserved RPC call; early global denial is recorded',async()=>{
 let n=0;const r=rig({options:{admit:async()=>({expiresAt:Date.now()+40000,reserve:async()=>true,dispatch:async()=>++n===1})}});
 const resp=await r.call(post('inspect',{target:f.address}));assert.equal(resp.status,429);assert.equal(r.mock.calls.length,1);assert.equal(dispatches(r.points).length,1);
 assert.deepEqual(finished(r.points).map(p=>[outcome(p),reason(p),p.doubles[1]]),[['denied','QUOTA_EXHAUSTED',1]]);
 const blocked=rig({options:{admit:async()=>false}});
 assert.equal((await blocked.call(post('inspect',{target:f.address}))).status,429);
 assert.deepEqual(finished(blocked.points).map(p=>[outcome(p),reason(p),p.doubles[1]]),[['denied','QUOTA_EXHAUSTED',0]]);
});
test('provider fallback logs both routes and the true count, not reservations',async()=>{
 const trace=[];let n=0;
 const lease=()=>({expiresAt:Date.now()+40000,reserve:async()=>true,dispatch:async()=>true});
 const mock=f.mock({getAccountInfo:f.account(f.system)});
 const r=rig({options:{admit:async()=>({...lease(),publicLease:async()=>lease()}),rpcFetch:async(url,init)=>{trace.push(JSON.parse(init.body).method);return ++n===1?new Response('',{status:503}):mock.fetcher(url,init);}},overrides:{
 AISN_REMOTE_RPC_MODE:'auto',AISN_REMOTE_ADMISSION_ENABLED:'true',AISN_REMOTE_PUBLIC_ENABLED:'true',AISN_REMOTE_PUBLIC_APPROVED:'true',
 AISN_REMOTE_PUBLIC_REQUESTS_PER_MINUTE:'12',AISN_REMOTE_PUBLIC_REQUESTS_PER_HOUR:'120',AISN_REMOTE_PUBLIC_REQUESTS_PER_DAY:'500',AISN_REMOTE_PUBLIC_REQUESTS_PER_31_DAYS:'10000',
 AISN_REMOTE_PUBLIC_RPC_UNITS_PER_MINUTE:'40',AISN_REMOTE_PUBLIC_RPC_UNITS_PER_HOUR:'160',AISN_REMOTE_PUBLIC_RPC_UNITS_PER_DAY:'1000',AISN_REMOTE_PUBLIC_RPC_UNITS_PER_31_DAYS:'20000',
 AISN_REMOTE_PUBLIC_RPC_UNIT_WEIGHT:'1',AISN_REMOTE_PUBLIC_RPC_DISPATCH_PER_3_SECONDS:'4',AISN_REMOTE_PUBLIC_MAX_CONCURRENT:'8'}});
 const result=await (await r.call(post('inspect',{target:f.address}))).json();assert.equal(result.status,'partial');
 assert.deepEqual(dispatches(r.points).map(p=>[p.blobs[10],p.blobs[11]]),[['helius','getGenesisHash'],['public-devnet','getGenesisHash'],['public-devnet','getAccountInfo']]);
 assert.equal(finished(r.points)[0].doubles[1],3);assert.equal(trace.length,3);
});
for(const era of ['legacy','modern']) test('actual '+era+' MCP SDK: list not tool; tool terminal counted once',async()=>{
 const r=rig({options:{telemetryControlled:true}});
 const transport=new StreamableHTTPClientTransport(new URL(root+'/mcp'),{fetch:async(input,init)=>r.call(new Request(input,init))});
 const c=new Client({name:'offline-test',version:'1'},{versionNegotiation:{mode:era==='modern'?{pin:'2026-07-28'}:'legacy'}});
 try{
  await c.connect(transport);await c.listTools();
  const p=await c.callTool({name:'protocol_info',arguments:{schema_version:1,network:DEVNET}});assert.equal(p.structuredContent.status,'ok');
  const v=await c.callTool({name:'inspect',arguments:{schema_version:1,network:DEVNET,target:f.address}});assert.equal(v.structuredContent.status,'ok');
 }finally{await c.close()}
 assert.equal(r.points.filter(p=>stage(p)==='control_finished'&&op(p)==='mcp_tools_list'&&outcome(p)==='completed').length,1);
 assert.deepEqual(finished(r.points).map(p=>[op(p),outcome(p),p.doubles[1]]),[['protocol_info','completed',0],['inspect','completed',2]]);
 assert.equal(dispatches(r.points).length,2);
 assert(r.points.every(p=>p.blobs[12]==='controlled'));
});
test('disabled and throwing sink preserve actual response and RPC count',async()=>{
 const sink={writeDataPoint(){throw Error('private sink error')}};
 for(const options of [{overrides:{AISN_OBS_TELEMETRY_ENABLED:'false'}},{sink},{overrides:{AISN_OBSERVATIONS:undefined}}]){
  const r=rig(options);const res=await r.call(post('inspect',{target:f.address}));
  assert.equal(res.status,200);const data=await res.json();assert.equal(data.status,'ok');assert.equal(r.mock.calls.length,2);assert.equal(r.points.length,0);
 }
});

test('client attribution never changes response, admission, provider or dispatch',async()=>{
 const saw=[];
 for(const headers of [{},{'AISN-Client':'aisn-lite','AISN-Client-Version':'0.1.2'},{'AISN-Client':'private-canary','AISN-Client-Version':'arbitrary'}]){
   const r=rig();const response=await r.call(post('inspect',{target:f.address},headers));const body=await response.json();
   assert.equal(response.status,200);assert.equal(body.status,'ok');assert.deepEqual(r.reserves,[4]);
   saw.push({body:{...body,usage:{...body.usage,elapsed_ms:0}},calls:r.mock.calls.map(x=>x.method),base:r.points.map(p=>p.blobs.slice(0,13))});
   assert(!JSON.stringify(r.points).includes('private-canary'));
   assert.deepEqual(r.points[0].blobs.slice(14),headers['AISN-Client']==='aisn-lite'?['aisn-attribution-v1','aisn-lite','0.1.2','recognized']:headers['AISN-Client']?['aisn-attribution-v1','unknown','unknown','unrecognized']:['aisn-attribution-v1','unknown','unknown','absent']);
 }
 assert.deepEqual(saw[0],saw[1]);assert.deepEqual(saw[0],saw[2]);
});
