import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, chmodSync, readFileSync, readdirSync, writeFileSync, symlinkSync, linkSync, rmSync, statSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { initializeUsageStore, usageReport, recordLocalUsage, maybeRecordLocalUsage } from '../packages/mdk/local-usage.mjs';

function workspace(t){
  const root=mkdtempSync(join(tmpdir(),'aisn-mdk-usage-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  return {root,store:join(root,'usage')};
}
function run(args){const r=spawnSync(process.execPath,args,{encoding:'utf8',timeout:30000,maxBuffer:1048576});assert.ifError(r.error);return r;}
function ok(r){assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);}
test('M10.1 explicit initialization and fixed aggregate, no metadata',t=>{
  const {root,store}=workspace(t);
  assert.deepEqual(maybeRecordLocalUsage(undefined,'scaffold_created'),{});
  assert.deepEqual(readdirSync(root),[]);
  initializeUsageStore(store);
  assert.equal(statSync(store).mode&0o777,0o700);
  assert.equal(statSync(join(store,'state.json')).mode&0o777,0o600);
  assert.throws(()=>initializeUsageStore(store));
  assert.equal(recordLocalUsage(store,'scaffold_created'),'RECORDED');
  assert.equal(recordLocalUsage(store,'local_run_completed'),'RECORDED');
  assert.equal(recordLocalUsage(store,'local_run_completed'),'RECORDED');
  assert.deepEqual(usageReport(store),{format:'AISN-MDK-LOCAL-USAGE-v1',measurement:'SELF_REPORTED_LOCAL_EVENTS',counts:{scaffold_created:1,local_run_completed:2},unique_modules:'UNKNOWN',agent_authorship:'UNVERIFIED',authority:'UNVERIFIED'});
  assert.deepEqual(readdirSync(store),['state.json']);
  assert.throws(()=>recordLocalUsage(store,'module_identifier_secret'));
  assert.doesNotMatch(readFileSync(join(store,'state.json'),'utf8'),/secret|module_id|timestamp|path|token/i);
});
test('M10.1 refuses symlink, relative, shared and hard linked state',t=>{
  const {root,store}=workspace(t);initializeUsageStore(store);
  const alias=join(root,'alias');symlinkSync(store,alias,'dir');
  assert.throws(()=>usageReport(alias));
  assert.throws(()=>usageReport('usage'));
  chmodSync(store,0o755);assert.throws(()=>usageReport(store));chmodSync(store,0o700);
  const file=join(store,'state.json'),hard=join(root,'hard');linkSync(file,hard);
  assert.throws(()=>usageReport(store));rmSync(hard);
  const old=readFileSync(file);rmSync(file);writeFileSync(join(root,'outside'),old,{mode:0o600});symlinkSync(join(root,'outside'),file);
  assert.throws(()=>usageReport(store));
  assert.deepEqual(maybeRecordLocalUsage(store,'scaffold_created'),{usage_recording:'UNKNOWN'});
  assert.deepEqual(readFileSync(join(root,'outside')),old);
});
test('M10.1 rejects extra fields, duplicate keys, overflow and unsafe mode',t=>{
  const {store}=workspace(t);initializeUsageStore(store);const file=join(store,'state.json');
  const original=readFileSync(file,'utf8');
  for(const payload of [original.replace('0,','0,"extra":"private",'),original.replace('"scaffold_created":0','"scaffold_created":1,"scaffold_created":0'),original.replace('0,','1000000001,'),'x'.repeat(513)]){
    writeFileSync(file,payload);assert.throws(()=>usageReport(store));
    assert.equal(maybeRecordLocalUsage(store,'local_run_completed').usage_recording,'UNKNOWN');
    assert.equal(readFileSync(file,'utf8'),payload);
  }
  writeFileSync(file,original);chmodSync(file,0o644);assert.throws(()=>usageReport(store));chmodSync(file,0o600);
  writeFileSync(file,original.replace('0,','1000000000,'));
  assert.equal(recordLocalUsage(store,'scaffold_created'),'SATURATED');
  assert.equal(usageReport(store).counts.scaffold_created,1000000000);
});
test('M10.1 lock contention fails closed without mutation or retry',t=>{
  const {store}=workspace(t);initializeUsageStore(store);
  writeFileSync(join(store,'.lock'),'owner',{mode:0o600});
  const before=readFileSync(join(store,'state.json'));
  assert.deepEqual(maybeRecordLocalUsage(store,'scaffold_created'),{usage_recording:'UNKNOWN'});
  assert.deepEqual(readFileSync(join(store,'state.json')),before);
  assert.equal(readFileSync(join(store,'.lock'),'utf8'),'owner');
});
test('M10.1 recorder imports no transport and never logs implicit identifiers',()=>{
  const r=run(['--input-type=module','-e',`import {registerHooks} from 'node:module';
    registerHooks({resolve(s,c,n){if(/^(node:)?(http|https|net|tls|dgram|dns|child_process)(\\/|$)/.test(s))throw Error('FORBIDDEN');return n(s,c);}});
    globalThis.fetch=()=>{throw Error('FORBIDDEN');}; const m=await import('./packages/mdk/local-usage.mjs'); console.log(JSON.stringify(m.maybeRecordLocalUsage(undefined,'scaffold_created')));`]);
  assert.deepEqual(ok(r),{});
});
test('M10.1 actual optional MDK scaffold and completed demo; default remains off',t=>{
  const {store}=workspace(t),name='mdk-usage-'+randomBytes(8).toString('hex'),rel='packages/modules/'+name;
  t.after(()=>rmSync(rel,{recursive:true,force:true}));
  assert.deepEqual(ok(run(['scripts/mdk.mjs','usage-init',store])),{status:'INITIALIZED',network_operations:0});
  assert.equal(ok(run(['scripts/mdk.mjs','scaffold',name,'--usage-store',store])).usage_recording,'RECORDED');
  assert.notEqual(run(['scripts/mdk.mjs','scaffold',name,'--usage-store',store]).status,0);
  assert.equal(ok(run([rel+'/fixture.mjs','--check'])).status,'VALID');
  assert.equal(usageReport(store).counts.local_run_completed,0);
  assert.equal(run(['node_modules/typescript/bin/tsc','-p',rel]).status,0);
  const build=ok(run(['scripts/mdk.mjs','build-check',name]));
  const runArgs=['--run','--build-sha256',build.sha256];
  assert.equal(ok(run([rel+'/demo.mjs',...runArgs])).usage_recording,undefined);
  assert.deepEqual(usageReport(store).counts,{scaffold_created:1,local_run_completed:0});
  assert.equal(ok(run([rel+'/demo.mjs',...runArgs,'--usage-store',store])).usage_recording,'RECORDED');
  assert.equal(ok(run([rel+'/demo.mjs',...runArgs,'--usage-store',store+'/missing'])).usage_recording,'UNKNOWN');
  assert.deepEqual(ok(run(['scripts/mdk.mjs','usage-report',store])).counts,{scaffold_created:1,local_run_completed:1});
  assert.notEqual(run([rel+'/demo.mjs',...runArgs,'--usage-store',store,'extra']).status,0);
  assert.deepEqual(usageReport(store).counts,{scaffold_created:1,local_run_completed:1});
});
