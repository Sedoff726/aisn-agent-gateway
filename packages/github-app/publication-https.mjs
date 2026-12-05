// Single-invocation, repository-pinned HTTPS transport. No token minting or storage.
import {CONSENT_REPOSITORY} from '../contribution/publication-consent.mjs';
import {parseExactPatch,sha1,need,PublicationError} from './exact-patch.mjs';
const ORIGIN='https://api.github.com',ROOT='/repos/'+CONSENT_REPOSITORY,VERSION='2026-03-10';
const MAX_RESPONSE=1048576,MAX_CALLS=40,MAX_TIME=120000,MAX_REQUEST=350000;
const exact=(v,ks)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===ks.length&&ks.every(k=>Object.hasOwn(v,k));
const branch=v=>typeof v==='string'&&/^aisn-contribution\/[a-f0-9]{8}-[a-f0-9]{4}-4[0-9a-f]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
export const installationTokenOK=v=>typeof v==='string'&&/^ghs_[A-Za-z0-9_.-]{16,4096}$/.test(v);
const bytes=s=>new TextEncoder().encode(s).length;

function validateRoute(r,paths,base){
  need(r&&typeof r.path==='string'&&r.path.startsWith(ROOT)&&r.redirect==='error','GITHUB_ROUTE_FORBIDDEN');
  const p=r.path.slice(ROOT.length),b=r.body;
  if(r.method==='GET'){
    need(exact(r,['method','path','redirect'])&&(p===''||p==='/git/ref/heads/main'||
      p==='/git/commits/'+base||/^\/git\/trees\/[a-f0-9]{40}\?recursive=1$/.test(p)||
      /^\/git\/blobs\/[a-f0-9]{40}$/.test(p)||/^\/pulls\/[1-9][0-9]{0,14}$/.test(p)),'GITHUB_ROUTE_FORBIDDEN');
    return;
  }
  need(r.method==='POST'&&exact(r,['method','path','redirect','body']),'GITHUB_ROUTE_FORBIDDEN');
  let valid=false;
  if(p==='/git/blobs')valid=exact(b,['content','encoding'])&&b.encoding==='base64'&&typeof b.content==='string'&&b.content.length<=174764&&/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(b.content);
  if(p==='/git/trees')valid=exact(b,['base_tree','tree'])&&sha1(b.base_tree)&&Array.isArray(b.tree)&&b.tree.length===paths.size&&
    new Set(b.tree.map(x=>x?.path)).size===paths.size&&b.tree.every(x=>exact(x,['path','mode','type','sha'])&&paths.has(x.path)&&x.mode==='100644'&&x.type==='blob'&&(paths.get(x.path)==='delete'?x.sha===null:sha1(x.sha)));
  if(p==='/git/commits')valid=exact(b,['message','tree','parents'])&&b.message==='AISN reviewed contribution [skip ci]'&&sha1(b.tree)&&Array.isArray(b.parents)&&b.parents.length===1&&b.parents[0]===base;
  if(p==='/git/refs')valid=exact(b,['ref','sha'])&&typeof b.ref==='string'&&b.ref.startsWith('refs/heads/')&&branch(b.ref.slice(11))&&sha1(b.sha);
  if(p==='/pulls')valid=exact(b,['title','body','head','base','draft','maintainer_can_modify'])&&b.title==='AISN reviewed contribution'&&b.body==='Exact patch submitted for manual maintainer review. No automatic merge or deployment.'&&branch(b.head)&&b.base==='main'&&b.draft===true&&b.maintainer_can_modify===false;
  need(valid,'GITHUB_ROUTE_FORBIDDEN');
}
async function responseBody(r){
  need(/^application\/(?:json|vnd\.github\+json)(?:;[^\r\n]*)?$/i.test(r.headers.get('content-type')??''),'GITHUB_RESPONSE_NOT_JSON');
  const declared=r.headers.get('content-length');
  need(declared===null||/^\d{1,10}$/.test(declared)&&Number(declared)<=MAX_RESPONSE,'GITHUB_RESPONSE_LIMIT');
  need(r.body,'GITHUB_RESPONSE_INVALID');
  const reader=r.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});let n=0,text='';
  try{
    while(true){const {done,value}=await reader.read();if(done)break;n+=value.byteLength;need(n<=MAX_RESPONSE,'GITHUB_RESPONSE_LIMIT');text+=decoder.decode(value,{stream:true});}
    return JSON.parse(text+decoder.decode());
  }finally{void reader.cancel().catch(()=>{});}
}
export function createPublicationHttps({approved=false,token,baseCommit,diff,fetcher=fetch,clock=Date.now}={}){
  need(approved===true&&installationTokenOK(token)&&sha1(baseCommit)&&typeof fetcher==='function','GITHUB_TRANSPORT_NOT_AUTHORIZED');
  const files=parseExactPatch(diff);need(files.length<=12,'PILOT_FILE_LIMIT');
  const paths=new Map(files.map(f=>[f.path,f.mode])),start=clock();let count=0,failed=false,phase='read',blobs=0;
  return async r=>{
    need(!failed&&++count<=MAX_CALLS&&clock()>=start&&clock()-start<MAX_TIME,'GITHUB_TRANSPORT_LIMIT');
    try{
      validateRoute(r,paths,baseCommit);
      const p=r.path.slice(ROOT.length);
      // Strict order; no repeat mutations even if a caller mishandles an error.
      if(r.method==='POST'){
        if(p==='/git/blobs'){need(phase==='read'||phase==='blob','GITHUB_WRITE_ORDER');phase='blob';need(++blobs<=files.filter(f=>f.mode!=='delete').length,'GITHUB_WRITE_ORDER');}
        if(p==='/git/trees'){need((phase==='read'||phase==='blob')&&blobs===files.filter(f=>f.mode!=='delete').length,'GITHUB_WRITE_ORDER');phase='tree';}
        if(p==='/git/commits'){need(phase==='tree','GITHUB_WRITE_ORDER');phase='commit';}
        if(p==='/git/refs'){need(phase==='commit','GITHUB_WRITE_ORDER');phase='ref';}
        if(p==='/pulls'){need(phase==='ref','GITHUB_WRITE_ORDER');phase='draft';}
      }
      const body=r.method==='POST'?JSON.stringify(r.body):undefined;
      need(body===undefined||bytes(body)<=MAX_REQUEST,'GITHUB_REQUEST_LIMIT');
      const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),Math.min(10000,Math.max(1,MAX_TIME-(clock()-start))));
      try{
        const response=await fetcher(ORIGIN+r.path,{method:r.method,redirect:'error',signal:controller.signal,headers:{
          'Accept':'application/vnd.github+json','Authorization':'Bearer '+token,'X-GitHub-Api-Version':VERSION,'User-Agent':'AISN-Contribution-Bridge/1',
          ...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body})});
        need(response&&!response.redirected&&(!response.url||response.url===ORIGIN+r.path),'GITHUB_REDIRECT_FORBIDDEN');
        const expected=r.method==='GET'?200:201;
        if(response.status!==expected){failed=true;void response.body?.cancel().catch(()=>{});return {status:response.status};}
        const value=await responseBody(response);
        // Never return any upstream response containing the ephemeral credential.
        need(!JSON.stringify(value).includes(token),'GITHUB_CREDENTIAL_ECHO');
        return {status:response.status,body:value};
      }finally{clearTimeout(timeout);}
    }catch(e){failed=true;throw e instanceof PublicationError?e:new PublicationError('GITHUB_HTTPS_FAILED');}
  };
}
