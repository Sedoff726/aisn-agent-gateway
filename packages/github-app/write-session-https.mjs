// Pinned WSL curl transport; secrets passed only on process stdin.
import {spawnSync} from 'node:child_process';
import {API_ORIGIN,API_VERSION,REPOSITORY,AppBoundaryError} from './auth.mjs';
import {writeTokenRequest} from './write-session.mjs';
const GW='https://aisn-contribution-gateway.infactosnews.workers.dev/v1/operator/publication-dispatch';
const root=API_ORIGIN+'/repos/'+REPOSITORY.full_name;
const need=(ok,code='SESSION_HTTPS_BOUNDARY')=>{if(!ok)throw new AppBoundaryError(code);};
const exact=(v,k)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x));
const tokenOK=v=>typeof v==='string'&&/^ghs_[A-Za-z0-9_.-]{16,8192}$/.test(v);
const jwtOK=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,2048}\.[A-Za-z0-9_-]{1,2048}\.[A-Za-z0-9_-]{1,2048}$/.test(v);
const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function curl({url,method,headers,body,seconds},run){
  const lines=['url = '+JSON.stringify(url),'request = '+JSON.stringify(method),...Object.entries(headers).map(([k,v])=>'header = '+JSON.stringify(k+': '+v)),
    'header = "User-Agent: AISN-Contribution-Operator/1"'];
  if(body!==undefined)lines.push('data-binary = '+JSON.stringify(JSON.stringify(body)));
  let r;try{
    r=run('curl',['-q','--config','-','--proto','=https','--silent','--show-error','--connect-timeout','10','--max-time',String(seconds),
      '--max-filesize','262144','--write-out','\n%{http_code}\n%{content_type}'],{input:lines.join('\n')+'\n',encoding:'utf8',timeout:(seconds+5)*1000,maxBuffer:280000,windowsHide:true});
  }catch{throw new AppBoundaryError('SESSION_HTTPS_FAILED');}
  need(!r.error&&r.status===0&&typeof r.stdout==='string','SESSION_HTTPS_FAILED');
  const m=/\n(\d{3})\n([^\r\n]*)$/.exec(r.stdout);
  need(m,'SESSION_HTTP_INVALID');
  const status=Number(m[1]),raw=r.stdout.slice(0,m.index);
  need(Buffer.byteLength(raw)<=262144,'SESSION_RESPONSE_LIMIT');
  if(status<200||status>=300)return {status};
  if(status===204){need(raw.length===0,'SESSION_RESPONSE_INVALID');return {status};}
  need(/^application\/(?:json|vnd\.github\+json)(?:;[^\r\n]*)?$/i.test(m[2]),'SESSION_RESPONSE_NOT_JSON');
  let parsed;try{parsed=JSON.parse(raw);}catch{throw new AppBoundaryError('SESSION_JSON_INVALID');}
  return {status,body:parsed};
}

export function createWriteSessionHttps({approved=false,installationId,operation,run=spawnSync,report=()=>{}}={}){
  need(approved===true&&['doctor','publish'].includes(operation),'EXPLICIT_OWNER_APPROVAL_REQUIRED');
  const mintBody=writeTokenRequest(installationId);
  const order=operation==='publish'?['mint','repository','main','publish','revoke']:['mint','repository','main','revoke'];
  let phase=0,minted=null,revoked=false;
  return async req=>{
    need(req&&typeof req==='object'&&!revoked&&(req.op===order[phase]||req.op==='revoke'&&phase>0),'SESSION_OPERATION_ORDER');
    const op=req.op,isMint=op==='mint',isPublish=op==='publish',isRevoke=op==='revoke';
    need(exact(req,isMint?['op','credential','body']:isPublish?['op','credential','body','operatorKey']:['op','credential']));
    if(isMint)need(jwtOK(req.credential)&&JSON.stringify(req.body)===JSON.stringify(mintBody));
    else need(tokenOK(req.credential)&&req.credential===minted);
    if(isPublish)need(operation==='publish'&&digest(req.operatorKey)&&exact(req.body,['schema_version','plan_id','review'])&&req.body.schema_version===1&&Buffer.byteLength(JSON.stringify(req.body))<=16384);
    const headers={Accept:'application/vnd.github+json','X-GitHub-Api-Version':API_VERSION,Authorization:'Bearer '+req.credential};
    let url,method='GET',body,seconds=20;
    if(isMint){url=API_ORIGIN+'/app/installations/'+installationId+'/access_tokens';method='POST';headers['Content-Type']='application/json';body=mintBody;}
    else if(op==='repository')url=root;
    else if(op==='main')url=root+'/git/ref/heads/main';
    else if(isRevoke){url=API_ORIGIN+'/installation/token';method='DELETE';revoked=true;}
    else{url=GW+'/publish';method='POST';seconds=145;body=req.body;
      delete headers['X-GitHub-Api-Version'];headers.Accept='application/json';headers.Authorization='Bearer '+req.operatorKey;
      headers['Content-Type']='application/json';headers['AISN-Publication-Approval']='publish-one-reviewed-draft';headers['AISN-GitHub-Installation-Token']=req.credential;}
    phase++;
    const r=curl({url,method,headers,body,seconds},run);
    if(isMint&&r.status===201&&tokenOK(r.body?.token))minted=r.body.token;
    // Never let a reporting failure prevent revocation of a token that was returned.
    try{report(op,r.status);}catch{}
    if(isRevoke)minted=null;
    return r;
  };
}
export function readDispatchJournal({approved=false,operatorKey,baseCommit,patchSha,run=spawnSync}={}){
  need(approved===true&&digest(operatorKey)&&typeof baseCommit==='string'&&/^[a-f0-9]{40}$/.test(baseCommit)&&digest(patchSha),'STATUS_INPUT_INVALID');
  const r=curl({url:GW+'/status',method:'POST',seconds:20,headers:{Accept:'application/json',Authorization:'Bearer '+operatorKey,'Content-Type':'application/json'},
    body:{schema_version:1,base_commit:baseCommit,patch_sha256:patchSha}},run);
  need(r.status===200&&exact(r.body,['schema_version','status','result'])&&r.body.schema_version===1&&r.body.status==='ok','STATUS_UNVERIFIED');
  const x=r.body.result;
  need(exact(x,['schema_version','base_commit','patch_sha256','state','attempt_id','branch','started_at','stage','commit_sha','pr_number'])&&x.schema_version===1&&x.base_commit===baseCommit&&x.patch_sha256===patchSha&&
    ['not_started','started_unknown','uncertain','draft_verified'].includes(x.state),'STATUS_UNVERIFIED');
  if(x.state==='not_started')need(['attempt_id','branch','started_at','stage','commit_sha','pr_number'].every(k=>x[k]===null),'STATUS_UNVERIFIED');
  else{
    need(typeof x.attempt_id==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[0-9a-f]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x.attempt_id)&&x.branch==='aisn-contribution/'+x.attempt_id&&
      typeof x.started_at==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(x.started_at)&&Number.isFinite(Date.parse(x.started_at)),'STATUS_UNVERIFIED');
    if(x.state==='draft_verified')need(x.stage===null&&typeof x.commit_sha==='string'&&/^[a-f0-9]{40}$/.test(x.commit_sha)&&Number.isSafeInteger(x.pr_number)&&x.pr_number>0,'STATUS_UNVERIFIED');
    else need(x.commit_sha===null&&x.pr_number===null&&(x.state==='started_unknown'?x.stage===null:['preflight','blob','tree','commit','branch','draft'].includes(x.stage)),'STATUS_UNVERIFIED');
  }
  return x;
}
