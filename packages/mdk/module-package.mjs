// Portable, bounded source-only MDK package. No module loading, network or approval.
import { createHash } from 'node:crypto';
import { constants as F, lstatSync, realpathSync, openSync, fstatSync, readSync, closeSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {MDK_PATHS as PATHS,MDK_CONFIG as CONFIG,validMdkSlug as slugOK} from '../contribution/mdk-patch.mjs';

export const FORMAT='AISN-MDK-MODULE-PACKAGE-v1';
export const PROFILE='fixture-catalog-lookup/0.1';
export const MAX_PACKAGE_BYTES=49152;
const MAX_FILE_BYTES=12288, MAX_SOURCE_BYTES=24576;
const LICENSES=['Apache-2.0','MIT','BSD-2-Clause','BSD-3-Clause'];
const SHA=/^[a-f0-9]{64}$/;
const credentials=/-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|sk-[A-Za-z0-9_-]{16,}|AKIA[A-Z0-9]{16})\b|\b(?:Bearer\s+[A-Za-z0-9._~+/=-]{12,}|(?:api[-_ ]?key|password|secret|token|mnemonic|private[-_ ]?key)\s*[:=]\s*["']?[A-Za-z0-9_+/=-]{16,})|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/iu;
const sha=b=>createHash('sha256').update(b).digest('hex');
const bytes=s=>Buffer.byteLength(s,'utf8');
function need(ok,code='INVALID_PACKAGE'){if(!ok)throw new Error(code);}
function exact(x,keys){return x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.getPrototypeOf(x)===Object.prototype&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));}
function validText(s){
  need(typeof s==='string'&&s.isWellFormed()&&s.endsWith('\n')&&bytes(s)>0&&bytes(s)<=MAX_FILE_BYTES&&!/[^\P{C}\n\t]/u.test(s),'INVALID_TEXT');
  need(!credentials.test(s),'SENSITIVE_TEXT');
}
function decode(b){need(Buffer.isBuffer(b),'INVALID_BYTES');return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(b);}
function fileText(path){
  const before=lstatSync(path);need(before.isFile()&&before.nlink===1&&before.size>0&&before.size<=MAX_FILE_BYTES&&!(before.mode&0o111),'UNSAFE_FILE');
  const fd=openSync(path,F.O_RDONLY|F.O_NOFOLLOW|F.O_NONBLOCK);
  try{
    const st=fstatSync(fd);
    need(st.isFile()&&st.nlink===1&&st.ino===before.ino&&st.dev===before.dev&&st.size===before.size&&!(st.mode&0o111),'UNSAFE_FILE');
    const buf=Buffer.alloc(MAX_FILE_BYTES+1);let n=0;
    while(n<buf.length){const count=readSync(fd,buf,n,buf.length-n,null);if(!count)break;n+=count;}
    const after=fstatSync(fd);need(n===st.size&&after.size===st.size&&after.mtimeMs===st.mtimeMs&&after.ctimeMs===st.ctimeMs,'FILE_CHANGED');
    const content=decode(buf.subarray(0,n));validText(content);return content;
  }finally{closeSync(fd);}
}
function dir(path){const st=lstatSync(path);need(st.isDirectory()&&realpathSync(path)===path,'UNSAFE_DIRECTORY');return path;}
function oneLine(text,line){return text.split('\n').filter(l=>l===line).length===1;}
function coreOf(input){
  need(exact(input,['format','module_slug','module_id','profile_id','source_sha256','license','rights_assertion','files','bundle_sha256']));
  const {format,module_slug:slug,module_id,profile_id,source_sha256,license,rights_assertion,files,bundle_sha256}=input;
  need(format===FORMAT&&slugOK(slug)&&module_id===`fixture.mdk.${slug}.lookup`&&profile_id===PROFILE&&LICENSES.includes(license)&&rights_assertion==='EXPORTER_DECLARATION_ONLY'&&typeof source_sha256==='string'&&SHA.test(source_sha256)&&typeof bundle_sha256==='string'&&SHA.test(bundle_sha256));
  need(Array.isArray(files)&&files.length===PATHS.length);
  let total=0;const items=[];
  for(let i=0;i<PATHS.length;i++){
    const f=files[i];need(exact(f,['path','sha256','content'])&&f.path===PATHS[i]&&typeof f.sha256==='string'&&SHA.test(f.sha256));
    validText(f.content);total+=bytes(f.content);need(total<=MAX_SOURCE_BYTES,'SOURCE_LIMIT');need(sha(f.content)===f.sha256,'FILE_HASH_MISMATCH');
    items.push({path:f.path,sha256:f.sha256,content:f.content});
  }
  const fixture=items[2].content,source=items[3];
  need(source.sha256===source_sha256&&oneLine(source.content,`export const MODULE_ID = "${module_id}";`)&&oneLine(source.content,`export const PROFILE_ID = "${PROFILE}";`)&&
    oneLine(fixture,`export const FIXTURE_MODULE_ID = "${module_id}";`)&&oneLine(fixture,`export const FIXTURE_PROFILE_ID = "${PROFILE}";`)&&oneLine(fixture,`export const APPROVED_SOURCE_SHA256 = "${source_sha256}";`),'MANIFEST_PIN_MISMATCH');
  need(items[4].content===CONFIG,'UNSUPPORTED_BUILD_CONFIG');
  return {format,module_slug:slug,module_id,profile_id,source_sha256,license,rights_assertion,files:items};
}
function encode(core){return Buffer.from(JSON.stringify({...core,bundle_sha256:sha(JSON.stringify(core))})+'\n','utf8');}
export function verifyModulePackage(raw){
  need(Buffer.isBuffer(raw)&&raw.length>0&&raw.length<=MAX_PACKAGE_BYTES,'PACKAGE_LIMIT');
  const value=JSON.parse(decode(raw)),core=coreOf(value),expected=encode(core);
  need(raw.equals(expected),'PACKAGE_DIGEST_OR_CANONICAL_MISMATCH');
  return {status:'PACKAGE_BYTES_VALID',format:FORMAT,module_id:core.module_id,profile_id:core.profile_id,
    source_sha256:core.source_sha256,bundle_sha256:value.bundle_sha256,file_count:PATHS.length,license:core.license,
    rights:'DECLARED_NOT_VERIFIED',review:'NOT_REVIEWED',execution:'NOT_RUN',publication_consent:'NOT_GRANTED',
    bridge_submission:'NOT_PREPARED',authority:'UNVERIFIED'};
}
export function exportModulePackage(root,slug,license,confirmRights){
  need(slugOK(slug)&&LICENSES.includes(license)&&confirmRights===true,'EXPORT_RIGHTS_OR_SLUG_REQUIRED');
  const repo=dir(resolve(root)),packages=dir(join(repo,'packages')),modules=dir(join(packages,'modules')),target=dir(join(modules,slug));
  dir(join(target,'src'));
  return modulePackageFromFiles(slug,license,PATHS.map(path=>({path,content:fileText(join(target,path))})));
}
// Reconstruct from exact reviewed patch text; no filesystem or code execution.
export function modulePackageFromFiles(slug,license,items){
  need(slugOK(slug)&&LICENSES.includes(license)&&Array.isArray(items)&&items.length===PATHS.length);
  const files=items.map((f,i)=>{need(exact(f,['path','content'])&&f.path===PATHS[i]);validText(f.content);return {path:f.path,sha256:sha(f.content),content:f.content};});
  const core={format:FORMAT,module_slug:slug,module_id:`fixture.mdk.${slug}.lookup`,profile_id:PROFILE,source_sha256:files[3].sha256,
    license,rights_assertion:'EXPORTER_DECLARATION_ONLY',files};
  const raw=encode(core);verifyModulePackage(raw);return raw;
}
export async function readPackageInput(stream){
  const chunks=[];let total=0;
  for await(const part of stream){
    const b=Buffer.isBuffer(part)?part:Buffer.from(part);
    total+=b.length;need(total<=MAX_PACKAGE_BYTES,'PACKAGE_LIMIT');chunks.push(b);
  }
  return Buffer.concat(chunks,total);
}
