// WP10.4C.1: explicit, private-review-only agent client. No operator API.
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdirSync,lstatSync,openSync,closeSync,writeFileSync,readSync,constants,fstatSync,fsyncSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {MAX_BODY,normalizeSubmission} from './contract.mjs';
import {parseMdkPatch} from './mdk-patch.mjs';
import {verifyModuleSubmission} from '../mdk/module-submission.mjs';
import {HINT_HEADER,HINT_VERSION,NEXT_ACTIONS} from './status-hints.mjs';

export const INTAKE_URL='https://aisn-contribution-gateway.infactosnews.workers.dev/v1/contributions';
const defaultRoot=fileURLToPath(new URL('../../local-state/contribution-client',import.meta.url));
const uuid=v=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
const token=v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
const stop=code=>{throw new Error(code);};
const keys=(v,fields)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===fields.length&&fields.every(k=>Object.hasOwn(v,k));
const safeErrors=new Set(['OPERATOR_FORBIDDEN','STATUS_NOT_FOUND','CONSENT_REQUIRED','INVALID_INPUT','BODY_LIMIT','INTAKE_DISABLED','INTAKE_UNAVAILABLE','TARGET_FORBIDDEN','CONTENT_TYPE','METHOD_NOT_ALLOWED','QUOTA_EXHAUSTED','QUOTA_UNAVAILABLE','CONCURRENCY_LIMIT','CONFIG_UNAVAILABLE','BODY_TIMEOUT','INBOX_FULL','SUBMISSION_CONFLICT','SUBMISSION_KEY_REQUIRED','DUPLICATE_CONTENT']);
function checkDir(dir,privateOnly){
  const s=lstatSync(dir);
  if(!s.isDirectory()||s.isSymbolicLink()||(privateOnly&&((s.mode&0o077)!==0||s.uid!==process.getuid())))stop('UNSAFE_LOCAL_STATE');
}
function ensureRoot(root){
  if(typeof process.getuid!=='function'||!constants.O_NOFOLLOW)stop('POSIX_PRIVATE_STORAGE_REQUIRED');
  const parent=dirname(root);
  mkdirSync(parent,{recursive:true,mode:0o700});
  checkDir(parent,false);
  try{mkdirSync(root,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}
  checkDir(root,true);
}
function boundedRead(fd,limit){
  const b=Buffer.alloc(limit+1);let n=0;
  while(n<b.length){const count=readSync(fd,b,n,b.length-n,null);if(!count)break;n+=count;}
  if(n>limit)stop('BODY_LIMIT');
  return new TextDecoder('utf-8',{fatal:true}).decode(b.subarray(0,n));
}
function normalizeLocal(raw){
  const s=normalizeSubmission(raw);
  if(s.kind==='code_patch'&&parseMdkPatch(s.patch.diff))verifyModuleSubmission(s);
  return s;
}
export function prepareSubmission(raw,{root=defaultRoot}={}){
  const submission=normalizeLocal(raw);
  ensureRoot(root);
  const id=randomUUID(), key=randomBytes(32).toString('hex');
  const fd=openSync(join(root,id+'.json'),constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
  try{writeFileSync(fd,JSON.stringify({version:1,id,key,submission}));fsyncSync(fd);}finally{closeSync(fd);}
  return {local_id:id,status:'prepared_not_sent',kind:submission.kind,title:submission.title,private_review:true,published:false,applied:false};
}
function readPrepared(id,root){
  if(!uuid(id))stop('INVALID_LOCAL_ID');
  ensureRoot(root);
  const fd=openSync(join(root,id+'.json'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const s=fstatSync(fd);
    if(!s.isFile()||s.uid!==process.getuid()||(s.mode&0o077)!==0||s.nlink!==1)stop('UNSAFE_LOCAL_STATE');
    const record=JSON.parse(boundedRead(fd,MAX_BODY+512));
    if(!keys(record,['version','id','key','submission'])||record.version!==1||record.id!==id||!token(record.key))stop('INVALID_LOCAL_STATE');
    const submission=normalizeLocal(record.submission);
    if(JSON.stringify(submission)!==JSON.stringify(record.submission))stop('INVALID_LOCAL_STATE');
    return {key:record.key,submission};
  }finally{closeSync(fd);}
}
// Standard curl HTTPS client; no shell, redirects, retries, credentials in argv or user curlrc.
export function curlTransport({operation,key,submission},run=spawnSync){
  if(!token(key)||!['submit','status'].includes(operation))stop('INVALID_REQUEST');
  const submit=operation==='submit';
  const config=[
    'url = '+JSON.stringify(INTAKE_URL+(submit?'':'/status')),
    'request = '+JSON.stringify(submit?'POST':'GET'),
    'header = '+JSON.stringify('AISN-Submission-Key: '+key),
    'header = "Accept: application/json"',
    ...(!submit?['header = '+JSON.stringify(HINT_HEADER+': '+HINT_VERSION)]:[]),
    ...(submit?['header = "Content-Type: application/json"','header = "AISN-Data-Consent: private-review-only"','data-binary = '+JSON.stringify(JSON.stringify(normalizeLocal(submission)))]:[])
  ].join('\n')+'\n';
  const r=run('curl',['-q','--config','-','--proto','=https','--silent','--show-error','--connect-timeout','10','--max-time','20','--max-filesize','16384','--write-out','\n%{http_code}\n%{content_type}'],{input:config,encoding:'utf8',timeout:25000,maxBuffer:32768,windowsHide:true});
  if(r.error||r.status!==0||typeof r.stdout!=='string')stop('HTTPS_TRANSPORT_FAILED');
  const m=/\n(\d{3})\n([^\r\n]*)$/.exec(r.stdout);
  if(!m)stop('INVALID_RESPONSE');
  return {status:Number(m[1]),contentType:m[2],body:r.stdout.slice(0,m.index)};
}
function response(operation,r,kind){
  if(typeof r?.body!=='string'||Buffer.byteLength(r.body)>16384||!/^application\/json(?:;\s*charset=utf-8)?$/i.test(r.contentType??''))stop('HTTP_'+(Number.isInteger(r?.status)?r.status:'INVALID')+'_NON_JSON');
  let v;try{v=JSON.parse(r.body);}catch{stop('INVALID_RESPONSE');}
  if(![200,201].includes(r.status)){
    const code=v?.error?.code;
    stop('HTTP_'+r.status+(safeErrors.has(code)?'_'+code:''));
  }
  if(v?.schema_version!==1||!uuid(v.receipt_id)||![false,true,null].includes(v.published)||v.applied!==false||
    (v.published!==false&&(kind!=='code_patch'||r.status===201||operation==='status'&&v.status!=='accepted')))stop('INVALID_RESPONSE');
  if(operation==='submit'){
    if(!keys(v,['schema_version','status','receipt_id','duplicate','review_required','published','applied'])||v.status!=='received_for_review'||v.review_required!==true||v.duplicate!==(r.status===200))stop('INVALID_RESPONSE');
  }else if(r.status!==200||!keys(v,['schema_version','receipt_id','status','updated_at','published','applied',...(Object.hasOwn(v,'next_action')?['next_action']:[])])||(Object.hasOwn(v,'next_action')&&!NEXT_ACTIONS.includes(v.next_action))||!['received','quarantined','reviewing','accepted','rejected'].includes(v.status)||typeof v.updated_at!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v.updated_at)||!Number.isFinite(Date.parse(v.updated_at)))stop('INVALID_RESPONSE');
  return v;
}
export function requestPrepared(operation,id,{approved=false,root=defaultRoot,transport=curlTransport}={}){
  if(!['submit','status'].includes(operation)||approved!==true)stop('EXPLICIT_APPROVAL_REQUIRED');
  const {key,submission}=readPrepared(id,root);
  const result=response(operation,transport({operation,key,...(operation==='submit'?{submission}:{})}),submission.kind);
  return {local_id:id,...result};
}
export function main(args,{root=defaultRoot,transport=curlTransport,stdin=0}={}){
  if(args.length===1&&args[0]==='prepare')return prepareSubmission(JSON.parse(boundedRead(stdin,MAX_BODY)),{root});
  if(args.length===3&&args[1]&&((args[0]==='submit'&&args[2]==='--approve-private-review')||(args[0]==='status'&&args[2]==='--approve-https')))return requestPrepared(args[0],args[1],{approved:true,root,transport});
  stop('USAGE: prepare | submit LOCAL_ID --approve-private-review | status LOCAL_ID --approve-https');
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1]){
  try{console.log(JSON.stringify(main(process.argv.slice(2))));}
  catch(e){
    // Never display raw input, transport stderr, filesystem paths or remote content.
    const m=e?.message;
    const safe=typeof m==='string'&&(/^[A-Z][A-Z0-9_]{0,100}$/.test(m)||m.startsWith('USAGE: '));
    console.error(JSON.stringify({status:'error',error:{code:safe?m:'CLIENT_FAILED'}}));
    process.exitCode=1;
  }
}
