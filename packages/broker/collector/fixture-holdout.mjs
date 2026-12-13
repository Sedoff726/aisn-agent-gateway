// Trusted holder only: bounded immutable per-run head log, not a second DB.
// Each ACK follows fsync of the file and directory. No keys, no caller API.
import {createPublicKey,randomBytes} from "node:crypto";
import {closeSync,fsyncSync,linkSync,openSync,readFileSync,readdirSync,unlinkSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {isDeepStrictEqual} from "node:util";
import {privateDirectory,privateFile} from "../journal/storage-core.mjs";
import {digest,internalJson,jsonBytes,MAX_EVENTS,requireJournal} from "../journal/primitives.mjs";
const FORMAT="AISN-P1-HOLDOUT-v1",MAX=4096;
const HASH=/^[0-9a-f]{64}$(?![\s\S])/;
const ID=/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$(?![\s\S])/;
const exact=(x,keys)=>x!==null&&typeof x==="object"&&!Array.isArray(x)&&
 Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const hash=x=>typeof x==="string"&&HASH.test(x);
const validIdentity=x=>exact(x,["backend_id","namespace","scope","task_id","run_id","start_digest"])&&
 Object.entries(x).every(([k,v])=>typeof v==="string"&&(k==="start_digest"?HASH:ID).test(v));
const kinds=new Set(["REGISTER","RESERVE","HANDOFF","BROKER_RESPONSE","BROKER_POLICY_DENIED","ENDPOINT_RECEIVED","ENDPOINT_RETURN","ENDPOINT_DENIED","REVOKE","FENCE","DRAIN_UNRESOLVED","FINALIZE"]);
const terminal=k=>k==="REVOKE"||k==="FINALIZE";
export const same=isDeepStrictEqual;
export function publicKeyFrom(encoded){
 requireJournal(typeof encoded==="string"&&encoded.length<=180,"CHECKPOINT_KEY_INVALID");
 const bytes=Buffer.from(encoded,"base64");
 requireJournal(bytes.toString("base64")===encoded&&bytes.length<=128,"CHECKPOINT_KEY_INVALID");
 let key;try{key=createPublicKey({key:bytes,type:"spki",format:"der"});}catch{}
 requireJournal(key?.asymmetricKeyType==="ed25519"&&key.export({type:"spki",format:"der"}).equals(bytes),"CHECKPOINT_KEY_INVALID");
 return key;
}
export function publishImmutable(directory,name,bytes){
 const target=privateDirectory(directory);
 requireJournal(/^[a-z0-9.\-]+$(?![\s\S])/.test(name)&&!name.startsWith(".")&&bytes instanceof Uint8Array&&bytes.length<=24*1024,"CHECKPOINT_LIMIT");
 const tmp=join(target,".pending-"+randomBytes(12).toString("hex"));
 const fd=openSync(tmp,"wx",0o600);
 try{
  try{writeFileSync(fd,bytes);fsyncSync(fd);}finally{closeSync(fd);}
  linkSync(tmp,join(target,name)); // no overwrite
 }finally{unlinkSync(tmp);}
 const dir=openSync(target,"r");try{fsyncSync(dir);}finally{closeSync(dir);}
}
const nameFor=i=>String(i).padStart(4,"0")+".anchor";
function readJson(directory,name,max=MAX){
 const path=join(directory,name);
 requireJournal(privateFile(path,max),"HOLDOUT_UNAVAILABLE");
 return internalJson(readFileSync(path),max,"HOLDOUT_CORRUPT");
}
function expectedManifest(identity,approval,public_key){
 requireJournal(validIdentity(identity)&&approval?.startDigest===identity.start_digest&&approval?.runId===identity.run_id,"RUN_MISMATCH");
 publicKeyFrom(public_key);
 return {format:FORMAT,identity:structuredClone(identity),approval_digest:digest(jsonBytes(approval)),public_key};
}
function validAnchor(row,identity,i){
 return exact(row,["head","kind"])&&kinds.has(row.kind)&&
  exact(row.head,["identity","ordinal","root"])&&same(row.head.identity,identity)&&row.head.ordinal===i&&hash(row.head.root)&&
  (i===0?row.kind==="REGISTER":row.kind!=="REGISTER");
}
function validTransition(history,kind){
 if(terminal(history.at(-1)?.kind))return false;
 const fenced=history.some(row=>row.kind==="FENCE"),unresolved=history.some(row=>row.kind==="DRAIN_UNRESOLVED");
 if(kind==="FENCE")return !fenced;
 if(kind==="DRAIN_UNRESOLVED")return fenced&&!unresolved;
 if(kind==="FINALIZE")return fenced;
 if(kind==="REVOKE")return !fenced;
 if(fenced&&["RESERVE","HANDOFF","ENDPOINT_RECEIVED","BROKER_POLICY_DENIED"].includes(kind))return false;
 return true;
}
export function initializeFixtureHolder({directory,identity,approval,public_key}){
 const dir=privateDirectory(directory),manifest=expectedManifest(identity,approval,public_key);
 requireJournal(readdirSync(dir).length===0,"HOLDOUT_CONFLICT");
 publishImmutable(dir,"manifest.json",jsonBytes(manifest));
}
export function readFixtureHolder({directory,identity,approval,public_key}){
 const dir=privateDirectory(directory),manifest=expectedManifest(identity,approval,public_key);
 const files=readdirSync(dir);
 requireJournal(files.length<=MAX_EVENTS+2&&files.includes("manifest.json"),"HOLDOUT_UNAVAILABLE");
 requireJournal(same(readJson(dir,"manifest.json"),manifest),"HOLDOUT_MISMATCH");
 const anchors=files.filter(n=>/^\d{4}\.anchor$(?![\s\S])/.test(n)).sort();
 requireJournal(files.length===1+anchors.length+(files.includes("latest.json")?1:0),"HOLDOUT_CORRUPT");
 const history=[];
 for(let i=0;i<anchors.length;i++){
  requireJournal(anchors[i]===nameFor(i)&&i<MAX_EVENTS,"HOLDOUT_CORRUPT");
  const row=readJson(dir,anchors[i]);
  requireJournal(validAnchor(row,identity,i)&&validTransition(history,row.kind),"HOLDOUT_CORRUPT");
  history.push(row);
 }
 const latest=files.includes("latest.json")?readJson(dir,"latest.json"):null;
 if(latest)requireJournal(exact(latest,["id","head"])&&hash(latest.id)&&terminal(history.at(-1)?.kind)&&same(latest.head,history.at(-1).head),"HOLDOUT_CORRUPT");
 return {manifest,history,latest};
}
export function openFixtureHolder(config){
 config=structuredClone(config);readFixtureHolder(config);
 let poisoned=false;
 return Object.freeze({ack(head,kind){
  if(poisoned)return false;
  try{
   const {history,latest}=readFixtureHolder(config),row={head:structuredClone(head),kind};
   requireJournal(!latest&&history.length<MAX_EVENTS&&validTransition(history,row.kind)&&validAnchor(row,config.identity,history.length),"HOLDOUT_CONFLICT");
   publishImmutable(config.directory,nameFor(history.length),jsonBytes(row));
   return true;
  }catch{poisoned=true;return false;}
 }});
}
