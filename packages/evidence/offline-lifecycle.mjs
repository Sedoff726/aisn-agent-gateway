// T4.3a: immutable local synthetic lifecycle. No AMS COMMIT/VERDICT is issued.
// Operator supplies pins and quiescent reader parameters; never agent callable.
import {verify} from "node:crypto";
import {closeSync,fsyncSync,fstatSync,lstatSync,openSync,readFileSync,readdirSync,unlinkSync} from "node:fs";
import {join} from "node:path";
import {isDeepStrictEqual as same} from "node:util";
import {parseRecord} from "#aisn/ams";
import {checkObjectBudget} from "#aisn/ams-object-boundary";
import {digest,internalJson,jsonBytes} from "../broker/journal/primitives.mjs";
import {privateDirectory,privateFile} from "../broker/journal/storage-core.mjs";
import {publicKeyFrom,publishImmutable} from "../broker/collector/fixture-holdout.mjs";
import {verifyOfflineStart} from "./reference-verification.mjs";

const MAX=24*1024,MAX_PART=16*1024;
const LOCK=".writer.lock";
const START="start.json",SLOTS=["0000.candidate","0001.candidate","0002.candidate","0003.candidate"];
const FORMAT="AISN-T43A-OFFLINE-CANDIDATE-v1";
const DOMAIN=Buffer.from(FORMAT+"\0");
const REF_KEYS=["manifestRef","contractRef","startRef","startEnvelopeRef"];
const HASH=/^[0-9a-f]{64}$/;
const exact=(x,keys)=>x!==null&&typeof x==="object"&&!Array.isArray(x)&&
 Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const need=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
const hash=x=>typeof x==="string"&&x.length===64&&HASH.test(x);
const timestamp=x=>typeof x==="string"&&x.length===24&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString()===x;
const codeOf=e=>typeof e?.code==="string"&&/^[A-Z_]{1,60}$/.test(e.code)?e.code:"EVIDENCE_UNAVAILABLE";
const failure=(code,checkpoint_state="UNKNOWN")=>({authority:"UNVERIFIED",verdict:"UNKNOWN",status:"NOT_RESOLVED",
 lifecycle:null,checkpoint_state,code,candidate_digests:[]});
function parse(bytes,max=MAX){return internalJson(bytes,max,"MALFORMED_INPUT");}
function encoded(bytes){return Buffer.from(bytes).toString("base64");}
function decode(x){
 need(typeof x==="string"&&x.length<=Math.ceil(MAX_PART/3)*4,"SIZE_LIMIT");
 const b=Buffer.from(x,"base64");
 need(b.length<=MAX_PART&&encoded(b)===x,"MALFORMED_INPUT");return b;
}
function config(input){
 need(!checkObjectBudget(input)&&exact(input,["directory","trusted","handle","candidateKey"])&&
  exact(input.trusted,[...REF_KEYS,"registrarKey"]),"MALFORMED_INPUT");
 const c=structuredClone(input);
 privateDirectory(c.directory);
 const h=parseRecord(c.handle);
 need(h.status==="VALID"&&h.value.kind==="TASK_HANDLE","MALFORMED_INPUT");
 const k=publicKeyFrom(c.candidateKey);
 publicKeyFrom(c.trusted.registrarKey);
 need(c.candidateKey!==c.trusted.registrarKey,"WRONG_KEY_ROLE");
 need(c.handle.start_digest===c.trusted.startRef?.content_digest,"START_MISMATCH");
 return {c,k};
}
function load(directory,name){
 const path=join(directory,name);
 need(privateFile(path,MAX),"EVIDENCE_UNAVAILABLE");
 const bytes=readFileSync(path);need(bytes.length<=MAX,"SIZE_LIMIT");return bytes;
}
function pins(c){return {trusted:c.trusted,handle:c.handle,candidateKey:c.candidateKey};}
function startCheck(c,packet){
 const p=parse(packet);
 need(exact(p,["format","pins","records"])&&p.format==="AISN-T43A-START-v1"&&Array.isArray(p.records)&&p.records.length===4,"MALFORMED_INPUT");
 need(same(p.pins,pins(c)),"PIN_MISMATCH");
 const refs=REF_KEYS.map(k=>c.trusted[k]);
 const loc=r=>JSON.stringify([r.backend_id,r.namespace,r.source_id,r.opaque_id]);
 need(new Set(refs.map(loc)).size===refs.length,"INVALID_REFERENCE");
 const values=p.records.map(decode);
 const result=verifyOfflineStart({trusted:c.trusted,resolve:r=>{
  const i=refs.findIndex(x=>same(x,r));return i===-1?undefined:Buffer.from(values[i]);
 }});
 need(result.status==="CRYPTO_BINDING_MATCH",result.code??"START_MISMATCH");
 const {start}=result;
 need(c.handle.registry.backend_id===start.registry.backend_id&&c.handle.registry.namespace===start.registry.namespace&&
  ["scope","task_id","run_id"].every(k=>c.handle[k]===start.binding[k]),"START_MISMATCH");
 return start;
}
// Exposed only as deterministic signing frame for external synthetic test signer.
export function offlineCandidateSigningBytes(payload){
 need(payload instanceof Uint8Array&&payload.length<=MAX_PART,"SIZE_LIMIT");
 return Buffer.concat([DOMAIN,Buffer.from(payload)]);
}
function candidateCheck(c,k,start,packet){
 const p=parse(packet);
 need(exact(p,["payload","signature_hex","assessment"])&&typeof p.signature_hex==="string"&&
  p.signature_hex.length===128&&/^[0-9a-f]{128}$/.test(p.signature_hex),"MALFORMED_INPUT");
 const bytes=decode(p.payload),a=decode(p.assessment),v=parse(bytes,MAX_PART),assessment=parse(a,MAX_PART);
 need(verify(null,offlineCandidateSigningBytes(bytes),k,Buffer.from(p.signature_hex,"hex")),"UNVERIFIED_SOURCE");
 need(exact(v,["format","authority","start_ref","handle","issuer","assessment_digest","committed_at"])&&
  v.format===FORMAT&&v.authority==="UNVERIFIED"&&same(v.start_ref,c.trusted.startRef)&&same(v.handle,c.handle)&&
  same(v.issuer,start.authorities.verifier),"START_MISMATCH");
 need(timestamp(v.committed_at)&&Date.parse(v.committed_at)>=Date.parse(start.registered_at),"UNSAFE_RANGE");
 need(hash(v.assessment_digest)&&digest(a)===v.assessment_digest,"RESULT_MISMATCH");
 // Synthetic signed assessments are stored as bytes, not certified semantics.
 // Signer admission and independently resolved canonical results are later gates.
 need(!checkObjectBudget(assessment)&&assessment.kind==="T4_OFFLINE_ASSESSMENT"&&assessment.authority==="UNVERIFIED"&&
  assessment.verdict==="UNKNOWN"&&assessment.semantic_outcome==="UNKNOWN","UNVERIFIED_SOURCE");
 // Mode is derived from signed assessment bytes, never a caller-selected slot.
 const declaration=assessment.offline_evaluation?.evaluation_mode;
 need(declaration===undefined||["CANONICAL","DIAGNOSTIC"].includes(declaration),"MALFORMED_INPUT");
 const mode=declaration==="DIAGNOSTIC"?"DIAGNOSTIC":"CANONICAL";
 return {digest:digest(packet),committed_at:v.committed_at,payload:bytes,assessment:a,mode};
}
// All cooperating writers acquire an exclusive, durable directory-local lock.
// An interrupted writer leaves a visible fence; never steal or auto-repair it.
// This is an offline private-directory protocol, not a distributed lock.
function syncDirectory(directory){
 const fd=openSync(directory,"r");try{fsyncSync(fd);}finally{closeSync(fd);}
}
function withWriter(c,work){
 const path=join(c.directory,LOCK);
 let fd;
 try{fd=openSync(path,"wx",0o600);}catch(e){
  if(e.code==="EEXIST")need(false,"RECONCILIATION_REQUIRED");
  throw e;
 }
 let owner,safeToRelease=false;
 try{
  owner=fstatSync(fd);
  fsyncSync(fd);syncDirectory(c.directory);
  safeToRelease=true;
  return work((name,bytes)=>{
   // An uncertain publication must keep the fence, not advertise a new pin.
   safeToRelease=false;
   publishImmutable(c.directory,name,bytes);
   safeToRelease=true;
  });
 }finally{
  closeSync(fd);
  if(safeToRelease){
   const lock=lstatSync(path);
   need(lock.dev===owner.dev&&lock.ino===owner.ino,"REGISTRY_UNAVAILABLE");
   unlinkSync(path);syncDirectory(c.directory);
  }
 }
}
function registryNames(c,writer){
 const names=readdirSync(c.directory).sort();
 if(writer){
  need(names.includes(LOCK)&&privateFile(join(c.directory,LOCK),0),"REGISTRY_UNAVAILABLE");
  return names.filter(n=>n!==LOCK);
 }
 need(!names.includes(LOCK),"RECONCILIATION_REQUIRED");
 return names;
}
function statePin(startDigest,candidates){
 return digest(jsonBytes({format:"AISN-T43A-STATE-v1",start:startDigest,candidates:candidates.map(x=>x.digest)}));
}
function state(c,k,writer=false){
 const names=registryNames(c,writer);
 need(names.includes(START)&&names.length<=1+SLOTS.length&&names.every(n=>n===START||SLOTS.includes(n))&&
  SLOTS.every((n,i)=>!names.includes(n)||i===0||names.includes(SLOTS[i-1])),"REGISTRY_UNAVAILABLE");
 const packet=load(c.directory,START),start=startCheck(c,packet);
 const candidates=SLOTS.filter(n=>names.includes(n)).map(n=>candidateCheck(c,k,start,load(c.directory,n)));
 need(new Set(candidates.map(x=>x.digest)).size===candidates.length&&
  ["CANONICAL","DIAGNOSTIC"].every(mode=>candidates.filter(x=>x.mode===mode).length<=2),"REGISTRY_CONFLICT");
 need(same(registryNames(c,writer),names),"REGISTRY_UNAVAILABLE");
 const startDigest=digest(packet),pin=statePin(startDigest,candidates);
 return {start,startDigest,candidates,pin};
}
function caught(e){
 const code=codeOf(e);
 return failure(code,code==="RECONCILIATION_REQUIRED"?"RECONCILIATION_REQUIRED":"UNKNOWN");
}
function proposal(status,s){return {authority:"UNVERIFIED",verdict:"UNKNOWN",status,
 proposed_pin:s.pin,candidate_digests:s.candidates.map(x=>x.digest)};}

// One immutable START per pre-created private directory. No repair or deletion.
export function initializeOfflineRegistry(input,resolve){
 try{
  const {c,k}=config(input);
  need(typeof resolve==="function","MALFORMED_INPUT");
  const values=REF_KEYS.map(n=>{
   const b=resolve(structuredClone(c.trusted[n]));
   need(b instanceof Uint8Array&&b.byteLength<=MAX_PART,"EVIDENCE_UNAVAILABLE");
   return encoded(b);
  });
  const packet=jsonBytes({format:"AISN-T43A-START-v1",pins:pins(c),records:values});
  need(packet.length<=MAX,"SIZE_LIMIT");startCheck(c,packet);
  return withWriter(c,publish=>{
   if(registryNames(c,true).length){
    const s=state(c,k,true);
    need(load(c.directory,START).equals(packet),"REGISTRY_CONFLICT");
    return proposal("EXACT_RETRY",s);
   }
   publish(START,packet);
   return proposal("START_STORED",state(c,k,true));
  });
 }catch(e){return caught(e);}
}
// expectedPin comes from operator-side independent state, not the writer.
// No automatic retry after uncertain publish/ACK or stale pin.
export function storeOfflineCandidate(input,expectedPin,packet,retryOnly=false){
 try{
  const {c,k}=config(input);
  need(hash(expectedPin)&&packet instanceof Uint8Array&&packet.byteLength<=MAX&&typeof retryOnly==="boolean","MALFORMED_INPUT");
  const copy=Buffer.from(packet);
  return withWriter(c,publish=>{
   const s=state(c,k,true);
   if(s.pin!==expectedPin)return failure("PIN_MISMATCH","STALE");
   const next=candidateCheck(c,k,s.start,copy);
   if(s.candidates.some(x=>x.digest===next.digest))return proposal("EXACT_RETRY",s);
   need(!retryOnly,"EVIDENCE_UNAVAILABLE");
   need(s.candidates.filter(x=>x.mode===next.mode).length<2&&s.candidates.length<SLOTS.length,"REGISTRY_LIMIT");
   // Exclusive hard link and fsync: no overwrite, even if a publisher violates the lock.
   publish(SLOTS[s.candidates.length],copy);
   const updated=state(c,k,true);
   need(updated.candidates.some(x=>x.digest===next.digest),"REGISTRY_UNAVAILABLE");
   return proposal(updated.candidates.filter(x=>x.mode===next.mode).length===1?"CANDIDATE_STORED":"CONFLICT_STORED",updated);
  });
 }catch(e){return caught(e);}
}
// Holder-only read-only reconciliation. The holder supplies its independently
// retained prior pin. A valid extension MUST contain that exact ordered prefix;
// an arbitrary fresh state (including rollback) is never adopted. The holder
// must retain the returned pin separately before authorizing a new write;
// the original writer's response is not a trusted latest checkpoint.
export function reconcileOfflineCheckpoint(input,retainedPin){
 try{
  const {c,k}=config(input);need(hash(retainedPin),"MALFORMED_INPUT");
  const s=state(c,k);
  const prefix=Array.from({length:s.candidates.length+1},(_,i)=>statePin(s.startDigest,s.candidates.slice(0,i)));
  need(prefix.includes(retainedPin),"REGISTRY_CONFLICT");
  return {...proposal("CHECKPOINT_RECONCILED",s),previous_pin:retainedPin,
   checkpoint_state:s.pin===retainedPin?"UNCHANGED":"EXTENSION"};
 }catch(e){return caught(e);}
}
// Read-only independent lookup. Pin is externally supplied; a writer's proposal
// is not evidence that the holder has independently accepted the snapshot.
export function resolveOfflineLifecycle(input,expectedPin,checkedAt,includeInternal=false,mode="CANONICAL"){
 try{
  const {c,k}=config(input);need(hash(expectedPin)&&timestamp(checkedAt),"MALFORMED_INPUT");
  const s=state(c,k);
  if(s.pin!==expectedPin)return failure("PIN_MISMATCH","STALE");
  need(Date.parse(checkedAt)>=Date.parse(s.start.registered_at)&&
   s.candidates.every(x=>Date.parse(checkedAt)>=Date.parse(x.committed_at)),"UNSAFE_RANGE");
  need(["CANONICAL","DIAGNOSTIC"].includes(mode),"MALFORMED_INPUT");
  const selected=s.candidates.filter(x=>x.mode===mode);
  const lifecycle=selected.length>1?"CONFLICT":selected.length===1?"COMMITTED":
   Date.parse(checkedAt)>=Date.parse(s.start.deadline)?"TIMEOUT":"STARTED";
  return {authority:"UNVERIFIED",verdict:"UNKNOWN",status:"OFFLINE_PIN_MATCH",lifecycle,
   checkpoint_state:"PIN_MATCH",code:null,candidate_digests:selected.map(x=>x.digest),
   handle:structuredClone(c.handle),deadline:s.start.deadline,checked_at:checkedAt,
   ...(includeInternal===true?{verified_start:structuredClone(s.start),
    ...(lifecycle==="COMMITTED"?{candidate:{payload:Buffer.from(selected[0].payload),
     assessment:Buffer.from(selected[0].assessment)}}:{})}:{})};
 }catch(e){return caught(e);}
}
