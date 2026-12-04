import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {encode,decode,grantMessage,verifySig} from '../packages/sponsor/wire.mjs';
import {publicManifest,consent,checkMessage} from '../packages/sponsor/manifest.mjs';
import {fund,status,ENDPOINT} from '../packages/sponsor/client.mjs';
import {verifyGrant,verifyDeployment} from '../packages/sponsor/verify.mjs';
const live=JSON.parse(readFileSync(new URL('../manifests/funding.exp002.devnet.json',import.meta.url)));
const pair=()=>{const k=generateKeyPairSync('ed25519');return {...k,address:encode(k.publicKey.export({format:'der',type:'spki'}).subarray(-32))};};
const a=pair(),fee=pair(),rent=pair(),auth=pair(),receipt=pair().address;
const m=publicManifest({...live,fee:fee.address,rent:rent.address,authorizer:auth.address,stopAt:Math.floor(Date.now()/1000)+3600});
const msg=grantMessage({...m,wallet:a.address,receipt,blockhash:encode(randomBytes(32)),version:1n});
const sigs=[fee,a,rent,auth].map(k=>sign(null,msg,k.privateKey)),signature=encode(sigs[0]);
const raw=Buffer.concat([Buffer.from([4]),...sigs,msg]);
const pre=[10000000,0,10000000,500000,100000000,500000,0,500000,1,1];
const deltas=[-20000,5000000,-494400,0,-5000000,0,494400,0,0,0];
const tx={version:'legacy',slot:42,transaction:[raw.toString('base64'),'base64'],meta:{err:null,fee:20000,preBalances:pre,postBalances:pre.map((x,i)=>x+deltas[i]),logMessages:['Program '+m.program+' success','Program log: AISN_TREASURY_V1 grant amount=5000000 recipient='+a.address+' policy=1 day=2 spent=5000000 sequence=1']}};
const response=x=>Response.json(x);
function fixture({alter=false,fail=false}={}){
 const order=[];let sent=0;
 const fetcher=async(url,o)=>{assert.equal(o.redirect,'error');const q=JSON.parse(o.body);
  if(url===ENDPOINT+'/v1/prepare'){order.push('prepare');verifySig(a.address,consent(m,q.wallet,q.requestId,q.timestamp),Buffer.from(q.consent,'base64'));const b=Buffer.from(msg);if(alter)b[100]^=1;return response({wallet:q.wallet,requestId:q.requestId,status:'prepared',message:b.toString('base64')});}
  if(url===ENDPOINT+'/v1/submit'){order.push('submit');sent++;verifySig(a.address,msg,Buffer.from(q.signature,'base64'));if(fail)throw Error('timeout');return response({status:'submitted',wallet:q.wallet,requestId:q.requestId,signature});}
  if(url===ENDPOINT+'/v1/status')return response({status:'finalized',signature,slot:42});
  throw Error('unexpected route');
 };
 return {order,fetcher,get sent(){return sent;},parameters:{manifest:m,wallet:a.address,deriveReceipt:async()=>receipt,signConsent:b=>sign(null,b,a.privateKey),signGrant:b=>{order.push('sign');return sign(null,b,a.privateKey);},onAttempt:async()=>order.push('reserve'),fetcher}};
}
test('actual public manifest exact scope and canonical byte size',()=>{assert.equal(publicManifest(live).grantLamports,5000000);assert.equal(msg.length,393);assert.equal(raw.length,650);assert.throws(()=>publicManifest({...live,genesis:encode(randomBytes(32))}));});
test('canonical signed request, reserve before submit, status report',async()=>{const f=fixture();const out=await fund(f.parameters);assert.deepEqual(f.order,['prepare','sign','reserve','submit']);assert.equal(out.signature,signature);assert.equal((await status({wallet:a.address,requestId:out.requestId,fetcher:f.fetcher})).status,'finalized');});
test('altered prepared message never signed or submitted',async()=>{const f=fixture({alter:true});await assert.rejects(fund(f.parameters));assert.deepEqual(f.order,['prepare']);});
test('ambiguous submission returns unknown, never retries',async()=>{const f=fixture({fail:true});assert.equal((await fund(f.parameters)).status,'unknown');assert.equal(f.sent,1);});
test('reservation failure prevents submission',async()=>{const f=fixture();await assert.rejects(fund({...f.parameters,onAttempt:async()=>{throw Error('journal');}}));assert.equal(f.sent,0);});
test('expiry forbids any request',async()=>{const f=fixture();await assert.rejects(fund({...f.parameters,manifest:{...m,stopAt:1}}));assert.equal(f.order.length,0);});
test('verified finalized grant exact signatures and deltas',()=>{assert.equal(verifyGrant(m,a.address,receipt,signature,tx).grantLamports,5000000);assert.throws(()=>verifyGrant(m,a.address,receipt,signature,{...tx,meta:{...tx.meta,fee:1}}));assert.throws(()=>verifyGrant(m,fee.address,receipt,signature,tx));assert.throws(()=>verifyGrant(m,a.address,receipt,signature,{...tx,meta:{...tx.meta,postBalances:pre}}));});
test('wrong genesis aborts before any program lookup',async()=>{let calls=0;await assert.rejects(verifyDeployment(async()=>{calls++;return 'wrong';},live),/NETWORK_MISMATCH/);assert.equal(calls,1);});
test('wrong program ownership refused',async()=>{await assert.rejects(verifyDeployment(async(method)=>method==='getGenesisHash'?live.genesis:{value:{owner:'wrong'}},live),/PROGRAM_OWNER/);});

test('canonical upgradeable loader reaches ProgramData verification',async()=>{
 const loader='BPFLoaderUpgradeab1e11111111111111111111111';
 const pd='6C8QXTR2nE78aQhgEVkWEcjNhdgvqkVHsgQC4cx4dyTk';
 const ptr=Buffer.alloc(36);
 ptr.writeUInt32LE(2);
 decode(pd).copy(ptr,4);
 const calls=[];
 await assert.rejects(verifyDeployment(async(method,params)=>{
  if(method==='getGenesisHash')return live.genesis;
  calls.push(params[0]);
  if(params[0]===live.program)return {
    value:{owner:loader,executable:true,data:[ptr.toString('base64'),'base64']}
  };
  assert.equal(params[0],pd);
  return {value:{owner:loader,executable:false,data:['','base64']}};
 },live),/DEPLOYMENT_MISMATCH/);
 assert.deepEqual(calls,[live.program,pd]);
});
