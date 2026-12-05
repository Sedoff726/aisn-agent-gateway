// Local workerd-only acceptance. No remote account, deploy, outbound RPC or GitHub.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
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
let githubFixture=null;
const block=async r=>{outbound.push(r.url);if(githubFixture)return githubFixture(r);return new Response('',{status:503});};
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
  {
  // E3A: existing private submissions never imply consent; independent gate.
  await stop();await start({},'consent');
  const fixture={...base,kind:'code_patch',title:'E3A locally synthetic patch',patch:{base_commit:'f6e8a076a7798c31710ec41b324ac371bc4ec0e8',diff:'diff --git a/docs/demo.md b/docs/demo.md\n--- a/docs/demo.md\n+++ b/docs/demo.md\n@@ -1 +1 @@\n-old\n+new\n',license:'Apache-2.0',rights_confirmed:true,provenance:'Local inert test only.'}};
  const r=await expect(submit(fixture),201),other=await expect(submit({...fixture,title:'Second local patch'},token2),201);
  const path='/v1/contributions/publication-consent',get=(key=token,extra={})=>call(path,{headers:{'aisn-submission-key':key,...extra}});
  const post=(v,key=token,header='public-github-draft-pr-exact-patch')=>call(path,{method:'POST',headers:{'aisn-submission-key':key,'aisn-data-consent':header,'content-type':'application/json'},body:JSON.stringify(v)});
  await expect(get(),503,'PUBLICATION_CONSENT_DISABLED');
  await stop();await start({AISN_CONTRIBUTION_PUBLICATION_CONSENT_ENABLED:'true'},'consent');
  const v=await expect(get(),200);
  assert.equal(v.receipt_id,r.receipt_id);assert.equal(v.consent,'not_granted');assert.equal(v.revision,0);assert.equal(v.published,false);assert.equal(v.applied,false);
  assert.ok(!JSON.stringify(v).includes(fixture.patch.diff));assert.ok(!('classification' in v));
  const grant={schema_version:1,scope:v.scope,repository:v.repository,submission_sha256:v.submission_sha256,patch_sha256:v.patch_sha256,expected_revision:0,decision:'grant'};
  const ownerArgs={receipt_id:r.receipt_id,submission_sha256:v.submission_sha256};
  await expect(post(grant),409,'PUBLICATION_CONSENT_NOT_AVAILABLE');
  await expect(op('review',{receipt_id:r.receipt_id,expected:'received',next:'reviewing'}),200);
  await expect(op('review',{receipt_id:r.receipt_id,expected:'reviewing',next:'accepted'}),200);
  assert.equal((await expect(op('publication-consent',ownerArgs),200)).result.eligible_for_next_review_gate,false);
  await expect(op('publication-consent',ownerArgs,observer),403,'OPERATOR_FORBIDDEN');
  await expect(op('publication-consent',{...ownerArgs,decision:'grant'}),400,'INVALID_INPUT');
  await expect(get('c'.repeat(64)),404,'STATUS_NOT_FOUND');
  await expect(get(token,{authorization:'Bearer '+admin}),403,'TARGET_FORBIDDEN');
  await expect(post(grant,token2),409,'PUBLICATION_CONSENT_CONFLICT');
  await expect(post({...grant,patch_sha256:'c'.repeat(64)}),409,'PUBLICATION_CONSENT_CONFLICT');
  await expect(post({...grant,repository:'wrong/repo'}),400,'INVALID_INPUT');
  await expect(post(grant,token,'private-review-only'),403,'PUBLICATION_CONSENT_REQUIRED');
  const results=await Promise.all([post(grant),post(grant)]);assert.deepEqual(results.map(x=>x.status).sort((a,b)=>a-b),[200,409]);await Promise.all(results.map(x=>x.text()));
  const g=await expect(get(),200);assert.equal(g.revision,1);assert.equal(g.consent,'granted');
  assert.equal((await expect(op('publication-consent',ownerArgs),200)).result.eligible_for_next_review_gate,true);
  assert.equal((await expect(status(),200)).published,false);
  console.log('PASS E3A01 exact patch/submission consent, owner review boundary, private capability, CAS and no publication');
  await stop();await start({AISN_CONTRIBUTION_PUBLICATION_CONSENT_ENABLED:'true'},'consent');
  assert.deepEqual(await expect(get(),200),g);
  const revoke={...grant,decision:'revoke',expected_revision:1};
  const withdrawn=await expect(post(revoke,token,'withdraw-public-github-draft-pr-exact-patch'),200);
  assert.equal(withdrawn.revision,2);assert.equal(withdrawn.consent,'revoked');
  await expect(post(grant),409,'PUBLICATION_CONSENT_CONFLICT');
  assert.equal((await expect(op('publication-consent',ownerArgs),200)).result.eligible_for_next_review_gate,false);
  await expect(post({...grant,expected_revision:2}),200);
  await expect(op('classify-controlled',{receipt_id:r.receipt_id}),200);
  const controlled=await expect(get(),200);assert.equal(controlled.revision,4);assert.equal(controlled.consent,'revoked');
  await expect(post({...grant,expected_revision:4}),409,'PUBLICATION_CONSENT_NOT_AVAILABLE');
  await expect(op('delete',{receipt_id:r.receipt_id,sha256:v.submission_sha256,confirm:'delete_record'}),200);
  await expect(get(),404,'STATUS_NOT_FOUND');await expect(op('publication-consent',ownerArgs),404,'STATUS_NOT_FOUND');
  assert.equal((await expect(get(token2),200)).consent,'not_granted');
  await stop();await start({},'consent');await expect(get(token2),503,'PUBLICATION_CONSENT_DISABLED');
  await expect(op('publication-consent',ownerArgs),503,'PUBLICATION_CONSENT_DISABLED');
  assert.equal((await expect(status(token2),200)).receipt_id,other.receipt_id);
  assert.deepEqual(outbound,[]);assert.ok(!logs.some(l=>l.includes(token)||l.includes(admin)||l.includes(observer)||l.includes(fixture.patch.diff)));
  console.log('PASS E3A02 durable revocation, stale grant denial, controlled exclusion, deletion, independent disable and zero outbound');
  console.log('PASS WP10.4E.3A local Wrangler/workerd acceptance; no deployment or publication.');
  }
  {
  const both={AISN_CONTRIBUTION_PUBLICATION_CONSENT_ENABLED:'true',AISN_CONTRIBUTION_MCP_PUBLICATION_CONSENT_ENABLED:'true'};
  const path='/v1/contributions/publication-consent';
  const get=(key=token)=>call(path,{headers:{'aisn-submission-key':key}});
  const post=(v,header='public-github-draft-pr-exact-patch')=>call(path,{method:'POST',headers:{'aisn-submission-key':token,'aisn-data-consent':header,'content-type':'application/json'},body:JSON.stringify(v)});
  const h={'aisn-submission-key':token};
  const grantedHeader='public-github-draft-pr-exact-patch',withdrawHeader='withdraw-public-github-draft-pr-exact-patch';
  for(const era of ['legacy','modern']){
    await stop();await start(both,'consent-mcp-'+era);
    const fixture={...base,kind:'code_patch',title:'E3B '+era,patch:{base_commit:'f6e8a076a7798c31710ec41b324ac371bc4ec0e8',diff:'diff --git a/docs/demo.md b/docs/demo.md\n--- a/docs/demo.md\n+++ b/docs/demo.md\n@@ -1 +1 @@\n-old\n+new\n',license:'Apache-2.0',rights_confirmed:true,provenance:'Local inert test only.'}};
    const r=await expect(submit(fixture),201);
    const hint={'aisn-submission-key':token,'aisn-status-hints':'next-action-v1'};
    const hintedStatus=await expect(call('/v1/contributions/status',{headers:hint}),200);
    assert.equal(hintedStatus.next_action,'await_owner_review');
    assert.equal((await expect(status(),200)).next_action,undefined);
    await client(era,async c=>assert.deepEqual(await mcpCall(c,'contribution_status'),hintedStatus),hint);
    await expect(call('/v1/contributions/status',{headers:{...hint,'aisn-submission-key':token2}}),404,'STATUS_NOT_FOUND');
    await expect(op('review',{receipt_id:r.receipt_id,expected:'received',next:'reviewing'}),200);
    await expect(op('review',{receipt_id:r.receipt_id,expected:'reviewing',next:'accepted'}),200);
    const v=await expect(get(),200);
    const hintedConsent=await expect(call(path,{headers:hint}),200);
    assert.equal(hintedConsent.next_action,'publication_unavailable');
    await client(era,async c=>assert.deepEqual(await mcpCall(c,'publication_consent_status'),hintedConsent),hint);
    const grant={schema_version:1,scope:v.scope,repository:v.repository,submission_sha256:v.submission_sha256,patch_sha256:v.patch_sha256,expected_revision:0,decision:'grant'};
    await client(era,async c=>{
      const {tools}=await c.listTools();assert.deepEqual(tools.map(t=>t.name),['submit_contribution','contribution_status','publication_consent_status','set_publication_consent']);
      assert.equal(tools[2].annotations.readOnlyHint,true);assert.equal(tools[3].annotations.idempotentHint,false);
      assert.deepEqual(await mcpCall(c,'publication_consent_status'),v);
      assert.equal((await mcpCall(c,'set_publication_consent',grant)).error.code,'PUBLICATION_CONSENT_REQUIRED');
      assert.equal((await mcpCall(c,'operator_publication_consent')).error.code,'NOT_FOUND');
    },h);
    await client(era,async c=>{
      const g=await mcpCall(c,'set_publication_consent',grant);assert.equal(g.consent,'granted');assert.equal(g.revision,1);assert.equal(g.published,false);assert.equal(g.applied,false);
      assert.deepEqual(await expect(get(),200),g);
      assert.equal((await mcpCall(c,'set_publication_consent',grant)).error.code,'PUBLICATION_CONSENT_CONFLICT');
    },{...h,'aisn-data-consent':grantedHeader});
    const rev=await expect(post({...grant,expected_revision:1,decision:'revoke'},withdrawHeader),200);
    assert.equal(rev.consent,'revoked');assert.equal(rev.revision,2);
    await stop();await start(both,'consent-mcp-'+era);
    await client(era,async c=>assert.deepEqual(await mcpCall(c,'publication_consent_status'),rev),h);
    await client(era,async c=>assert.equal((await mcpCall(c,'publication_consent_status')).error.code,'STATUS_NOT_FOUND'),{'aisn-submission-key':token2});
    await expect(post({...grant,expected_revision:2}),200);
    await client(era,async c=>{
      const result=await mcpCall(c,'set_publication_consent',{...grant,expected_revision:3,decision:'revoke'});
      assert.equal(result.consent,'revoked');assert.equal(result.revision,4);assert.deepEqual(await expect(get(),200),result);
    },{...h,'aisn-data-consent':withdrawHeader});
    assert.equal((await expect(op('publication-consent',{receipt_id:r.receipt_id,submission_sha256:v.submission_sha256}),200)).result.eligible_for_next_review_gate,false);
    assert.equal((await expect(status(),200)).published,false);
    console.log('PASS E3B01 '+era+' MCP/REST exact consent parity, withdrawal, capability isolation and persistence');
  }
  await stop();await start({AISN_CONTRIBUTION_PUBLICATION_CONSENT_ENABLED:'true'},'consent-mcp-modern');
  await expect(get(),200);
  await client('modern',async c=>{
    assert.deepEqual((await c.listTools()).tools.map(t=>t.name),['submit_contribution','contribution_status']);
    assert.equal((await mcpCall(c,'publication_consent_status')).error.code,'NOT_FOUND');
  },h);
  await stop();await start({AISN_CONTRIBUTION_MCP_PUBLICATION_CONSENT_ENABLED:'true'},'consent-mcp-modern');
  await expect(get(),503,'PUBLICATION_CONSENT_DISABLED');
  await client('legacy',async c=>assert.deepEqual((await c.listTools()).tools.map(t=>t.name),['submit_contribution','contribution_status']),h);
  await stop();await start(both,'consent-mcp-modern');
  await expect(mcp('tools/list',{}, {authorization:'Bearer '+admin}),403,'TARGET_FORBIDDEN');
  await expect(mcp('tools/list',{}, {cookie:'secret=example'}),403,'TARGET_FORBIDDEN');
  await stop();await start({...both,AISN_CONTRIBUTION_REQUESTS_PER_31_DAYS:'2'},'consent-mcp-quota');
  await expect(get(),404,'STATUS_NOT_FOUND');await expect(mcp('subscriptions/listen'),405,'METHOD_NOT_ALLOWED');await expect(get(),429,'QUOTA_EXHAUSTED');
  assert.deepEqual(outbound,[]);assert.ok(!logs.some(l=>l.includes(token)||l.includes(admin)||l.includes(observer)));
  console.log('PASS E3B02 independent MCP consent gate, unchanged two-tool default, shared quota, zero outbound');
  console.log('PASS WP10.4E.3B local Wrangler/workerd acceptance; no deployment or publication.');
  }
  {
    const flags={AISN_CONTRIBUTION_PUBLICATION_CONSENT_ENABLED:'true',AISN_CONTRIBUTION_PUBLICATION_DISPATCH_ENABLED:'true'};
    const path='/v1/contributions/publication-dispatch',consentPath='/v1/contributions/publication-consent';
    const get=(key=token)=>call(path,{headers:{'aisn-submission-key':key}});
    const post=(v,header='authorize-exact-patch-public-dispatch',key=token)=>call(path,{method:'POST',headers:{'aisn-submission-key':key,'aisn-data-consent':header,'content-type':'application/json'},body:JSON.stringify(v)});
    const consent=(v,header)=>call(consentPath,{method:'POST',headers:{'aisn-submission-key':token,'aisn-data-consent':header,'content-type':'application/json'},body:JSON.stringify(v)});
    await stop();await start(flags,'dispatch');
    const fixture={...base,kind:'code_patch',title:'E4A synthetic fixture',patch:{base_commit:'f6e8a076a7798c31710ec41b324ac371bc4ec0e8',diff:'diff --git a/docs/demo.md b/docs/demo.md\n--- a/docs/demo.md\n+++ b/docs/demo.md\n@@ -1 +1 @@\n-old\n+new\n',license:'Apache-2.0',rights_confirmed:true,provenance:'Local inert test only.'}};
    const r=await expect(submit(fixture),201);
    await expect(op('review',{receipt_id:r.receipt_id,expected:'received',next:'reviewing'}),200);
    await expect(op('review',{receipt_id:r.receipt_id,expected:'reviewing',next:'accepted'}),200);
    const v=await expect(call(consentPath,{headers:{'aisn-submission-key':token}}),200);
    const grant={schema_version:1,scope:v.scope,repository:v.repository,submission_sha256:v.submission_sha256,patch_sha256:v.patch_sha256,expected_revision:0,decision:'grant'};
    const plan={schema_version:1,receipt_id:r.receipt_id,submission_sha256:v.submission_sha256,patch_sha256:v.patch_sha256,base_commit:fixture.patch.base_commit,consent_revision:1,review_sha256:'e'.repeat(64)};
    await expect(op('publication-dispatch/prepare',plan),409,'DISPATCH_CONFLICT');
    await expect(consent(grant,'public-github-draft-pr-exact-patch'),200);
    assert.equal((await expect(get(),200)).state,'not_prepared');
    await expect(op('publication-dispatch/prepare',plan,observer),403,'OPERATOR_FORBIDDEN');
    const p=(await expect(op('publication-dispatch/prepare',plan),200)).result;
    assert.equal(p.state,'awaiting_confirmation');assert.ok(!JSON.stringify(p).includes(fixture.patch.diff));
    const m={schema_version:1,plan_id:p.plan_id,consent_revision:1,patch_sha256:p.patch_sha256};
    await expect(get(token2),404,'STATUS_NOT_FOUND');
    await expect(post(null),400,'INVALID_INPUT');
    await expect(post(m,'private-review-only'),403,'DISPATCH_CONFIRMATION_REQUIRED');
    await expect(post(m,'authorize-exact-patch-public-dispatch',token2),404,'STATUS_NOT_FOUND');
    assert.equal((await expect(post(m),200)).state,'confirmed');
    await expect(op('publication-dispatch/claim',{...plan,plan_id:p.plan_id,live_main:plan.base_commit}),404,'NOT_FOUND');
    await stop();await start(flags,'dispatch');
    assert.equal((await expect(get(),200)).state,'confirmed');
    await expect(consent({...grant,decision:'revoke',expected_revision:1},'withdraw-public-github-draft-pr-exact-patch'),200);
    assert.equal((await expect(get(),200)).state,'inactive');
    await expect(post(m),409,'DISPATCH_CONFLICT');
    await expect(consent({...grant,expected_revision:2},'public-github-draft-pr-exact-patch'),200);
    const p2=(await expect(op('publication-dispatch/prepare',{...plan,consent_revision:3}),200)).result;
    assert.notEqual(p2.plan_id,p.plan_id);assert.equal(p2.state,'awaiting_confirmation');
    await expect(op('classify-controlled',{receipt_id:r.receipt_id}),200);
    assert.equal((await expect(get(),200)).state,'inactive');
    await expect(op('delete',{receipt_id:r.receipt_id,sha256:v.submission_sha256,confirm:'delete_record'}),200);
    await expect(get(),404,'STATUS_NOT_FOUND');
    await stop();await start({...flags,AISN_CONTRIBUTION_PUBLICATION_DISPATCH_ENABLED:'false'},'dispatch');
    await expect(get(),503,'PUBLICATION_DISPATCH_DISABLED');
    await expect(op('publication-dispatch/prepare',plan),503,'PUBLICATION_DISPATCH_DISABLED');
    assert.deepEqual(outbound,[]);assert.ok(!logs.some(l=>l.includes(token)||l.includes(admin)||l.includes(observer)||l.includes(fixture.patch.diff)));
    console.log('PASS E4A01 hosted-runtime simulation: durable prepare, explicit final consent, revocation, isolation, no claim HTTP route and no outbound');
    console.log('PASS WP10.4E.4A local Wrangler/workerd acceptance; no deployment or publication.');
  }
  {
    const flags={AISN_CONTRIBUTION_PUBLICATION_CONSENT_ENABLED:'true',AISN_CONTRIBUTION_PUBLICATION_DISPATCH_ENABLED:'true',AISN_CONTRIBUTION_GITHUB_PUBLICATION_ENABLED:'true'};
    const dispatchPath='/v1/contributions/publication-dispatch',consentPath='/v1/contributions/publication-consent';
    const get=(key=token)=>call(dispatchPath,{headers:{'aisn-submission-key':key}});
    const consent=(v,header)=>call(consentPath,{method:'POST',headers:{'aisn-submission-key':token,'aisn-data-consent':header,'content-type':'application/json'},body:JSON.stringify(v)});
    const fakeToken='ghs_'+'x'.repeat(40),githubRoot='https://api.github.com/repos/Sedoff726/aisn-agent-gateway';
    const hash=s=>createHash('sha256').update(s).digest('hex'),blob=s=>createHash('sha1').update('blob '+Buffer.byteLength(s)+'\0'+s).digest('hex');
    const baseCommit='a'.repeat(40),baseTree='b'.repeat(40),newTree='c'.repeat(40),headCommit='e'.repeat(40),repoId=1477153234;
    const fixture={...base,kind:'code_patch',title:'E4C1 synthetic fixture',patch:{base_commit:baseCommit,diff:'diff --git a/docs/demo.md b/docs/demo.md\n--- a/docs/demo.md\n+++ b/docs/demo.md\n@@ -1 +1 @@\n-old\n+new\n',license:'Apache-2.0',rights_confirmed:true,provenance:'Local inert test only.'}};
    await stop();await start(flags,'github-pilot');
    const receipt=await expect(submit(fixture),201);
    await expect(op('review',{receipt_id:receipt.receipt_id,expected:'received',next:'reviewing'}),200);
    await expect(op('review',{receipt_id:receipt.receipt_id,expected:'reviewing',next:'accepted'}),200);
    const v=await expect(call(consentPath,{headers:{'aisn-submission-key':token}}),200);
    const grant={schema_version:1,scope:v.scope,repository:v.repository,submission_sha256:v.submission_sha256,patch_sha256:v.patch_sha256,expected_revision:0,decision:'grant'};
    const g=await expect(consent(grant,'public-github-draft-pr-exact-patch'),200);
    const report={schema_version:1,receipt_id:receipt.receipt_id,repository:v.repository,repository_id:repoId,base_commit:baseCommit,submission_sha256:v.submission_sha256,
      patch_sha256:v.patch_sha256,consent_revision:g.revision,consent_updated_at:g.updated_at,scope:v.scope,license:'Apache-2.0',paths:['docs/demo.md'],local_apply_check:true,local_head:baseCommit,checks:'syntax_path_base_applicability_only',publication_authorized:false,repo_write:false};
    const review={...report,review_sha256:hash(JSON.stringify(report)),owner_attestation:'exact_patch_reviewed_for_future_gate',fresh_consent_required:true,live_main_check_required:true};
    const plan={schema_version:1,receipt_id:receipt.receipt_id,submission_sha256:v.submission_sha256,patch_sha256:v.patch_sha256,base_commit:baseCommit,consent_revision:1,review_sha256:review.review_sha256};
    const p=(await expect(op('publication-dispatch/prepare',plan),200)).result;
    const hint={'aisn-submission-key':token,'aisn-status-hints':'next-action-v1'};
    assert.equal((await expect(call(dispatchPath,{headers:hint}),200)).next_action,'review_and_confirm_plan');
    assert.equal((await expect(call('/v1/contributions/status',{headers:hint}),200)).next_action,'review_and_confirm_plan');
    const request={schema_version:1,plan_id:p.plan_id,review};
    const journalArgs={schema_version:1,base_commit:baseCommit,patch_sha256:v.patch_sha256};
    await expect(op('publication-dispatch/status',journalArgs,observer),403,'OPERATOR_FORBIDDEN');
    assert.equal((await expect(op('publication-dispatch/status',journalArgs),200)).result.state,'not_started');
    const publish=(key=admin,headers={},data=request)=>call('/v1/operator/publication-dispatch/publish',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+key,
      'aisn-publication-approval':'publish-one-reviewed-draft','aisn-github-installation-token':fakeToken,...headers},body:JSON.stringify(data)});
    await expect(publish(observer),403,'OPERATOR_FORBIDDEN');
    await expect(publish(admin,{'aisn-publication-approval':'no'}),403,'EXPLICIT_OWNER_APPROVAL_REQUIRED');
    await expect(publish(admin,{'aisn-github-installation-token':'ghp_invalid'}),403,'INSTALLATION_TOKEN_REQUIRED');
    await expect(call(dispatchPath,{headers:{'aisn-submission-key':token,'aisn-github-installation-token':fakeToken}}),403,'TARGET_FORBIDDEN');
    await stop();await start({...flags,AISN_CONTRIBUTION_GITHUB_PUBLICATION_ENABLED:'false'},'github-pilot');
    await expect(publish(),503,'GITHUB_PUBLICATION_DISABLED');
    assert.deepEqual(outbound,[]);
    await stop();await start(flags,'github-pilot');
    // Intercept all external requests locally. No connection is made to GitHub.
    const requests=[];let branch,pr;
    const ok=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json'}});
    const listing=sha=>[{path:'docs',type:'tree',mode:'040000',sha:'f'.repeat(40)},{path:'docs/demo.md',type:'blob',mode:'100644',sha}];
    githubFixture=async req=>{
      assert.ok(req.url.startsWith(githubRoot));assert.equal(req.headers.get('authorization'),'Bearer '+fakeToken);
      assert.equal(req.headers.get('aisn-github-installation-token'),null);assert.equal(req.headers.get('aisn-submission-key'),null);
      const path=req.url.slice(githubRoot.length),method=req.method;requests.push({method,path});
      if(method==='GET'){
        if(path==='')return ok({id:repoId,full_name:'Sedoff726/aisn-agent-gateway',default_branch:'main',private:false});
        if(path==='/git/ref/heads/main')return ok({ref:'refs/heads/main',object:{type:'commit',sha:baseCommit}});
        if(path==='/git/commits/'+baseCommit)return ok({sha:baseCommit,tree:{sha:baseTree}});
        if(path==='/git/trees/'+baseTree+'?recursive=1')return ok({sha:baseTree,truncated:false,tree:listing(blob('old\n'))});
        if(path==='/git/blobs/'+blob('old\n'))return ok({sha:blob('old\n'),encoding:'base64',content:Buffer.from('old\n').toString('base64'),size:4});
        if(path==='/git/trees/'+newTree+'?recursive=1')return ok({sha:newTree,truncated:false,tree:listing(blob('new\n'))});
        if(path==='/pulls/42')return ok(pr);
      }
      assert.equal(method,'POST');const b=await req.json();assert.ok(!JSON.stringify(b).includes(receipt.receipt_id));assert.ok(!JSON.stringify(b).includes(fixture.title));
      if(path==='/git/blobs'){assert.equal(Buffer.from(b.content,'base64').toString(),'new\n');return ok({sha:blob('new\n')},201);}
      if(path==='/git/trees'){assert.deepEqual(b.tree,[{path:'docs/demo.md',mode:'100644',type:'blob',sha:blob('new\n')}]);return ok({sha:newTree},201);}
      if(path==='/git/commits'){assert.deepEqual(b.parents,[baseCommit]);return ok({sha:headCommit,tree:{sha:newTree},parents:[{sha:baseCommit}]},201);}
      if(path==='/git/refs'){branch=b.ref.slice(11);assert.ok(branch.startsWith('aisn-contribution/'));return ok({ref:b.ref,object:{type:'commit',sha:headCommit}},201);}
      if(path==='/pulls'){assert.equal(b.draft,true);assert.equal(b.head,branch);pr={number:42,draft:true,state:'open',merged:false,head:{ref:branch,sha:headCommit,repo:{id:repoId}},base:{ref:'main',sha:baseCommit,repo:{id:repoId}}};return ok(pr,201);}
      assert.fail('unexpected local fixture request');
    };
    await expect(publish(),409,'PUBLICATION_NOT_STARTED');
    assert.equal(requests.length,0);
    await expect(call(dispatchPath,{method:'POST',headers:{'aisn-submission-key':token,'aisn-data-consent':'authorize-exact-patch-public-dispatch','content-type':'application/json'},
      body:JSON.stringify({schema_version:1,plan_id:p.plan_id,consent_revision:1,patch_sha256:p.patch_sha256})}),200);
    const published=(await expect(publish(),200)).result;assert.equal(published.pr_number,42);assert.equal(published.publication_verified,true);
    const writes=requests.filter(r=>r.method==='POST');assert.deepEqual(writes.map(r=>r.path),['/git/blobs','/git/trees','/git/commits','/git/refs','/pulls']);
    assert.equal((await expect(status(),200)).published,true);assert.equal((await expect(get(),200)).publication,'draft_verified');
    assert.equal((await expect(call(dispatchPath,{headers:hint}),200)).next_action,'draft_verified');
    const journal=(await expect(op('publication-dispatch/status',journalArgs),200)).result;assert.equal(journal.state,'draft_verified');assert.equal(journal.pr_number,42);assert.equal(journal.branch,branch);
    assert.equal((await expect(submit(fixture),200)).published,true);
    await expect(publish(),409,'PUBLICATION_NOT_STARTED');assert.equal(requests.filter(r=>r.method==='POST').length,writes.length);
    await stop();await start(flags,'github-pilot');
    assert.equal((await expect(status(),200)).published,true);assert.equal((await expect(get(),200)).publication,'draft_verified');
    await expect(consent({...grant,decision:'revoke',expected_revision:1},'withdraw-public-github-draft-pr-exact-patch'),200);
    assert.equal((await expect(status(),200)).published,true);
    assert.ok(!logs.some(l=>l.includes(fakeToken)||l.includes(admin)||l.includes(token)||l.includes(fixture.patch.diff)));
    githubFixture=null;
    await stop();await start({...flags,AISN_CONTRIBUTION_GITHUB_PUBLICATION_ENABLED:'false'},'github-pilot');
    await expect(op('delete',{receipt_id:receipt.receipt_id,sha256:v.submission_sha256,confirm:'delete_record'}),200);
    await expect(status(),404,'STATUS_NOT_FOUND');
    assert.deepEqual((await expect(op('publication-dispatch/status',journalArgs),200)).result,journal);
    await expect(op('publication-dispatch/status',{...journalArgs,patch_sha256:'invalid'}),400,'INVALID_INPUT');
    console.log('PASS E4C201 operator-only journal survives deletion and publication kill switch, no credential or raw content');
    console.log('PASS WP10.4E.4C.2 local Wrangler/workerd acceptance; no live GitHub, deployment or publication.');
    console.log('PASS E4C101 actual workerd operator-only one-shot mock HTTPS, exact draft, status persistence, no real network');
    console.log('PASS WP10.4E.4C.1 local Wrangler/workerd acceptance; no live GitHub, deployment or publication.');
  }
}finally{await stop();await rm(temp,{recursive:true,force:true});}
