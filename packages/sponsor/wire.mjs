// EXP-002 R2 exact R1 grant wire. Legacy only, no arbitrary instruction path.
import {createHash,createPublicKey,verify} from 'node:crypto';
function grantBytes(version,sequence){
 const b=Buffer.alloc(25);b.write('AISNTR01');b[8]=6;
 b.writeBigUInt64LE(version,9);b.writeBigUInt64LE(sequence,17);return b;
}
export const need=(x,c)=>{if(!x)throw Error(c)};
const A='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export const SYS='11111111111111111111111111111111';
export const hash=b=>createHash('sha256').update(b).digest('hex');
export function encode(b){let n=0n;for(const x of b)n=n*256n+BigInt(x);let s='';while(n){s=A[Number(n%58n)]+s;n/=58n;}for(const x of b){if(x)break;s='1'+s;}return s;}
export function decode(s,len=32){need(typeof s==='string'&&s.length>0&&s.length<=88,'BASE58');let n=0n;for(const x of s){const d=A.indexOf(x);need(d>=0,'BASE58');n=n*58n+BigInt(d);}const a=[];while(n){a.unshift(Number(n&255n));n>>=8n;}for(const x of s){if(x!=='1')break;a.unshift(0);}const b=Buffer.from(a);need(b.length===len&&encode(b)===s,'BASE58_LENGTH');return b;}
const PREFIX=Buffer.from('302a300506032b6570032100','hex');
export function keyBytes(k){const d=k.export({type:'spki',format:'der'});need(k.type==='public'&&k.asymmetricKeyType==='ed25519'&&d.length===44&&d.subarray(0,12).equals(PREFIX),'PUBLIC_KEY');return d.subarray(12);}
export function verifySig(address,msg,sig){need(Buffer.isBuffer(sig)&&sig.length===64&&verify(null,msg,createPublicKey({key:Buffer.concat([PREFIX,decode(address)]),format:'der',type:'spki'}),sig),'SIGNATURE');}
export function grantMessage(p){
 const keys=[p.fee,p.wallet,p.rent,p.authorizer,p.vault,p.budget,p.receipt,p.config,SYS,p.program];
 need(new Set(keys).size===10&&keys.every((k,i)=>i===8||k!==SYS),'ACCOUNT_ALIAS');
 const d=grantBytes(p.version,1n);
 // fee payer, 2 writable signers, 1 readonly signer, 3 writable unsigned, 3 readonly unsigned.
 const b=Buffer.concat([Buffer.from([4,1,3,10]),...keys.map(k=>decode(k)),decode(p.blockhash),Buffer.from([1,9,8,1,3,2,7,4,5,6,8,d.length]),d]);
 need(b.length+257<=1232,'WIRE_SIZE');return b;
}
