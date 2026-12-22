// WP10.3D: REST + MCP with fail-closed durable admission.
import {makeAdmission,quotaConfig} from './quota.mjs';
import {createGatewayTelemetry} from '../telemetry/operation.mjs';
import manifest from '../../manifests/deployment.devnet.json' with {type:'json'};
import {VERSION,DEVNET} from '../sdk/dist/index.js';
import {createMcpHandler} from '@modelcontextprotocol/server';
import {createToolServer} from '../mcp/factory.mjs';
import {operations,listTools,createGatewayFromManifest,invoke} from '../transport/core.mjs';

const PROGRAM='9PBRJEZTS19UiU9XtgLfa4nmERPtBCHn98thUnxdBeQv';
const OFFLINE=new Set(['protocol_info','prepare_feedback']);
const SENSITIVE=new Set(['prepare_feedback','simulate']);
const METHODS=new Set(['getGenesisHash','getAccountInfo','getTransaction','simulateTransaction','getLatestBlockhash']);
const PUBLIC_ENDPOINT='https://api.devnet.solana.com/';
const MAX_BODY=65536,MAX_RPC=4,MAX_RESULT=8192;
const headers={'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer'};
class Denial extends Error{constructor(status,code){super(code);this.status=status;}}
const deny=(status,code)=>{throw new Denial(status,code);};
const json=(value,status=200,extra={})=>new Response(JSON.stringify(value),{status,headers:{...headers,...extra}});
const errorBody=code=>({schema_version:1,status:'error',error:{code}});
const failure=(status,code,extra={})=>json(errorBody(code),status,extra);
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const manifestOK=manifest.schema_version===1&&manifest.network===DEVNET&&manifest.status==='deployed'&&manifest.program_id===PROGRAM;
function configuredHost(env){
  const h=env?.AISN_REMOTE_HOST;
  return typeof h==='string'&&h.length<=253&&/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(h)?h:null;
}
function configuredRpc(env){
  const raw=env?.AISN_REMOTE_RPC_URL;
  // Explicit Helius Devnet credential. Public fallback uses a separate fixed route.
  return typeof raw==='string'&&/^https:\/\/devnet\.helius-rpc\.com\/\?api-key=[A-Za-z0-9_-]{1,256}$/.test(raw)?raw:null;
}
function configuredAnkr(env){
  const key=env?.AISN_REMOTE_ANKR_RPC_KEY;
  return typeof key==='string'&&/^[A-Za-z0-9_-]{1,256}$/.test(key)?'https://rpc.ankr.com/solana_devnet/'+key:null;
}
function validateTarget(request,env){
  const host=configuredHost(env);
  if(!host||!manifestOK)deny(503,'CONFIG_UNAVAILABLE');
  const u=new URL(request.url);
  if(u.protocol!=='https:'||u.host!==host||u.username||u.password||u.hash)deny(403,'HOST_FORBIDDEN');
  const h=request.headers.get('host'),origin=request.headers.get('origin');
  if(h!==null&&h!==host)deny(403,'HOST_FORBIDDEN');
  if(origin!==null&&origin!=='https://'+host)deny(403,'ORIGIN_FORBIDDEN');
  if(u.search||u.href.includes('?'))deny(400,'QUERY_FORBIDDEN');
  return u.pathname;
}
async function readBody(request){
  if(!/^application\/json(?:\s*;\s*charset\s*=\s*(?:"utf-8"|utf-8))?$/i.test(request.headers.get('content-type')??''))deny(415,'CONTENT_TYPE');
  if(!/^(?:identity)?$/i.test(request.headers.get('content-encoding')??''))deny(415,'CONTENT_ENCODING');
  const length=request.headers.get('content-length');
  if(length!==null&&(!/^[0-9]{1,10}$/.test(length)||Number(length)>MAX_BODY))deny(413,'BODY_LIMIT');
  if(!request.body)deny(400,'INVALID_JSON');
  const reader=request.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
  let text='',size=0,timer;
  const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Denial(408,'BODY_TIMEOUT')),5000);});
  try{
    while(true){
      const {value,done}=await Promise.race([reader.read(),deadline]);
      if(done)break;
      size+=value.byteLength;
      if(size>MAX_BODY)deny(413,'BODY_LIMIT');
      text+=decoder.decode(value,{stream:true});
    }
    text+=decoder.decode();
    if(length!==null&&Number(length)!==size)deny(400,'LENGTH_MISMATCH');
    const body=JSON.parse(text);
    if(!object(body))deny(400,'INVALID_JSON');
    return body;
  }catch(e){if(e instanceof Denial)throw e;deny(400,'INVALID_JSON');}
  finally{clearTimeout(timer);void reader.cancel().catch(()=>{});reader.releaseLock();}
}
// Per-invocation fetch guard. No incoming headers, no user URL, no redirect, no writes.
function guardedFetcher(endpoint,fetcher,expiresAt=Infinity,dispatch=null,onUnavailable=null,onDispatch=null){
  let calls=0,genesis=false;
  return async(url,init)=>{
    if(expiresAt-Date.now()<15000||url!==endpoint||init?.method!=='POST'||init.redirect!=='error'||typeof init.body!=='string'||++calls>MAX_RPC)throw Error('RPC policy');
    const req=JSON.parse(init.body);
    if(!object(req)||req.jsonrpc!=='2.0'||req.id!==calls||!METHODS.has(req.method)||!Array.isArray(req.params))throw Error('RPC policy');
    if(calls===1?req.method!=='getGenesisHash':!genesis||req.method==='getGenesisHash')throw Error('RPC policy');
    if(dispatch!==null){
      const allowed=await dispatch();
      if(allowed!==true||expiresAt-Date.now()<15000||init.signal?.aborted)throw Error('RPC policy');
    }
    onDispatch?.(req.method); // observe actual dispatch only, after all policy checks
    const r=await fetcher(endpoint,{method:'POST',headers:{'content-type':'application/json'},body:init.body,redirect:'error',signal:init.signal});
    if(r.redirected||(r.status>=300&&r.status<400)){void r.body?.cancel().catch(()=>{});throw Error('RPC policy');}
    if(calls===1&&[502,503,504].includes(r.status))onUnavailable?.();
    // SDK validates result and genesis before any second call. No duplicate upstream read or buffering.
    if(calls===1&&r.ok)genesis=true;
    return r;
  };
}
const unavailableFetch=async()=>{throw Error('RPC disabled');};
const availability=(name,rpcReady)=>OFFLINE.has(name)?'available':rpcReady?'quota_gated':'disabled_pending_quota';
function describeTool(name,description,rpcReady){
  const consent=SENSITIVE.has(name)?' Requires AISN-Data-Consent: public-test-only.':'';
  return description+' Remote availability: '+availability(name,rpcReady)+'.'+consent;
}
function metadata(rpcReady){
  return listTools({surface:'remote'}).map(t=>({...t,description:describeTool(t.name,t.description,rpcReady),availability:availability(t.name,rpcReady)}));
}

// Dependency injection is for offline tests; platform entry always supplies durable admission.
export function createRemoteHandler({rpcFetch=fetch,reserve=null,admit=null,telemetryControlled=false}={}){
  if(typeof rpcFetch!=='function'||(reserve!==null&&typeof reserve!=='function')||(admit!==null&&typeof admit!=='function'))throw Error('Invalid internal dependencies');
  return async(request,env)=>{
    const observed=env?.AISN_OBS_TELEMETRY_ENABLED==='true';
    let sink=null;
    if(observed){try{sink=env.AISN_OBSERVATIONS;}catch{/* Observation must not change admission. */}}
    const telemetry=createGatewayTelemetry({enabled:observed,binding:sink,controlled:telemetryControlled===true,headers:observed?request.headers:null});
    let operation=null,transport='rest',control='unknown_route',controlFinished=false;
    const begin=name=>{if(operation===null&&operations.includes(name))operation=telemetry.begin(name,transport);};
    const finishControl=(outcome,reason='NONE')=>{
      if(!operation&&!controlFinished){controlFinished=true;telemetry.control(control,transport,outcome,reason);}
    };
    const finish=(outcome,reason='NONE')=>operation?operation.finish(outcome,reason):finishControl(outcome,reason);
    const failureOutcome=e=>e instanceof Denial&&e.status>=400&&e.status<500?'denied':'failed';
    const finishError=e=>finish(failureOutcome(e),e instanceof Denial?e.message:'INTERNAL_ERROR');
    try{
      const path=validateTarget(request,env);
      const match=/^\/v1\/tools\/([a-z_]+)$/.exec(path);
      if(path==='/mcp'){transport='mcp';control='mcp_other';}
      else if(path==='/health')control='health';
      else if(path==='/v1/capabilities')control='capabilities';
      else if(match)begin(match[1]);
      let effectiveReserve=reserve,expiresAt=Infinity,dispatch=null,publicLease=null,ankrLease=null;
      const withinQuota=async(fn)=>{
        let timer;
        try{return await Promise.race([fn(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Quota deadline')),2000);})]);}
        catch{deny(503,'QUOTA_UNAVAILABLE');}
        finally{clearTimeout(timer);}
      };
      if(admit!==null){
        const lease=await withinQuota(()=>admit(env));
        if(lease===false)deny(429,'QUOTA_EXHAUSTED');
        if(!lease||!Number.isSafeInteger(lease.expiresAt)||lease.expiresAt<=Date.now()||(typeof lease.reserve!=='function'||typeof lease.dispatch!=='function'))deny(503,'QUOTA_UNAVAILABLE');
        effectiveReserve=lease.reserve;expiresAt=lease.expiresAt;dispatch=lease.dispatch;publicLease=lease.publicLease;ankrLease=lease.ankrLease;
      }
      const endpoint=configuredRpc(env),ankrEndpoint=configuredAnkr(env),mode=env?.AISN_REMOTE_RPC_MODE??'helius';
      const enabled=env?.AISN_REMOTE_RPC_ENABLED==='true'&&effectiveReserve!==null;
      const heliusReady=enabled&&endpoint!==null&&(admit===null||env?.AISN_REMOTE_PROVIDER_APPROVED==='true');
      const publicReady=enabled&&typeof publicLease==='function'&&quotaConfig(env,'public')!==null;
      const ankrReady=enabled&&ankrEndpoint!==null&&typeof ankrLease==='function'&&quotaConfig(env,'ankr')!==null;
      const selected=mode==='ankr'?(ankrReady?'ankr':null):mode==='helius'?(heliusReady?'helius':null):mode==='public-devnet'?(publicReady?'public-devnet':null):mode==='auto'?(heliusReady?'helius':publicReady?'public-devnet':null):null;
      const rpcReady=selected!==null;
      const requireConsent=name=>{
        if(SENSITIVE.has(name)&&request.headers.get('aisn-data-consent')!=='public-test-only')deny(403,'DATA_CONSENT_REQUIRED');
      };
      // Both transports share this provider routing and reservation seam.
      const executeCore=async(name,args)=>{
        if(!operations.includes(name))deny(404,'NOT_FOUND');
        requireConsent(name);
        if(OFFLINE.has(name))return invoke(createGatewayFromManifest(manifest,{rpcUrl:'https://disabled.invalid/',fetcher:unavailableFetch,maxCalls:MAX_RPC,retries:0,timeoutMs:15000,maxResponseBytes:MAX_RESULT}),name,args);
        if(!rpcReady)deny(503,'RPC_DISABLED');
        const run=async(provider)=>{
          const pub=provider==='public-devnet',ankr=provider==='ankr';
          let routeReserve=effectiveReserve,routeDispatch=dispatch,routeExpiry=expiresAt;
          if(pub||ankr){
            const own=await withinQuota(pub?publicLease:ankrLease);
            if(own===false)deny(429,'QUOTA_EXHAUSTED');
            if(!own||!Number.isSafeInteger(own.expiresAt)||own.expiresAt<=Date.now()||typeof own.reserve!=='function'||typeof own.dispatch!=='function')deny(503,'QUOTA_UNAVAILABLE');
            routeReserve=own.reserve;routeDispatch=own.dispatch;routeExpiry=Math.min(expiresAt,own.expiresAt);
          }
          if(routeExpiry-Date.now()<16000)deny(503,'QUOTA_UNAVAILABLE');
          const admitted=await withinQuota(()=>routeReserve(MAX_RPC));
          if(admitted===false)deny(429,'QUOTA_EXHAUSTED');
          if(admitted!==true)deny(503,'QUOTA_UNAVAILABLE');
          let dispatchFailure=null,initialUnavailable=false;
          const checkedDispatch=routeDispatch===null?null:async()=>{
            try{const allowed=await routeDispatch();if(allowed!==true)dispatchFailure='QUOTA_EXHAUSTED';return allowed;}
            catch{dispatchFailure='QUOTA_UNAVAILABLE';throw Error('Quota unavailable');}
          };
          const url=pub?PUBLIC_ENDPOINT:ankr?ankrEndpoint:endpoint;
          const gateway=createGatewayFromManifest(manifest,{rpcUrl:url,fetcher:guardedFetcher(url,rpcFetch,routeExpiry,checkedDispatch,()=>{initialUnavailable=true;},method=>operation?.dispatch(provider,method)),maxCalls:MAX_RPC,retries:0,timeoutMs:15000,maxResponseBytes:MAX_RESULT});
          const result=await invoke(gateway,name,args);
          if(dispatchFailure)deny(dispatchFailure==='QUOTA_EXHAUSTED'?429:503,dispatchFailure);
          const key=endpoint?new URL(endpoint).searchParams.get('api-key'):null;
          const serialized=JSON.stringify(result);
          if((key&&serialized.includes(key))||(ankrEndpoint&&serialized.includes(env.AISN_REMOTE_ANKR_RPC_KEY)))deny(503,'RPC_UNAVAILABLE');
          return {result,initialUnavailable};
        };
        const first=await run(selected);
        // Only explicit 502/503/504 on the initial genesis check, no data RPC yet.
        // No failover on rate/budget exhaustion, redirects, unknown transport errors,
        // wrong genesis, malformed replies or a failure after successful genesis.
        if(mode!=='auto'||selected!=='helius'||!publicReady||!first.initialUnavailable||first.result.error?.code!=='RPC_UNAVAILABLE'||first.result.usage.rpc_calls!==1)return first.result;
        const second=(await run('public-devnet')).result;
        second.usage.rpc_calls+=first.result.usage.rpc_calls;
        second.usage.elapsed_ms+=first.result.usage.elapsed_ms;
        second.evidence.rpc_methods=[...first.result.evidence.rpc_methods,...second.evidence.rpc_methods];
        second.warnings=[...second.warnings,'RPC_PROVIDER_FALLBACK'];
        if(second.status==='ok')second.status='partial';
        if(new TextEncoder().encode(JSON.stringify(second)).length>MAX_RESULT)deny(503,'RESPONSE_LIMIT');
        return second;
      };
      const execute=async(name,args)=>{
        begin(name);
        try{
          const result=await executeCore(name,args);
          const code=result?.error?.code;
          if(result?.status==='ok')finish('completed');
          else if(result?.status==='partial')finish('partial',name==='simulate'&&result.result?.execution_status==='failed'?'SIMULATION_ERROR':'NONE');
          else if(result?.status==='error')finish(['INVALID_INPUT','NETWORK_FORBIDDEN'].includes(code)?'denied':'failed',code);
          else finish('unknown','UNCLASSIFIED_REASON');
          return result;
        }catch(e){finishError(e);throw e;}
      };
      if(path==='/mcp'){
        if(request.method!=='POST'){finish('denied','METHOD_FORBIDDEN');return failure(405,'METHOD_FORBIDDEN',{allow:'POST'});}
        const body=await readBody(request);
        if(body.method==='initialize')control='mcp_initialize';
        else if(body.method==='tools/list')control='mcp_tools_list';
        else if(body.method==='tools/call'){
          if(object(body.params)&&operations.includes(body.params.name))begin(body.params.name);
          else control='mcp_unrecognized_tool';
        }
        // No long-lived subscription streams or batch requests in this stateless candidate.
        if(body.method==='subscriptions/listen')deny(405,'SUBSCRIPTIONS_DISABLED');
        const handler=createMcpHandler(()=>createToolServer({
          run:async(name,args)=>{
            try{return await execute(name,args);}
            catch(e){return errorBody(e instanceof Denial?e.message:'INTERNAL_ERROR');}
          }
        },{surface:'remote',describeTool:(name,description)=>describeTool(name,description,rpcReady),onList:()=>finishControl('completed')}),
        {legacy:'stateless',maxRequestBodySize:MAX_BODY});
        const response=await handler.fetch(request,{parsedBody:body});
        // An SDK rejection may never reach execute(). Do not parse/consume
        // the response stream or treat HTTP 200 as proof of tool execution.
        // Legacy SSE may return the Response before execute() has finished.
        // Never close an observed tool on a successful HTTP response.
        // An unmatched start stays open for the collector to report coverage.
        if(response.status>=400)finish(response.status<500?'denied':'failed','MCP_NOT_EXECUTED');
        else if(!operation&&control!=='mcp_tools_list')finishControl('unknown','MCP_NOT_EXECUTED');
        // Preserve SDK-generated JSON-RPC/SSE framing and protocol headers.
        const safe=new Headers(response.headers);
        safe.set('cache-control','no-store');safe.set('x-content-type-options','nosniff');safe.set('referrer-policy','no-referrer');
        return new Response(response.body,{status:response.status,headers:safe});
      }
      if(path==='/health'||path==='/v1/capabilities'){
        if(request.method!=='GET'){finish('denied','METHOD_FORBIDDEN');return failure(405,'METHOD_FORBIDDEN',{allow:'GET'});}
        if(request.body!==null)deny(400,'BODY_FORBIDDEN');
        const common={schema_version:1,version:VERSION,network:DEVNET,stage:'WP10.3E.2',rpc_ready:rpcReady,rpc_route:selected,public_backup_ready:mode==='auto'&&publicReady,live_attestation:false,signing:false,submission:false};
        const response=path==='/health'?json({...common,status:'ok'}):json({...common,mcp_available:true,tools:metadata(rpcReady),data_notice:'HTTPS input reaches the Gateway; send only authorized public/test data. Simulation also sends bytes to RPC.'});
        finish('completed');
        return response;
      }
      if(!match||!operations.includes(match[1]))deny(404,'NOT_FOUND');
      if(request.method!=='POST'){finish('denied','METHOD_FORBIDDEN');return failure(405,'METHOD_FORBIDDEN',{allow:'POST'});}
      const name=match[1];
      requireConsent(name);
      const args=await readBody(request);
      return json(await execute(name,args));
    }catch(e){
      finishError(e);
      return e instanceof Denial?failure(e.status,e.message):failure(500,'INTERNAL_ERROR');
    }
  };
}
export function createCloudflareWorker({rpcFetch=fetch}={}){
  return {fetch(request,env){return createRemoteHandler({rpcFetch,admit:e=>makeAdmission(e)()})(request,env);}};
}
export default createCloudflareWorker();
