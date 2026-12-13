// Fixed M09 lab role entry. The supervisor owns process lifetime, pipe FDs,
// runtime measurements and isolation. No production dispatch or authority.
import { isDeepStrictEqual as same } from 'node:util';
import { createPrivateKey,randomBytes } from 'node:crypto';
import { closeSync, fstatSync, readFileSync, realpathSync, readSync, writeSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { digest, jsonBytes, internalJson, requireJournal as check } from '../broker/journal/primitives.mjs';
import { privateDirectory, privateFile } from '../broker/journal/storage-core.mjs';
import { createHoldoutPipePublisher, serveHoldoutPipe } from '../broker/collector/fixture-holdout-pipe.mjs';
import { verifyAmsRoleHandoff, AMS_ROLE_INPUT_MAX } from './ams-staging-admission.mjs';
import { prepareProtectedAmsRuntime } from './protected-runtime-plan.mjs';
import { provisionStagingJournal, runDurableStagedRead, finalizeFencedStagedRead } from './durable-stage.mjs';
import { initializeStagingHolder, ackStagingHead, readStagingHolder, exact, hash, separateDirectories } from './staging-holder.mjs';
import { assessInstanceEvidence } from './instance-evidence.mjs';
import { signStagingArtifact, publishStagingLatest, resolveStagingCheckpoint } from './staging-checkpoint.mjs';

const phaseRole={capture:'capture',hold:'holder',capture_prefix:'capture',hold_prefix:'holder',finalize:'capture',hold_finalize:'holder',sign:'signer',publish:'holder',read:'reader'};
const flags={authority:'UNVERIFIED',verdict:'UNKNOWN',coverage:'UNPROVEN',protected_qualification:'NOT_RUN',live_execution:'NOT_RUN'};
const pipePhases=['capture','hold','capture_prefix','hold_prefix','finalize','hold_finalize'];
const finalPhases=['finalize','hold_finalize'];
function config(request) {
  const phase=request?.phase,role=Object.hasOwn(phaseRole,phase)?phaseRole[phase]:null;
  check(role&&exact(request,['format','phase','root','role_uids','plan_sha256','handoff',...(pipePhases.includes(phase)?['pipe']:['publish','read'].includes(phase)?['id']:[]),...(finalPhases.includes(phase)?['fence']:[]),...(process.argv[2]==='--instance-sign'?['instance']:[])]),'ROLE_CONFIG');
  check(request.format==='AISN-M09-LAB-ROLE-v1','ROLE_CONFIG');
  const gated=process.argv[2]==='--instance-sign';
  check(!gated||phase==='sign','INSTANCE_SIGN_MODE');
  if(phase==='sign'&&request.root==='/work/roles')check(gated,'INSTANCE_SIGN_REQUIRED');
  const p=prepareProtectedAmsRuntime({handoff:request.handoff,role_uids:request.role_uids});
  check(p.status==='PLAN_ONLY'&&p.plan_sha256===request.plan_sha256,'ROLE_BINDING_MISMATCH');
  const uid=request.role_uids[role];
  check(process.getuid()===uid&&process.geteuid()===uid&&process.getgid()===uid&&process.getegid()===uid,'ROLE_IDENTITY_MISMATCH');
  const root=request.root;
  check(typeof root==='string'&&root.length<=450&&isAbsolute(root)&&resolve(root)===root&&realpathSync(root)===root,'UNSAFE_ROLE_PATH');
  const a=verifyAmsRoleHandoff(request.handoff);
  check(a.status==='STAGING_BINDING_MATCH','ROLE_BINDING_MISMATCH');
  if(pipePhases.includes(phase))check(exact(request.pipe,['inputFd','outputFd'])&&
    [request.pipe.inputFd,request.pipe.outputFd].every(n=>Number.isSafeInteger(n)&&n>=3&&n<=1023&&fstatSync(n).isFIFO())&&request.pipe.inputFd!==request.pipe.outputFd,'INVALID_PIPE');
  if(finalPhases.includes(phase))check(exact(request.fence,['head','result_sha256','fence_sha256'])&&
    request.fence.head?.ordinal===4&&request.fence.head.identity?.start_digest===digest(jsonBytes(a.stage))&&hash(request.fence.head.root)&&
    hash(request.fence.result_sha256)&&hash(request.fence.fence_sha256),'FENCE_REQUIRED');
  if(['publish','read'].includes(phase))check(hash(request.id),'EXPECTED_PIN_REQUIRED');
  const directory=n=>privateDirectory(join(root,n));
  const journal=n=>({directory:directory(n),start:a.stage,registry:a.registry});
  const holder=n=>({directory:directory(n),start:a.stage,public_key:a.witness_public_key});
  return {phase,uid,a,directory,journal,holder,gated};
}
function loadSigner(dir) {
  const path=join(dir,'signer.pk8');check(privateFile(path,256),'KEY_UNAVAILABLE');
  const bytes=readFileSync(path);try{return createPrivateKey({key:bytes,type:'pkcs8',format:'der'});}finally{bytes.fill(0);}
}
const kinds='REGISTER,RESERVE,HTTP,RESERVE,HTTP,TERMINAL';
async function run(request) {
  const {phase,uid,a,directory,journal,holder,gated}=config(request);let result;
  if(phase==='capture'||phase==='capture_prefix'){
    check(Date.now()>=a.stage.issued_at_ms&&Date.now()<a.stage.expires_at_ms,'START_EXPIRED');
    const j=journal('capture-db');provisionStagingJournal(j);
    try {
      const r=await runDurableStagedRead({...j,input:a.stage.input,port:a.stage.port,publishAnchor:createHoldoutPipePublisher(request.pipe),deferTerminal:phase==='capture_prefix'});
      check(r.status==='UNVERIFIED_RESULT'&&r.capture_state===(phase==='capture_prefix'?'PREFIX_COMMITTED':'STAGING_COMMITTED'),'CAPTURE_INCOMPLETE');
      result={capture_state:r.capture_state,result_sha256:digest(jsonBytes(r.value)),head:r.head};
    }finally{closeSync(request.pipe.outputFd);closeSync(request.pipe.inputFd);}
  }else if(phase==='hold'||phase==='hold_prefix'){
    const h=holder('holder');initializeStagingHolder(h);
    try {
      const count=serveHoldoutPipe({...request.pipe,ack:(head,kind)=>(phase!=='hold_prefix'||kind!=='TERMINAL'&&head.ordinal<=4)&&ackStagingHead(h,head,kind)});
      const state=readStagingHolder(h);
      check(count===(phase==='hold_prefix'?5:6)&&!state.latest&&state.history.map(r=>r.kind).join(',')===(phase==='hold_prefix'?kinds.replace(',TERMINAL',''):kinds),'CAPTURE_INCOMPLETE');
      result={count,head:state.history.at(-1).head};
    }finally{closeSync(request.pipe.inputFd);closeSync(request.pipe.outputFd);}
  }else if(phase==='finalize'){
    try{result=await finalizeFencedStagedRead({...journal('capture-db'),...request.fence,publishAnchor:createHoldoutPipePublisher(request.pipe)});}
    finally{closeSync(request.pipe.outputFd);closeSync(request.pipe.inputFd);}
  }else if(phase==='hold_finalize'){
    const h=holder('holder');
    try{
      const prior=readStagingHolder(h);
      check(!prior.latest&&prior.history.length===5&&same(prior.history.at(-1).head,request.fence.head),'FENCE_HISTORY');
      const count=serveHoldoutPipe({...request.pipe,ack:(head,kind)=>kind==='TERMINAL'&&head.ordinal===5&&ackStagingHead(h,head,kind)});
      const state=readStagingHolder(h);
      check(count===1&&!state.latest&&state.history.map(r=>r.kind).join(',')===kinds,'CAPTURE_INCOMPLETE');
      result={count,head:state.history.at(-1).head};
    }finally{closeSync(request.pipe.inputFd);closeSync(request.pipe.outputFd);}
  }else if(phase==='sign'){
    const j=journal('sign-db'),h=holder('sign-hold'),out=directory('sign-out'),keyDir=directory('keys');
    separateDirectories(j.directory,h.directory,out,keyDir);
    let beforeSeal;
    if(gated){
      const x=request.instance;
      check(exact(x,['fd','session','descriptor','snapshot_sha256'])&&hash(x.session)&&hash(x.snapshot_sha256)&&Number.isSafeInteger(x.fd)&&x.fd>=3&&x.fd<=1023&&fstatSync(x.fd).isSocket()&&typeof x.descriptor==='string'&&x.descriptor.length<=21848,'INSTANCE_SIGN_CONFIG');
      const raw=Buffer.from(x.descriptor,'base64');check(raw.length<=16384&&raw.toString('base64')===x.descriptor&&digest(raw)===x.snapshot_sha256,'INSTANCE_DESCRIPTOR');
      const descriptor=internalJson(raw,16384),expected=assessInstanceEvidence({descriptor,handoff:request.handoff,journalDirectory:j.directory,holderDirectory:h.directory});
      beforeSeal=actual=>{
        check(same(expected,actual),'INSTANCE_ASSESSMENT');
        const nonce=randomBytes(32).toString('hex');
        const row={event:'SEAL_REQUEST',session:x.session,nonce,snapshot_sha256:x.snapshot_sha256,assessment_sha256:actual.assessment_sha256};
        const encode=r=>Buffer.from(JSON.stringify(Object.fromEntries(Object.keys(r).sort().map(k=>[k,r[k]]))));
        const bytes=encode(row);check(writeSync(x.fd,bytes,0,bytes.length,null)===bytes.length,'INSTANCE_SEAL_CHANNEL');
        const buf=Buffer.alloc(4097),n=readSync(x.fd,buf,0,buf.length,null);check(n>0&&n<=4096,'INSTANCE_SEAL_DENIED');
        const allowed=internalJson(buf.subarray(0,n),4096);
        check(typeof allowed.deadline_ns==='string'&&/^[1-9][0-9]{0,20}$/.test(allowed.deadline_ns)&&
          buf.subarray(0,n).equals(encode({...row,event:'SEAL_ALLOWED',deadline_ns:allowed.deadline_ns})),'INSTANCE_SEAL_DENIED');
        closeSync(x.fd);
        check(process.hrtime.bigint()<BigInt(allowed.deadline_ns),'INSTANCE_EXPIRED');return true;
      };
    }
    result=signStagingArtifact({journal:j,holder:h,directory:out,privateKey:loadSigner(keyDir),beforeSeal});
    check(result.integrity==='SEALED'&&hash(result.id),'SIGNING_DENIED');
  }else if(phase==='publish'){
    result=publishStagingLatest({journal:journal('hold-db'),holder:holder('holder'),directory:directory('hold-artifact'),id:request.id});
    check(result.checkpoint_state==='CURRENT'&&result.id===request.id,'PUBLICATION_DENIED');
  }else{
    result=resolveStagingCheckpoint({journal:journal('read-db'),holder:holder('read-hold'),directory:directory('read-artifact'),expectedId:request.id});
    check(result.checkpoint_state==='CURRENT'&&result.id===request.id,'RESOLUTION_DENIED');
  }
  return {...result,...flags,phase,uid,groups:process.getgroups(),plan_sha256:request.plan_sha256,status:'LAB_ROLE_COMPLETE'};
}
try{
  const chunks=[];let total=0;
  for await(const part of process.stdin){total+=part.length;check(total<=AMS_ROLE_INPUT_MAX,'SIZE_LIMIT');chunks.push(part);}
  check(process.argv.length===2||process.argv.length===3&&process.argv[2]==='--instance-sign','ROLE_CONFIG');
  const request=internalJson(Buffer.concat(chunks),AMS_ROLE_INPUT_MAX);
  process.stdout.write(JSON.stringify(await run(request))+'\n');
}catch{process.exitCode=2;}
