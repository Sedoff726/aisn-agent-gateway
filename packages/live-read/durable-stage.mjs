// M09.2: distinct staging START/record format over existing M05 SQLite storage.
// Host-only, no signing, no production authority or public RPC dispatch.
import { isDeepStrictEqual as same } from 'node:util';
import { checkObjectBudget } from '#aisn/ams-object-boundary';
import { parseProfileValue } from '#aisn/ams';
import { decode58, encode58 } from '#aisn/sdk';
import { openJournalCore, transaction, appendEntry } from '../broker/journal/storage-core.mjs';
import { digest, jsonBytes, internalJson, identityKey, registrationHead, nextHead, requireJournal, MAX_RUNS } from '../broker/journal/primitives.mjs';
import { POLICY, prepareStagedSystemRead } from './system-account.mjs';
import { sendLoopbackRead } from './host-transport.mjs';

const FORMAT = 'AISN-M09-STAGING-CAPTURE-v1';
const BOUND_FORMAT = 'AISN-M09-AMS-BOUND-STAGING-CAPTURE-v1';
const amsFields = ['start_sha256','contract_sha256','manifest_sha256','envelope_sha256','registrar_key_sha256','witness_key_sha256'];
const exact = (x, keys) => x !== null && typeof x === 'object' && !Array.isArray(x) && Object.keys(x).length === keys.length && keys.every(k => Object.hasOwn(x,k));
const id = x => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$(?![\s\S])/.test(x);
const hash = x => typeof x === 'string' && /^[0-9a-f]{64}$(?![\s\S])/.test(x);
const registryOK = x => exact(x, ['backend_id','namespace']) && id(x.backend_id) && id(x.namespace);
const check = requireJournal;
const policyDigest = digest(jsonBytes(POLICY));
function validatedStart(start, registry) {
  check(!checkObjectBudget(start),'START_INVALID');
  const bound=start?.format===BOUND_FORMAT;
  check(registryOK(registry) && exact(start, ['format','registry','scope','task_id','run_id','input','issued_at_ms','expires_at_ms','policy_sha256','transport','port',...(bound?['ams_binding']:[])]), 'START_INVALID');
  if(bound)check(exact(start.ams_binding,amsFields)&&amsFields.every(k=>hash(start.ams_binding[k])),'START_INVALID');
  check((start.format === FORMAT||bound) && same(start.registry, registry) && [start.scope,start.task_id,start.run_id].every(id) &&
    start.policy_sha256 === policyDigest && start.transport === 'LOOPBACK_STAGING' && Number.isInteger(start.port) && start.port>=1 && start.port<=65535 && Number.isSafeInteger(start.issued_at_ms) &&
    Number.isSafeInteger(start.expires_at_ms) && start.issued_at_ms >= 0 && start.expires_at_ms > start.issued_at_ms &&
    start.expires_at_ms - start.issued_at_ms <= 60_000, 'START_INVALID');
  const parsed = parseProfileValue(POLICY.profile,'input',start.input);
  check(parsed.status === 'VALID','START_INVALID');
  try { const bytes = decode58(parsed.value.address); check(bytes.length === 32 && encode58(bytes) === parsed.value.address,'START_INVALID'); }
  catch { check(false,'START_INVALID'); }
  // Fixed property order for canonical registration bytes and a separate staging identity.
  const normalized = { format:bound?BOUND_FORMAT:FORMAT, registry:{backend_id:registry.backend_id,namespace:registry.namespace}, scope:start.scope,
    task_id:start.task_id,run_id:start.run_id,input:parsed.value,issued_at_ms:start.issued_at_ms,expires_at_ms:start.expires_at_ms,
    policy_sha256:policyDigest,transport:'LOOPBACK_STAGING',port:start.port };
  if(bound)normalized.ams_binding=Object.fromEntries(amsFields.map(k=>[k,start.ams_binding[k]]));
  const registration = jsonBytes(normalized);
  const identity = { ...normalized.registry,scope:normalized.scope,task_id:normalized.task_id,run_id:normalized.run_id,start_digest:digest(registration) };
  return { start:normalized,registration,identity };
}
export function createStagingStart({ registry, scope, task_id, run_id, input, issued_at_ms, expires_at_ms, port, ams_binding }) {
  return validatedStart({format:ams_binding===undefined?FORMAT:BOUND_FORMAT,registry,scope,task_id,run_id,input,issued_at_ms,expires_at_ms,policy_sha256:policyDigest,transport:'LOOPBACK_STAGING',port,...(ams_binding===undefined?{}:{ams_binding})},registry).start;
}
export function provisionStagingJournal({directory,registry}) { openJournalCore({directory,registry},'initialize',registryOK).close(); }
const bodyRef = (identity, ordinal, kind, bytes) => ({format:FORMAT, opaque_id:`${identity.start_digest}.m09.${ordinal}`,source_id:'m09-loopback-host',kind,
  backend_id:identity.backend_id,namespace:identity.namespace,content_digest:digest(bytes),size:bytes.length});
function expectedRequest(input, attempt) {
  return jsonBytes({jsonrpc:'2.0',id:attempt,method:attempt===1?'getGenesisHash':'getAccountInfo',params:attempt===1?[]:[input.address,{encoding:'base64',commitment:'confirmed',dataSlice:{offset:0,length:0}}]});
}
const failure = (code, reserved=0) => ({status:'DENIED',code,authority:'UNVERIFIED',live_execution:'NOT_RUN',capture_state:'INCOMPLETE',reserved});
function responseFrom(record) {
  return new Response([204,205,304].includes(record.status)?null:record.bytes,{status:record.status,headers:{'content-type':record.contentType}});
}
const losses = new Set(['RPC_TIMEOUT','RPC_UNAVAILABLE','SIZE_LIMIT','RESPONSE_POLICY']);
// Only the trusted host provides directory, START, port and external pin sink.
// Commit and ACK before any I/O. A lost ACK poisons this writer; never resume.
export async function runDurableStagedRead({directory,registry,start,input,port,publishAnchor,deferTerminal=false}) {
  let db, head, reserved=0, responded=0, active=true, healthy=true;
  try {
    const binding=validatedStart(start,registry);
    registry=binding.start.registry; start=binding.start;
    check(typeof publishAnchor==='function' && port===start.port,'HOST_CONFIG');
    const remaining = () => Math.min(POLICY.timeout_ms,start.expires_at_ms-Date.now());
    check(Date.now()>=start.issued_at_ms && remaining()>0,'START_EXPIRED');
    db=openJournalCore({directory,registry},'broker',registryOK);
    const identity=binding.identity;
    let lastAt=start.issued_at_ms;
    function ack(kind) { check(publishAnchor(structuredClone(head),kind)===true,'ANCHOR_ACK_FAILED'); }
    function append(kind,meta,bytes) {
      check(active&&healthy,'CAPTURE_INCOMPLETE');
      try {
        const at_ms=Date.now();
        check(at_ms>=lastAt&&Number.isSafeInteger(at_ms),'CLOCK_REGRESSION');
        check(kind!=='RESERVE'&&!(kind==='TERMINAL'&&meta.status==='RESULT')||at_ms<start.expires_at_ms,'START_EXPIRED');
        lastAt=at_ms;
        const ref=bytes===undefined?null:bodyRef(identity,head.ordinal+1,kind,bytes);
        head=appendEntry(db,head,{format:FORMAT,kind,at_ms,...meta,ref},ref?[{ref,bytes}]:[]);
        ack(kind);
      } catch(e) { healthy=false; throw e; }
    }
    transaction(db,()=>{
      check(!db.prepare('SELECT start FROM runs WHERE start=? OR run_key=?').get(identity.start_digest,identityKey(identity)),'DUPLICATE_ID');
      check(db.prepare('SELECT count(*) n FROM runs').get().n<MAX_RUNS,'JOURNAL_LIMIT');
      db.prepare('INSERT INTO runs VALUES (?,?,?)').run(identity.start_digest,identityKey(identity),binding.registration);
    });
    head=registrationHead(identity,binding.registration); ack('REGISTER');
    check(remaining()>0,'START_EXPIRED');
    const runner=prepareStagedSystemRead({approvedInput:start.input,timeoutMs:remaining(),exchange:async (url,init)=>{
      check(active&&healthy&&url===POLICY.staging_endpoint&&init.method==='POST'&&init.redirect==='error'&&init.credentials==='omit'&& typeof init.body==='string','HOST_POLICY');
      const attempt=reserved+1, bytes=Buffer.from(init.body);
      check(attempt<=2&&reserved===responded&&bytes.equals(expectedRequest(start.input,attempt)),'HOST_POLICY');
      append('RESERVE',{attempt},bytes); reserved++;
      if(init.signal.aborted||remaining()<=0) throw new Error('RPC_TIMEOUT');
      const outcome=await sendLoopbackRead(port,bytes,init.signal);
      check(active&&healthy,'CAPTURE_INCOMPLETE');
      if(outcome.kind==='LOSS') { append('LOSS',{attempt,code:outcome.code}); throw new Error(outcome.code); }
      append('HTTP',{attempt,status:outcome.status,contentType:outcome.contentType},outcome.bytes); responded++;
      return responseFrom(outcome);
    }});
    const result=await runner.run(input);
    check(healthy,'CAPTURE_INCOMPLETE');
    // A timed-out outstanding reserve is terminal, never converted into a response.
    const complete=result.status==='UNVERIFIED_RESULT'&&reserved===2&&responded===2&&remaining()>0;
    if(deferTerminal){
      // No terminal on this path, even on failure. The writer is closed
      // before independent endpoint FENCE/DRAIN and a separate finalizer.
      return complete?{status:'UNVERIFIED_RESULT',authority:'UNVERIFIED',live_execution:'NOT_RUN',
        capture_state:'PREFIX_COMMITTED',value:result.value,head:structuredClone(head),reserved}:failure(result.code??'CAPTURE_INCOMPLETE',reserved);
    }
    append('TERMINAL',{status:complete?'RESULT':'DENIED',code:complete?null:result.code??'CAPTURE_INCOMPLETE',
      value_sha256:complete?digest(jsonBytes(result.value)):null,reserved,responded});
    return complete?{status:'UNVERIFIED_RESULT',authority:'UNVERIFIED',live_execution:'NOT_RUN',capture_state:'STAGING_COMMITTED',
      value:result.value,head:structuredClone(head),reserved}:failure(result.code??'CAPTURE_INCOMPLETE',reserved);
  } catch(e) { return failure(e?.code==='DUPLICATE_ID'?'DUPLICATE_ID':e?.code==='START_EXPIRED'?'START_EXPIRED':'CAPTURE_INCOMPLETE',reserved); }
  finally { active=false; db?.close(); }
}

// Trusted host-only artifact reader. Never expose raw records to agent APIs.
// Expected head/history must come from outside the database.
export function readStagedArtifact({directory,registry,start,expected,expectedHistory}) {
  const binding=validatedStart(start,registry), identity=binding.identity;
  check(!checkObjectBudget(expected)&&exact(expected,['identity','ordinal','root'])&&same(expected.identity,identity)&&
    Number.isInteger(expected.ordinal)&&expected.ordinal>=0&&expected.ordinal<=5&&hash(expected.root),'EXPECTED_PIN_REQUIRED');
  expected=structuredClone(expected);
  if(expectedHistory!==undefined){
    check(!checkObjectBudget(expectedHistory)&&Array.isArray(expectedHistory)&&expectedHistory.length===expected.ordinal+1&&
      expectedHistory.every((row,i)=>exact(row,['head','kind'])&&exact(row.head,['identity','ordinal','root'])&&same(row.head.identity,identity)&&row.head.ordinal===i&&hash(row.head.root)&&typeof row.kind==='string')&&same(expectedHistory.at(-1).head,expected),'EXPECTED_PIN_REQUIRED');
    expectedHistory=structuredClone(expectedHistory);
  }
  const verifyHead=(head,kind)=>{if(expectedHistory!==undefined)check(same(expectedHistory[head.ordinal],{head,kind}),'PIN_HISTORY_MISMATCH');};
  const db=openJournalCore({directory,registry},'reader',registryOK);
  let snapshot;
  try { snapshot=transaction(db,()=>{
    const row=db.prepare('SELECT start,length(registration) size FROM runs WHERE run_key=?').get(identityKey(identity));
    check(row&&row.start===identity.start_digest&&row.size===binding.registration.length,'START_MISMATCH');
    const registration=Buffer.from(db.prepare('SELECT registration FROM runs WHERE start=?').get(row.start).registration);
    check(registration.equals(binding.registration),'START_MISMATCH');
    let head=registrationHead(identity,registration), reserved=0,responded=0,terminal=null,lost=false,lastAt=binding.start.issued_at_ms;
    const counts=db.prepare('SELECT count(*) n,coalesce(max(length(meta)),0) size FROM entries WHERE start=?').get(row.start);
    const totals=db.prepare('SELECT count(*) n,coalesce(max(length(bytes)),0) size,coalesce(max(length(reference)),0) refSize FROM bodies WHERE start=?').get(row.start);
    check(counts.n<=5&&counts.size<=2048&&totals.n<=4&&totals.size<=POLICY.max_response_bytes&&totals.refSize<=1024,'JOURNAL_LIMIT');
    const entries=db.prepare('SELECT ordinal,meta FROM entries WHERE start=? ORDER BY ordinal').all(row.start);
    const bodies=db.prepare('SELECT ordinal,position,opaque_id,reference,bytes FROM bodies WHERE start=? ORDER BY ordinal,position').all(row.start);
    const responses=[],artifacts=[];let offset=0;
    verifyHead(head,'REGISTER');
    for(const entry of entries) {
      check(!terminal&&entry.ordinal===head.ordinal+1,'JOURNAL_CORRUPT');
      const meta=internalJson(entry.meta,2048);check(meta.format===FORMAT,'JOURNAL_FORMAT');
      check(Number.isSafeInteger(meta.at_ms)&&meta.at_ms>=lastAt,'CAPTURE_SEQUENCE');lastAt=meta.at_ms;
      let bytes=null,records=[];
      if(meta.ref!==null) {
        const body=bodies[offset++];check(body&&body.ordinal===entry.ordinal&&body.position===0,'JOURNAL_CORRUPT');
        bytes=Buffer.from(body.bytes);
        const ref=bodyRef(identity,entry.ordinal,meta.kind,bytes);
        check(same(ref,meta.ref)&&same(ref,internalJson(body.reference,1024))&&body.opaque_id===ref.opaque_id,'JOURNAL_CORRUPT');
        records=[{encoded:body.reference,bytes}];
      }
      check(bodies[offset]?.ordinal!==entry.ordinal,'JOURNAL_CORRUPT');
      if(meta.kind==='RESERVE') {
        check(exact(meta,['format','kind','at_ms','attempt','ref'])&&!lost&&meta.at_ms<binding.start.expires_at_ms&&reserved===responded&&meta.attempt===reserved+1&&meta.attempt<=2&&bytes?.equals(expectedRequest(binding.start.input,meta.attempt)),'CAPTURE_SEQUENCE');reserved++;
      } else if(meta.kind==='HTTP') {
        check(exact(meta,['format','kind','at_ms','attempt','status','contentType','ref'])&&!lost&&reserved===responded+1&&meta.attempt===reserved&&bytes!==null&&
          Number.isInteger(meta.status)&&meta.status>=200&&meta.status<=599&&['application/json','other'].includes(meta.contentType)&&
          (![204,205,304].includes(meta.status)||bytes.length===0),'CAPTURE_SEQUENCE');responded++; responses.push({status:meta.status,contentType:meta.contentType,bytes});
      } else if(meta.kind==='LOSS') {
        check(exact(meta,['format','kind','at_ms','attempt','code','ref'])&&!lost&&reserved===responded+1&&meta.attempt===reserved&&bytes===null&&losses.has(meta.code),'CAPTURE_SEQUENCE');lost=true;
      } else if(meta.kind==='TERMINAL') {
        check(exact(meta,['format','kind','at_ms','status','code','value_sha256','reserved','responded','ref',...(Object.hasOwn(meta,'fence_sha256')?['fence_sha256']:[])])&&
          (!Object.hasOwn(meta,'fence_sha256')||meta.status==='RESULT'&&hash(meta.fence_sha256))&&bytes===null&&meta.reserved===reserved&&meta.responded===responded&&
          (meta.status==='RESULT'?(!lost&&meta.at_ms<binding.start.expires_at_ms&&reserved===2&&responded===2&&meta.code===null&&hash(meta.value_sha256)):
          meta.status==='DENIED'&&typeof meta.code==='string'&&/^[A-Z_]{1,40}$/.test(meta.code)&&meta.value_sha256===null),'CAPTURE_SEQUENCE');terminal=meta;
      } else check(false,'JOURNAL_FORMAT');
      head=nextHead(head,entry.meta,records);
      verifyHead(head,meta.kind);
      artifacts.push({ordinal:entry.ordinal,meta,bytes});
    }
    check(offset===bodies.length&&same(head,expected),'PIN_MISMATCH');
    return {head,reserved,responded,terminal,responses,artifacts,start:binding.start};
  },false); } finally {db.close();}
  return snapshot;
}

// Historical M09.2 convenience reader, same output and runtime replay.
export async function readStagedCapture(config) {
  const snapshot=readStagedArtifact(config);
  const {head,reserved,responded,terminal,responses}=snapshot;
  if(terminal?.status!=='RESULT')return {integrity:'PIN_MATCH',capture_state:'INCOMPLETE',authority:'UNVERIFIED',live_execution:'NOT_RUN',head,reserved,responded};
  let cursor=0;
  const runner=prepareStagedSystemRead({approvedInput:snapshot.start.input,exchange:async()=>responseFrom(responses[cursor++])});
  const replay=await runner.run(snapshot.start.input);
  check(replay.status==='UNVERIFIED_RESULT'&&cursor===2&&digest(jsonBytes(replay.value))===terminal.value_sha256,'RESULT_MISMATCH');
  return {integrity:'PIN_MATCH',capture_state:'STAGING_REPLAY_MATCH',authority:'UNVERIFIED',live_execution:'NOT_RUN',head,reserved,responded,value:replay.value};
}

// Trusted finalizer only: a separate invocation, with a supervisor-supplied
// audited prefix and fence digest. The production gate remains locked.
// No transport or retry is reachable from this function.
export async function finalizeFencedStagedRead({directory,registry,start,head,result_sha256,fence_sha256,publishAnchor}){
  check(head?.ordinal===4&&hash(result_sha256)&&hash(fence_sha256)&&typeof publishAnchor==='function','FENCE_REQUIRED');
  const snapshot=readStagedArtifact({directory,registry,start,expected:head});
  check(snapshot.terminal===null&&snapshot.reserved===2&&snapshot.responded===2,'PREFIX_INCOMPLETE');
  let cursor=0;
  const runner=prepareStagedSystemRead({approvedInput:snapshot.start.input,exchange:async()=>responseFrom(snapshot.responses[cursor++])});
  const replay=await runner.run(snapshot.start.input);
  check(replay.status==='UNVERIFIED_RESULT'&&cursor===2&&digest(jsonBytes(replay.value))===result_sha256,'RESULT_MISMATCH');
  const at_ms=Date.now();
  check(at_ms>=snapshot.artifacts.at(-1).meta.at_ms&&at_ms<snapshot.start.expires_at_ms,'START_EXPIRED');
  const db=openJournalCore({directory,registry},'broker',registryOK);
  try{
    const terminal=appendEntry(db,head,{format:FORMAT,kind:'TERMINAL',at_ms,status:'RESULT',code:null,
      value_sha256:result_sha256,reserved:2,responded:2,fence_sha256,ref:null},[]);
    check(publishAnchor(structuredClone(terminal),'TERMINAL')===true,'ANCHOR_ACK_FAILED');
    return {capture_state:'STAGING_COMMITTED',head:terminal,result_sha256};
  }finally{db.close();}
}
