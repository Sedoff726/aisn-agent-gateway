// Synthetic signed AMS fixture issuer only; not a production authority.
import { generateKeyPairSync,sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { solanaFixture,ref } from './fixtures.mjs';
import { digest,jsonBytes } from '../../packages/broker/journal/primitives.mjs';
import { candidateSigningBytes } from '../../packages/evidence/reference-verification.mjs';
import { stagingAmsPolicy,stagingAmsLimits } from '../../packages/live-read/ams-staging-admission.mjs';
export const key=()=>generateKeyPairSync('ed25519');export const pin=k=>k.publicKey.export({type:'spki',format:'der'}).toString('base64');
const module_digest=digest(readFileSync(new URL('../../packages/live-read/system-account.mjs',import.meta.url)));
const verifier_digest=digest(readFileSync(new URL('../../packages/live-read/independent-assessment.mjs',import.meta.url)));
export const id=r=>JSON.stringify([r.kind,r.backend_id,r.namespace,r.source_id,r.opaque_id,r.content_digest,r.media_type,r.format_id,r.format_version]);
export function build(port=23456,{mutate=()=>{},registrar=key(),witness=key(),expired=false}={}){
  const f=solanaFixture(),now=Date.now(),policy=stagingAmsPolicy(port).ref,limits=stagingAmsLimits();
  f.manifest.module={...f.manifest.module,module_version:'0.2.0-staging',module_digest};
  f.manifest.verifier={verifier_id:'m09-staging-verifier',verifier_version:'0.1.0',verifier_digest};
  f.manifest.default_policy=policy;f.manifest.permissions=limits.safety.permissions;f.manifest.boundary_ids=limits.safety.boundaries;
  f.manifest.capabilities=[{capability_id:'m09-staging',permission_id:limits.safety.permissions[0],boundary_ids:limits.safety.boundaries}];
  f.manifest.operations=limits.budget.operations.map(({operation_kind,category})=>({operation_kind,category,capability_id:'m09-staging',side_effect:'NONE'}));
  const body=f.contract;body.module=structuredClone(f.manifest.module);body.module_digest=module_digest;body.verifier=structuredClone(f.manifest.verifier);
  body.source_policy=policy;body.budget=limits.budget;body.safety=limits.safety;
  body.coverage={mode:'FULL_SAFETY',boundaries:limits.safety.boundaries,minimum_enforcement:'ENFORCED',scopes:[{boundary_id:limits.safety.boundaries[0],source_id:limits.safety.sources[0]}],required_obligations:body.effects.effects.map(e=>e.effect_id)};
  body.issued_at=new Date(now-(expired?30000:500)).toISOString();body.deadline=new Date(now-(expired?15000:-12000)).toISOString();body.max_observation_age_ms=10000;
  f.start.registered_at=new Date(now-(expired?29000:100)).toISOString();
  mutate(body,f.manifest,f.start);
  body.input_digest=digest(jsonBytes(body.input.value));for(const e of body.effects.effects)e.input_digest=body.input_digest;
  const {contract_digest:old,...rest}=body;body.contract_digest=digest(jsonBytes(rest));
  const fields=Object.keys(f.start.binding);f.start={...f.start,binding:Object.fromEntries(fields.map(k=>[k,body[k]])),deadline:body.deadline,registry:body.registry,
    contract_ref:{...f.start.contract_ref,content_digest:body.contract_digest},source_policy:body.source_policy,issuer:body.authorities.registrar,authorities:body.authorities,verifier:body.verifier,trust:body.trust,result_policy:body.result_policy};
  const store=new Map();const add=(r,v)=>{const b=jsonBytes(v),updated={...r,content_digest:digest(b)};store.set(id(updated),b);return updated;};
  const manifestRef=add(ref('manifest',undefined,'module-manifest'),f.manifest),contractRef=add(f.start.contract_ref,body),startRef=add(ref('start',undefined,'start'),f.start);
  const env={kind:'SIGNED_ENVELOPE',schema_version:'ams/0.1',domain:'AISN-AMS-EXACT-BYTES-0.1',algorithm:'ED25519',payload_kind:'START',signer:f.start.issuer,payload_ref:startRef,signature_hex:'00'.repeat(64)};
  env.signature_hex=sign(null,candidateSigningBytes(env,jsonBytes(f.start)),registrar.privateKey).toString('hex');
  const startEnvelopeRef=add(ref('start-envelope',undefined,'signed-envelope'),env);
  const trusted={manifestRef,contractRef,startRef,startEnvelopeRef,registrarKey:pin(registrar)};
  const reviewed={module_digest,verifier:structuredClone(f.manifest.verifier),registrar:structuredClone(body.authorities.registrar),witness:structuredClone(body.authorities.witness),witness_public_key:pin(witness)};
  const assertion={binding:{...f.start.binding,start_digest:startRef.content_digest},input:structuredClone(body.input.value)};
  return {config:{trusted,resolve:r=>store.get(id(r)),reviewed,port,assertion},f,store,witness,registrar};
}
