import test from 'node:test';
import assert from 'node:assert/strict';
import {CONSENT_SCOPE,CONSENT_REPOSITORY,validateConsentDecision,consentView,nextConsent} from '../packages/contribution/publication-consent.mjs';
const row={id:'fixture',digest:'a'.repeat(64),state:'accepted',classification:'unverified'};
const patch='b'.repeat(64);
const grant={schema_version:1,scope:CONSENT_SCOPE,repository:CONSENT_REPOSITORY,submission_sha256:row.digest,patch_sha256:patch,expected_revision:0,decision:'grant'};
const header='public-github-draft-pr-exact-patch';
test('explicit bounded digest and repository-specific consent; no inherited private consent',()=>{
 assert.deepEqual(validateConsentDecision(grant,header),grant);
 for(const v of [{...grant,decision:'publish'},{...grant,scope:'other'},{...grant,repository:'other/repo'},{...grant,expected_revision:-1},{...grant,submission_sha256:'invalid'},{...grant,extra:true}])assert.throws(()=>validateConsentDecision(v,header),/INVALID_INPUT/);
 assert.throws(()=>validateConsentDecision(grant,'private-review-only'),/PUBLICATION_CONSENT_REQUIRED/);
 assert.equal(consentView(row,patch,null).consent,'not_granted');
 assert.equal(consentView(row,patch,null,{operator:true}).eligible_for_next_review_gate,false);
});
test('grant requires accepted unclassified patch; excludes controls, nonpatch and digest changes',()=>{
 assert.equal(nextConsent(row,patch,null,grant).decision,'granted');
 for(const r of [{...row,state:'received'},{...row,state:'reviewing'},{...row,state:'rejected'},{...row,classification:'controlled'}])assert.throws(()=>nextConsent(r,patch,null,grant),/PUBLICATION_CONSENT_NOT_AVAILABLE/);
 assert.throws(()=>nextConsent(row,null,null,grant),/PUBLICATION_CONSENT_CONFLICT/);
 assert.throws(()=>nextConsent(row,'c'.repeat(64),null,grant),/PUBLICATION_CONSENT_CONFLICT/);
});
test('revision prevents stale grant/revocation; no publication or identity claim',()=>{
 const saved={...nextConsent(row,patch,null,grant),updated_at:'2026-12-05T03:00:00.000Z'};
 assert.equal(consentView(row,patch,saved,{operator:true}).eligible_for_next_review_gate,true);
 assert.equal(consentView({...row,classification:'controlled'},patch,saved,{operator:true}).eligible_for_next_review_gate,false);
 assert.equal(consentView(row,patch,saved).published,false);
 assert.throws(()=>nextConsent(row,patch,saved,grant),/PUBLICATION_CONSENT_CONFLICT/);
 const revoke={...grant,decision:'revoke',expected_revision:1};
 assert.throws(()=>validateConsentDecision(revoke,header),/PUBLICATION_CONSENT_REQUIRED/);
 assert.deepEqual(validateConsentDecision(revoke,'withdraw-public-github-draft-pr-exact-patch'),revoke);
 const withdrawn=nextConsent(row,patch,saved,revoke);
 assert.equal(withdrawn.revision,2);assert.equal(withdrawn.decision,'revoked');
 assert.throws(()=>nextConsent(row,patch,withdrawn,grant),/PUBLICATION_CONSENT_CONFLICT/);
 assert.equal(consentView(row,patch,withdrawn,{operator:true}).eligible_for_next_review_gate,false);
});

test('MCP schema pins repository, scope and exact revision contract',async()=>{
 const {default:schema}=await import('../schema/publication-consent.input.json',{with:{type:'json'}});
 assert.deepEqual(schema.required,Object.keys(grant));
 assert.equal(schema.additionalProperties,false);
 assert.equal(schema.properties.scope.const,CONSENT_SCOPE);
 assert.equal(schema.properties.repository.const,CONSENT_REPOSITORY);
 assert.equal(schema.properties.expected_revision.maximum,Number.MAX_SAFE_INTEGER-1);
 assert.deepEqual(schema.properties.decision.enum,['grant','revoke']);
});
