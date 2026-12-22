import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {AjvJsonSchemaValidator} from '@modelcontextprotocol/server/validators/ajv';
import canonical from '../schema/response.envelope.json' with {type:'json'};
import {localGateway,asMcpResult,listTools,operations} from '../packages/transport/tools.mjs';
import {outputSchema} from '../packages/transport/output-schema.mjs';
import {instructions} from '../packages/transport/core.mjs';
const schema=new AjvJsonSchemaValidator(),validate=s=>schema.getValidator(s), validCore=validate(canonical);
const read=name=>JSON.parse(readFileSync(new URL('./fixtures/'+name+'.response.json',import.meta.url)));
test('PQA-01/03 localized instructions and immutable catalog: no new capabilities or requirements',()=>{
 for(const surface of ['local','remote']){
  const text=instructions[surface];assert.match(text,/Devnet/);assert.match(text,/No wallet, funding or self-test/);
  assert.match(text,/partial/);assert.match(text,/signs or submits/);assert.match(text,/warnings/);
  const ts=listTools({surface});assert.deepEqual(ts.map(x=>x.name),operations);
  for(const t of ts){assert.equal(t.outputSchema.type,'object');assert.match(t.description,/\S/);
    const model=t.inputSchema.properties;for(const [k,v] of Object.entries(model)){if(!['network','schema_version'].includes(k))assert.match(v.description,/\S/,t.name+':'+k);}}
 }
 assert.throws(()=>outputSchema('__proto__'));assert.throws(()=>outputSchema('constructor'));
});
test('PQA-02 captured public read envelopes, not invented ok examples; wrong operation, missing result fields and false status rejected',()=>{
 for(const file of ['aisn-lite-T1_05_inspect','aisn-lite-T3_06_discover','aisn-lite-T3_inspect_program']){
  const e=read(file);assert.equal(e.status,'partial');assert.equal(validCore(e).valid,true);
  for(const surface of ['local','remote']){const check=validate(outputSchema(e.operation,surface));
    assert.equal(check(e).valid,true);assert.equal(check({...e,result:{}}).valid,false);assert.equal(check({...e,status:'error'}).valid,false);
    assert.equal(check({...e,operation:'simulate'}).valid,false);assert.equal(check({...e,evidence:{}}).valid,false);
  }
 }
});
test('PQA-02 every actual SDK input error fits the published contract; real private feedback is not a public report',async()=>{
 const gateway=localGateway();
 for(const name of operations){
  const res=asMcpResult(await gateway.run(name,{})),e=res.structuredContent;
  assert.equal(e.status,'error');assert.equal(e.usage.rpc_calls,0);assert.equal(res.isError,true);
  assert.deepEqual(JSON.parse(res.content[0].text),e);assert.equal(validCore(e).valid,true);
  for(const surface of ['local','remote'])assert.equal(validate(outputSchema(name,surface))(e).valid,true);
 }
 const feedback=await gateway.run('prepare_feedback',{schema_version:1,network:'solana-devnet',type:'SECURITY'}),check=validate(outputSchema('prepare_feedback'));
 assert.equal(feedback.result.type,'private_security_route');assert.equal(check(feedback).valid,true);
 assert.equal(check({...feedback,result:{...feedback.result,report:{}}}).valid,false);
 assert.equal(check({...feedback,result:{...feedback.result,published:true}}).valid,false);
});
test('PQA-02 short hosted call denials and JSON-RPC errors are not domain envelopes',()=>{
 const name='inspect',local=validate(outputSchema(name)),remote=validate(outputSchema(name,'remote'));
 const gate={schema_version:1,status:'error',error:{code:'RPC_DISABLED'}};
 assert.equal(remote(gate).valid,true);assert.equal(local(gate).valid,false);assert.equal(validCore(gate).valid,false);
 assert.equal(remote({...gate,status:'ok'}).valid,false);assert.equal(remote({...gate,error:{code:'MADE_UP'}}).valid,false);
 assert.equal(remote({jsonrpc:'2.0',id:1,error:{code:-32602,message:'bad arguments'}}).valid,false);
});
