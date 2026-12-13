// M09.5: exact staging review record, never a protected or live qualification.
// All evidence inputs are trusted-operator pins, not agent assertions.
import { isDeepStrictEqual as same } from 'node:util';
import { digest,jsonBytes,requireJournal as check } from '../broker/journal/primitives.mjs';
import { verifyAmsRoleHandoff } from './ams-staging-admission.mjs';
import { prepareProtectedAmsRuntime } from './protected-runtime-plan.mjs';
import { resolveStagingCheckpoint } from './staging-checkpoint.mjs';
import { exact,hash,readStagingHolder } from './staging-holder.mjs';
import { assessStagedSystemCapture } from './independent-assessment.mjs';
const flags=()=>({authority:'UNVERIFIED',verdict:'UNKNOWN',coverage:'UNPROVEN',
  protected_qualification:'NOT_RUN',live_execution:'NOT_RUN',runtime_admission:'DENIED'});
const deny=()=>({...flags(),status:'DENIED',code:'REVIEW_EVIDENCE_UNAVAILABLE'});
// Re-resolve the actual closed history and signed artifact, not a role's
// printed CURRENT marker or a caller-provided digest of an alleged result.
export function prepareQualificationReview(input={}) {
  try {
    check(exact(input,['handoff','role_uids','expected_plan_sha256','expected_checkpoint_id','journal','holder','directory']),'REVIEW_CONFIG');
    const {handoff,role_uids,expected_plan_sha256,expected_checkpoint_id,journal,holder,directory}=input;
    check(hash(expected_plan_sha256)&&hash(expected_checkpoint_id),'REVIEW_CONFIG');
    const a=verifyAmsRoleHandoff(handoff),p=prepareProtectedAmsRuntime({handoff,role_uids});
    check(a.status==='STAGING_BINDING_MATCH'&&p.status==='PLAN_ONLY'&&p.plan_sha256===expected_plan_sha256,'REVIEW_BINDING');
    check(same(journal.start,a.stage)&&same(journal.registry,a.registry)&&same(holder.start,a.stage)&&holder.public_key===a.witness_public_key,'REVIEW_BINDING');
    const r=resolveStagingCheckpoint({journal,holder,directory,expectedId:expected_checkpoint_id});
    check(r.checkpoint_state==='CURRENT'&&r.integrity==='PIN_MATCH'&&r.id===expected_checkpoint_id&&r.staging_semantics==='MATCH'&&
      r.head.identity.start_digest===p.plan.stage_sha256&&hash(r.result_sha256),'REVIEW_EVIDENCE');
    const held=readStagingHolder(holder);
    check(held.latest?.id===r.id&&same(held.history.at(-1).head,r.head),'REVIEW_EVIDENCE');
    const assessment=assessStagedSystemCapture({...journal,expected:r.head,expectedHistory:held.history});
    check(assessment.staging_semantics==='MATCH'&&assessment.semantic_outcome==='UNKNOWN'&&assessment.result_sha256===r.result_sha256,'REVIEW_EVIDENCE');
    const report={format:'AISN-M09-STAGING-REVIEW-v2',scope:'LOOPBACK_STAGING_ONLY',
      ...flags(),offline_staging:'PIN_MATCH',checkpoint_id:r.id,result_sha256:r.result_sha256,
      plan_sha256:p.plan_sha256,stage_sha256:p.plan.stage_sha256,head:r.head,
      assessment_sha256:digest(jsonBytes(assessment)),semantic_outcome:assessment.semantic_outcome,
      result_scope:'LOCAL_PROJECTION_ONLY',canonical_result:assessment.finite_predicates.canonical_result,
      required_gates:[...p.plan.required_gates,
        {gate:'independent_codex_work_review',status:'NOT_RUN'},
        {gate:'live_tls_provider_compatibility',status:'NOT_RUN'}],
      blockers:['PROTECTED_RUNTIME_NOT_QUALIFIED','LIVE_SOURCE_NOT_QUALIFIED']};
    return {...flags(),status:'REVIEW_READY_UNQUALIFIED',report,review_sha256:digest(jsonBytes(report))};
  }catch{return deny();}
}
// No supplied review hash, status list or older M05 qualification can activate
// anything. A future independently reviewed admission must use real evidence.
export function decideLiveQualification() {
  return {...flags(),status:'DENIED',code:'LIVE_QUALIFICATION_REQUIRED'};
}
