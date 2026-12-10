import {need,decode,encode,hash,verifySig,grantMessage} from './wire.mjs';
import {checkMessage,publicManifest,GENESIS} from './manifest.mjs';
import {ELF_LENGTH,DEPLOYED_SLOT,UPGRADE_AUTHORITY} from './deployment-pin.generated.mjs';
const LOADER='BPFLoaderUpgradeab1e11111111111111111111111';
const opts={encoding:'base64',commitment:'finalized'};
const nat=n=>Number.isSafeInteger(n)&&n>=0;
function bytes(a){need(a?.data?.[1]==='base64'&&typeof a.data[0]==='string','ACCOUNT_DATA');const b=Buffer.from(a.data[0],'base64');need(b.toString('base64')===a.data[0],'ACCOUNT_DATA');return b;}
export async function verifyDeployment(rpc,m){
 m=publicManifest(m);need(DEPLOYED_SLOT>0n,'CANDIDATE_NOT_DEPLOYED');need(await rpc('getGenesisHash')===GENESIS,'NETWORK_MISMATCH');
 const a=(await rpc('getAccountInfo',[m.program,opts])).value;
 need(a?.owner===LOADER&&a.executable===true,'PROGRAM_OWNER');
 const p=bytes(a);need(p.length===36&&p.readUInt32LE()===2,'PROGRAM_POINTER');
 const d=(await rpc('getAccountInfo',[encode(p.subarray(4)),opts])).value;
 need(d?.owner===LOADER&&d.executable===false,'PROGRAMDATA_OWNER');
 const b=bytes(d);
 need(b.length>=ELF_LENGTH+45&&b.readUInt32LE()===3&&b.readBigUInt64LE(4)===DEPLOYED_SLOT&&b[12]===1&&encode(b.subarray(13,45))===UPGRADE_AUTHORITY&&hash(b.subarray(45,45+ELF_LENGTH))===m.elfSha256&&b.subarray(45+ELF_LENGTH).every(v=>v===0),'DEPLOYMENT_MISMATCH');
}
export function verifyGrant(m,wallet,receipt,signature,tx,{allowHistorical=false}={}){
 m=publicManifest(m);need(tx?.version==='legacy'&&tx.meta?.err===null&&nat(tx.slot)&&tx.transaction?.[1]==='base64','FINALIZED_RECORD');
 const w=Buffer.from(tx.transaction[0],'base64');
 need(w.length===650&&w[0]===4&&w.toString('base64')===tx.transaction[0]&&encode(w.subarray(1,65))===signature,'FINALIZED_WIRE');
 const rawMsg=w.subarray(257),historical=allowHistorical&&DEPLOYED_SLOT>0n&&BigInt(tx.slot)<DEPLOYED_SLOT;
 const version=historical?1n:2n,amount=historical?5000000:m.grantLamports;
 if(historical){const expected=grantMessage({...m,wallet,receipt,blockhash:encode(rawMsg.subarray(324,356)),version});need(expected.equals(rawMsg),'HISTORICAL_MESSAGE');}
 else {need(DEPLOYED_SLOT===0n||BigInt(tx.slot)>=DEPLOYED_SLOT,'TRANSACTION_SLOT');checkMessage(m,wallet,receipt,rawMsg);}
 const msg=rawMsg;
 [m.fee,wallet,m.rent,m.authorizer].forEach((k,i)=>verifySig(k,msg,w.subarray(1+64*i,65+64*i)));
 const {fee,preBalances:p,postBalances:q}=tx.meta;
 need(fee===20000&&p?.length===10&&q?.length===10&&[...p,...q].every(nat),'FINALIZED_META');
 const rent=q[6]-p[6];
 need(nat(rent)&&rent<=2000000&&[-fee,amount,-rent,0,-amount,0,rent,0,0,0].every((n,i)=>q[i]-p[i]===n),'FINALIZED_DELTAS');
 const logs=tx.meta.logMessages;
 need(Array.isArray(logs)&&logs.includes('Program '+m.program+' success')&&logs.filter(x=>typeof x==='string'&&x.startsWith('Program log: AISN_TREASURY_V1 grant amount='+amount+' recipient='+wallet+' policy='+version+' day=')&&/ day=[0-9]+ spent=[0-9]+ sequence=1$/.test(x)).length===1,'FINALIZED_LOG');
 return {status:'finalized',signature,slot:tx.slot,wallet,grantLamports:amount,feeLamports:fee,receiptRentLamports:rent};
}
