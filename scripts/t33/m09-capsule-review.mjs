// Independent offline replay only. No listener, provider, signing key or
// execution admission. Both expected pins must originate outside the capsule.
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual as same } from 'node:util';
import { privateDirectory } from '../../packages/broker/journal/storage-core.mjs';
import { digest,jsonBytes,internalJson,requireJournal as check } from '../../packages/broker/journal/primitives.mjs';
import { exact,hash,readStagingHolder } from '../../packages/live-read/staging-holder.mjs';
import { verifyAmsRoleHandoff } from '../../packages/live-read/ams-staging-admission.mjs';
import { prepareQualificationReview } from '../../packages/live-read/qualification-review.mjs';
import { assessStagedSystemCapture } from '../../packages/live-read/independent-assessment.mjs';
import { readStagedArtifact } from '../../packages/live-read/durable-stage.mjs';
import { prepareProtectedAmsRuntime } from "../../packages/live-read/protected-runtime-plan.mjs";
import { auditM09FaultPrefix, auditM09Negative, compareM09FencedObservation } from './m09-qualification-harness.mjs';
const flags={authority:'UNVERIFIED',verdict:'UNKNOWN',coverage:'UNPROVEN',protected_qualification:'NOT_RUN',live_execution:'NOT_RUN',runtime_admission:'DENIED'};
const TTL=86400000, MAX_DB=2*1024*1024, MAX_META=65536;
const format='AISN-M09-EVIDENCE-CAPSULE-v1';
const result=(status,code)=>({...flags,status,code});
const fail=code=>{throw Object.assign(Error(code),{capsuleCode:code});};
const inventory=cp=>({
  db:{'broker.sqlite':MAX_DB},
  holder:{'manifest.json':4096,...Object.fromEntries(Array.from({length:6},(_,i)=>[String(i).padStart(4,'0')+'.anchor',4096])),'latest.json':4096},
  artifact:{[cp+'.checkpoint']:24*1024},
});
const ident=s=>[s.dev,s.ino,s.mode,s.uid,s.gid,s.nlink,s.size,s.mtimeNs,s.ctimeNs].map(String);
function readBounded(path,limit){
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const s=fstatSync(fd,{bigint:true});
    check(s.isFile()&&s.uid===BigInt(process.getuid())&&s.gid===BigInt(process.getgid())&&s.nlink===1n&&(s.mode&0o7777n)===0o600n&&s.size>0n&&s.size<=BigInt(limit),'CAPSULE_FILE');
    const raw=Buffer.alloc(Number(s.size)+1);
    // readFileSync(fd) would be unbounded on a concurrently growing file.
    let count=0;while(count<raw.length){const n=readSyncBounded(fd,raw,count);if(n===0)break;count+=n;}
    check(count===Number(s.size)&&same(ident(s),ident(fstatSync(fd,{bigint:true})))&&same(ident(s),ident(lstatSync(path,{bigint:true}))),'CAPSULE_DRIFT');
    return raw.subarray(0,count);
  }finally{closeSync(fd);}
}
import { readSync } from 'node:fs';
const readSyncBounded=(fd,raw,offset)=>readSync(fd,raw,offset,raw.length-offset,null);
function names(dir,expected){
  privateDirectory(dir);
  check(lstatSync(dir).gid===process.getgid(),'CAPSULE_DIRECTORY');
  const actual=readdirSync(dir);
  if(expected.some(n=>!actual.includes(n)))fail('CAPSULE_MISSING');
  check(actual.length===expected.length,'CAPSULE_INVENTORY');
}
// Shared semantic audit, used both inside the cell and after its destruction.
export function reviewClosedM09(root,req){
  check(exact(req,['handoff','role_uids','plan_sha256','checkpoint_id','observed','fence',...(Object.hasOwn(req,'instance')?['instance']:[])]),'AUDIT_CONFIG');
  const {handoff,role_uids,plan_sha256,checkpoint_id,observed,fence}=req;
  const a=verifyAmsRoleHandoff(handoff);check(a.status==='STAGING_BINDING_MATCH','AUDITOR');
  const journal={directory:join(root,'db'),start:a.stage,registry:a.registry};
  const holder={directory:join(root,'holder'),start:a.stage,public_key:a.witness_public_key};
  const directory=join(root,'artifact');
  const r=prepareQualificationReview({handoff,role_uids,expected_plan_sha256:plan_sha256,expected_checkpoint_id:checkpoint_id,journal,holder,directory});
  check(r.status==='REVIEW_READY_UNQUALIFIED','AUDITOR');
  const state=readStagingHolder(holder),c=readStagedArtifact({...journal,expected:state.history.at(-1).head,expectedHistory:state.history});
  compareM09FencedObservation(observed,c.artifacts);
  check(same(state.history[4].head,fence.head)&&c.terminal.fence_sha256===fence.fence_sha256&&r.report.result_sha256===fence.result_sha256&&
    fence.fence_sha256===digest(jsonBytes({format:'AISN-M09-FENCE-v1',head:fence.head,result_sha256:fence.result_sha256,observed})),'AUDIT_FENCE');
  if(Object.hasOwn(req,'instance')){
    const i=req.instance;
    check(exact(i,[...Object.keys(flags),'status','session_id','start_sha256','snapshot_sha256','assessment_sha256','reference_sha256','runtime_sha256','native_sha256'])&&
      Object.entries(flags).every(([k,v])=>i[k]===v)&&i.status==='INSTANCE_CANDIDATE_MATCH'&&
      ['session_id','start_sha256','snapshot_sha256','assessment_sha256','reference_sha256','runtime_sha256','native_sha256'].every(k=>hash(i[k])),'INSTANCE_RECEIPT');
    const actual=assessStagedSystemCapture({...journal,expected:state.history.at(-1).head,expectedHistory:state.history});
    const held=['manifest.json',...Array.from({length:6},(_,n)=>String(n).padStart(4,'0')+'.anchor')];
    const descriptor={format:'AISN-M09-INSTANCE-SNAPSHOT-v1',start_sha256:digest(jsonBytes(a.stage)),handoff_sha256:digest(jsonBytes(handoff)),
      db:{'broker.sqlite':digest(readBounded(join(root,'db','broker.sqlite'),MAX_DB))},
      holder:Object.fromEntries(held.map(n=>[n,digest(readBounded(join(root,'holder',n),4096))])),
      head:c.head,result_sha256:r.report.result_sha256};
    const canonical=x=>Array.isArray(x)?x.map(canonical):x!==null&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x;
    check(i.start_sha256===descriptor.start_sha256&&i.snapshot_sha256===digest(jsonBytes(canonical(descriptor)))&&i.assessment_sha256===digest(jsonBytes(actual))&&i.assessment_sha256===r.report.assessment_sha256,'INSTANCE_RECEIPT_BINDING');
  }
  return {event:'AUDIT',fence_sha256:fence.fence_sha256,endpoint_capture:'EXACT_BYTE_MATCH',checkpoint_id,result_sha256:r.report.result_sha256,review_sha256:r.review_sha256};
}
export function reviewEvidenceCapsule({directory,expected_manifest_sha256,expected_checkpoint_id}={}){
  if(!hash(expected_manifest_sha256)||!hash(expected_checkpoint_id))return result('DENIED','EXPECTED_PIN_REQUIRED');
  try{
    privateDirectory(directory);
    const raw=readBounded(join(directory,'manifest.json'),4096);
    check(digest(raw)===expected_manifest_sha256,'CAPSULE_MANIFEST_PIN');
    const m=internalJson(raw,4096),v2=m.format==='AISN-M09-EVIDENCE-CAPSULE-v2';
    const expectedNames=['db','holder','artifact','review.json','manifest.json',...(v2?['resource.json']:[])];
    names(directory,expectedNames);
    check(exact(m,['format','run_id','created_at_ms','expires_at_ms','reference_sha256','runtime_sha256','checkpoint_id','files'])&&
      (m.format===format||v2)&&typeof m.run_id==='string'&&/^[a-f0-9]{32}$/.test(m.run_id)&&
      Number.isSafeInteger(m.created_at_ms)&&m.created_at_ms>=0&&m.expires_at_ms===m.created_at_ms+TTL&&
      hash(m.reference_sha256)&&hash(m.runtime_sha256)&&hash(m.checkpoint_id),'CAPSULE_MANIFEST');
    if(m.checkpoint_id!==expected_checkpoint_id||Date.now()>=m.expires_at_ms)fail('CAPSULE_STALE');
    check(Date.now()>=m.created_at_ms,'CAPSULE_CLOCK');
    const groups=inventory(m.checkpoint_id),limits={'review.json':MAX_META,...(v2?{'resource.json':MAX_META}:{})};
    for(const [group,entries] of Object.entries(groups)){
      names(join(directory,group),Object.keys(entries));
      for(const [name,limit] of Object.entries(entries))limits[group+'/'+name]=limit;
    }
    check(exact(m.files,Object.keys(limits)),'CAPSULE_INVENTORY');
    const verifyFiles=()=>{
      let review,resource;
      for(const [name,limit] of Object.entries(limits)){
        const row=m.files[name],b=readBounded(join(directory,name),limit);
        check(exact(row,['sha256','bytes'])&&row.bytes===b.length&&row.sha256===digest(b),'CAPSULE_FILE_PIN');
        if(name==='review.json')review=internalJson(b,MAX_META);
        if(name==='resource.json')resource=internalJson(b,MAX_META);
      }
      return {review,resource};
    };
    const {review:x,resource}=verifyFiles();
    check(exact(x,['request','proof'])&&x.request.checkpoint_id===expected_checkpoint_id,'CAPSULE_REVIEW');
    if(Object.hasOwn(x.request,'instance'))check(x.request.instance.reference_sha256===m.reference_sha256&&x.request.instance.runtime_sha256===m.runtime_sha256,'INSTANCE_CUSTODY_PIN');
    const proof=reviewClosedM09(directory,x.request);
    check(same(proof,x.proof),'CAPSULE_REVIEW_MISMATCH');
    const resourceResult=v2?replayResource(resource,m,x.request,proof):{};
    names(directory,expectedNames);
    for(const [group,entries] of Object.entries(groups))names(join(directory,group),Object.keys(entries));
    verifyFiles();
    check(digest(readBounded(join(directory,'manifest.json'),4096))===expected_manifest_sha256,'CAPSULE_DRIFT');
    return {...result('REPLAY_MATCH','UNQUALIFIED_SYNTHETIC_EVIDENCE'),terminal_state:'NOT_VERIFIED',run_id:m.run_id,manifest_sha256:expected_manifest_sha256,
      checkpoint_id:expected_checkpoint_id,result_sha256:proof.result_sha256,review_sha256:proof.review_sha256,fence_sha256:proof.fence_sha256,...resourceResult};
  }catch(e){
    // No raw input, path, exception details, key or body in output.
    const code=e?.capsuleCode??(e?.code==='ENOENT'?'CAPSULE_MISSING':'CAPSULE_CORRUPT');
    return result('DENIED',code);
  }
}
// Failure replay verifies custody and separately evaluates the retained prefix.
// A retained prefix never authorizes a result, a checkpoint or a retry.
const phases=new Set('prepare capture_hold fence_drain finalize verify_finalized transfer_sign sign transfer_publish publish transfer_read read complete audit outer'.split(' '));
const codes=new Set('PIPELINE_DENIED OUTER_FAILURE INNER_FAILURE CAPTURE_INCOMPLETE HOLDER_UNAVAILABLE PREFIX_PAIR_UNAVAILABLE PREFIX_TIMEOUT FENCE_UNAVAILABLE FENCE_TIMEOUT ENDPOINT_UNAVAILABLE ENDPOINT_PENDING ENDPOINT_LATE ENDPOINT_MISMATCH CAPTURE_UNAVAILABLE FENCE_MISMATCH FINALIZE_UNAVAILABLE FINALIZE_MISMATCH FENCE_TRANSFER_DRIFT INSTANCE_EXPIRED INSTANCE_PEER_MISMATCH INSTANCE_PIN_DRIFT INSTANCE_ASSESSMENT_MISMATCH INSTANCE_CHANNEL_LOST INSTANCE_ADMISSION_DENIED'.split(' '));
function verifyPrefix(directory,expected){
  names(directory,['db','holder','handoff.json','manifest.json']);
  const raw=readBounded(join(directory,'manifest.json'),4096);
  check(digest(raw)===expected,'PREFIX_MANIFEST_PIN');
  const m=internalJson(raw,4096);
  check(exact(m,['format','files'])&&m.format==='AISN-M09-PREFIX-v1'&&m.files&&typeof m.files==='object','PREFIX_MANIFEST');
  const count=Object.keys(m.files).length-3;
  check(Number.isInteger(count)&&count>=1&&count<=5,'PREFIX_INVENTORY');
  const held=['manifest.json',...Array.from({length:count},(_,i)=>String(i).padStart(4,'0')+'.anchor')];
  names(join(directory,'db'),['broker.sqlite']);names(join(directory,'holder'),held);
  const limits={'db/broker.sqlite':MAX_DB,'handoff.json':MAX_META,...Object.fromEntries(held.map(n=>['holder/'+n,4096]))};
  check(exact(m.files,Object.keys(limits)),'PREFIX_INVENTORY');
  let handoff;
  for(const [name,limit] of Object.entries(limits)){
    const row=m.files[name],b=readBounded(join(directory,name),limit);
    check(exact(row,['sha256','bytes'])&&row.bytes===b.length&&row.sha256===digest(b),'PREFIX_FILE_PIN');
    if(name==='handoff.json')handoff=internalJson(b,MAX_META);
  }
  return handoff;
}
// Canonical ASCII-only subset shared with the Python observation producer.
const uint=x=>Number.isSafeInteger(x)&&x>=0;
function canonical(x){
  if(x===null||typeof x==='boolean'||uint(x))return JSON.stringify(x);
  if(typeof x==='string'){check(/^[ -~]*$/.test(x),'NEGATIVE_WIRE');return JSON.stringify(x);}
  if(Array.isArray(x))return '['+x.map(canonical).join(',')+']';
  check(x&&typeof x==='object','NEGATIVE_WIRE');
  return '{'+Object.keys(x).sort().map(k=>canonical(k)+':'+canonical(x[k])).join(',')+'}';
}
const canonicalDigest=x=>digest(Buffer.from(canonical(x),'ascii'));
const stable=['leaf','cell','namespaces','mounts','limits','work_capacity','route_sha256'];
const ns=['mnt','pid','net','ipc'];
const counters={'cpu.stat':['usage_usec','user_usec','system_usec','nr_periods','nr_throttled','throttled_usec'],
  'memory.events':['low','high','max','oom','oom_kill'],'pids.events':['max']};
const limits={'cpu.max':'100000 100000','memory.max':'805306368','memory.swap.max':'0','memory.oom.group':'1','pids.max':'64'};
function negativeObservation(report,d,start,fault=false){
  check(exact(report,['observation','observation_sha256']),'NEGATIVE_REPORT');
  const r=report.observation;
  check(exact(r,['format','run','reference_sha256','runtime_sha256','native_sha256','start_sha256','plan_sha256','scenario',
    (fault?'fault_audit_sha256':'negative_audit_sha256'),'checkpoint_state','before','after','counter_delta','status','resource_stress','io_enforcement',
    'protected_qualification','authority','coverage'])&&r.format===(fault?'AISN-M09-SAME-CELL-FAULT-v1':'AISN-M09-SAME-CELL-NEGATIVE-v1')&&
    r.run===start.run_id&&r.reference_sha256===start.reference_sha256&&r.runtime_sha256===start.runtime_sha256&&
    hash(r.native_sha256)&&r.start_sha256===d.stage_sha256&&r.plan_sha256===d.plan_sha256&&r.scenario===d.scenario&&
    r[fault?'fault_audit_sha256':'negative_audit_sha256']===canonicalDigest(d.audit)&&r.checkpoint_state==='UNKNOWN'&&
    r.status===(fault?'SAME_CELL_FAULT_READBACK_CANDIDATE':'SAME_CELL_NEGATIVE_READBACK_CANDIDATE')&&r.resource_stress==='NOT_RUN'&&r.io_enforcement==='NOT_RUN'&&
    r.protected_qualification==='NOT_RUN'&&r.authority==='UNVERIFIED'&&r.coverage==='UNPROVEN'&&
    report.observation_sha256===canonicalDigest(r),'NEGATIVE_OBSERVATION_BINDING');
  check(same(validateSamples(r.before,r.after,d.host_namespaces),r.counter_delta),'NEGATIVE_DELTA');
}
function validateSamples(a,b,host){
  check(exact(host,ns),'NEGATIVE_HOST');
  for(const sample of [a,b]){
    check(exact(sample,[...stable,'population','counters','memory_current','io_stat'])&&
      same(sample.population,{populated:0,pids_current:0})&&same(sample.limits,limits)&&hash(sample.route_sha256)&&
      exact(sample.work_capacity,['bytes','inodes'])&&uint(sample.work_capacity.bytes)&&sample.work_capacity.bytes>0&&
      sample.work_capacity.bytes<=192*1024*1024&&uint(sample.work_capacity.inodes)&&sample.work_capacity.inodes>0&&sample.work_capacity.inodes<=4096&&
      exact(sample.namespaces,ns)&&ns.every(n=>new RegExp('^'+n+':\\[[0-9]+\\]$').test(sample.namespaces[n])&&
        new RegExp('^'+n+':\\[[0-9]+\\]$').test(host[n])&&sample.namespaces[n]!==host[n])&&
      exact(sample.io_stat,['sha256','bytes'])&&hash(sample.io_stat.sha256)&&uint(sample.io_stat.bytes)&&sample.io_stat.bytes<=65536&&uint(sample.memory_current),'NEGATIVE_SAMPLE');
    for(const k of ['leaf','cell'])check(exact(sample[k],['device','inode'])&&uint(sample[k].device)&&uint(sample[k].inode)&&sample[k].inode>0,'NEGATIVE_IDENTITY');
    check(exact(sample.mounts,['/','/usr','/runtime','/work','/proc']),'NEGATIVE_MOUNTS');
    for(const [name,m] of Object.entries(sample.mounts)){
      check(exact(m,['id','parent','device','type','flags','backing_sha256'])&&uint(m.id)&&uint(m.parent)&&
        typeof m.device==='string'&&/^[0-9]+:[0-9]+$/.test(m.device)&&typeof m.type==='string'&&hash(m.backing_sha256)&&
        Array.isArray(m.flags)&&new Set(m.flags).size===m.flags.length&&m.flags.every(f=>typeof f==='string')&&
        m.flags.includes('nosuid')&&m.flags.includes('nodev')&&m.flags.includes(name==='/work'?'rw':'ro')&&
        (['/', '/work'].includes(name)?m.type==='tmpfs':name==='/proc'?m.type==='proc':true)&&
        (['/','/work','/proc'].includes(name)?m.flags.includes('noexec'):!m.flags.includes('noexec'))&&!m.flags.includes(name==='/work'?'ro':'rw'),'NEGATIVE_MOUNT');
    }
    check(exact(sample.counters,Object.keys(counters))&&Object.entries(counters).every(([k,fields])=>exact(sample.counters[k],fields)&&fields.every(f=>uint(sample.counters[k][f]))),'NEGATIVE_COUNTERS');
  }
  check(stable.every(k=>same(a[k],b[k])),'NEGATIVE_CELL_DRIFT');
  const delta={};for(const [k,fields] of Object.entries(counters)){
    delta[k]={};for(const f of fields){check(b.counters[k][f]>=a.counters[k][f],'NEGATIVE_COUNTER_REGRESSION');delta[k][f]=b.counters[k][f]-a.counters[k][f];}
  }
  return delta;
}
const LOW_CAP={'cpu.max':'25000 100000','memory.max':'67108864','memory.swap.max':'0','memory.oom.group':'1','pids.max':'1'};
function replayResource(d,m,request,proof){
  canonical(d);
  const scoped=d.format==='AISN-M09-SAME-CELL-RESOURCE-v2';
  check(exact(d,['format','profile','probes','restored','cell_observation_candidate','host_namespaces','resource_stress',
    'operational_limits_stress','io_enforcement','protected_qualification','authority','coverage','resource_sha256',...(scoped?['io_scope']:[])])&&
    (scoped||d.format==='AISN-M09-SAME-CELL-RESOURCE-v1')&&d.profile==='FIXED_LOW_CAP'&&d.resource_stress==='LOW_CAP_CANDIDATE'&&
    d.operational_limits_stress==='NOT_RUN'&&d.io_enforcement==='NOT_RUN'&&d.protected_qualification==='NOT_RUN'&&d.authority==='UNVERIFIED'&&d.coverage==='UNPROVEN','RESOURCE_SHAPE');
  const {resource_sha256,...body}=d;
  check(resource_sha256===canonicalDigest(body),'RESOURCE_DIGEST');
  const report=d.cell_observation_candidate,r=report.observation,plan=prepareProtectedAmsRuntime({handoff:request.handoff,role_uids:request.role_uids});
  check(exact(report,['observation','observation_sha256'])&&exact(r,['format','run','reference_sha256','runtime_sha256','native_sha256','start_sha256',
    'plan_sha256','fence_sha256','checkpoint_id','result_sha256','before','after','counter_delta','status','resource_stress','io_enforcement',
    'protected_qualification','authority','coverage'])&&r.format==='AISN-M09-SAME-CELL-OBSERVATION-v1'&&r.run===m.run_id&&
    r.reference_sha256===m.reference_sha256&&r.runtime_sha256===m.runtime_sha256&&hash(r.native_sha256)&&plan.status==='PLAN_ONLY'&&
    r.start_sha256===plan.plan.stage_sha256&&r.plan_sha256===plan.plan_sha256&&r.plan_sha256===request.plan_sha256&&
    r.fence_sha256===proof.fence_sha256&&r.checkpoint_id===m.checkpoint_id&&r.result_sha256===proof.result_sha256&&
    r.status==='SAME_CELL_READBACK_CANDIDATE'&&r.resource_stress==='NOT_RUN'&&r.io_enforcement==='NOT_RUN'&&
    r.protected_qualification==='NOT_RUN'&&r.authority==='UNVERIFIED'&&r.coverage==='UNPROVEN'&&
    report.observation_sha256===canonicalDigest(r),'RESOURCE_OBSERVATION');
  const a=r.before,b=r.after,c=d.restored;
  check(same(validateSamples(a,b,d.host_namespaces),r.counter_delta),'RESOURCE_DELTA');
  validateSamples(a,c,d.host_namespaces);validateSamples(c,b,d.host_namespaces);
  const specs=[['cpu','cpu.stat',['nr_throttled','throttled_usec','usage_usec'],'EXIT_0','CPU_DONE'],
    ['memory','memory.events',['max','oom','oom_kill'],'SIGKILL_9',''],['pids','pids.events',['max'],'EXIT_0','PID_DENIED']];
  check(Array.isArray(d.probes)&&d.probes.length===3,'RESOURCE_INVENTORY');
  for(const [i,[kind,group,fields,exit,stdout]] of specs.entries()){
    const x=d.probes[i];
    check(exact(x,['kind','leaf','limits','before','after','exit','stdout','watchdog_timeout','pids_current'])&&
      x.kind===kind&&same(x.leaf,a.leaf)&&same(x.limits,LOW_CAP)&&x.exit===exit&&x.stdout===stdout&&
      x.watchdog_timeout===false&&x.pids_current===0&&exact(x.before,fields)&&exact(x.after,fields)&&
      fields.every(k=>uint(x.before[k])&&uint(x.after[k])&&a.counters[group][k]<=x.before[k]&&x.before[k]<x.after[k]&&
        x.after[k]<=c.counters[group][k]),'RESOURCE_COUNTERS');
  }
  if(scoped){
    const x=d.io_scope;
    check(exact(x,['format','leaf','mount','probes','io_max','block_device_enforcement'])&&
      x.format==='AISN-M09-TMPFS-SCOPE-v1'&&same(x.leaf,a.leaf)&&same(x.mount,a.mounts['/work'])&&
      x.mount.type==='tmpfs'&&x.block_device_enforcement==='NOT_RUN_NO_APPROVED_WRITABLE_BLOCK_TARGET'&&
      exact(x.io_max,['sha256','bytes'])&&hash(x.io_max.sha256)&&uint(x.io_max.bytes)&&x.io_max.bytes<=65536&&
      Array.isArray(x.probes)&&x.probes.length===2,'IO_SCOPE');
    for(const [i,kind] of ['byte','inode'].entries()){
      const q=x.probes[i],c=q.capacity,b=q.before;
      const cap=v=>exact(v,['bytes','inodes','free_bytes','free_inodes'])&&v.bytes===1048576&&v.inodes===128&&uint(v.free_bytes)&&v.free_bytes<=v.bytes&&uint(v.free_inodes)&&v.free_inodes<=v.inodes;
      check(exact(q,['kind','count','errno','before','capacity'])&&q.kind===kind&&q.errno==='ENOSPC'&&uint(q.count)&&q.count>0&&
        cap(b)&&cap(c)&&
        (kind==='byte'?q.count===b.free_bytes&&c.free_bytes===0&&c.free_inodes===b.free_inodes-1:q.count===b.free_inodes&&q.count<c.inodes&&c.free_inodes===0&&c.free_bytes===b.free_bytes),'IO_EXHAUSTION');
    }
  }
  return {resource_state:'LOW_CAP_CUSTODY_MATCH',resource_sha256,operational_limits_stress:'NOT_RUN',io_enforcement:'NOT_RUN',
    ...(scoped?{tmpfs_scope:'LOW_CAP_CUSTODY_MATCH',block_device_enforcement:'NOT_RUN_NO_APPROVED_WRITABLE_BLOCK_TARGET'}:{})};
}
function replayNegative(directory,m,start,reason,handoff){
  const raw=readBounded(join(directory,'negative.json'),MAX_META);
  check(digest(raw)===m.negative_sha256,'NEGATIVE_PIN');
  const d=internalJson(raw,MAX_META);canonical(d);
  check(exact(d,['format','scenario','audit','observed_b64','role_uids','plan_sha256','stage_sha256','cell_observation_candidate',
    'host_namespaces','cleanup','host_readback'])&&d.format==='AISN-M09-NEGATIVE-CUSTODY-v1'&&
    d.cleanup==='COMPLETE'&&d.host_readback==='UNCHANGED'&&['wrong-genesis','wrong-owner','duplicate-json'].includes(d.scenario)&&
    reason.phase==='capture_hold'&&reason.code===(d.scenario==='wrong-genesis'?'PREFIX_PAIR_UNAVAILABLE':'CAPTURE_INCOMPLETE'),'NEGATIVE_CUSTODY');
  const bytes=Buffer.from(d.observed_b64,'base64');
  check(bytes.toString('base64')===d.observed_b64&&bytes.length<=16384&&bytes.at(-1)===10,'NEGATIVE_ENDPOINT_WIRE');
  const observed=internalJson(bytes.subarray(0,-1),16384);
  const a=verifyAmsRoleHandoff(handoff),p=prepareProtectedAmsRuntime({handoff,role_uids:d.role_uids});
  check(a.status==='STAGING_BINDING_MATCH'&&p.status==='PLAN_ONLY'&&d.plan_sha256===p.plan_sha256&&d.stage_sha256===p.plan.stage_sha256,'NEGATIVE_PLAN');
  const prefix=join(directory,'prefix');
  const proof=auditM09Negative({scenario:d.scenario,observed,journal:{directory:join(prefix,'db'),start:a.stage,registry:a.registry},
    holder:{directory:join(prefix,'holder'),start:a.stage,public_key:a.witness_public_key}});
  check(same(proof,d.audit),'NEGATIVE_AUDIT_REPLAY');
  negativeObservation(d.cell_observation_candidate,d,start);
  check(digest(readBounded(join(directory,'negative.json'),MAX_META))===m.negative_sha256,'NEGATIVE_DRIFT');
  return {negative_state:'CUSTODY_MATCH',scenario:d.scenario,semantic_code:proof.semantic_code,semantic_outcome:proof.semantic_outcome,
    observation_sha256:d.cell_observation_candidate.observation_sha256};
}
const faultSpecs=Object.freeze({
  'fault-endpoint-kill':['ENDPOINT_UNAVAILABLE','FORCED_KILL'],
  'fault-fence-stall':['FENCE_TIMEOUT','DEADLINE'],
  'fault-fence-overflow':['ENDPOINT_UNAVAILABLE','STDOUT_LIMIT']
});
function replayFault(directory,m,start,reason,handoff){
  const raw=readBounded(join(directory,'fault.json'),MAX_META);check(digest(raw)===m.fault_sha256,'FAULT_PIN');
  const d=internalJson(raw,MAX_META);canonical(d);
  check(exact(d,['format','scenario','audit','role_uids','plan_sha256','stage_sha256','cell_observation_candidate',
    'host_namespaces','cleanup','host_readback'])&&d.format==='AISN-M09-FAULT-CUSTODY-v1'&&d.cleanup==='COMPLETE'&&
    d.host_readback==='UNCHANGED'&&Object.hasOwn(faultSpecs,d.scenario)&&reason.phase==='fence_drain'&&
    reason.code===faultSpecs[d.scenario][0],'FAULT_CUSTODY');
  const a=verifyAmsRoleHandoff(handoff),p=prepareProtectedAmsRuntime({handoff,role_uids:d.role_uids});
  check(a.status==='STAGING_BINDING_MATCH'&&p.status==='PLAN_ONLY'&&d.plan_sha256===p.plan_sha256&&d.stage_sha256===p.plan.stage_sha256,'FAULT_PLAN');
  const {fault,...claimed}=d.audit,prefix=join(directory,'prefix');
  const proof=auditM09FaultPrefix({scenario:d.scenario,head:claimed.head,prefix_result_sha256:claimed.prefix_result_sha256,
    journal:{directory:join(prefix,'db'),start:a.stage,registry:a.registry},
    holder:{directory:join(prefix,'holder'),start:a.stage,public_key:a.witness_public_key}});
  check(same(proof,claimed)&&exact(fault,['condition','exit_signal','stdout_bytes','stderr_bytes','attempted_stdout_bytes'])&&
    fault.condition===faultSpecs[d.scenario][1]&&fault.exit_signal===9&&
    uint(fault.stdout_bytes)&&fault.stdout_bytes<=16384&&uint(fault.stderr_bytes)&&fault.stderr_bytes<=16384&&
    fault.attempted_stdout_bytes===(d.scenario==='fault-fence-overflow'?16385:null),'FAULT_REPLAY');
  negativeObservation(d.cell_observation_candidate,d,start,true);
  check(digest(readBounded(join(directory,'fault.json'),MAX_META))===m.fault_sha256,'FAULT_DRIFT');
  return {fault_state:'CUSTODY_MATCH',scenario:d.scenario,endpoint_capture:'UNAVAILABLE',
    fault_condition:fault.condition,observation_sha256:d.cell_observation_candidate.observation_sha256};
}
export function reviewFailureCapsule({directory,expected_manifest_sha256}={}){
  if(!hash(expected_manifest_sha256))return result('DENIED','EXPECTED_PIN_REQUIRED');
  try{
    privateDirectory(directory);
    const raw=readBounded(join(directory,'failure.json'),4096);
    check(digest(raw)===expected_manifest_sha256,'FAILURE_MANIFEST_PIN');
    const m=internalJson(raw,4096);
    const v2=m.format==='AISN-M09-FAILURE-v2',v3=m.format==='AISN-M09-FAILURE-v3';
    check(exact(m,['format','run_id','created_at_ms','expires_at_ms','started_sha256','reason_sha256','prefix_sha256',...(v2?['negative_sha256']:v3?['fault_sha256']:[])])&&
      (v2?hash(m.negative_sha256)&&hash(m.prefix_sha256):v3?hash(m.fault_sha256)&&hash(m.prefix_sha256):m.format==='AISN-M09-FAILURE-v1')&&typeof m.run_id==='string'&&/^[a-f0-9]{32}$/.test(m.run_id)&&
      Number.isSafeInteger(m.created_at_ms)&&m.created_at_ms>=0&&m.expires_at_ms===m.created_at_ms+TTL&&
      hash(m.started_sha256)&&hash(m.reason_sha256)&&(m.prefix_sha256===null||hash(m.prefix_sha256)),'FAILURE_MANIFEST');
    if(Date.now()>=m.expires_at_ms)fail('CAPSULE_STALE');
    check(Date.now()>=m.created_at_ms,'CAPSULE_CLOCK');
    const inventory=['started.json','reason.json','failure.json',...(m.prefix_sha256?['prefix']:[]),...(v2?['negative.json']:v3?['fault.json']:[])];
    names(directory,inventory);
    const readMeta=(name,expected)=>{
      const b=readBounded(join(directory,name),4096);check(digest(b)===expected,'FAILURE_META_PIN');return internalJson(b,4096);
    };
    const start=readMeta('started.json',m.started_sha256),reason=readMeta('reason.json',m.reason_sha256);
    check(exact(start,['format','run_id','created_at_ms','reference_sha256','runtime_sha256'])&&start.format==='AISN-M09-ATTEMPT-v1'&&
      start.run_id===m.run_id&&start.created_at_ms===m.created_at_ms&&hash(start.reference_sha256)&&hash(start.runtime_sha256),'FAILURE_START');
    check(exact(reason,['phase','code'])&&phases.has(reason.phase)&&codes.has(reason.code),'FAILURE_REASON');
    let prefix_state='UNAVAILABLE',prefix_head=null,negative={};
    if(m.prefix_sha256){
      const prefix=join(directory,'prefix'),handoff=verifyPrefix(prefix,m.prefix_sha256);
      prefix_state='UNVERIFIED';
      try{
        const a=verifyAmsRoleHandoff(handoff);check(a.status==='STAGING_BINDING_MATCH','PREFIX_HANDOFF');
        const state=readStagingHolder({directory:join(prefix,'holder'),start:a.stage,public_key:a.witness_public_key});
        const expected=state.history.at(-1)?.head;
        const c=readStagedArtifact({directory:join(prefix,'db'),start:a.stage,registry:a.registry,expected,expectedHistory:state.history});
        check(c.terminal===null&&c.head.ordinal<=4&&same(c.head,expected),'PREFIX_TERMINAL');
        prefix_state='PIN_HISTORY_MATCH';prefix_head={ordinal:c.head.ordinal,root:c.head.root};
      }catch{/* No source data or exception output. The pinned raw snapshot remains unverified. */}
      if(v2){check(prefix_state==='PIN_HISTORY_MATCH','NEGATIVE_PREFIX_UNVERIFIED');negative=replayNegative(directory,m,start,reason,handoff);}
      if(v3){check(prefix_state==='PIN_HISTORY_MATCH','FAULT_PREFIX_UNVERIFIED');negative=replayFault(directory,m,start,reason,handoff);}
      verifyPrefix(prefix,m.prefix_sha256);
    }
    names(directory,inventory);readMeta('started.json',m.started_sha256);readMeta('reason.json',m.reason_sha256);
    check(digest(readBounded(join(directory,'failure.json'),4096))===expected_manifest_sha256,'FAILURE_DRIFT');
    return {...result('FAILURE_REPLAY_MATCH','UNQUALIFIED_FAILURE_EVIDENCE'),run_id:m.run_id,
      manifest_sha256:expected_manifest_sha256,failed_phase:reason.phase,failure_code:reason.code,
      checkpoint_state:'UNKNOWN',prefix_state,prefix_head,...negative};
  }catch(e){return result('DENIED',e?.capsuleCode??(e?.code==='ENOENT'?'CAPSULE_MISSING':'CAPSULE_CORRUPT'));}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const args=process.argv.slice(2);
  const out=args.length===4&&args[0]==='--review'?reviewEvidenceCapsule({directory:args[1],expected_manifest_sha256:args[2],expected_checkpoint_id:args[3]}):args.length===3&&args[0]==='--review-failure'?reviewFailureCapsule({directory:args[1],expected_manifest_sha256:args[2]}):result('DENIED','EXPECTED_PIN_REQUIRED');
  console.log(JSON.stringify(out));if(!['REPLAY_MATCH','FAILURE_REPLAY_MATCH'].includes(out.status))process.exitCode=2;
}
