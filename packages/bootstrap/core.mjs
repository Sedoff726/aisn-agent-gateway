import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {createRequire} from 'node:module';
import {Fault,need,RPC,GENESIS,makeRpc,guard,balance,requestCdp,requestProvider,CDP_AMOUNT} from '../funding/core.mjs';
import {getWallet,walletName,secureDir} from './wallet.mjs';
const require=createRequire(import.meta.url);
export const NETWORK='solana-devnet',TARGET=1_000_000;
const PROGRAM='9PBRJEZTS19UiU9XtgLfa4nmERPtBCHn98thUnxdBeQv';
const LOADER='BPFLoaderUpgradeab1e11111111111111111111111';
const publicHosts=new Set(['api.devnet.solana.com','api.testnet.solana.com','api.mainnet-beta.solana.com','api.mainnet.solana.com']);
function executable(name,env){return (env.PATH??'').split(path.delimiter).filter(p=>path.isAbsolute(p)).slice(0,100).some(p=>{try{const f=path.join(p,name);fs.accessSync(f,fs.constants.X_OK);return fs.statSync(f).isFile();}catch{return false;}});}
function installed(name){try{require.resolve(name);return true;}catch{return false;}}
export function environment(env=process.env){return {node_version:process.versions.node,node_supported:(()=>{const [major,minor]=process.versions.node.split('.').map(Number);return (major===22&&minor>=16)||(major===24&&minor>=14);})(),platform:process.platform,architecture:process.arch,secure_local_storage_supported:process.platform!=='win32'&&typeof process.getuid==='function'&&fs.constants.O_NOFOLLOW!==undefined,executables:Object.fromEntries(['git','npm','python3','solana','cargo','bash'].map(n=>[n,executable(n,env)])),mcp_sdk_resolvable:installed('@modelcontextprotocol/server')&&installed('@modelcontextprotocol/server/stdio'),gateway_built:fs.existsSync(new URL('../sdk/dist/index.js',import.meta.url)),network:'not_tested',filesystem_write:'not_tested',rpc_configured:Boolean(env.AISN_RPC_URL),funding:{cdp_configured:Boolean(env.CDP_API_KEY_ID&&env.CDP_API_KEY_SECRET),provider_rpc_configured:Boolean(env.AISN_FUNDING_RPC),automatic_funding:false},telemetry:'off'};}
export function provider(env=process.env){let u;try{u=new URL(env.AISN_RPC_URL||RPC);}catch{throw new Fault('INVALID_RPC_URL');}need(u.protocol==='https:'&&!u.username&&!u.password&&!u.hash&&!u.port,'INVALID_RPC_URL');return {url:u.href,kind:u.hostname==='api.devnet.solana.com'?'public':u.hostname==='devnet.helius-rpc.com'?'helius':'custom'};}
export function journal(home,mode){const dir=path.join(home,'.config','aisn','devnet');need(secureDir(dir,{create:true}),'JOURNAL_DIRECTORY_PERMISSIONS');const file=path.join(dir,mode+'-pending.json');return data=>{try{fs.writeFileSync(file,JSON.stringify({network:NETWORK,mode,...data},null,2)+'\n',{flag:'wx',mode:0o600});}catch(e){if(e.code==='EEXIST')throw new Fault('PREVIOUS_FUNDING_REQUEST_REVIEW_REQUIRED');throw e;}};}
const fault=e=>e instanceof Fault?e.code:'LOCAL_ERROR';
export async function bootstrap({name='default',checkOnly=false,funding='none',approve=false,home,env=process.env,fetcher=fetch}={}){
 walletName(name);need(['none','cdp','rpc'].includes(funding),'INVALID_FUNDING_MODE');need(funding==='none'?!approve:approve&&!checkOnly,'OPERATOR_APPROVAL_REQUIRED');
 // Funding journal and wallet preparation are qualified only on Linux/WSL.
 if(funding!=='none')need(process.platform==='linux','UNSUPPORTED_SECURE_STORAGE');
 if(home===undefined)home=os.homedir();
 const p=provider(env);const w=getWallet(name,{home,create:!checkOnly});const result={wallet:w,rpc:{provider:p.kind,genesis_verified:false,program_executable:false},funding:{target_lamports:TARGET,balance_lamports:null,status:'not_checked',automatic:false},read_only_ready:false,self_test_funding_ready:false,signing:false,submission:false,telemetry:'off',next_actions:[]};
 const rpc=makeRpc(p.url,fetcher);let problem=null;
 try{await guard(rpc);result.rpc.genesis_verified=true;const account=(await rpc('getAccountInfo',[PROGRAM,{commitment:'finalized',encoding:'base64',dataSlice:{offset:0,length:0}}]))?.value;need(account?.executable===true&&account.owner===LOADER,'PROGRAM_NOT_EXECUTABLE');result.rpc.program_executable=true;result.read_only_ready=environment(env).gateway_built;if(!w){result.funding.status='wallet_missing';result.next_actions.push('Run aisn bootstrap to create a local Devnet wallet.');return {status:'partial',result,error:null};}
 let current=await balance(rpc,w.address);result.funding.balance_lamports=current;
 if(current<TARGET&&funding!=='none'){
  try{let r;if(funding==='cdp'){need(env.CDP_API_KEY_ID&&env.CDP_API_KEY_SECRET,'CDP_CONFIG_REQUIRED');r=await requestCdp(rpc,w.address,{keyId:env.CDP_API_KEY_ID,secret:env.CDP_API_KEY_SECRET,fetcher,target:TARGET,onRequest:journal(home,'cdp')});}else{let u;try{u=new URL(env.AISN_FUNDING_RPC);}catch{throw new Fault('PROVIDER_CONFIG_REQUIRED');}need(!publicHosts.has(u.hostname),'PUBLIC_RPC_FAUCET_CLOSED');r=await requestProvider(rpc,makeRpc(u.href,fetcher),w.address,TARGET,{onRequest:journal(home,'rpc')});}result.funding.attempt={status:r.status,...(r.signature?{signature:r.signature}:{}),...(r.credited_lamports?{credited_lamports:r.credited_lamports}:{})};if(!['finalized','already_funded'].includes(r.status))problem=r.status==='pending'?'FUNDING_PENDING':'FUNDING_FAILED';}catch(e){problem=fault(e);if(e instanceof Fault&&e.details?.signature)result.funding.attempt={signature:e.details.signature,status:'review_required'};}
  current=await balance(rpc,w.address);result.funding.balance_lamports=current;
 }
 result.self_test_funding_ready=current>=TARGET&&!problem;result.funding.status=problem?'review_required':current>=TARGET?'target_met':'funding_required';if(problem)result.next_actions.push('Review the existing funding attempt and provider limits before any new request.');else if(current<TARGET)result.next_actions.push('Read tools need no SOL. Obtain test SOL via an authorized faucet or transfer; no automatic signup or payment.');
 if(p.kind==='public')result.next_actions.push('If public RPC is unreliable, configure an operator-approved Devnet RPC via AISN_RPC_URL. Helius is optional.');
 return {status:result.self_test_funding_ready&&result.read_only_ready?'ok':'partial',result,error:problem?{code:problem}:null};
 }catch(e){result.next_actions.push('Check authorized Devnet RPC connectivity/configuration. Do not bypass access restrictions.');return {status:'error',result,error:{code:fault(e)}};}
}
