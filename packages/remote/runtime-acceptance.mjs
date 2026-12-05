// Local test harness only. Never included in the deployed bundle.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,readFile,readdir,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {Client,StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {DEVNET,GENESIS,encode58} from '../sdk/dist/index.js';
import * as f from '../../tests/fixtures/rpc.mjs';
const here=dirname(fileURLToPath(import.meta.url)),repo=resolve(here,'../..');
const temp=await mkdtemp(join(tmpdir(),'aisn-wp103e-')),bundle=join(temp,'bundle');
const host='aisn-remote-gateway.invalid',root='https://'+host,secret='wp103e-dummy-upstream-secret',endpoint='https://devnet.helius-rpc.com/?api-key='+secret;
const program='9PBRJEZTS19UiU9XtgLfa4nmERPtBCHn98thUnxdBeQv',challenge='ab'.repeat(16);
const base={schema_version:1,network:DEVNET},consent={'aisn-data-consent':'public-test-only'};
const fixture={slot:123,version:'legacy',transaction:{signatures:[f.signature],message:{accountKeys:[{pubkey:f.key,signer:true,writable:true},{pubkey:program,signer:false,writable:false}],instructions:[{programId:program,accounts:[f.key],data:encode58(Buffer.from('0001'+challenge,'hex'))}]}},meta:{err:null,innerInstructions:[],fee:5000,preBalances:[10000,1],postBalances:[5000,1],logMessages:[`Program ${program} invoke [1]`,`Program log: AISN_SELF_TEST_V1 signer=${f.key} version=1 challenge=${challenge}`,`Program ${program} consumed 200 of 200000 compute units`,`Program ${program} success`]}};
const vars={AISN_REMOTE_HOST:host,AISN_REMOTE_RPC_URL:endpoint,AISN_REMOTE_ADMISSION_ENABLED:'true',AISN_REMOTE_RPC_ENABLED:'true',AISN_REMOTE_PROVIDER_APPROVED:'true',
  AISN_REMOTE_REQUESTS_PER_MINUTE:'500',AISN_REMOTE_REQUESTS_PER_HOUR:'500',AISN_REMOTE_REQUESTS_PER_DAY:'500',AISN_REMOTE_REQUESTS_PER_31_DAYS:'500',AISN_REMOTE_RPC_UNITS_PER_MINUTE:'500',AISN_REMOTE_RPC_UNITS_PER_HOUR:'500',AISN_REMOTE_RPC_UNITS_PER_DAY:'500',AISN_REMOTE_RPC_UNITS_PER_31_DAYS:'500',AISN_REMOTE_RPC_DISPATCH_PER_2_SECONDS:'8',AISN_REMOTE_RPC_UNIT_WEIGHT:'3',AISN_REMOTE_MAX_CONCURRENT:'128'};
const publicEndpoint='https://api.devnet.solana.com/';
const publicVars={AISN_REMOTE_RPC_MODE:'auto',AISN_REMOTE_PUBLIC_ENABLED:'true',AISN_REMOTE_PUBLIC_APPROVED:'true',
  AISN_REMOTE_PUBLIC_REQUESTS_PER_MINUTE:'12',AISN_REMOTE_PUBLIC_REQUESTS_PER_HOUR:'120',AISN_REMOTE_PUBLIC_REQUESTS_PER_DAY:'500',AISN_REMOTE_PUBLIC_REQUESTS_PER_31_DAYS:'10000',
  AISN_REMOTE_PUBLIC_RPC_UNITS_PER_MINUTE:'40',AISN_REMOTE_PUBLIC_RPC_UNITS_PER_HOUR:'160',AISN_REMOTE_PUBLIC_RPC_UNITS_PER_DAY:'1000',AISN_REMOTE_PUBLIC_RPC_UNITS_PER_31_DAYS:'20000',
  AISN_REMOTE_PUBLIC_RPC_UNIT_WEIGHT:'1',AISN_REMOTE_PUBLIC_RPC_DISPATCH_PER_3_SECONDS:'4',AISN_REMOTE_PUBLIC_MAX_CONCURRENT:'8'};
const calls=[],routes=[],violations=[],runtimeLogs=[];let replyMode='normal',mf;
const mock=async r=>{
  try{
    assert.ok([endpoint,publicEndpoint].includes(r.url));assert.equal(r.method,'POST');
    assert.equal(r.headers.get('authorization'),null);assert.equal(r.headers.get('aisn-data-consent'),null);
    const body=await r.json();assert.equal(body.jsonrpc,'2.0');assert.ok(Array.isArray(body.params));
    const method=body.method;calls.push(method);routes.push(r.url);
    if(replyMode==='initial-503'&&r.url===endpoint)return new Response('',{status:503});
    if(replyMode==='wrong-genesis'&&method==='getGenesisHash')return Response.json({jsonrpc:'2.0',id:body.id,result:'wrong'});
    if(replyMode==='rate-limit')return new Response('',{status:429});
    if(replyMode==='redirect')return new Response('',{status:302,headers:{location:'https://forbidden.invalid'}});
    const result=({getGenesisHash:()=>GENESIS,getAccountInfo:()=>f.account(body.params[0]===f.address?f.system:body.params[0]===program||body.params[0]===f.key2?f.prog:f.programdata()),
      getTransaction:()=>fixture,getLatestBlockhash:()=>({context:{slot:100},value:{blockhash:encode58(Buffer.alloc(32,9)),lastValidBlockHeight:234}}),
      simulateTransaction:()=>({context:{slot:100},value:{err:null,logs:[replyMode==='secret-echo'?secret:'mock'],unitsConsumed:12}})})[method]?.();
    assert.notEqual(result,undefined);return Response.json({jsonrpc:'2.0',id:body.id,result});
  }catch{violations.push('unexpected outbound');return new Response('',{status:503});}
};
// Miniflare entry rewrites Host to loopback. Restore through a test-only service binding.
const front=`export default {fetch(r,e){const h=new Headers(r.headers);h.set('host',h.get('x-fixture-host')??new URL(r.url).host);h.delete('x-fixture-host');return e.TARGET.fetch(new Request(r,{headers:h}));}}`;
const start=async(overrides={},state='default',withDO=true)=>{
  assert.equal(mf,undefined);
  mf=new Miniflare(convertV4MiniflareOptions({host:'127.0.0.1',port:0,cf:false,logRequests:false,handleStructuredLogs:entry=>runtimeLogs.push(JSON.stringify(entry)),
    resourcePersistencePath:join(temp,state),
    workers:[{name:'test-front',modules:true,script:front,serviceBindings:{TARGET:'gateway'},outboundService:async()=>{violations.push('front outbound');return new Response('',{status:503});}},
      {name:'gateway',modules:true,modulesRoot:bundle,scriptPath:join(bundle,'cloudflare.js'),compatibilityDate:'2026-12-04',compatibilityFlags:['fetch_redirect_error'],
        durableObjects:withDO?{GATEWAY_QUOTA:{className:'GatewayQuota',useSQLite:true}}:{},bindings:{...vars,...overrides},outboundService:mock}]}));
  await mf.ready;
};
const stop=async()=>{if(mf){const running=mf;mf=undefined;await running.dispose();}};
const fetcher=(input,init)=>mf.dispatchFetch(input,init);
const get=(path,init)=>fetcher(root+path,init);
const post=(name,args={},headers={})=>get('/v1/tools/'+name,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify({...base,...args})});
async function expect(p,status,code){const r=await p;assert.equal(r.status,status);const raw=await r.text();assert.ok(!raw.includes(secret));const data=JSON.parse(raw);if(code)assert.equal(data.error.code,code);return data;}
async function client(era,run){const transport=new StreamableHTTPClientTransport(new URL(root+'/mcp'),{fetch:async(input,init)=>{
  const request=new Request(input,init),headers=new Headers(request.headers);
  for(const [k,v] of Object.entries(consent))headers.set(k,v);
  return fetcher(request.url,{method:request.method,headers:Object.fromEntries(headers),body:request.body===null?undefined:await request.text()});
}});const c=new Client({name:'aisn-workerd-fixture',version:'1'},{versionNegotiation:{mode:era==='modern'?{pin:'2026-07-28'}:'legacy'}});
  try{await c.connect(transport);assert.equal(c.getProtocolEra(),era);return await run(c);}finally{await c.close();}
}
const cases=[['protocol_info',{},'ok',[]],['inspect',{target:f.address},'ok',['getGenesisHash','getAccountInfo']],
 ['discover',{target:f.key2},'partial',['getGenesisHash','getAccountInfo','getAccountInfo']],
 ['simulate',{transaction_base64:f.serialized()},'partial',['getGenesisHash','simulateTransaction']],
 ['build_self_test',{fee_payer:f.key},'ok',['getGenesisHash','getAccountInfo','getLatestBlockhash']],
 ['verify_self_test',{signature:f.signature,expected_signer:f.key,expected_challenge:challenge},'ok',['getGenesisHash','getTransaction']],
 ['prepare_feedback',{type:'CAPABILITY_GAP',operation:'inspect',goal_summary:'Test',expected:'A',actual:'B'},'ok',[]]];
function project(v){
  const out=structuredClone(v);out.usage.elapsed_ms=0;
  if(out.operation==='build_self_test'&&out.status==='ok'){
    const r=out.result;assert.match(r.challenge,/^[a-f0-9]{32}$/);assert.equal(r.signed,false);assert.equal(r.submitted,false);
    assert.deepEqual(Buffer.from(r.transaction_base64,'base64'),Buffer.concat([Buffer.from([1]),Buffer.alloc(64),Buffer.from(r.message_base64,'base64')]));
    delete r.challenge;delete r.message_base64;delete r.transaction_base64;
  }
  return out;
}
try{
  const config=await readFile(join(here,'wrangler.toml'),'utf8');
  assert.match(config,/^workers_dev = false$/m);assert.match(config,/^preview_urls = false$/m);
  assert.match(config,/^AISN_REMOTE_RPC_ENABLED = "false"$/m);assert.match(config,/^AISN_REMOTE_PROVIDER_APPROVED = "false"$/m);assert.match(config,/^AISN_REMOTE_PUBLIC_ENABLED = "false"$/m);assert.match(config,/^AISN_REMOTE_PUBLIC_APPROVED = "false"$/m);assert.match(config,/^AISN_REMOTE_ADMISSION_ENABLED = "false"$/m);
  assert.match(config,/^enabled = false$/m);assert.match(config,/^new_sqlite_classes = \["GatewayQuota"\]$/m);
  assert.ok(!/^\s*(routes?|account_id|AISN_REMOTE_RPC_URL)\s*=/m.test(config));
  const env={PATH:process.env.PATH,HOME:temp,XDG_CONFIG_HOME:temp,WRANGLER_SEND_METRICS:'false',CI:'true'};
  const dry=spawnSync(process.execPath,[join(here,'node_modules/wrangler/bin/wrangler.js'),'deploy','--dry-run','--config',join(here,'wrangler.toml'),'--outdir',bundle],{cwd:repo,env,encoding:'utf8',timeout:60000});
  assert.equal(dry.status,0,dry.stderr);assert.match(dry.stdout,/--dry-run: exiting now/);
  for(const filename of await readdir(bundle)){const b=await readFile(join(bundle,filename));assert.ok(!b.includes(secret));assert.ok(!b.includes('x-fixture-host'));}
  console.log('PASS E01 real Wrangler dry-run; bundle bytes:',(await stat(join(bundle,'cloudflare.js'))).size);
  await start({AISN_REMOTE_ADMISSION_ENABLED:'false'},'disabled');
  await expect(get('/health'),503,'QUOTA_UNAVAILABLE');assert.equal(calls.length,0);await stop();
  await start({},'parity');
  const cap=await expect(get('/v1/capabilities'),200);assert.equal(cap.tools.length,7);assert.equal(calls.length,0);
  for(const era of ['legacy','modern']){
    await client(era,async c=>{
      const {tools}=await c.listTools();assert.deepEqual(tools.map(t=>t.name),cap.tools.map(t=>t.name));assert.deepEqual(tools.map(t=>t.inputSchema),cap.tools.map(t=>t.inputSchema));
      for(const [name,args,status,trace] of cases){
        let n=calls.length;const a=await expect(post(name,args,consent),200);assert.equal(a.status,status,name);assert.deepEqual(calls.slice(n),trace);
        n=calls.length;const b=await c.callTool({name,arguments:{...base,...args}});assert.equal(b.isError,false,name);assert.deepEqual(calls.slice(n),trace);
        assert.deepEqual(project(b.structuredContent),project(a));
        if(trace.length)await new Promise(r=>setTimeout(r,2200));
      }
      await assert.rejects(c.callTool({name:'sendTransaction',arguments:base}));
    });
    console.log('PASS E02 real workerd MCP '+era+' and REST seven-tool parity');
  }
  let n=calls.length;
  await expect(get('/health',{headers:{'x-fixture-host':'forged.invalid'}}),403,'HOST_FORBIDDEN');
  await expect(get('/health',{headers:{origin:'https://forged.invalid'}}),403,'ORIGIN_FORBIDDEN');
  await expect(get('/health?x=1'),400,'QUERY_FORBIDDEN');
  await expect(post('simulate',{transaction_base64:f.serialized()}),403,'DATA_CONSENT_REQUIRED');
  await expect(get('/v1/tools/inspect',{method:'POST',headers:{'content-type':'application/json'},body:'x'.repeat(65537)}),413,'BODY_LIMIT');
  assert.equal((await expect(post('inspect',{target:f.address,rpcUrl:'https://forbidden.invalid'}),200)).status,'error');
  assert.equal(calls.length,n);
  for(const mode of ['wrong-genesis','rate-limit','redirect']){
    replyMode=mode;n=calls.length;assert.equal((await expect(post('inspect',{target:f.address}),200)).status,'error');assert.deepEqual(calls.slice(n),['getGenesisHash']);
  }
  replyMode='secret-echo';await expect(post('simulate',{transaction_base64:f.serialized()},consent),503,'RPC_UNAVAILABLE');replyMode='normal';
  console.log('PASS E03 edge denial, consent, upstream faults and credential echo');
  await stop();
  await start({AISN_REMOTE_RPC_UNITS_PER_MINUTE:'12',AISN_REMOTE_RPC_UNITS_PER_HOUR:'12',AISN_REMOTE_RPC_UNITS_PER_DAY:'12',AISN_REMOTE_RPC_UNITS_PER_31_DAYS:'12'},'durable');
  n=calls.length;
  await client('legacy',async c=>{
    const results=await Promise.all([post('inspect',{target:f.address},{authorization:'Bearer incoming-secret'}).then(r=>r.json()),c.callTool({name:'inspect',arguments:{...base,target:f.address}}).then(r=>r.structuredContent)]);
    assert.equal(results.filter(r=>r.status==='ok').length,1);assert.equal(results.filter(r=>r.error?.code==='QUOTA_EXHAUSTED').length,1);
  });
  assert.deepEqual(calls.slice(n),['getGenesisHash','getAccountInfo']);
  await stop();
  await start({AISN_REMOTE_RPC_UNITS_PER_MINUTE:'12',AISN_REMOTE_RPC_UNITS_PER_HOUR:'12',AISN_REMOTE_RPC_UNITS_PER_DAY:'12',AISN_REMOTE_RPC_UNITS_PER_31_DAYS:'12'},'durable');
  await expect(post('inspect',{target:f.address}),429,'QUOTA_EXHAUSTED');assert.equal(calls.length,n+2);await stop();
  console.log('PASS E04 true SQLite DO mixed REST/MCP atomic budget, process restart persistence');
  await start({AISN_REMOTE_MAX_CONCURRENT:'3'},'concurrency');n=calls.length;
  const admission=await Promise.all(Array.from({length:10},()=>get('/health').then(r=>r.status)));
  assert.equal(admission.filter(s=>s===200).length,3);assert.equal(admission.filter(s=>s===429).length,7);assert.equal(calls.length,n);await stop();
  await start({AISN_REMOTE_RPC_ENABLED:'false'},'rpc-off');await expect(get('/health'),200);await expect(post('inspect',{target:f.address}),503,'RPC_DISABLED');assert.equal(calls.length,n);await stop();
  await start({},'no-binding',false);await expect(post('inspect',{target:f.address}),503,'QUOTA_UNAVAILABLE');assert.equal(calls.length,n);await stop();
  await start({AISN_REMOTE_RPC_DISPATCH_PER_2_SECONDS:'1'},'pace');n=calls.length;
  await expect(post('inspect',{target:f.address}),429,'QUOTA_EXHAUSTED');assert.deepEqual(calls.slice(n),['getGenesisHash']);await stop();
  await start({AISN_REMOTE_PROVIDER_APPROVED:'false'},'provider-off');n=calls.length;
  await expect(post('inspect',{target:f.address}),503,'RPC_DISABLED');assert.equal(calls.length,n);await stop();
  console.log('PASS E06 real per-call pace and provider gate');
  await start({...publicVars,AISN_REMOTE_RPC_MODE:'public-devnet',AISN_REMOTE_PROVIDER_APPROVED:'false'},'public-direct');
  n=calls.length;assert.equal((await expect(post('inspect',{target:f.address}),200)).status,'ok');
  assert.deepEqual(routes.slice(n),[publicEndpoint,publicEndpoint]);await stop();
  await start(publicVars,'public-fallback');replyMode='initial-503';n=calls.length;
  const fallback=await expect(post('inspect',{target:f.address}),200);assert.equal(fallback.status,'partial');
  assert.deepEqual(routes.slice(n),[endpoint,publicEndpoint,publicEndpoint]);assert.equal(fallback.usage.rpc_calls,3);assert.ok(fallback.warnings.includes('RPC_PROVIDER_FALLBACK'));
  replyMode='rate-limit';n=calls.length;
  await expect(post('inspect',{target:f.address}),200);assert.deepEqual(routes.slice(n),[endpoint]);replyMode='normal';await stop();
  console.log('PASS E07 actual workerd isolated public RPC route, initial 503 failover, no 429 failover');
  assert.deepEqual(violations,[]);assert.ok(!runtimeLogs.some(line=>line.includes(secret)||line.includes('incoming-secret')));
  console.log('PASS E05 global request leases, kill switches, no binding, zero unexpected outbound');
  console.log('PASS WP10.3E local Wrangler/workerd acceptance; no remote deployment or live RPC.');
}finally{await stop();await rm(temp,{recursive:true,force:true});}
