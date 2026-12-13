// Offline package-to-Bridge mapping. No automatic prepare-state, network or publication.
import {verifyModulePackage,modulePackageFromFiles} from './module-package.mjs';
import {normalizeSubmission,MAX_BODY} from '../contribution/contract.mjs';
import {renderMdkPatch,parseMdkPatch,mdkPatchMetadata,mdkBundlePin} from '../contribution/mdk-patch.mjs';
const need=(ok,code)=>{if(!ok)throw Error(code);};
const pin=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const base=v=>typeof v==='string'&&/^[a-f0-9]{40}$/.test(v)&&v!=='0'.repeat(40);
export function prepareModuleSubmission(raw,{baseCommit,expectedBundleSha256,approvePrivateReview}={}){
  need(approvePrivateReview===true&&base(baseCommit)&&pin(expectedBundleSha256),'EXPLICIT_MODULE_REVIEW_REQUIRED');
  const summary=verifyModulePackage(raw);
  need(summary.bundle_sha256===expectedBundleSha256,'MODULE_BUNDLE_MISMATCH');
  need(summary.license==='Apache-2.0','BRIDGE_LICENSE_UNSUPPORTED');
  const pkg=JSON.parse(raw.toString('utf8')),meta=mdkPatchMetadata(pkg.module_slug,pkg.bundle_sha256);
  const submission=normalizeSubmission({schema_version:1,kind:'code_patch',title:meta.title,summary:meta.summary,
    consent:{private_review:true,public_posting:false,authorized_by_operator:true},
    patch:{base_commit:baseCommit,diff:renderMdkPatch(pkg.module_slug,pkg.files),license:'Apache-2.0',
      rights_confirmed:true,provenance:meta.provenance}});
  verifyModuleSubmission(submission,expectedBundleSha256);
  return submission;
}
export function verifyModuleSubmission(raw,expectedBundleSha256){
  const s=normalizeSubmission(raw);
  need(s.kind==='code_patch'&&base(s.patch.base_commit),'INVALID_MODULE_SUBMISSION');
  const group=parseMdkPatch(s.patch.diff),claimed=mdkBundlePin(s.patch.provenance);
  need(group!==null&&claimed!==null,'INVALID_MODULE_SUBMISSION');
  const rawPackage=modulePackageFromFiles(group.slug,s.patch.license,group.files),summary=verifyModulePackage(rawPackage);
  need(summary.bundle_sha256===claimed&&(expectedBundleSha256===undefined||expectedBundleSha256===claimed),'MODULE_BUNDLE_MISMATCH');
  return {...summary, status:'MODULE_SUBMISSION_BYTES_VALID',base_commit:s.patch.base_commit,
    bridge_submission:'WIRE_FORMAT_VALID_DELIVERY_UNKNOWN',private_review:'DECLARED_NOT_VERIFIED'};
}
export function checkModuleSubmissionBytes(raw){
  need(Buffer.isBuffer(raw)&&raw.length>0&&raw.length<=MAX_BODY+1,'MODULE_SUBMISSION_LIMIT');
  const v=JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(raw));
  need(raw.equals(Buffer.from(JSON.stringify(normalizeSubmission(v))+'\n')),'MODULE_SUBMISSION_NONCANONICAL');
  return verifyModuleSubmission(v);
}
