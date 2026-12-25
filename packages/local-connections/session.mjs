// Operator SDK: separate import; the default Gateway, Worker and Devnet never load this module.
import {localSurface} from '../transport/mainnet-local-surface.mjs';
import {readProfile,resolveCredential} from './registry.mjs';
import {createConnectionTransport} from './transport.mjs';

function chooseAlias(profileAlias,env){
  const fromEnv=env.AISN_CONNECTION_PROFILE;
  if(profileAlias!==undefined && fromEnv!==undefined)throw Error('LC01_AMBIGUOUS_CONFIGURATION');
  const a=profileAlias===undefined?fromEnv:profileAlias;
  if(a!==undefined && env.AISN_MAINNET_RPC_URL!==undefined)throw Error('LC01_AMBIGUOUS_CONFIGURATION');
  return a;
}
const fields=['alias','entryId','adapter','network','scope','origin','path','auth'];
export async function selectedLocalSurface({profileAlias,env=process.env,fetcher}={}){
  const alias=chooseAlias(profileAlias,env);
  if(alias===undefined)return localSurface({env,fetcher});
  const profile=await readProfile(alias,{env});
  if(profile.adapter!=='solana-rpc-v1'||profile.network!=='solana-mainnet')throw Error('PROFILE_NETWORK_CONFLICT');
  const canSimulate=profile.scope==='read-simulate';
  async function current(){
    const next=await readProfile(alias,{env}); // removal/disable is observed before the next operation
    if(!next.enabled || fields.some(k=>next[k]!==profile[k]))throw Error('PROFILE_CHANGED_RESTART_REQUIRED');
    return next;
  }
  const route=createConnectionTransport({profile,allowSimulation:canSimulate && env.AISN_MAINNET_ALLOW_SIMULATE==='1',
    resolveCredential:async()=>resolveCredential(await current(),{env}),...(fetcher?{fetcher}:{})});
  let usage=null;
  const trustedConnection=Object.freeze({rpcUrl:route.rpcUrl,fetcher:route.fetcher,canSimulate,
    async run(name,fn){
      usage=null;
      await current();
      try{return await route.run(name,fn);}
      finally{usage=route.lastTransportUsage();}
    }});
  const surface=localSurface({env,trustedConnection});
  // Trusted SDK/operator-only diagnostic. No MCP registration/output/telemetry changes.
  return Object.freeze({...surface,lastTransportUsage:()=>usage});
}
