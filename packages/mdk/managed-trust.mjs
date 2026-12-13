// Operator-side candidate control plane. No local-client obligations, intent
// classification, module loading, dispatch, publication, or remote mutation.
import {createHash,createPublicKey,KeyObject,sign,verify,randomBytes} from 'node:crypto';
import {statSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {admitRun,approvedOperation} from '#aisn/core';
import {parseModuleManifest} from '#aisn/ams';
import {ARTIFACT_FLAGS,reviewKeyPin,verifyReviewedArtifactBytes} from './artifact-review.mjs';

export const POLICY_FORMAT='AISN-MDK-MANAGED-TRUST-v1';
const fields=['statement_sha256','key_sha256','bundle_sha256','artifact_sha256'];
const sha=b=>createHash('sha256').update(b).digest('hex');
const enc=v=>Buffer.from(JSON.stringify(v));
const pin=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const id=v=>typeof v==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(v);
const iso=v=>typeof v==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const exact=(v,ks)=>v!==null&&typeof v==='object'&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===ks.length&&ks.every(k=>Object.hasOwn(v,k));
const need=(ok,code)=>{if(!ok)throw Error(code);};
const days=86400000,MAX=2*1024*1024;
const keyPin=k=>reviewKeyPin(k);
const sigBytes=policy=>Buffer.concat([Buffer.from(POLICY_FORMAT+'/OWNER_POLICY\0'),enc(policy)]);
const uint=n=>Number.isSafeInteger(n)&&n>=0;
const deny=code=>({...ARTIFACT_FLAGS,status:'DENIED',code});
function policyBody(p){
  need(exact(p,['format','realm','revision','previous_sha256','owner_sha256','reviewer_sha256','as_of','valid_until','revocations'])
    &&p.format===POLICY_FORMAT&&id(p.realm)&&uint(p.revision)&&p.revision>=1&&
    (p.revision===1?p.previous_sha256===null:pin(p.previous_sha256))&&pin(p.owner_sha256)&&pin(p.reviewer_sha256)&&
    p.owner_sha256!==p.reviewer_sha256&&iso(p.as_of)&&iso(p.valid_until)&&Date.parse(p.valid_until)>Date.parse(p.as_of)&&
    Date.parse(p.valid_until)-Date.parse(p.as_of)<=days&&exact(p.revocations,fields),'POLICY_SHAPE_INVALID');
  const revocations={};
  for(const k of fields){
    const l=p.revocations[k];
    need(Array.isArray(l)&&l.length<=4096&&l.every(pin)&&l.every((v,i)=>!i||v>l[i-1]),'REVOCATIONS_INVALID');
    revocations[k]=[...l];
  }
  return {format:POLICY_FORMAT,realm:p.realm,revision:p.revision,previous_sha256:p.previous_sha256,
    owner_sha256:p.owner_sha256,reviewer_sha256:p.reviewer_sha256,as_of:p.as_of,valid_until:p.valid_until,revocations};
}
export function managedPolicyDigest(policy){return sha(enc(policyBody(policy)));}
// Explicit operator-only signing primitive; callers never pick keys at verification.
export function signManagedPolicy(policy,{privateKey,expectedPolicySha256,approvePolicy}){
  const body=policyBody(policy);
  need(approvePolicy===true&&managedPolicyDigest(body)===expectedPolicySha256,'EXPLICIT_POLICY_APPROVAL_REQUIRED');
  need(privateKey instanceof KeyObject&&privateKey.type==='private'&&privateKey.asymmetricKeyType==='ed25519'&&
    keyPin(createPublicKey(privateKey))===body.owner_sha256,'POLICY_SIGNER_MISMATCH');
  return enc({policy:body,signature_hex:sign(null,sigBytes(body),privateKey).toString('hex')});
}
function decodePolicy(raw,config){
  need(Buffer.isBuffer(raw)&&raw.length>0&&raw.length<=MAX,'POLICY_BYTES_INVALID');
  const v=JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(raw));
  need(exact(v,['policy','signature_hex'])&&typeof v.signature_hex==='string'&&/^[0-9a-f]{128}$/.test(v.signature_hex),'POLICY_SIGNATURE_INVALID');
  const p=policyBody(v.policy);
  need(raw.equals(enc({policy:p,signature_hex:v.signature_hex}))&&p.realm===config.realm&&p.owner_sha256===config.owner.sha256&&
    p.reviewer_sha256===config.reviewer.sha256&&verify(null,sigBytes(p),config.owner.key,Buffer.from(v.signature_hex,'hex')),'POLICY_SIGNATURE_INVALID');
  return {policy:p,sha256:sha(raw),bytes:raw};
}
function role(v){
  need(exact(v,['key','sha256'])&&pin(v.sha256)&&keyPin(v.key)===v.sha256,'TRUST_KEY_PIN_INVALID');
  return Object.freeze({key:v.key,sha256:v.sha256});
}
function fresh(p,now){
  need(uint(now)&&Date.parse(p.as_of)<=now&&now<Date.parse(p.valid_until),'MANAGED_POLICY_STALE');
}
function next(old,p){
  need(p.revision===(old?old.policy.revision+1:1)&&p.previous_sha256===(old?.sha256??null),'POLICY_CHAIN_MISMATCH');
  if(old){
    need(Date.parse(p.as_of)>=Date.parse(old.policy.as_of),'POLICY_TIME_ROLLBACK');
    for(const k of fields)need(old.policy.revocations[k].every(v=>p.revocations[k].includes(v)),'REVOCATION_ROLLBACK');
  }
}
// Dedicated, trusted host SQLite handle. expectedHead is an independently
// retained operator checkpoint, NOT a value discovered from this database.
// Null is explicit first-time provisioning only. If provided, the external pin
// constrains settled custody and exact pending recovery. Omitted pin with
// custody selects the trusted two-store model only. No auto-repair or reset.
export function openManagedTrust({db,realm,owner,reviewer,expectedHead,now=Date.now,custodyDb,initializeCustody=false}){
  need(db instanceof DatabaseSync&&id(realm)&&(expectedHead===null||pin(expectedHead)||(custodyDb!==undefined&&expectedHead===undefined))&&typeof now==='function','HOST_TRUST_REQUIRED');
  const config={realm,owner:role(owner),reviewer:role(reviewer)};
  need(config.owner.sha256!==config.reviewer.sha256,'SEPARATE_ROLES_REQUIRED');
  db.exec('CREATE TABLE IF NOT EXISTS mdk_managed_trust (singleton INTEGER PRIMARY KEY CHECK(singleton=1), raw BLOB NOT NULL)');
  let checkpoint=expectedHead;
  // Undefined deliberately selects the legacy two-store-only trust model.
  // An explicit externally retained checkpoint is an additional constraint.
  const externallyPinned=expectedHead!==undefined;
  const custody=custodyDb!==undefined;
  const transaction=(handle,fn)=>{
    handle.exec('BEGIN IMMEDIATE');
    try{const value=fn();handle.exec('COMMIT');return value;}
    catch(e){try{handle.exec('ROLLBACK');}catch{}throw e;}
  };
  if(custody){
    need(custodyDb instanceof DatabaseSync&&custodyDb!==db,'INDEPENDENT_CUSTODY_REQUIRED');
    const mainFile=h=>h.prepare('PRAGMA database_list').all().find(r=>r.name==='main')?.file;
    const a=mainFile(db),b=mainFile(custodyDb);
    if(a&&b){const x=statSync(a),y=statSync(b);need(x.dev!==y.dev||x.ino!==y.ino,'INDEPENDENT_CUSTODY_REQUIRED');}
    // Separate owner-controlled durable store; never inferred from policy DB.
    custodyDb.exec('PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS mdk_policy_custody (realm TEXT PRIMARY KEY, head TEXT, pending BLOB)');
    db.exec('PRAGMA synchronous=FULL');
    if(initializeCustody===true){
      transaction(custodyDb,()=>{
        need(!custodyDb.prepare('SELECT realm FROM mdk_policy_custody WHERE realm=?').get(realm)&&!db.prepare('SELECT raw FROM mdk_managed_trust').get(),'CUSTODY_INITIALIZATION_DENIED');
        need(expectedHead===null,'CUSTODY_INITIALIZATION_DENIED');
        custodyDb.prepare('INSERT INTO mdk_policy_custody(realm,head,pending) VALUES(?,NULL,NULL)').run(realm);
      });
    }
  }
  function stored(){
    const row=db.prepare('SELECT raw FROM mdk_managed_trust WHERE singleton=1').get();
    return row?decodePolicy(Buffer.from(row.raw),config):null;
  }
  function custodyState(){
    const row=custodyDb.prepare('SELECT head,pending FROM mdk_policy_custody WHERE realm=?').get(realm);
    need(row&&(row.head===null||pin(row.head)),'CUSTODY_UNAVAILABLE');
    return row;
  }
  function read(){
    const seen=stored(),c=custody?custodyState():null;
    need(!c||c.pending===null,'CUSTODY_TRANSITION_PENDING');
    need((seen?.sha256??null)===(c?c.head:checkpoint)&&
      (!c||!externallyPinned||c.head===checkpoint),'TRUST_CHECKPOINT_MISMATCH');
    return seen;
  }
  function write(candidate){
    db.prepare('INSERT INTO mdk_managed_trust(singleton,raw) VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET raw=excluded.raw').run(candidate.bytes);
  }
  // Persist the exact signed next policy before touching the policy database.
  // Recovery completes forward (never rolls back revocation) from that record.
  function preparePolicy(raw){
    need(custody,'INDEPENDENT_CUSTODY_REQUIRED');
    const candidate=decodePolicy(raw,config);fresh(candidate.policy,now());
    return transaction(custodyDb,()=>{
      const old=read();next(old,candidate.policy);
      custodyDb.prepare('UPDATE mdk_policy_custody SET pending=? WHERE realm=?').run(candidate.bytes,realm);
      return {status:'POLICY_PREPARED',checkpoint:candidate.sha256,...ARTIFACT_FLAGS};
    });
  }
  function reconcilePolicy(){
    need(custody,'INDEPENDENT_CUSTODY_REQUIRED');
    const settled=transaction(custodyDb,()=>{
      const c=custodyState();
      if(c.pending===null){const old=read();return {status:'POLICY_RECONCILED',checkpoint:old?.sha256??null,...ARTIFACT_FLAGS};}
      const candidate=decodePolicy(Buffer.from(c.pending),config);
      need(candidate.policy.previous_sha256===c.head,'CUSTODY_PENDING_MISMATCH');
      // A pinned predecessor may complete only its exact signed pending successor;
      // a known successor can never be replaced by an older settled snapshot.
      need(!externallyPinned||checkpoint===c.head||checkpoint===candidate.sha256,'TRUST_CHECKPOINT_MISMATCH');
      transaction(db,()=>{
        const old=stored();
        if(old?.sha256===candidate.sha256)return; // crash after primary COMMIT
        need((old?.sha256??null)===c.head,'TRUST_CHECKPOINT_MISMATCH');
        next(old,candidate.policy);write(candidate);
      });
      // This separate commit is the custody acknowledgement. If it fails,
      // pending remains durable and no managed review succeeds until recovery.
      custodyDb.prepare('UPDATE mdk_policy_custody SET head=?,pending=NULL WHERE realm=?').run(candidate.sha256,realm);
      return {status:'POLICY_RECONCILED',revision:candidate.policy.revision,checkpoint:candidate.sha256,...ARTIFACT_FLAGS};
    });
    // Update the in-process constraint only after the durable custody COMMIT.
    if(externallyPinned)checkpoint=settled.checkpoint;
    return settled;
  }
  if(custody)reconcilePolicy();else read();
  function installPolicy(raw){
    if(custody){preparePolicy(raw);const r=reconcilePolicy();return {...r,status:'POLICY_INSTALLED'};}
    const candidate=decodePolicy(raw,config);fresh(candidate.policy,now());
    transaction(db,()=>{const old=read();next(old,candidate.policy);write(candidate);});
    checkpoint=candidate.sha256;
    // Legacy manual checkpoint path: fixture compatibility, not dispatch.
    return {status:'POLICY_INSTALLED',revision:candidate.policy.revision,checkpoint,...ARTIFACT_FLAGS};
  }
  function review(inputs,approvalBytes){
    try{
      const current=read();need(current,'MANAGED_POLICY_ABSENT');
      const t=now();fresh(current.policy,t);
      const {as_of,valid_until,revocations}=current.policy;
      const verified=verifyReviewedArtifactBytes(inputs,approvalBytes,{trust:{owner:config.owner,reviewer:config.reviewer,
        revocations:{as_of,valid_until,...revocations}},now:t});
      if(verified.status!=='REVIEW_SIGNATURES_VALID')return deny('MANAGED_REVIEW_NOT_ESTABLISHED');
      return {...verified,policy_revision:current.policy.revision,policy_checkpoint:current.sha256};
    }catch{return deny('MANAGED_TRUST_UNAVAILABLE');}
  }
  // Dry-run only. Host constructs approvedRun, pins manifest separately,
  // meters actual payload/attempts and uses the existing Core admission and
  // operation relation check. No transferable capability is returned.
  async function checkOperation({inputs,approvalBytes,approvedRun,pinnedManifest,request,operation,usage}){
    try{
      const first=review(inputs,approvalBytes);if(first.status==='DENIED')return first;
      const statement=JSON.parse(approvalBytes).statement;
      const parsed=parseModuleManifest(pinnedManifest);
      need(parsed.status==='VALID','MANIFEST_INVALID');
      const manifest=parsed.value;
      need(manifest.module.module_id===statement.module_id&&manifest.module.module_digest===statement.source_sha256&&
        manifest.module.digest_scope==='SOURCE'&&manifest.supported_profiles.includes(statement.profile_id),'REVIEW_MANIFEST_MISMATCH');
      // Trusted host clock only, not a requester/adapter clock.
      const admitted=await admitRun({...approvedRun,now},manifest,request);
      need(!('code' in admitted)&&admitted.contract.profile_id===statement.profile_id&&
        request.module_id===manifest.module.module_id&&request.module_version===manifest.module.module_version,'RUN_NOT_ADMITTED');
      need(exact(operation,['kind','route','permission_id','data_class','side_effect','payload_bytes'])&&
        exact(operation.route,['source_id','boundary_id','destination_id'])&&id(operation.kind)&&
        operation.side_effect==='NONE'&&uint(operation.payload_bytes),'OPERATION_INVALID');
      const a=approvedOperation(admitted,operation.kind,operation.route);
      const safety=admitted.contract.safety.operations.find(o=>o.operation_kind===operation.kind);
      need(a&&safety&&safety.permission_id===operation.permission_id&&safety.data_classes.includes(operation.data_class),'OPERATION_OUT_OF_SCOPE');
      const b=admitted.contract.budget;
      need(exact(usage,['total_attempts','rpc_attempts','operation_attempts'])&&Object.values(usage).every(uint)&&
        usage.rpc_attempts<=usage.total_attempts&&usage.operation_attempts<=usage.total_attempts&&
        usage.total_attempts<b.hard_max_dispatch_attempts&&usage.operation_attempts<a.allowance.max_attempts_per_call&&
        (a.allowance.category!=='RPC'||usage.rpc_attempts<b.hard_max_rpc_dispatch_attempts)&&
        operation.payload_bytes<=b.max_payload_bytes&&admitted.remainingMs()>0,'CONTRACT_BUDGET_EXHAUSTED');
      // Re-read after await; concurrent revocation/rotation cannot yield
      // a stale positive static result. Dispatch remains unimplemented.
      const last=review(inputs,approvalBytes);
      need(last.status==='REVIEW_SIGNATURES_VALID'&&last.policy_checkpoint===first.policy_checkpoint,'POLICY_CHANGED');
      return {...ARTIFACT_FLAGS,status:'CONTRACT_PREFLIGHT_MATCH',policy_checkpoint:last.policy_checkpoint,
        statement_sha256:last.statement_sha256,contract_digest:admitted.contract.contract_digest,quota_reservation:'NOT_RUN'};
    }catch{return deny('MANAGED_OPERATION_PREFLIGHT_DENIED');}
  }
  // Fixed fixture broker's synchronous charge boundary. Never refund a
  // consumed/uncertain attempt, including after process restart or revocation.
  // The trusted broker supplies Core's admitted context, captured request bytes,
  // and previously checked policy checkpoint. No caller budget or token input.
  if(custody)custodyDb.exec(`CREATE TABLE IF NOT EXISTS mdk_fixture_dispatch (
    realm TEXT NOT NULL, run_id TEXT NOT NULL, start_digest TEXT NOT NULL, contract_digest TEXT NOT NULL, operation_kind TEXT NOT NULL,
    policy_checkpoint TEXT NOT NULL, statement_sha256 TEXT NOT NULL, payload_sha256 TEXT NOT NULL,
    token TEXT UNIQUE NOT NULL, state TEXT NOT NULL CHECK(state IN ('CONSUMED_UNCONFIRMED','RESPONSE_RECORDED')),
    PRIMARY KEY(realm,run_id), UNIQUE(realm,start_digest)
  )`);
  function consumeFixtureDispatch({inputs,approvalBytes,context,operation,requestBytes,expectedCheckpoint}){
    need(custody&&Buffer.isBuffer(requestBytes),'FIXTURE_CUSTODY_REQUIRED');
    const b=context.contract.budget,a=approvedOperation(context,operation.kind,operation.route);
    need(context.contract.profile_id==='fixture-catalog-lookup/0.1'&&operation.kind==='catalog.item.read'&&
      a?.allowance.category==='LOCAL'&&a.allowance.max_attempts_per_call===1&&a.allowance.max_retries_per_call===0&&
      b.hard_max_dispatch_attempts===1&&b.hard_max_rpc_dispatch_attempts===0&&context.remainingMs()>0&&
      requestBytes.length<=b.max_payload_bytes&&requestBytes.equals(enc(context.contract.input.value))&&
      typeof context.binding.run_id==='string'&&context.binding.run_id.length>0&&context.binding.run_id.length<=128&&
      pin(context.binding.start_digest)&&pin(context.contract.contract_digest),'FIXTURE_DISPATCH_SCOPE');
    return transaction(custodyDb,()=>transaction(db,()=>{
      const latest=review(inputs,approvalBytes);
      need(latest.status==='REVIEW_SIGNATURES_VALID'&&latest.reviewed_distribution_candidate===true&&
        latest.build_provenance==='FIXED_LOCAL_BUILD_CANDIDATE'&&latest.policy_checkpoint===expectedCheckpoint&&context.remainingMs()>0&&
        Date.parse(context.start.registered_at)<=now()&&now()<Date.parse(context.start.deadline),'FIXTURE_DISPATCH_REVOKED');
      const statement=JSON.parse(approvalBytes).statement;
      need(context.contract.module.module_id===statement.module_id&&context.contract.module.module_digest===statement.source_sha256,'FIXTURE_DISPATCH_BINDING');
      const token=randomBytes(32).toString('hex');
      custodyDb.prepare('INSERT INTO mdk_fixture_dispatch VALUES(?,?,?,?,?,?,?,?,?,?)').run(realm,context.binding.run_id,context.binding.start_digest,context.contract.contract_digest,
        operation.kind,latest.policy_checkpoint,latest.statement_sha256,sha(requestBytes),token,'CONSUMED_UNCONFIRMED');
      return token;
    }));
  }
  function recordFixtureResponse(token){
    need(custody&&pin(token),'FIXTURE_RESPONSE_INVALID');
    const result=custodyDb.prepare("UPDATE mdk_fixture_dispatch SET state='RESPONSE_RECORDED' WHERE realm=? AND token=? AND state='CONSUMED_UNCONFIRMED'").run(realm,token);
    need(result.changes===1,'FIXTURE_RESPONSE_INVALID');
  }
  return Object.freeze({installPolicy,review,checkOperation,preparePolicy,reconcilePolicy,consumeFixtureDispatch,recordFixtureResponse});

}
