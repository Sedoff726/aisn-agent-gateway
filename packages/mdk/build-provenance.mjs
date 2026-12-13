// Fixed local MDK fixture inventory, not a generic dependency resolver or sandbox.
import {createHash,randomBytes} from 'node:crypto';
import {lstatSync,readFileSync,readdirSync,realpathSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
const sha=b=>createHash('sha256').update(b).digest('hex');
const need=(v,c)=>{if(!v)throw Error(c);};
const pin=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
export const buildDigest=v=>sha(JSON.stringify(v));
export function captureLocalBuild(root,slug){
  need(typeof slug==='string'&&/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(slug)&&slug.length<=40,'BUILD_SLUG_INVALID');
  root=realpathSync(root);
  const rel='packages/modules/'+slug,entrypoint=rel+'/dist/index.js';
  const records=[],seen=new Set();let total=0,entryBytes;
  function add(path,actual){
    const s=lstatSync(actual);
    need(s.isFile()&&!s.isSymbolicLink()&&s.size<=16*1024*1024,'BUILD_FILE_INVALID');
    const b=readFileSync(actual);
    need(b.length===s.size&&!seen.has(path),'BUILD_FILE_CHANGED');
    total+=b.length;need(total<=128*1024*1024&&records.length<10000,'BUILD_INVENTORY_LIMIT');
    seen.add(path);records.push({path,bytes:b.length,sha256:sha(b)});
    if(path===entrypoint)entryBytes=b;
  }
  function tree(path,actual){
    const s=lstatSync(actual);
    need(s.isDirectory()&&!s.isSymbolicLink(),'BUILD_DIRECTORY_INVALID');
    for(const n of readdirSync(actual).sort()){
      need(/^[A-Za-z0-9_.@-]+$/.test(n)&&n!=='.'&&n!=='..','BUILD_PATH_INVALID');
      const p=join(actual,n),st=lstatSync(p);
      if(st.isDirectory())tree(path+'/'+n,p);else add(path+'/'+n,p);
    }
  }
  for(const p of ['packages','packages/modules',rel,rel+'/src','packages/mdk','packages/ams','packages/core']){
    const st=lstatSync(join(root,p));need(st.isDirectory()&&!st.isSymbolicLink(),'BUILD_DIRECTORY_INVALID');
  }
  for(const p of ['package.json','tsconfig.json',rel+'/src/index.ts',rel+'/tsconfig.json',rel+'/fixture.mjs',rel+'/demo.mjs',rel+'/README.md',
    'packages/mdk/local-fixture.mjs','packages/mdk/local-usage.mjs','packages/mdk/build-provenance.mjs'])add(p,join(root,p));
  for(const p of [rel+'/dist','packages/ams/dist','packages/core/dist'])tree(p,join(root,p));
  // Trusted development dependency root may itself be a symlink.
  tree('node_modules/zod',join(realpathSync(join(root,'node_modules')),'zod'));
  need(entryBytes,'BUILD_ENTRY_MISSING');
  records.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
  const manifest={format:'AISN-MDK-LOCAL-FIXED-BUILD-v1',scope:'TRUSTED_SYNTHETIC_FIXTURE_ONLY',entrypoint,
    node_version:process.version,files:records};
  return {manifest,sha256:buildDigest(manifest),entryBytes};
}
export function verifyLocalBuild(root,slug,expected){
  need(pin(expected),'EXPLICIT_BUILD_PIN_REQUIRED');
  const capture=captureLocalBuild(root,slug);
  need(capture.sha256===expected,'BUILD_PIN_MISMATCH');
  return capture;
}
// The entry module is loaded from the very bytes measured above, not reread.
// Other local dependencies remain trusted; this is NOT managed isolation.
// One measured build per Node isolate (including an uncertain/failed import).
// An unpredictable URL bypasses any pre-existing plain URL cache entry.
// Dependencies are still trusted local code, not a fully measured loader.
// Shared across ESM URL aliases in this trusted Node isolate. This is not a
// security boundary against arbitrary code, or a cross-worker/process lock.
const measuredImportKey=Symbol.for('aisn.mdk.measured-entry-attempted.v1');
export async function importMeasuredEntry(root,capture){
  need(!Object.hasOwn(process,measuredImportKey),'MEASURED_ENTRY_PROCESS_USED');
  const bytes=Buffer.from(capture.entryBytes);
  const rec=capture.manifest.files.find(r=>r.path===capture.manifest.entrypoint);
  need(buildDigest(capture.manifest)===capture.sha256&&rec?.bytes===bytes.length&&rec.sha256===sha(bytes),'BUILD_ENTRY_MISMATCH');
  Object.defineProperty(process,measuredImportKey,{value:true,writable:false,configurable:false,enumerable:false});
  const url=pathToFileURL(resolve(root,capture.manifest.entrypoint)).href+'?measured='+randomBytes(32).toString('hex');
  const hook=registerHooks({load(u,context,next){
    if(u===url)return {format:'module',source:bytes,shortCircuit:true};
    return next(u,context);
  }});
  try{return await import(url);}finally{hook.deregister();}
}
