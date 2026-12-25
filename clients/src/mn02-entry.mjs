// Operator launch arguments only: there is no connection-management MCP tool.
import {selectedLocalSurface,parseProfileArg,connectionsMain,safeStartupError,OPERATOR_SESSION_USAGE} from '../../packages/local-connections/surface.mjs';
async function serveLocal(surface,options){
  return (await import('../../packages/mcp/mainnet-local-stdio.mjs')).serveLocal(surface,options);
}
import {run as devnet} from '../aisn-lite.mjs';
import {pathToFileURL} from 'node:url';
export {createLocalLeaseAuthority,createRegisteredLeaseAuthority,AC05_LEASE_CONTRACT} from '../../packages/local-connections/lease.mjs';
export {runOperatorSession} from '../../packages/local-connections/operator-launcher.mjs';
export {terminalLeaseApproval} from '../../packages/local-connections/lease-approval.mjs';
// Embedding API for a pre-authorized user-owned launcher, never an MCP method.
export function serveApprovedLocalLease(authority,handle,context,{input=process.stdin,output=process.stdout}={}){
  return serveLocal(authority.open(handle,context),{lite:true,input,output,
    signal:authority.closedSignal(handle),onInvalid:()=>{authority.close(handle);}});
}
const direct=process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url;
if(direct){
const argv=process.argv.slice(2);
const usage='AISN Lite: --network solana-mainnet [--profile ALIAS] | --network solana-devnet | connections <verb>. For Mainnet choose a locally provisioned profile OR AISN_MAINNET_RPC_URL; never both. Operator-only: '+OPERATOR_SESSION_USAGE;
if(argv.length===1 && argv[0]==='--help'){
  console.log(usage);
}else if(argv[0]==='connections'){
  try {process.exitCode=await connectionsMain(argv.slice(1),{lite:true});}
  catch {console.error('Local connection command failed.');process.exitCode=2;}
}else{
  try {
    const {args,profileAlias}=parseProfileArg(argv);
    if(args.length!==2 || args[0]!=='--network' || !['solana-mainnet','solana-devnet'].includes(args[1]))throw Error('USAGE');
    if(args[1]==='solana-mainnet')await serveLocal(await selectedLocalSurface({profileAlias}),{lite:true});
    else if(profileAlias!==undefined || process.env.AISN_CONNECTION_PROFILE!==undefined)throw Error('PROFILE_NETWORK_CONFLICT');
    else await devnet(); // fixed public Devnet hosted route; no local-profile selection
  }catch(e){console.error(e?.message==='USAGE'?usage:safeStartupError(e));process.exitCode=2;}
}
}
