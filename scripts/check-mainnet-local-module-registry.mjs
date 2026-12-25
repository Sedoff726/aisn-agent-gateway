// Build-time metadata only. This is intentionally NOT an AMS admission registry.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import manifest from '../manifests/capabilities.mainnet-local.json' with {type:'json'};
import {listMainnetLocalTools,mainnetLocalDiscovery} from '../packages/transport/mainnet-local-contract.mjs';
import {MN02_CALLS,MN02_METHODS} from '../packages/sdk/dist/mn02-policy.js';
import {getProfileDescriptor,SUPPORTED_PROFILES} from '../packages/ams/dist/index.js';

const sha=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const sort=list=>[...list].sort();
const target='mainnet-local-public/0.1';
const expected=['inspect','discover','portfolio','history','network_status','batch_read','transaction_status','simulate'];
const expectedAms=['pilot-devnet-system-account/0.1','fixture-record/0.1','fixture-catalog-lookup/0.1',
  'protocol-metadata/0.1','self-test-fixture-verify/0.1','spl-token-mint-fixture/0.1',
  'spl-token-account-fixture/0.1','solana-program-fixture/0.1','solana-transaction-fixture/0.1',
  'sponsor-status-fixture/0.1','contribution-status-fixture/0.1'];

export function renderPublicModuleRegistry(){
  assert.equal(manifest.network,'solana-mainnet');
  assert.equal(manifest.profile,'local');
  assert.equal(manifest.protected_authority,'NONE');
  assert.equal(manifest.default_enabled,false);
  assert.equal(manifest.simulation_enabled_by_default,false);
  assert.equal(manifest.telemetry,'off');
  assert.deepEqual(sort(SUPPORTED_PROFILES),sort(expectedAms),
    'Unexpected shared AMS registry change; requires separate protected-contour review.');
  assert.equal(getProfileDescriptor(target),undefined,'Local registry must not appear in protected AMS.');
  const all=listMainnetLocalTools({allowSimulation:true}), read=listMainnetLocalTools();
  assert.deepEqual(all.map(t=>t.name),expected);
  assert.deepEqual(read.map(t=>t.name),expected.slice(0,-1));
  assert.deepEqual(manifest.capabilities.map(c=>c.name),expected);
  assert.deepEqual(mainnetLocalDiscovery({allowSimulation:true}).capabilities,manifest.capabilities);
  assert.deepEqual(mainnetLocalDiscovery().capabilities,manifest.capabilities.slice(0,-1));
  assert.deepEqual(sort(Object.keys(MN02_METHODS)),sort(expected));
  assert.deepEqual(sort(Object.keys(MN02_CALLS)),sort(expected));
  assert.equal(new Set(manifest.capabilities.map(c=>c.id)).size,expected.length);
  const modules=manifest.capabilities.map((c,i)=>{
    const simulation=c.name==='simulate', schema=all[i];
    assert.equal(c.id,'aisn.solana.mainnet.local.'+c.name);
    assert.deepEqual(c.rpc_methods,MN02_METHODS[c.name]);
    assert.equal(c.max_rpc_calls,MN02_CALLS[c.name]);
    assert.equal(c.effect,simulation?'simulation_only':'public_read');
    assert.equal(c.enabled_in_read_profile,!simulation);
    assert.deepEqual(c.permissions,simulation?['trusted_local_rpc','explicit_simulation_opt_in']:['trusted_local_rpc']);
    assert.equal(c.rpc_methods[0],'getGenesisHash');
    assert.equal(new Set(c.rpc_methods).size,c.rpc_methods.length);
    assert.ok(schema.inputSchema&&schema.outputSchema&&schema.annotations.readOnlyHint===true);
    return {
      capability_id:c.id, entrypoint:c.name,
      local_effect:c.effect, permissions:[...c.permissions], enabled_in_read_profile:c.enabled_in_read_profile,
      // Operation labels are exact RPC method names; the SDK remains authoritative for call order,
      // branch-dependent prefixes and per-operation limits (e.g. portfolio twice reads owned token accounts).
      rpc_methods:[...c.rpc_methods], max_rpc_calls:c.max_rpc_calls,
      chain_mutation:false, provider_observation_only:true,
      input_schema_compact_json_sha256:sha(schema.inputSchema),
      output_schema_compact_json_sha256:sha(schema.outputSchema),
    };
  });
  return {format:'aisn-mainnet-local-public-registry/0.1',network:manifest.network,
    authority:'UNVERIFIED',scope:'LOCAL_PUBLIC_DESCRIPTOR_ONLY',ams_profile_registration:'HOLD_SCOPE',
    protected_admission:false,registered_ams_profile_count:SUPPORTED_PROFILES.length,
    local_profile:target,default_enabled:false,simulation_enabled_by_default:false,
    provider_billing_possible:true,manifest_compact_json_sha256:sha(manifest),
    discovery_read_compact_json_sha256:sha(read),discovery_with_simulation_compact_json_sha256:sha(all),modules};
}
export function checkPublicModuleRegistry(){
  const actual=JSON.stringify(renderPublicModuleRegistry(),null,2)+'\n';
  const pinned=readFileSync(new URL('../manifests/mainnet-local-module-registry.generated.json',import.meta.url),'utf8');
  assert.equal(actual,pinned,'MAINNET_LOCAL_PUBLIC_REGISTRY_DRIFT');
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  if(process.argv.length===3&&process.argv[2]==='--print')process.stdout.write(JSON.stringify(renderPublicModuleRegistry(),null,2)+'\n');
  else if(process.argv.length===2){checkPublicModuleRegistry();console.log('PASS: offline local descriptive map; AMS_PROFILE_REGISTRATION=HOLD_SCOPE.');}
  else throw new Error('Usage: node scripts/check-mainnet-local-module-registry.mjs [--print]');
}
