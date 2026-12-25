// Trusted process startup only. No path, URL, service or credential from tool arguments.
import {selectedLocalSurface} from './session.mjs';
export {selectedLocalSurface} from './session.mjs';
import {runOperatorSession} from './operator-launcher.mjs';
// Lazy-load the pinned MCP SDK only for an actual server, never for a help/denial.
async function startMcp(surface,options){
  const {serveLocal}=await import('../mcp/mainnet-local-stdio.mjs');
  return serveLocal(surface,options);
}
export const OPERATOR_SESSION_USAGE=
  'connections session (--profile ALIAS | --origin HTTPS_ORIGIN --path PUBLIC_PATH --auth none|bearer|x-api-key|query-url) [--ops inspect,discover] [--ttl-ms MS] [--calls N] [--temporary]';

import {resolveCredential} from './registry.mjs';
import {runConnections} from './cli.mjs';
import {testConnection} from './transport.mjs';

export function parseProfileArg(argv){
  const args=[], positions=[];
  for(let i=0;i<argv.length;i++){
    if(argv[i]!=='--profile'){args.push(argv[i]);continue;}
    const v=argv[++i];if(positions.length || typeof v!=='string' || !v || v.startsWith('-'))throw Error('USAGE');
    positions.push(v);
  }
  return {args,profileAlias:positions[0]};
}
export function safeStartupError(e){
  if(e?.message==='LC01_AMBIGUOUS_CONFIGURATION')return 'Ambiguous Mainnet configuration. Keep exactly one local profile selector and unset AISN_MAINNET_RPC_URL when using a profile.';
  if(e?.message==='PROFILE_NETWORK_CONFLICT')return 'This local profile cannot serve the requested network or service.';
  return 'Mainnet local unavailable. Check local profile state, credential source or legacy HTTPS configuration. No alternate route was used.';
}
export async function connectionsMain(argv,{env=process.env,input=process.stdin,output=process.stdout,err=process.stderr,lite=false,fetcher}={}){
  if(argv.length===1 && argv[0]==='--help' || argv.length===2 && argv[0]==='session' && argv[1]==='--help'){
    output.write(OPERATOR_SESSION_USAGE+'\nPrivate operator command: use a user-controlled terminal for consent/hidden input and separate MCP pipes. No key in argv. No fallback.\n');
    return 0;
  }
  if(argv[0]==='session'){
    return runOperatorSession(argv.slice(1),{env,input,output,err,fetcher,serve:(s,io)=>startMcp(s,{...io,lite})});
  }
  if(argv[0]==='use' && argv.length===4 && argv[2]==='--' && argv[3]==='mcp'){
    try{const surface=await selectedLocalSurface({profileAlias:argv[1],env,fetcher});
      await startMcp(surface,{lite,input,output});return 0;
    }catch(e){err.write(safeStartupError(e)+'\n');return 2;}
  }
  return runConnections(argv,{env,input,output,err,
    testConnection:async(profile)=>{
      if(env.AISN_MAINNET_RPC_URL!==undefined || (env.AISN_CONNECTION_PROFILE!==undefined && env.AISN_CONNECTION_PROFILE!==profile.alias))throw Error('LC01_AMBIGUOUS_CONFIGURATION');
      return testConnection({profile,resolveCredential:p=>resolveCredential(p,{env}),...(fetcher?{fetcher}:{}),confirmed:true});
    }});
}
