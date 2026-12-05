// Explicit consent for exact code diff only; no publication primitive.
import {ContributionError} from './contract.mjs';
export const CONSENT_SCOPE='public_github_draft_pr_exact_patch';
export const CONSENT_REPOSITORY='Sedoff726/aisn-agent-gateway';
export const CONSENT_PATH='/v1/contributions/publication-consent';
export const ADMIN_CONSENT_PATH='/v1/operator/publication-consent';
const exact=(v,ks)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===ks.length&&ks.every(k=>Object.hasOwn(v,k));
const sha=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const fail=(code,status=400)=>{throw new ContributionError(code,status);};
export function validateConsentDecision(input,header){
  if(!exact(input,['schema_version','scope','repository','submission_sha256','patch_sha256','expected_revision','decision'])||input.schema_version!==1||
    input.scope!==CONSENT_SCOPE||input.repository!==CONSENT_REPOSITORY||!sha(input.submission_sha256)||!sha(input.patch_sha256)||
    !Number.isSafeInteger(input.expected_revision)||input.expected_revision<0||input.expected_revision>=Number.MAX_SAFE_INTEGER||
    !['grant','revoke'].includes(input.decision))fail('INVALID_INPUT');
  if(header!==(input.decision==='grant'?'public-github-draft-pr-exact-patch':'withdraw-public-github-draft-pr-exact-patch'))fail('PUBLICATION_CONSENT_REQUIRED',403);
  return input;
}
export function consentView(row,patchSha,saved,{operator=false}={}){
  const same=!!saved&&saved.submission_sha256===row.digest&&saved.patch_sha256===patchSha;
  const current=same?saved.decision:'not_granted';
  const result={schema_version:1,receipt_id:row.id,scope:CONSENT_SCOPE,repository:CONSENT_REPOSITORY,
    submission_sha256:row.digest,patch_sha256:patchSha,revision:saved?.revision??0,consent:current,updated_at:same?saved.updated_at:null,
    published:false,applied:false};
  if(operator)result.eligible_for_next_review_gate=current==='granted'&&row.classification==='unverified'&&row.state==='accepted'&&patchSha!==null;
  return result;
}
export function nextConsent(row,patchSha,saved,input){
  const current=consentView(row,patchSha,saved);
  if(patchSha===null||input.submission_sha256!==row.digest||input.patch_sha256!==patchSha||input.expected_revision!==current.revision)
    fail('PUBLICATION_CONSENT_CONFLICT',409);
  if(input.decision==='grant'&&(row.classification!=='unverified'||row.state!=='accepted'))fail('PUBLICATION_CONSENT_NOT_AVAILABLE',409);
  if(input.decision==='revoke'&&current.consent!=='granted')fail('PUBLICATION_CONSENT_CONFLICT',409);
  if(input.decision==='grant'&&current.consent==='granted')fail('PUBLICATION_CONSENT_CONFLICT',409);
  return {receipt_id:row.id,submission_sha256:row.digest,patch_sha256:patchSha,revision:current.revision+1,decision:input.decision==='grant'?'granted':'revoked'};
}
