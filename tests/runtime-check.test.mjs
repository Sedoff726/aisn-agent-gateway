import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import os from 'node:os';
import {childEnvironment,runChild} from '../scripts/runtime-check.mjs';
const script=fileURLToPath(new URL('../scripts/runtime-check.mjs',import.meta.url));
test('runtime child environment excludes provider credentials and runtime injection',()=>{
 assert.deepEqual(childEnvironment({PATH:'/bin',HOME:'/tmp',SystemRoot:'C:\\Windows',AISN_RPC_URL:'private',HELIUS_KEY:'private',CDP_API_KEY_SECRET:'private',NODE_OPTIONS:'private',PYTHONPATH:'private',GITHUB_TOKEN:'private'}),{PATH:'/bin',HOME:'/tmp',SystemRoot:'C:\\Windows'});
});
test('runtime child reports unavailable executable without echoing path',()=>{
 const r=runChild('aisn-nonexistent-executable-99',[]);assert.deepEqual(r,{state:'unavailable',code:'EXECUTABLE_NOT_FOUND'});
});
test('runtime child bounds stalled subprocess',()=>{
 const r=runChild(process.execPath,['-e','setTimeout(()=>{},10000)'],{timeout:100});assert.deepEqual(r,{state:'fail',code:'TIMEOUT'});
});
test('runtime check from foreign cwd checks CLI guards and reports actual dependency status',{timeout:40000},()=>{
 const p=spawnSync(process.execPath,[script],{cwd:os.tmpdir(),encoding:'utf8',timeout:35000,env:childEnvironment()});
 assert.equal(p.stderr,'');const r=JSON.parse(p.stdout);assert.ok(['ok','partial'].includes(r.status));assert.equal(p.status,r.status==='ok'?0:2);
 for(const name of ['node_environment','node_protocol','node_tools','node_invalid_input','node_stdin_guard'])assert.equal(r.checks[name].state,'pass');
 assert.equal(r.network_tested,false);assert.equal(r.live_writes,false);assert.equal(r.agent_platform_verified,false);assert.equal(r.telemetry,'off');
 assert.ok(['pass','unavailable'].includes(r.checks.mcp_stdio.state));
});
