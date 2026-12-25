import test from 'node:test';
import assert from 'node:assert/strict';
import { listTools } from '../packages/transport/core.mjs';
import {listReadFunctionsV1,decodeReadFunctionV1,encodeReadFunctionV1} from '../packages/transport/mainnet-read-functions-v1.mjs';
const a={schema_version:1,network:'solana-mainnet',target:'1'.repeat(32)};
const wire=(v)=>JSON.stringify(v);
test('B03 remote voluntary preview discloses its external recipient; read-only is not consent',()=>{
  const surfaces=['local','remote'].map(surface=>listTools({surface}));
  assert.deepEqual(...surfaces.map(ts=>ts.map(x=>x.name)));
  for(const [i,ts] of surfaces.entries()){
    const t=ts.find(x=>x.name==='prepare_feedback');
    assert.equal(t.annotations.openWorldHint,Boolean(i));
    assert.equal(t.annotations.readOnlyHint,true);
    assert.match(t.description,i?/HTTPS to the Gateway/:/Local only/);
  }
});
test('B02 public Mainnet read functions v1 need no SDK install, only authorized operation names; no schema mutation',()=>{
  const fs=listReadFunctionsV1();assert.deepEqual(fs.map(f=>f.name),['inspect','discover']);
  for(const f of fs){assert.equal(f.strict,true);assert.equal(f.parameters.additionalProperties,false);
    assert.deepEqual(f.parameters.required,Object.keys(f.parameters.properties));}
  fs[0].parameters.properties.target_type.anyOf=[];assert.equal(listReadFunctionsV1()[0].parameters.properties.target_type.anyOf.length,2);
});
test('B02 absence round trips separately from explicit auto/compact; both widths and both names',()=>{
  for(const name of ['inspect','discover'])for(const canonical of name==='discover'?[a]:[a,{...a,target_type:'auto'},
    {...a,detail:'compact'},{...a,target_type:'address',detail:'compact'},{...a,target:'1'.repeat(64),target_type:'signature'}]){
    const fi=encodeReadFunctionV1(name,canonical),out=decodeReadFunctionV1(name,wire(fi));
    assert.deepEqual({...out},canonical);assert(Object.isFrozen(out));
    assert.deepEqual(encodeReadFunctionV1(name,out),fi);
  }
});
test('B02 reject wrong network/width/action, oversize/duplicate/extra fields; never convert invalid to a default',()=>{
  const ok=wire(encodeReadFunctionV1('inspect',a));
  const invalid=[wire(a),ok.replace('mainnet','devnet'),ok.replace(a.target,'111'),ok.replace('null','"full"'),
    ok.replace('null','"signature"'),ok.replace('null','{}'),ok.replace('"schema_version":1','"schema_version":1,"schema_\\u0076ersion":1'),
    ok.replace('null','false'),ok.replace('null','""'),ok.slice(0,-1)+',"approval":true}',ok+' '.repeat(2048)];
  for(const s of invalid)assert.throws(()=>decodeReadFunctionV1('inspect',s),/INVALID_FUNCTION_ARGUMENTS/);
  for(const denied of ['simulate','__proto__','sendTransaction',null])assert.throws(()=>decodeReadFunctionV1(denied,ok));
  assert.throws(()=>encodeReadFunctionV1('inspect',{...a,detail:null}));
  assert.throws(()=>decodeReadFunctionV1('discover',ok));assert.throws(()=>encodeReadFunctionV1('discover',{...a,target:'1'.repeat(64)}));
});
