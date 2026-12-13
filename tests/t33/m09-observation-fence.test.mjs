import test from 'node:test';
import assert from 'node:assert/strict';
import { compareM09FencedObservation, startM09FixtureEndpoint } from '../../scripts/t33/m09-qualification-harness.mjs';
import { digest } from '../../packages/broker/journal/primitives.mjs';

const artifacts=['RESERVE','HTTP','RESERVE','HTTP'].map((kind,i)=>({meta:{kind},bytes:Buffer.from('fixture-'+i)}));
const valid={event:'DONE',attempts:2,accepted:2,denied:0,pending_at_fence:false,
  exchanges:[0,1].map(i=>({id:i+1,request_sha256:digest(artifacts[2*i].bytes),response_sha256:digest(artifacts[2*i+1].bytes)}))};
test('fence compares all exact held-out bytes and closed producer state',()=>{
  assert.doesNotThrow(()=>compareM09FencedObservation(valid,artifacts));
  for(const delta of [{event:'READY'},{pending_at_fence:true},{attempts:3},{accepted:1},{denied:1},{extra:true},{exchanges:[]}])
    assert.throws(()=>compareM09FencedObservation({...valid,...delta},artifacts));
  for (const field of ['request_sha256','response_sha256','id']){
    const bad=structuredClone(valid);bad.exchanges[1][field]='wrong';
    assert.throws(()=>compareM09FencedObservation(bad,artifacts));
  }
  assert.throws(()=>compareM09FencedObservation(valid,artifacts.slice(0,3)));
  const bad=structuredClone(artifacts);bad[1].meta.kind='RESERVE';
  assert.throws(()=>compareM09FencedObservation(valid,bad));
});
test('endpoint fence is one-shot and closed before observation is returned',async()=>{
  const endpoint=await startM09FixtureEndpoint();
  try{
    const observed=await endpoint.fence();
    assert.deepEqual(observed,{attempts:0,accepted:0,denied:0,exchanges:[],pending_at_fence:false});
    await assert.rejects(endpoint.fence());
    await assert.rejects(fetch('http://127.0.0.1:'+endpoint.port+'/rpc'));
  }finally{await endpoint.close();}
});
