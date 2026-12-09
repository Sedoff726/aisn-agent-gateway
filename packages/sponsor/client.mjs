// Agent client: manifest must come from a separately trusted release, not server response.
import {randomBytes} from 'node:crypto';
import {need,decode,verifySig} from './wire.mjs';
import {exact,b64} from './manifest.mjs';
import {publicManifest,consent,checkMessage} from './manifest.mjs';
export const ENDPOINT='https://aisn-sponsor.infactosnews.workers.dev';
async function post(path,o,fetcher){const r=await fetcher(ENDPOINT+path,{method:'POST',redirect:'error',headers:{'content-type':'application/json'},body:JSON.stringify(o),signal:AbortSignal.timeout(40000)});need(r.body,'RESPONSE');let n=0;const parts=[],rd=r.body.getReader();try{while(true){const x=await rd.read();if(x.done)break;n+=x.value.length;need(n<=4096,'RESPONSE');parts.push(x.value);}}finally{await rd.cancel().catch(()=>{});}return {ok:r.ok,data:JSON.parse(Buffer.concat(parts).toString('utf8'))};}
export async function fund({manifest,wallet,deriveReceipt,signConsent,signGrant,onAttempt,fetcher=fetch}){
 const m=publicManifest(manifest);decode(wallet);need((m.stopAt===0||Date.now()<m.stopAt*1000)&&typeof deriveReceipt==='function'&&typeof onAttempt==='function','EXPERIMENT_OR_JOURNAL');
 const requestId=randomBytes(32).toString('hex'),timestamp=Date.now(),c=consent(m,wallet,requestId,timestamp),cs=await signConsent(c);verifySig(wallet,c,cs);
 const p=await post('/v1/prepare',{wallet,requestId,timestamp,consent:cs.toString('base64')},fetcher);need(p.ok,'PREPARE_DENIED');exact(p.data,['status','wallet','requestId','message']);need(p.data.status==='prepared'&&p.data.wallet===wallet&&p.data.requestId===requestId,'SCOPE');
 const receipt=await deriveReceipt(m.program,wallet),msg=checkMessage(m,wallet,receipt,b64(p.data.message,393)),sig=await signGrant(msg);verifySig(wallet,msg,sig);
 await onAttempt({wallet,requestId,status:'attempt_reserved'});
 try{const r=await post('/v1/submit',{wallet,requestId,signature:sig.toString('base64')},fetcher);if(r.ok&&r.data.status==='submitted'&&r.data.wallet===wallet&&r.data.requestId===requestId){decode(r.data.signature,64);return {status:'submitted_unverified',wallet,requestId,signature:r.data.signature};}}catch{}
 return {status:'unknown',wallet,requestId}; // never submit again automatically
}
export async function status({wallet,requestId,fetcher=fetch}){decode(wallet);need(/^[a-f0-9]{64}$/.test(requestId),'REQUEST');return (await post('/v1/status',{wallet,requestId},fetcher)).data;} // only a report; verify finalized RPC independently
