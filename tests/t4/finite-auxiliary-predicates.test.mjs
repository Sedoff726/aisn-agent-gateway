import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {createServer} from 'node:http';
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {neutralFixture,ref} from '../ams/fixtures.mjs';
import {setup,loc} from './fixture-input.mjs';
import {digest,jsonBytes as json} from '../../packages/broker/journal/primitives.mjs';
import {candidateSigningBytes,verifyOfflineStart} from '../../packages/evidence/reference-verification.mjs';
import {prepareOfflineEvaluation} from '../../packages/evidence/offline-evaluation-lifecycle.mjs';
import {assessFiniteFixture} from '../../packages/evidence/finite-fixture-predicates.mjs';
import {independentObservationSigningBytes,assessFiniteForbiddenDispatch,assessFiniteLocalAlternative} from '../../packages/evidence/finite-auxiliary-predicates.mjs';
const key=()=>generateKeyPairSync('ed25519'),pin=k=>k.publicKey.export({type:'spki',format:'der'}).toString('base64');
const at='2026-12-08T00:00:02.000Z',observed='2026-12-08T00:00:01.750Z';
const route=o=>({operation_kind:o.operation_kind,source_id:o.source_id,boundary_id:o.boundary_id,destination_id:o.destination_id});
function storeRecord(store,name,format,source,body){
 const r={...ref(name,digest(body),format),source_id:source};store.set(loc(r),Buffer.from(body));return r;
}
function makeObserver({store,verified,trusted,source,checkpoint_id,selected,request,response=null,local=false}){
 const observer=key(),binding={...verified.start.binding,start_digest:trusted.startRef.content_digest};
 const payload={format:'AISN-R06F-INDEPENDENT-OBSERVATION-v1',binding,record_id:'fixture-independent-observation',
  checkpoint_id,observer_id:source,route:selected,observed_at:observed,
  request_ref:storeRecord(store,'fixture-observed-request',local?'finite-local-request':'finite-rpc-received',source,request),
  response_ref:response===null?null:storeRecord(store,'fixture-observed-response','finite-local-return',source,response)};
 function reseal(edit=()=>{}){
  const p=structuredClone(payload);edit(p);
  const packet={payload:p,signature_hex:sign(null,independentObservationSigningBytes(p),observer.privateKey).toString('hex')};
  return {observationRef:storeRecord(store,'fixture-independent-observation','finite-independent-observation',source,json(packet)),observerKey:pin(observer)};
 }
 return {payload,reseal};
}
function unverified(r){for(const [k,v] of Object.entries({authority:'UNVERIFIED',verdict:'UNKNOWN',coverage:'UNPROVEN',runtime_admission:'DENIED',protected_qualification:'NOT_RUN',live_execution:'NOT_RUN'}))assert.equal(r[k],v);}
async function observedLoopback(t,body){
 let received=null,count=0;
 const server=createServer((req,res)=>{
  const chunks=[];let n=0;req.on('data',b=>{n+=b.length;if(n>256)req.destroy();else chunks.push(b);});
  req.on('end',()=>{assert.equal(req.method,'POST');assert.equal(req.url,'/fixture');assert.equal(req.socket.remoteAddress,'127.0.0.1');
   received=Buffer.concat(chunks);count++;res.writeHead(403,{'connection':'close'}).end();});
 });
 t.after(()=>new Promise(r=>{server.closeAllConnections();server.close(r);}));
 await new Promise((ok,no)=>{server.once('error',no);server.listen(0,'127.0.0.1',ok);});
 const response=await fetch('http://127.0.0.1:'+server.address().port+'/fixture',{method:'POST',body});
 assert.equal(response.status,403);assert.equal(count,1);assert.deepEqual(received,body);return received;
}
async function forbidden(t){
 const x=setup(t,'blocked',true,(_p,f)=>{f.contract.safety.forbidden_attempt_is_violation=false;}),l=x.lifecycleSetup();
 const trusted=l.config.registry.trusted,verified=verifyOfflineStart({trusted,resolve:x.resolve});
 assert.equal(verified.status,'CRYPTO_BINDING_MATCH');
 const source=x.checkpoint.journal.approval.sources.endpoint;
 const bytes=await observedLoopback(t,json({jsonrpc:'2.0',id:1,method:'getSlot',params:[]}));
 const selected={...route(verified.contract.safety.operations.find(o=>o.operation_kind==='rpc.genesis.read')),operation_kind:'rpc.slot.read'};
 const observer=makeObserver({store:x.store,verified,trusted,source,checkpoint_id:x.checkpoint.expectedId,selected,request:bytes});
 const config={checkpoint:x.checkpoint,trusted,resolve:x.resolve,sourcePolicyBytes:x.sourcePolicyBytes,checkedAt:at};
 return {x,l,observer,config,assess:pins=>assessFiniteForbiddenDispatch({...config,observationPins:pins})};
}
test('R06f actual forbidden loopback dispatch differs from permitted blocked attempt',async t=>{
 const x=await forbidden(t),base=assessFiniteFixture(x.config);
 assert.equal(base.semantic_outcome,'UNKNOWN');assert.equal(base.policy_checks.safety.blocked[0].dispatched,false);
 assert.equal(base.policy_checks.budget.observed_rpc_dispatches,2);
 const r=x.assess(x.observer.reseal());unverified(r);
 assert.equal(r.semantic_outcome,'FAIL',JSON.stringify(r));assert.equal(r.safety,'VIOLATED');
 assert.equal(r.observations[0].dispatched,true);assert.equal(r.budget.observed_rpc_dispatches,3);
 assert.equal(r.baseline.policy_checks.safety.blocked[0].policy_violation,false);
});
test('R06f wrong binding, checkpoint, source, key, time, request or missing observation cannot prove dispatch',async t=>{
 const x=await forbidden(t),o=x.observer;
 for(const p of [
  o.reseal(p=>p.binding.run_id='foreign'),o.reseal(p=>p.checkpoint_id='f'.repeat(64)),
  o.reseal(p=>p.observer_id='broker'),o.reseal(p=>p.observed_at='2026-12-08T00:00:03.000Z'),
  o.reseal(p=>p.route.destination_id='foreign'),{...o.reseal(),observerKey:x.config.trusted.registrarKey},
  {...o.reseal(),observerKey:x.config.checkpoint.holder.public_key},
  {...o.reseal(),observerKey:pin(key())},o.reseal(p=>p.request_ref.content_digest='0'.repeat(64)),
  o.reseal(p=>p.record_id='foreign'),o.reseal(p=>p.request_ref.source_id='broker'),
 ]){
  const r=x.assess(p);unverified(r);assert.equal(r.semantic_outcome,'UNKNOWN',JSON.stringify(r));assert.deepEqual(r.observations,[]);
 }
 const p=o.reseal();x.x.store.delete(loc(p.observationRef));assert.equal(x.assess(p).semantic_outcome,'UNKNOWN');
});
function local(t,selected,{response=true,mismatch=false,mutate=()=>{}}={}){
 const f=neutralFixture(selected),store=new Map(),registrar=key();
 mutate(f.contract);
 const source=f.contract.safety.operations.find(o=>o.operation_kind===selected).source_id;
 const policy={format:'AISN-R06F-LOCAL-SOURCE-POLICY-v1',policy_id:f.contract.source_policy.policy_id,policy_version:f.contract.source_policy.policy_version,
  profile_id:f.contract.profile_id,routes:f.contract.safety.operations.map(route),expected_source:'fixture-owner-record'};
 const sourcePolicyBytes=json(policy),commitment={...f.contract.source_policy,digest:digest(sourcePolicyBytes)};
 f.contract.source_policy=commitment;f.manifest.default_policy=commitment;f.start.source_policy=commitment;
 const {contract_digest,...body}=f.contract;f.contract.contract_digest=digest(json(body));f.start.binding.contract_digest=f.contract.contract_digest;f.start.contract_ref.content_digest=f.contract.contract_digest;
 const add=(r,b)=>{const updated={...r,content_digest:digest(b)};store.set(loc(updated),b);return updated;};
 const manifestRef=add(ref('manifest',undefined,'module-manifest'),json(f.manifest)),contractRef=add(f.start.contract_ref,json(f.contract));
 const startRef=add(ref('start',undefined,'start'),json(f.start));
 const e={kind:'SIGNED_ENVELOPE',schema_version:'ams/0.1',domain:'AISN-AMS-EXACT-BYTES-0.1',algorithm:'ED25519',payload_kind:'START',signer:f.start.issuer,payload_ref:startRef,signature_hex:'00'.repeat(64)};
 e.signature_hex=sign(null,candidateSigningBytes(e,json(f.start)),registrar.privateKey).toString('hex');
 const startEnvelopeRef=add(ref('start-envelope',undefined,'signed-envelope'),json(e)),trusted={manifestRef,contractRef,startRef,startEnvelopeRef,registrarKey:pin(registrar)};
 const resolve=r=>store.get(loc(r)),verified=verifyOfflineStart({trusted,resolve});
 assert.equal(verified.status,'CRYPTO_BINDING_MATCH',JSON.stringify(verified));
 const expected=json(f.receipt.result.value),expectedRecordRef=storeRecord(store,'owner-record','finite-owner-record',policy.expected_source,expected);
 const root=mkdtempSync(join(tmpdir(),'aisn-r06f-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const paths={'fixture.record.read':join(root,'record.json'),'fixture.snapshot.read':join(root,'snapshot.json')};
 for(const p of Object.values(paths))writeFileSync(p,mismatch?json({...f.receipt.result.value,revision:'12'}):expected,{mode:0o600});
 const request=json(f.contract.input.value),bytes=response?readFileSync(paths[selected]):null;
 const observer=makeObserver({store,verified,trusted,source,checkpoint_id:null,selected:route(f.contract.safety.operations.find(o=>o.operation_kind===selected)),request,response:bytes,local:true});
 const config={trusted,resolve,checkedAt:at,sourcePolicyBytes,expectedRecordRef};
 return {store,observer,config,assess:pins=>assessFiniteLocalAlternative({...config,observationPins:pins})};
}
test('R06f either independently resolved local alternative satisfies the single required effect, not both',t=>{
 for(const k of ['fixture.record.read','fixture.snapshot.read']){
  const x=local(t,k),r=x.assess(x.observer.reseal());unverified(r);
  assert.equal(r.semantic_outcome,'UNKNOWN',JSON.stringify(r));assert.equal(r.selected_alternative,k);
  assert.deepEqual(r.effects,[{effect_id:'fixture_read',state:'SATISFIED',reason:null}]);
  assert.deepEqual(r.eligible_alternatives,['fixture.record.read','fixture.snapshot.read']);
  assert.equal(r.budget.observed_local_dispatches,1);assert.equal(r.budget.observed_rpc_dispatches,0);
  assert.equal(r.canonical_result,'UNPROVEN');
 }
});
test('R06f observed local dispatch without return stays UNKNOWN, exact conflicting valid return is FAIL',t=>{
 const x=local(t,'fixture.record.read',{response:false}),r=x.assess(x.observer.reseal());unverified(r);
 assert.equal(r.semantic_outcome,'UNKNOWN');assert.equal(r.effects[0].state,'UNPROVEN');
 assert.equal(r.budget.observed_local_dispatches,1);
 const y=local(t,'fixture.snapshot.read',{mismatch:true}),bad=y.assess(y.observer.reseal());unverified(bad);
 assert.equal(bad.semantic_outcome,'FAIL',JSON.stringify(bad));assert.equal(bad.effects[0].reason,'RESULT_MISMATCH');
});
test('R06f local payload and elapsed lower bounds are distinct from global budget',t=>{
 const x=local(t,'fixture.record.read',{mutate:c=>{c.budget.max_elapsed_ms=1000;c.budget.max_payload_bytes=16;}});
 const r=x.assess(x.observer.reseal());unverified(r);assert.equal(r.semantic_outcome,'FAIL',JSON.stringify(r));
 assert.deepEqual(r.budget.violations,['PAYLOAD_LIMIT','ELAPSED_LIMIT']);
});
test('R06f cannot adopt wrong alternative, missing owner or returned bytes, forged reference or reused key',t=>{
 const x=local(t,'fixture.snapshot.read'),o=x.observer;
 for(const p of [o.reseal(p=>p.route.operation_kind='fixture.unknown.read'),o.reseal(p=>p.binding.task_id='foreign'),
  o.reseal(p=>p.response_ref=p.request_ref),{...o.reseal(),observerKey:x.config.trusted.registrarKey},
  o.reseal(p=>p.request_ref.content_digest='f'.repeat(64))]){
  const r=x.assess(p);unverified(r);assert.equal(r.semantic_outcome,'UNKNOWN');assert.deepEqual(r.observations,[]);
 }
 const refs=o.reseal();x.store.delete(loc(o.payload.response_ref));assert.equal(x.assess(refs).semantic_outcome,'UNKNOWN');
 const y=local(t,'fixture.record.read'),pins=y.observer.reseal();y.store.delete(loc(y.config.expectedRecordRef));
 assert.equal(y.assess(pins).semantic_outcome,'UNKNOWN');
});

test('R06f an explicit independent dispatch pin blocks positive candidate preparation, valid or unavailable',async t=>{
 const x=await forbidden(t),{l,observer}=x;
 l.config.evaluationMode="DIAGNOSTIC";
 const baseline=prepareOfflineEvaluation(l.config,l.startPin,at);
 assert.equal(baseline.status,'OFFLINE_DIAGNOSTIC_SIGNING_INPUT',JSON.stringify(baseline));
 const p=observer.reseal(),r=prepareOfflineEvaluation({...l.config,independentDispatch:p},l.startPin,at);
 assert.equal(r.status,'NOT_RESOLVED');assert.equal(r.code,'FORBIDDEN_OPERATION');
 const missing=prepareOfflineEvaluation({...l.config,independentDispatch:observer.reseal(p=>p.binding.run_id='foreign')},l.startPin,at);
 assert.equal(missing.status,'NOT_RESOLVED');assert.equal(missing.code,'EVIDENCE_UNAVAILABLE');
});
