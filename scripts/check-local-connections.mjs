import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { lookupAdapter } from '../packages/local-connections/descriptors.mjs';
import { MN02_CALLS,MN02_METHODS } from '../packages/sdk/dist/mn02-policy.js';
const raw=p=>readFileSync(new URL('../'+p,import.meta.url));
const json=p=>JSON.parse(raw(p));
const sha=p=>createHash('sha256').update(raw(p)).digest('hex');
const m=json('manifests/local-connections.v1.json');
assert.equal(m.interface_version,1);assert.equal(m.registry_schema_version,1);
assert.equal(m.management_mcp_tools,0);assert.equal(m.install_or_live_authorization,false);assert.equal(m.admission,'none');
assert.equal(m.policy.retries,0);assert.equal(m.policy.redirects,0);assert.equal(m.policy.telemetry,false);assert.equal(m.policy.automatic_fallback,false);
for(const a of m.adapters){
 const d=lookupAdapter(a.id);assert.ok(d);assert.equal(a.network,d.network);assert.deepEqual(a.auth,d.auth);assert.deepEqual(a.scopes,d.scopes);
 if(a.id==='solana-rpc-v1'){
  assert.deepEqual(a.capabilities,Object.keys(MN02_METHODS));assert.equal(a.first_method,d.probe);
  assert.ok(Object.values(MN02_CALLS).every(n=>Number.isSafeInteger(n)&&n>=1&&n<=4));
 }else{assert.deepEqual(a.capabilities,Object.keys(d.operations));assert.equal(a.method,d.probe);assert.equal(a.max_calls,d.ceilings.version);}
}
assert.equal(lookupAdapter('unknown'),undefined);
const lease=json('packages/local-connections/lease.v1.json');
assert.equal(lease.contract,'aisn.operator.local-lease/v1');
assert.equal(lease.visibility,'private-trusted-host-only');
assert.equal(lease.modes.SESSION.default,true);
assert.equal(lease.modes.SESSION.maximum_ttl_ms,300000);
assert.equal(lease.modes.TEMPORARY.maximum_ttl_ms,3600000);
assert.deepEqual(lease.rpc_dispatch_limit,{minimum:1,maximum:64,unit:'one fetch invocation including genesis'});
assert.deepEqual(lease.revalidation,{
  before_resolve:true,before_dispatch:true,before_result_or_error_release:true,
  source_timeout_ms:2000,timeout_is_terminal:true,registry_snapshot_shared_between_reads:false,
});
assert.deepEqual(lease.credential_auth,['none','bearer','x-api-key','query-url']);
assert.deepEqual(lease.credential_sources,[
  'existing bound LC01 env or optional OS keyring','private operator-process ephemeral (identity-bound, non-persistable)','none',
]);
assert.equal(lease.issued_grant_storage,'process-memory-only');
assert.match(lease.status_api,/freshStatus/);assert.match(lease.closed_signal,/authority\.closedSignal/);
assert.equal(lease.network_fallback,false);
assert.equal(lease.auto_renewal,false);assert.equal(lease.provider_revocation,false);
assert.equal(lease.keyring_deletion,false);assert.equal(lease.mcp_management_tool,false);
assert.equal(lease.path_token_auth,'UNSUPPORTED');assert.equal(lease.runtime_isolation_attestation,'NOT_PROVIDED');
const files=['aisn','clients/src/mn02-entry.mjs','clients/aisn-mainnet-local.mjs','packages/cli/mainnet-local.mjs','packages/transport/mainnet-local-surface.mjs','packages/sdk/package.json','packages/sdk/local-connections.mjs','packages/local-connections/cli.mjs','packages/local-connections/descriptors.mjs','packages/local-connections/registry.mjs','packages/local-connections/session.mjs','packages/local-connections/surface.mjs','packages/local-connections/synthetic-adapter.mjs','packages/local-connections/transport.mjs','packages/local-connections/lease.mjs','packages/local-connections/lease-approval.mjs','packages/local-connections/lease.v1.json','packages/local-connections/operator-launcher.mjs','packages/local-connections/operator-terminal.mjs','packages/local-connections/ephemeral-source.mjs','packages/mcp/mainnet-local-stdio.mjs','scripts/ac05-operator-list.mjs','manifests/local-connections.v1.json','package-lock.json','scripts/mn02-bundler/package-lock.json','scripts/check-local-connections.mjs','clients/aisn-lite.mjs'];
const pins={format:'aisn-lc01-local-connection-pins/1',files:Object.fromEntries(files.map(p=>[p,sha(p)])),scope:'OFFLINE_REVIEW_ONLY',provider:'EXPLICIT_UNVERIFIED'};
assert.equal(pins.files['clients/aisn-lite.mjs'],'e76c1488f35d6af6bb921d4dcb1c23e778d24c1ce57013106392ed2d90fd5e4a');
if(process.argv[2]==='--print')process.stdout.write(JSON.stringify(pins,null,2)+'\n');
else{assert.deepEqual(pins,json('manifests/local-connections-pins.json'));console.log('PASS: LC01 reviewed descriptor and file pins; no provider verification or installation.');}
