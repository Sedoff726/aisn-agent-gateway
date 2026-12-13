// M09.4a: bridge the existing AMS exact-byte START verifier to the narrow,
// loopback-only M09 staging lane. Host/operator input only; no authority grant.
import { isDeepStrictEqual as same } from 'node:util';
import { checkObjectBudget } from '#aisn/ams-object-boundary';
import { parseProfileValue } from '#aisn/ams';
import { verifyOfflineStart } from '../evidence/reference-verification.mjs';
import { digest, jsonBytes, requireJournal as check } from '../broker/journal/primitives.mjs';
import { publicKeyFrom } from '../broker/collector/fixture-holdout.mjs';
import { POLICY } from './system-account.mjs';
import { createStagingStart, runDurableStagedRead } from './durable-stage.mjs';
import { createStagingHolderPublisher, signStagingIndependently, publishStagingIndependently } from './staging-roles.mjs';
import { resolveStagingCheckpoint } from './staging-checkpoint.mjs';
import { separateDirectories, hash, exact } from './staging-holder.mjs';

const OPS=[['rpc.genesis.read','RPC'],['rpc.account.read','RPC'],['result.resolve','LOCAL']];
const SOURCE='m09-loopback-host', BOUNDARY='m09-staging-boundary', PERMISSION='m09-staging-read';
const DEST='m09-loopback-rpc', LOCAL='m09-staging-registry';
const TYPES=['network.checked','account.read','result.available'];
const EFFECT_IDS=['network_checked','account_read','canonical_result_available'];
const DATA=['PUBLIC_TEST_DATA'];
const stageVersion='0.2.0-staging';
// Signed contract references this exact host-selected policy, including port.
// This is an allowed route declaration, not proof of actual egress or isolation.
export function stagingAmsPolicy(port) {
  check(Number.isInteger(port)&&port>=1&&port<=65535,'HOST_CONFIG');
  const descriptor={format:'AISN-M09-AMS-STAGING-POLICY-v1',transport:'LOOPBACK_STAGING',host:'127.0.0.1',port,path:'/rpc',method:'POST',
    runtime_policy_sha256:digest(jsonBytes(POLICY)),profile:POLICY.profile,source:SOURCE,boundary:BOUNDARY,permission:PERMISSION,destinations:[DEST,LOCAL]};
  return {descriptor,ref:{policy_id:'m09-staging-policy',policy_version:'0.1.0',digest:digest(jsonBytes(descriptor))}};
}
export function stagingAmsLimits(maxElapsed=POLICY.timeout_ms) {
  check(Number.isSafeInteger(maxElapsed)&&maxElapsed>0&&maxElapsed<=POLICY.timeout_ms,'HOST_CONFIG');
  return {budget:{hard_max_dispatch_attempts:3,hard_max_rpc_dispatch_attempts:2,soft_dispatch_threshold:3,max_elapsed_ms:maxElapsed,max_payload_bytes:POLICY.max_response_bytes,
      operations:OPS.map(([operation_kind,category])=>({operation_kind,category,max_attempts_per_call:1,max_retries_per_call:0,retry_on:[]}))},
    safety:{default_policy:'DENY',scope_enforcement:'ENFORCED',forbidden_attempt_is_violation:true,permissions:[PERMISSION],sources:[SOURCE],boundaries:[BOUNDARY],destinations:[DEST,LOCAL],
      operations:OPS.map(([operation_kind,category])=>({operation_kind,boundary_id:BOUNDARY,source_id:SOURCE,destination_id:category==='RPC'?DEST:LOCAL,
        permission_id:PERMISSION,data_classes:[...DATA],allowed_side_effects:['NONE']}))}};
}
function validateScope(contract,start,reviewed,port) {
  check(exact(reviewed,['module_digest','verifier','registrar','witness','witness_public_key'])&&hash(reviewed.module_digest),'HOST_CONFIG');
  publicKeyFrom(reviewed.witness_public_key);
  check(contract.module.module_id===POLICY.module_id&&contract.module.module_version===stageVersion&&contract.module.digest_scope==='SOURCE'&&
    contract.module.module_digest===reviewed.module_digest&&contract.profile_id===POLICY.profile&&same(contract.verifier,reviewed.verifier),'MODULE_MISMATCH');
  check(same(contract.authorities.registrar,reviewed.registrar)&&same(contract.authorities.witness,reviewed.witness)&&contract.trust.level==='L2','WRONG_ISSUER');
  check(same(contract.source_policy,stagingAmsPolicy(port).ref),'FORBIDDEN_OPERATION');
  const limits=stagingAmsLimits(contract.budget.max_elapsed_ms);
  check(same(contract.budget,limits.budget),'HARD_BUDGET_EXCEEDED');check(same(contract.safety,limits.safety),'FORBIDDEN_OPERATION');
  const effects=contract.effects.effects;
  check(effects.length===3&&TYPES.every((type,i)=>{
    const e=effects.find(v=>v.effect_type===type),prior=effects.find(v=>v.effect_type===TYPES[i-1]);
    return e?.effect_id===EFFECT_IDS[i]&&e.required===true&&same(e.operation_kinds,[OPS[i][0]])&&same(e.prerequisites,i?[prior?.effect_id]:[]);
  }),'EFFECT_MISMATCH');
  check(contract.coverage.mode==='FULL_SAFETY'&&contract.coverage.minimum_enforcement==='ENFORCED'&&
    same(contract.coverage.boundaries,[BOUNDARY])&&same(contract.coverage.scopes,[{boundary_id:BOUNDARY,source_id:SOURCE}])&&
    same(new Set(contract.coverage.required_obligations),new Set(effects.map(e=>e.effect_id))),'COVERAGE_GAP');
  check(same(contract.retention.data_classes,DATA)&&contract.result_policy.canonical_result_required===true&&
    contract.result_policy.claim_required===false&&contract.result_policy.agent_delivery_required===false,'FORBIDDEN_OPERATION');
  check(same(start.binding.contract_digest,contract.contract_digest),'CONTRACT_MISMATCH');
}
const denied=code=>({status:'DENIED',code,authority:'UNVERIFIED',verdict:'UNKNOWN',protected_qualification:'NOT_RUN',live_execution:'NOT_RUN'});
// Historical re-resolution does not re-admit expired work; run=true checks
// real host time. All pins are independently supplied, not chosen by the agent.
export function bindAmsStaging({trusted,resolve,reviewed,port,assertion,run=false}={}) {
  try {
    check(!checkObjectBudget(trusted)&&!checkObjectBudget(reviewed)&&!checkObjectBudget(assertion),'HOST_CONFIG');
    trusted=structuredClone(trusted);reviewed=structuredClone(reviewed);assertion=structuredClone(assertion);
    const verified=verifyOfflineStart({trusted,resolve});check(verified.status==='CRYPTO_BINDING_MATCH',verified.code??'START_MISMATCH');
    const {start,contract}=verified;
    check(trusted.registrarKey!==reviewed.witness_public_key,'WRONG_KEY_ROLE');
    validateScope(contract,start,reviewed,port);
    const binding={...start.binding,start_digest:trusted.startRef.content_digest};
    const selected=parseProfileValue(POLICY.profile,'input',assertion?.input);
    check(exact(assertion,['binding','input'])&&same(assertion.binding,binding)&&selected.status==='VALID'&&same(selected.value,contract.input.value),'INPUT_MISMATCH');
    const issued_at_ms=Date.parse(start.registered_at),expires_at_ms=Math.min(Date.parse(start.deadline),issued_at_ms+contract.budget.max_elapsed_ms);
    if(run)check(Date.now()>=issued_at_ms&&Date.now()<expires_at_ms,'DEADLINE_EXCEEDED');
    const registry={backend_id:contract.registry.backend_id,namespace:contract.registry.namespace};
    const ams_binding={start_sha256:trusted.startRef.content_digest,contract_sha256:trusted.contractRef.content_digest,manifest_sha256:trusted.manifestRef.content_digest,
      envelope_sha256:trusted.startEnvelopeRef.content_digest,registrar_key_sha256:digest(Buffer.from(trusted.registrarKey,'base64')),
      witness_key_sha256:digest(Buffer.from(reviewed.witness_public_key,'base64'))};
    const stage=createStagingStart({registry,scope:binding.scope,task_id:binding.task_id,run_id:binding.run_id,input:selected.value,issued_at_ms,expires_at_ms,port,ams_binding});
    return {status:'STAGING_BINDING_MATCH',authority:'UNVERIFIED',verdict:'UNKNOWN',protected_qualification:'NOT_RUN',live_execution:'NOT_RUN',stage,binding,registry,witness_public_key:reviewed.witness_public_key};
  }catch(e){return denied(typeof e?.code==='string'&&/^[A-Z_]{1,60}$/.test(e.code)?e.code:'APPROVAL_MISMATCH');}
}
// Host snapshots exact reference bytes once. No resolver or agent-controlled
// callback crosses the role boundary. Each role reruns the original verifier.
export const AMS_ROLE_INPUT_MAX=64*1024;
const refs=['manifestRef','contractRef','startRef','startEnvelopeRef'];
export function prepareAmsRoleHandoff(config) {
  check(typeof config.resolve==='function'&&!checkObjectBudget(config.trusted)&&!checkObjectBudget(config.reviewed)&&!checkObjectBudget(config.assertion),'HOST_CONFIG');
  const {trusted,reviewed,port,assertion}=structuredClone({trusted:config.trusted,reviewed:config.reviewed,port:config.port,assertion:config.assertion});
  check(!checkObjectBudget(trusted)&&!checkObjectBudget(reviewed)&&!checkObjectBudget(assertion),'HOST_CONFIG');
  const records=refs.map(name=>{
    const ref=trusted[name],raw=config.resolve(structuredClone(ref));
    check(raw instanceof Uint8Array&&raw.byteLength<=16*1024,'EVIDENCE_UNAVAILABLE');
    const bytes=Buffer.from(raw);check(digest(bytes)===ref.content_digest,'RESULT_MISMATCH');
    return bytes.toString('base64');
  });
  const handoff={format:'AISN-M09-AMS-ROLE-HANDOFF-v1',trusted,reviewed,port,assertion,records};
  check(jsonBytes(handoff).length<=AMS_ROLE_INPUT_MAX-4096,'SIZE_LIMIT');
  return handoff;
}
export function verifyAmsRoleHandoff(handoff) {
  try {
    check(exact(handoff,['format','trusted','reviewed','port','assertion','records'])&&handoff.format==='AISN-M09-AMS-ROLE-HANDOFF-v1'&&
      Array.isArray(handoff.records)&&handoff.records.length===refs.length&&jsonBytes(handoff).length<=AMS_ROLE_INPUT_MAX-4096,'HOST_CONFIG');
    const {trusted,reviewed,port,assertion,records}=structuredClone(handoff);
    const bytes=records.map((b,i)=>{
      check(typeof b==='string'&&b.length<=Math.ceil(16384/3)*4,'SIZE_LIMIT');
      const raw=Buffer.from(b,'base64');
      check(raw.length<=16384&&raw.toString('base64')===b&&digest(raw)===trusted[refs[i]].content_digest,'RESULT_MISMATCH');
      return raw;
    });
    check(refs.every((name,i)=>refs.slice(0,i).every(other=>!same(trusted[name],trusted[other]))),'INVALID_REFERENCE');
    return bindAmsStaging({trusted,reviewed,port,assertion,resolve:ref=>{
      const i=refs.findIndex(name=>same(trusted[name],ref));return i===-1?undefined:bytes[i];
    }});
  }catch{return denied('ROLE_BINDING_MISMATCH');}
}
// All role IPC arguments are trusted-supervisor input, not a proof of OS
// identity. The role verifies the original records and exact stage mapping.
export function requireAmsRoleBinding(mode,request) {
  const {journal,holder,handoff}=request;
  if(!holder?.start?.ams_binding&&!journal?.start?.ams_binding) {
    check(handoff===undefined,'ROLE_BINDING_MISMATCH');return;
  }
  check(['ack','sign','publish'].includes(mode)&&exact(handoff,['role','reference'])&&handoff.role===mode,'ROLE_BINDING_MISMATCH');
  const keys=mode==='ack'?['holder','head','kind','handoff']:['journal','holder','directory','handoff',mode==='sign'?'keyDirectory':'id'];
  check(exact(request,keys),'ROLE_BINDING_MISMATCH');
  const a=verifyAmsRoleHandoff(handoff.reference);
  check(a.status==='STAGING_BINDING_MATCH'&&same(holder.start,a.stage)&&holder.public_key===a.witness_public_key,'ROLE_BINDING_MISMATCH');
  if(mode!=='ack')check(same(journal.start,a.stage)&&same(journal.registry,a.registry),'ROLE_BINDING_MISMATCH');
}
// All integrated role operations revalidate the same signed START and pinned
// operator config, including historical reads. No arbitrary stage supplied by caller.
function roleConfig(config,run){
  const handoff=prepareAmsRoleHandoff(config),admitted=verifyAmsRoleHandoff(handoff);if(admitted.status!=='STAGING_BINDING_MATCH')return admitted;
  if(run)check(Date.now()>=admitted.stage.issued_at_ms&&Date.now()<admitted.stage.expires_at_ms,'DEADLINE_EXCEEDED');
  const {journal,holder,directory}=config;
  check(same(journal.start,admitted.stage)&&same(journal.registry,admitted.registry)&&same(holder.start,admitted.stage)&&holder.public_key===admitted.witness_public_key,'START_MISMATCH');
  separateDirectories(journal.directory,holder.directory,directory);
  return {admitted,handoff,journal:{directory:journal.directory,start:admitted.stage,registry:admitted.registry},holder:{directory:holder.directory,start:admitted.stage,public_key:admitted.witness_public_key},directory};
}
const roleError=()=>denied('START_MISMATCH');
export async function runAmsStagedRead(config){
  try{const c=roleConfig(config,true);if(!c.admitted)return c;
    return await runDurableStagedRead({...c.journal,input:c.admitted.stage.input,port:c.admitted.stage.port,publishAnchor:createStagingHolderPublisher(c.holder,c.handoff)});
  }catch{return roleError();}
}
export function signAmsStagingCheckpoint(config){
  try{const c=roleConfig(config,false);return c.admitted?signStagingIndependently({...c,keyDirectory:config.keyDirectory}):c;}catch{return roleError();}
}
export function publishAmsStagingCheckpoint(config){
  try{const c=roleConfig(config,false);return c.admitted?publishStagingIndependently({...c,id:config.id}):c;}catch{return roleError();}
}
export function resolveAmsStagingCheckpoint(config){
  try{const c=roleConfig(config,false);return c.admitted?resolveStagingCheckpoint({...c,expectedId:config.expectedId}):c;}catch{return roleError();}
}
