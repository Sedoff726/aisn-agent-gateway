// E2: owner-only, bounded HTTPS transport. Never use for arbitrary URLs.
import {spawnSync} from 'node:child_process';
import {API_ORIGIN,API_VERSION,REPOSITORY,AppBoundaryError,tokenRequest} from './auth.mjs';
const need=(ok,code='GITHUB_HTTPS_BOUNDARY')=>{if(!ok)throw new AppBoundaryError(code);};
const exact=(v,k)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x));
const jwtOK=s=>/^Bearer [A-Za-z0-9_-]{1,2048}\.[A-Za-z0-9_-]{1,2048}\.[A-Za-z0-9_-]{1,2048}$/.test(s);
const tokenOK=s=>/^Bearer ghs_[A-Za-z0-9_.-]{16,8192}$/.test(s);
const base=API_ORIGIN+'/repos/'+REPOSITORY.full_name;
export function createGitHubHttps({installationId,approved=false,run=spawnSync,report=()=>{}}={}){
  need(approved===true,'EXPLICIT_OWNER_APPROVAL_REQUIRED');
  const mint=tokenRequest(installationId);
  const routes=[
   {method:'POST',url:API_ORIGIN+mint.path,label:'mint scoped read token'},
   {method:'GET',url:base,label:'read repository identity'},
   {method:'GET',url:base+'/git/ref/heads/main',label:'read main reference'},
   {method:'DELETE',url:API_ORIGIN+'/installation/token',label:'revoke temporary token'}
  ];
  let phase=0;
  return async req=>{
    need(req&&typeof req==='object'&&req.redirect==='error');
    const i=routes.findIndex(r=>r.method===req.method&&r.url===req.url);
    // One mint, at most two reads and one revocation. Revocation may be early on failure.
    need(i>=0&&(i===phase||(i===3&&phase>0&&phase<3)));
    const h=req.headers;
    need(exact(h,i===0?['Accept','X-GitHub-Api-Version','Authorization','Content-Type']:['Accept','X-GitHub-Api-Version','Authorization']));
    need(h.Accept==='application/vnd.github+json'&&h['X-GitHub-Api-Version']===API_VERSION&&typeof h.Authorization==='string');
    if(i===0){
      need(jwtOK(h.Authorization)&&h['Content-Type']==='application/json'&&exact(req.body,['repository_ids','permissions']));
      need(Array.isArray(req.body.repository_ids)&&req.body.repository_ids.length===1&&req.body.repository_ids[0]===REPOSITORY.id);
      need(exact(req.body.permissions,['contents','pull_requests'])&&req.body.permissions.contents==='read'&&req.body.permissions.pull_requests==='read');
    }else need(tokenOK(h.Authorization)&&!Object.hasOwn(req,'body'));
    // Pin the actual verified route and request body, never untrusted input beyond credential.
    const lines=['url = '+JSON.stringify(routes[i].url),'request = '+JSON.stringify(routes[i].method),
      ...Object.entries(h).map(([k,v])=>'header = '+JSON.stringify(k+': '+v)),
      'header = "User-Agent: AISN-GitHub-App-Owner-Doctor/1"'];
    if(i===0)lines.push('data-binary = '+JSON.stringify(JSON.stringify(mint.body)));
    phase=i+1;
    let response;
    try{
      response=run('curl',['-q','--config','-','--proto','=https','--silent','--show-error','--connect-timeout','10','--max-time','20','--max-filesize','262144','--write-out','\n%{http_code}\n%{content_type}'],{input:lines.join('\n')+'\n',encoding:'utf8',timeout:25000,maxBuffer:280000,windowsHide:true});
    }catch{throw new AppBoundaryError('GITHUB_HTTPS_FAILED');}
    need(!response.error&&response.status===0&&typeof response.stdout==='string','GITHUB_HTTPS_FAILED');
    const m=/\n(\d{3})\n([^\r\n]*)$/.exec(response.stdout);
    need(m,'GITHUB_HTTP_INVALID');
    const status=Number(m[1]),raw=response.stdout.slice(0,m.index);
    report(routes[i].label,status);
    need(Buffer.byteLength(raw)<=262144,'GITHUB_RESPONSE_LIMIT');
    // Do not print, retain or return arbitrary error bodies.
    if(status<200||status>=300)return {status};
    if(i===3){need(status===204&&raw.length===0,'GITHUB_REVOCATION_INVALID');return {status};}
    need(/^application\/json(?:;[^\r\n]*)?$/i.test(m[2]),'GITHUB_RESPONSE_NOT_JSON');
    let body;try{body=JSON.parse(raw);}catch{throw new AppBoundaryError('GITHUB_JSON_INVALID');}
    return {status,body};
  };
}
