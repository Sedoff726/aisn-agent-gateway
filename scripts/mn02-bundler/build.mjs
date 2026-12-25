import {build,version} from 'esbuild';
import {createHash} from 'node:crypto';
import {isBuiltin} from 'node:module';
import {readFile,writeFile,readdir} from 'node:fs/promises';
import {resolve,dirname,relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {LOCAL_RELEASE} from '../../packages/transport/mainnet-local-version.mjs';

const root=fileURLToPath(new URL('../../',import.meta.url));
const file=resolve(root,'clients/aisn-mainnet-local.mjs');
const sha=x=>createHash('sha256').update(x).digest('hex');
const devSha='e76c1488f35d6af6bb921d4dcb1c23e778d24c1ce57013106392ed2d90fd5e4a';
const argv=process.argv.slice(2);
if(argv.length!==1||!['--write','--check'].includes(argv[0]))throw Error('Use --write or --check.');
assert.equal(version,'0.27.3');
for(const [pkg,pin] of [['typescript','7.0.2'],['@modelcontextprotocol/server','2.4.0'],['@modelcontextprotocol/core','2.4.0'],['zod','4.6.7']]){
  assert.equal(JSON.parse(await readFile(resolve(root,'node_modules',pkg,'package.json'),'utf8')).version,pin);
}
const oldDev=resolve(root,'clients/aisn-lite.mjs');
const trimDirect={name:'reuse-pinned-devnet-stdio',setup(b){
  b.onLoad({filter:/[/\\]clients[/\\]aisn-lite\.mjs$/},async a=>{
    assert.equal(a.path,oldDev);
    const raw=await readFile(a.path);assert.equal(sha(raw),devSha);
    const src=raw.toString('utf8'),marker='\nconst direct = process.argv[1]';
    assert.ok(src.indexOf(marker)>0&&src.indexOf(marker)===src.lastIndexOf(marker));
    const versionLine="const CLIENT_VERSION = '0.1.2';";
    assert.ok(src.indexOf(versionLine)>0&&src.indexOf(versionLine)===src.lastIndexOf(versionLine));
    const library=src.slice(0,src.indexOf(marker)).replace(versionLine,'const CLIENT_VERSION = '+JSON.stringify(LOCAL_RELEASE)+';');
    return {contents:library.replace(/^#![^\n]*\n/,''),
      loader:'js',resolveDir:dirname(a.path)};
  });
}};
async function compile(){
  const o=await build({absWorkingDir:root,entryPoints:['clients/src/mn02-entry.mjs'],bundle:true,
    outfile:'clients/aisn-mainnet-local.mjs',platform:'node',format:'esm',target:['node22.16'],
    minify:true,write:false,metafile:true,legalComments:'inline',logLevel:'silent',plugins:[trimDirect]});
  assert.equal(o.outputFiles.length,1);
  const out=Object.values(o.metafile.outputs)[0];
  const ext=out.imports.map(v=>v.path);assert.ok(ext.every(p=>isBuiltin(p)),JSON.stringify(ext));
  // Include notices for packages actually contributing bytes. Keep readable source/lockfile in review payload.
  const inputs=Object.entries(out.inputs).filter(([,v])=>v.bytesInOutput>0).map(([k])=>k);
  const packages=[...new Set(inputs.map(s=>s.match(/^node_modules\/(?:@[^/]+\/[^/]+|[^/]+)/)?.[0]).filter(Boolean))].sort();
  const notices=[];
  for(const p of packages){
    const files=await readdir(resolve(root,p));
    const ls=files.filter(s=>/^(?:license|licence|notice)(?:\.md|\.txt)?$/i.test(s)).sort();
    if(!ls.length)throw Error('Missing vendor license: '+p);
    for(const n of ls)notices.push(p+'/'+n+'\n'+await readFile(resolve(root,p,n),'utf8'));
  }
  const bytes=Buffer.from('#!/usr/bin/env node\n// Generated local review artifact; do not edit. Node 22.16+ (22) or 24.14+ (24).\n'+
    o.outputFiles[0].text+'\n/*\n'+notices.join('\n\n').replaceAll('*/','* /')+'\n*/\n');
  return {bytes,dependencies:packages,externals:[...new Set(ext)].sort(),includedInputs:inputs.sort()};
}
const first=await compile(),second=await compile();assert.deepEqual(first.bytes,second.bytes);
if(argv[0]==='--write')await writeFile(file,first.bytes);else assert.deepEqual(await readFile(file),first.bytes);
console.log(JSON.stringify({deterministic_builds:2,esbuild:version,node:process.version,artifact:relative(root,file),
  declared_version:LOCAL_RELEASE,bytes:first.bytes.length,sha256:sha(first.bytes),devnet_0_1_2_sha256:devSha,runtime_externals:first.externals,bundled_packages:first.dependencies},null,2));
