import test from 'node:test';
import assert from 'node:assert/strict';
import {Gateway, MAINNET, MAINNET_GENESIS} from '../packages/sdk/dist/index.js';
import {inspectUnsignedSimulationWire} from '../packages/sdk/dist/mn02-simulate.js';
import {isMainnetLocalDomainResponse,isMainnetLocalRequest} from '../packages/transport/mainnet-local-contract.mjs';
import {mock} from './fixtures/rpc.mjs';
import fixture from './fixtures/mn02-simulation-kit8.json' with {type:'json'};

const req=transaction_base64=>({network:MAINNET,schema_version:1,transaction_base64});
const options={allowSimulation:true};
const raw=label=>Buffer.from(fixture.vectors.find(v=>v.label===label).base64,'base64');
const b64=x=>Buffer.from(x).toString('base64');
const base=req(b64(raw('1-normal')));
const valid=value=>({context:{slot:42},value:{err:null,logs:[],unitsConsumed:987,...value}});
const run=async (request,{value=valid({}),genesis=MAINNET_GENESIS,...overrides}={})=>{
  const {calls,fetcher}=mock({getGenesisHash:genesis,simulateTransaction:value});
  const gateway=new Gateway({network:MAINNET,rpcUrl:'https://synthetic.invalid',fetcher,mainnetLocal:true,allowMainnetSimulation:true,...overrides});
  return {calls,body:await gateway.run('simulate',request)};
};
test('MN02 simulation accepts 21 independent Kit 8 unsigned wire vectors (legacy/v0 ≤1232, v1 ≤4096, all valid v1 masks)',async()=>{
  assert.equal(fixture.vectors.length,21);
  const masks=new Set();
  for(const {label,version,base64} of fixture.vectors){
    const bytes=Buffer.from(base64,'base64');if(version===1)masks.add(bytes.readUInt32LE(4));
    assert.deepEqual(inspectUnsignedSimulationWire(base64),{version,bytes:bytes.length});
    if(label.endsWith('-maximum'))assert.equal(bytes.length,version===1?4096:1232);
    const q=req(base64),{calls,body}=await run(q);
    assert.deepEqual(calls.map(x=>x.method),['getGenesisHash','simulateTransaction'],label);
    assert.deepEqual(calls[1].params,[base64,{encoding:'base64',commitment:'confirmed',sigVerify:false,replaceRecentBlockhash:true}]);
    assert.deepEqual(body.result,{type:'simulation',observation_trust:'unverified_rpc',transaction_version:version,wire_bytes:bytes.length,
        submitted:false,signature_verified:false,outcome:'succeeded',slot:42,units_consumed:'987',
        log_categories:[],reported_log_count:0,logs_truncated:false,logs_trusted:false},label);
    assert.equal(isMainnetLocalDomainResponse('simulate',q,body,options),true,label);
  }
  assert.equal(masks.size,16);
});
test('MN02 simulation rejects signed, malformed, oversized, foreign and private-key-bearing requests before ANY RPC',async()=>{
  const invalid=[];
  for(const label of ['legacy-normal','0-normal','1-normal']){
    const b=raw(label),x=Buffer.from(b);x[label==='1-normal'?x.length-1:1]=1;
    invalid.push(req(b64(x)),req(b64(b.subarray(0,-1))),req(b64(Buffer.concat([b,Buffer.of(0)]))));
  }
  for(const label of ['legacy-maximum','0-maximum','1-maximum']){
    invalid.push(req(b64(Buffer.concat([raw(label),Buffer.of(0)]))));
  }
  const b=raw('1-normal');
  const mutate=(at,v)=>{const copy=Buffer.from(b);copy[at]=v;return req(b64(copy));};
  invalid.push(mutate(0,130),mutate(1,0),mutate(1,2),mutate(1,13),mutate(2,1),mutate(3,2),mutate(4,32),mutate(4,30),mutate(4,29),mutate(41,65),mutate(126,2),mutate(126,0),mutate(127,3),mutate(129,1),mutate(122,1),mutate(125,1));
  const dupe=Buffer.from(b);b.copy(dupe,74,42,74);invalid.push(req(b64(dupe)));
  for(const v of ['legacy-normal','0-normal']){
    const bytes=raw(v);const alias=Buffer.concat([Buffer.of(129,0),bytes.subarray(1)]);
    const future=Buffer.from(bytes);future[65]=132;
    invalid.push(req(b64(alias)),req(b64(future)));
  }
  invalid.push(req('AAAA'),req(' ////'),req('AA=='.repeat(1400)),req('AB=='),req({}),req('[]'),
    {...base,private_key:'synthetic'},{...base,network:'solana-devnet'},{...base,sign:true},
    {...base,rpcUrl:'https://synthetic.invalid'},{...base,sigVerify:true});
  for(const x of invalid){
    const {calls,body}=await run(x);
    assert.equal(calls.length,0);assert.equal(body.status,'error');assert.equal(body.usage.rpc_calls,0);
    assert.equal(isMainnetLocalRequest('simulate',x,options),false);
  }
});
test('MN02 simulation is off by default, genesis mismatch never contacts simulator',async()=>{
  const off=await run(base,{allowMainnetSimulation:false});
  assert.equal(off.body.status,'error');assert.equal(off.calls.length,0);
  assert.equal(isMainnetLocalRequest('simulate',base),false);
  const mismatch=await run(base,{genesis:'11111111111111111111111111111111'});
  assert.equal(mismatch.body.error.code,'NETWORK_MISMATCH');
  assert.deepEqual(mismatch.calls.map(c=>c.method),['getGenesisHash']);
});
test('MN02 no sensitive payload/log text in output, bounded categories and binding to slot/version/count',async()=>{
  const a='11111111111111111111111111111111';
  const lines=['Program log: synthetic user marker','Program data: synthetic user marker',
      'Program '+a+' invoke [1]','Program '+a+' success','Program '+a+' failed: synthetic user marker',
      'Program '+a+' consumed 250 of 300 compute units','synthetic user marker'];
  const {body}=await run(base,{value:valid({err:'AccountNotFound',logs:[...lines,...Array(12).fill('synthetic user marker')]})});
  assert.equal(body.result.outcome,'failed'); assert.equal(body.status,'partial');
  assert.deepEqual(body.result.log_categories.slice(0,7),['program_log','program_data','invoke','success','failed','compute_units','other']);
  assert.equal(body.result.log_categories.length,16);assert.equal(body.result.reported_log_count,19);
  assert.ok(!JSON.stringify(body).includes('synthetic user marker'));assert.ok(!JSON.stringify(body).includes(base.transaction_base64));
  assert.equal(isMainnetLocalDomainResponse('simulate',base,body,options),true);
  const modified=[
    x=>x.result.wire_bytes++,x=>x.result.transaction_version=0,x=>x.evidence.slots=[41],
    x=>x.evidence.rpc_methods.reverse(),x=>x.evidence.commitment='finalized',
    x=>x.result.reported_log_count=1,x=>x.result.logs_truncated=false,x=>x.result.logs_trusted=true,
    x=>x.result.observation_trust='verified',x=>x.result.signature_verified=true,x=>x.result.submitted=true,x=>x.warnings=[],
    x=>x.result.units_consumed='18446744073709551616',x=>x.result.log_categories[0]='synthetic user marker'
  ];
  for(const change of modified){
    const c=structuredClone(body);change(c);assert.equal(isMainnetLocalDomainResponse('simulate',base,c,options),false);
  }
});
test('MN02 simulation unavailable metrics distinguished from zero; malformed replies fail closed',async()=>{
  const {body}=await run(base,{value:valid({logs:null,unitsConsumed:null})});
  assert.equal(body.status,'partial');assert.equal(body.result.log_categories,null);assert.equal(body.result.reported_log_count,null);assert.equal(body.result.units_consumed,null);
  assert.equal(isMainnetLocalDomainResponse('simulate',base,body,options),true);
  for(const value of [valid({logs:[2]}),valid({unitsConsumed:-1}),valid({unitsConsumed:'28'}),valid({err:{unrecognized:'synthetic'}}),{context:{slot:-1},value:{err:null}},{context:{slot:30},value:{}}]){
    const x=await run(base,{value});assert.equal(x.body.status,'error');assert.equal(x.body.result,null);
    assert.deepEqual(x.calls.map(c=>c.method),['getGenesisHash','simulateTransaction']);
  }
});
test('MN02 v1 multi-instruction headers precede payloads, and every signature slot must be zero',async()=>{
  const b=raw('1-normal');
  // Extend a Kit seed vector without invoking a signer: second required signer is writable,
  // third key is the readonly program. Multi-instruction frame uses two contiguous headers.
  const source=Buffer.from(b.subarray(0,42)); source[1]=2;source[40]=2;source[41]=3;
  const wire=Buffer.concat([source,b.subarray(42,74),Buffer.alloc(32,123),b.subarray(74,126),
    Buffer.of(2,2,1,0,2,1,2,0),Buffer.of(0,1,9,1,8,7),Buffer.alloc(128)]);
  const q=req(b64(wire));
  assert.equal(isMainnetLocalRequest('simulate',q,options),true);
  assert.equal((await run(q)).body.result.submitted,false);
  for(const [k,val] of [[wire.length-128,1],[wire.length-64,1],[166,3],[162,3]]){
    const changed=Buffer.from(wire);changed[k]=val;const x=await run(req(b64(changed)));assert.equal(x.calls.length,0);
  }
});
test('MN02 v0 lookup list is structurally validated locally and dynamic key is not a program id',async()=>{
  const seed=raw('0-normal');
  // Two static keys. Add one table with one writable index; use its dynamic address as ix account.
  const ixOffset=seed.length-7; // program, account count, data len, 3 payload bytes, table count
  assert.deepEqual([...seed.subarray(ixOffset)],[1,0,3,42,42,42,0]);
  const wire=Buffer.concat([seed.subarray(0,ixOffset),Buffer.of(1,1,2,3,42,42,42,1),Buffer.alloc(32,87),Buffer.of(1,5,0)]);
  assert.equal((await run(req(b64(wire)))).body.result.transaction_version,0);
  for(const [off,v] of [[ixOffset,2],[ixOffset+2,3],[wire.length-3,0]]){
    const copy=Buffer.from(wire);copy[off]=v;assert.equal((await run(req(b64(copy)))).calls.length,0);
  }
  for(const [label,keysOffset] of [['legacy-normal',69],['0-normal',70]]){
    const copy=raw(label);copy.copy(copy,keysOffset+32,keysOffset,keysOffset+32);
    assert.equal((await run(req(b64(copy)))).calls.length,0);
  }
});
