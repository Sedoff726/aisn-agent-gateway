import {DurableObject} from 'cloudflare:workers';
import {ContributionError} from '../contract.mjs';
import {HINT_HEADER,HINT_VERSION} from '../status-hints.mjs';
import {createContributionHandler,body} from '../handler.mjs';
import {contributionMcp} from './mcp.mjs';
import {CloudInbox} from './store.mjs';
import {DispatchGate,DISPATCH_PATH} from './dispatch.mjs';
import {publishDraft} from '../../github-app/publication-adapter.mjs';
import {createPublicationHttps,installationTokenOK} from '../../github-app/publication-https.mjs';
import {PublicationError} from '../../github-app/exact-patch.mjs';
import {CONSENT_PATH,ADMIN_CONSENT_PATH,validateConsentDecision} from '../publication-consent.mjs';
import {target,limits,operatorAuthorized,observatoryAuthorized,error,json,fail,uuidOK} from './policy.mjs';
const adminPath=p=>p.startsWith('/v1/operator/');
const publishPath='/v1/operator/publication-dispatch/publish';
const summaryPath='/v1/operator/observatory-summary';
const exact=(v,keys)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const safeError=e=>e instanceof ContributionError?error(e.code,e.status):error('INTAKE_UNAVAILABLE',503);
export class ContributionQueue extends DurableObject {
  constructor(ctx,env){
    super(ctx,env);this.env=env;this.p=limits(env);this.inbox=new CloudInbox(ctx.storage,this.p);
    this.dispatch=new DispatchGate(this.inbox);
    this.publicActive=0;this.operatorActive=0;
  }
  hintOptions(req){
    return {hints:req.headers.get(HINT_HEADER)===HINT_VERSION,publicationEnabled:[
      'AISN_CONTRIBUTION_PUBLICATION_DISPATCH_ENABLED','AISN_CONTRIBUTION_PUBLICATION_CONSENT_ENABLED',
      'AISN_CONTRIBUTION_OPERATOR_ENABLED','AISN_CONTRIBUTION_GITHUB_PUBLICATION_ENABLED'
    ].every(k=>this.env[k]==='true')};
  }
  async fetch(req){
    try{
      const path=target(req,this.env),isAdmin=adminPath(path);
      if(!isAdmin&&this.env.AISN_CONTRIBUTION_ENABLED!=='true')return error('INTAKE_DISABLED',503);
      const authorized=isAdmin&&(await operatorAuthorized(req,this.env)||(path===summaryPath&&await observatoryAuthorized(req,this.env)));
      // Every forwarded attempt is charged, including malformed payloads, wrong
      // capability, duplicates, concurrency denials and unauthorized operator calls.
      this.inbox.admit(authorized);
      if(path!==publishPath&&req.headers.has('aisn-github-installation-token'))fail('TARGET_FORBIDDEN',403);
      if(isAdmin&&!authorized)return error('OPERATOR_FORBIDDEN',403);
      const counter=authorized?'operatorActive':'publicActive',cap=authorized?2:this.p.concurrent;
      if(this[counter]>=cap)return error('CONCURRENCY_LIMIT',429);
      this[counter]++;
      try{
        if(authorized)return await this.admin(req,path);
        if(path===DISPATCH_PATH)return await this.publicationDispatch(req);
        if(path===CONSENT_PATH)return await this.publicationConsent(req);
        if(path==='/mcp'){
          if(this.env.AISN_CONTRIBUTION_MCP_ENABLED!=='true')return error('MCP_DISABLED',503);
          return await contributionMcp(req,this.inbox,{publicationEnabled:
            this.env.AISN_CONTRIBUTION_PUBLICATION_CONSENT_ENABLED==='true'&&
            this.env.AISN_CONTRIBUTION_MCP_PUBLICATION_CONSENT_ENABLED==='true',hintOptions:this.hintOptions(req)});
        }
        return await createContributionHandler({enabled:true,host:this.env.AISN_CONTRIBUTION_HOST,inbox:this.inbox,statusOptions:this.hintOptions(req)})(req);
      }finally{this[counter]--;}
    }catch(e){return safeError(e);}
  }
  dispatchEnabled(){
    if(this.env.AISN_CONTRIBUTION_PUBLICATION_DISPATCH_ENABLED!=='true'||this.env.AISN_CONTRIBUTION_PUBLICATION_CONSENT_ENABLED!=='true'||
      this.env.AISN_CONTRIBUTION_ENABLED!=='true'||this.env.AISN_CONTRIBUTION_OPERATOR_ENABLED!=='true')fail('PUBLICATION_DISPATCH_DISABLED',503);
  }
  async publicationDispatch(req){
    this.dispatchEnabled();
    if(req.headers.has('authorization')||req.headers.has('cookie'))fail('TARGET_FORBIDDEN',403);
    const token=req.headers.get('aisn-submission-key');
    if(req.method==='GET')return json(await this.dispatch.agent(token,null,null,this.hintOptions(req)));
    if(req.method!=='POST')fail('METHOD_NOT_ALLOWED',405);
    if(!/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers.get('content-type')??'')||
      !/^(?:identity)?$/i.test(req.headers.get('content-encoding')??''))fail('CONTENT_TYPE',415);
    const input=await body(req,2048);
    if(input===null)fail('INVALID_INPUT');
    return json(await this.dispatch.agent(token,input,req.headers.get('aisn-data-consent'),this.hintOptions(req)));
  }
  async publicationConsent(req){
    if(this.env.AISN_CONTRIBUTION_PUBLICATION_CONSENT_ENABLED!=='true')fail('PUBLICATION_CONSENT_DISABLED',503);
    if(req.headers.has('authorization')||req.headers.has('cookie'))fail('TARGET_FORBIDDEN',403);
    const token=req.headers.get('aisn-submission-key');
    if(req.method==='GET')return json(await this.inbox.consent(token,null,null,null,this.hintOptions(req)));
    if(req.method!=='POST')fail('METHOD_NOT_ALLOWED',405);
    if(!/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers.get('content-type')??'')||
       !/^(?:identity)?$/i.test(req.headers.get('content-encoding')??''))fail('CONTENT_TYPE',415);
    const input=validateConsentDecision(await body(req,2048),req.headers.get('aisn-data-consent'));
    return json(await this.inbox.consent(token,input,null,null,this.hintOptions(req)));
  }
  async publish(req,data){
    this.dispatchEnabled();
    if(this.env.AISN_CONTRIBUTION_GITHUB_PUBLICATION_ENABLED!=='true')fail('GITHUB_PUBLICATION_DISABLED',503);
    if(req.headers.get('aisn-publication-approval')!=='publish-one-reviewed-draft')fail('EXPLICIT_OWNER_APPROVAL_REQUIRED',403);
    const token=req.headers.get('aisn-github-installation-token');
    if(!installationTokenOK(token))fail('INSTALLATION_TOKEN_REQUIRED',403);
    if(!exact(data,['schema_version','plan_id','review'])||data.schema_version!==1||!data.review||!uuidOK(data.review.receipt_id)||!uuidOK(data.plan_id)||
      JSON.stringify(data).includes(token))fail('INVALID_INPUT');
    const r=this.dispatch.row(data.review.receipt_id);
    if(!r)fail('STATUS_NOT_FOUND',404);
    const submission=JSON.parse(r.payload);
    if(submission.kind!=='code_patch'||r.classification!=='unverified'||r.state!=='accepted')fail('DISPATCH_CONFLICT',409);
    const p=this.dispatch.plan(r.id),c=this.dispatch.consent(r.id);
    if(!this.dispatch.active(r,p,c)||!p.confirmed||p.attempt_id||p.plan_id!==data.plan_id||p.review_sha256!==data.review.review_sha256)fail('PUBLICATION_NOT_STARTED',409);
    try{
      const transport=createPublicationHttps({approved:true,token,baseCommit:submission.patch.base_commit,diff:submission.patch.diff});
      return await publishDraft({approved:true,submission,review:data.review,planId:data.plan_id,gate:this.dispatch,transport});
    }catch(e){
      // No raw HTTP body, exception details, token or code returned to the caller.
      if(e instanceof PublicationError&&e.message==='DISPATCH_OUTCOME_UNCERTAIN')fail('DISPATCH_OUTCOME_UNCERTAIN',409);
      fail('PUBLICATION_NOT_STARTED',409);
    }
  }
  async admin(req,path){
    if(req.method!=='POST')fail('METHOD_NOT_ALLOWED',405);
    if(!/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers.get('content-type')??'')||
       !/^(?:identity)?$/i.test(req.headers.get('content-encoding')??''))fail('CONTENT_TYPE',415);
    const data=await body(req);
    let result;
    switch(path){
      case '/v1/operator/publication-dispatch/status':
        result=this.dispatch.journal(data);break;
      case publishPath:
        result=await this.publish(req,data);break;
      case '/v1/operator/publication-dispatch/prepare':
        this.dispatchEnabled();result=await this.dispatch.prepare(data);break;
      case ADMIN_CONSENT_PATH:
        if(this.env.AISN_CONTRIBUTION_PUBLICATION_CONSENT_ENABLED!=='true')fail('PUBLICATION_CONSENT_DISABLED',503);
        if(!exact(data,['receipt_id','submission_sha256']))fail('INVALID_INPUT');
        result=await this.inbox.consent(null,null,data.receipt_id,data.submission_sha256);break;
      case summaryPath:
        if(this.env.AISN_CONTRIBUTION_OBSERVATORY_ENABLED!=='true')fail('OBSERVATORY_DISABLED',503);
        if(!exact(data,['schema_version'])||data.schema_version!==1)fail('INVALID_INPUT');
        result=this.inbox.summary();break;
      case '/v1/operator/export':
        if(!exact(data,['after','limit']))fail('INVALID_INPUT');
        result=this.inbox.export(data.after,data.limit);break;
      case '/v1/operator/review':
        if(!exact(data,['receipt_id','expected','next']))fail('INVALID_INPUT');
        result=this.inbox.review(data.receipt_id,data.expected,data.next);break;
      case '/v1/operator/classify-controlled':
        if(!exact(data,['receipt_id']))fail('INVALID_INPUT');
        result=this.inbox.classify(data.receipt_id);break;
      case '/v1/operator/delete':
        if(!exact(data,['receipt_id','sha256','confirm'])||data.confirm!=='delete_record')fail('INVALID_INPUT');
        result=this.inbox.delete(data.receipt_id,data.sha256);break;
      case '/v1/operator/purge-expired':
        if(!exact(data,['confirm']))fail('INVALID_INPUT');
        result=this.inbox.purge(data.confirm);break;
      default:fail('NOT_FOUND',404);
    }
    return json({schema_version:1,status:'ok',result});
  }
}
export default {
  async fetch(req,env){
    try{
      const path=target(req,env),admin=adminPath(path);
      if(!admin&&env.AISN_CONTRIBUTION_ENABLED!=='true')return error('INTAKE_DISABLED',503);
      if(admin&&env.AISN_CONTRIBUTION_OPERATOR_ENABLED!=='true')return error('OPERATOR_FORBIDDEN',403);
      limits(env);
      if(!env.CONTRIBUTION_QUEUE)return error('CONFIG_UNAVAILABLE',503);
      // Single, fixed object namespace for the entire service; no user-controlled sharding.
      const stub=env.CONTRIBUTION_QUEUE.get(env.CONTRIBUTION_QUEUE.idFromName('aisn-contribution-v1'));
      const r=await stub.fetch(req);
      return r;
    }catch(e){return safeError(e);}
  }
};
