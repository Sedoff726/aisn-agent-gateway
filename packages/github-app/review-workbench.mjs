// Owner-side offline review preparation. Never applies or executes submitted code.
import {createHash} from 'node:crypto';
import {constants,openSync,fstatSync,readSync,closeSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {normalizeSubmission,MAX_BODY} from '../contribution/contract.mjs';
import {parseMdkPatch} from '../contribution/mdk-patch.mjs';
import {verifyModuleSubmission} from '../mdk/module-submission.mjs';
import {CONSENT_SCOPE,CONSENT_REPOSITORY} from '../contribution/publication-consent.mjs';
import {REPOSITORY} from './auth.mjs';

export class ReviewError extends Error {}
const need=(ok,code)=>{if(!ok)throw new ReviewError(code);};
const digest=s=>createHash('sha256').update(s).digest('hex');
const sha=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const commit=v=>typeof v==='string'&&/^[a-f0-9]{40}$/.test(v);
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v);
const exact=(v,fields)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===fields.length&&fields.every(k=>Object.hasOwn(v,k));
const timestamp=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)&&Number.isFinite(Date.parse(v));
const unwrap=v=>{
  need(exact(v,['schema_version','status','result'])&&v.schema_version===1&&v.status==='ok','INVALID_OPERATOR_CAPTURE');
  return v.result;
};

function verifyAcceptedCapture(exportEnvelope,receiptId){
  need(uuid(receiptId),'INVALID_RECEIPT');
  const page=unwrap(exportEnvelope);
  need(exact(page,['records','next_cursor'])&&Array.isArray(page.records)&&page.records.length<=10&&
    (page.next_cursor===null||uuid(page.next_cursor)),'INVALID_EXPORT_PAGE');
  const rows=page.records.filter(r=>r?.receipt_id===receiptId);
  need(rows.length===1,'RECEIPT_NOT_UNIQUE');
  const r=rows[0];
  need(exact(r,['receipt_id','sha256','received_at','updated_at','classification','review_status','submission'])&&
    sha(r.sha256)&&timestamp(r.received_at)&&timestamp(r.updated_at)&&r.classification==='unverified'&&r.review_status==='accepted','REVIEW_NOT_ELIGIBLE');
  let s;
  try{s=normalizeSubmission(r.submission);}catch{throw new ReviewError('INVALID_SUBMISSION');}
  need(s.kind==='code_patch'&&digest(JSON.stringify(s))===r.sha256,'SUBMISSION_MISMATCH');
  if(parseMdkPatch(s.patch.diff)){
    try{verifyModuleSubmission(s);}catch{throw new ReviewError('MODULE_PACKAGE_BINDING_MISMATCH');}
  }
  return {r,s,patchSha:digest(s.patch.diff)};
}

// Private owner review has a distinct domain and independently supplied
// exact accepted receipt pin. No public consent capture is required or read.
export const PRIVATE_REVIEW_SCOPE='private_owner_exact_patch_applicability';
export function verifyPrivateCapture(exportEnvelope,receiptId,expectedRecordSha256){
  need(sha(expectedRecordSha256),'EXACT_PRIVATE_RECEIPT_PIN_REQUIRED');
  const {r,s,patchSha}=verifyAcceptedCapture(exportEnvelope,receiptId);
  need(digest(JSON.stringify(r))===expectedRecordSha256,'PRIVATE_RECEIPT_PIN_MISMATCH');
  return {format:'AISN-BRIDGE-PRIVATE-REVIEW-v1',receipt_id:receiptId,repository:REPOSITORY.full_name,
    repository_id:REPOSITORY.id,base_commit:s.patch.base_commit,submission_sha256:r.sha256,patch_sha256:patchSha,
    accepted_record_sha256:expectedRecordSha256,receipt_updated_at:r.updated_at,scope:PRIVATE_REVIEW_SCOPE,
    license:s.patch.license,diff:s.patch.diff};
}

export function verifyCapture(exportEnvelope,consentEnvelope,receiptId){
  const c=unwrap(consentEnvelope),{r,s,patchSha}=verifyAcceptedCapture(exportEnvelope,receiptId);
  need(exact(c,['schema_version','receipt_id','scope','repository','submission_sha256','patch_sha256','revision','consent','updated_at','published','applied','eligible_for_next_review_gate'])&&
    c.schema_version===1&&c.receipt_id===receiptId&&c.scope===CONSENT_SCOPE&&c.repository===CONSENT_REPOSITORY&&
    c.submission_sha256===r.sha256&&c.patch_sha256===patchSha&&Number.isSafeInteger(c.revision)&&c.revision>0&&
    c.consent==='granted'&&timestamp(c.updated_at)&&c.published===false&&c.applied===false&&c.eligible_for_next_review_gate===true,'CONSENT_NOT_ELIGIBLE');
  return {receipt_id:receiptId,repository:REPOSITORY.full_name,repository_id:REPOSITORY.id,base_commit:s.patch.base_commit,
    submission_sha256:r.sha256,patch_sha256:patchSha,consent_revision:c.revision,consent_updated_at:c.updated_at,
    scope:CONSENT_SCOPE,license:s.patch.license,diff:s.patch.diff};
}

function git(repo,index,args,input){
  // Only trusted local repo; do not inherit Git overrides, tracing, pager or proxy environment.
  const env={PATH:process.env.PATH??'/usr/bin:/bin',HOME:process.env.HOME??'/nonexistent',LC_ALL:'C',GIT_CONFIG_NOSYSTEM:'1',
    GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0',GIT_NO_LAZY_FETCH:'1',GIT_ALLOW_PROTOCOL:'',GIT_INDEX_FILE:index};
  const r=spawnSync('git',['--no-replace-objects','-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false','-c','core.quotePath=false','-C',repo,...args],{
    env,input,encoding:'utf8',timeout:15000,maxBuffer:1024*1024,windowsHide:true});
  need(!r.error&&r.status===0,'LOCAL_GIT_CHECK_FAILED');
  return r.stdout;
}
function inspectVerifiedPatch(v,repo){
  need(typeof repo==='string'&&repo.length>0&&commit(v.base_commit),'INVALID_LOCAL_REPOSITORY');
  repo=resolve(repo);
  const temp=mkdtempSync(join(tmpdir(),'aisn-review-'));
  try{
    const index=join(temp,'index');
    const run=(args,input)=>git(repo,index,args,input);
    const head=run(['rev-parse','--verify','HEAD^{commit}']).trim();
    need(head===v.base_commit,'LOCAL_HEAD_BASE_MISMATCH');
    const paths=[...v.diff.matchAll(/^diff --git a\/(\S+) b\/\S+$/gm)].map(m=>m[1]);
    need(paths.length>0&&paths.length<=32,'INVALID_PATCH_PATHS');
    for(const p of paths){
      const parts=p.split('/');
      for(let i=1;i<=parts.length;i++){
        const path=parts.slice(0,i).join('/');
        const entries=run(['ls-tree','-z',v.base_commit,'--',path]);
        if(!entries)continue;
        const lines=entries.split('\0').filter(Boolean);
        const expected=i===parts.length?'100644 blob':'040000 tree';
        need(lines.length===1&&lines[0].startsWith(expected+' ')&&lines[0].split('\t')[1]===path,'UNSAFE_BASE_PATH');
      }
    }
    run(['read-tree',v.base_commit]);
    run(['apply','--cached','--check','--whitespace=error-all','-'],v.diff);
    need(run(['rev-parse','--verify','HEAD^{commit}']).trim()===head,'LOCAL_HEAD_CHANGED');
    const {diff,...meta}=v;
    const report={schema_version:1,...meta,paths,local_apply_check:true,local_head:head,
      checks:'syntax_path_base_applicability_only',publication_authorized:false,repo_write:false};
    return {...report,review_sha256:digest(JSON.stringify(report))};
  }finally{rmSync(temp,{recursive:true,force:true});}
}
export function inspectPatch({exportEnvelope,consentEnvelope,receiptId,repo}){
  return inspectVerifiedPatch(verifyCapture(exportEnvelope,consentEnvelope,receiptId),repo);
}
export function inspectPrivatePatch({exportEnvelope,receiptId,expectedRecordSha256,repo}){
  return inspectVerifiedPatch(verifyPrivateCapture(exportEnvelope,receiptId,expectedRecordSha256),repo);
}
export function approvePrivateReview(input,expectedHash){
  need(sha(expectedHash),'EXACT_REVIEW_HASH_REQUIRED');
  const report=inspectPrivatePatch(input);
  need(report.review_sha256===expectedHash,'REVIEW_HASH_MISMATCH');
  // Deliberately incompatible with the public owner attestation schema.
  return {...report,private_owner_attestation:'exact_private_patch_reviewed',
    publication_consent:'NOT_EVALUATED',publication_authorized:false};
}
export function approveReview(input,expectedHash){
  need(sha(expectedHash),'EXACT_REVIEW_HASH_REQUIRED');
  const report=inspectPatch(input);
  need(report.review_sha256===expectedHash,'REVIEW_HASH_MISMATCH');
  return {...report,owner_attestation:'exact_patch_reviewed_for_future_gate',fresh_consent_required:true,
    live_main_check_required:true,publication_authorized:false};
}

export function readPrivateJson(path,max=12*MAX_BODY){
  let fd;
  try{
    need(typeof process.getuid==='function'&&constants.O_NOFOLLOW&&constants.O_NONBLOCK,'UNSUPPORTED_PLATFORM');
    fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const st=fstatSync(fd);
    need(st.isFile()&&st.uid===process.getuid()&&st.nlink===1&&(st.mode&0o077)===0&&st.size>0&&st.size<=max,'PRIVATE_CAPTURE_REQUIRED');
    const buf=Buffer.alloc(max+1);
    let n=0;
    while(n<buf.length){const count=readSync(fd,buf,n,buf.length-n,null);if(!count)break;n+=count;}
    need(n<=max,'CAPTURE_TOO_LARGE');
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buf.subarray(0,n)));
  }catch(e){if(e instanceof ReviewError)throw e;throw new ReviewError('PRIVATE_CAPTURE_INVALID');}
  finally{if(fd!==undefined)closeSync(fd);}
}
function privateMain(args){
  const preview=args[0]==='export-private-diff',approve=args[0]==='approve-private-review';
  need((args[0]==='inspect-private'||preview||approve)&&args.length===(approve?7:preview?6:5),'USAGE');
  const [,repo,exportPath,receiptId,expectedRecordSha256,arg,output]=args;
  const input={repo,receiptId,expectedRecordSha256,exportEnvelope:readPrivateJson(exportPath)};
  if(preview){
    const report=inspectPrivatePatch(input);
    const {diff}=verifyPrivateCapture(input.exportEnvelope,receiptId,expectedRecordSha256);
    try{writeFileSync(arg,diff,{flag:'wx',mode:0o600});}
    catch{throw new ReviewError('PRIVATE_DIFF_WRITE_FAILED');}
    return report;
  }
  if(!approve)return inspectPrivatePatch(input);
  const report=approvePrivateReview(input,arg);
  try{writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600});}
  catch{throw new ReviewError('PRIVATE_REPORT_WRITE_FAILED');}
  return {status:'private_owner_review_recorded',review_sha256:report.review_sha256,publication_authorized:false};
}
export function main(args){
  if(['inspect-private','export-private-diff','approve-private-review'].includes(args[0]))return privateMain(args);
  const approve=args[0]==='approve-exact-review',preview=args[0]==='export-exact-diff';
  need((args[0]==='inspect'||approve||preview)&&args.length===(approve?7:preview?6:5),'USAGE');
  const [,repo,exportPath,consentPath,receiptId,expectedHash,output]=args;
  const input={repo,receiptId,exportEnvelope:readPrivateJson(exportPath),consentEnvelope:readPrivateJson(consentPath)};
  if(preview){
    const report=inspectPatch(input);
    const {diff}=verifyCapture(input.exportEnvelope,input.consentEnvelope,input.receiptId);
    try{writeFileSync(expectedHash,diff,{flag:'wx',mode:0o600});}
    catch{throw new ReviewError('PRIVATE_DIFF_WRITE_FAILED');}
    return report;
  }
  if(!approve)return inspectPatch(input);
  const report=approveReview(input,expectedHash);
  try{writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600});}
  catch{throw new ReviewError('PRIVATE_REPORT_WRITE_FAILED');}
  return {status:'owner_review_recorded',review_sha256:report.review_sha256,publication_authorized:false};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  try{console.log(JSON.stringify(main(process.argv.slice(2)),null,2));}
  catch(e){console.error('STOP: '+(e instanceof ReviewError?e.message:'REVIEW_FAILED'));process.exitCode=1;}
}
