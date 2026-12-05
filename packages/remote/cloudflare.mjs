import {DurableObject} from 'cloudflare:workers';
import {QuotaController} from './quota.mjs';
import {createCloudflareWorker} from './worker.mjs';

export class GatewayQuota extends DurableObject{
  constructor(ctx,env){super(ctx,env);this.quota=new QuotaController(ctx.storage,env);}
  fetch(request){return this.quota.fetch(request);}
}
export default createCloudflareWorker();
