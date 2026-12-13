// Shared finite synthetic fixture for offline tests and VIG-C lab.
import assert from "node:assert/strict";
import {generateKeyPairSync,sign} from "node:crypto";
import {mkdtempSync,mkdirSync,chmodSync,rmSync,readFileSync,readdirSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {solanaFixture,ref} from "../ams/fixtures.mjs";
import {provisionFixtureJournal,createDurableFixtureCollector} from "../../packages/broker/collector/fixture-storage.mjs";
import {initializeFixtureHolder,openFixtureHolder} from "../../packages/broker/collector/fixture-holdout.mjs";
import {sealFixtureCheckpoint,resolveFixtureCheckpoint} from "../../packages/broker/collector/fixture-checkpoint.mjs";
import {digest,fixtureRequest,pinnedReplyBytes} from "../../packages/broker/wire.mjs";
import {candidateSigningBytes} from "../../packages/evidence/reference-verification.mjs";
import {assessPinnedFixture,assessPinnedFixtureCoverage} from "../../packages/evidence/pinned-fixture-evidence.mjs";
import {initializeOfflineRegistry} from "../../packages/evidence/offline-lifecycle.mjs";
const json=x=>Buffer.from(JSON.stringify(x));
const pin=k=>k.publicKey.export({type:"spki",format:"der"}).toString("base64");
const key=()=>generateKeyPairSync("ed25519");
export const loc=r=>JSON.stringify([r.kind,r.backend_id,r.namespace,r.source_id,r.opaque_id,r.content_digest,r.media_type,r.format_id,r.format_version]);
export function setup(t,variant="normal",strict=false,changePolicy=()=>{},rootOverride=null){
 const f=solanaFixture(),root=rootOverride??mkdtempSync(join(tmpdir(),"aisn-t42b-"));chmodSync(root,0o700);
 const dirs=Object.fromEntries(["journal","holder","checkpoint"].map(n=>{const p=join(root,n);mkdirSync(p,{mode:0o700});return [n,p];}));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 let sourcePolicyBytes;
 if(strict){
  const policy={format:"AISN-T42C-FIXTURE-SOURCE-POLICY-v1",policy_id:f.contract.source_policy.policy_id,
   policy_version:f.contract.source_policy.policy_version,profile_id:f.contract.profile_id,
   stream_id:"fixture-stream",epoch:1,routes:f.contract.safety.operations.slice(0,2).map(o=>({
    operation_kind:o.operation_kind,source_id:o.source_id,boundary_id:o.boundary_id,destination_id:o.destination_id,endpoint_source_id:"endpoint"}))};
  changePolicy(policy,f);
  sourcePolicyBytes=json(policy);
  const commitment={...f.contract.source_policy,digest:digest(sourcePolicyBytes)};
  f.contract.source_policy=commitment;f.manifest.default_policy=commitment;f.start.source_policy=commitment;
  const {contract_digest,...body}=f.contract;f.contract.contract_digest=digest(json(body));
  f.start.binding.contract_digest=f.contract.contract_digest;f.start.contract_ref.content_digest=f.contract.contract_digest;
  f.handle.start_digest=digest(json(f.start));
  for(const b of [f.receipt.binding,f.coverage.binding]){
   b.contract_digest=f.contract.contract_digest;b.start_digest=f.handle.start_digest;
  }
 }
 const registrar=key(),witness=key(),signer=key();
 const registry=f.handle.registry,identity={...registry,scope:f.start.binding.scope,task_id:f.start.binding.task_id,
  run_id:f.start.binding.run_id,start_digest:f.handle.start_digest};
 const input=f.contract.input.value,methods=["getGenesisHash","getAccountInfo"];
 const g={kind:"GENESIS",value:"EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"};
 const a={kind:"ACCOUNT",slot:100,account:{owner:"1".repeat(32),executable:false,lamports:123,space:0}};
 // Lower-level diagnostic traces deliberately exercise wider collector plans
 // without changing the positive two-proof admission fixture.
 const retryPlans={
  "retry-genesis":[[0,429],[0,200],[1,200]],
  "retry-account":[[0,200],[1,503],[1,200]],
  "retry-both":[[0,429],[0,200],[1,503],[1,200]],
  "retry-exhausted":[[0,429],[0,503]],
  "retry-pending":[[0,429],[0,200],[1,200]],
 };
 const diagnostic=Object.hasOwn(retryPlans,variant),plan=diagnostic?retryPlans[variant]:[[0,200],[1,200]];
 const bytes=plan.map(([kind,status],i)=>status===200?pinnedReplyBytes(i+1,kind===0?g:a):
  json({jsonrpc:"2.0",id:i+1,error:{code:-32000,message:"fixture retry"}}));
 const approval={startDigest:identity.start_digest,runId:identity.run_id,address:input.address,
 deadline:Date.parse(f.start.deadline),byteLimit:4096,maxCalls:plan.length,
 sources:{collector:"collector",broker:"broker",endpoint:"endpoint"},
 steps:plan.map(([kind,status],i)=>({method:methods[kind],status,responseDigest:digest(bytes[i]),retryOn:plan[i+1]?.[0]===kind?[status]:[]}))};
 const journal={directory:dirs.journal,registry,identity,approval},holder={directory:dirs.holder,identity,approval,public_key:pin(signer)};
 provisionFixtureJournal(journal);initializeFixtureHolder(holder);
 const w=createDurableFixtureCollector({...journal,publishAnchor:openFixtureHolder(holder).ack,
  now:()=>Date.parse("2026-12-08T00:00:01.500Z")});
 try{
  if(variant==="blocked"){
   const probe=json({jsonrpc:"2.0",id:1,method:"getSlot",params:[]});
   assert.throws(()=>w.broker.reserve(probe),{code:"FORBIDDEN_OPERATION"});
  }
  for(let i=0;i<plan.length;i++){
   const body=Buffer.from(fixtureRequest(i+1,methods[plan[i][0]],input.address)),permit=w.broker.reserve(body);
   w.broker.handoff(permit);
   if(variant==="pending"||variant==="retry-pending"&&i===1)break;
   w.endpoint.receive(permit,body);
   const produced=variant==="bad-actual"?pinnedReplyBytes(1,{kind:"GENESIS",value:"wrong"}):bytes[i];
   w.endpoint.produced(permit,plan[i][1],produced);
   w.broker.response(permit,plan[i][1],variant==="conflict"?Buffer.from("false"):produced);
   if(!diagnostic&&!["normal","blocked"].includes(variant))break;
  }
  if(diagnostic){
   w.control.fence();
   if(variant==="retry-pending")w.control.markDrainUnresolved("PENDING_AFTER_STOP");
   w.control.finalize();
  }else w.control.revoke();
 }finally{w.close();}
 const directory=dirs.checkpoint,seal=sealFixtureCheckpoint({journal,holder,directory,privateKey:signer.privateKey});
 assert.equal(seal.checkpoint_state,"CURRENT");
 const checkpoint={journal,holder,directory,expectedId:seal.id};
 const snapshot=resolveFixtureCheckpoint(checkpoint,true),store=new Map();
 function add(r,body){const updated={...r,content_digest:digest(body)};store.set(loc(updated),Buffer.from(body));return updated;}
 function sealRecord(r,value,k){
  const payload=json(value),payload_ref=add(r,payload);
  const e={kind:"SIGNED_ENVELOPE",schema_version:"ams/0.1",domain:"AISN-AMS-EXACT-BYTES-0.1",algorithm:"ED25519",
   payload_ref,payload_kind:value.kind,signer:value.issuer,signature_hex:"00".repeat(64)};
  e.signature_hex=sign(null,candidateSigningBytes(e,payload),k.privateKey).toString("hex");
  return [payload_ref,add(ref(r.opaque_id+".envelope",undefined,"signed-envelope"),json(e))];
 }
 const manifestRef=add(ref("manifest",undefined,"module-manifest"),json(f.manifest));
 const contractRef=add(f.start.contract_ref,json(f.contract));
 const [startRef,startEnvelopeRef]=sealRecord(ref("start",undefined,"start"),f.start,registrar);
 const receipts=[],proofs=[],coverages=[];
 for(let i=0;!diagnostic&&i<snapshot.summary.attempts.length;i++){
  const wireId=i+1,effect=f.contract.effects.effects[i],record=snapshot.records.find(r=>r.kind==="ENDPOINT_RETURN"&&r.wireId===wireId);
  if(!record)continue;
  const value=i?f.receipt.result.value:{genesis:g.value};
  const receipt={...structuredClone(f.receipt),binding:{...f.receipt.binding,effect_id:effect.effect_id,
   operation_id:"fixture-op."+effect.operation_kinds[0],attempt_id:"fixture-attempt."+wireId},
   effect_type:effect.effect_type,evidence_kind:effect.evidence_kind,
   result:{schema:effect.result_schema,value:structuredClone(value),digest:digest(json(value))},
   evidence_ref:{...ref(record.ref.opaque_id,record.ref.content_digest,"fixture-rpc-response")},
  };
  receipt.provenance_ref=add(ref("provenance."+wireId),json({fixture:true}));
  const coverage=structuredClone(f.coverage);
  if(strict){
   coverage.enforcement="OBSERVED_ONLY";
   coverage.checkpoint_ref=ref(snapshot.id,snapshot.id,"fixture-p1-checkpoint");
   coverage.obligations=[{effect_id:effect.effect_id,completeness:"COMPLETE"}];
  }
  coverages.push(coverage);
  receipt.coverage_ref=add(ref("coverage."+wireId,undefined,"coverage"),json(coverage));
  const [receiptRef,receiptEnvelopeRef]=sealRecord(ref("receipt."+wireId,undefined,"receipt"),receipt,witness);
  const trusted={manifestRef,contractRef,startRef,startEnvelopeRef,receiptRef,receiptEnvelopeRef,
   expectedBinding:structuredClone(receipt.binding),registrarKey:pin(registrar),witnessKey:pin(witness)};
  receipts.push(receipt);proofs.push({wireId,trusted});
 }
 const resolve=r=>store.get(loc(r));
 function reseal(i){const [receiptRef,receiptEnvelopeRef]=sealRecord(ref("receipt."+(i+1),undefined,"receipt"),receipts[i],witness);
  Object.assign(proofs[i].trusted,{receiptRef,receiptEnvelopeRef});}
 function resealCoverage(i){receipts[i].coverage_ref=add(ref("coverage."+(i+1),undefined,"coverage"),json(coverages[i]));reseal(i);}
 return {checkpoint,proofs,receipts,store,resolve,reseal,snapshot,sourcePolicyBytes,coverages,resealCoverage,
  lifecycleSetup(candidatePublicKey=null){
   const registryDir=join(root,"lifecycle");mkdirSync(registryDir,{mode:0o700});
   const candidateKey=candidatePublicKey===null?key():null,registry={directory:registryDir,trusted:{manifestRef,contractRef,startRef,startEnvelopeRef,registrarKey:pin(registrar)},
    handle:structuredClone(f.handle),candidateKey:candidatePublicKey??pin(candidateKey)};
   const config={registry,checkpoint,proofs,sourcePolicyBytes,resolve};
   const p=initializeOfflineRegistry(registry,resolve);assert.equal(p.status,"START_STORED",JSON.stringify(p));
   // Independent holder simulated in test: derive expected pin from exact immutable files,
   // not by simply accepting the writer's proposed pin.
   function hold(){
    const names=readdirSync(registryDir).sort(),start=digest(readFileSync(join(registryDir,"start.json")));
    const candidates=names.filter(n=>n.endsWith(".candidate")).map(n=>digest(readFileSync(join(registryDir,n))));
    return digest(json({format:"AISN-T43A-STATE-v1",start,candidates}));
   }
   const startPin=hold();assert.equal(startPin,p.proposed_pin);
   return {config,candidateKey,hold,startPin,registryDir};
  },
  runCoverage:(policy=sourcePolicyBytes)=>assessPinnedFixtureCoverage({checkpoint,proofs,resolve},policy),file:join(dirs.journal,"broker.sqlite"),
  run:()=>assessPinnedFixture({checkpoint,proofs,resolve})};
}
