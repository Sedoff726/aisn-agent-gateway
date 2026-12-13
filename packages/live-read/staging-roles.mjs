// Trusted operator adapter; fixed executable/entrypoint, bounded subprocesses.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const entry=fileURLToPath(new URL('./staging-role-entry.mjs',import.meta.url));
const unavailable=()=>({authority:'UNVERIFIED',checkpoint_state:'UNKNOWN',live_execution:'NOT_RUN',protected_qualification:'NOT_RUN',code:'ROLE_UNAVAILABLE'});
function invoke(mode,request){
  try{
    const input=JSON.stringify(request);if(Buffer.byteLength(input)>(request.handoff===undefined?16:64)*1024)return unavailable();
    const child=spawnSync(process.execPath,[entry,mode],{input,encoding:'utf8',timeout:6000,maxBuffer:16384,env:{TZ:'UTC'}});
    if(child.error||child.status!==0)return unavailable();const result=JSON.parse(child.stdout);
    return result&&Number.isInteger(result.pid)&&result.pid!==process.pid?result:unavailable();
  }catch{return unavailable();}
}
export function createStagingHolderPublisher(holder,reference){
  const owned=structuredClone(holder),pinned=structuredClone(reference);let poisoned=false;
  return (head,kind)=>{if(poisoned)return false;const result=invoke('ack',{holder:owned,head,kind,...binding('ack',pinned)});if(result.ack!==true)poisoned=true;return !poisoned;};
}
const binding=(role,reference)=>reference===undefined?{}:{handoff:{role,reference}};
export const signStagingIndependently=({journal,holder,directory,keyDirectory,handoff})=>invoke('sign',{journal,holder,directory,keyDirectory,...binding('sign',handoff)});
export const publishStagingIndependently=({journal,holder,directory,id,handoff})=>invoke('publish',{journal,holder,directory,id,...binding('publish',handoff)});
