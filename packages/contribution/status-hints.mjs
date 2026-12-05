// Advisory, opt-in response extension. Never grants consent or authorizes a write.
export const HINT_HEADER='AISN-Status-Hints';
export const HINT_VERSION='next-action-v1';
export const NEXT_ACTIONS=Object.freeze([
  'await_owner_review','no_further_action','publication_unavailable',
  'review_optional_publication_consent','await_owner_plan','review_and_confirm_plan',
  'await_owner_dispatch','publication_consent_withdrawn','publication_outcome_unknown','draft_verified'
]);
export function nextAction({review,eligible,publicationEnabled,published,consent,planState}){
  // Once dispatched, never suggest a new grant/confirmation or retry, even after revocation.
  if(published===null)return 'publication_outcome_unknown';
  if(published===true)return 'draft_verified';
  if(review==='rejected')return 'no_further_action';
  if(review!=='accepted')return 'await_owner_review';
  if(!eligible)return 'no_further_action';
  if(!publicationEnabled)return 'publication_unavailable';
  if(consent==='revoked')return 'publication_consent_withdrawn';
  if(consent!=='granted')return 'review_optional_publication_consent';
  if(planState==='awaiting_confirmation')return 'review_and_confirm_plan';
  if(planState==='confirmed')return 'await_owner_dispatch';
  return 'await_owner_plan';
}
