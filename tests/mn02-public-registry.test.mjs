import assert from 'node:assert/strict';
import test from 'node:test';
import fixture from '../docs/ams/examples/solana-inspector.json' with {type:'json'};
import {getProfileDescriptor,parseModuleManifest} from '../packages/ams/dist/index.js';
import {checkPublicModuleRegistry,renderPublicModuleRegistry} from '../scripts/check-mainnet-local-module-registry.mjs';

test('MN02 public local registry is deterministic, exact and closed to seven read modules by default',()=>{
  const one=renderPublicModuleRegistry(), two=renderPublicModuleRegistry();
  assert.deepEqual(one,two);
  checkPublicModuleRegistry();
  assert.equal(one.authority,'UNVERIFIED');
  assert.equal(one.protected_admission,false);
  assert.equal(one.ams_profile_registration,'HOLD_SCOPE');
  assert.equal(one.modules.length,8);
  assert.equal(one.modules.filter(m=>m.enabled_in_read_profile).length,7);
  assert.equal(one.modules.filter(m=>m.local_effect==='simulation_only').length,1);
});
test('MN02 local descriptors cannot register a protected AMS profile or rebind an admitted manifest',()=>{
  const publicRegistry=renderPublicModuleRegistry();
  assert.equal(getProfileDescriptor(publicRegistry.local_profile),undefined);
  assert.equal(parseModuleManifest(fixture.manifest).status,'VALID');
  const attempted=structuredClone(fixture.manifest);
  attempted.supported_profiles=[publicRegistry.local_profile];
  attempted.entrypoints[0].profile_id=publicRegistry.local_profile;
  const rejected=parseModuleManifest(attempted);
  assert.equal(rejected.status,'UNSUPPORTED');
  assert.ok(rejected.issues.some(i=>i.code==='UNSUPPORTED_PROFILE'));
  assert.notEqual(parseModuleManifest(publicRegistry).status,'VALID');
});
