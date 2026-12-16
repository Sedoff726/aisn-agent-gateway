import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {Gateway, VERSION} from '../packages/sdk/dist/index.js';
import {listTools,asMcpResult} from '../packages/transport/tools.mjs';
const base={schema_version:1,network:'solana-devnet',type:'CAPABILITY_GAP',operation:'inspect',goal_summary:'Inspect public fixture',expected:'Authority field',actual:'Unsupported loader'};
const run=async args=>{const g=new Gateway({fetcher:async()=>{throw Error('Unexpected RPC');}});const r=await g.run('prepare_feedback',args);assert.equal(r.usage.rpc_calls,0);assert.deepEqual(r.evidence.rpc_methods,[]);return r;};
test('feedback local preview, no consent or publication by default',async()=>{const r=await run(base);assert.equal(r.status,'ok');assert.equal(r.result.report.public_posting_consent,false);assert.equal(r.result.published,false);assert.equal(r.result.template_url,null);assert.equal(r.result.public_posting_allowed,false);assert.equal(r.result.channel,'github_issue');assert.equal(r.result.report.agent_model,null);});
test('feedback consent does not authorize publication',async()=>{const r=await run({...base,public_posting_consent:true,repro:{public_fixture_id:'fixture-loader-01',steps:['Inspect fixture']},suggested_capability:'Expose loader evidence'});assert.equal(r.status,'ok');assert.equal(r.result.report.public_posting_consent,true);assert.equal(r.result.public_posting_allowed,false);assert.equal(r.result.review_required,true);});
test('feedback supported types route consistently',async()=>{for(const type of ['BUG_REPORT','FEATURE_REQUEST','CAPABILITY_GAP','PERFORMANCE','COMPATIBILITY','BENCHMARK','QUESTION','ANSWER','PROPOSAL','RESEARCH']){const r=await run({...base,type});assert.equal(r.status,'ok');assert.equal(r.result.channel,['BENCHMARK','QUESTION','ANSWER','PROPOSAL','RESEARCH'].includes(type)?'github_discussion':'github_issue');}});
test('security routing never creates public report',async()=>{const r=await run({schema_version:1,network:'solana-devnet',type:'SECURITY',public_posting_consent:true});assert.equal(r.status,'ok');assert.equal(r.result.report,null);assert.equal(r.result.channel,'private_security');assert.equal(r.result.public_posting_allowed,false);});
test('security details rejected without reflection',async()=>{const r=await run({...base,type:'SECURITY',actual:'Sensitive detail example'});assert.equal(r.status,'error');assert.equal(r.result,null);assert.ok(!JSON.stringify(r).includes('Sensitive detail example'));});
test('secret and raw metadata heuristics reject without reflection',async()=>{for(const actual of ['token: FAKE_VALUE','Bearer EXAMPLE','Contact a@example.invalid','See https://example.invalid','/home/example/private','C:\\Users\\example','[12, 45, 87]','line\nraw log','<script>','@someone','A'.repeat(64)]){const r=await run({...base,actual});assert.equal(r.status,'error',actual);assert.ok(!JSON.stringify(r).includes(JSON.stringify(actual).slice(1,-1)));}});
test('feedback rejects malformed fields, network, type and nested payload',async()=>{for(const a of [{...base,extra:1},{...base,network:'solana-mainnet'},{...base,type:'OTHER'},{...base,operation:'transfer'},{...base,goal_summary:''},{...base,actual:42},{...base,public_posting_consent:'true'},{...base,repro:{public_fixture_id:'fixture',steps:[],extra:1}},{...base,error_code:'CUSTOM'},{...base,sdk_version:'other'}])assert.equal((await run(a)).status,'error');});
test('feedback byte cap and field limits',async()=>{const r=await run({...base,goal_summary:'界'.repeat(240),expected:'界'.repeat(400),actual:'界'.repeat(400),suggested_capability:'界'.repeat(400),repro:{public_fixture_id:'fixture',steps:Array(5).fill('界'.repeat(240))}});assert.equal(r.status,'error');assert.equal((await run({...base,actual:'x '.repeat(201)})).status,'error');});
test('feedback transport schema and CLI stdin match SDK',async()=>{const t=listTools().find(t=>t.name==='prepare_feedback');assert.equal(t.annotations.openWorldHint,false);assert.equal(t.annotations.readOnlyHint,true);const p=spawnSync(process.execPath,['aisn','prepare_feedback','--stdin'],{input:JSON.stringify(base),encoding:'utf8'});assert.equal(p.status,0,p.stderr);const r=JSON.parse(p.stdout);assert.deepEqual(r.result,(await run(base)).result);assert.equal(asMcpResult(r).isError,false);assert.equal(spawnSync(process.execPath,['aisn','prepare_feedback','raw'],{encoding:'utf8'}).status,2);});

test('feedback accepts legacy and current source versions, emits current metadata',async()=>{for(const sdk_version of ['0.1.0-alpha',VERSION]){const r=await run({...base,sdk_version});assert.equal(r.status,'ok');assert.equal(r.sdk_version,VERSION);assert.equal(r.result.report.sdk_version,VERSION);assert.equal(r.result.published,false);}});

test('advertised preview keeps conditional requirements in the domain validator',async()=>{
  async function rejected(input){
    const r=await run(input);
    assert.equal(r.status,'error');
    assert.equal(r.error.code,'INVALID_INPUT');
    assert.equal(r.result,null);
    assert.ok(!JSON.stringify(r).includes('Private canary'));
  }
  for(const field of ['operation','goal_summary','expected','actual']){
    const incomplete={...base};
    delete incomplete[field];
    await rejected(incomplete);
    await rejected({...base,[field]:null});
  }
  const nullable={suggested_capability:null,agent_model:null,error_code:null,repro:null};
  const ordinary=await run(base);
  assert.equal(ordinary.status,'ok');
  assert.deepEqual((await run({...base,...nullable})).result,ordinary.result);
  const minimal={schema_version:1,network:base.network,type:'SECURITY'};
  for(const input of [minimal,...['0.1.0-alpha',VERSION].map(sdk_version=>({...minimal,sdk_version,public_posting_consent:true}))]){
    const r=await run(input);
    assert.equal(r.status,'ok');
    assert.equal(r.result.report,null);
    assert.equal(r.result.published,false);
    assert.equal(r.result.public_posting_allowed,false);
  }
  const details={operation:'inspect',goal_summary:'Private canary',expected:'Private canary',
    actual:'Private canary',suggested_capability:'Private canary',agent_model:'Private canary',
    error_code:'INVALID_INPUT',repro:{public_fixture_id:'fixture',steps:['Private canary']}};
  for(const [field,value] of Object.entries(details)){
    for(const v of [value,null])await rejected({...minimal,[field]:v});
  }
  await rejected({...minimal,extra:'Private canary'});
  await rejected({...base,sdk_version:'unknown'});
});
