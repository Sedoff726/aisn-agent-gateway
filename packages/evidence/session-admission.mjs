// T4.4-prep VIG-B: synthetic trusted-side signing gate. No runtime authority.
import {createPublicKey,sign,verify,KeyObject} from "node:crypto";
import {readdirSync} from "node:fs";
import {digest,internalJson,jsonBytes} from "../broker/journal/primitives.mjs";
import {privateDirectory} from "../broker/journal/storage-core.mjs";
import {publicKeyFrom,publishImmutable} from "../broker/collector/fixture-holdout.mjs";
import {verifyArtifactAdmission} from "./artifact-admission.mjs";
import {prepareOfflineEvaluation} from "./offline-evaluation-lifecycle.mjs";
import {resolveOfflineLifecycle,offlineCandidateSigningBytes} from "./offline-lifecycle.mjs";
const FORMAT="AISN-T44B-OFFLINE-SESSION-v2",BINDING="AISN-T44B-OFFLINE-BINDING-v2";
const MAX=24*1024,PART=16*1024,APPROVAL=4096;
const fields=["format","authority","evaluation_mode","session_id","artifact_digest","owner_uid","owner_key","candidate_key",
 "registry_pin","start_digest","checkpoint_id","policy_digest","capsule_digest","payload_digest","assessment_digest","committed_at"];
const exact=(x,k)=>x!==null&&typeof x==="object"&&!Array.isArray(x)&&Object.keys(x).length===k.length&&k.every(n=>Object.hasOwn(x,n));
const hex=(s,n)=>typeof s==="string"&&s.length===n&&/^[0-9a-f]+$/.test(s);
const need=(v,code)=>{if(!v)throw Object.assign(Error(code),{vigCode:code});};
const fail=e=>({status:"DENIED",canonical_result_ready:false,authority:"UNVERIFIED",verdict:"UNKNOWN",runtimeAdmission:"NOT_RUN",
 code:e?.vigCode??"SESSION_UNAVAILABLE"});
const frame=(domain,b)=>Buffer.concat([Buffer.from(domain+"\0"),Buffer.from(b)]);
function bytes(b,max){need(b instanceof Uint8Array&&b.byteLength<=max,"SIZE_LIMIT");return Buffer.from(b);}
function sig(k,domain,b,s){need(hex(s,128)&&verify(null,frame(domain,b),publicKeyFrom(k),Buffer.from(s,"hex")),"SIGNATURE_MISMATCH");}
const time=s=>typeof s==="string"&&s.length===24&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s;
export function sessionApprovalSigningBytes(b){return frame(FORMAT,bytes(b,APPROVAL));}
function parseApproval(b){
 const a=internalJson(b,APPROVAL);
 need(exact(a,fields)&&a.format===FORMAT&&a.authority==="UNVERIFIED"&&["CANONICAL","DIAGNOSTIC"].includes(a.evaluation_mode)&&
  ["session_id","artifact_digest","registry_pin","start_digest","checkpoint_id","policy_digest",
   "capsule_digest","payload_digest","assessment_digest"].every(k=>hex(a[k],64))&&
  Number.isSafeInteger(a.owner_uid)&&a.owner_uid>=0&&a.owner_uid<=4294967294&&time(a.committed_at)&&
  a.owner_key!==a.candidate_key,"INVALID_APPROVAL");
 publicKeyFrom(a.owner_key);publicKeyFrom(a.candidate_key);return a;
}
function compute({artifact,evaluation,expectedRegistryPin,committedAt,sessionId}){
 need(hex(sessionId,64)&&hex(expectedRegistryPin,64)&&time(committedAt),"INVALID_SESSION");
 // The resolver supplies bytes, not signing inputs or admission decisions.
 const a=structuredClone(artifact),{resolve,...data}=evaluation;
 const e={...structuredClone(data),resolve};
 need(verifyArtifactAdmission(a).status==="OFFLINE_ARTIFACT_PIN_MATCH","ARTIFACT_DENIED");
 const owner=a.ownerPublicKey,candidate=e.registry.candidateKey;
 const roles=[candidate,e.registry.trusted.registrarKey,e.checkpoint.holder.public_key,...e.proofs.map(p=>p.trusted.witnessKey)];
 need(!roles.includes(owner)&&e.resultEvidence?.receiverKey!==owner&&e.independentDispatch?.observerKey!==owner,"WRONG_KEY_ROLE");
 const life=resolveOfflineLifecycle(e.registry,expectedRegistryPin,committedAt,false,e.evaluationMode??"CANONICAL");
 need(life.status==="OFFLINE_PIN_MATCH",life.code??"REGISTRY_UNAVAILABLE");
 need(["STARTED","TIMEOUT"].includes(life.lifecycle),"REGISTRY_NOT_EMPTY");
 const p=prepareOfflineEvaluation(e,expectedRegistryPin,committedAt);
 need((p.evaluation_mode==="CANONICAL"&&p.status==="OFFLINE_SIGNING_INPUT"&&p.canonical_result_ready===true||
  p.evaluation_mode==="DIAGNOSTIC"&&p.status==="OFFLINE_DIAGNOSTIC_SIGNING_INPUT"&&p.canonical_result_ready===false)&&p.authority==="UNVERIFIED"&&p.verdict==="UNKNOWN","EVALUATION_DENIED");
 const approval=jsonBytes({format:FORMAT,authority:"UNVERIFIED",evaluation_mode:p.evaluation_mode,session_id:sessionId,artifact_digest:a.expectedManifestDigest,
  owner_uid:a.ownerUid,owner_key:owner,candidate_key:candidate,registry_pin:expectedRegistryPin,
  start_digest:e.registry.handle.start_digest,checkpoint_id:e.checkpoint.expectedId,policy_digest:digest(e.sourcePolicyBytes),
  capsule_digest:p.capsule_digest,payload_digest:digest(p.payload),assessment_digest:digest(p.assessment),committed_at:committedAt});
 parseApproval(approval);
 return {approval,p};
}
// Trusted owner planning API; no key, no consumption or publication.
export function prepareSessionApproval(input){
 try{const {approval,p}=compute(input);return {status:p.evaluation_mode==="DIAGNOSTIC"?"OFFLINE_DIAGNOSTIC_APPROVAL_INPUT":"OFFLINE_APPROVAL_INPUT",
  evaluation_mode:p.evaluation_mode,canonical_result_ready:p.canonical_result_ready,authority:"UNVERIFIED",verdict:"UNKNOWN",
  runtimeAdmission:"NOT_RUN",approval,approvalDigest:digest(approval)};}catch(e){return fail(e);}
}
function approved({approvalBytes,approvalSignature,expectedApprovalDigest,ownerPublicKey,candidatePublicKey}){
 const b=bytes(approvalBytes,APPROVAL);
 need(hex(expectedApprovalDigest,64)&&digest(b)===expectedApprovalDigest,"APPROVAL_PIN_MISMATCH");
 const a=parseApproval(b);
 need(a.owner_key===ownerPublicKey&&a.candidate_key===candidatePublicKey,"WRONG_KEY_ROLE");
 sig(ownerPublicKey,FORMAT,b,approvalSignature);
 return {b,a};
}
function bindingBytes(approvalDigest,packetDigest){
 return jsonBytes({format:BINDING,authority:"UNVERIFIED",approval_digest:approvalDigest,packet_digest:packetDigest});
}
// signer-only function. Private KeyObject must be a synthetic per-run test key.
// The caller is the trusted supervisor, NOT an agent or an RPC peer.
export function signAdmittedSession({session,approvalBytes,approvalSignature,expectedApprovalDigest,
 consumptionDirectory,privateKey}={}){
 try{
  const owner=session.artifact.ownerPublicKey,candidate=session.evaluation.registry.candidateKey;
  const {b}=approved({approvalBytes,approvalSignature,expectedApprovalDigest,ownerPublicKey:owner,candidatePublicKey:candidate});
  need(privateKey instanceof KeyObject&&privateKey.type==="private"&&privateKey.asymmetricKeyType==="ed25519"&&
   createPublicKey(privateKey).export({format:"der",type:"spki"}).toString("base64")===candidate,"WRONG_SIGNER");
  const dir=privateDirectory(consumptionDirectory);
  need(readdirSync(dir).length===0,"SESSION_CONSUMED_OR_UNAVAILABLE");
  const {approval,p}=compute(session);
  need(approval.equals(b),"SESSION_BINDING_MISMATCH");
  // Exclusive durable consumption BEFORE any private-key signature. One fixed
  // directory per run, provisioned and retained by trusted supervisor.
  // Never reuse, reset, auto-retry or repair after uncertain write/ACK.
  publishImmutable(dir,"consumed.json",jsonBytes({format:FORMAT,approval_digest:expectedApprovalDigest}));
  const packet=jsonBytes({payload:p.payload.toString("base64"),
   signature_hex:sign(null,p.signing_bytes,privateKey).toString("hex"),assessment:p.assessment.toString("base64")});
  need(packet.length<=MAX,"SIZE_LIMIT");
  const binding=bindingBytes(expectedApprovalDigest,digest(packet));
  return {status:p.evaluation_mode==="DIAGNOSTIC"?"OFFLINE_DIAGNOSTIC_SESSION_SIGNED":"OFFLINE_SESSION_SIGNED",
   evaluation_mode:p.evaluation_mode,canonical_result_ready:p.canonical_result_ready,authority:"UNVERIFIED",verdict:"UNKNOWN",runtimeAdmission:"NOT_RUN",
   packet,bindingSignature:sign(null,frame(BINDING,binding),privateKey).toString("hex")};
 }catch(e){return fail(e);}
}
function part(s){
 need(typeof s==="string"&&s.length<=Math.ceil(PART/3)*4,"SIZE_LIMIT");
 const b=Buffer.from(s,"base64");need(b.length<=PART&&b.toString("base64")===s,"INVALID_PACKET");return b;
}
// Independent reader signature/binding check. The owner pin is retained
// outside the candidate writer. T4.3b semantic replay remains mandatory.
export function verifySessionBinding({approvalBytes,approvalSignature,expectedApprovalDigest,ownerPublicKey,
 candidatePublicKey,packet,bindingSignature}={}){
 try{
  const {a}=approved({approvalBytes,approvalSignature,expectedApprovalDigest,ownerPublicKey,candidatePublicKey});
  const raw=bytes(packet,MAX),p=internalJson(raw,MAX);
  need(exact(p,["payload","signature_hex","assessment"]),"INVALID_PACKET");
  const payload=part(p.payload),assessment=part(p.assessment);
  need(digest(payload)===a.payload_digest&&digest(assessment)===a.assessment_digest,"SESSION_BINDING_MISMATCH");
  const k=publicKeyFrom(candidatePublicKey);
  need(hex(p.signature_hex,128)&&verify(null,offlineCandidateSigningBytes(payload),k,Buffer.from(p.signature_hex,"hex")),"SIGNATURE_MISMATCH");
  sig(candidatePublicKey,BINDING,bindingBytes(expectedApprovalDigest,digest(raw)),bindingSignature);
  const assessmentBody=internalJson(assessment,PART);
  need(assessmentBody.offline_evaluation?.evaluation_mode===a.evaluation_mode&&
   assessmentBody.offline_evaluation.canonical_result_ready===(a.evaluation_mode==="CANONICAL"),"SESSION_BINDING_MISMATCH");
  return {status:a.evaluation_mode==="DIAGNOSTIC"?"OFFLINE_DIAGNOSTIC_SESSION_BINDING_MATCH":"OFFLINE_SESSION_BINDING_MATCH",
   evaluation_mode:a.evaluation_mode,canonical_result_ready:false,semantic_replay:"NOT_RUN",authority:"UNVERIFIED",verdict:"UNKNOWN",runtimeAdmission:"NOT_RUN",
   approvalDigest:expectedApprovalDigest,packetDigest:digest(raw),capsuleDigest:a.capsule_digest};
 }catch(e){return fail(e);}
}
