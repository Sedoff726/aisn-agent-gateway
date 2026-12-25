import {expectedInput} from './fixtures/catalog-input.mjs';
import test from 'node:test';
import {spawnSync} from 'node:child_process';
import feedbackDomain from '../schema/prepare_feedback.input.json' with {type:'json'};
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Client, StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {createMcpHandler} from '@modelcontextprotocol/server';
import {DEVNET,decode58,encode58} from '../packages/sdk/dist/index.js';
import {operations,listTools,createGatewayFromManifest,invoke,asMcpResult} from '../packages/transport/core.mjs';
import * as local from '../packages/transport/tools.mjs';
import {createToolServer} from '../packages/mcp/factory.mjs';
import * as f from './fixtures/rpc.mjs';

const base={schema_version:1,network:DEVNET};
const manifest={...base,status:'deployed',program_id:f.key2,deployment_signature:'fixture-only',deployment_epoch:'fixture-only'};
const names=['protocol_info','inspect','discover','simulate','build_self_test','verify_self_test','prepare_feedback'];
const rpcUrl='https://fixture.invalid/rpc';
const challenge='ab'.repeat(16);
const blockhash=encode58(Buffer.alloc(32,9));
const record=()=>({slot:123,version:'legacy',transaction:{signatures:[f.signature],message:{accountKeys:[{pubkey:f.key,signer:true,writable:true},{pubkey:f.key2,signer:false,writable:false}],instructions:[{programId:f.key2,accounts:[f.key],data:encode58(Buffer.from('0001'+challenge,'hex'))}]}},meta:{err:null,innerInstructions:[],fee:5000,preBalances:[10000,1],postBalances:[5000,1],logMessages:[`Program ${f.key2} invoke [1]`,`Program log: AISN_SELF_TEST_V1 signer=${f.key} version=1 challenge=${challenge}`,`Program ${f.key2} consumed 200 of 200000 compute units`,`Program ${f.key2} success`]}});
const setup=()=> {
  const m=f.mock({
    getAccountInfo:p=>f.account(p.params[0]===f.address?f.system:p.params[0]===f.key2?f.prog:f.programdata()),
    getLatestBlockhash:{context:{slot:100},value:{blockhash,lastValidBlockHeight:234}},
    getTransaction:record(),
    simulateTransaction:{context:{slot:100},value:{err:null,logs:['synthetic log'],unitsConsumed:12}},
  });
  return {...m,gateway:()=>createGatewayFromManifest(manifest,{rpcUrl,fetcher:m.fetcher,retries:0,maxCalls:4})};
};
const cases=[
  ['protocol_info',{},'ok',[]],
  ['inspect',{target:f.address},'ok',['getGenesisHash','getAccountInfo']],
  ['discover',{target:f.key2},'partial',['getGenesisHash','getAccountInfo','getAccountInfo']],
  ['simulate',{transaction_base64:f.serialized()},'partial',['getGenesisHash','simulateTransaction']],
  ['build_self_test',{fee_payer:f.key},'ok',['getGenesisHash','getAccountInfo','getLatestBlockhash']],
  ['verify_self_test',{signature:f.signature,expected_signer:f.key,expected_challenge:challenge},'ok',['getGenesisHash','getTransaction']],
  ['prepare_feedback',{type:'CAPABILITY_GAP',operation:'inspect',goal_summary:'Inspect loader',expected:'Authority',actual:'Unsupported loader'},'ok',[]],
];
const normalize=r=>({...r,usage:{...r.usage,elapsed_ms:0}});
function unsignedBuild(r){
  const v=r.result;
  assert.equal(v.signed,false);assert.equal(v.submitted,false);
  assert.match(v.challenge,/^[0-9a-f]{32}$/);
  const message=Buffer.concat([Buffer.from([1,0,1,2]),Buffer.from(decode58(f.key)),Buffer.from(decode58(f.key2)),Buffer.from(decode58(blockhash)),Buffer.from([1,1,1,0,18,0,1]),Buffer.from(v.challenge,'hex')]);
  assert.deepEqual(Buffer.from(v.message_base64,'base64'),message);
  assert.deepEqual(Buffer.from(v.transaction_base64,'base64'),Buffer.concat([Buffer.from([1]),Buffer.alloc(64),message]));
  const {challenge:_c,message_base64:_m,transaction_base64:_t,...rest}=v;
  return normalize({...r,result:rest});
}

test('WP10.3A catalog uses exact sources and fresh copies; local compatibility and remote privacy',()=>{
  assert.deepEqual(operations,names);
  assert.ok(Object.isFrozen(operations));
  const a=listTools(), b=listTools({surface:'remote'});
  assert.deepEqual(a,local.listTools());
  for(const [i,name] of names.entries()){
    const schema=JSON.parse(readFileSync(new URL(`../schema/${name}.input.json`,import.meta.url),'utf8'));
    if(name==='prepare_feedback'){
      assert.deepEqual(feedbackDomain,schema);
      assert.ok(Array.isArray(schema.allOf));
      delete schema.allOf;
    }
    assert.deepEqual(a[i].inputSchema,expectedInput(name,schema));
    assert.equal(a[i].inputSchema.type,'object');
    for(const key of ['allOf','anyOf','oneOf','not','if','then','else'])
      assert.equal(Object.hasOwn(a[i].inputSchema,key),false,name+' root '+key);
    assert.equal(a[i].annotations.openWorldHint,!['protocol_info','prepare_feedback'].includes(name));
    assert.deepEqual({...b[i],description:a[i].description,outputSchema:a[i].outputSchema},{...a[i],annotations:{...a[i].annotations,openWorldHint:name==='prepare_feedback'||a[i].annotations.openWorldHint}});
    assert.deepEqual(b[i].outputSchema.anyOf[0],a[i].outputSchema);
    assert.equal(a[i].annotations.readOnlyHint,true);
    assert.equal(a[i].annotations.destructiveHint,false);
  }
  assert.match(b.find(t=>t.name==='prepare_feedback').description,/HTTPS/);
  assert.match(b.find(t=>t.name==='simulate').description,/HTTPS/);
  assert.match(b.find(t=>t.name==='protocol_info').description,/No RPC/);
  for(const name of ['inspect','discover','build_self_test','verify_self_test'])assert.match(b.find(t=>t.name===name).description,/Gateway-configured Devnet RPC/);
  const cli=spawnSync(process.execPath,['aisn','tools'],{encoding:'utf8',timeout:5000});
  assert.equal(cli.status,0);
  assert.deepEqual(JSON.parse(cli.stdout),a);
  const preview=tools=>tools.find(t=>t.name==='prepare_feedback');
  for(const tools of [a,b]){
    assert.match(preview(tools).description,/SECURITY.*even null.*operation, goal_summary, expected and actual/);
  }
  preview(a).inputSchema.properties.type.enum.pop();
  assert.deepEqual(preview(listTools()).inputSchema,preview(b).inputSchema);
  const expectedFeedback=structuredClone(feedbackDomain);delete expectedFeedback.allOf;
  assert.deepEqual(preview(b).inputSchema,expectedInput("prepare_feedback",expectedFeedback));
  a[0].inputSchema.properties.network.const='mainnet';
  a[0].annotations.readOnlyHint=false;
  a.pop();
  assert.equal(listTools().length,7);
  assert.equal(listTools()[0].inputSchema.properties.network.const,DEVNET);
  assert.equal(listTools()[0].annotations.readOnlyHint,true);
  assert.throws(()=>listTools({surface:'unknown'}));
});

test('WP10.3A trusted deployment validation and gateway options are independent of input',async()=>{
  const m=setup();
  const g=m.gateway();
  assert.equal((await invoke(g,'protocol_info',base)).result.program_id,f.key2);
  const absent=createGatewayFromManifest({...base,status:'not_deployed',program_id:null},{fetcher:m.fetcher});
  assert.equal((await invoke(absent,'protocol_info',base)).result.program_id,null);
  assert.equal((await invoke(absent,'build_self_test',{...base,fee_payer:f.key})).error.code,'DEPLOYMENT_NOT_CONFIGURED');
  for(const bad of [null,{}, {...manifest,network:'solana-mainnet'}, {...manifest,status:'not_deployed'}, {...manifest,deployment_signature:''}, {...manifest,program_id:'0'}]){
    assert.throws(()=>createGatewayFromManifest(bad,{fetcher:m.fetcher}));
  }
  assert.throws(()=>createGatewayFromManifest(manifest,{programId:f.key}));
  assert.throws(()=>createGatewayFromManifest(manifest,{rpcUrl:'http://fixture.invalid'}));
  await assert.rejects(invoke(g,'sendTransaction',base),/Unknown tool/);
  for(const req of [{...base,target:f.address,rpcUrl:'https://evil.invalid'}, {...base,target:f.address,network:'solana-mainnet'}]){
    assert.equal((await invoke(g,'inspect',req)).status,'error');
  }
  assert.equal(m.calls.length,0);
  assert.throws(()=>createToolServer(null));
  assert.throws(()=>createToolServer(g,{surface:'bad'}));
});

for(const era of ['legacy','modern']) test(`WP10.3A actual MCP HTTP client ${era}: seven operations, direct parity, exact mock RPC trace`,{timeout:15000},async()=>{
  const m=setup();
  const handler=createMcpHandler(()=>createToolServer(m.gateway(),{surface:'remote'}),{legacy:'stateless',maxRequestBodySize:65536});
  const transport=new StreamableHTTPClientTransport(new URL('https://mcp.fixture.invalid/mcp'),{fetch:async(input,init)=>handler.fetch(new Request(input,init))});
  const client=new Client({name:'aisn-offline-http-test',version:'1.0.0'},{versionNegotiation:{mode:era==='modern'?{pin:'2026-07-28'}:'legacy'}});
  try{
    await client.connect(transport);
    assert.equal(client.getProtocolEra(),era);
    const {tools}=await client.listTools();
    assert.deepEqual(tools.map(({name,description,inputSchema,outputSchema,annotations})=>({name,description,inputSchema,outputSchema,annotations})),listTools({surface:'remote'}));
    assert.equal(m.calls.length,0);
    for(const [name,args,status,methods] of cases){
      const n=m.calls.length;
      const res=await client.callTool({name,arguments:{...base,...args}});
      const envelope=res.structuredContent;
      assert.equal(envelope.status,status,name);
      assert.deepEqual(JSON.parse(res.content[0].text),envelope);
      assert.equal(res.isError,false);
      assert.deepEqual(m.calls.slice(n).map(c=>c.method),methods);
      assert.equal(envelope.usage.rpc_calls,methods.length);
      const direct=setup();
      const result=await invoke(direct.gateway(),name,{...base,...args});
      assert.deepEqual(direct.calls.map(c=>c.method),methods);
      assert.deepEqual(name==='build_self_test'?unsignedBuild(envelope):normalize(envelope),name==='build_self_test'?unsignedBuild(result):normalize(result));
      assert.deepEqual(asMcpResult(envelope),{content:res.content,structuredContent:res.structuredContent,isError:res.isError});
    }
    const n=m.calls.length;
    for(const args of [{...base,target:'0'}, {...base,target:f.address,network:'solana-mainnet'}, {...base,target:f.address,rpcUrl:'https://evil.invalid'}]){
      const r=await client.callTool({name:'inspect',arguments:args});
      assert.equal(r.isError,true);assert.equal(r.structuredContent.usage.rpc_calls,0);
    }
    await assert.rejects(client.callTool({name:'sendTransaction',arguments:base}));
    assert.equal(m.calls.length,n);
    assert.ok(m.calls.every(c=>c.url===rpcUrl&&c.redirect==='error'));
  }finally{await client.close();await handler.close();}
});
