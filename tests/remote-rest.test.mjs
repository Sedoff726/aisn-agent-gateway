import test from 'node:test';
import assert from 'node:assert/strict';
import {Client,StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {createRemoteHandler} from '../packages/remote/worker.mjs';
import {DEVNET,GENESIS,encode58} from '../packages/sdk/dist/index.js';
import {listTools,instructions} from '../packages/transport/core.mjs';
import {AjvJsonSchemaValidator} from '@modelcontextprotocol/server/validators/ajv';
import canonicalEnvelope from '../schema/response.envelope.json' with {type:'json'};
const validator=new AjvJsonSchemaValidator(),canonical=validator.getValidator(canonicalEnvelope);
import * as f from './fixtures/rpc.mjs';

const worker={fetch:createRemoteHandler()};
const host='aisn-remote-gateway.invalid',root='https://'+host;
const program='9PBRJEZTS19UiU9XtgLfa4nmERPtBCHn98thUnxdBeQv';
const env={AISN_REMOTE_HOST:host,AISN_REMOTE_RPC_ENABLED:'true',AISN_REMOTE_RPC_URL:'https://devnet.helius-rpc.com/?api-key=fixture-canary'};
const base={schema_version:1,network:DEVNET};
const get=(p,init)=>new Request(root+p,init);
const post=(name,args={},headers={})=>get('/v1/tools/'+name,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify({...base,...args})});
const consent={'aisn-data-consent':'public-test-only'};
const challenge='ab'.repeat(16);
const tx={slot:123,version:'legacy',transaction:{signatures:[f.signature],message:{accountKeys:[{pubkey:f.key,signer:true,writable:true},{pubkey:program,signer:false,writable:false}],instructions:[{programId:program,accounts:[f.key],data:encode58(Buffer.from('0001'+challenge,'hex'))}]}},meta:{err:null,innerInstructions:[],fee:5000,preBalances:[10000,1],postBalances:[5000,1],logMessages:[`Program ${program} invoke [1]`,`Program log: AISN_SELF_TEST_V1 signer=${f.key} version=1 challenge=${challenge}`,`Program ${program} consumed 200 of 200000 compute units`,`Program ${program} success`]}};
function setup(routes={},reservation=async()=>true){
  const mock=f.mock({getAccountInfo:p=>f.account(p.params[0]===f.address?f.system:p.params[0]===program||p.params[0]===f.key2?f.prog:f.programdata()),getTransaction:tx,getLatestBlockhash:{context:{slot:100},value:{blockhash:encode58(Buffer.alloc(32,9)),lastValidBlockHeight:234}},simulateTransaction:{context:{slot:100},value:{err:null,logs:['mock'],unitsConsumed:12}},...routes});
  const reserves=[],outbound=[];
  const handler=createRemoteHandler({rpcFetch:async(url,init)=>{outbound.push({url,headers:init.headers,redirect:init.redirect});return mock.fetcher(url,init);},reserve:async n=>{reserves.push(n);return reservation();}});
  return {...mock,reserves,outbound,handler,call:(req,e=env)=>handler(req,e)};
}
async function expect(r,status,code){
  assert.equal(r.status,status);
  assert.equal(r.headers.get('cache-control'),'no-store');
  const data=await r.json();if(code)assert.equal(data.error.code,code);
  assert.ok(!JSON.stringify(data).includes('fixture-canary'));
  return data;
}
test('remote REST offline harness has no live RPC even with configured credential; health and metadata offline',async()=>{
  const r=await expect(await worker.fetch(get('/health'),env),200);
  assert.equal(r.rpc_ready,false);assert.equal(r.live_attestation,false);
  const c=await expect(await worker.fetch(get('/v1/capabilities'),env),200);
  assert.deepEqual(c.tools.map(({availability,description,...t})=>t),listTools({surface:'remote'}).map(({description,...t})=>t));
  assert.equal(c.mcp_available,true);
  assert.equal(c.tools.filter(t=>t.availability==='available').length,2);
  await expect(await worker.fetch(post('inspect',{target:f.address}),env),503,'RPC_DISABLED');
  const p=await expect(await worker.fetch(post('protocol_info'),env),200);
  assert.equal(p.result.discovery.detail,'full');assert.equal(p.result.discovery.interfaces.contribution_gateway.mcp_url,'https://aisn-contribution-gateway.infactosnews.workers.dev/mcp');
  assert.equal(p.status,'ok');assert.equal(p.usage.rpc_calls,0);
  await expect(await worker.fetch(post('prepare_feedback',{type:'CAPABILITY_GAP',operation:'inspect',goal_summary:'Test',expected:'A',actual:'B'}),env),403,'DATA_CONSENT_REQUIRED');
});
test('remote REST executes exactly seven tools through shared gateway under synthetic reservations',async()=>{
  const s=setup();
  const cases=[
    ['protocol_info',{},'ok',[]],
    ['inspect',{target:f.address},'ok',['getGenesisHash','getAccountInfo']],
    ['discover',{target:f.key2},'partial',['getGenesisHash','getAccountInfo','getAccountInfo']],
    ['simulate',{transaction_base64:f.serialized()},'partial',['getGenesisHash','simulateTransaction']],
    ['build_self_test',{fee_payer:f.key},'ok',['getGenesisHash','getAccountInfo','getLatestBlockhash']],
    ['verify_self_test',{signature:f.signature,expected_signer:f.key,expected_challenge:challenge},'ok',['getGenesisHash','getTransaction']],
    ['prepare_feedback',{type:'CAPABILITY_GAP',operation:'inspect',goal_summary:'Test',expected:'A',actual:'B'},'ok',[]],
  ];
  for(const [name,args,status,methods] of cases){
    const n=s.calls.length;
    const r=await expect(await s.call(post(name,args,{...consent,authorization:'Bearer incoming-secret','x-untrusted':'ignore'})),200);
    assert.equal(r.status,status,name);assert.equal(r.usage.rpc_calls,methods.length);
    assert.deepEqual(s.calls.slice(n).map(x=>x.method),methods);
    if(name==='build_self_test'){assert.equal(r.result.signed,false);assert.equal(r.result.submitted,false);}
    if(name==='simulate')assert.equal(r.result.submitted,false);
    if(name==='prepare_feedback')assert.equal(r.result.published,false);
  }
  assert.deepEqual(s.reserves,[4,4,4,4,4]);
  for(const x of s.outbound){assert.equal(x.url,env.AISN_REMOTE_RPC_URL);assert.deepEqual(x.headers,{'content-type':'application/json'});assert.equal(x.redirect,'error');}
});
test('remote REST rejects host/origin/query/method/content type/unknown paths before RPC',async()=>{
  const s=setup();
  for(const [req,status,code] of [
    [new Request('https://evil.invalid/health'),403,'HOST_FORBIDDEN'],
    [get('/health',{headers:{host:'evil.invalid'}}),403,'HOST_FORBIDDEN'],
    [get('/health',{headers:{origin:'https://evil.invalid'}}),403,'ORIGIN_FORBIDDEN'],
    [get('/health?target=foo'),400,'QUERY_FORBIDDEN'],
    [get('/health',{method:'POST'}),405,'METHOD_FORBIDDEN'],
    [get('/v1/tools/inspect'),405,'METHOD_FORBIDDEN'],
    [post('sendTransaction'),404,'NOT_FOUND'],
    [get('/mcp'),405,'METHOD_FORBIDDEN'],
    [get('/v1/tools/inspect',{method:'POST',body:'{}'}),415,'CONTENT_TYPE'],
    [post('inspect',{}, {'content-encoding':'gzip'}),415,'CONTENT_ENCODING'],
    [post('simulate',{transaction_base64:f.serialized()}),403,'DATA_CONSENT_REQUIRED'],
  ])await expect(await s.call(req),status,code);
  await expect(await s.call(get('/health'),{}),503,'CONFIG_UNAVAILABLE');
  assert.equal(s.reserves.length,0);assert.equal(s.calls.length,0);
});
test('remote REST body bounds and malformed bytes incl stream without Content-Length',async()=>{
  const s=setup(),mk=(body,headers={})=>get('/v1/tools/inspect',{method:'POST',headers:{'content-type':'application/json',...headers},body,duplex:'half'});
  await expect(await s.call(mk('{')),400,'INVALID_JSON');
  await expect(await s.call(mk('[]')),400,'INVALID_JSON');
  await expect(await s.call(mk(new Uint8Array([0xff]))),400,'INVALID_JSON');
  await expect(await s.call(mk('{}',{'content-length':'65537'})),413,'BODY_LIMIT');
  await expect(await s.call(mk('{}',{'content-length':'3'})),400,'LENGTH_MISMATCH');
  const stream=new ReadableStream({start(c){c.enqueue(new Uint8Array(40000));c.enqueue(new Uint8Array(30000));c.close();}});
  await expect(await s.call(mk(stream)),413,'BODY_LIMIT');
  assert.equal(s.reserves.length,0);assert.equal(s.calls.length,0);
});
test('remote REST denies missing config/disabled/quotas and rejects user RPC fields',async()=>{
  const s=setup();
  for(const bad of [undefined,'https://api.devnet.solana.com/','https://devnet.helius-rpc.com.evil.invalid/?api-key=x','https://devnet.helius-rpc.com/?api-key=x&extra=y']){
    await expect(await s.call(post('inspect',{target:f.address}),{...env,AISN_REMOTE_RPC_URL:bad}),503,'RPC_DISABLED');
  }
  await expect(await s.call(post('inspect',{target:f.address}),{...env,AISN_REMOTE_RPC_ENABLED:'false'}),503,'RPC_DISABLED');
  assert.equal(s.reserves.length,0);
  for(const [fn,status,code] of [[async()=>false,429,'QUOTA_EXHAUSTED'],[async()=>{throw Error('secret');},503,'QUOTA_UNAVAILABLE'],[async()=>null,503,'QUOTA_UNAVAILABLE']]){
    const t=setup({},fn);await expect(await t.call(post('inspect',{target:f.address})),status,code);assert.equal(t.calls.length,0);
  }
  for(const args of [{target:f.address,rpcUrl:'https://evil.invalid'},{target:f.address,network:'solana-mainnet'}]){
    const r=await expect(await s.call(post('inspect',args)),200);assert.equal(r.status,'error');assert.equal(r.usage.rpc_calls,0);
  }
  assert.equal(s.calls.length,0);
});
test('remote REST wrong genesis/rate limit/redirect never retries or falls back',async()=>{
  for(const [reply,code] of [['wrong','NETWORK_MISMATCH'],[new Response('',{status:429}),'RPC_RATE_LIMIT'],[new Response('',{status:302,headers:{location:'https://evil.invalid'}}),'RPC_UNAVAILABLE']]){
    const s=setup({getGenesisHash:reply});
    const r=await expect(await s.call(post('inspect',{target:f.address})),200);
    assert.equal(r.error.code,code);assert.deepEqual(s.calls.map(x=>x.method),['getGenesisHash']);
  }
});

test('bounded slow input and reservation uncertainty fail closed', {timeout:10000},async()=>{
  const s=setup();
  const stalled=new ReadableStream({start(c){c.enqueue(new Uint8Array([123]));}});
  const r=get('/v1/tools/inspect',{method:'POST',headers:{'content-type':'application/json'},body:stalled,duplex:'half'});
  await expect(await s.call(r),408,'BODY_TIMEOUT');
  assert.equal(s.reserves.length,0);assert.equal(s.calls.length,0);
  const t=setup({},()=>new Promise(()=>{}));
  await expect(await t.call(post('inspect',{target:f.address})),503,'QUOTA_UNAVAILABLE');
  assert.equal(t.calls.length,0);
});

async function withClient(era,run,handler,headers={}){
  const transport=new StreamableHTTPClientTransport(new URL(root+'/mcp'),{fetch:async(input,init)=>{
    const request=new Request(input,init);
    const h=new Headers(request.headers);
    for(const [k,v] of Object.entries(headers))h.set(k,v);
    return handler(new Request(request,{headers:h}));
  }});
  const c=new Client({name:'aisn-worker-offline',version:'1'},{versionNegotiation:{mode:era==='modern'?{pin:'2026-07-28'}:'legacy'}});
  try{await c.connect(transport);assert.equal(c.getProtocolEra(),era);assert.equal(c.getInstructions(),instructions.remote);await run(c);}finally{await c.close();}
}
const normalize=r=>({...r,usage:{...r.usage,elapsed_ms:0}});
for(const era of ['legacy','modern']){
  test('WP10.3C actual Worker route '+era+' MCP/REST parity all seven operations', {timeout:15000},async()=>{
    const s=setup();
    await withClient(era,async c=>{
      const {tools}=await c.listTools();
      const cap=await (await s.call(get('/v1/capabilities'))).json();
      assert.deepEqual(tools.map(({name,description,inputSchema,outputSchema,annotations})=>({name,description,inputSchema,outputSchema,annotations})),cap.tools.map(({availability,...t})=>t));
      assert.equal(s.calls.length,0);assert.equal(s.reserves.length,0);
      const cases=[
        ['protocol_info',{},'ok'],
        ['inspect',{target:f.address},'ok'],
        ['discover',{target:f.key2},'partial'],
        ['simulate',{transaction_base64:f.serialized()},'partial'],
        ['build_self_test',{fee_payer:f.key},'ok'],
        ['verify_self_test',{signature:f.signature,expected_signer:f.key,expected_challenge:challenge},'ok'],
        ['prepare_feedback',{type:'CAPABILITY_GAP',operation:'inspect',goal_summary:'Test',expected:'A',actual:'B'},'ok']
      ];
      for(const [name,args,status] of cases){
        const n=s.calls.length,q=s.reserves.length;
        const a=await c.callTool({name,arguments:{...base,...args}});
        assert.equal(a.isError,false);assert.equal(a.structuredContent.status,status);
        const check=validator.getValidator(tools.find(t=>t.name===name).outputSchema);
        assert.equal(canonical(a.structuredContent).valid,true,name+" canonical");
        assert.equal(check(a.structuredContent).valid,true,name+" advertised");
        assert.equal(check({...a.structuredContent,result:{}}).valid,false);
        assert.deepEqual(JSON.parse(a.content[0].text),a.structuredContent);
        const calls=s.calls.slice(n).map(x=>x.method),reserved=s.reserves.slice(q);
        const b=await (await s.call(post(name,args,consent))).json();
        assert.equal(b.status,status);assert.deepEqual(s.calls.slice(n+calls.length).map(x=>x.method),calls);
        assert.deepEqual(s.reserves.slice(q+reserved.length),reserved);
        assert.deepEqual(reserved,calls.length?[4]:[]);
        if(name==='build_self_test'){
          const project=r=>{const {challenge,message_base64,transaction_base64,...rest}=r.result;
            assert.match(challenge,/^[a-f0-9]{32}$/);assert.equal(rest.signed,false);assert.equal(rest.submitted,false);
            const msg=Buffer.from(message_base64,'base64');assert.deepEqual(Buffer.from(transaction_base64,'base64'),Buffer.concat([Buffer.from([1]),Buffer.alloc(64),msg]));
            return normalize({...r,result:rest});};
          assert.deepEqual(project(a.structuredContent),project(b));
        }else assert.deepEqual(normalize(a.structuredContent),normalize(b));
      }
      const n=s.calls.length;
      await assert.rejects(c.callTool({name:'sendTransaction',arguments:base}));
      for(const args of [{target:f.address,rpcUrl:'https://evil.invalid'},{network:'solana-mainnet',target:f.address}]){
        const a=await c.callTool({name:'inspect',arguments:{...base,...args}});
        assert.equal(a.isError,true);assert.equal(a.structuredContent.usage.rpc_calls,0);
      }
      assert.equal(s.calls.length,n);
    },req=>s.call(req),{...consent,authorization:'Bearer request-canary'});
    assert.ok(s.outbound.every(x=>Object.keys(x.headers).length===1&&x.redirect==='error'));
  });
  test('WP10.3C '+era+' admission/consent disabled and quota denial identical',async()=>{
    const reject=setup({},async()=>false);
    await withClient(era,async c=>{
      const s=await c.callTool({name:'simulate',arguments:{...base,transaction_base64:f.serialized()}});
      assert.equal(s.isError,true);assert.equal(s.structuredContent.error.code,'DATA_CONSENT_REQUIRED');
      assert.equal(reject.reserves.length,0);
      const r=await c.callTool({name:'inspect',arguments:{...base,target:f.address}});
      assert.equal(r.isError,true);assert.equal(r.structuredContent.error.code,'QUOTA_EXHAUSTED');
      assert.deepEqual(reject.reserves,[4]);assert.equal(reject.calls.length,0);
    },req=>reject.call(req));
    await withClient(era,async c=>{
      const list=await c.listTools();assert.match(list.tools.find(t=>t.name==='inspect').description,/disabled_pending_quota/);
      const r=await c.callTool({name:'inspect',arguments:{...base,target:f.address}});
      assert.equal(r.isError,true);assert.equal(r.structuredContent.error.code,'RPC_DISABLED');
      const p=await c.callTool({name:'protocol_info',arguments:base});assert.equal(p.isError,false);assert.equal(p.structuredContent.usage.rpc_calls,0);
    },req=>worker.fetch(req,env));
  });
}
test('WP10.3C rejects invalid MCP edge traffic before tool execution',async()=>{
  const s=setup();
  const body=JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list',params:{}});
  const m=(b=body,headers={})=>get('/mcp',{method:'POST',headers:{'content-type':'application/json',...headers},body:b});
  for(const [req,status,code] of [
    [get('/mcp'),405,'METHOD_FORBIDDEN'],
    [get('/mcp',{method:'DELETE'}),405,'METHOD_FORBIDDEN'],
    [m(body,{origin:'https://evil.invalid'}),403,'ORIGIN_FORBIDDEN'],
    [m(body,{host:'evil.invalid'}),403,'HOST_FORBIDDEN'],
    [m('[]'),400,'INVALID_JSON'],
    [m('x'.repeat(65537)),413,'BODY_LIMIT'],
    [m(JSON.stringify({jsonrpc:'2.0',id:1,method:'subscriptions/listen',params:{}})),405,'SUBSCRIPTIONS_DISABLED'],
  ])await expect(await s.call(req),status,code);
  assert.equal(s.calls.length,0);assert.equal(s.reserves.length,0);
});

test('R20 full-account metadata mismatch denied across REST and both MCP eras',async()=>{
  for(const [space,valid] of [[0,false],[2,false],[1,true]]){
    const s=setup({getAccountInfo:f.account({...f.system,space,data:['AQ==','base64']})});
    const response=await s.call(post('inspect',{target:f.address},consent));
    const rest=await response.json();
    assert.equal(rest.status,valid?'ok':'error');
    if(valid)assert.equal(rest.result.data_length,1);
    else {assert.equal(rest.error.code,'RPC_UNAVAILABLE');assert.equal(rest.result,null);}
    for(const era of ['legacy','modern'])await withClient(era,async c=>{
      const m=await c.callTool({name:'inspect',arguments:{...base,target:f.address}});
      assert.equal(m.isError,!valid);
      assert.deepEqual(normalize(m.structuredContent),normalize(rest));
    },req=>s.call(req),consent);
  }
});

test('R21 parsed shape rejects invalid metadata and preserves valid response parity',async()=>{
  for(const [data,valid] of [[{space:2},false],[{space:2,program:3,parsed:null},false],
    [{space:2,program:'system',parsed:{type:'account'}},false],[{space:2,program:'system',parsed:{type:'account',info:{}}},true]]){
    const s=setup({getAccountInfo:f.account({...f.system,space:2,data})});
    const rest=await (await s.call(post('inspect',{target:f.address},consent))).json();
    assert.equal(rest.status,valid?'ok':'error');
    if(!valid){assert.equal(rest.error.code,'RPC_UNAVAILABLE');assert.equal(rest.result,null);}
    for(const era of ['legacy','modern'])await withClient(era,async c=>{
      const m=await c.callTool({name:'inspect',arguments:{...base,target:f.address}});
      assert.equal(m.isError,!valid);assert.deepEqual(normalize(m.structuredContent),normalize(rest));
    },req=>s.call(req),consent);
  }
});
