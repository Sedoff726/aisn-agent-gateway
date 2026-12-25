#!/usr/bin/env node
import {makeRpc,RPC,GENESIS,POW,Fault,need,decode58,guard,balance,requestCdp,requestProvider,evidence} from './core.mjs';
import {loadWeb3,scanPools} from './pow.mjs';
import {homedir} from 'node:os';
import {resolve} from 'node:path';
import {mkdirSync,writeFileSync,existsSync,lstatSync} from 'node:fs';
const help={commands:{doctor:'doctor ADDRESS',pools:'pools',cdp:'cdp ADDRESS --approve',rpc:'rpc ADDRESS TARGET_LAMPORTS --approve',verify:'verify SIGNATURE ADDRESS'},network:'solana-devnet',notes:['CDP uses CDP_API_KEY_ID and CDP_API_KEY_SECRET (Ed25519).','RPC mode uses AISN_FUNDING_RPC from trusted operator environment, provider must permit free requestAirdrop.','No automatic retry, no public RPC airdrop.','PoW live claims are disabled in this public candidate; pool inspection only.']};
let operation=process.argv[2]??'help';
function journalFor(mode){const dir=resolve(homedir(),'.config/aisn/devnet');mkdirSync(dir,{recursive:true,mode:0o700});const st=lstatSync(dir);need(st.isDirectory()&&!st.isSymbolicLink()&&(st.mode&0o077)===0,'JOURNAL_DIRECTORY_PERMISSIONS');const file=resolve(dir,mode+'-pending.json');need(!existsSync(file),'PREVIOUS_FUNDING_REQUEST_REVIEW_REQUIRED');return data=>writeFileSync(file,JSON.stringify({network:'solana-devnet',mode,...data},null,2)+'\n',{flag:'wx',mode:0o600});}
const emit=(status,result,error=null)=>console.log(JSON.stringify({schema_version:1,network:'solana-devnet',operation,status,result,error},null,2));
try{const a=process.argv.slice(3);
 // A real funding attempt requires qualified private journal semantics.
 if(operation==='cdp'||operation==='rpc'){
  const count=operation==='cdp'?2:3;need(a.length===count&&a[count-1]==='--approve','OPERATOR_APPROVAL_REQUIRED');
  need(process.platform==='linux','UNSUPPORTED_SECURE_STORAGE');
 }
 const rpc=makeRpc();let r;
 switch(operation){
 case 'help':need(a.length===0);r=help;break;
 case 'doctor':need(a.length===1);decode58(a[0],32);await guard(rpc);r={address:a[0],balance_lamports:await balance(rpc,a[0]),public_rpc_airdrop:'closed',pow_program_id:POW,cdp_configured:Boolean(process.env.CDP_API_KEY_ID&&process.env.CDP_API_KEY_SECRET),provider_rpc_configured:Boolean(process.env.AISN_FUNDING_RPC),pow_requires_initial_balance:true};break;
 case 'pools':need(a.length===0);r=await scanPools(rpc,loadWeb3());if(r.scan.rejected_count)r.status='partial';break;
 case 'verify':need(a.length===2);await guard(rpc);r=await evidence(rpc,a[0],a[1]);break;
 case 'cdp':r=await requestCdp(rpc,a[0],{keyId:process.env.CDP_API_KEY_ID,secret:process.env.CDP_API_KEY_SECRET,onRequest:journalFor('cdp')});break;
 case 'rpc':{need(/^\d{1,10}$/.test(a[1]));const url=process.env.AISN_FUNDING_RPC;need(url,'PROVIDER_CONFIG_REQUIRED');const host=new URL(url).hostname;need(!['api.devnet.solana.com','api.testnet.solana.com','api.mainnet-beta.solana.com','api.mainnet.solana.com'].includes(host),'PUBLIC_RPC_FAUCET_CLOSED');r=await requestProvider(rpc,makeRpc(url),a[0],Number(a[1]),{onRequest:journalFor('rpc')});break;}
 default:operation='unknown';throw new Fault('UNKNOWN_OPERATION');}
 const state=r?.status;emit(['pending','failed','partial'].includes(state)?state:'ok',r);if(state==='pending')process.exitCode=2;if(state==='failed')process.exitCode=1;
}catch(e){emit('error',null,{code:e instanceof Fault?e.code:'LOCAL_ERROR',...(e instanceof Fault?e.details:{})});process.exitCode=1;}
