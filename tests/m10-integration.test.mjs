import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {checkM10Integration,runM10Integration} from '../scripts/m10-integration.mjs';
import {ARTIFACT_FLAGS} from '../packages/mdk/artifact-review.mjs';

function gates(r){
  for(const [k,v] of Object.entries(ARTIFACT_FLAGS))assert.equal(r[k],v);
  for(const k of ['independent_review','cloud_deployment','github_publication'])assert.equal(r[k],'NOT_RUN');
  assert.equal(r.production_operations,0);assert.equal(r.external_network_calls,0);
  assert.equal(r.agent_adoption,'UNMEASURED');assert.equal(r.m07,'DEFERRED');
}
test('M10.6 check-only verifies map and keeps all lifecycle actions NOT_RUN',()=>{
  const r=checkM10Integration();assert.equal(r.status,'PASS');assert.equal(r.mode,'CHECK_ONLY');
  assert.equal(r.stages.length,14);assert.ok(r.stages.every(x=>x.status==='NOT_RUN'));
  assert.equal(r.local_fixture_executions,0);gates(r);
});
test('M10.6 actual synthetic local module lifecycle joins M10.1-M10.5 boundaries',async()=>{
  const r=await runM10Integration();
  assert.equal(r.status,'PASS');assert.equal(r.mode,'SYNTHETIC_OFFLINE_LIFECYCLE');
  assert.deepEqual(r.stages.map(x=>x.stage),checkM10Integration().stages.map(x=>x.stage));
  assert.ok(r.stages.every(x=>x.status==='PASS'));
  assert.deepEqual(r.negative_checks,['no_private_send_approval','receipt_not_accepted','build_pin_mismatch','private_attestation_pin_mismatch','private_receipt_pin_mismatch','no_publication_consent','missing_policy','artifact_tamper','dependency_tamper','dependency_signing_tamper','scope_violation','budget_exhaustion','concurrent_single_use','restart_single_use','run_id_reissue','uncertain_restart_no_retry','revocation_during_dispatch_preflight','old_policy_replay']);
  assert.equal(r.local_fixture_executions,3);assert.equal(r.managed_fixture_dispatches,1);assert.equal(r.local_bridge_requests,3);
  assert.equal(r.local_use_after_revocation,'PASS');gates(r);
});
test('M10.6 CLI has no input path, network, external module or implicit run mode',()=>{
  const run=args=>spawnSync(process.execPath,['scripts/m10-integration.mjs',...args],{encoding:'utf8',timeout:10000});
  for(const args of [[],['--run','external.mjs'],['--live'],['--publish'],['--check','--run']]){
    const r=run(args);assert.equal(r.status,2);assert.match(r.stderr,/INVALID_MODE/);assert.equal(r.stdout,'');
  }
  const r=run(['--check']);assert.equal(r.status,0,r.stderr);assert.deepEqual(JSON.parse(r.stdout),checkM10Integration());
});
