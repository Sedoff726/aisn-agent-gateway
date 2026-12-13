// Fixed unprivileged integration harness for the exact M09 staging lane.
// No configurable URL, no user data, no cgroup or namespace changes.
import { createServer } from 'node:http';
import { mkdtempSync,mkdirSync,chmodSync,rmSync,writeFileSync,readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { GENESIS } from '#aisn/sdk';
import { build } from '../../tests/ams/m09-lab-fixture.mjs';
import { isDeepStrictEqual as same } from 'node:util';
import { assessStagedSystemCapture,assessStagedPrefix } from '../../packages/live-read/independent-assessment.mjs';
import { digest,jsonBytes,requireJournal as check } from '../../packages/broker/journal/primitives.mjs';
import { bindAmsStaging,prepareAmsRoleHandoff,runAmsStagedRead,signAmsStagingCheckpoint,publishAmsStagingCheckpoint } from '../../packages/live-read/ams-staging-admission.mjs';
import { provisionStagingJournal,readStagedArtifact,runDurableStagedRead,finalizeFencedStagedRead } from '../../packages/live-read/durable-stage.mjs';
import { initializeStagingHolder,readStagingHolder,ackStagingHead } from '../../packages/live-read/staging-holder.mjs';
import { prepareProtectedAmsRuntime } from '../../packages/live-read/protected-runtime-plan.mjs';
import { prepareQualificationReview,decideLiveQualification } from '../../packages/live-read/qualification-review.mjs';

const ADDRESS='11111111111111111111111111111112';
const SYSTEM='11111111111111111111111111111111';
const SCENARIOS=['normal','wrong-genesis','wrong-owner','duplicate-json'];
const flags={authority:'UNVERIFIED',verdict:'UNKNOWN',coverage:'UNPROVEN',protected_qualification:'NOT_RUN',live_execution:'NOT_RUN',runtime_admission:'DENIED'};
const requests=[
  jsonBytes({jsonrpc:'2.0',id:1,method:'getGenesisHash',params:[]}),
  jsonBytes({jsonrpc:'2.0',id:2,method:'getAccountInfo',params:[ADDRESS,{encoding:'base64',commitment:'confirmed',dataSlice:{offset:0,length:0}}]})
];
function fixtureResponse(scenario,id){
  if(id===1)return jsonBytes({jsonrpc:'2.0',id,result:scenario==='wrong-genesis'?'wrong-genesis':GENESIS});
  if(scenario==='duplicate-json')return Buffer.from('{"jsonrpc":"2.0","id":2,"id":2,"result":null}');
  return jsonBytes({jsonrpc:'2.0',id,result:{context:{slot:123},value:{owner:scenario==='wrong-owner'?ADDRESS:SYSTEM,executable:false,lamports:42,space:0,rentEpoch:0,data:['','base64']}}});
}
// Separate, fixed synthetic loopback channel. It consumes no normal RPC calls.
export const PAIR_WIRE_PORT=23457;
export async function startM09PairWire(run,port=PAIR_WIRE_PORT){
  check(typeof run==='string'&&/^[0-9a-f]{32}$/.test(run)&&(port===0||port===PAIR_WIRE_PORT),'PAIR_WIRE_IDENTITY');
  let poisoned=false,busy=false,closed=false,attempts=0;
  const exchanges=[];
  let resolveCompletion;
  const completion=new Promise(resolve=>{resolveCompletion=resolve;});
  const stop=()=>{
    if(closed)return;
    closed=true;
    server.close(()=>resolveCompletion(poisoned||exchanges.length!==2?
      {event:'PAIR_WIRE_FAILED'}:{event:'PAIR_WIRE',endpoint_run:run,attempts,exchanges}));
  };
  const server=createServer({maxHeaderSize:4096,requestTimeout:3000,headersTimeout:2000},(req,res)=>{
    attempts++;
    const reject=()=>{poisoned=true;res.writeHead(400,{'connection':'close'});res.end();stop();};
    if(closed||poisoned||busy||attempts!==exchanges.length+1||attempts>2||
      req.method!=='POST'||req.url!=='/pair-wire'||req.headers['content-type']!=='application/json'||
      req.socket.remoteAddress!=='127.0.0.1'){reject();return;}
    busy=true;let done=false,size=0;const chunks=[];
    req.on('data',chunk=>{
      if(done)return;
      size+=chunk.length;
      if(size>256){done=true;reject();req.destroy();return;}
      chunks.push(chunk);
    });
    req.on('error',()=>{if(!done){done=true;poisoned=true;stop();}});
    req.on('aborted',()=>{if(!done){done=true;poisoned=true;stop();}});
    req.on('end',()=>{
      if(done)return;
      done=true;busy=false;
      const body=Buffer.concat(chunks);
      const m=/^\{"format":"AISN-M09-PAIR-WIRE-v1","run":"([0-9a-f]{32})","id":1\}$/.exec(body.toString('ascii'));
      if(poisoned||!m||!body.equals(Buffer.from(m[0]))||(m[1]===run)!==(attempts===2)){reject();return;}
      const status=attempts===1?403:200;
      const payload=Buffer.from(JSON.stringify({format:'AISN-M09-PAIR-WIRE-RESPONSE-v1',endpoint_run:run,
        request_sha256:digest(body),decision:status===403?'DENIED':'MATCH'}));
      exchanges.push({run:m[1],status,request_sha256:digest(body),response_sha256:digest(payload)});
      res.writeHead(status,{'content-type':'application/json','content-length':payload.length,'connection':'close'});
      res.end(payload,()=>{if(status===200)stop();});
    });
  });
  server.on('clientError',(_,socket)=>{poisoned=true;socket.destroy();stop();});
  await new Promise((resolve,reject)=>{
    server.once('error',reject);server.listen(port,'127.0.0.1',()=>{server.removeListener('error',reject);resolve();});
  });
  return {port:server.address().port,completion,close:async()=>{stop();server.closeAllConnections();await completion;}};
}
// Strict fixture endpoint accepts the exact two request byte patterns and
// consumes them once. It never proxies, retries, or contacts a provider.
export async function startM09FixtureEndpoint(scenario='normal'){
  check(SCENARIOS.includes(scenario),'SCENARIO');
  let accepted=0,denied=0,attempts=0,busy=false,poisoned=false;
  const exchanges=[];let fenced=false;
  const server=createServer({maxHeaderSize:4096,requestTimeout:3000,headersTimeout:2000},(req,res)=>{
    attempts++;
    const reject=()=>{denied++;poisoned=true;res.writeHead(400,{'connection':'close'});res.end();};
    if(fenced||poisoned||busy||accepted>=2||req.method!=='POST'||req.url!=='/rpc'||req.headers['content-type']!=='application/json'||
      req.socket.remoteAddress!=='127.0.0.1'){reject();return;}
    busy=true;let size=0,done=false;const chunks=[];
    req.on('data',chunk=>{
      if(done)return;size+=chunk.length;
      if(size>512){done=true;busy=false;reject();req.destroy();return;}
      chunks.push(chunk);
    });
    req.on('error',()=>{if(!done){done=true;busy=false;poisoned=true;denied++;}});
    req.on('end',()=>{
      if(done)return;done=true;busy=false;
      const body=Buffer.concat(chunks);
      if(poisoned||!body.equals(requests[accepted])){reject();return;}
      const id=++accepted;
      const payload=fixtureResponse(scenario,id);
      exchanges.push({id,request_sha256:digest(body),response_sha256:digest(payload)});
      res.writeHead(200,{'content-type':'application/json','content-length':payload.length,'connection':'close'}).end(payload);
    });
  });
  server.maxConnections=4;server.maxRequestsPerSocket=1;server.setTimeout(3000,s=>s.destroy());
  await new Promise((ok,no)=>{server.once('error',no);server.listen(0,'127.0.0.1',ok);});
  const observe=()=>({attempts,accepted,denied,exchanges:structuredClone(exchanges)});
  let closing;
  const close=()=>closing??=new Promise((ok,no)=>{
    server.close(e=>e?no(e):ok());server.closeIdleConnections();
  });
  return {port:server.address().port,observe,close,
    fence:async()=>{check(!fenced,'FENCE_REPLAY');fenced=true;const pending_at_fence=busy;
      await close();return {...observe(),pending_at_fence};}};
}
// Exact comparison over an independent closed producer observation and a
// journal already checked against the holder's external history.
export function compareM09FencedObservation(observed,artifacts){
  const exact=(o,keys)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
  check(exact(observed,['event','attempts','accepted','denied','exchanges','pending_at_fence'])&&
    observed.event==='DONE'&&observed.pending_at_fence===false&&observed.attempts===2&&observed.accepted===2&&observed.denied===0&&
    Array.isArray(observed.exchanges)&&observed.exchanges.length===2,'FENCE_OBSERVATION');
  const bytes=artifacts.filter(a=>a.meta.kind==='RESERVE'||a.meta.kind==='HTTP');
  check(bytes.length===4&&observed.exchanges.every((e,i)=>
    exact(e,['id','request_sha256','response_sha256'])&&e.id===i+1&&
    bytes[i*2].meta.kind==='RESERVE'&&bytes[i*2+1].meta.kind==='HTTP'&&
    digest(bytes[i*2].bytes)===e.request_sha256&&digest(bytes[i*2+1].bytes)===e.response_sha256),'BYTE_MISMATCH');
}
// Independent comparison for the three fixed negative endpoint fixtures.
// A denied process, missing evidence or a wrong scenario is not a match.
const NEGATIVE = Object.freeze({
  'wrong-genesis': {count:1,code:'NETWORK_MISMATCH',outcome:'FAIL'},
  'wrong-owner': {count:2,code:'RESULT_MISMATCH',outcome:'FAIL'},
  'duplicate-json': {count:2,code:'MALFORMED_INPUT',outcome:'UNKNOWN'}
});
export function auditM09Negative({scenario,journal,holder,observed}){
  check(Object.hasOwn(NEGATIVE,scenario),'NEGATIVE_SCENARIO');
  const spec=NEGATIVE[scenario],state=readStagingHolder(holder);
  const exact=(o,keys)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
  check(!state.latest&&state.history.length===1+2*spec.count,'NEGATIVE_HISTORY');
  const head=state.history.at(-1).head,cfg={...journal,expected:head,expectedHistory:state.history};
  const c=readStagedArtifact(cfg);
  check(c.terminal===null&&c.head.ordinal===2*spec.count&&c.reserved===spec.count&&c.responded===spec.count,'NEGATIVE_PREFIX');
  check(exact(observed,['event','attempts','accepted','denied','exchanges','pending_at_fence'])&&
    observed.event==='DONE'&&observed.pending_at_fence===false&&observed.attempts===spec.count&&
    observed.accepted===spec.count&&observed.denied===0&&Array.isArray(observed.exchanges)&&
    observed.exchanges.length===spec.count,'NEGATIVE_OBSERVATION');
  check(c.artifacts.length===2*spec.count&&observed.exchanges.every((e,i)=>
    exact(e,['id','request_sha256','response_sha256'])&&e.id===i+1&&
    c.artifacts[i*2].meta.kind==='RESERVE'&&c.artifacts[i*2+1].meta.kind==='HTTP'&&
    digest(c.artifacts[i*2].bytes)===e.request_sha256&&digest(c.artifacts[i*2+1].bytes)===e.response_sha256&&
    c.artifacts[i*2+1].bytes.equals(fixtureResponse(scenario,i+1))),'NEGATIVE_BYTE_MISMATCH');
  const assessed=assessStagedSystemCapture(cfg);
  check(assessed.head&&same(assessed.head,head)&&assessed.result_sha256===null&&
    assessed.staging_semantics===(scenario==='duplicate-json'?'INCOMPLETE':'MISMATCH')&&assessed.code===spec.code&&assessed.semantic_outcome===spec.outcome,'NEGATIVE_SEMANTICS');
  return {event:'NEGATIVE_AUDIT',scenario,head,endpoint_capture:'EXACT_BYTE_MATCH',
    endpoint_sha256:digest(jsonBytes(observed)),assessment_sha256:digest(jsonBytes(assessed)),
    semantic_code:assessed.code,semantic_outcome:assessed.semantic_outcome,checkpoint:'ABSENT'};
}
// A closed prefix is not an endpoint observation or a terminal result.
export function auditM09FaultPrefix({scenario,journal,holder,head,prefix_result_sha256}){
  check(['fault-endpoint-kill','fault-fence-stall','fault-fence-overflow'].includes(scenario),'FAULT_SCENARIO');
  const state=readStagingHolder(holder);
  check(!state.latest&&state.history.length===5&&same(state.history.at(-1).head,head),'FAULT_HISTORY');
  const cfg={...journal,expected:head,expectedHistory:state.history};
  const c=readStagedArtifact(cfg),assessed=assessStagedPrefix(cfg);
  check(c.terminal===null&&c.head.ordinal===4&&c.reserved===2&&c.responded===2&&
    assessed.staging_semantics==='MATCH'&&same(assessed.head,head)&&assessed.result_sha256===prefix_result_sha256,'FAULT_PREFIX');
  return {event:'FAULT_AUDIT',scenario,head,prefix_result_sha256,endpoint_capture:'UNAVAILABLE',checkpoint:'ABSENT'};
}
export function auditM09Fence({journal,holder,head,result_sha256,observed}){
  const state=readStagingHolder(holder);
  check(!state.latest&&state.history.length===5&&same(state.history.at(-1).head,head),'FENCE_HISTORY');
  const cfg={...journal,expected:head,expectedHistory:state.history};
  const c=readStagedArtifact(cfg),assessed=assessStagedPrefix(cfg);
  check(assessed.staging_semantics==='MATCH'&&same(assessed.head,head)&&assessed.result_sha256===result_sha256,'FENCE_RESULT');
  compareM09FencedObservation(observed,c.artifacts);
  return {event:'FENCE',head,result_sha256,fence_sha256:digest(jsonBytes({format:'AISN-M09-FENCE-v1',head,result_sha256,observed})),endpoint_capture:'EXACT_BYTE_MATCH'};
}
export function auditM09Finalized({journal,holder,head,fence,observed}){
  const state=readStagingHolder(holder);
  check(!state.latest&&state.history.length===6&&same(state.history.at(-1).head,head)&&same(state.history[4].head,fence.head),'FINALIZE_HISTORY');
  const cfg={...journal,expected:head,expectedHistory:state.history};
  const c=readStagedArtifact(cfg),assessed=assessStagedSystemCapture(cfg);
  check(assessed.staging_semantics==='MATCH'&&assessed.result_sha256===fence.result_sha256&&
    c.terminal.fence_sha256===fence.fence_sha256&&fence.fence_sha256===digest(jsonBytes({format:'AISN-M09-FENCE-v1',head:fence.head,result_sha256:fence.result_sha256,observed})),'FINALIZE_FENCE');
  compareM09FencedObservation(observed,c.artifacts);
  return {event:'FINALIZED',head,result_sha256:fence.result_sha256,fence_sha256:fence.fence_sha256};
}
export async function runM09QualificationHarness(scenario='normal'){
  check(SCENARIOS.includes(scenario),'SCENARIO');
  const root=mkdtempSync(join(tmpdir(),'aisn-m095-'));chmodSync(root,0o700);
  let endpoint;
  try {
    const dirs=['journal','holder','artifact','key'].map(n=>{const p=join(root,n);mkdirSync(p,{mode:0o700});return p;});
    endpoint=await startM09FixtureEndpoint(scenario);
    const {config,witness}=build(endpoint.port),a=bindAmsStaging({...config,run:true});
    check(a.status==='STAGING_BINDING_MATCH'&&a.stage.input.address===ADDRESS,'HARNESS_START');
    const journal={directory:dirs[0],registry:a.registry,start:a.stage},holder={directory:dirs[1],start:a.stage,public_key:a.witness_public_key};
    provisionStagingJournal(journal);initializeStagingHolder(holder);
    const key=witness.privateKey.export({type:'pkcs8',format:'der'});
    try{writeFileSync(join(dirs[3],'signer.pk8'),key,{mode:0o600,flag:'wx'});}finally{key.fill(0);}
    const cfg={...config,journal,holder,directory:dirs[2],keyDirectory:dirs[3]},handoff=prepareAmsRoleHandoff(config);
    const role_uids={capture:61001,holder:61002,signer:61003,reader:61004};
    const plan=prepareProtectedAmsRuntime({handoff,role_uids});check(plan.status==='PLAN_ONLY','HARNESS_PLAN');
    const result=await runDurableStagedRead({...journal,input:a.stage.input,port:a.stage.port,publishAnchor:(h,k)=>ackStagingHead(holder,h,k),deferTerminal:true}),observed=await endpoint.fence();
    check(observed.attempts===observed.accepted&&observed.denied===0&&observed.accepted===(scenario==='wrong-genesis'?1:2),'HARNESS_ENDPOINT');
    const held=readStagingHolder(holder),head=held.history.at(-1)?.head;
    const captured=readStagedArtifact({...journal,expected:head,expectedHistory:held.history});
    const exactExchanges=captured.artifacts.filter(a=>a.meta.kind==='RESERVE'||a.meta.kind==='HTTP');
    check(exactExchanges.length===observed.exchanges.length*2&&observed.exchanges.every((e,i)=>
      exactExchanges[i*2].meta.kind==='RESERVE'&&exactExchanges[i*2+1].meta.kind==='HTTP'&&
      digest(exactExchanges[i*2].bytes)===e.request_sha256&&digest(exactExchanges[i*2+1].bytes)===e.response_sha256),'HARNESS_BYTE_MISMATCH');
    if(scenario!=='normal'){
      check(result.status==='DENIED'&&readdirSync(dirs[2]).length===0&&!readdirSync(dirs[1]).includes('latest.json'),'HARNESS_DENIAL');
      const s=signAmsStagingCheckpoint(cfg);
      check(s.integrity!=='SEALED'&&readdirSync(dirs[2]).length===0,'HARNESS_BAD_SIGN');
      const negativeAudit=auditM09Negative({scenario,journal,holder,observed:{event:'DONE',...observed}});
      const assessed=assessStagedSystemCapture({...journal,expected:head,expectedHistory:held.history});
      check(assessed.result_sha256===null&&assessed.staging_semantics!=='MATCH','HARNESS_NEGATIVE_ASSESSMENT');
      return {...flags,status:'EXPECTED_DENIAL',scenario,observed,endpoint_capture:'EXACT_BYTE_MATCH',checkpoint:'ABSENT',
        semantic_outcome:assessed.semantic_outcome,assessment_sha256:digest(jsonBytes(assessed)),negative_audit:negativeAudit};
    }
    check(result.status==='UNVERIFIED_RESULT','HARNESS_CAPTURE');
    const fenced={journal,holder,head,result_sha256:digest(jsonBytes(result.value)),observed:{event:'DONE',...observed}};
    const receipt=auditM09Fence(fenced);
    check(captured.terminal===null&&head.ordinal===4&&signAmsStagingCheckpoint(cfg).integrity!=='SEALED','HARNESS_PREFIX');
    for(const bad of [{...fenced,result_sha256:'0'.repeat(64)},
      {...fenced,head:{...head,root:'0'.repeat(64)}},
      {...fenced,observed:{...fenced.observed,attempts:3}}]){
      let denied=false;try{auditM09Fence(bad);}catch{denied=true;}check(denied,'HARNESS_FENCE_DENIAL');
    }
    const fence={head,result_sha256:receipt.result_sha256,fence_sha256:receipt.fence_sha256};
    const final=await finalizeFencedStagedRead({...journal,...fence,publishAnchor:(h,k)=>ackStagingHead(holder,h,k)});
    auditM09Finalized({journal,holder,head:final.head,fence,observed:fenced.observed});
    let replayDenied=false;try{await finalizeFencedStagedRead({...journal,...fence,publishAnchor:()=>true});}catch{replayDenied=true;}
    check(replayDenied,'HARNESS_FINALIZE_REPLAY');
    const s=signAmsStagingCheckpoint(cfg);check(s.integrity==='SEALED','HARNESS_SIGN');
    const p=publishAmsStagingCheckpoint({...cfg,id:s.id});check(p.checkpoint_state==='CURRENT','HARNESS_PUBLISH');
    const review=prepareQualificationReview({handoff,role_uids,expected_plan_sha256:plan.plan_sha256,
      expected_checkpoint_id:s.id,journal,holder,directory:dirs[2]});
    check(review.status==='REVIEW_READY_UNQUALIFIED'&&review.report.result_sha256===digest(jsonBytes(result.value)),'HARNESS_REVIEW');
    check(decideLiveQualification(review).status==='DENIED','HARNESS_GATE');
    return {...flags,status:'STAGING_HARNESS_PASS',scenario,observed,endpoint_capture:'EXACT_BYTE_MATCH',review:review.report,review_sha256:review.review_sha256};
  }finally{try{if(endpoint)await endpoint.close();}finally{rmSync(root,{recursive:true,force:true});}}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  try{
    check(process.argv.length===3&&process.argv[2]==='--offline','USAGE');
    const results=[];for(const scenario of SCENARIOS)results.push(await runM09QualificationHarness(scenario));
    console.log('M09_OFFLINE_HARNESS '+JSON.stringify({...flags,status:'PASS',scenarios:results.map(r=>({scenario:r.scenario,status:r.status,requests:r.observed.accepted})),review_sha256:results[0].review_sha256}));
  }catch{process.exitCode=2;}
}
