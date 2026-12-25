// Local distribution output inventory only; no provider call or authority grant.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
const root=new URL('../',import.meta.url), raw=p=>readFileSync(new URL(p,root));
const sha=p=>createHash('sha256').update(raw(p)).digest('hex');
const json=p=>JSON.parse(raw(p));
const dist=json('manifests/distribution.json');
assert.equal(dist.distribution_version,'0.3.0-alpha');
assert.equal(dist.sdk_wire_version,'0.2.0-alpha');
assert.equal(dist.hosted_worker_changed,false);
assert.equal(dist.mainnet_hosted,false);
assert.equal(dist.protected_admission,false);
assert.equal(json('server.json').version,'0.2.0-alpha');
assert.equal(sha('clients/aisn-lite.mjs'),dist.devnet_lite.sha256);
const bundle=raw('clients/aisn-mainnet-local.mjs');
const buildOnly=json('scripts/mn02-bundler/package-lock.json');
assert.equal(buildOnly.packages['node_modules/esbuild'].version,'0.27.3');
const licenses=json('docs/licenses/index.json').components;
const contributing=['@modelcontextprotocol/core','@modelcontextprotocol/server','zod'];
const vendor=contributing.map(name=>{
 const version=json('node_modules/'+name+'/package.json').version;
 const e=licenses.find(e=>e.ecosystem==='npm'&&e.name===name&&e.version===version);
 assert.ok(e&&e.documents.length,'missing prior vendor evidence '+name);
 const documents=e.documents.filter(x=>x.origin==='package archive');
 assert.ok(documents.length,'missing archive license '+name);
 for(const d of documents){
  assert.equal(sha(d.path),d.sha256);
  assert.equal(sha('node_modules/'+name+'/'+d.original),d.sha256,'installed vendor license mismatch '+name);
  const notice=raw(d.path).toString('utf8').replaceAll('*/','* /');
  assert.ok(bundle.toString('utf8').includes('node_modules/'+name+'/'+d.original+'\n'+notice),'missing bundled notice '+name);
 }
 return {name,version,declared_license:e.declared_license,documents:documents.map(({original,path,sha256})=>({original,path,sha256}))};
});
const out={
 format:'aisn-mainnet-local-release-matrix/2', distribution_version:dist.distribution_version,
 status:'CANDIDATE_GENERATED',publication:'HOLD',provider_qualification:'NOT_ATTESTED_BY_BUILD',
 full:{entrypoint:'aisn mainnet-local',runtime_marker:dist.mainnet_local.full_runtime_marker,sdk_wire_version:dist.sdk_wire_version},
 lite:{path:dist.mainnet_local.standalone, runtime_marker:dist.mainnet_local.lite_runtime_marker,sha256:sha(dist.mainnet_local.standalone),size_bytes:bundle.length,build_only_lock_sha256:sha('scripts/mn02-bundler/package-lock.json'),bundled_vendor_notices:vendor},
 local_connections_pins_sha256:sha('manifests/local-connections-pins.json'),
 devnet_lite:dist.devnet_lite,mainnet_worker:'NOT_INCLUDED',protected_admission:false
};
const file=new URL('manifests/mainnet-local-release-matrix.json',root);
const rendered=JSON.stringify(out,null,2)+'\n';
if(process.argv.length===3&&process.argv[2]==='--write')writeFileSync(file,rendered);
else if(process.argv.length===3&&process.argv[2]==='--check')assert.equal(readFileSync(file,'utf8'),rendered);
else throw Error('Use --write or --check');
console.log(JSON.stringify({status:'PASS',artifact_sha256:out.lite.sha256,size_bytes:out.lite.size_bytes,vendor_notices:vendor.map(v=>v.name),publication:'HOLD'}));
