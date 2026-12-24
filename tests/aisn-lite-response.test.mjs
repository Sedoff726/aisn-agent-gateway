import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Readable, Writable } from 'node:stream';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { run } from '../clients/aisn-lite.mjs';

const origin='https://aisn-remote-gateway.infactosnews.workers.dev';
const args={schema_version:1,network:'solana-devnet',target:'11111111111111111111111111111111'};
const base=()=>({schema_version:1,sdk_version:'0.2.0-alpha',operation:'inspect',status:'ok',network:'solana-devnet',
  result:{address:args.target},evidence:{rpc_methods:['getGenesisHash','getAccountInfo'],slots:[123],commitment:'confirmed'},
  warnings:[],usage:{rpc_calls:2,elapsed_ms:17},error:null});
const goodError=()=>({...base(),status:'error',result:null,error:{code:'NOT_FOUND',retryable:false,message:'Fixture missing',remediation:'Use a known fixture'}});
const frame=(id,method,params)=>({jsonrpc:'2.0',...(id===undefined?{}:{id}),method,...(params===undefined?{}:{params})});
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
async function invoke(request,{version='2025-11-25',op='inspect',inputArgs=args}={}){
  const input=Readable.from([Buffer.from([
    frame(1,'initialize',{protocolVersion:version,capabilities:{},clientInfo:{name:'response-review',version:'1'}}),
    frame(undefined,'notifications/initialized'),
    frame(2,'tools/call',{name:op,arguments:inputArgs}),
  ].map(x=>JSON.stringify(x)).join('\n')+'\n')]);
  const parts=[],calls=[];
  const output=new Writable({write(chunk,_encoding,done){parts.push(Buffer.from(chunk));done();}});
  await run({input,output,request:async(url,init)=>{
    calls.push({url,method:init.method,redirect:init.redirect,args:JSON.parse(init.body),signal:init.signal});
    return request(url,init);
  }});
  const rows=Buffer.concat(parts).toString().trim().split('\n').map(s=>JSON.parse(s));
  assert.deepEqual(rows.map(x=>x.id),[1,2]);
  assert.equal(rows[0].result.protocolVersion,version);
  assert.equal(rows[0].result.serverInfo.version,'0.1.2');
  assert.equal(calls.length,1);
  assert.equal(calls[0].url,origin+'/v1/tools/'+op);
  assert.equal(calls[0].method,'POST');assert.equal(calls[0].redirect,'error');
  assert.deepEqual(calls[0].args,inputArgs);assert.ok(calls[0].signal instanceof AbortSignal);
  const r=rows[1].result;
  assert.ok(r);assert.deepEqual(JSON.parse(r.content[0].text),r.structuredContent);
  return r;
}
async function rejected(body,status=200){
  const r=await invoke(async()=>json(body,status));
  assert.equal(r.isError,true);
  assert.deepEqual(r.structuredContent,{source:'aisn-lite',status:'error',
    error:{code:'UPSTREAM_INVALID_RESPONSE',...(status===200?{}:{http_status:status})}});
}
// The seven review categories, each with additional boundary mutations.
const groups=[
  ['empty evidence and usage', [v=>{v.evidence={};v.usage={};},v=>{delete v.evidence;},v=>{delete v.usage;}]],
  ['invalid version', [v=>{v.sdk_version='0.1.0-alpha';},v=>{v.schema_version=2;},v=>{v.sdk_version=1;}]],
  ['invalid evidence', [
    v=>{v.evidence.rpc_methods=['sendTransaction'];},v=>{v.evidence.rpc_methods=Array(9).fill('getAccountInfo');},
    v=>{v.evidence.slots=[-1];},v=>{v.evidence.slots=[1.5];},v=>{v.evidence.slots=[2,2];},
    v=>{v.evidence.slots=[Number.MAX_SAFE_INTEGER+1];},v=>{v.evidence.commitment='processed';},
    v=>{v.evidence.unexpected=true;},v=>{delete v.evidence.commitment;},v=>{v.evidence.rpc_methods='getAccountInfo';},
  ]],
  ['invalid usage', [v=>{v.usage.rpc_calls=-1;},v=>{v.usage.rpc_calls=9;},v=>{v.usage.rpc_calls='2';},
    v=>{v.usage.elapsed_ms=0.5;},v=>{v.usage.elapsed_ms=-1;},v=>{delete v.usage.elapsed_ms;},v=>{v.usage.extra=1;}]],
  ['invalid warnings', [v=>{v.warnings=[1];},v=>{v.warnings=['X','X'];},v=>{v.warnings={};},v=>{delete v.warnings;}]],
  ['malformed domain error', [
    v=>{Object.assign(v,goodError());delete v.error.retryable;},v=>{Object.assign(v,goodError());v.error.retryable='false';},
    v=>{Object.assign(v,goodError());v.error.code='QUOTA_EXHAUSTED';},v=>{Object.assign(v,goodError());v.error.message=42;},
    v=>{Object.assign(v,goodError());v.error.extra=true;},v=>{Object.assign(v,goodError());delete v.error.remediation;},
    v=>{Object.assign(v,goodError());v.result={};},v=>{Object.assign(v,goodError());v.error=null;},
  ]],
  ['extra top-level field', [v=>{v.injected='untrusted sentinel';},v=>{v.status='success';},v=>{v.operation='discover';},
    v=>{v.network='solana-mainnet';},v=>{v.result=null;},v=>{v.result=[];},v=>{v.error={code:'NOT_FOUND'};},
    v=>{delete v.error;},v=>{delete v.operation;}]],
];
for(const [name,mutations] of groups){
  test('LITE-01 rejects '+name,async()=>{
    for(const mutate of mutations){const v=base();mutate(v);await rejected(v);}
  });
}
const project=new URL('../',import.meta.url);
const provenance=JSON.parse(readFileSync(new URL('tests/fixtures/aisn-lite-ac04-provenance.json',project),'utf8'));
const sha=b=>createHash('sha256').update(b).digest('hex');
function exactRecord(entry){
  const b=readFileSync(new URL(entry.path,project));assert.equal(sha(b),entry.sha256,entry.source_member);return b;
}
for(const row of provenance.records) for(const version of ['2025-11-25','2025-06-18']){
  test('LITE-01 historical '+row.name+' '+version,async()=>{
    const request=JSON.parse(exactRecord(row.request));
    const bytes=exactRecord(row.response);
    const expected=JSON.parse(bytes);
    const r=await invoke(async()=>new Response(bytes,{status:200,headers:{'content-type':'application/json'}}),
      {version,op:expected.operation,inputArgs:request});
    assert.equal(r.isError,false);assert.deepEqual(r.structuredContent,expected);
    assert.deepEqual(JSON.parse(r.content[0].text),expected);
  });
}
test('LITE-01 preserves conforming success and full domain error',async()=>{
  for(const body of [base(),goodError(),{...base(),status:'partial',warnings:['IDL_UNAVAILABLE']}]){
    const r=await invoke(async()=>json(body));
    assert.deepEqual(r.structuredContent,body);assert.equal(r.isError,body.status==='error');
  }
});
test('LITE-01 preserves only actual short HTTP denial forms; rejects malformed or forged ones',async()=>{
  for(const [status,code] of [[400,'INVALID_JSON'],[403,'HOST_FORBIDDEN'],[408,'BODY_TIMEOUT'],[429,'QUOTA_EXHAUSTED'],[503,'RPC_DISABLED'],[500,'INTERNAL_ERROR']]){
    const body={schema_version:1,status:'error',error:{code}};
    const r=await invoke(async()=>json(body,status));
    assert.equal(r.isError,true);assert.deepEqual(r.structuredContent,body);
  }
  await rejected({schema_version:1,status:'error',error:{code:'QUOTA_EXHAUSTED'}},200);
  await rejected({schema_version:1,status:'error',error:{code:'QUOTA_EXHAUSTED'}},503);
  await rejected({schema_version:1,status:'error',error:{code:'FORGED_CODE'}},429);
  await rejected({schema_version:1,status:'error',error:{code:'QUOTA_EXHAUSTED',extra:true}},429);
  await rejected({...base(),status:'error'},429);
  await rejected(base(),201);
});
test('LITE-02 non-JSON HTTP denial retains HTTP status; redirect not followed',async()=>{
  const r=await invoke(async()=>new Response('blocked',{status:403,headers:{'content-type':'text/plain'}}));
  assert.deepEqual(r.structuredContent,{source:'aisn-lite',status:'error',error:{code:'UPSTREAM_HTTP_ERROR',http_status:403}});
  const redirect=await invoke(async()=>{throw new TypeError('redirect rejected by fetch');});
  assert.equal(redirect.structuredContent.error.code,'TRANSPORT_UNAVAILABLE');
  assert.equal(redirect.isError,true);
});
test('LITE-02 bounded request deadline aborts waiting synthetic transport; no retry',{timeout:26000},async()=>{
  const start=Date.now();
  // AbortSignal.timeout is unref'ed: keep the test process alive until its real deadline.
  const keepAlive=setTimeout(()=>{},25000);
  try{
    const r=await invoke(async(_url,{signal})=>new Promise((resolve,reject)=>{
      if(signal.aborted)reject(signal.reason);
      else signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
    }));
    assert.equal(r.isError,true);assert.equal(r.structuredContent.error.code,'TIMEOUT');
    assert.ok(Date.now()-start>=21000);
  }finally{clearTimeout(keepAlive);}
});
