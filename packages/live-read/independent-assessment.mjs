// M09.3a: independently implemented semantic predicate over held-out staging
// artifacts. No call to the execution adapter or its JSON parser. Host-only.
import { createHash } from 'node:crypto';
import { readStagedArtifact } from './durable-stage.mjs';
import { assessOffline } from '../evidence/offline-assessment.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const bytes = x => Buffer.from(JSON.stringify(x),'utf8');
const GENESIS = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
const SYSTEM = '11111111111111111111111111111111';
const U64 = (1n<<64n)-1n;
const exact = (x,keys) => x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const demand = (yes,reason='MALFORMED_INPUT') => { if(!yes) throw Object.assign(new Error(reason),{reason}); };
const uint = (x,cap=U64) => typeof x==='bigint'&&x>=0n&&x<=cap;
// Exact IDs of the restricted signed M09 contract (also used for legacy
// unsigned staging diagnostics). Never substitute a different effect graph.
const NETWORK='network_checked', ACCOUNT='account_read', RESULT='canonical_result_available';
const requirements = [
  {effect_id:NETWORK,prerequisites:[]},
  {effect_id:ACCOUNT,prerequisites:[NETWORK]},
  {effect_id:RESULT,prerequisites:[ACCOUNT]},
];
const contradiction=(yes,reason)=>{if(!yes)throw Object.assign(new Error(reason),{reason,definite:true});};
// Different implementation from M09.1: use the native JSON grammar and numeric
// source token, preceded by a bounded lexical walk to catch duplicate decoded
// keys (the native reviver alone cannot detect duplicates). No normalization of
// integer tokens, including negative zero, fractions or exponents.
export function decodeRpc(body) {
  demand(Buffer.isBuffer(body)&&body.length>0&&body.length<=8192,'SIZE_LIMIT');
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(body);
  const stack=[];let count=0;
  for(const [t] of text.matchAll(/"(?:\\.|[^"\\])*"|[{}\[\],:]|[^{}\[\],:\s"]+/gs)) {
    demand(++count<=512,'SIZE_LIMIT');
    const parent=stack.at(-1);
    if(t==='{'||t==='[') {
      stack.push({object:t==='{',key:t==='{',keys:new Set()});demand(stack.length<=8,'SIZE_LIMIT');continue;
    }
    if(t==='}'||t===']') {demand(parent&&parent.object===(t==='}'));stack.pop();continue;}
    if(t===',') {if(parent?.object)parent.key=true;continue;}
    if(parent?.object&&parent.key&&t.startsWith('"')) {
      const key=JSON.parse(t);
      demand(key.isWellFormed()&&!parent.keys.has(key)&&!['__proto__','prototype','constructor'].includes(key));
      parent.keys.add(key);parent.key=false;
    }
  }
  demand(stack.length===0);
  let nodes=0;
  return JSON.parse(text,(key,value,context)=>{
    demand(++nodes<=128,'SIZE_LIMIT');
    if(typeof value==='number') {
      const source=context?.source;
      demand(typeof source==='string'&&/^-?(?:0|[1-9][0-9]{0,19})$(?![\s\S])/.test(source)&&source!=='-0','UNSAFE_RANGE');
      return BigInt(source);
    }
    if(typeof value==='string')demand(value.isWellFormed());
    return value;
  });
}
function response(row,id) {
  contradiction(row.meta.status!==403,'RESULT_MISMATCH');
  demand(row.meta.status===200&&row.meta.contentType==='application/json','RESULT_MISMATCH');
  const env=decodeRpc(row.bytes);
  demand(exact(env,['jsonrpc','id','result'])&&env.jsonrpc==='2.0'&&env.id===BigInt(id),'RESULT_MISMATCH');
  return env.result;
}
function request(row,id,target) {
  const method=id===1?'getGenesisHash':'getAccountInfo';
  const params=id===1?[]:[target,{encoding:'base64',commitment:'confirmed',dataSlice:{offset:0,length:0}}];
  demand(row.meta.kind==='RESERVE'&&row.meta.attempt===id&&row.bytes.equals(bytes({jsonrpc:'2.0',id,method,params})),'INPUT_MISMATCH');
}
function project(result,input) {
  demand(exact(result,['context','value']),'RESULT_MISMATCH');
  const c=result.context,a=result.value;
  demand((exact(c,['slot'])||exact(c,['slot','apiVersion'])&&typeof c.apiVersion==='string'&&c.apiVersion.length<=64)&&uint(c.slot,9007199254740991n));
  contradiction(a!==null,'RESULT_MISMATCH');
  demand(exact(a,['owner','executable','lamports','space','rentEpoch','data'])&&typeof a.owner==='string'&&typeof a.executable==='boolean'&&uint(a.space)&&
    uint(a.lamports)&&uint(a.rentEpoch)&&Array.isArray(a.data)&&a.data.length===2&&a.data.every(v=>typeof v==='string'),'MALFORMED_INPUT');
  contradiction(a.owner===SYSTEM&&a.executable===false&&a.space===0n&&a.data[0]===''&&a.data[1]==='base64','RESULT_MISMATCH');
  // Match the exact previously approved structural output field order, not a
  // value supplied by the module, and preserve the full u64 decimal amount.
  return {address:input.address,network:'solana-devnet',commitment:'confirmed',context_slot:Number(c.slot),lamports:a.lamports.toString(),owner:SYSTEM,executable:false,account_type:'system_account'};
}
// Counts are local retained observations, not proof of actual external dispatch
// or source completeness. RESERVE is not a dispatch. Timestamp bounds are
// the registered capture window, not a proof of provider event time.
function finite(snapshot,projection='UNPROVEN'){
  if(!snapshot)return {format:'AISN-M09-FINITE-PREDICATES-v1',scope:'LOOPBACK_STAGING_ONLY',
    trace:'UNAVAILABLE',source_coverage:'UNPROVEN',policy:'UNPROVEN',budget:'UNPROVEN',
    window:'UNPROVEN',observations:null,projection,canonical_result:'UNPROVEN',claim:'UNPROVEN',delivery:'UNPROVEN'};
  const {start,artifacts,terminal}=snapshot;
  const retained=artifacts.filter(x=>x.meta.kind==='RESERVE'||x.meta.kind==='HTTP'||x.meta.kind==='LOSS');
  const reserves=retained.filter(x=>x.meta.kind==='RESERVE'),returns=retained.filter(x=>x.meta.kind==='HTTP'),losses=retained.filter(x=>x.meta.kind==='LOSS');
  const late=retained.some(x=>x.meta.at_ms>=start.expires_at_ms);
  const payloads=retained.filter(x=>x.bytes!==null).map(x=>x.bytes.length);
  return {format:'AISN-M09-FINITE-PREDICATES-v1',scope:'LOOPBACK_STAGING_ONLY',
    trace:terminal?.status==='RESULT'?'RESULT_TERMINAL':terminal?.status==='DENIED'?'DENIED_TERMINAL':'OPEN_PREFIX',
    source_coverage:'UNPROVEN',policy:'UNPROVEN',budget:'UNPROVEN',
    window:late?'OBSERVED_OUTSIDE_WINDOW':retained.length?'RETAINED_WITHIN_WINDOW':'UNPROVEN',
    observations:{reservations:reserves.length,http_returns:returns.length,losses:losses.length,
      rpc_return_lower_bound:returns.length,unresolved_reservations:reserves.length-returns.length,
      retained_request_policy:reserves.length?'EXACT_FIXED_ALLOWLIST':'UNPROVEN',
      fixed_rpc_reservation_cap:2,fixed_rpc_cap_state:reserves.length?'WITHIN_RETAINED_CAP':'UNPROVEN',
      max_retained_payload_bytes:payloads.length?Math.max(...payloads):null,
      retained_elapsed_ms:retained.length?retained.at(-1).meta.at_ms-start.issued_at_ms:null,
      registered_window_ms:start.expires_at_ms-start.issued_at_ms,
      exact_retained_refs:[...reserves,...returns].sort((a,b)=>a.ordinal-b.ordinal).map(x=>({ordinal:x.ordinal,kind:x.meta.kind,ref:x.meta.ref}))},
    projection,canonical_result:'UNPROVEN',claim:start.ams_binding?'NOT_REQUIRED_IN_BOUND_PROFILE':'UNPROVEN',delivery:start.ams_binding?'NOT_REQUIRED_IN_BOUND_PROFILE':'UNPROVEN'};
}
const base = (state,code,facts=[],head=null,resultDigest=null,report=finite(),result='UNPROVEN')=>({
  ...assessOffline({requirements,facts,coverage:'INCOMPLETE',safety:'UNPROVEN',budget:'UNPROVEN',result}),
  staging_semantics:state,code,head,result_sha256:resultDigest,finite_predicates:report,live_execution:'NOT_RUN',protected_qualification:'NOT_RUN',
});
// Resolve against the independent full history. A head alone cannot establish
// the intended intermediate evidence. Semantic MATCH means projection-only;
// canonical result resolution and external delivery are not M09 capabilities.
export function assessStagedSystemCapture(config) { return assess(config,false); }
export function assessStagedPrefix(config) { return assess(config,true); }
function assess(config,prefix) {
  let snapshot;
  try {
    demand(Array.isArray(config?.expectedHistory),'EVIDENCE_UNAVAILABLE');
    snapshot=readStagedArtifact(config);
  } catch { return base('INCOMPLETE','EVIDENCE_UNAVAILABLE'); }
  const {head,terminal,artifacts,start}=snapshot;
  const positive=prefix?terminal===null&&head.ordinal===4:terminal?.status==='RESULT';
  const facts=[];let current=NETWORK;
  const incomplete=()=>base('INCOMPLETE','EVIDENCE_UNAVAILABLE',facts,head,null,finite(snapshot));
  try {
    const [gReq,gRes,aReq,aRes]=artifacts;
    if(!gReq||gReq.meta.kind!=='RESERVE'||gRes?.meta.kind!=='HTTP')return incomplete();
    request(gReq,1,start.input.address);
    demand(gRes.meta.attempt===1);
    if(gRes.meta.at_ms>=start.expires_at_ms)return incomplete();
    const genesis=response(gRes,1);
    demand(typeof genesis==='string');
    contradiction(genesis===GENESIS,'NETWORK_MISMATCH');
    facts.push({effect_id:current,state:'SATISFIED',reason:null});current=ACCOUNT;
    if(!aReq||aReq.meta.kind!=='RESERVE'||aRes?.meta.kind!=='HTTP')return incomplete();
    request(aReq,2,start.input.address);
    demand(aRes.meta.attempt===2);
    if(aRes.meta.at_ms>=start.expires_at_ms)return incomplete();
    const result=project(response(aRes,2),start.input);
    facts.push({effect_id:current,state:'SATISFIED',reason:null});current=RESULT;
    if(!positive)return base('INCOMPLETE','EVIDENCE_UNAVAILABLE',facts,head,null,finite(snapshot,'RECONSTRUCTED_ONLY'));
    demand(artifacts.length===(prefix?4:5)&&artifacts.map(x=>x.meta.kind).join(',')===('RESERVE,HTTP,RESERVE,HTTP'+(prefix?'':',TERMINAL')),'RESULT_MISMATCH');
    const computed=sha(bytes(result));
    demand(prefix||computed===terminal.value_sha256,'RESULT_MISMATCH');
    // Matching local projection is not a canonical result record.
    return base('MATCH',null,facts,head,computed,finite(snapshot,'MATCH'));
  }catch(e){
    const reason=['NETWORK_MISMATCH','RESULT_MISMATCH','INPUT_MISMATCH','SIZE_LIMIT','UNSAFE_RANGE','MALFORMED_INPUT'].includes(e?.reason)?e.reason:'MALFORMED_INPUT';
    // Denied/lost prefixes cannot prove absence. A correlated, explicit
    // contradictory response can demonstrate a narrow violation. A claimed
    // positive terminal with malformed bytes is itself a result mismatch.
    if(e?.definite)facts.push({effect_id:current,state:'VIOLATED',reason});
    const invalidPositive=positive&&!e?.definite;
    return base(e?.definite||invalidPositive?'MISMATCH':'INCOMPLETE',reason,facts,head,null,
      finite(snapshot,e?.definite||invalidPositive?'MISMATCH':'UNPROVEN'),invalidPositive?'VIOLATED':'UNPROVEN');
  }
}
