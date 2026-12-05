import {DurableObject} from 'cloudflare:workers';
import {ContributionError} from '../contract.mjs';
import {createContributionHandler,body} from '../handler.mjs';
import {contributionMcp} from './mcp.mjs';
import {CloudInbox} from './store.mjs';
import {target,limits,operatorAuthorized,observatoryAuthorized,error,json,fail} from './policy.mjs';
const adminPath=p=>p.startsWith('/v1/operator/');
const summaryPath='/v1/operator/observatory-summary';
const exact=(v,keys)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const safeError=e=>e instanceof ContributionError?error(e.code,e.status):error('INTAKE_UNAVAILABLE',503);
export class ContributionQueue extends DurableObject {
  constructor(ctx,env){
    super(ctx,env);this.env=env;this.p=limits(env);this.inbox=new CloudInbox(ctx.storage,this.p);
    this.publicActive=0;this.operatorActive=0;
  }
  async fetch(req){
    try{
      const path=target(req,this.env),isAdmin=adminPath(path);
      if(!isAdmin&&this.env.AISN_CONTRIBUTION_ENABLED!=='true')return error('INTAKE_DISABLED',503);
      const authorized=isAdmin&&(await operatorAuthorized(req,this.env)||(path===summaryPath&&await observatoryAuthorized(req,this.env)));
      // Every forwarded attempt is charged, including malformed payloads, wrong
      // capability, duplicates, concurrency denials and unauthorized operator calls.
      this.inbox.admit(authorized);
      if(isAdmin&&!authorized)return error('OPERATOR_FORBIDDEN',403);
      const counter=authorized?'operatorActive':'publicActive',cap=authorized?2:this.p.concurrent;
      if(this[counter]>=cap)return error('CONCURRENCY_LIMIT',429);
      this[counter]++;
      try{
        if(authorized)return await this.admin(req,path);
        if(path==='/mcp'){
          if(this.env.AISN_CONTRIBUTION_MCP_ENABLED!=='true')return error('MCP_DISABLED',503);
          return await contributionMcp(req,this.inbox);
        }
        return await createContributionHandler({enabled:true,host:this.env.AISN_CONTRIBUTION_HOST,inbox:this.inbox})(req);
      }finally{this[counter]--;}
    }catch(e){return safeError(e);}
  }
  async admin(req,path){
    if(req.method!=='POST')fail('METHOD_NOT_ALLOWED',405);
    if(!/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers.get('content-type')??'')||
       !/^(?:identity)?$/i.test(req.headers.get('content-encoding')??''))fail('CONTENT_TYPE',415);
    const data=await body(req);
    let result;
    switch(path){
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
