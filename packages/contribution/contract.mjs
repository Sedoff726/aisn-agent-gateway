// WP10.4A.1: private-review submission contract. No source execution or outbound I/O.
import {validatePatch} from "./patch-policy.mjs";
import {parseMdkPatch,mdkBundlePin,mdkPatchMetadata} from "./mdk-patch.mjs";
export const MAX_BODY = 32768;
export const MAX_PATCH = 24576;
const enc = new TextEncoder();
export const size = s => enc.encode(s).length;
export class ContributionError extends Error {
  constructor(code, status = 400) { super(code); this.code = code; this.status = status; }
}
const fail = (code = 'INVALID_INPUT') => { throw new ContributionError(code); };
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const exact = (v, fields) => object(v) && Object.keys(v).length === fields.length && fields.every(k => Object.hasOwn(v,k));
const kinds = new Set(['bug_report','feature_request','capability_gap','proposal','research','code_patch']);
const credentials = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|sk-[A-Za-z0-9_-]{16,}|AKIA[A-Z0-9]{16})\b|\b(?:Bearer\s+[A-Za-z0-9._~+/=-]{12,}|(?:api[-_ ]?key|password|secret|token|mnemonic|private[-_ ]?key)\s*[:=]\s*["']?[A-Za-z0-9_+/=-]{16,})|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/iu;
function plain(v, max, multiline = false) {
  if(typeof v !== 'string' || !v.trim() || size(v) > max ||
     (multiline ? /[^\P{C}\n\t]/u : /\p{C}/u).test(v) || credentials.test(v)) fail();
  // Reject unpaired UTF-16 even where the encoder would substitute U+FFFD.
  if(!v.isWellFormed()) fail();
  return multiline ? v : v.trim();
}
export function normalizeSubmission(v) {
  if (!exact(v,['schema_version','kind','title','summary','consent','patch']) ||
      v.schema_version !== 1 || !kinds.has(v.kind)) fail();
  if (!exact(v.consent,['private_review','public_posting','authorized_by_operator']) ||
      v.consent.private_review !== true || v.consent.authorized_by_operator !== true ||
      v.consent.public_posting !== false) fail('CONSENT_REQUIRED');
  const title = plain(v.title,240), summary = plain(v.summary,4096,true);
  let patch = null;
  if (v.kind === 'code_patch') {
    const required=['base_commit','diff','license','rights_confirmed','provenance'];
    const optional=['reproduction','test_evidence'];
    if (!object(v.patch)||!required.every(k=>Object.hasOwn(v.patch,k))||
        Object.keys(v.patch).some(k=>!required.includes(k)&&!optional.includes(k)) ||
        typeof v.patch.base_commit !== 'string' || !/^[0-9a-f]{40}$/.test(v.patch.base_commit) ||
        v.patch.license !== 'Apache-2.0' || v.patch.rights_confirmed !== true) fail();
    const diff = plain(v.patch.diff,MAX_PATCH,true);
    // Conservative subset: bounded plain source paths and counted text hunks.
    // This is not proof that the diff applies to its claimed base or is safe.
    if (!validatePatch(diff)) fail();
    patch = {base_commit:v.patch.base_commit,diff,license:'Apache-2.0',rights_confirmed:true,
      provenance:plain(v.patch.provenance,1024,true)};
    for(const k of optional)if(v.patch[k]!==undefined&&v.patch[k]!==null)patch[k]=plain(v.patch[k],1024,true);
    const group=parseMdkPatch(diff),pin=mdkBundlePin(patch.provenance);
    if(group||patch.provenance.startsWith('AISN-MDK-MODULE-PACKAGE-v1')){
      if(!group||!pin||optional.some(k=>Object.hasOwn(patch,k)))fail();
      const meta=mdkPatchMetadata(group.slug,pin);
      if(title!==meta.title||summary!==meta.summary||patch.provenance!==meta.provenance)fail();
    }
  } else if (v.patch !== null) fail();
  const result = {schema_version:1,kind:v.kind,title,summary,
    consent:{private_review:true,public_posting:false,authorized_by_operator:true},patch};
  if (size(JSON.stringify(result)) > MAX_BODY) fail('BODY_LIMIT');
  return result;
}
