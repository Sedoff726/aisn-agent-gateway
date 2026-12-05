// Owner-only ephemeral installation token lifecycle. No credentials returned or stored.
import {createHash} from 'node:crypto';
import {createAppJwt,REPOSITORY,AppBoundaryError} from './auth.mjs';
const need=(ok,code)=>{if(!ok)throw new AppBoundaryError(code);};
const tokenOK=v=>typeof v==='string'&&/^ghs_[A-Za-z0-9_.-]{16,8192}$/.test(v);
const idOK=v=>typeof v==='string'&&/^[1-9][0-9]{0,15}$/.test(v);
const sha=v=>typeof v==='string'&&/^[a-f0-9]{40}$/.test(v);
const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[0-9a-f]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const exact=(v,k)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x));
export const WRITE_PERMISSIONS=Object.freeze({contents:'write',pull_requests:'write'});
export function writeTokenRequest(installationId){
  need(idOK(installationId),'INVALID_INSTALLATION_ID');
  return {repository_ids:[REPOSITORY.id],permissions:{...WRITE_PERMISSIONS}};
}
export function validateWriteToken(v,now=Math.floor(Date.now()/1000)){
  need(tokenOK(v?.token),'INVALID_TOKEN_RESPONSE');
  const expires=typeof v.expires_at==='string'?Date.parse(v.expires_at)/1000:NaN;
  need(Number.isFinite(expires)&&expires>=now+180&&expires<=now+3630,'TOKEN_EXPIRY_INVALID');
  const p=v.permissions;
  need(p&&typeof p==='object'&&!Array.isArray(p)&&p.contents==='write'&&p.pull_requests==='write'&&
    Object.entries(p).every(([k,x])=>k==='metadata'?x==='read':['contents','pull_requests'].includes(k)&&x==='write'),'TOKEN_PERMISSIONS_MISMATCH');
  need(Array.isArray(v.repositories)&&v.repositories.length===1&&v.repositories[0]?.id===REPOSITORY.id&&v.repositories[0]?.full_name===REPOSITORY.full_name,'TOKEN_REPOSITORY_MISMATCH');
  need(v.token.length<=4096,'TOKEN_FORMAT_UNSUPPORTED');
  return {token:v.token,expires_at:v.expires_at};
}

const reportFields=['schema_version','receipt_id','repository','repository_id','base_commit','submission_sha256','patch_sha256','consent_revision','consent_updated_at','scope','license','paths','local_apply_check','local_head','checks','publication_authorized','repo_write'];
export function validateOwnerReport(review,expectedReviewSha){
  need(exact(review,[...reportFields,'review_sha256','owner_attestation','fresh_consent_required','live_main_check_required'])&&
    review.schema_version===1&&uuid(review.receipt_id)&&review.repository===REPOSITORY.full_name&&review.repository_id===REPOSITORY.id&&
    sha(review.base_commit)&&review.local_head===review.base_commit&&digest(review.submission_sha256)&&digest(review.patch_sha256)&&Number.isSafeInteger(review.consent_revision)&&review.consent_revision>0&&
    typeof review.consent_updated_at==='string'&&Number.isFinite(Date.parse(review.consent_updated_at))&&review.scope==='public_github_draft_pr_exact_patch'&&review.license==='Apache-2.0'&&
    Array.isArray(review.paths)&&review.paths.length>=1&&review.paths.length<=12&&review.paths.every(p=>typeof p==='string'&&p.length<=240&&/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(p))&&
    review.local_apply_check===true&&review.checks==='syntax_path_base_applicability_only'&&review.publication_authorized===false&&review.repo_write===false&&review.owner_attestation==='exact_patch_reviewed_for_future_gate'&&review.fresh_consent_required===true&&review.live_main_check_required===true&&
    digest(expectedReviewSha)&&review.review_sha256===expectedReviewSha,'OWNER_REVIEW_INVALID');
  const canonical=Object.fromEntries(reportFields.map(k=>[k,review[k]]));
  need(createHash('sha256').update(JSON.stringify(canonical)).digest('hex')===expectedReviewSha,'OWNER_REVIEW_MISMATCH');
  return review;
}

const validateDraft=(v,base)=>{
  need(exact(v,['schema_version','status','result'])&&v.schema_version===1&&v.status==='ok','PUBLICATION_RESPONSE_UNVERIFIED');
  const r=v.result;
  need(exact(r,['status','attempt_id','branch','commit_sha','pr_number','base_commit','publication_verified','merged'])&&r.status==='draft_verified'&&uuid(r.attempt_id)&&
    r.branch==='aisn-contribution/'+r.attempt_id&&sha(r.commit_sha)&&Number.isSafeInteger(r.pr_number)&&r.pr_number>0&&r.base_commit===base&&r.publication_verified===true&&r.merged===false,'PUBLICATION_RESPONSE_UNVERIFIED');
  return r;
};
// No transport can be invoked without an explicit owner operation.
export async function writeSession({operation,approved=false,appId,installationId,privateKey,review,expectedReviewSha,planId,operatorKey,now=Math.floor(Date.now()/1000),transport}={}){
  need(approved===true&&['doctor','publish'].includes(operation)&&idOK(appId)&&idOK(installationId)&&typeof transport==='function','EXPLICIT_OWNER_APPROVAL_REQUIRED');
  if(operation==='publish'){
    validateOwnerReport(review,expectedReviewSha);
    need(uuid(planId)&&digest(operatorKey),'INVALID_PUBLICATION_INPUT');
  }
  const jwt=createAppJwt({appId,privateKey,now}),mintBody=writeTokenRequest(installationId);
  const call=async(op,credential,body,expected)=>{
    let r;try{r=await transport({op,credential,...(body===undefined?{}:{body}),...(op==='publish'?{operatorKey}:{})});}
    catch{throw new AppBoundaryError(op==='mint'?'TOKEN_MINT_UNVERIFIED':op==='publish'?'PUBLICATION_OUTCOME_UNVERIFIED':'SESSION_TRANSPORT_FAILED');}
    need(r?.status===expected,op==='mint'?'TOKEN_MINT_UNVERIFIED':op==='publish'?'PUBLICATION_OUTCOME_UNVERIFIED':'SESSION_HTTP_UNEXPECTED');
    return r.body;
  };
  const candidate=await call('mint',jwt,mintBody,201);
  // If a recognizable token was minted, even mismatched or oversized permissions
  // must trigger revocation before returning. Unknown mint outcome is not retried.
  need(tokenOK(candidate?.token),'TOKEN_MINT_UNVERIFIED');
  let result,error;
  try{
    const {token}=validateWriteToken(candidate,now);
    const repo=await call('repository',token,undefined,200);
    need(repo?.id===REPOSITORY.id&&repo.full_name===REPOSITORY.full_name&&repo.default_branch===REPOSITORY.base&&repo.private===false,'REPOSITORY_MISMATCH');
    const ref=await call('main',token,undefined,200);
    need(ref?.ref==='refs/heads/main'&&ref.object?.type==='commit'&&sha(ref.object.sha),'MAIN_REF_MISMATCH');
    if(operation==='doctor')result={schema_version:1,repository:REPOSITORY.full_name,repository_id:REPOSITORY.id,base_commit:ref.object.sha,permissions:{...WRITE_PERMISSIONS},repo_write:false,publication:false};
    else{
      need(ref.object.sha===review.base_commit,'LIVE_MAIN_CHANGED');
      const publication=validateDraft(await call('publish',token,{schema_version:1,plan_id:planId,review},200),review.base_commit);
      result={schema_version:1,repository:REPOSITORY.full_name,...publication};
    }
  }catch(e){error=e instanceof AppBoundaryError?e:new AppBoundaryError('SESSION_FAILED');}
  try{await call('revoke',candidate.token,undefined,204);}
  catch{throw new AppBoundaryError('TOKEN_REVOCATION_UNVERIFIED');}
  if(error)throw error;
  return {...result,token_revoked:true};
}
