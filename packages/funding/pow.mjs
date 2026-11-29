import {createRequire} from 'node:module';
import {performance} from 'node:perf_hooks';
import {POW,SYSTEM,DIFFICULTY,AIRDROP,Fault,need,amount,parseSpec,guard,encode58,decode58,confirmCredit} from './core.mjs';
export function loadWeb3(){try{return createRequire(new URL('../../program/local-tests/package.json',import.meta.url))('@solana/web3.js');}catch{throw new Fault('WEB3_LOCAL_TEST_DEPENDENCY_REQUIRED');}}
export async function addresses(web3,difficulty,rewardBytes){const p=new web3.PublicKey(POW);const [spec]=await web3.PublicKey.findProgramAddress([Buffer.from('spec'),Buffer.from([difficulty]),rewardBytes],p);const [source]=await web3.PublicKey.findProgramAddress([Buffer.from('source'),spec.toBytes()],p);return {spec,source};}
export async function receiptAddress(web3,signer,difficulty){return (await web3.PublicKey.findProgramAddress([Buffer.from('receipt'),signer.toBytes(),Buffer.from([difficulty])],new web3.PublicKey(POW)))[0];}
function systemAccount(a){return a?.owner===SYSTEM&&a.executable===false&&Array.isArray(a.data)&&a.data[0]===''&&a.data[1]==='base64';}
// Discovery is tolerant of individual invalid specs, never of a failed RPC.
// Only validated, unique canonical specs can reach claim().
export async function scanPools(rpc,web3){
  await guard(rpc);
  const program=(await rpc('getAccountInfo',[POW,{encoding:'base64',commitment:'finalized'}]))?.value;
  if(!program?.executable)throw new Fault('POW_PROGRAM_UNAVAILABLE');
  const raw=await rpc('getProgramAccounts',[POW,{encoding:'base64',commitment:'finalized',filters:[{dataSize:17},{memcmp:{offset:0,bytes:encode58(DIFFICULTY)}}]}]);
  need(Array.isArray(raw),'MALFORMED_RESPONSE');
  need(raw.length<=64,'POOL_SCAN_LIMIT');
  const counts=new Map();
  for(const row of raw){if(typeof row?.pubkey==='string'&&row.pubkey.length<=44)counts.set(row.pubkey,(counts.get(row.pubkey)??0)+1);}
  const pools=[],rejected=[];
  for(let i=0;i<raw.length;i++){
    const row=raw[i], a=row?.account;
    let spec=null;
    const reject=code=>rejected.push({index:i,spec,code});
    try{decode58(row?.pubkey,32);spec=row.pubkey;}catch(e){if(!(e instanceof Fault))throw e;reject('INVALID_SPEC_ADDRESS');continue;}
    if(counts.get(spec)!==1){reject('DUPLICATE_SPEC');continue;}
    if(a?.owner!==POW||a.executable!==false){reject('INVALID_SPEC_OWNER_OR_EXECUTABLE');continue;}
    if(!Array.isArray(a.data)||a.data.length!==2||typeof a.data[0]!=='string'||a.data[1]!=='base64'||a.data[0].length!==24){reject('INVALID_SPEC_ENCODING');continue;}
    const b=Buffer.from(a.data[0],'base64');
    if(b.length!==17||b.toString('base64')!==a.data[0]){reject('INVALID_SPEC_LENGTH_OR_ENCODING');continue;}
    if(!b.subarray(0,8).equals(DIFFICULTY)){reject('INVALID_SPEC_DISCRIMINATOR');continue;}
    const reward=b.readBigUInt64LE(9);
    if(reward===0n){reject('ZERO_REWARD');continue;}
    if(reward>BigInt(Number.MAX_SAFE_INTEGER)){reject('UNSAFE_REWARD');continue;}
    const s=parseSpec(a), pdas=await addresses(web3,s.difficulty,s.rewardBytes);
    if(spec!==pdas.spec.toBase58()){reject('SPEC_PDA_MISMATCH');continue;}
    pools.push({spec,source:pdas.source.toBase58(),difficulty:s.difficulty,reward_lamports:s.reward});
  }
  let result=[];
  if(pools.length){
    const accounts=(await rpc('getMultipleAccounts',[pools.map(p=>p.source),{encoding:'base64',commitment:'finalized'}]))?.value;
    need(Array.isArray(accounts)&&accounts.length===pools.length,'MALFORMED_RESPONSE');
    result=pools.map((p,i)=>{
      const a=accounts[i],valid=a===null||systemAccount(a);
      const balanceValid=a===null||(Number.isSafeInteger(a?.lamports)&&a.lamports>=0);
      const b=balanceValid?(a===null?0:a.lamports):null;
      const reasons=[];
      if(!valid)reasons.push('INVALID_SOURCE_ACCOUNT');
      if(!balanceValid)reasons.push('UNSAFE_SOURCE_BALANCE');
      if(balanceValid&&b<p.reward_lamports)reasons.push('INSUFFICIENT_POOL_BALANCE');
      if(p.difficulty<1||p.difficulty>3)reasons.push('DIFFICULTY_OUTSIDE_POLICY');
      if(p.reward_lamports>100_000_000)reasons.push('REWARD_OUTSIDE_POLICY');
      return {...p,balance_lamports:b,source_valid:valid,eligible:reasons.length===0,ineligible_reasons:reasons};
    }).sort((a,b)=>a.difficulty-b.difficulty||b.reward_lamports-a.reward_lamports);
  }
  return {pools:result,scan:{received:raw.length,validated:result.length,rejected_count:rejected.length,eligible_count:result.filter(p=>p.eligible).length,rejected}};
}
export async function discover(rpc,web3){return (await scanPools(rpc,web3)).pools;}
export async function grind(web3,difficulty,ms=30000,{now=()=>performance.now(),generate=()=>web3.Keypair.generate()}={}){need(Number.isInteger(difficulty)&&difficulty>=1&&difficulty<=3&&Number.isInteger(ms)&&ms>=100&&ms<=60000,'INVALID_COMPUTE_BUDGET');const end=now()+ms;let attempts=0;while(now()<end&&attempts<1_000_000){const k=await generate();attempts++;if(now()>=end)break;if(k.publicKey.toBase58().startsWith('A'.repeat(difficulty)))return {key:k,attempts};}throw new Fault('POW_BUDGET_EXHAUSTED',{attempts});}
export async function instruction(web3,payer,signer,pool){const spec=new web3.PublicKey(pool.spec),source=new web3.PublicKey(pool.source),receipt=await receiptAddress(web3,signer,pool.difficulty);return {receipt,ix:new web3.TransactionInstruction({programId:new web3.PublicKey(POW),keys:[{pubkey:payer,isSigner:true,isWritable:true},{pubkey:signer,isSigner:true,isWritable:false},{pubkey:receipt,isSigner:false,isWritable:true},{pubkey:spec,isSigner:false,isWritable:false},{pubkey:source,isSigner:false,isWritable:true},{pubkey:new web3.PublicKey(SYSTEM),isSigner:false,isWritable:false}],data:AIRDROP})};}
export async function claim(rpc,web3,{payer,source,ms=30000,minReward=1,onSubmit=()=>{}}){decode58(source,32);need(Number.isSafeInteger(minReward)&&minReward>0&&minReward<=100_000_000);await guard(rpc);const addr=payer.publicKey.toBase58();const a=(await rpc('getAccountInfo',[addr,{encoding:'base64',commitment:'finalized'}]))?.value;const rent=amount(await rpc('getMinimumBalanceForRentExemption',[0,{commitment:'finalized'}]));const before=a===null?0:amount(a?.lamports);if(before<rent+10000)throw new Fault('BOOTSTRAP_REQUIRED',{balance_lamports:before,minimum_lamports:rent+10000});need(systemAccount(a)&&before<=1_000_000_000,'PAYER_NOT_SMALL_SYSTEM_WALLET');const pools=await discover(rpc,web3);const pool=pools.find(p=>p.source===source);need(pool?.eligible&&pool.reward_lamports>=minReward,'POOL_NOT_ELIGIBLE');need(pool.reward_lamports>rent+10000,'REWARD_BELOW_COST');const {key,attempts}=await grind(web3,pool.difficulty,ms);const {receipt,ix}=await instruction(web3,payer.publicKey,key.publicKey,pool);need((await rpc('getAccountInfo',[receipt.toBase58(),{encoding:'base64',commitment:'confirmed'}]))?.value===null,'RECEIPT_ALREADY_EXISTS');const bh=(await rpc('getLatestBlockhash',[{commitment:'confirmed'}]))?.value;decode58(bh?.blockhash,32);const tx=new web3.Transaction({feePayer:payer.publicKey,recentBlockhash:bh.blockhash}).add(ix);const fee=amount((await rpc('getFeeForMessage',[Buffer.from(tx.serializeMessage()).toString('base64'),{commitment:'confirmed'}]))?.value);need(fee<=20000&&before>=rent+fee&&pool.reward_lamports>rent+fee,'FEE_OR_RENT_LIMIT');const unsigned=Buffer.from(await tx.serialize({requireAllSignatures:false,verifySignatures:false})).toString('base64');const sim=(await rpc('simulateTransaction',[unsigned,{encoding:'base64',sigVerify:false,replaceRecentBlockhash:false,commitment:'confirmed',accounts:{encoding:'base64',addresses:[addr,pool.source,receipt.toBase58()]}}]))?.value;need(sim?.err===null&&Array.isArray(sim.accounts)&&sim.accounts.length===3,'SIMULATION_FAILED');const [p,s,r]=sim.accounts;const expected=pool.reward_lamports-rent-fee;need(systemAccount(p)&&amount(p.lamports)===before+expected&&amount(s?.lamports??0)===pool.balance_lamports-pool.reward_lamports&&r?.owner===POW&&amount(r.lamports)===rent,'SIMULATION_BALANCE_MISMATCH');await guard(rpc);await tx.sign(payer,key);need(await tx.verifySignatures(),'INVALID_SIGNATURE');const wire=Buffer.from(await tx.serialize());const sig=encode58(tx.signature);onSubmit(sig);try{const returned=await rpc('sendTransaction',[wire.toString('base64'),{encoding:'base64',skipPreflight:false,preflightCommitment:'confirmed',maxRetries:0}]);need(returned===sig,'SIGNATURE_MISMATCH');}catch(e){throw new Fault('SUBMISSION_OUTCOME_UNKNOWN',{signature:sig,reason:e instanceof Fault?e.code:'NETWORK_ERROR'});}return {...await confirmCredit(rpc,sig,addr,{expected}),attempts,pool:pool.source};}
