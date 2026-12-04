import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import os from 'node:os';
import {childEnvironment,runChild} from '../scripts/runtime-check.mjs';
const script=fileURLToPath(new URL('../scripts/runtime-check.mjs',import.meta.url));
test('runtime child environment excludes provider credentials and runtime injection',()=>{
 assert.deepEqual(childEnvironment({PATH:'/bin',HOME:'/tmp',SystemRoot:'C:\\Windows',AISN_RPC_URL:'private',HELIUS_KEY:'private',CDP_API_KEY_SECRET:'private',NODE_OPTIONS:'private',PYTHONPATH:'private',GITHUB_TOKEN:'private'}),{PATH:'/bin',HOME:'/tmp',SystemRoot:'C:\\Windows'});
 assert.deepEqual(childEnvironment({PATH:'/bin',get GITHUB_TOKEN(){throw new Error('an unrelated value was read');}}),{PATH:'/bin'});
});
test('runtime child reports unavailable executable without echoing path',()=>{
 const r=runChild('aisn-nonexistent-executable-99',[]);assert.deepEqual(r,{state:'unavailable',code:'EXECUTABLE_NOT_FOUND'});
});
test('runtime child bounds stalled subprocess',()=>{
 const r=runChild(process.execPath,['-e','setTimeout(()=>{},10000)'],{timeout:100});assert.deepEqual(r,{state:'fail',code:'TIMEOUT'});
});
test('live child output cap discards oversized stdout and stderr',()=>{
 const r=runChild(process.execPath,['-e','process.stderr.write("fixture-output-canary".repeat(3000))'],
   {maxBuffer:16*1024});
 assert.deepEqual(r,{state:'fail',code:'OUTPUT_LIMIT'});
});
test('runtime check from foreign cwd checks CLI guards and reports actual dependency status',{timeout:40000},()=>{
 const p=spawnSync(process.execPath,[script],{cwd:os.tmpdir(),encoding:'utf8',timeout:35000,env:childEnvironment()});
 assert.equal(p.stderr,'');const r=JSON.parse(p.stdout);assert.ok(['ok','partial'].includes(r.status));assert.equal(p.status,r.status==='ok'?0:2);
 for(const name of ['node_environment','node_protocol','node_tools','node_invalid_input','node_stdin_guard'])assert.equal(r.checks[name].state,'pass');
 assert.equal(r.network_tested,false);assert.equal(r.live_writes,false);assert.equal(r.agent_platform_verified,false);assert.equal(r.telemetry,'off');
 assert.ok(['pass','unavailable'].includes(r.checks.mcp_stdio.state));
});
test('runtime CLI rejects live syntax errors before probing',()=>{
 for(const args of [['--route','node'],['--live-read-only','--route','node','--sponsor-health','--sponsor-health']]){
   const p=spawnSync(process.execPath,[script,...args],{encoding:'utf8',timeout:5000,env:childEnvironment()});
   assert.equal(p.status,1);
   assert.equal(p.stderr,'');
   assert.deepEqual(JSON.parse(p.stdout),{status:'error',error:{code:'INVALID_INPUT'},network_tested:false});
 }
});
test('runtime CLI returns exit 2 for a local live prerequisite and exit 1 for invalid proxy config',{timeout:45000},()=>{
 for(const [env,expectedExit,code] of [
   [{HTTPS_PROXY:'http://fixture-proxy.test'},2,'PROXY_OPT_IN_REQUIRED'],
   [{NODE_USE_ENV_PROXY:'fixture-flag-canary'},1,'PROXY_CONFIG_INVALID'],
 ]){
   const p=spawnSync(process.execPath,[script,'--live-read-only','--route','node'],{
     encoding:'utf8',timeout:20000,cwd:os.tmpdir(),env:{...childEnvironment(),...env},
   });
   assert.equal(p.status,expectedExit);
   assert.equal(p.stderr,'');
   const r=JSON.parse(p.stdout);
   assert.equal(r.live.node.code,code);
   assert.equal(r.network_tested,false);
   assert.equal(r.live.node.attempted,false);
   assert.doesNotMatch(p.stdout,/fixture-/);
 }
});
