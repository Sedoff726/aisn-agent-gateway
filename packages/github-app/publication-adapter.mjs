// Offline protocol adapter. Only injected transport and dispatch gate; never fetch or mint credentials.
import {normalizeSubmission,size} from '../contribution/contract.mjs';
import {CONSENT_SCOPE,CONSENT_REPOSITORY} from '../contribution/publication-consent.mjs';
import {parseExactPatch,transformFile,sha256,blobSha,sha1,need,PublicationError,MAX_FILE,MAX_TOTAL} from './exact-patch.mjs';

const repoId=1477153234,baseBranch='main',root='/repos/'+CONSENT_REPOSITORY;
export const DRAFT_PREFIX='aisn-contribution/';
const sha=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[a-f0-9]{12}$/.test(v);
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const enc=new TextEncoder();
function base64(s){
  const b=enc.encode(s);let raw='';for(const x of b)raw+=String.fromCharCode(x);return btoa(raw);
}
function decodeBlob(v,want){
  need(v?.sha===want&&v.encoding==='base64'&&Number.isInteger(v.size)&&v.size>=0&&v.size<=MAX_FILE&&typeof v.content==='string'&&v.content.length<=MAX_FILE*2,'BASE_BLOB_INVALID');
  try{
    const clean=v.content.replace(/\n/g,'');
    need(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(clean),'BASE_BLOB_INVALID');
    const bytes=Uint8Array.from(atob(clean),c=>c.charCodeAt(0));
    need(bytes.length===v.size,'BASE_BLOB_INVALID');
    const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
    need(base64(text)===clean,'BASE_BLOB_INVALID');
    return text;
  }catch{throw new PublicationError('BASE_BLOB_INVALID');}
}
function treeMap(v,want){
  need(v?.sha===want&&v.truncated===false&&Array.isArray(v.tree)&&v.tree.length<=10000,'TREE_INVALID');
  const map=new Map();
  for(const e of v.tree){
    need(typeof e?.path==='string'&&e.path.length>0&&e.path.length<=1024&&!e.path.includes('\0')&&!map.has(e.path)&&sha1(e.sha)&&
      (e.mode==='040000'&&e.type==='tree'||['100644','100755','120000'].includes(e.mode)&&e.type==='blob'||e.mode==='160000'&&e.type==='commit'),'TREE_INVALID');
    map.set(e.path,{mode:e.mode,type:e.type,sha:e.sha});
  }
  return map;
}
const leaves=m=>new Map([...m].filter(([,e])=>e.type!=='tree'));
const sameTree=(a,b)=>a.size===b.size&&[...a].every(([p,e])=>{const v=b.get(p);return v?.mode===e.mode&&v.type===e.type&&v.sha===e.sha;});
function baseEntry(tree,file){
  const parts=file.path.split('/');
  for(let i=1;i<=parts.length;i++){
    const p=parts.slice(0,i).join('/'),matches=[...tree.keys()].filter(k=>k.toLowerCase()===p.toLowerCase());
    need(matches.length<=1&&(!matches.length||matches[0]===p),'BASE_PATH_CONFLICT');
    const e=tree.get(p);
    if(e)need(i===parts.length?e.mode==='100644'&&e.type==='blob':e.mode==='040000'&&e.type==='tree','BASE_PATH_UNSAFE');
    if(i===parts.length)return e??null;
  }
}
async function reviewed(input,report){
  let s;try{s=normalizeSubmission(input);}catch{throw new PublicationError('SUBMISSION_INVALID');}
  need(s.kind==='code_patch'&&uuid(report?.receipt_id)&&Number.isSafeInteger(report.consent_revision)&&report.consent_revision>0&&
    typeof report.consent_updated_at==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(report.consent_updated_at)&&Number.isFinite(Date.parse(report.consent_updated_at)),'OWNER_REVIEW_INVALID');
  const files=parseExactPatch(s.patch.diff);
  const r={schema_version:1,receipt_id:report.receipt_id,repository:CONSENT_REPOSITORY,repository_id:repoId,base_commit:s.patch.base_commit,
    submission_sha256:await sha256(JSON.stringify(s)),patch_sha256:await sha256(s.patch.diff),consent_revision:report.consent_revision,
    consent_updated_at:report.consent_updated_at,scope:CONSENT_SCOPE,license:'Apache-2.0',paths:files.map(f=>f.path),local_apply_check:true,
    local_head:s.patch.base_commit,checks:'syntax_path_base_applicability_only',publication_authorized:false,repo_write:false};
  const expected={...r,review_sha256:await sha256(JSON.stringify(r)),owner_attestation:'exact_patch_reviewed_for_future_gate',fresh_consent_required:true,live_main_check_required:true};
  need(exact(report,Object.keys(expected))&&Object.keys(expected).every(k=>JSON.stringify(report[k])===JSON.stringify(expected[k])),'OWNER_REVIEW_MISMATCH');
  return {s,files,r,reviewSha:expected.review_sha256};
}
// This exported function is a protocol component, not a live CLI or HTTP handler.
// Calling it requires owner approval and an injected validated, repo-scoped transport.
export async function publishDraft({approved=false,submission,review,planId,gate,transport}={}){
  need(approved===true&&uuid(planId)&&typeof gate?.claim==='function'&&typeof gate?.finish==='function'&&typeof transport==='function','EXPLICIT_OWNER_APPROVAL_REQUIRED');
  const {s,files,r,reviewSha}=await reviewed(submission,review);
  let calls=0,attempt=null,stage='preflight';
  const req=async(method,path,status,body)=>{
    need(++calls<=100,'GITHUB_CALL_LIMIT');
    let response;try{response=await transport({method,path:root+path,redirect:'error',...(body===undefined?{}:{body})});}
    catch{throw new PublicationError('GITHUB_TRANSPORT_FAILED');}
    need(response?.status===status,'GITHUB_HTTP_UNEXPECTED');return response.body;
  };
  const main=async()=>{
    const ref=await req('GET','/git/ref/heads/main',200);
    need(ref?.ref==='refs/heads/main'&&ref.object?.type==='commit'&&ref.object.sha===r.base_commit,'LIVE_MAIN_CHANGED');
  };
  try{
    const info=await req('GET','',200);
    need(info?.id===repoId&&info.full_name===CONSENT_REPOSITORY&&info.default_branch===baseBranch&&info.private===false,'REPOSITORY_MISMATCH');
    await main();
    const base=await req('GET','/git/commits/'+r.base_commit,200);
    need(base?.sha===r.base_commit&&sha1(base.tree?.sha),'BASE_COMMIT_INVALID');
    const oldTree=treeMap(await req('GET','/git/trees/'+base.tree.sha+'?recursive=1',200),base.tree.sha);
    const changes=[];let total=0;
    for(const f of files){
      const e=baseEntry(oldTree,f);
      let old=null;
      if(e){old=decodeBlob(await req('GET','/git/blobs/'+e.sha,200),e.sha);need(await blobSha(old)===e.sha,'BASE_BLOB_HASH_MISMATCH');}
      const change=await transformFile(f,old);
      total+=size(old??'')+size(change.text??'');need(total<=MAX_TOTAL,'PATCH_TOTAL_LIMIT');
      changes.push(change);
    }
    await main();
    // No await between atomic claim and the start of the first outbound write.
    const claim=gate.claim({schema_version:1,receipt_id:r.receipt_id,submission_sha256:r.submission_sha256,patch_sha256:r.patch_sha256,
      base_commit:r.base_commit,consent_revision:r.consent_revision,review_sha256:reviewSha,plan_id:planId,live_main:r.base_commit});
    need(uuid(claim?.attempt_id),'CLAIM_INVALID');attempt=claim.attempt_id;
    need(claim.repository===CONSENT_REPOSITORY&&claim.base_commit===r.base_commit&&claim.patch_sha256===r.patch_sha256&&claim.diff===s.patch.diff&&claim.publication==='not_verified','CLAIM_MISMATCH');
    const expected=leaves(oldTree);
    for(const c of changes){
      if(c.sha!==null){
        stage='blob';const b=await req('POST','/git/blobs',201,{content:base64(c.text),encoding:'base64'});
        need(b?.sha===c.sha,'CREATED_BLOB_MISMATCH');expected.set(c.path,{mode:c.mode,type:c.type,sha:c.sha});
      }else expected.delete(c.path);
    }
    stage='tree';const tree=await req('POST','/git/trees',201,{base_tree:base.tree.sha,tree:changes.map(({path,mode,type,sha})=>({path,mode,type,sha}))});
    need(sha1(tree?.sha)&&tree.sha!==base.tree.sha,'CREATED_TREE_INVALID');
    const actual=leaves(treeMap(await req('GET','/git/trees/'+tree.sha+'?recursive=1',200),tree.sha));
    need(sameTree(expected,actual),'CREATED_TREE_MISMATCH');
    stage='commit';const commit=await req('POST','/git/commits',201,{message:'AISN reviewed contribution [skip ci]',tree:tree.sha,parents:[r.base_commit]});
    need(sha1(commit?.sha)&&commit.tree?.sha===tree.sha&&Array.isArray(commit.parents)&&commit.parents.length===1&&commit.parents[0]?.sha===r.base_commit,'CREATED_COMMIT_MISMATCH');
    await main();
    const branch=DRAFT_PREFIX+attempt;
    stage='branch';const ref=await req('POST','/git/refs',201,{ref:'refs/heads/'+branch,sha:commit.sha});
    need(ref?.ref==='refs/heads/'+branch&&ref.object?.sha===commit.sha&&ref.object.type==='commit','CREATED_REF_MISMATCH');
    await main();
    stage='draft';const pr=await req('POST','/pulls',201,{title:'AISN reviewed contribution',body:'Exact patch submitted for manual maintainer review. No automatic merge or deployment.',head:branch,base:baseBranch,draft:true,maintainer_can_modify:false});
    const draftOK=p=>p?.draft===true&&p.state==='open'&&p.head?.ref===branch&&p.head.sha===commit.sha&&p.head.repo?.id===repoId&&
      p.base?.ref===baseBranch&&p.base.sha===r.base_commit&&p.base.repo?.id===repoId;
    need(Number.isSafeInteger(pr?.number)&&pr.number>0&&draftOK(pr),'DRAFT_RESPONSE_MISMATCH');
    const verified=await req('GET','/pulls/'+pr.number,200);
    need(verified?.number===pr.number&&verified.merged===false&&draftOK(verified),'DRAFT_VERIFICATION_MISMATCH');
    const result={status:'draft_verified',attempt_id:attempt,branch,commit_sha:commit.sha,pr_number:pr.number,base_commit:r.base_commit,publication_verified:true,merged:false};
    gate.finish(attempt,{status:'draft_verified',commit_sha:commit.sha,pr_number:pr.number});
    return result;
  }catch(e){
    if(attempt){
      try{gate.finish(attempt,{status:'uncertain',stage});}catch{/* never retry a claimed write even if journal update failed */}
      throw new PublicationError('DISPATCH_OUTCOME_UNCERTAIN');
    }
    throw e instanceof PublicationError?e:new PublicationError('DISPATCH_NOT_STARTED');
  }
}
