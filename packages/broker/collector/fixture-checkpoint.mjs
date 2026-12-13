// Internal P1 checkpoint envelope, distinct profile from historical P0.
// Only trusted holder/signer/reader invoke these functions; no task verdict.
import {createPublicKey,sign,verify} from "node:crypto";
import {readFileSync,readdirSync} from "node:fs";
import {join,relative,sep} from "node:path";
import {privateDirectory,privateFile} from "../journal/storage-core.mjs";
import {digest,internalJson,jsonBytes,MAX_CHECKPOINT_BYTES,requireJournal} from "../journal/primitives.mjs";
import {readFixtureHolder,publicKeyFrom,publishImmutable,same} from "./fixture-holdout.mjs";
import {readFixtureJournal} from "./fixture-storage.mjs";

const FORMAT="AISN-P1-FIXTURE-CHECKPOINT-v1";
const HASH=/^[0-9a-f]{64}$(?![\s\S])/;
const hash=x=>typeof x==="string"&&HASH.test(x);
const exact=(x,keys)=>x!==null&&typeof x==="object"&&!Array.isArray(x)&&
 Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const signed=payload=>Buffer.concat([Buffer.from(FORMAT+"\0"),payload]);
const failure=e=>({authority:"UNVERIFIED",checkpoint_state:e?.code==="CHECKPOINT_STALE"?"STALE":"UNKNOWN",
 code:typeof e?.code==="string"&&/^[A-Z_]{1,60}$/.test(e.code)?e.code:"CHECKPOINT_UNAVAILABLE"});
function separate(...dirs){
 const paths=dirs.map(privateDirectory);
 for(let i=0;i<paths.length;i++)for(let j=i+1;j<paths.length;j++){
  const a=relative(paths[i],paths[j]),b=relative(paths[j],paths[i]);
  requireJournal(a.startsWith(".."+sep)&&b.startsWith(".."+sep),"UNSAFE_JOURNAL_PATH");
 }
}
function bytes64(value,max){
 requireJournal(typeof value==="string"&&value.length<=Math.ceil(max/3)*4,"CHECKPOINT_CORRUPT");
 const b=Buffer.from(value,"base64");
 requireJournal(b.length<=max&&b.toString("base64")===value,"CHECKPOINT_CORRUPT");
 return b;
}
function readArtifact(directory,id,public_key){
 requireJournal(hash(id),"EXPECTED_PIN_REQUIRED");
 const path=join(privateDirectory(directory),id+".checkpoint");
 requireJournal(privateFile(path,MAX_CHECKPOINT_BYTES),"CHECKPOINT_UNAVAILABLE");
 const artifact=readFileSync(path);
 requireJournal(digest(artifact)===id,"CHECKPOINT_CORRUPT");
 const envelope=internalJson(artifact,MAX_CHECKPOINT_BYTES,"CHECKPOINT_CORRUPT");
 requireJournal(exact(envelope,["payload","signature"]),"CHECKPOINT_CORRUPT");
 const payload=bytes64(envelope.payload,16*1024),sig=bytes64(envelope.signature,64),key=publicKeyFrom(public_key);
 requireJournal(sig.length===64&&verify(null,signed(payload),key,sig),"CHECKPOINT_SIGNATURE_INVALID");
 const s=internalJson(payload,16*1024,"CHECKPOINT_CORRUPT");
 requireJournal(exact(s,["format","signer_key_digest","approval_digest","anchor","summary","state"])&&
  s.format===FORMAT&&s.signer_key_digest===digest(key.export({type:"spki",format:"der"}))&&s.state==="REVOKED_SNAPSHOT",
  "CHECKPOINT_CORRUPT");
 return s;
}
function verifySnapshot(journal,holder,state,includeRecords=false){
 const last=state.history.at(-1);
 requireJournal(["REVOKE","FINALIZE"].includes(last?.kind),"JOURNAL_UNFINISHED");
 requireJournal(same(journal.identity,holder.identity)&&same(journal.approval,holder.approval),"RUN_MISMATCH");
 const snapshot=readFixtureJournal({...journal,expected:last.head,expectedHistory:state.history},includeRecords);
 requireJournal(snapshot.summary.revoked&&snapshot.integrity==="PIN_MATCH","JOURNAL_UNFINISHED");
 return snapshot;
}
function statementFor(snapshot,state){
 return {format:FORMAT,signer_key_digest:digest(Buffer.from(state.manifest.public_key,"base64")),
  approval_digest:state.manifest.approval_digest,anchor:snapshot.head,summary:snapshot.summary,state:"REVOKED_SNAPSHOT"};
}
// Operator provides a closed writer or consistent private snapshot. Never hot-copy a live SQLite file.
// Publication is one-shot. Orphan artifacts after interruption are not re-signed or silently adopted.
export function signFixtureArtifact({journal,holder,directory,privateKey}){
 try{
  separate(journal.directory,holder.directory,directory);
  const state=readFixtureHolder(holder);
  requireJournal(!state.latest&&readdirSync(directory).length===0,"HOLDOUT_CONFLICT");
  requireJournal(privateKey?.type==="private"&&privateKey.asymmetricKeyType==="ed25519","CHECKPOINT_KEY_INVALID");
  const key=createPublicKey(privateKey).export({type:"spki",format:"der"});
  requireJournal(key.toString("base64")===state.manifest.public_key,"CHECKPOINT_KEY_INVALID");
  const snapshot=verifySnapshot(journal,holder,state),statement=statementFor(snapshot,state);
  const payload=jsonBytes(statement);
  requireJournal(payload.length<=16*1024,"CHECKPOINT_LIMIT");
  const artifact=jsonBytes({payload:payload.toString("base64"),signature:sign(null,signed(payload),privateKey).toString("base64")});
  requireJournal(artifact.length<=MAX_CHECKPOINT_BYTES,"CHECKPOINT_LIMIT");
  const id=digest(artifact);
  publishImmutable(directory,id+".checkpoint",artifact);
  requireJournal(same(readArtifact(directory,id,state.manifest.public_key),statement),"CHECKPOINT_DATA_MISMATCH");
  // The signer cannot assert CURRENT; independent holder publishes the latest pin.
  return {authority:"UNVERIFIED",integrity:"SEALED",checkpoint_state:"UNKNOWN",id,head:snapshot.head,summary:snapshot.summary};
 }catch(e){return failure(e);}
}
// Holder uses its own original history and a separately delivered consistent snapshot/artifact.
// No private key required; any signed statement inconsistent with the full history is rejected.
export function publishFixtureLatest({journal,holder,directory,id}){
 try{
  separate(journal.directory,holder.directory,directory);
  const state=readFixtureHolder(holder);
  requireJournal(!state.latest,"HOLDOUT_CONFLICT");
  const snapshot=verifySnapshot(journal,holder,state),statement=statementFor(snapshot,state);
  requireJournal(same(readArtifact(directory,id,state.manifest.public_key),statement),"CHECKPOINT_DATA_MISMATCH");
  const fresh=readFixtureHolder(holder);
  requireJournal(!fresh.latest&&same(fresh.history,state.history)&&same(fresh.manifest,state.manifest),"HOLDOUT_CONFLICT");
  publishImmutable(holder.directory,"latest.json",jsonBytes({id,head:snapshot.head}));
  return {authority:"UNVERIFIED",integrity:"SEALED",checkpoint_state:"CURRENT",id,head:snapshot.head,summary:snapshot.summary};
 }catch(e){return failure(e);}
}
// Compatibility path for same-owner B4a tests. Protected B4b calls the two stages separately.
export function sealFixtureCheckpoint(request){
 const result=signFixtureArtifact(request);
 if(result.integrity!=="SEALED")return result;
 return publishFixtureLatest({...request,id:result.id});
}
// Trusted expectedId must be supplied outside the data bundle. The holder is a separate trusted
// directory; a full rollback of both the holder and external expectation is outside this model.
export function resolveFixtureCheckpoint({journal,holder,directory,expectedId},includeRecords=false){
 try{
  requireJournal(hash(expectedId),"EXPECTED_PIN_REQUIRED");
  separate(journal.directory,holder.directory,directory);
  const state=readFixtureHolder(holder);
  requireJournal(state.latest,"HOLDOUT_UNAVAILABLE");
  requireJournal(state.latest.id===expectedId,"CHECKPOINT_STALE");
  const snapshot=verifySnapshot(journal,holder,state,includeRecords);
  const statement=readArtifact(directory,expectedId,state.manifest.public_key);
  requireJournal(same(statement,statementFor(snapshot,state))&&same(state.latest.head,snapshot.head),"CHECKPOINT_DATA_MISMATCH");
  return {authority:"UNVERIFIED",integrity:"PIN_MATCH",checkpoint_state:"CURRENT",id:expectedId,head:snapshot.head,summary:snapshot.summary,refs:snapshot.refs,...(includeRecords?{records:snapshot.records,timeline:snapshot.timeline}:{})};
 }catch(e){return failure(e);}
}
