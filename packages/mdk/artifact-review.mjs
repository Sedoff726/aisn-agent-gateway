// Host-side offline decision binding. No runtime, publication or key generation.
import {createHash,createPublicKey,KeyObject,sign,verify} from 'node:crypto';
import {verifyModulePackage} from './module-package.mjs';
import {verifyModuleSubmission} from './module-submission.mjs';
import {verifyLocalBuild} from './build-provenance.mjs';
import {normalizeSubmission} from '../contribution/contract.mjs';

export const FORMAT='AISN-MDK-ARTIFACT-REVIEW-v1';
export const EVIDENCE_KINDS=Object.freeze(['source_security_review','dependency_provenance_review','rights_review',
  'isolated_build_review','isolated_behavior_review','negative_boundary_review']);
const MAX_ARTIFACT=1024*1024,MAX_REPORT=65536,MAX_LIFETIME=7*86400000,MAX_REVOCATION_AGE=86400000;
const sha=b=>createHash('sha256').update(b).digest('hex');
const pin=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v);
const exact=(v,ks)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===ks.length&&ks.every(k=>Object.hasOwn(v,k));
const need=(ok,code)=>{if(!ok)throw Error(code);};
const canonical=v=>Buffer.from(JSON.stringify(v),'utf8');
const iso=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d\d:\d\d:\d\d\.\d{3}Z$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const signedBytes=(domain,...values)=>Buffer.concat([Buffer.from(domain+'\0'),canonical(values)]);
const SIGN_REVIEW=FORMAT+'/SECURITY_REVIEW';
const SIGN_OWNER=FORMAT+'/OWNER_DISTRIBUTION_CANDIDATE';
const signatureHex=v=>typeof v==='string'&&/^[a-f0-9]{128}$/.test(v);
export const ARTIFACT_FLAGS=Object.freeze({authority:'UNVERIFIED',runtime_admission:'DENIED',protected_qualification:'NOT_RUN',
  live_execution:'NOT_RUN',publication_authorized:false,registration_authorized:false,operation_authorized:false});
function publicKey(key){
  // Trusted host supplies a public KeyObject, never a contributor key.
  const k=key;
  need(k instanceof KeyObject,'TRUST_KEY_INVALID');
  need(k.type==='public'&&k.asymmetricKeyType==='ed25519','TRUST_KEY_INVALID');
  return k;
}
export function reviewKeyPin(key){return sha(publicKey(key).export({format:'der',type:'spki'}));}
function privateKey(key,expected){
  need(key instanceof KeyObject&&key.type==='private'&&key.asymmetricKeyType==='ed25519'&&reviewKeyPin(createPublicKey(key))===expected,'SIGNER_KEY_MISMATCH');
  return key;
}
function trustKeys(trust){
  need(exact(trust,['reviewer','owner','revocations']),'TRUST_CONFIG_REQUIRED');
  const get=role=>{
    const v=trust[role];need(exact(v,['key','sha256'])&&pin(v.sha256)&&reviewKeyPin(v.key)===v.sha256,'TRUST_KEY_PIN_MISMATCH');
    return {key:publicKey(v.key),sha256:v.sha256};
  };
  const reviewer=get('reviewer'),owner=get('owner');
  need(reviewer.sha256!==owner.sha256,'SEPARATE_REVIEW_AND_OWNER_REQUIRED');
  return {reviewer,owner};
}
function liveTrust(trust,statement,now){
  const keys=trustKeys(trust),r=trust.revocations;
  need(Number.isSafeInteger(now)&&exact(r,['as_of','valid_until','statement_sha256','key_sha256','bundle_sha256','artifact_sha256'])&&iso(r.as_of)&&iso(r.valid_until),'REVOCATION_STATE_REQUIRED');
  for(const field of ['statement_sha256','key_sha256','bundle_sha256','artifact_sha256'])need(Array.isArray(r[field])&&r[field].length<=4096&&r[field].every(pin)&&new Set(r[field]).size===r[field].length,'REVOCATION_STATE_INVALID');
  need(Date.parse(r.as_of)<=now&&now<Date.parse(r.valid_until)&&Date.parse(r.valid_until)-Date.parse(r.as_of)<=MAX_REVOCATION_AGE,'REVOCATION_STATE_STALE');
  need(!r.bundle_sha256.includes(statement.bundle_sha256)&&!r.artifact_sha256.includes(statement.artifact_sha256)&&!r.statement_sha256.includes(sha(canonical(statement)))&&!r.key_sha256.includes(keys.reviewer.sha256)&&!r.key_sha256.includes(keys.owner.sha256),'REVIEW_REVOKED');
  need(Date.parse(statement.issued_at)<=now&&now<Date.parse(statement.expires_at),'REVIEW_EXPIRED_OR_FUTURE');
  return keys;
}
function bytes(b,max,code){need(Buffer.isBuffer(b)&&b.length>0&&b.length<=max,code);return b;}
function orderedEvidence(reports,binding){
  need(Array.isArray(reports)&&reports.length===EVIDENCE_KINDS.length,'INDEPENDENT_REVIEW_EVIDENCE_REQUIRED');
  return reports.map((r,i)=>{
    need(exact(r,['kind','report','details'])&&r.kind===EVIDENCE_KINDS[i],'INDEPENDENT_REVIEW_EVIDENCE_REQUIRED');
    const detail_sha256=sha(bytes(r.details,MAX_REPORT,'REVIEW_REPORT_LIMIT'));
    const expected={format:binding.build_sha256?'AISN-MDK-REVIEW-EVIDENCE-v2':'AISN-MDK-REVIEW-EVIDENCE-v1',kind:r.kind,...binding,outcome:'PASS',detail_sha256};
    need(bytes(r.report,MAX_REPORT,'REVIEW_REPORT_LIMIT').equals(canonical(expected)),'REVIEW_REPORT_BINDING_OR_OUTCOME_INVALID');
    return {kind:r.kind,report_sha256:sha(r.report),detail_sha256};
  });
}
function acceptReceipt(row,submissionHash,s){
  need(exact(row,['receipt_id','sha256','received_at','updated_at','classification','review_status','submission'])&&uuid(row.receipt_id)&&
    row.sha256===submissionHash&&row.classification==='unverified'&&row.review_status==='accepted'&&iso(row.received_at)&&iso(row.updated_at)&&
    Date.parse(row.received_at)<=Date.parse(row.updated_at)&&canonical(normalizeSubmission(row.submission)).equals(canonical(s)),'ACCEPTED_PRIVATE_REVIEW_REQUIRED');
}
// Called with host-retained exact bytes and an authenticated owner capture.
// Capture authentication and substantive review are external prerequisites;
// the signature attests the reviewer's decision, not a proof of code safety.
export function makeArtifactReview({packageBytes,submission,acceptedReceipt,artifactBytes,reports,issuedAt,expiresAt,buildRoot,expectedBuildSha256,privateReview,expectedPrivateReviewSha256}){
  const pkg=verifyModulePackage(packageBytes),s=normalizeSubmission(submission),p=verifyModuleSubmission(s,pkg.bundle_sha256);
  need(pkg.license==='Apache-2.0'&&p.module_id===pkg.module_id,'PACKAGE_SUBMISSION_MISMATCH');
  const submission_sha256=sha(canonical(s));acceptReceipt(acceptedReceipt,submission_sha256,s);
  const artifact=bytes(artifactBytes,MAX_ARTIFACT,'ARTIFACT_LIMIT');
  need(iso(issuedAt)&&iso(expiresAt)&&Date.parse(acceptedReceipt.updated_at)<=Date.parse(issuedAt)&&
    Date.parse(expiresAt)>Date.parse(issuedAt)&&Date.parse(expiresAt)-Date.parse(issuedAt)<=MAX_LIFETIME,'REVIEW_WINDOW_INVALID');
  let provenance={};
  if([buildRoot,expectedBuildSha256,privateReview,expectedPrivateReviewSha256].some(v=>v!==undefined)){
    need(typeof buildRoot==='string'&&pin(expectedBuildSha256)&&pin(expectedPrivateReviewSha256)&&privateReview,'BUILD_REVIEW_INPUT_REQUIRED');
    const {review_sha256,private_owner_attestation,publication_consent,...body}=privateReview;
    need(review_sha256===sha(canonical(body))&&sha(canonical(privateReview))===expectedPrivateReviewSha256&&
      private_owner_attestation==='exact_private_patch_reviewed'&&publication_consent==='NOT_EVALUATED'&&
      body.format==='AISN-BRIDGE-PRIVATE-REVIEW-v1'&&body.scope==='private_owner_exact_patch_applicability'&&
      body.local_apply_check===true&&body.repo_write===false&&body.publication_authorized===false&&
      body.receipt_id===acceptedReceipt.receipt_id&&body.accepted_record_sha256===sha(canonical(acceptedReceipt))&&
      body.submission_sha256===submission_sha256&&body.patch_sha256===sha(s.patch.diff)&&body.base_commit===s.patch.base_commit&&
      body.local_head===s.patch.base_commit&&body.license===pkg.license,'PRIVATE_BUILD_REVIEW_MISMATCH');
    const raw=JSON.parse(packageBytes),capture=verifyLocalBuild(buildRoot,raw.module_slug,expectedBuildSha256);
    need(capture.entryBytes.equals(artifact),'BUILD_ARTIFACT_MISMATCH');
    for(const f of raw.files){
      const path='packages/modules/'+raw.module_slug+'/'+f.path;
      need(capture.manifest.files.some(r=>r.path===path&&r.sha256===f.sha256),'BUILD_SOURCE_PACKAGE_MISMATCH');
    }
    provenance={build_sha256:capture.sha256,entrypoint:capture.manifest.entrypoint,
      private_review_sha256:expectedPrivateReviewSha256,base_commit:s.patch.base_commit};
  }
  return {format:FORMAT,scope:provenance.build_sha256?'EXACT_FIXED_BUILD_CANDIDATE_ONLY':'LEGACY_SIGNATURE_FIXTURE_ONLY',module_id:pkg.module_id,profile_id:pkg.profile_id,license:pkg.license,
    bundle_sha256:pkg.bundle_sha256,source_sha256:pkg.source_sha256,submission_sha256,patch_sha256:sha(s.patch.diff),
    base_commit:s.patch.base_commit,receipt_id:acceptedReceipt.receipt_id,receipt_sha256:sha(canonical(acceptedReceipt)),
    artifact_sha256:sha(artifact),artifact_bytes:artifact.length,artifact_format:provenance.build_sha256?'FIXED_LOCAL_BUILD_V1':'OPAQUE_BUILD_BYTES_V1',...provenance,
    evidence:orderedEvidence(reports,{bundle_sha256:pkg.bundle_sha256,artifact_sha256:sha(artifact),submission_sha256,...provenance}),issued_at:issuedAt,expires_at:expiresAt};
}
function matchStatement(inputs,statement){
  const expected=makeArtifactReview(inputs);
  need(canonical(expected).equals(canonical(statement)),'EXACT_REVIEW_MISMATCH');return expected;
}
export function reviewStatementSha256(statement){return sha(canonical(statement));}
function verifyReviewer(statement,envelope,key){
  need(exact(envelope,['role','key_sha256','signature_hex'])&&envelope.role==='SECURITY_REVIEWER'&&envelope.key_sha256===key.sha256&&signatureHex(envelope.signature_hex)&&
    verify(null,signedBytes(SIGN_REVIEW,statement),key.key,Buffer.from(envelope.signature_hex,'hex')),'REVIEW_SIGNATURE_INVALID');
}
function verifyOwner(statement,reviewer,envelope,key){
  need(exact(envelope,['role','key_sha256','signature_hex'])&&envelope.role==='OWNER_APPROVER'&&envelope.key_sha256===key.sha256&&signatureHex(envelope.signature_hex)&&
    verify(null,signedBytes(SIGN_OWNER,statement,reviewer),key.key,Buffer.from(envelope.signature_hex,'hex')),'OWNER_SIGNATURE_INVALID');
}
// No API chooses a key from the package or trusts a caller-supplied "PASS".
// These functions are operator-side signing primitives; explicit approval
// attests substantive review. Ordinary tests use only ephemeral fixture keys.
export function signSecurityReview(inputs,{trust,privateKey:secret,expectedStatementSha256,approveIndependentReview,now=Date.now()}){
  need(approveIndependentReview===true&&pin(expectedStatementSha256),'EXPLICIT_SECURITY_REVIEW_REQUIRED');
  const statement=makeArtifactReview(inputs);need(reviewStatementSha256(statement)===expectedStatementSha256,'EXACT_REVIEW_MISMATCH');
  const {reviewer}=liveTrust(trust,statement,now);
  return {statement,reviewer:{role:'SECURITY_REVIEWER',key_sha256:reviewer.sha256,
    signature_hex:sign(null,signedBytes(SIGN_REVIEW,statement),privateKey(secret,reviewer.sha256)).toString('hex')}};
}
export function signOwnerApproval(inputs,security,{trust,privateKey:secret,expectedStatementSha256,approveDistributionCandidate,now=Date.now()}){
  need(approveDistributionCandidate===true&&pin(expectedStatementSha256),'EXPLICIT_OWNER_APPROVAL_REQUIRED');
  need(exact(security,['statement','reviewer']),'SECURITY_REVIEW_REQUIRED');
  const statement=matchStatement(inputs,security.statement);need(reviewStatementSha256(statement)===expectedStatementSha256,'EXACT_REVIEW_MISMATCH');
  const {reviewer,owner}=liveTrust(trust,statement,now);
  verifyReviewer(statement,security.reviewer,reviewer);
  return {statement,reviewer:security.reviewer,owner:{role:'OWNER_APPROVER',key_sha256:owner.sha256,
    signature_hex:sign(null,signedBytes(SIGN_OWNER,statement,security.reviewer),privateKey(secret,owner.sha256)).toString('hex')}};
}
export function verifyReviewedArtifact(inputs,approval,{trust,now=Date.now()}={}){
  try{
    need(exact(approval,['statement','reviewer','owner']),'SIGNED_REVIEW_REQUIRED');
    const statement=matchStatement(inputs,approval.statement),{reviewer,owner}=liveTrust(trust,statement,now);
    verifyReviewer(statement,approval.reviewer,reviewer);verifyOwner(statement,approval.reviewer,approval.owner,owner);
    return {...ARTIFACT_FLAGS,status:'REVIEW_SIGNATURES_VALID',statement_sha256:reviewStatementSha256(statement),
      artifact_sha256:statement.artifact_sha256,bundle_sha256:statement.bundle_sha256,
      trust_scope:'HOST_CONFIGURED_REVIEW_KEYS_ONLY',reviewed_distribution_candidate:Boolean(statement.build_sha256),build_provenance:statement.build_sha256?'FIXED_LOCAL_BUILD_CANDIDATE':'LEGACY_SIGNATURE_FIXTURE_ONLY'};
  }catch{return {...ARTIFACT_FLAGS,status:'DENIED',code:'ARTIFACT_REVIEW_NOT_ESTABLISHED',reviewed_distribution_candidate:false};}
}
// Untrusted serialized approval is data only. Require byte-exact canonical JSON,
// which also rejects duplicate keys, alternate encodings and trailing content.
export function verifyReviewedArtifactBytes(inputs,raw,options){
  try{
    const b=bytes(raw,16384,'APPROVAL_LIMIT'),v=JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(b));
    need(b.equals(canonical(v)),'APPROVAL_ENCODING_INVALID');
    return verifyReviewedArtifact(inputs,v,options);
  }catch{return {...ARTIFACT_FLAGS,status:'DENIED',code:'ARTIFACT_REVIEW_NOT_ESTABLISHED',reviewed_distribution_candidate:false};}
}
export function admitExternalModuleExecution(){
  // No caller claims, signing keys, signed approval or local receipts may open
  // this gate until separately qualified runtime and operation authorization.
  return {...ARTIFACT_FLAGS,status:'DENIED',code:'EXTERNAL_MODULE_RUNTIME_NOT_QUALIFIED'};
}
