// Portable exact five-file NEW module patch lane. No Node or network imports.
export const MDK_PATHS=Object.freeze(['README.md','demo.mjs','fixture.mjs','src/index.ts','tsconfig.json']);
export const MDK_CONFIG='{\n  "extends": "../../../tsconfig.json",\n  "compilerOptions": { "rootDir": "./src", "outDir": "./dist" },\n  "include": ["src/**/*.ts"]\n}\n';
const SLUG=/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?![\s\S])/;
const RESERVED=/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
export const validMdkSlug=slug=>typeof slug==='string'&&slug.length<=40&&SLUG.test(slug)&&!RESERVED.test(slug);
const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const enc=new TextEncoder();
const MAX=24576;
export function renderMdkPatch(slug,files){
  if(!validMdkSlug(slug)||!Array.isArray(files)||files.length!==MDK_PATHS.length)throw Error('INVALID_MDK_PATCH');
  let diff='';
  for(let i=0;i<MDK_PATHS.length;i++){
    const f=files[i];
    if(f?.path!==MDK_PATHS[i]||typeof f.content!=='string'||!f.content.endsWith('\n')||!f.content.isWellFormed()||f.content.includes('\r')||f.content.includes('\0')||(i===4&&f.content!==MDK_CONFIG))throw Error('INVALID_MDK_PATCH');
    const p='packages/modules/'+slug+'/'+f.path,lines=f.content.slice(0,-1).split('\n');
    diff+=`diff --git a/${p} b/${p}\nnew file mode 100644\n--- /dev/null\n+++ b/${p}\n@@ -0,0 +1,${lines.length} @@\n`+lines.map(l=>'+'+l).join('\n')+'\n';
  }
  if(enc.encode(diff).length>MAX)throw Error('MDK_PATCH_LIMIT');
  return diff;
}
export function parseMdkPatch(diff){
  if(typeof diff!=='string'||diff.length>MAX||enc.encode(diff).length>MAX||!diff.endsWith('\n'))return null;
  try{
    const lines=diff.slice(0,-1).split('\n'),m=/^diff --git a\/packages\/modules\/([^/]+)\/README\.md b\//.exec(lines[0]);
    if(!m||!validMdkSlug(m[1]))return null;
    const slug=m[1],files=[];let i=0;
    for(const path of MDK_PATHS){
      const p='packages/modules/'+slug+'/'+path;
      if(lines[i++]!==`diff --git a/${p} b/${p}`||lines[i++]!=='new file mode 100644'||lines[i++]!=='--- /dev/null'||lines[i++]!==`+++ b/${p}`)return null;
      const h=/^@@ -0,0 \+1,([1-9][0-9]{0,4}) @@$/.exec(lines[i++]);
      if(!h)return null;const n=Number(h[1]);
      if(n>lines.length-i)return null;
      const body=lines.slice(i,i+n);if(body.some(l=>!l.startsWith('+')))return null;
      i+=n;files.push({path,content:body.map(l=>l.slice(1)).join('\n')+'\n'});
    }
    if(i!==lines.length||renderMdkPatch(slug,files)!==diff)return null;
    return {slug,files};
  }catch{return null;}
}
export function mdkPatchMetadata(slug,bundle){
  if(!validMdkSlug(slug)||!hash(bundle))throw Error('INVALID_MDK_METADATA');
  return {title:'MDK module '+slug,summary:'Source-only MDK module package for private review. Execution and publication are not authorized.',
    provenance:'AISN-MDK-MODULE-PACKAGE-v1 SHA256 '+bundle};
}
export function mdkBundlePin(provenance){
  return typeof provenance==='string'?(/^AISN-MDK-MODULE-PACKAGE-v1 SHA256 ([a-f0-9]{64})$/.exec(provenance)?.[1]??null):null;
}

// Worker-compatible recomputation of the M10.2 package pin from normalized
// submission bytes. Structure/consent/credential checks precede this function.
export async function verifyMdkPatchBinding(submission,digest){
  if(submission.kind!=='code_patch')return true;
  const {diff,license,base_commit,provenance}=submission.patch;
  const group=parseMdkPatch(diff);
  if(!group)return !provenance.startsWith('AISN-MDK-MODULE-PACKAGE-v1');
  const pin=mdkBundlePin(provenance);
  if(!pin||license!=='Apache-2.0'||base_commit==='0'.repeat(40))return false;
  const module_id='fixture.mdk.'+group.slug+'.lookup',profile_id='fixture-catalog-lookup/0.1';
  let total=0;const files=[];
  for(const f of group.files){
    const n=enc.encode(f.content).length;total+=n;
    if(n===0||n>12288||total>24576)return false;
    files.push({path:f.path,sha256:await digest(f.content),content:f.content});
  }
  const source_sha256=files[3].sha256,one=(s,l)=>s.split('\n').filter(x=>x===l).length===1;
  if(!one(files[3].content,`export const MODULE_ID = "${module_id}";`)||
     !one(files[3].content,`export const PROFILE_ID = "${profile_id}";`)||
     !one(files[2].content,`export const FIXTURE_MODULE_ID = "${module_id}";`)||
     !one(files[2].content,`export const FIXTURE_PROFILE_ID = "${profile_id}";`)||
     !one(files[2].content,`export const APPROVED_SOURCE_SHA256 = "${source_sha256}";`))return false;
  const core={format:'AISN-MDK-MODULE-PACKAGE-v1',module_slug:group.slug,module_id,profile_id,source_sha256,license,
    rights_assertion:'EXPORTER_DECLARATION_ONLY',files};
  return enc.encode(JSON.stringify({...core,bundle_sha256:pin})+'\n').length<=49152&&await digest(JSON.stringify(core))===pin;
}
