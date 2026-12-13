// T4.2a offline cryptographic conformance only. Trusted-side configuration and
// resolver are supplied by the operator. No agent-facing API or authority grant.
import {createPublicKey,verify} from "node:crypto";
import {isDeepStrictEqual as same} from "node:util";
import {parseRecord,parseStandaloneSchema,validateContractRelations,validateStartLink,
 validateObservationStart,validateReceiptContext,LIMITS} from "#aisn/ams";
import {checkObjectBudget} from "#aisn/ams-object-boundary";
import {digest} from "../broker/journal/primitives.mjs";

const domain="AISN-AMS-EXACT-BYTES-0.1";
const json=x=>Buffer.from(JSON.stringify(x),"utf8");
const decoder=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true});
const fail=code=>{throw Object.assign(new Error(code),{code});};
const need=(ok,code)=>{if(!ok)fail(code);};
const exact=(x,keys)=>x!==null&&typeof x==="object"&&!Array.isArray(x)&&
 Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const registry=(a,b)=>a.backend_id===b.backend_id&&a.namespace===b.namespace;
const checked=checks=>{if(checks.length)fail(checks[0].code);};
function recordRef(ref){
 const p=parseStandaloneSchema("evidence-ref",ref);
 need(p.status==="VALID"&&p.value.kind==="RECORD","INVALID_REFERENCE");
 return p.value;
}
function rawRecord(bytes,kind){
 need(bytes.length<=LIMITS.textUnits*4,"SIZE_LIMIT");
 let raw;
 try{
  raw=JSON.parse(decoder.decode(bytes));
  // Existing fixture exact encoding. Reject duplicate keys, alternate escapes,
  // whitespace, BOM, and number normalization rather than signing reserialization.
  need(json(raw).equals(bytes),"MALFORMED_INPUT");
 }catch{fail("MALFORMED_INPUT");}
 const parsed=parseRecord(raw);
 if(parsed.status!=="VALID")fail(parsed.issues[0]?.code??"MALFORMED_INPUT");
 need(parsed.value.kind===kind,"MALFORMED_INPUT");
 return {raw,value:parsed.value};
}
function load(resolve,ref,max=LIMITS.payloadBytes){
 const r=recordRef(ref);
 let body;
 try{body=resolve(structuredClone(r));}catch{fail("EVIDENCE_UNAVAILABLE");}
 need(body instanceof Uint8Array,"EVIDENCE_UNAVAILABLE");
 need(body.byteLength<=max,"SIZE_LIMIT");
 const bytes=Buffer.from(body);
 need(digest(bytes)===r.content_digest,"RESULT_MISMATCH");
 return bytes;
}
function key(pin){
 need(typeof pin==="string"&&pin.length<=128,"WRONG_ISSUER");
 try{
  const der=Buffer.from(pin,"base64"),k=createPublicKey({key:der,format:"der",type:"spki"});
  need(der.toString("base64")===pin&&k.asymmetricKeyType==="ed25519"&&
   k.export({format:"der",type:"spki"}).equals(der),"WRONG_ISSUER");
  return k;
 }catch{fail("WRONG_ISSUER");}
}
// Candidate framing, not a ratified interoperable AMS signature specification.
// A fixed ordered tuple binds the signer, full reference and kind to original bytes.
export function candidateSigningBytes(envelope,bytes){
 const r=envelope.payload_ref,s=envelope.signer;
 return Buffer.concat([Buffer.from(domain+"\0"),json([envelope.algorithm,envelope.payload_kind,
  s.role,s.principal_id,s.key_id,r.kind,r.backend_id,r.namespace,r.source_id,r.opaque_id,
  r.content_digest,r.media_type,r.format_id,r.format_version]),Buffer.from([0]),Buffer.from(bytes)]);
}
function signed({resolve,reference,envelopeRef,kind,issuer,publicKey}){
 need(reference.media_type==="application/json"&&reference.format_id===kind.toLowerCase()&&
  envelopeRef.media_type==="application/json"&&envelopeRef.format_id==="signed-envelope"&&
  registry(reference,envelopeRef)&&reference.source_id===envelopeRef.source_id,"INVALID_REFERENCE");
 const bytes=load(resolve,reference,LIMITS.textUnits*4);
 const {value}=rawRecord(bytes,kind);
 const {value:env}=rawRecord(load(resolve,envelopeRef,LIMITS.textUnits*4),"SIGNED_ENVELOPE");
 need(env.payload_kind===kind&&same(env.payload_ref,reference),"INVALID_REFERENCE");
 need(same(env.signer,issuer)&&same(value.issuer,issuer),"WRONG_ISSUER");
 need(verify(null,candidateSigningBytes(env,bytes),publicKey,Buffer.from(env.signature_hex,"hex")),"UNVERIFIED_SOURCE");
 return value;
}
// Shared exact START verification for offline registry conformance.
function checkStartPins(t,resolve,registrar){
 const refs=[t.manifestRef,t.contractRef,t.startRef,t.startEnvelopeRef];
 refs.forEach(recordRef);
 need(refs.every(r=>registry(r,t.startRef)),"REGISTRY_MISMATCH");
 need(t.manifestRef.format_id==="module-manifest"&&t.contractRef.format_id==="task-contract"&&
  t.manifestRef.media_type==="application/json"&&t.contractRef.media_type==="application/json","INVALID_REFERENCE");
  const {value:manifest}=rawRecord(load(resolve,t.manifestRef,LIMITS.textUnits*4),"MODULE_MANIFEST");
  const {raw:contractRaw,value:contract}=rawRecord(load(resolve,t.contractRef,LIMITS.textUnits*4),"TASK_CONTRACT");
  checked(validateContractRelations(contract,manifest));
  const {contract_digest,...contractBody}=contractRaw;
  need(digest(json(contractBody))===contract_digest,"CONTRACT_MISMATCH");
  need(digest(json(contractRaw.input.value))===contract.input_digest,"INPUT_MISMATCH");
  need(registry(contract.registry,t.startRef),"REGISTRY_MISMATCH");
  const start=signed({resolve,reference:t.startRef,envelopeRef:t.startEnvelopeRef,
   kind:"START",issuer:contract.authorities.registrar,publicKey:registrar});
  checked(validateStartLink(start,contract));
  need(same(start.trust,contract.trust),"PROFILE_MISMATCH");
  // Historical Core contract_ref is the self-excluding commitment; owner additionally
  // pins the exact full contract bytes via contractRef. Do not equate the two hashes.
  need(same(start.contract_ref,{...t.contractRef,content_digest:contract_digest}),"CONTRACT_MISMATCH");
 return {start,contract};
}
export function verifyOfflineStart({trusted,resolve}={}){
 try{
  need(typeof resolve==="function"&&!checkObjectBudget(trusted)&&
   exact(trusted,["manifestRef","contractRef","startRef","startEnvelopeRef","registrarKey"]),"MALFORMED_INPUT");
  const t=structuredClone(trusted);
  const {start,contract}=checkStartPins(t,resolve,key(t.registrarKey));
  return {authority:"UNVERIFIED",status:"CRYPTO_BINDING_MATCH",code:null,start,contract};
 }catch(e){return {authority:"UNVERIFIED",status:"REJECTED_OR_UNAVAILABLE",
  code:typeof e?.code==="string"&&/^[A-Z_]{1,60}$/.test(e.code)?e.code:"MALFORMED_INPUT"};}
}
const unavailable=code=>({kind:"T4_OFFLINE_REFERENCE_CHECK",authority:"UNVERIFIED",verdict:"UNKNOWN",
 status:"REJECTED_OR_UNAVAILABLE",code,reference_checks:[]});
export function verifyOfflineReferences({trusted,resolve}={}){
 try{
  need(typeof resolve==="function"&&!checkObjectBudget(trusted),"MALFORMED_INPUT");
  need(exact(trusted,["manifestRef","contractRef","startRef","startEnvelopeRef","receiptRef",
   "receiptEnvelopeRef","expectedBinding","registrarKey","witnessKey"]),"MALFORMED_INPUT");
  // Snapshot all independently supplied pins before invoking the resolver.
  const t=structuredClone(trusted);
  const refs=[t.manifestRef,t.contractRef,t.startRef,t.startEnvelopeRef,t.receiptRef,t.receiptEnvelopeRef];
  refs.forEach(recordRef);
  need(refs.every(r=>registry(r,t.startRef)),"REGISTRY_MISMATCH");
  need(t.manifestRef.format_id==="module-manifest"&&t.contractRef.format_id==="task-contract"&&
   t.manifestRef.media_type==="application/json"&&t.contractRef.media_type==="application/json","INVALID_REFERENCE");
  const registrar=key(t.registrarKey),witness=key(t.witnessKey);
  need(t.registrarKey!==t.witnessKey,"WRONG_KEY_ROLE");
  const {start,contract}=checkStartPins(t,resolve,registrar);
  const receipt=signed({resolve,reference:t.receiptRef,envelopeRef:t.receiptEnvelopeRef,
   kind:"RECEIPT",issuer:contract.authorities.witness,publicKey:witness});
  need(same(receipt.binding,t.expectedBinding),"ATTEMPT_MISMATCH");
  checked(validateObservationStart(receipt,start,t.startRef.content_digest));
  checked(validateReceiptContext(receipt,contract,t.expectedBinding));
  need(t.receiptRef.source_id===receipt.source_id,"INVALID_REFERENCE");
  need(digest(json(receipt.result.value))===receipt.result.digest,"RESULT_MISMATCH");
  const related=[receipt.evidence_ref,receipt.provenance_ref,receipt.coverage_ref];
  const locators=new Map();
  for(const r of [...refs,...related]){
   const locator=JSON.stringify([r.backend_id,r.namespace,r.source_id,r.opaque_id]);
   need(!locators.has(locator)||same(locators.get(locator),r),"INVALID_REFERENCE");
   locators.set(locator,r);
  }
  for(const r of related){
   need(registry(r,t.startRef)&&r.source_id===receipt.source_id,"INVALID_REFERENCE");
   load(resolve,r,Math.min(LIMITS.payloadBytes,contract.budget.max_payload_bytes));
  }
  return {kind:"T4_OFFLINE_REFERENCE_CHECK",authority:"UNVERIFIED",verdict:"UNKNOWN",
   status:"CRYPTO_BINDING_MATCH",code:null,binding:structuredClone(receipt.binding),
   reference_checks:[...refs,...related].map(r=>structuredClone(r)),
   coverage:"UNPROVEN",effect:"UNPROVEN"};
 }catch(e){return unavailable(typeof e?.code==="string"&&/^[A-Z_]{1,60}$/.test(e.code)?e.code:"MALFORMED_INPUT");}
}
