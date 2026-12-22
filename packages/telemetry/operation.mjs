import capabilitiesManifest from '../../manifests/capabilities.json' with {type:'json'};
// Portable server-side operation telemetry, OBS-01B/T1.
// No network, filesystem, client identity, payload logging or new dependencies.
// Sink is a trusted synchronous Analytics Engine binding, not a caller URL.
export const SCHEMA = 'aisn-operation-v1';
const set = values => new Set(values);
const OPS = set(['protocol_info','inspect','discover','simulate','build_self_test','verify_self_test','prepare_feedback']);
const TRANSPORTS = set(['rest','mcp']);
const PROVIDERS = set(['helius','public-devnet','ankr']);
const METHODS = set(['getGenesisHash','getAccountInfo','getTransaction','simulateTransaction','getLatestBlockhash']);
const REASONS = set(['NONE','INVALID_INPUT','INVALID_JSON','DATA_CONSENT_REQUIRED','QUOTA_EXHAUSTED','QUOTA_UNAVAILABLE','RPC_DISABLED','RPC_UNAVAILABLE','RESPONSE_LIMIT','CONFIG_UNAVAILABLE','INTERNAL_ERROR','NOT_FOUND','METHOD_FORBIDDEN','BODY_FORBIDDEN','BODY_LIMIT','LENGTH_MISMATCH','CONTENT_TYPE','CONTENT_ENCODING','QUERY_FORBIDDEN','HOST_FORBIDDEN','ORIGIN_FORBIDDEN','SUBSCRIPTIONS_DISABLED','BODY_TIMEOUT','NETWORK_FORBIDDEN','NETWORK_MISMATCH','RPC_RATE_LIMIT','TIMEOUT','UNSUPPORTED_ACCOUNT_TYPE','UNSUPPORTED_TX_VERSION','UNSUPPORTED_PROGRAM','DEPLOYMENT_NOT_CONFIGURED','SELF_TEST_NOT_VERIFIED','SIMULATION_ERROR','MCP_NOT_EXECUTED','UNCLASSIFIED_REASON']);
const OUTCOMES = set(['completed','partial','denied','failed','unknown']);
const OFFLINE = set(['protocol_info','prepare_feedback']);
const CONTROL = set(['health','capabilities','mcp_initialize','mcp_tools_list','mcp_other','mcp_unrecognized_tool','unknown_route']);
const CONTROL_OUTCOMES = set(['completed','denied','failed','unknown']);
const MAX_DISPATCHES = 8; // current gateway: at most 4 per route, at most 2 routes
const MAX_DURATION = 300000;
const safeReason = value => REASONS.has(value) ? value : 'UNCLASSIFIED_REASON';
const duration = (now, start) => Number.isFinite(now) && Number.isFinite(start) ? Math.max(0,Math.min(MAX_DURATION,Math.floor(now-start))) : -1;
const noop = Object.freeze({dispatch:()=>false,finish:()=>false});
const validId = v => typeof v==='string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
// Only these literal constants reach the binding. Header values are untrusted;
// even a matching pair may be forged. No identifier or per-client state.
const marker='aisn-attribution-v1';
const absent=Object.freeze([marker,'unknown','unknown','absent']);
const invalid=Object.freeze([marker,'unknown','unknown','unrecognized']);
const liteUnknown=Object.freeze([marker,'aisn-lite','unknown','unrecognized']);
const lite012=Object.freeze([marker,'aisn-lite','0.1.2','recognized']);
function attribution(headers){
  if(headers==null)return absent;
  try{
    const client=headers.get('AISN-Client'),version=headers.get('AISN-Client-Version');
    if(client===null&&version===null)return absent;
    // Exact, bounded ASCII enums; no trimming of caller input, regex, parsing
    // or retention. Duplicate/comma-separated values can never match.
    if(typeof client!=='string'||client.length>16||client!=='aisn-lite')return invalid;
    if(typeof version!=='string'||version.length>16||version!==lite012[2])return liteUnknown;
    return lite012;
  }catch{return invalid;}
}
const profile = Object.freeze({module:'Gateway',worker:'aisn-remote-gateway',version:capabilitiesManifest.discovery.source.version,network:'solana-devnet'});
// No payload or arbitrary attributes are accepted. "controlled" is an explicit
// server-side test option only, never determined from request headers/body.
export function createGatewayTelemetry({enabled=false,binding=null,controlled=false,headers=null,clock=()=>performance.now(),randomId=()=>crypto.randomUUID()}={}) {
  const active=enabled===true;
  const classification=controlled===true?'controlled':'unclassified';
  const now = () => {try{return clock();}catch{return NaN;}};
  const tail=active?attribution(headers):null;
  const controlStart=tail?now():NaN;
  // No retries. A true return means local dispatch to the binding, NOT durable
  // receipt, successful ingestion or independent attestation.
  const emit = (id,operation,transport,stage,outcome,reason,provider,method,elapsed,dispatches) => {
    if(!active)return false;
    try {
      if(typeof binding?.writeDataPoint !== 'function')return false;
      binding.writeDataPoint({
        // Partition sampling by bounded, server-selected dimensions; never by identity.
        indexes:[[profile.worker,operation,transport,stage,outcome,classification].join('|')],
        blobs:[SCHEMA,profile.module,profile.worker,profile.version,profile.network,operation,transport,stage,outcome,reason,provider,method,classification,id,...tail],
        doubles:[elapsed,dispatches,stage==='control_finished'?duration(now(),controlStart):-1]
      });
      return true;
    }catch{return false;}
  };
  const id = () => {try{const value=randomId();return validId(value)?value:null;}catch{return null;}};
  return Object.freeze({
    begin(operation,transport){
      if(!active||!OPS.has(operation)||!TRANSPORTS.has(transport))return noop;
      const invocation=id();if(!invocation)return noop;
      const started=now();let finished=false,dispatches=0;
      emit(invocation,operation,transport,'operation_started','none','NONE','none','none',0,0);
      return Object.freeze({
        // Call *immediately before* an actual upstream fetch, after the
        // existing admission/guard. Never at reservation or plan creation.
        dispatch(provider,method){
          if(finished||OFFLINE.has(operation)||dispatches>=MAX_DISPATCHES||!PROVIDERS.has(provider)||!METHODS.has(method))return false;
          dispatches++;
          return emit(invocation,operation,transport,'rpc_dispatched','none','NONE',provider,method,duration(now(),started),1);
        },
        // Call exactly once on a returned application outcome or caught
        // denial/failure. An absent finish is unknown coverage, not success.
        finish(outcome,reason='NONE'){
          if(finished)return false;
          finished=true;
          const terminal=OUTCOMES.has(outcome)?outcome:'unknown';
          const normalized=terminal==='completed'?'NONE':terminal==='unknown'?'UNCLASSIFIED_REASON':safeReason(reason);
          return emit(invocation,operation,transport,'operation_finished',terminal,normalized,'none','none',duration(now(),started),dispatches);
        }
      });
    },
    // Separate request-level metadata/discovery. Never part of tool attempts.
    control(kind,transport,outcome,reason='NONE'){
      if(!active||!CONTROL.has(kind)||!TRANSPORTS.has(transport)||!CONTROL_OUTCOMES.has(outcome))return false;
      const invocation=id();if(!invocation)return false;
      return emit(invocation,kind,transport,'control_finished',outcome,outcome==='completed'?'NONE':safeReason(reason),'none','none',0,0);
    }
  });
}
