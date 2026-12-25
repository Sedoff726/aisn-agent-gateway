// Private process configuration only. No user-controlled endpoint, endpoint echo, or fallback.
import { Gateway } from '../sdk/dist/index.js';
import { listMainnetLocalTools, isMainnetLocalDomainResponse } from './mainnet-local-contract.mjs';


export function localSurface({env=process.env,fetcher,trustedConnection}={}) {
  const rpcUrl=trustedConnection?trustedConnection.rpcUrl:env.AISN_MAINNET_RPC_URL, simFlag=env.AISN_MAINNET_ALLOW_SIMULATE;
  if (typeof rpcUrl!=='string' || !rpcUrl) throw Error('MAINNET_RPC_NOT_CONFIGURED');
  if (simFlag!==undefined && simFlag!=='0' && simFlag!=='1') throw Error('INVALID_SIMULATION_OPT_IN');
  if(trustedConnection && env.AISN_MAINNET_RPC_URL!==undefined)throw Error('LC01_AMBIGUOUS_CONFIGURATION');
  const allowSimulation=simFlag==='1' && (!trustedConnection || trustedConnection.canSimulate), profile={allowSimulation};
  let gateway;
  try {
    gateway=new Gateway({network:'solana-mainnet',rpcUrl,mainnetLocal:true,allowMainnetSimulation:allowSimulation,
      ...(trustedConnection?{fetcher:trustedConnection.fetcher}:fetcher===undefined?{}:{fetcher})});
  } catch {throw Error('INVALID_MAINNET_RPC_CONFIGURATION');}
  const tools=listMainnetLocalTools(profile);
  const known=new Set(tools.map(t=>t.name)); let active=false;
  return Object.freeze({
    tools:()=>structuredClone(tools),
    has:name=>known.has(name),
    async run(name,args){
      if(!known.has(name)) throw Error('UNKNOWN_LOCAL_OPERATION');
      if(active) throw Error('LOCAL_OPERATION_IN_PROGRESS');
      active=true;
      try{
        const result=trustedConnection?await trustedConnection.run(name,()=>gateway.run(name,args)):await gateway.run(name,args);
        if(!isMainnetLocalDomainResponse(name,args,result,profile))throw Error('INVALID_LOCAL_PROJECTION');
        return result;
      }finally{active=false;}
    },
  });
}
