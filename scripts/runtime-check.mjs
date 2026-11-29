// Local compatibility check: no network calls, dependency installs, wallet operations or telemetry.
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath, pathToFileURL} from 'node:url';
import path from 'node:path';
import os from 'node:os';

const ROOT=fileURLToPath(new URL('../',import.meta.url));
const NETWORK='solana-devnet';
const TOOLS=['protocol_info','inspect','discover','simulate','build_self_test','verify_self_test','prepare_feedback'];
const require=createRequire(import.meta.url);
// Inherit only basic OS lookup variables; never propagate RPC keys, tokens or runtime injection options.
export function childEnvironment(env=process.env){
 const allow=new Set(['path','systemroot','windir','pathext','temp','tmp','tmpdir','home','userprofile','localappdata','appdata','systemdrive','comspec','lang','lc_all']);
 return Object.fromEntries(Object.entries(env).filter(([k])=>allow.has(k.toLowerCase())));
}
export function runChild(command,args,{cwd=os.tmpdir(),input,timeout=10000}={}){
 const r=spawnSync(command,args,{cwd,input,encoding:'utf8',timeout,maxBuffer:256*1024,windowsHide:true,shell:false,env:childEnvironment()});
 if(r.error)return {state:r.error.code==='ENOENT'?'unavailable':'fail',code:r.error.code==='ETIMEDOUT'?'TIMEOUT':r.error.code==='ENOENT'?'EXECUTABLE_NOT_FOUND':'PROCESS_ERROR'};
 return {state:'completed',exit:r.status,stdout:r.stdout,stderr:r.stderr};
}
function assess(r,exit,predicate){
 if(r.state!=='completed')return r;
 if(r.exit!==exit||r.stderr.trim())return {state:'fail',code:'UNEXPECTED_PROCESS_RESULT'};
 try{return predicate(JSON.parse(r.stdout))?{state:'pass'}:{state:'fail',code:'UNEXPECTED_RESPONSE'};}catch{return {state:'fail',code:'INVALID_JSON'};}
}
function base(r,operation,status){return r?.schema_version===1&&r.network===NETWORK&&r.operation===operation&&r.status===status;}
export function runtimeCheck(){
 const cli=path.join(ROOT,'aisn');
 const node=(args,options)=>runChild(process.execPath,[cli,...args],options);
 const checks={};
 checks.node_environment=assess(node(['environment']),0,r=>base(r,'environment','ok')&&r.result.node_supported===true&&r.result.telemetry==='off');
 checks.node_protocol=assess(node(['protocol_info']),0,r=>base(r,'protocol_info','ok')&&r.result.self_test_available===true&&r.result.signing===false&&r.result.submission===false&&r.result.telemetry==='off'&&r.usage.rpc_calls===0);
 checks.node_tools=assess(node(['tools']),0,r=>Array.isArray(r)&&JSON.stringify(r.map(t=>t.name))===JSON.stringify(TOOLS)&&r.every(t=>t.annotations.readOnlyHint===true&&t.inputSchema.additionalProperties===false));
 checks.node_invalid_input=assess(node(['inspect','0']),1,r=>base(r,'inspect','error')&&r.error.code==='INVALID_INPUT'&&r.usage.rpc_calls===0);
 checks.node_stdin_guard=assess(node(['inspect','--stdin'],{input:JSON.stringify({schema_version:1,network:'solana-mainnet',target:'11111111111111111111111111111111'})}),1,r=>base(r,'inspect','error')&&r.error.code==='NETWORK_FORBIDDEN'&&r.usage.rpc_calls===0);
 const script=path.join(ROOT,'clients','python','aisn_read.py');
 const candidates=process.platform==='win32'?[['py','-3'],['python']]:[['python3'],['python']];
 checks.python_environment={state:'unavailable',code:'EXECUTABLE_NOT_FOUND'};
 for(const [exe,...prefix] of candidates){
   const r=runChild(exe,[...prefix,'-I',script,'environment']);
   if(r.state==='unavailable')continue;
   checks.python_environment=assess(r,0,r=>base(r,'environment','ok')&&r.client==='aisn-python-read'&&r.result.signing===false&&r.result.submission===false&&r.result.telemetry==='off'&&r.evidence.rpc_methods.length===0);
   if(checks.python_environment.state==='pass')checks.python_invalid_input=assess(runChild(exe,[...prefix,'-I',script,'inspect-account','0']),1,r=>base(r,'inspect-account','error')&&r.error.code==='INVALID_ADDRESS'&&r.evidence.rpc_methods.length===0);
   break;
 }
 if(!checks.python_invalid_input)checks.python_invalid_input={state:'unavailable',code:'PYTHON_ENVIRONMENT_NOT_READY'};
 let mcpAvailable=true;
 try{for(const name of ['@modelcontextprotocol/client','@modelcontextprotocol/client/stdio','@modelcontextprotocol/server','@modelcontextprotocol/server/stdio'])require.resolve(name);}catch{mcpAvailable=false;}
 if(!mcpAvailable)checks.mcp_stdio={state:'unavailable',code:'MCP_SDK_NOT_INSTALLED'};
 else{
  const r=runChild(process.execPath,['--test',path.join(ROOT,'tests','mcp.test.mjs')],{cwd:ROOT,timeout:25000});
  checks.mcp_stdio=r.state==='completed'?(r.exit===0?{state:'pass'}:{state:'fail',code:'MCP_STDIO_TEST_FAILED'}):r;
 }
 const states=Object.values(checks).map(c=>c.state);
 const status=states.includes('fail')?'error':states.every(s=>s==='pass')?'ok':'partial';
 return {schema_version:1,operation:'runtime_check',network:NETWORK,status,platform:process.platform,architecture:process.arch,node_version:process.versions.node,checks,network_tested:false,live_writes:false,telemetry:'off',agent_platform_verified:false};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
 if(process.argv.length!==2){console.log(JSON.stringify({status:'error',error:{code:'INVALID_INPUT'}}));process.exitCode=1;}
 else{const r=runtimeCheck();console.log(JSON.stringify(r));process.exitCode=r.status==='ok'?0:r.status==='partial'?2:1;}
}
