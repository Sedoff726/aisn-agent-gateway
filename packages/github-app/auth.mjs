// WP10.4E.1 — owner-side primitives only. No network adapter, no CLI, no MCP.
import {createPrivateKey,sign} from 'node:crypto';
import {constants,openSync,fstatSync,readSync,closeSync} from 'node:fs';
export const REPOSITORY = Object.freeze({id:1477153234,full_name:'Sedoff726/aisn-agent-gateway',base:'main'});
export const API_ORIGIN='https://api.github.com';
export const API_VERSION='2026-03-10';
const readPermissions=Object.freeze({contents:'read',pull_requests:'read'});
export class AppBoundaryError extends Error {constructor(code){super(code);this.name='AppBoundaryError';}}
const need=(ok,code='INVALID_APP_INPUT')=>{if(!ok)throw new AppBoundaryError(code);};
const idOK=v=>typeof v==='string'&&/^[1-9][0-9]{0,15}$/.test(v);
const timeSeconds=v=>Number.isSafeInteger(v)&&v>=60;
const tokenOK=v=>typeof v==='string'&&/^ghs_[A-Za-z0-9_.-]{16,8192}$/.test(v);
const enc=v=>Buffer.from(JSON.stringify(v)).toString('base64url');

export function readAppPrivateKey(path){
  need(typeof path==='string'&&path.length>0&&typeof process.getuid==='function'&&constants.O_NOFOLLOW&&constants.O_NONBLOCK,'UNSAFE_KEY_PATH');
  let fd;
  try{
    fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const s=fstatSync(fd);
    need(s.isFile()&&s.uid===process.getuid()&&(s.mode&0o077)===0&&s.nlink===1&&s.size>0&&s.size<=16384,'UNSAFE_PRIVATE_KEY');
    const buf=Buffer.alloc(16385);let n=0;
    while(n<buf.length){const count=readSync(fd,buf,n,buf.length-n,null);if(!count)break;n+=count;}
    need(n<=16384,'UNSAFE_PRIVATE_KEY');
    return buf.subarray(0,n);
  }catch(e){if(e instanceof AppBoundaryError)throw e;throw new AppBoundaryError('PRIVATE_KEY_UNAVAILABLE');}
  finally{if(fd!==undefined)closeSync(fd);}
}

export function createAppJwt({appId,privateKey,now=Math.floor(Date.now()/1000)}){
  need(idOK(appId)&&timeSeconds(now));
  let key;
  try{key=createPrivateKey(privateKey);}catch{throw new AppBoundaryError('INVALID_RSA_KEY');}
  need(key.asymmetricKeyType==='rsa'&&key.asymmetricKeyDetails?.modulusLength>=2048,'INVALID_RSA_KEY');
  const message=enc({alg:'RS256',typ:'JWT'})+'.'+enc({iss:appId,iat:now-60,exp:now+480});
  return message+'.'+sign('RSA-SHA256',Buffer.from(message),key).toString('base64url');
}

export function tokenRequest(installationId){
  need(idOK(installationId));
  return {method:'POST',path:'/app/installations/'+installationId+'/access_tokens',
    body:{repository_ids:[REPOSITORY.id],permissions:{...readPermissions}}};
}

export function validateReadToken(value,now=Math.floor(Date.now()/1000)){
  need(timeSeconds(now));
  const v=value;
  need(v&&typeof v==='object'&&tokenOK(v.token),'INVALID_TOKEN_RESPONSE');
  const expires=typeof v.expires_at==='string'?Date.parse(v.expires_at)/1000:NaN;
  need(Number.isFinite(expires)&&expires>now&&expires<=now+3630,'TOKEN_EXPIRY_INVALID');
  const p=v.permissions;
  need(p&&typeof p==='object'&&!Array.isArray(p)&&p.contents==='read'&&p.pull_requests==='read'&&
    Object.entries(p).every(([name,mode])=>['contents','pull_requests','metadata'].includes(name)&&mode==='read'),'TOKEN_PERMISSIONS_MISMATCH');
  need(Array.isArray(v.repositories)&&v.repositories.length===1&&v.repositories[0]?.id===REPOSITORY.id&&
    v.repositories[0]?.full_name===REPOSITORY.full_name,'TOKEN_REPOSITORY_MISMATCH');
  return {token:v.token,expires_at:v.expires_at};
}

// The transport is deliberately injected. No production transport or invoking
// CLI exists in E.1. Only later explicit owner-operated acceptance may wire one.
export async function readOnlyDoctor({approved=false,appId,installationId,privateKey,now=Math.floor(Date.now()/1000),transport}={}){
  need(approved===true,'EXPLICIT_OWNER_APPROVAL_REQUIRED');
  need(typeof transport==='function'&&idOK(installationId),'NO_APPROVED_TRANSPORT');
  const jwt=createAppJwt({appId,privateKey,now});
  const request=async ({method,path,body},credential,status)=>{
    let r;
    try{
      r=await transport({url:API_ORIGIN+path,method,headers:{Accept:'application/vnd.github+json','X-GitHub-Api-Version':API_VERSION,
        Authorization:'Bearer '+credential,...(body?{'Content-Type':'application/json'}:{})},...(body?{body}:{}),redirect:'error'});
    }catch{throw new AppBoundaryError('APP_TRANSPORT_FAILED');}
    need(r?.status===status,'APP_HTTP_UNEXPECTED');
    return r.body;
  };
  const candidate=await request(tokenRequest(installationId),jwt,201);
  // Even an over-scoped token is revoked, without ever using it for repository reads.
  need(tokenOK(candidate?.token),'INVALID_TOKEN_RESPONSE');
  const path='/repos/'+REPOSITORY.full_name;
  let result,error;
  try{
    const token=validateReadToken(candidate,now);
    const repo=await request({method:'GET',path},token.token,200);
    need(repo?.id===REPOSITORY.id&&repo?.full_name===REPOSITORY.full_name&&repo?.default_branch===REPOSITORY.base&&repo?.private===false,'REPOSITORY_MISMATCH');
    const ref=await request({method:'GET',path:path+'/git/ref/heads/main'},token.token,200);
    need(ref?.ref==='refs/heads/main'&&ref?.object?.type==='commit'&&typeof ref.object.sha==='string'&&/^[a-f0-9]{40}$/.test(ref.object.sha),'MAIN_REF_MISMATCH');
    result={schema_version:1,repository:REPOSITORY.full_name,repository_id:REPOSITORY.id,base_branch:REPOSITORY.base,base_commit:ref.object.sha,
      repository_permissions:{...readPermissions},repo_write:false,publication:false};
  }catch(e){error=e instanceof AppBoundaryError?e:new AppBoundaryError('APP_RESPONSE_INVALID');}
  // DELETE here is solely revocation of the newly minted ephemeral token, not a
  // repository mutation. Never retry or reuse it after an uncertain outcome.
  try{await request({method:'DELETE',path:'/installation/token'},candidate.token,204);}
  catch{throw new AppBoundaryError('TOKEN_REVOCATION_UNVERIFIED');}
  if(error)throw error;
  return {...result,token_revoked:true};
}
