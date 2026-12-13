// Fixed private subprocess ACK adapter. B4a separation is process-level, not OS UID isolation.
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
export function createFixtureHolderPublisher(config){
 const owned=structuredClone(config);let poisoned=false;
 const entry=fileURLToPath(new URL("./fixture-holder-entry.mjs",import.meta.url));
 return (head,kind)=>{
  if(poisoned)return false;
  try{
   const input=JSON.stringify({config:owned,head,kind});
   if(Buffer.byteLength(input)>16*1024)throw Error("SIZE_LIMIT");
   const child=spawnSync(process.execPath,[entry],{input,encoding:"utf8",timeout:2500,maxBuffer:16384,env:{TZ:"UTC"}});
   if(child.error||child.status!==0||child.stdout!=="ACK\n")throw Error("NO_ACK");
   return true;
  }catch{poisoned=true;return false;}
 };
}
