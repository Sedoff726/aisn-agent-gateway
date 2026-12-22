import test from 'node:test';
import assert from 'node:assert/strict';
import {createGatewayTelemetry,SCHEMA} from '../packages/telemetry/operation.mjs';
const uuid='aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const fixture=(options={})=>{
 const points=[];let time=100;
 const telemetry=createGatewayTelemetry({enabled:true,binding:{writeDataPoint:p=>points.push(p)},clock:()=>time,randomId:()=>uuid,...options});
 return {points,telemetry,tick:ms=>{time+=ms}};
};
const row=p=>Object.fromEntries(['schema','module','worker','version','network','operation','transport','stage','outcome','reason','provider','method','classification','invocation'].map((k,i)=>[k,p.blobs[i]]));
test('disabled by default: no sink or ID accessed',()=>{
 const t=createGatewayTelemetry({binding:{get writeDataPoint(){throw Error('should not be read')}},randomId(){throw Error('should not be called')}});
 assert.equal(t.begin('inspect','rest').finish('completed'),false);
 assert.equal(t.control('health','rest','completed'),false);
});
test('zero RPC protocol_info counts a single completed tool, not RPC',()=>{
 const f=fixture();const op=f.telemetry.begin('protocol_info','mcp');
 assert.equal(op.dispatch('helius','getGenesisHash'),false);f.tick(12);
 assert.equal(op.finish('completed'),true);assert.equal(op.finish('completed'),false);
 assert.deepEqual(f.points.map(p=>row(p).stage),['operation_started','operation_finished']);
 assert.deepEqual(f.points[1].doubles,[12,0,-1]);assert.equal(row(f.points[1]).outcome,'completed');
});
test('actual RPC dispatches including fallback; one terminal outcome, no double count',()=>{
 const f=fixture();const op=f.telemetry.begin('inspect','rest');
 op.dispatch('helius','getGenesisHash');f.tick(4);
 op.dispatch('public-devnet','getGenesisHash');op.dispatch('public-devnet','getAccountInfo');f.tick(5);
 op.finish('partial','RPC_UNAVAILABLE');
 assert.deepEqual(f.points.map(p=>row(p).stage),['operation_started','rpc_dispatched','rpc_dispatched','rpc_dispatched','operation_finished']);
 assert.equal(f.points.filter(p=>row(p).stage==='rpc_dispatched').length,3);
 assert.deepEqual(f.points.at(-1).doubles,[9,3,-1]);assert.equal(row(f.points.at(-1)).outcome,'partial');
 assert(f.points.every(p=>row(p).invocation===uuid));
 assert.equal(op.dispatch('helius','getAccountInfo'),false);
});
test('control metadata distinct from operation events and server-selected classification',()=>{
 const f=fixture({controlled:true});assert.equal(f.telemetry.control('mcp_tools_list','mcp','completed'),true);
 assert.equal(row(f.points[0]).stage,'control_finished');assert.equal(row(f.points[0]).classification,'controlled');
 assert.equal(f.telemetry.control('tools/call','mcp','completed'),false);
});
test('denial/failure not conflated with completion; missing terminal stays open',()=>{
 const f=fixture();f.telemetry.begin('inspect','mcp').finish('denied','QUOTA_EXHAUSTED');
 f.telemetry.begin('discover','rest').finish('failed','RPC_UNAVAILABLE');
 f.telemetry.begin('verify_self_test','rest');
 assert.deepEqual(f.points.filter(p=>row(p).stage==='operation_finished').map(p=>row(p).outcome),['denied','failed']);
 assert.equal(f.points.filter(p=>row(p).stage==='operation_started').length,3);
});
test('strict vocabulary: rejects unknown names, methods, providers and maps raw reasons',()=>{
 const f=fixture(),secret='Bearer PRIVATE_PROMPT https://rpc.example/?api-key=SECRET';
 assert.equal(f.telemetry.begin(secret,'rest').finish('completed'),false);
 assert.equal(f.telemetry.begin('inspect',secret).finish('completed'),false);
 const op=f.telemetry.begin('inspect','rest');
 assert.equal(op.dispatch(secret,'getAccountInfo'),false);assert.equal(op.dispatch('helius',secret),false);
 op.finish(secret,secret);assert.equal(row(f.points.at(-1)).outcome,'unknown');
 assert.equal(row(f.points.at(-1)).reason,'UNCLASSIFIED_REASON');assert(!JSON.stringify(f.points).includes(secret));
 assert(!JSON.stringify(f.points).includes('PRIVATE_PROMPT'));
 assert(f.points.every(p=>p.blobs[0]===SCHEMA&&p.blobs.length===18&&p.doubles.length===3&&p.indexes.length===1));
});
test('binding outage and invalid internal IDs never throw or retry',()=>{
 let writes=0;const f=fixture({binding:{writeDataPoint(){writes++;throw Error('SECRET')}}});
 const o=f.telemetry.begin('inspect','rest');assert.equal(o.dispatch('helius','getAccountInfo'),false);
 assert.equal(o.finish('failed','RPC_UNAVAILABLE'),false);assert.equal(o.finish('failed'),false);assert.equal(writes,3);
 const bad=fixture({randomId:()=> 'secret'});assert.equal(bad.telemetry.begin('inspect','rest').finish('completed'),false);assert.equal(bad.points.length,0);
});
test('durations and number of actual dispatch observations bounded',()=>{
 const f=fixture();const o=f.telemetry.begin('inspect','rest');
 for(let i=0;i<8;i++)assert.equal(o.dispatch('helius','getAccountInfo'),true);
 assert.equal(o.dispatch('helius','getAccountInfo'),false);f.tick(9999999);o.finish('failed','INTERNAL_ERROR');
 assert.deepEqual(f.points.at(-1).doubles,[300000,8,-1]);assert.equal(f.points.length,10);
});
test('default ID is independently generated, distinct per operation',()=>{
 const f=fixture({randomId:()=>crypto.randomUUID()});
 f.telemetry.begin('inspect','rest').finish('completed');f.telemetry.begin('inspect','rest').finish('completed');
 assert.notEqual(row(f.points[0]).invocation,row(f.points[2]).invocation);
});
test('unavailable monotonic clock is explicitly unknown and cannot block the operation',()=>{
 const f=fixture({clock(){throw Error('clock unavailable')}});
 f.telemetry.begin('inspect','rest').finish('failed','RPC_UNAVAILABLE');
 assert.equal(f.points.at(-1).doubles[0],-1);
});

test('bounded sampling key separates operations, stages, outcomes and classification; no UUID',()=>{
 const f=fixture(),c=fixture({controlled:true});
 f.telemetry.begin('inspect','rest').finish('completed');
 f.telemetry.begin('inspect','rest').finish('failed','RPC_UNAVAILABLE');
 f.telemetry.begin('inspect','mcp').finish('completed');
 f.telemetry.begin('discover','rest').finish('completed');
 c.telemetry.begin('inspect','rest').finish('completed');
 assert.equal(f.points[0].indexes[0],f.points[2].indexes[0]);
 assert.equal(new Set([...f.points,...c.points].map(p=>p.indexes[0])).size,9);
 for(const p of [...f.points,...c.points]){
  assert.equal(p.indexes.length,1);assert(p.indexes[0].startsWith('aisn-remote-gateway|'));
  assert(Buffer.byteLength(p.indexes[0])<=96);assert(!p.indexes[0].includes(uuid));
 }
});
test('every allowlisted operation and control sampling key fits the 96-byte index limit',()=>{
 const f=fixture(),ops=['protocol_info','inspect','discover','simulate','build_self_test','verify_self_test','prepare_feedback'],control=['health','capabilities','mcp_initialize','mcp_tools_list','mcp_other','mcp_unrecognized_tool','unknown_route'];
 for(const t of ['rest','mcp']){
  for(const o of ops)for(const status of ['completed','partial','denied','failed','unknown'])f.telemetry.begin(o,t).finish(status);
  for(const o of control)for(const status of ['completed','denied','failed','unknown'])f.telemetry.control(o,t,status);
 }
 assert(f.points.every(p=>Buffer.byteLength(p.indexes[0])<=96));
});

test('attribution is closed-vocabulary, reads just two names and never runs when disabled',()=>{
 const seen=[];const headers={get(k){seen.push(k);return {'AISN-Client':'aisn-lite','AISN-Client-Version':'0.1.2'}[k];}};
 const off=fixture({enabled:false,headers});off.telemetry.control('health','rest','completed');
 assert.deepEqual(seen,[]);const on=fixture({headers});on.tick(17);
 on.telemetry.control('health','rest','completed');
 assert.deepEqual(seen,['AISN-Client','AISN-Client-Version']);
 assert.deepEqual(on.points[0].blobs.slice(14),['aisn-attribution-v1','aisn-lite','0.1.2','recognized']);
 assert.deepEqual(on.points[0].doubles,[0,0,17]);
 for(const [client,version,expected] of [
  [null,null,['unknown','unknown','absent']], ['aisn-lite',null,['aisn-lite','unknown','unrecognized']],
  [null,'0.1.2',['unknown','unknown','unrecognized']], ['', '',['unknown','unknown','unrecognized']],
  ['aisn-lite','0.1.3',['aisn-lite','unknown','unrecognized']], ['AISN-LITE','0.1.2',['unknown','unknown','unrecognized']],
  ['aisn-lite','x'.repeat(2048),['aisn-lite','unknown','unrecognized']],['x'.repeat(2048),'0.1.2',['unknown','unknown','unrecognized']],
  ['aisn-lite, aisn-lite','0.1.2',['unknown','unknown','unrecognized']],['aisn-lite','0.1.2, 0.1.2',['aisn-lite','unknown','unrecognized']]
 ]){
  const f=fixture({headers:{get:k=>k==='AISN-Client'?client:version}});
  f.telemetry.begin('inspect','rest').finish('completed');
  for(const p of f.points)assert.deepEqual(p.blobs.slice(15),expected);
 }
 const broken=fixture({headers:{get(){throw Error('DO_NOT_EMIT');}}});broken.telemetry.control('health','rest','completed');
 assert.deepEqual(broken.points[0].blobs.slice(15),['unknown','unknown','unrecognized']);
 assert(!JSON.stringify(broken.points).includes('DO_NOT_EMIT'));
});

test('Ankr provider remains allowed with the original v1 field positions',()=>{
 const f=fixture({headers:new Headers({'AISN-Client':'aisn-lite','AISN-Client-Version':'0.1.2'})});
 const op=f.telemetry.begin('inspect','rest');
 assert.equal(op.dispatch('ankr','getGenesisHash'),true);
 assert.equal(op.dispatch('ankr','getAccountInfo'),true);
 op.finish('partial','RPC_UNAVAILABLE');
 assert.deepEqual(f.points.filter(p=>row(p).stage==='rpc_dispatched').map(p=>row(p).provider),['ankr','ankr']);
 assert(f.points.every(p=>p.blobs[14]==='aisn-attribution-v1'));
 assert.equal(f.points.at(-1).doubles[1],2);
});
