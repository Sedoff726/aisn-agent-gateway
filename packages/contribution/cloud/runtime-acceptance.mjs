// Local workerd-only acceptance. No remote account, deploy, outbound RPC or GitHub.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Miniflare,convertV4MiniflareOptions} from '../../remote/node_modules/miniflare/dist/src/index.js';
import {Client,StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
const here=dirname(fileURLToPath(import.meta.url)),repo=resolve(here,'../../..');
const temp=await mkdtemp(join(tmpdir(),'aisn-wp104b-')),bundle=join(temp,'bundle');
const host='aisn-contribution-gateway.invalid',root='https://'+host,admin='f'.repeat(64),token='a'.repeat(64),token2='b'.repeat(64),observer='d'.repeat(64);
const base={schema_version:1,kind:'feature_request',title:'Workerd controlled test',summary:'Synthetic private proposal',consent:{private_review:true,public_posting:false,authorized_by_operator:true},patch:null};
const vars={AISN_CONTRIBUTION_HOST:host,AISN_CONTRIBUTION_ENABLED:'true',AISN_CONTRIBUTION_MCP_ENABLED:'true',AISN_CONTRIBUTION_OPERATOR_ENABLED:'true',AISN_CONTRIBUTION_OPERATOR_KEY:admin,AISN_CONTRIBUTION_OBSERVATORY_ENABLED:'true',AISN_CONTRIBUTION_OBSERVATORY_KEY:observer,
  AISN_CONTRIBUTION_REQUESTS_PER_MINUTE:'120',AISN_CONTRIBUTION_REQUESTS_PER_HOUR:'120',AISN_CONTRIBUTION_REQUESTS_PER_DAY:'120',
  AISN_CONTRIBUTION_REQUESTS_PER_31_DAYS:'120',AISN_CONTRIBUTION_MAX_CONCURRENT:'4',AISN_CONTRIBUTION_MAX_ROWS:'1000',
  AISN_CONTRIBUTION_MAX_BYTES:'8388608',AISN_CONTRIBUTION_MAX_NEW_PER_DAY:'100',AISN_CONTRIBUTION_RETENTION_DAYS:'30',
  AISN_CONTRIBUTION_ADMIN_REQUESTS_PER_MINUTE:'60',AISN_CONTRIBUTION_ADMIN_REQUESTS_PER_DAY:'100'};
let mf;const outbound=[],logs=[];
const block=async r=>{outbound.push(r.url);return new Response('',{status:503});};
const front=`export default {fetch(r,e){const h=new Headers(r.headers);h.set('host',h.get('x-fixture-host')??new URL(r.url).host);h.delete('x-fixture-host');return e.TARGET.fetch(new Request(r,{headers:h}));}}`;
const start=async(overrides={},state='base',withDO=true)=>{
  mf=new Miniflare(convertV4MiniflareOptions({host:'127.0.0.1',port:0,cf:false,logRequests:false,
    handleStructuredLogs:entry=>logs.push(JSON.stringify(entry)),resourcePersistencePath:join(temp,state),
    workers:[{name:'test-front',modules:true,script:front,serviceBindings:{TARGET:'contribution'},outboundService:block},
      {name:'contribution',modules:true,modulesRoot:bundle,scriptPath:join(bundle,'worker.js'),compatibilityDate:'2026-12-04',compatibilityFlags:['fetch_redirect_error'],
        durableObjects:withDO?{CONTRIBUTION_QUEUE:{className:'ContributionQueue',useSQLite:true}}:{},bindings:{...vars,...overrides},outboundService:block}]}));
  await mf.ready;
};
const stop=async()=>{if(mf){const running=mf;mf=undefined;await running.dispose();}};
const call=(path,init)=>mf.dispatchFetch(root+path,init);
const submit=(data=base,key=token,headers={})=>call('/v1/contributions',{method:'POST',headers:{'content-type':'application/json','aisn-data-consent':'private-review-only','aisn-submission-key':key,...headers},body:typeof data==='string'?data:JSON.stringify(data)});
const status=(key=token)=>call('/v1/contributions/status',{headers:{'aisn-submission-key':key}});
const op=(name,data,key=admin)=>call('/v1/operator/'+name,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+key},body:JSON.stringify(data)});
async function expect(p,code,errorCode){
  const r=await p,raw=await r.text();assert.equal(r.status,code,raw);assert.ok(!raw.includes(admin));assert.ok(!raw.includes(token));assert.ok(!raw.includes(observer));
  const data=JSON.parse(raw);if(errorCode)assert.equal(data.error.code,errorCode,raw);return data;
}
const mcp=(method,params={},headers={},id=1)=>call('/mcp',{method:'POST',headers:{'content-type':'application/json','accept':'application/json, text/event-stream',...headers},body:JSON.stringify({jsonrpc:'2.0',method,params,id})});
const mcpHeaders={'aisn-data-consent':'private-review-only','aisn-submission-key':token};
async function client(era,run,extra=mcpHeaders){
 const transport=new StreamableHTTPClientTransport(new URL(root+'/mcp'),{fetch:async(input,init)=>{
   const req=new Request(input,init),headers=new Headers(req.headers);
   for(const [k,v] of Object.entries(extra))headers.set(k,v);
   const r=await mf.dispatchFetch(req.url,{method:req.method,headers:Object.fromEntries(headers),body:req.body===null?undefined:await req.text()});
   const raw=await r.clone().text();assert.ok(!raw.includes(admin));assert.ok(!raw.includes(token));assert.ok(!raw.includes(observer));assert.ok(!raw.includes(token2));
   return r;
 }});
 const c=new Client({name:'aisn-contribution-fixture',version:'1'},{versionNegotiation:{mode:era==='modern'?{pin:'2026-07-28'}:'legacy'}});
 try{await c.connect(transport);assert.equal(c.getProtocolEra(),era);return await run(c);}finally{await c.close();}
}
const mcpCall=async(c,name,args={})=>{const r=await c.callTool({name,arguments:args});const v=r.structuredContent;assert.equal(r.isError,v.status==='error');assert.equal(JSON.parse(r.content[0].text).status,v.status);return v;};
try{
  const dry=spawnSync(process.execPath,[join(repo,'packages/remote/node_modules/wrangler/bin/wrangler.js'),'deploy','--dry-run','--config',join(here,'wrangler.toml'),'--outdir',bundle],{cwd:repo,env:{...process.env,WRANGLER_SEND_METRICS:'false'},encoding:'utf8',timeout:60000});
  assert.equal(dry.status,0,dry.stderr);assert.match(dry.stdout,/--dry-run: exiting now/);
  console.log('PASS B01 real Wrangler dry-run; bundle bytes:',(await stat(join(bundle,'worker.js'))).size);
  await start();
  const first=await expect(submit(),201);assert.equal(first.status,'received_for_review');assert.equal(first.published,false);
  assert.equal((await expect(submit(),200)).receipt_id,first.receipt_id);
  await expect(submit(base,token2),409,'DUPLICATE_CONTENT');
  await expect(submit({...base,title:'Different'}),409,'SUBMISSION_CONFLICT');
  assert.equal((await expect(status(),200)).status,'received');await expect(status(token2),404,'STATUS_NOT_FOUND');
  await expect(status(first.receipt_id),404,'STATUS_NOT_FOUND');
  await expect(submit(base,token,{'aisn-data-consent':'none'}),403,'CONSENT_REQUIRED');
  await expect(submit('{broken'),400,'INVALID_INPUT');
  await expect(submit('x'.repeat(32769)),413,'BODY_LIMIT');
  await expect(call('/v1/contributions',{method:'GET'}),405,'METHOD_NOT_ALLOWED');
  await expect(call('/v1/contributions/status?key=secret'),403,'TARGET_FORBIDDEN');
  await expect(call('/v1/contributions/status',{headers:{'x-fixture-host':'wrong.invalid'}}),403,'TARGET_FORBIDDEN');
  await expect(op('export',{after:null,limit:10},token2),403,'OPERATOR_FORBIDDEN');
  await expect(op('export',{after:null,limit:11}),400,'INVALID_INPUT');
  const exported=(await expect(op('export',{after:null,limit:10}),200)).result.records;
  assert.equal(exported.length,1);assert.equal(exported[0].receipt_id,first.receipt_id);assert.deepEqual(exported[0].submission,base);
  assert.ok(!JSON.stringify(exported).includes('token_digest'));
  console.log('PASS B02 receipt, retry, private status, consent, invalid/bounded payload and operator auth');
  await expect(op('review',{receipt_id:first.receipt_id,expected:'received',next:'accepted'}),409,'INVALID_TRANSITION');
  await expect(op('review',{receipt_id:first.receipt_id,expected:'received',next:'reviewing'}),200);
  await expect(op('classify-controlled',{receipt_id:first.receipt_id}),200);
  await expect(op('review',{receipt_id:first.receipt_id,expected:'reviewing',next:'accepted'}),200);
  await expect(op('review',{receipt_id:first.receipt_id,expected:'accepted',next:'published'}),409,'INVALID_TRANSITION');
  const visible=await expect(status(),200);assert.equal(visible.status,'accepted');assert.equal(visible.published,false);assert.ok(!('classification' in visible));
  console.log('PASS B03 operator-only moderation and control classification; no publication');
  await stop();
  await start();
  const persisted=(await expect(op('export',{after:null,limit:1}),200)).result.records[0];
  assert.equal(persisted.review_status,'accepted');assert.equal(persisted.classification,'controlled');assert.equal((await expect(status(),200)).status,'accepted');
  await expect(op('delete',{receipt_id:first.receipt_id,sha256:token2,confirm:'delete_record'}),409,'REVIEW_CONFLICT');
  assert.equal((await expect(op('purge-expired',{confirm:'purge_expired'}),200)).result.deleted,0);
  await expect(op('delete',{receipt_id:first.receipt_id,sha256:persisted.sha256,confirm:'delete_record'}),200);
  await expect(status(),404,'STATUS_NOT_FOUND');
  assert.equal((await expect(op('export',{after:null,limit:10}),200)).result.records.length,0);
  console.log('PASS B04 true SQLite DO persistence, explicit purge/delete with confirmation');
  await stop();
  // Long-window quota to avoid crossing minute boundary; invalid/status/duplicates count.
  await start({AISN_CONTRIBUTION_REQUESTS_PER_31_DAYS:'4'},'quotas');
  const q=await expect(submit(),201);await expect(submit(),200);
  await expect(submit('{broken'),400,'INVALID_INPUT');await expect(status(),200);
  await expect(submit({...base,title:'Next'},token2),429,'QUOTA_EXHAUSTED');
  await stop();await start({AISN_CONTRIBUTION_REQUESTS_PER_31_DAYS:'4'},'quotas');
  await expect(status(),429,'QUOTA_EXHAUSTED');
  const rr=(await expect(op('export',{after:null,limit:10}),200)).result.records;assert.equal(rr.length,1);assert.equal(rr[0].receipt_id,q.receipt_id);
  await stop();
  await start({AISN_CONTRIBUTION_REQUESTS_PER_31_DAYS:'1'},'parallel');
  const responses=await Promise.all([submit(),submit({...base,title:'Other'},token2)]);
  assert.deepEqual(responses.map(x=>x.status).sort(),[201,429]);await Promise.all(responses.map(x=>x.text()));
  console.log('PASS B05 durable attempt budgets across restart, concurrent atomicity, separate authenticated operator budget');
  await stop();await start({AISN_CONTRIBUTION_MAX_NEW_PER_DAY:'1'},'daily');
  const daily=await expect(submit(),201);const row=(await expect(op('export',{after:null,limit:10}),200)).result.records[0];
  await expect(op('delete',{receipt_id:daily.receipt_id,sha256:row.sha256,confirm:'delete_record'}),200);
  await expect(submit({...base,title:'Other'},token2),429,'QUOTA_EXHAUSTED');
  await stop();await start({AISN_CONTRIBUTION_MAX_ROWS:'2'},'capacity');
  const x=await expect(submit(),201),y=await expect(submit({...base,title:'Second'},token2),201);
  await expect(submit({...base,title:'Third'},'c'.repeat(64)),503,'INBOX_FULL');
  const page1=(await expect(op('export',{after:null,limit:1}),200)).result;
  assert.equal(page1.records.length,1);assert.equal(page1.next_cursor,page1.records[0].receipt_id);
  const page2=(await expect(op('export',{after:page1.next_cursor,limit:1}),200)).result;
  assert.equal(page2.records.length,1);assert.equal(page2.next_cursor,null);
  assert.deepEqual([page1.records[0].receipt_id,page2.records[0].receipt_id].sort(),[x.receipt_id,y.receipt_id].sort());
  console.log('PASS B07 bounded storage, cursor pagination and full-inbox denial');
  await stop();
  await start({AISN_CONTRIBUTION_ENABLED:'false'},'quotas');
  await expect(submit(),503,'INTAKE_DISABLED');assert.equal((await expect(op('export',{after:null,limit:10}),200)).result.records.length,1);
  await stop();await start({AISN_CONTRIBUTION_OPERATOR_ENABLED:'false'},'quotas');
  await expect(op('export',{after:null,limit:10}),403,'OPERATOR_FORBIDDEN');
  await stop();await start({},'none',false);await expect(submit(),503,'CONFIG_UNAVAILABLE');
  await stop();await start({AISN_CONTRIBUTION_REQUESTS_PER_DAY:'broken'},'badconfig');await expect(submit(),503,'CONFIG_UNAVAILABLE');
  assert.deepEqual(outbound,[]);assert.ok(!logs.some(l=>l.includes(admin)||l.includes(token)||l.includes(base.summary)));
  console.log('PASS B06 daily new-record budget survives deletion, independent kill switches, missing binding, bad config and zero outbound');
  console.log('PASS WP10.4B local Wrangler/workerd acceptance; no remote deployment.');
  await stop();await start({},'mcp-parity');
  for(const era of ['legacy','modern']){
    const key=era==='legacy'?token:token2, fixture=era==='legacy'?{...base,title:'MCP '+era}:{...base,title:'MCP code patch',kind:'code_patch',patch:{base_commit:'389c7b59ac734e80f75fe4605441548b725b1658',diff:'diff --git a/docs/demo.md b/docs/demo.md\n--- a/docs/demo.md\n+++ b/docs/demo.md\n@@ -1 +1 @@\n-old\n+new\n',license:'Apache-2.0',rights_confirmed:true,provenance:'Synthetic controlled patch; never applied.'}};
    await client(era,async c=>{
      const {tools}=await c.listTools();
      assert.deepEqual(tools.map(x=>x.name),['submit_contribution','contribution_status']);
      assert.equal(tools[0].annotations.readOnlyHint,false);
      assert.equal(tools[1].annotations.readOnlyHint,true);
      assert.equal((await mcpCall(c,'contribution_status')).error.code,'STATUS_NOT_FOUND');
      const r=await mcpCall(c,'submit_contribution',fixture);assert.equal(r.status,'received_for_review');assert.equal(r.duplicate,false);assert.equal(r.published,false);assert.equal(r.applied,false);
      const known=await expect(status(key),200);assert.equal(known.receipt_id,r.receipt_id);
      const rest=await expect(submit(fixture,key),200);assert.equal(rest.receipt_id,r.receipt_id);
      assert.equal((await mcpCall(c,'submit_contribution',fixture)).duplicate,true);
      assert.equal((await mcpCall(c,'submit_contribution',{...fixture,title:'changed'})).error.code,'SUBMISSION_CONFLICT');
      assert.equal((await mcpCall(c,'contribution_status',{receipt_id:r.receipt_id})).error.code,'INVALID_INPUT');
      assert.equal((await mcpCall(c,'submit_contribution',{...fixture,consent:{...fixture.consent,public_posting:true}})).error.code,'CONSENT_REQUIRED');
      assert.equal((await mcpCall(c,'operator_export')).error.code,'NOT_FOUND');
      await expect(op('classify-controlled',{receipt_id:r.receipt_id}),200);
      await expect(op('review',{receipt_id:r.receipt_id,expected:'received',next:'rejected'}),200);
      const visible=await mcpCall(c,'contribution_status');assert.equal(visible.status,'rejected');assert.ok(!('classification' in visible));
      assert.equal(visible.receipt_id,r.receipt_id);
    },{...mcpHeaders,'aisn-submission-key':key});
    console.log('PASS C01 actual workerd '+era+' MCP/REST parity, same receipt, idempotency and reviewed status');
  }
  await client('legacy',async c=>{
    assert.equal((await mcpCall(c,'submit_contribution',base)).error.code,'CONSENT_REQUIRED');
    assert.equal((await mcpCall(c,'contribution_status')).error.code,'STATUS_NOT_FOUND');
  },{});
  await client('modern',async c=>assert.equal((await mcpCall(c,'submit_contribution',base)).error.code,'SUBMISSION_KEY_REQUIRED'),{'aisn-data-consent':'private-review-only'});
  await expect(mcp('tools/list',{}, {authorization:'Bearer '+admin}),403,'TARGET_FORBIDDEN');
  await expect(mcp('tools/list',{},mcpHeaders,token),400,'INVALID_INPUT');
  await expect(mcp('tools/list',{}, {...mcpHeaders,'mcp-name':token}),400,'INVALID_INPUT');
  await expect(call('/mcp',{method:'POST',headers:{'content-type':'application/json',...mcpHeaders},body:JSON.stringify({jsonrpc:'2.0',method:'tools/call',params:{name:'submit_contribution',arguments:base}})}),400,'INVALID_INPUT');
  await expect(mcp('subscriptions/listen'),405,'METHOD_NOT_ALLOWED');
  await expect(call('/mcp',{method:'GET'}),405,'METHOD_NOT_ALLOWED');
  await expect(call('/mcp',{method:'POST',headers:{'content-type':'application/json'},body:'x'.repeat(65537)}),413,'BODY_LIMIT');
  await expect(call('/mcp',{method:'POST',headers:{'content-type':'application/json'},body:'[{"jsonrpc":"2.0","method":"tools/list","id":1}]'}),405,'METHOD_NOT_ALLOWED');
  assert.equal((await expect(op('export',{after:null,limit:10}),200)).result.records.length,2);
  console.log('PASS C02 MCP consent, capability isolation, no operator tools, malformed/bounded requests');
  await stop();await start({AISN_CONTRIBUTION_MCP_ENABLED:'false'},'mcp-disabled');
  await expect(mcp('tools/list'),503,'MCP_DISABLED');await expect(submit(),201);
  await stop();await start({AISN_CONTRIBUTION_ENABLED:'false'},'mcp-disabled');
  await expect(mcp('tools/list'),503,'INTAKE_DISABLED');
  await stop();await start({AISN_CONTRIBUTION_REQUESTS_PER_31_DAYS:'2'},'mcp-shared-quota');
  await expect(submit(),201);await expect(mcp('subscriptions/listen'),405,'METHOD_NOT_ALLOWED');await expect(status(),429,'QUOTA_EXHAUSTED');await expect(mcp('tools/list'),429,'QUOTA_EXHAUSTED');
  await stop();await start({AISN_CONTRIBUTION_REQUESTS_PER_31_DAYS:'2'},'mcp-shared-quota');
  await expect(mcp('tools/list'),429,'QUOTA_EXHAUSTED');assert.equal((await expect(op('export',{after:null,limit:10}),200)).result.records.length,1);
  assert.deepEqual(outbound,[]);assert.ok(!logs.some(l=>l.includes(admin)||l.includes(token)||l.includes(token2)||l.includes(base.summary)));
  console.log('PASS C03 independent MCP kill switch, shared durable REST/MCP admission, restart and zero outbound');
  console.log('PASS WP10.4C.2 local Wrangler/workerd acceptance; no remote deployment.');
  {
  await stop();await start({},'summary');
  const firstSummary=(await expect(op('observatory-summary',{schema_version:1},observer),200)).result;
  assert.equal(firstSummary.retained_records,0);assert.equal(firstSummary.cumulative_records,null);
  const controlled=await expect(submit(),201),other=await expect(submit({...base,title:'Unverified fixture'},token2),201);
  await expect(submit({...base,title:'Unverified fixture'},token2),200);
  await expect(op('classify-controlled',{receipt_id:controlled.receipt_id}),200);
  await expect(op('review',{receipt_id:controlled.receipt_id,expected:'received',next:'rejected'}),200);
  await expect(op('review',{receipt_id:other.receipt_id,expected:'received',next:'reviewing'}),200);
  await expect(op('review',{receipt_id:other.receipt_id,expected:'reviewing',next:'accepted'}),200);
  const verifySummary=async()=>{
    const r=(await expect(op('observatory-summary',{schema_version:1},observer),200)).result;
    assert.equal(r.retained_records,2);assert.equal(r.controlled_records,1);assert.equal(r.unverified_records,1);
    assert.equal(r.review_state_by_classification.controlled.rejected,1);assert.equal(r.review_state_by_classification.unverified.accepted,1);
    assert.equal(r.independent_agents_verified,null);assert.equal(r.published_records,null);assert.equal(r.coverage,'retained_only_not_cumulative');
    assert.ok(!JSON.stringify(r).includes(controlled.receipt_id));assert.ok(!JSON.stringify(r).includes(base.summary));
  };
  await verifySummary();
  await expect(op('observatory-summary',{schema_version:1},admin),200);
  await expect(op('observatory-summary',{schema_version:1},token),403,'OPERATOR_FORBIDDEN');
  await expect(op('observatory-summary',{schema_version:1,extra:true},observer),400,'INVALID_INPUT');
  for(const [route,data] of [['export',{after:null,limit:1}],['review',{receipt_id:other.receipt_id,expected:'accepted',next:'rejected'}],['classify-controlled',{receipt_id:other.receipt_id}],['delete',{receipt_id:other.receipt_id,sha256:token,confirm:'delete_record'}],['purge-expired',{confirm:'purge_expired'}]])await expect(op(route,data,observer),403,'OPERATOR_FORBIDDEN');
  await expect(mcp('tools/list',{}, {authorization:'Bearer '+observer}),403,'TARGET_FORBIDDEN');
  console.log('PASS D01 private grouped snapshot, control exclusion, scoped read-only credential and no raw content');
  await stop();await start({},'summary');await verifySummary();
  const exported=(await expect(op('export',{after:null,limit:10}),200)).result.records;
  const row=exported.find(r=>r.receipt_id===other.receipt_id);
  await expect(op('delete',{receipt_id:other.receipt_id,sha256:row.sha256,confirm:'delete_record'}),200);
  const remaining=(await expect(op('observatory-summary',{schema_version:1},observer),200)).result;
  assert.equal(remaining.retained_records,1);assert.equal(remaining.unverified_records,0);assert.equal(remaining.cumulative_records,null);
  await stop();await start({AISN_CONTRIBUTION_OBSERVATORY_ENABLED:'false'},'summary');
  await expect(op('observatory-summary',{schema_version:1},admin),503,'OBSERVATORY_DISABLED');
  await expect(op('observatory-summary',{schema_version:1},observer),403,'OPERATOR_FORBIDDEN');
  await stop();await start({AISN_CONTRIBUTION_OPERATOR_ENABLED:'false'},'summary');
  await expect(op('observatory-summary',{schema_version:1},observer),403,'OPERATOR_FORBIDDEN');
  await stop();await start({AISN_CONTRIBUTION_ENABLED:'false',AISN_CONTRIBUTION_ADMIN_REQUESTS_PER_DAY:'1'},'summary-budget');
  await expect(op('observatory-summary',{schema_version:1},observer),200);
  await expect(op('export',{after:null,limit:1},admin),429,'QUOTA_EXHAUSTED');
  assert.deepEqual(outbound,[]);assert.ok(!logs.some(l=>l.includes(observer)));
  console.log('PASS D02 persistence, deletion semantics, disable switches, shared operator budget, zero outbound');
  console.log('PASS WP10.4D.1 local Wrangler/workerd acceptance; no remote deployment.');
  }
}finally{await stop();await rm(temp,{recursive:true,force:true});}
