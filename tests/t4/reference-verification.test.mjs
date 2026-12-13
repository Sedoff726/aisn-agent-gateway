import test from "node:test";
import assert from "node:assert/strict";
import {generateKeyPairSync,sign} from "node:crypto";
import {neutralFixture,solanaFixture,ref} from "../ams/fixtures.mjs";
import {digest} from "../../packages/broker/journal/primitives.mjs";
import {candidateSigningBytes,verifyOfflineReferences} from "../../packages/evidence/reference-verification.mjs";

const json=x=>Buffer.from(JSON.stringify(x));
const key=()=>generateKeyPairSync("ed25519");
const pin=k=>k.publicKey.export({type:"spki",format:"der"}).toString("base64");
const id=r=>JSON.stringify([r.kind,r.backend_id,r.namespace,r.source_id,r.opaque_id,r.content_digest,r.media_type,r.format_id,r.format_version]);
function setup(fixture=neutralFixture()){
 const f=structuredClone(fixture),store=new Map(),registrar=key(),witness=key();
 function add(r,body){const updated={...r,content_digest:digest(body)};store.set(id(updated),Buffer.from(body));return updated;}
 function seal(r,body,issuer,k,kind,transform=x=>x){
  const payloadRef=add(r,body);
  const envelope=transform({kind:"SIGNED_ENVELOPE",schema_version:"ams/0.1",
   domain:"AISN-AMS-EXACT-BYTES-0.1",algorithm:"ED25519",payload_ref:payloadRef,
   payload_kind:kind,signer:issuer,signature_hex:"00".repeat(64)});
  envelope.signature_hex=sign(null,candidateSigningBytes(envelope,body),k.privateKey).toString("hex");
  return [payloadRef,add(ref(r.opaque_id+".envelope",undefined,"signed-envelope"),json(envelope))];
 }
 const manifestRef=add(ref("manifest",undefined,"module-manifest"),json(f.manifest));
 const contractRef=add(f.start.contract_ref,json(f.contract));
 const [startRef,startEnvelopeRef]=seal(ref("start",undefined,"start"),json(f.start),f.start.issuer,registrar,"START");
 f.receipt.evidence_ref=add(f.receipt.evidence_ref,json(f.receipt.result.value));
 f.receipt.provenance_ref=add(f.receipt.provenance_ref,json({synthetic:"provenance"}));
 f.receipt.coverage_ref=add(f.receipt.coverage_ref,json(f.coverage));
 const [receiptRef,receiptEnvelopeRef]=seal(ref("receipt",undefined,"receipt"),json(f.receipt),f.receipt.issuer,witness,"RECEIPT");
 const trusted={manifestRef,contractRef,startRef,startEnvelopeRef,receiptRef,receiptEnvelopeRef,
  expectedBinding:structuredClone(f.receipt.binding),registrarKey:pin(registrar),witnessKey:pin(witness)};
 const resolve=r=>store.get(id(r));
 function resealReceipt(body=json(f.receipt),k=witness,transform=x=>x){
  [trusted.receiptRef,trusted.receiptEnvelopeRef]=seal(ref("receipt",undefined,"receipt"),body,f.receipt.issuer,k,"RECEIPT",transform);
 }
 return {f,store,trusted,resolve,registrar,witness,seal,add,resealReceipt,
  run:()=>verifyOfflineReferences({trusted,resolve})};
}
function rejected(x,code){
 const r=x.run();assert.equal(r.authority,"UNVERIFIED");assert.equal(r.verdict,"UNKNOWN");
 assert.equal(r.status,"REJECTED_OR_UNAVAILABLE");assert.equal(r.code,code);assert.deepEqual(r.reference_checks,[]);
}
test("real Ed25519 signatures and exact reference retrieval in two AMS fixture profiles",()=>{
 for(const f of [neutralFixture(),solanaFixture()]){
  const x=setup(f),r=x.run();
  assert.equal(r.status,"CRYPTO_BINDING_MATCH",JSON.stringify(r));
  assert.equal(r.authority,"UNVERIFIED");assert.equal(r.verdict,"UNKNOWN");
  assert.equal(r.effect,"UNPROVEN");assert.equal(r.coverage,"UNPROVEN");
  assert.equal(r.reference_checks.length,9);assert.deepEqual(x.run(),r);
  assert.notEqual(x.trusted.contractRef.content_digest,x.f.contract.contract_digest);
 }
});
test("tampering with exact resolved bytes fails before schema or signature",()=>{
 const x=setup();x.store.set(id(x.trusted.receiptRef),Buffer.from("{}"));rejected(x,"RESULT_MISMATCH");
});
test("wrong witness key, same role key, and malformed key rejected",()=>{
 const x=setup();x.trusted.witnessKey=pin(key());rejected(x,"UNVERIFIED_SOURCE");
 x.trusted.witnessKey=x.trusted.registrarKey;rejected(x,"WRONG_KEY_ROLE");
 x.trusted.witnessKey="not a key";rejected(x,"WRONG_ISSUER");
});
test("registrar signature not accepted under witness role",()=>{
 const x=setup();x.resealReceipt(json(x.f.receipt),x.registrar);rejected(x,"UNVERIFIED_SOURCE");
});
test("valid signature over duplicate JSON fields rejected",()=>{
 const x=setup();const body=Buffer.from(json(x.f.receipt).toString().replace('"kind":"RECEIPT"','"kind":"RECEIPT","kind":"RECEIPT"'));
 x.resealReceipt(body);rejected(x,"MALFORMED_INPUT");
});
test("valid signature over alternative whitespace rejected without reserialization",()=>{
 const x=setup();x.resealReceipt(Buffer.from(JSON.stringify(x.f.receipt,null,2)));rejected(x,"MALFORMED_INPUT");
});
test("independently expected attempt and run pin cannot be changed by witness",()=>{
 const x=setup();x.f.receipt.binding.attempt_id="foreign-attempt";x.resealReceipt();rejected(x,"ATTEMPT_MISMATCH");
 x.trusted.expectedBinding=structuredClone(x.f.receipt.binding);x.f.receipt.binding.start_digest="0".repeat(64);
 x.trusted.expectedBinding=structuredClone(x.f.receipt.binding);x.resealReceipt();rejected(x,"START_MISMATCH");
});
test("signed reference rebinding fails even if the payload bytes are identical",()=>{
 const x=setup();const old=x.trusted.receiptRef,newRef={...old,opaque_id:"other"};
 x.store.set(id(newRef),x.store.get(id(old)));x.trusted.receiptRef=newRef;rejected(x,"INVALID_REFERENCE");
});
test("signature binds locator, not only payload digest",()=>{
 const x=setup();const old=x.trusted.receiptRef,newRef={...old,opaque_id:"other"};
 const env=JSON.parse(x.store.get(id(x.trusted.receiptEnvelopeRef)));
 env.payload_ref=newRef;x.store.set(id(newRef),x.store.get(id(old)));
 x.trusted.receiptRef=newRef;x.trusted.receiptEnvelopeRef=x.add(x.trusted.receiptEnvelopeRef,json(env));
 rejected(x,"UNVERIFIED_SOURCE");
});
test("unavailable related evidence is not adequate evidence",()=>{
 const x=setup();x.store.delete(id(x.f.receipt.evidence_ref));rejected(x,"EVIDENCE_UNAVAILABLE");
});
test("signed foreign registry reference cannot leave approved scope",()=>{
 const x=setup();x.f.receipt.evidence_ref={...x.f.receipt.evidence_ref,namespace:"other"};
 x.resealReceipt();rejected(x,"INVALID_REFERENCE");
});
test("signed result digest inconsistent with original projection rejected",()=>{
 const x=setup();x.f.receipt.result.digest="0".repeat(64);x.resealReceipt();rejected(x,"RESULT_MISMATCH");
});
test("contract commitment checked independently from full byte pin",()=>{
 const x=setup();x.f.contract.contract_digest="0".repeat(64);
 x.trusted.contractRef=x.add(x.trusted.contractRef,json(x.f.contract));rejected(x,"CONTRACT_MISMATCH");
});
test("signature domain and role cannot be substituted",()=>{
 const x=setup();x.resealReceipt(json(x.f.receipt),x.witness,e=>({...e,domain:"foreign"}));rejected(x,"MALFORMED_INPUT");
 const y=setup();y.resealReceipt(json(y.f.receipt),y.witness,e=>({...e,signer:y.f.start.issuer}));rejected(y,"WRONG_KEY_ROLE");
});
test("resolver cannot mutate operator's copied pins during verification",()=>{
 const x=setup();const trusted=structuredClone(x.trusted);
 const result=verifyOfflineReferences({trusted,resolve:r=>{trusted.expectedBinding.attempt_id="tampered";return x.resolve(r);}});
 assert.equal(result.status,"CRYPTO_BINDING_MATCH");
});
test("two different contents for the same source locator fail closed",()=>{
 const x=setup();
 x.f.receipt.provenance_ref=x.add({...x.f.receipt.evidence_ref},json({different:true}));
 x.resealReceipt();rejected(x,"INVALID_REFERENCE");
});
