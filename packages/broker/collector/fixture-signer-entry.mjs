import {createPrivateKey} from "node:crypto";
import {readFileSync} from "node:fs";
import {join,relative,sep} from "node:path";
import {privateDirectory,privateFile} from "../journal/storage-core.mjs";
import {sealFixtureCheckpoint} from "./fixture-checkpoint.mjs";
if(typeof process.send==="function")process.once("message",request=>{
 let result;
 try{
  const {keyDirectory,journal,holder,directory}=request;
  const keyDir=privateDirectory(keyDirectory);
  for(const other of [journal.directory,holder.directory,directory]){
   const p=privateDirectory(other);
   if(!relative(p,keyDir).startsWith(".."+sep)||!relative(keyDir,p).startsWith(".."+sep))throw Error("UNSAFE_KEY_PATH");
  }
  const file=join(keyDir,"signer.pk8");
  if(!privateFile(file,256))throw Error("KEY_UNAVAILABLE");
  const key=readFileSync(file);
  let privateKey;try{privateKey=createPrivateKey({key,type:"pkcs8",format:"der"});}finally{key.fill(0);}
  result=sealFixtureCheckpoint({journal,holder,directory,privateKey});
 }catch{result={authority:"UNVERIFIED",checkpoint_state:"UNKNOWN",code:"SIGNER_KEY_UNAVAILABLE"};}
 process.send(result,()=>{if(process.connected)process.disconnect();});
});
