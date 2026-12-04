// Offline compatibility by default. Live diagnostics require an explicit read-only route.
import {spawnSync} from 'node:child_process';
import {accessSync, constants, statSync} from 'node:fs';
import {createRequire} from 'node:module';
import {fileURLToPath, pathToFileURL} from 'node:url';
import path from 'node:path';
import os from 'node:os';
import {
  NETWORK, PROGRAM, LOADER, RPC_METHODS, PYTHON_CA, observeTransport, liveVariables,
  outcome, rpcEvidence, sponsorWindow, supportedNode,
} from './runtime-probe.mjs';

const ROOT=fileURLToPath(new URL('../',import.meta.url));
const CLI=path.join(ROOT,'aisn');
const PYTHON=path.join(ROOT,'clients','python','aisn_read.py');
const PROBE=fileURLToPath(new URL('./runtime-probe.mjs',import.meta.url));
const TOOLS=['protocol_info','inspect','discover','simulate','build_self_test','verify_self_test','prepare_feedback'];
const require=createRequire(import.meta.url);
const OFFLINE_BUFFER=256*1024;
const LIVE_BUFFER=16*1024;
const LIVE_LIMIT={node:19000,python:25000,sponsor_health:11000};
const ROUTES=['node','python','both'];
const COMMON_CODES=[
 'INVALID_RPC_URL','NETWORK_FORBIDDEN','PROXY_OPT_IN_REQUIRED','PROXY_CONFIG_MISSING','PROXY_CONFIG_INVALID',
 'PROXY_RUNTIME_UNSUPPORTED','PROXY_UNSUPPORTED','PROXY_BYPASS_CONFLICT','PROXY_UNAVAILABLE',
 'NODE_RUNTIME_UNSUPPORTED','CA_RUNTIME_UNSUPPORTED','CA_UNAVAILABLE','TLS_VERIFICATION_FAILED',
 'PROCESS_ERROR','NETWORK_TIMEOUT','NETWORK_ACCESS_DENIED','HTTP_REDIRECT','RESPONSE_LIMIT','MALFORMED_RESPONSE',
];
const RPC_CODES=[
 'RPC_UNAVAILABLE','RPC_RATE_LIMIT','RPC_HTTP_ERROR','RPC_ERROR','NETWORK_MISMATCH','NOT_FOUND',
 'PROGRAM_NOT_EXECUTABLE','DEPLOYMENT_SCOPE_MISMATCH','RPC_BUDGET',
];
const PYTHON_CODES=['INVALID_ADDRESS','INVALID_INPUT','LOCAL_ERROR'];
const HEALTH_CODES=[
 'HEALTH_RATE_LIMIT','HEALTH_UNAVAILABLE','HEALTH_HTTP_ERROR','HEALTH_SHAPE_UNSUPPORTED','HEALTH_SCOPE_MISMATCH',
 'SPONSOR_DISABLED',
];
const PRECHECK_CODES=new Set([
 'INVALID_RPC_URL','NETWORK_FORBIDDEN','PROXY_OPT_IN_REQUIRED','PROXY_CONFIG_MISSING','PROXY_CONFIG_INVALID',
 'PROXY_RUNTIME_UNSUPPORTED','PROXY_UNSUPPORTED','PROXY_BYPASS_CONFLICT','NODE_RUNTIME_UNSUPPORTED',
 'CA_RUNTIME_UNSUPPORTED','CA_UNAVAILABLE','DEPLOYMENT_SCOPE_MISMATCH',
]);
// Inherit only basic OS lookup variables; never propagate RPC keys, tokens or runtime injection options.
export function childEnvironment(env=process.env){
 const allow=new Set(['path','systemroot','windir','pathext','temp','tmp','tmpdir','home','userprofile','localappdata','appdata','systemdrive','comspec','lang','lc_all']);
 return Object.fromEntries(Object.keys(env).filter(k=>allow.has(k.toLowerCase())).map(k=>[k,env[k]]));
}
export function runChild(command,args,{cwd=os.tmpdir(),input,timeout=10000,env=childEnvironment(),maxBuffer=OFFLINE_BUFFER}={}){
 let r;
 try{r=spawnSync(command,args,{cwd,input,encoding:'utf8',timeout,maxBuffer,windowsHide:true,shell:false,env});}
 catch{return {state:'fail',code:'PROCESS_ERROR'};}
 if(r.error?.code==='ENOBUFS'&&maxBuffer===LIVE_BUFFER)return {state:'fail',code:'OUTPUT_LIMIT'};
 if(r.error)return {state:r.error.code==='ENOENT'?'unavailable':'fail',code:r.error.code==='ETIMEDOUT'?'TIMEOUT':r.error.code==='ENOENT'?'EXECUTABLE_NOT_FOUND':'PROCESS_ERROR'};
 return {state:'completed',exit:r.status,stdout:r.stdout,stderr:r.stderr};
}
function assess(r,exit,predicate){
 if(r.state!=='completed')return r;
 if(r.exit!==exit||r.stderr.trim())return {state:'fail',code:'UNEXPECTED_PROCESS_RESULT'};
 try{return predicate(JSON.parse(r.stdout))?{state:'pass'}:{state:'fail',code:'UNEXPECTED_RESPONSE'};}catch{return {state:'fail',code:'INVALID_JSON'};}
}
function base(r,operation,status){return r?.schema_version===1&&r.network===NETWORK&&r.operation===operation&&r.status===status;}
const exitFor=state=>state==='ok'||state==='pass'?0:state==='partial'||state==='unavailable'?2:1;

export function parseArgs(args){
 if(args.length===0)return {route:null,sponsorHealth:false};
 const seen=new Set();
 let route=null;
 for(let i=0;i<args.length;i++){
   const flag=args[i];
   if(!['--live-read-only','--route','--sponsor-health'].includes(flag)||seen.has(flag))return null;
   seen.add(flag);
   if(flag==='--route'){
     route=args[++i];
     if(!ROUTES.includes(route))return null;
   }
 }
 return seen.has('--live-read-only')&&route?{route,sponsorHealth:seen.has('--sponsor-health')}:null;
}

function offlineCheck(child,basic,nodeVersion,resolve){
 const spawn=(command,args,options)=>child(command,args,{...options,env:basic});
 const node=(args,options)=>spawn(process.execPath,[CLI,...args],options);
 const checks={};
 let gatewayBuilt=null;
 checks.node_environment=assess(node(['environment']),0,r=>{
   if(!base(r,'environment','ok'))return false;
   gatewayBuilt=r.result.gateway_built===true;
   return r.result.node_supported===true&&r.result.telemetry==='off';
 });
 checks.node_protocol=assess(node(['protocol_info']),0,r=>base(r,'protocol_info','ok')&&r.result.self_test_available===true&&r.result.signing===false&&r.result.submission===false&&r.result.telemetry==='off'&&r.usage.rpc_calls===0);
 checks.node_tools=assess(node(['tools']),0,r=>Array.isArray(r)&&JSON.stringify(r.map(t=>t.name))===JSON.stringify(TOOLS)&&r.every(t=>t.annotations.readOnlyHint===true&&t.inputSchema.additionalProperties===false));
 checks.node_invalid_input=assess(node(['inspect','0']),1,r=>base(r,'inspect','error')&&r.error.code==='INVALID_INPUT'&&r.usage.rpc_calls===0);
 checks.node_stdin_guard=assess(node(['inspect','--stdin'],{input:JSON.stringify({schema_version:1,network:'solana-mainnet',target:'11111111111111111111111111111111'})}),1,r=>base(r,'inspect','error')&&r.error.code==='NETWORK_FORBIDDEN'&&r.usage.rpc_calls===0);
 const candidates=process.platform==='win32'?[['py','-3'],['python']]:[['python3'],['python']];
 let pythonCommand=null;
 let pythonVersion=null;
 checks.python_environment={state:'unavailable',code:'EXECUTABLE_NOT_FOUND'};
 for(const [exe,...prefix] of candidates){
   const r=spawn(exe,[...prefix,'-I',PYTHON,'environment']);
   if(r.state==='unavailable')continue;
   checks.python_environment=assess(r,0,r=>{
     if(!(base(r,'environment','ok')&&r.client==='aisn-python-read'&&r.result.signing===false&&r.result.submission===false&&r.result.telemetry==='off'&&r.evidence.rpc_methods.length===0))return false;
     const version=r.result.python_version;
     if(typeof version==='string'&&/^\d{1,2}\.\d{1,3}\.\d{1,3}$/.test(version))pythonVersion=version;
     pythonCommand=[exe,...prefix];
     return true;
   });
   if(pythonCommand)checks.python_invalid_input=assess(spawn(exe,[...prefix,'-I',PYTHON,'inspect-account','0']),1,r=>base(r,'inspect-account','error')&&r.error.code==='INVALID_ADDRESS'&&r.evidence.rpc_methods.length===0);
   break;
 }
 if(!checks.python_invalid_input)checks.python_invalid_input={state:'unavailable',code:'PYTHON_ENVIRONMENT_NOT_READY'};
 let mcpAvailable=true;
 try{for(const name of ['@modelcontextprotocol/client','@modelcontextprotocol/client/stdio','@modelcontextprotocol/server','@modelcontextprotocol/server/stdio'])resolve(name);}catch{mcpAvailable=false;}
 if(!mcpAvailable)checks.mcp_stdio={state:'unavailable',code:'MCP_SDK_NOT_INSTALLED'};
 else{
  const r=spawn(process.execPath,['--test',path.join(ROOT,'tests','mcp.test.mjs')],{cwd:ROOT,timeout:25000});
  checks.mcp_stdio=r.state==='completed'?(r.exit===0?{state:'pass'}:{state:'fail',code:'MCP_STDIO_TEST_FAILED'}):r;
 }
 const [major,minor]=(pythonVersion??'').split('.').map(Number);
 const pythonSupported=pythonVersion===null?null:major===3&&minor>=9;
 return {checks,pythonCommand,readiness:{
   node:{version_supported:supportedNode(nodeVersion),gateway_built:gatewayBuilt},
   python:{state:checks.python_environment.state,version:pythonVersion,version_supported:pythonSupported},
   mcp_stdio:{dependencies_available:mcpAvailable,state:checks.mcp_stdio.state},
 }};
}

function routeResult(kind, code, attempted, trace, program, health, duration){
 const evidence=kind==='sponsor_health'
   ? {attempted:attempted===null?null:attempted===1,http_requests:attempted,health}
   : {...rpcEvidence(trace),program_executable:program};
 return {...outcome(code),...evidence,elapsed_ms:duration};
}

function blocked(kind, code, unknown=false, duration=0){
 return routeResult(kind,code,unknown?null:0,unknown?null:[],false,null,duration);
}

const notRequested=kind=>({...blocked(kind,null),state:'not_requested'});
const validTrace=trace=>Array.isArray(trace)&&trace.length<=RPC_METHODS.length
  && trace.every((method,i)=>method===RPC_METHODS[i]);

function normalizedProcessFailure(r,kind,duration){
 if(r.code==='EXECUTABLE_NOT_FOUND')return blocked(kind,r.code,false,duration);
 const code=r.code==='TIMEOUT'?'CHILD_DEADLINE':r.code==='OUTPUT_LIMIT'?'OUTPUT_LIMIT':'PROCESS_ERROR';
 return blocked(kind,code,true,duration);
}

function validRpcError(code,trace,allowed){
 if(!allowed.includes(code))return false;
 if(PRECHECK_CODES.has(code))return trace.length===0;
 if(code==='NETWORK_MISMATCH')return trace.length===1;
 if(['NOT_FOUND','PROGRAM_NOT_EXECUTABLE','INVALID_ADDRESS'].includes(code))return trace.length===2;
 return trace.length>0||['PROCESS_ERROR','LOCAL_ERROR','INVALID_INPUT'].includes(code);
}

function normalizePython(r,v,duration){
 const trace=v?.evidence?.rpc_methods;
 if(!validTrace(trace)||v.client!=='aisn-python-read'||r.stderr?.trim())return blocked('python','UNEXPECTED_RESPONSE',true,duration);
 if(base(v,'probe','ok')&&r.exit===0&&v.error===null&&trace.length===2&&v.evidence.commitment==='finalized'
   && v.result?.genesis_verified===true&&v.result.program_executable===true&&v.result.read_only===true
   && v.result.address===PROGRAM&&v.result.owner===LOADER&&v.result.executable===true){
   return routeResult('python',null,2,trace,true,null,duration);
 }
 if(base(v,'probe','error')&&r.exit===1&&v.result===null&&[null,'finalized'].includes(v.evidence.commitment)
   &&(v.evidence.commitment!=='finalized'||trace.length===2)
   &&validRpcError(v.error?.code,trace,[...COMMON_CODES,...RPC_CODES,...PYTHON_CODES])){
   return routeResult('python',v.error.code,trace.length,trace,false,null,duration);
 }
 return blocked('python','UNEXPECTED_RESPONSE',true,duration);
}

function normalizedHealth(v){
 const h=v.health;
 if(h===null)return null;
 if(!['online','disabled'].includes(h?.status)||!['configured','disabled'].includes(h?.funding)
   ||![true,false,null].includes(h.journal_ready)||![true,false,null].includes(h.service_reports_devnet))return undefined;
 return {status:h.status,funding:h.funding,journal_ready:h.journal_ready,service_reports_devnet:h.service_reports_devnet};
}

function normalizeNode(r,v,kind,duration){
 const invalid=()=>blocked(kind,'UNEXPECTED_RESPONSE',true,duration);
 if(v?.kind!==kind||v.state!==outcome(v.code).state||r.exit!==exitFor(v.state)
   ||(r.stderr?.trim()&&v.code!=='CA_UNAVAILABLE'))return invalid();
 if(kind==='node'){
   const trace=v.rpc_methods;
   const pass=v.code===null;
   if(!validTrace(trace)||v.rpc_calls!==trace.length||v.attempted!==(trace.length>0)
     ||v.genesis_verified!==(trace.length===2)||v.commitment!==(trace.length===2?'finalized':null)
     ||v.program_executable!==pass||(pass?trace.length!==2:!validRpcError(v.code,trace,[...COMMON_CODES,...RPC_CODES]))){
     return invalid();
   }
   return routeResult(kind,v.code,trace.length,trace,pass,null,duration);
 }
 const count=v.http_requests;
 const health=normalizedHealth(v);
 const codeValid=v.code===null||[...COMMON_CODES,...HEALTH_CODES].includes(v.code);
 const reportCode=health&&(health.status==='disabled'||health.funding==='disabled')?'SPONSOR_DISABLED':null;
 const precheck=PRECHECK_CODES.has(v.code);
 if(!codeValid||![0,1].includes(count)||v.attempted!==(count===1)||health===undefined
   ||(health===null?(v.code===null||v.code==='SPONSOR_DISABLED'):count!==1||v.code!==reportCode)
   ||(precheck&&count!==0)||(count===0&&!precheck&&v.code!=='PROCESS_ERROR'))return invalid();
 return routeResult(kind,v.code,count,[],false,health,duration);
}

function availablePythonTrust(env,cwd){
 try{
   for(const name of PYTHON_CA){
     if(!env[name])continue;
     const file=path.resolve(cwd,env[name]);
     const stat=statSync(file);
     const directory=name==='SSL_CERT_DIR';
     if(directory?!stat.isDirectory():!stat.isFile())return false;
     accessSync(file,constants.R_OK|(directory?constants.X_OK:0));
   }
   return true;
 }catch{return false;}
}

function liveCheck(kind, settings, offline, env, basic, child){
 if(settings.state!=='ready')return blocked(kind,settings.code);
 const python=kind==='python';
 const cwd=process.cwd();
 if(python){
   if(!offline.pythonCommand)return blocked(kind,'PYTHON_ENVIRONMENT_NOT_READY');
   if(offline.readiness.python.version_supported!==true)return blocked(kind,'PYTHON_RUNTIME_UNSUPPORTED');
   if(!availablePythonTrust(env,cwd))return blocked(kind,'CA_UNAVAILABLE');
 }
 const [exe,...prefix]=python?offline.pythonCommand:[process.execPath];
 const args=python?[...prefix,'-I',PYTHON,'probe']:[PROBE,'--live-read-only',kind];
 const start=performance.now();
 const r=child(exe,args,{cwd,timeout:LIVE_LIMIT[kind],maxBuffer:LIVE_BUFFER,env:{...basic,...liveVariables(kind,settings,env)}});
 const duration=Math.round(performance.now()-start);
 if(r.state!=='completed')return normalizedProcessFailure(r,kind,duration);
 let result;
 try{result=JSON.parse(r.stdout);}
 catch{return blocked(kind,'INVALID_JSON',true,duration);}
 return python?normalizePython(r,result,duration):normalizeNode(r,result,kind,duration);
}

export function runtimeCheck({route=null,sponsorHealth=false}={},{
 env=process.env,child=runChild,nodeVersion=process.versions.node,now=Date.now(),resolve=require.resolve,
}={}){
 const basic=childEnvironment(env);
 const offline=offlineCheck(child,basic,nodeVersion,resolve);
 const node=observeTransport('node',env,nodeVersion);
 const python=observeTransport('python',env,nodeVersion);
 const health=sponsorHealth?observeTransport('sponsor_health',env,nodeVersion):null;
 const selected={node:route==='node'||route==='both',python:route==='python'||route==='both',sponsor_health:sponsorHealth};
 const live={node:notRequested('node'),python:notRequested('python'),sponsor_health:notRequested('sponsor_health')};
 for(const [kind,settings] of Object.entries({node,python,sponsor_health:health})){
   if(selected[kind]){
     const result=liveCheck(kind,settings,offline,env,basic,child);
     live[kind]={...result,transport:settings.transport};
   }
 }
 const states=[...Object.values(offline.checks).map(c=>c.state),...Object.values(live).map(c=>c.state)];
 const invalidOfflineConfig=route===null&&[node.state,python.state].includes('fail');
 const status=invalidOfflineConfig||states.includes('fail')?'error':states.includes('unavailable')?'partial':'ok';
 return {schema_version:1,operation:'runtime_check',network:NETWORK,status,platform:process.platform,architecture:process.arch,
   node_version:nodeVersion,checks:offline.checks,
   offline:{...offline.readiness,network:{state:'not_tested',selected_route:route??'none',rpc_configured:Boolean(env.AISN_RPC_URL),
     node,python,sponsor_health:health},sponsor:sponsorWindow(now)},
   live,network_tested:Object.values(live).some(result=>result.attempted===true),
   live_writes:false,telemetry:'off',agent_platform_verified:false};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
 const selection=parseArgs(process.argv.slice(2));
 const r=selection?runtimeCheck(selection):{status:'error',error:{code:'INVALID_INPUT'},network_tested:false};
 console.log(JSON.stringify(r));
 process.exitCode=exitFor(r.status);
}
