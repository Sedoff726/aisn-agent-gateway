import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {MN02_METHODS,MN02_CALLS} from '../packages/sdk/dist/index.js';
import {listMainnetLocalTools,mainnetLocalDiscovery} from '../packages/transport/mainnet-local-contract.mjs';
import {listMainnetReadTools} from '../packages/transport/mainnet-read-contract.mjs';
const hash=x=>createHash('sha256').update(x).digest('hex');
const raw=p=>readFileSync(new URL('../'+p,import.meta.url));
const json=p=>JSON.parse(raw(p));
const files=['packages/sdk/src/index.ts','packages/sdk/src/mn02-policy.ts','packages/sdk/src/mn02-types.ts','packages/sdk/src/mn02-portfolio.ts','packages/sdk/src/mn02-reads.ts','packages/sdk/src/mn02-simulate.ts','packages/transport/mainnet-local-contract.mjs','packages/transport/mainnet-read-contract.mjs','packages/transport/mainnet-read-response.mjs','packages/transport/mn02-portfolio.mjs','packages/transport/mn02-reads.mjs','packages/transport/mn02-simulate.mjs','manifests/capabilities.mainnet-local.json','schema/mainnet-read/response.envelope.json','schema/mainnet-read/inspect.input.json','schema/mainnet-read/discover.input.json',...['portfolio','history','network_status','batch_read','transaction_status','simulate'].flatMap(n=>['input','result'].map(x=>'schema/mainnet-local/'+n+'.'+x+'.json'))];
const seven=listMainnetLocalTools(),eight=listMainnetLocalTools({allowSimulation:true}),m=mainnetLocalDiscovery({allowSimulation:true});
assert.equal(seven.length,7);assert.equal(eight.length,8);assert.equal(new Set(m.capabilities.map(x=>x.id)).size,8);
assert.deepEqual(eight.map(x=>x.name),m.capabilities.map(x=>x.name));assert.deepEqual(seven.map(x=>x.name),eight.slice(0,7).map(x=>x.name));
for(const c of m.capabilities){
 assert.deepEqual(c.rpc_methods,[...MN02_METHODS[c.name]]);assert.equal(c.max_rpc_calls,MN02_CALLS[c.name]);
 assert.equal(c.effect,c.name==='simulate'?'simulation_only':'public_read');
 assert.equal(c.enabled_in_read_profile,c.name!=='simulate');
 assert.ok(c.permissions.includes('trusted_local_rpc'));assert.ok(!c.rpc_methods.some(x=>/send|sign|airdrop/i.test(x)&&x!=='getSignatureStatuses'&&x!=='getSignaturesForAddress'));
}
assert.equal(m.protected_authority,'NONE');assert.equal(m.simulation_enabled_by_default,false);assert.equal(m.telemetry,'off');
const compact=x=>Buffer.from(JSON.stringify(x));
const report={schema:'mn02-local-pins/1',files:Object.fromEntries(files.map(p=>[p,hash(raw(p))])),catalogs:Object.fromEntries(Object.entries({previous_local:listMainnetReadTools(),read:seven,simulation_opt_in:eight}).map(([k,v])=>[k,{sha256:hash(compact(v)),bytes:compact(v).length}])),legacy_devnet_lite_sha256:hash(raw('clients/aisn-lite.mjs'))};
assert.equal(report.legacy_devnet_lite_sha256,'e76c1488f35d6af6bb921d4dcb1c23e778d24c1ce57013106392ed2d90fd5e4a');
if(process.argv[2]==='--print')console.log(JSON.stringify(report,null,2));else{assert.deepEqual(report,json('manifests/mainnet-local-contract-pins.json'));console.log(JSON.stringify({status:'PASS',catalogs:report.catalogs,modules:8,authority:'NONE'}));}
