import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createPrivateKey,createPublicKey,sign} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {getWallet,walletDir,walletName} from '../bootstrap/wallet.mjs';
import {makeRpc} from '../funding/core.mjs';
import {loadWeb3} from '../funding/pow.mjs';
import {need,encode,decode} from './wire.mjs';
import {publicManifest} from './manifest.mjs';
import {fund,status,ENDPOINT} from './client.mjs';
import {verifyDeployment,verifyGrant} from './verify.mjs';
const file=new URL('../../manifests/funding.exp002.devnet.json',import.meta.url);
const readPrivate=(p,max)=>{
 const fd=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 try{const st=fs.fstatSync(fd);need(st.isFile()&&st.uid===process.getuid()&&!(st.mode&0o077)&&st.nlink===1&&st.size<=max,'UNSAFE_LOCAL_FILE');return JSON.parse(fs.readFileSync(fd,'utf8'));}finally{fs.closeSync(fd);}
};
function signer(dir,name,wallet){
 const a=readPrivate(path.join(dir,name+'.keypair.json'),512);
 need(Array.isArray(a)&&a.length===64&&a.every(b=>Number.isInteger(b)&&b>=0&&b<=255),'KEY_FORMAT');
 const raw=Buffer.from(a),der=Buffer.concat([Buffer.from('302e020100300506032b657004220420','hex'),raw.subarray(0,32)]);
 try{const k=createPrivateKey({key:der,format:'der',type:'pkcs8'});need(encode(createPublicKey(k).export({format:'der',type:'spki'}).subarray(-32))===wallet&&encode(raw.subarray(32))===wallet,'WALLET_CHANGED');return m=>sign(null,m,k);}
 finally{a.fill(0);raw.fill(0);der.fill(0);}
}
function reserve(p,r){
 const fd=fs.openSync(p,'wx',0o600);
 try{fs.writeFileSync(fd,JSON.stringify(r)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 const d=fs.openSync(path.dirname(p),'r');try{fs.fsyncSync(d);}finally{fs.closeSync(d);}
}
export async function main(args=process.argv.slice(3)){
 try{
  if(args.length===0||args[0]==='--help'){console.log(JSON.stringify({network:'solana-devnet',commands:['node aisn sponsor --wallet default --approve-devnet','node aisn sponsor --wallet default --verify'],endpoint:ENDPOINT}));return 0;}
  need(args.length===3&&args[0]==='--wallet'&&['--approve-devnet','--verify'].includes(args[2]),'OPERATOR_APPROVAL_REQUIRED');
  // Only the Linux/WSL wallet and persistent journal path is supported here.
  // Refuse before touching HOME, a key, a profile, or either network.
  need(process.platform==='linux','UNSUPPORTED_SECURE_STORAGE');
  const name=walletName(args[1]),verifyOnly=args[2]==='--verify',home=os.homedir(),w=getWallet(name,{home});need(w,'WALLET_NOT_FOUND');
  const dir=walletDir(home),journal=path.join(dir,name+'.exp002-sponsor.json');
  const m=publicManifest(JSON.parse(fs.readFileSync(file,'utf8')));
  const web3=loadWeb3();const [p]=await web3.PublicKey.findProgramAddress([Buffer.from('receipt'),decode(w.address)],new web3.PublicKey(m.program));const receipt=p.toBase58();
  const rpc=makeRpc(process.env.AISN_RPC_URL||undefined);
  await verifyDeployment(rpc,m);
  let request;
  if(verifyOnly){const a=readPrivate(journal,4096);need(a.wallet===w.address&&a.program===m.program&&a.experiment==='EXP-002'&&/^[a-f0-9]{64}$/.test(a.requestId),'JOURNAL_SCOPE');request=a.requestId;}
  else {
   need((m.stopAt===0||Date.now()<m.stopAt*1000),'EXPERIMENT_STOPPED');need(!fs.existsSync(journal),'PREVIOUS_ATTEMPT_REVIEW_REQUIRED');
   const signMessage=signer(dir,name,w.address);
   const r=await fund({manifest:m,wallet:w.address,deriveReceipt:async()=>receipt,signConsent:signMessage,signGrant:signMessage,onAttempt:async a=>reserve(journal,{...a,program:m.program,experiment:'EXP-002'})});
   request=r.requestId;
  }
  for(let i=0;i<(verifyOnly?1:10);i++){
   let f;try{f=await status({wallet:w.address,requestId:request});}catch{}
   if(f?.status==='finalized'){
    const tx=await rpc('getTransaction',[f.signature,{encoding:'base64',commitment:'finalized',maxSupportedTransactionVersion:0}]);
    if(tx){const out=verifyGrant(m,w.address,receipt,f.signature,tx,{allowHistorical:verifyOnly});need(out.slot===f.slot,'SLOT_MISMATCH');console.log(JSON.stringify({experiment:'EXP-002',network:'solana-devnet',requestId:request,...out}));return 0;}
   }
   if(i<9&&!verifyOnly)await sleep(3000);
  }
  console.log(JSON.stringify({experiment:'EXP-002',status:'pending_or_unknown',wallet:w.address,requestId:request,action:'verify_only_do_not_resubmit'}));return 2;
 }catch(e){console.log(JSON.stringify({experiment:'EXP-002',status:'error',code:typeof e.code==='string'&&/^[A-Z_]+$/.test(e.code)?e.code:typeof e.message==='string'&&/^[A-Z_]+$/.test(e.message)?e.message:'LOCAL_ERROR'}));return 1;}
}
