#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const NETWORK = 'solana-devnet';
const CLIENT_NAME = 'aisn-lite';
const CLIENT_VERSION = '0.1.2';
const INSTRUCTIONS = 'AISN Lite reads public Solana Devnet data only. Use inspect for an address or signature and discover for supported programs. Read status, evidence and warnings; partial means some details are unavailable. It never signs or sends transactions.';
const GATEWAY = 'https://aisn-remote-gateway.infactosnews.workers.dev';
const VERSIONS = ['2025-11-25', '2025-06-18'];
const MAX_LINE_BYTES = 16 * 1024;
const MAX_RESPONSE_BYTES = 64 * 1024;
const TIMEOUT_MS = 22_000;
const utf8 = new TextDecoder('utf-8', { fatal: true });
const has = (o,k) => Object.hasOwn(o,k);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const schema = properties => ({
  type: 'object',
  additionalProperties: false,
  properties: {
    schema_version: { const: 1, description: 'AISN request schema version.' },
    network: { const: NETWORK, description: 'Solana Devnet only.' },
    target: { type: 'string', minLength: 1, maxLength: 88, pattern: '^[1-9A-HJ-NP-Za-km-z]+$', description: 'Public Base58 target; never send private material.' },
    ...properties,
  },
  required: ['schema_version', 'network', 'target'],
});
function liteTools() { return [
  {
    name: 'inspect',
    description: 'Inspect a public Devnet address or transaction signature. Provide target and network for compact details, RPC evidence and warnings. Gateway queries Devnet RPC.',
    inputSchema: schema({target_type: {enum: ['auto','address','signature'], description:'Infer target type or specify address/signature.'}, detail: {const:'compact', description:'Request the compact response.'}}),
    outputSchema: liteOutputSchema('inspect'),
    annotations: {readOnlyHint:true, destructiveHint:false, openWorldHint:true},
  },
  {
    name: 'discover',
    description: 'Discover supported Devnet programs by public address. Returns program, deployment or IDL metadata when available. Gateway queries Devnet RPC.',
    inputSchema: schema({target: {type:'string',minLength:1,maxLength:88,pattern:'^[1-9A-HJ-NP-Za-km-z]+$',description:'Public Base58 program address.'}}),
    outputSchema: liteOutputSchema('discover'),
    annotations: {readOnlyHint:true, destructiveHint:false, openWorldHint:true},
  },
]; }

function validArgs(tool,args) {
  return object(args) && tool.inputSchema.required.every(key => has(args,key))
    && Object.keys(args).every(key => has(tool.inputSchema.properties,key))
    && args.schema_version === 1 && args.network === NETWORK
    && typeof args.target === 'string' && args.target.length >= 1 && args.target.length <= 88
    && !/[^1-9A-HJ-NP-Za-km-z]/.test(args.target)
    && (!has(args,'target_type') || ['auto','address','signature'].includes(args.target_type))
    && (!has(args,'detail') || args.detail === 'compact');
}

function toolResult(body) {
  return { content: [{type:'text',text:JSON.stringify(body)}], structuredContent:body, isError:body.status === 'error' };
}
function toolError(code, fields = {}) {
  return toolResult({source:CLIENT_NAME,status:'error',error:{code,...fields}});
}

class ResponseFault extends Error {}
async function readJson(response) {
  if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
    if (response.body) void response.body.cancel().catch(() => {});
    throw new ResponseFault('UPSTREAM_INVALID_RESPONSE');
  }
  if (!response.body) throw new ResponseFault('UPSTREAM_INVALID_RESPONSE');
  const body = response.body.getReader();
  const bytes = Buffer.allocUnsafe(MAX_RESPONSE_BYTES);
  let length = 0;
  let completed = false;
  try {
    for (;;) {
      const row = await body.read();
      if (row.done) { completed = true; break; }
      if (row.value.byteLength > MAX_RESPONSE_BYTES - length) throw new ResponseFault('RESPONSE_LIMIT');
      bytes.set(row.value,length);
      length += row.value.byteLength;
    }
  } finally {
    if (!completed) void body.cancel().catch(() => {});
    body.releaseLock();
  }
  try {
    return JSON.parse(utf8.decode(bytes.subarray(0,length)));
  } catch {
    throw new ResponseFault('UPSTREAM_INVALID_RESPONSE');
  }
}

// Pinned to schema/response.envelope.json, SDK 0.2.0-alpha. Structural
// validation only: this does not authenticate the content or prove RPC execution.
// BEGIN GENERATED LITE OUTPUT CONTRACT
const LITE_ENVELOPES = {"inspect":{"type":"object","properties":{"schema_version":{"const":1},"sdk_version":{"const":"0.2.0-alpha"},"operation":{"const":"inspect"},"status":{"enum":["ok","partial","error"]},"network":{"const":"solana-devnet"},"result":{"type":["object","null"],"description":"Compact account or transaction data returned by Gateway. Identifiers, type and detail depend on the target."},"evidence":{"type":"object","properties":{"rpc_methods":{"type":"array","items":{"enum":["getGenesisHash","getAccountInfo","getTransaction","simulateTransaction","getLatestBlockhash"]},"maxItems":8},"slots":{"type":"array","items":{"type":"integer","minimum":0,"maximum":9007199254740991},"uniqueItems":true},"commitment":{"enum":["confirmed","finalized",null]}},"required":["rpc_methods","slots","commitment"],"additionalProperties":false},"warnings":{"type":"array","items":{"type":"string"},"uniqueItems":true},"usage":{"type":"object","properties":{"rpc_calls":{"type":"integer","minimum":0,"maximum":8},"elapsed_ms":{"type":"integer","minimum":0,"maximum":9007199254740991}},"required":["rpc_calls","elapsed_ms"],"additionalProperties":false},"error":{"anyOf":[{"type":"object","properties":{"code":{"enum":["INVALID_INPUT","NETWORK_FORBIDDEN","NETWORK_MISMATCH","RPC_UNAVAILABLE","RPC_RATE_LIMIT","TIMEOUT","NOT_FOUND","UNSUPPORTED_ACCOUNT_TYPE","UNSUPPORTED_TX_VERSION","RESPONSE_LIMIT","UNSUPPORTED_PROGRAM","INTERNAL_ERROR","DEPLOYMENT_NOT_CONFIGURED","SELF_TEST_NOT_VERIFIED"]},"retryable":{"type":"boolean"},"message":{"type":"string"},"remediation":{"type":"string"}},"required":["code","retryable","message","remediation"],"additionalProperties":false},{"type":"null"}]}},"required":["schema_version","sdk_version","operation","status","network","result","evidence","warnings","usage","error"],"additionalProperties":false,"allOf":[{"if":{"properties":{"status":{"const":"error"}}},"then":{"properties":{"result":{"type":"null"},"error":{"type":"object","properties":{"code":{"enum":["INVALID_INPUT","NETWORK_FORBIDDEN","NETWORK_MISMATCH","RPC_UNAVAILABLE","RPC_RATE_LIMIT","TIMEOUT","NOT_FOUND","UNSUPPORTED_ACCOUNT_TYPE","UNSUPPORTED_TX_VERSION","RESPONSE_LIMIT","UNSUPPORTED_PROGRAM","INTERNAL_ERROR","DEPLOYMENT_NOT_CONFIGURED","SELF_TEST_NOT_VERIFIED"]},"retryable":{"type":"boolean"},"message":{"type":"string"},"remediation":{"type":"string"}},"required":["code","retryable","message","remediation"],"additionalProperties":false}}},"else":{"properties":{"result":{"type":"object"},"error":{"type":"null"}}}}]},"discover":{"type":"object","properties":{"schema_version":{"const":1},"sdk_version":{"const":"0.2.0-alpha"},"operation":{"const":"discover"},"status":{"enum":["ok","partial","error"]},"network":{"const":"solana-devnet"},"result":{"type":["object","null"],"description":"Public program metadata returned by Gateway. Deployment and IDL details are present only when available."},"evidence":{"type":"object","properties":{"rpc_methods":{"type":"array","items":{"enum":["getGenesisHash","getAccountInfo","getTransaction","simulateTransaction","getLatestBlockhash"]},"maxItems":8},"slots":{"type":"array","items":{"type":"integer","minimum":0,"maximum":9007199254740991},"uniqueItems":true},"commitment":{"enum":["confirmed","finalized",null]}},"required":["rpc_methods","slots","commitment"],"additionalProperties":false},"warnings":{"type":"array","items":{"type":"string"},"uniqueItems":true},"usage":{"type":"object","properties":{"rpc_calls":{"type":"integer","minimum":0,"maximum":8},"elapsed_ms":{"type":"integer","minimum":0,"maximum":9007199254740991}},"required":["rpc_calls","elapsed_ms"],"additionalProperties":false},"error":{"anyOf":[{"type":"object","properties":{"code":{"enum":["INVALID_INPUT","NETWORK_FORBIDDEN","NETWORK_MISMATCH","RPC_UNAVAILABLE","RPC_RATE_LIMIT","TIMEOUT","NOT_FOUND","UNSUPPORTED_ACCOUNT_TYPE","UNSUPPORTED_TX_VERSION","RESPONSE_LIMIT","UNSUPPORTED_PROGRAM","INTERNAL_ERROR","DEPLOYMENT_NOT_CONFIGURED","SELF_TEST_NOT_VERIFIED"]},"retryable":{"type":"boolean"},"message":{"type":"string"},"remediation":{"type":"string"}},"required":["code","retryable","message","remediation"],"additionalProperties":false},{"type":"null"}]}},"required":["schema_version","sdk_version","operation","status","network","result","evidence","warnings","usage","error"],"additionalProperties":false,"allOf":[{"if":{"properties":{"status":{"const":"error"}}},"then":{"properties":{"result":{"type":"null"},"error":{"type":"object","properties":{"code":{"enum":["INVALID_INPUT","NETWORK_FORBIDDEN","NETWORK_MISMATCH","RPC_UNAVAILABLE","RPC_RATE_LIMIT","TIMEOUT","NOT_FOUND","UNSUPPORTED_ACCOUNT_TYPE","UNSUPPORTED_TX_VERSION","RESPONSE_LIMIT","UNSUPPORTED_PROGRAM","INTERNAL_ERROR","DEPLOYMENT_NOT_CONFIGURED","SELF_TEST_NOT_VERIFIED"]},"retryable":{"type":"boolean"},"message":{"type":"string"},"remediation":{"type":"string"}},"required":["code","retryable","message","remediation"],"additionalProperties":false}}},"else":{"properties":{"result":{"type":"object"},"error":{"type":"null"}}}}]}};
const SDK_VERSION = "0.2.0-alpha";
const RPC_METHODS = ["getGenesisHash","getAccountInfo","getTransaction","simulateTransaction","getLatestBlockhash"];
const DOMAIN_CODES = ["INVALID_INPUT","NETWORK_FORBIDDEN","NETWORK_MISMATCH","RPC_UNAVAILABLE","RPC_RATE_LIMIT","TIMEOUT","NOT_FOUND","UNSUPPORTED_ACCOUNT_TYPE","UNSUPPORTED_TX_VERSION","RESPONSE_LIMIT","UNSUPPORTED_PROGRAM","INTERNAL_ERROR","DEPLOYMENT_NOT_CONFIGURED","SELF_TEST_NOT_VERIFIED"];
// END GENERATED LITE OUTPUT CONTRACT
const HTTP_CODES = new Map([
  [400,new Set(['BODY_FORBIDDEN','INVALID_JSON','LENGTH_MISMATCH','QUERY_FORBIDDEN'])],
  [403,new Set(['DATA_CONSENT_REQUIRED','HOST_FORBIDDEN','ORIGIN_FORBIDDEN'])],
  [404,new Set(['NOT_FOUND'])],
  [405,new Set(['METHOD_FORBIDDEN','SUBSCRIPTIONS_DISABLED'])],
  [408,new Set(['BODY_TIMEOUT'])],
  [413,new Set(['BODY_LIMIT'])],
  [415,new Set(['CONTENT_ENCODING','CONTENT_TYPE'])],
  [429,new Set(['QUOTA_EXHAUSTED'])],
  [500,new Set(['INTERNAL_ERROR'])],
  [503,new Set(['CONFIG_UNAVAILABLE','QUOTA_UNAVAILABLE','RESPONSE_LIMIT','RPC_DISABLED','RPC_UNAVAILABLE'])],
]);
function closedObject(properties, required=Object.keys(properties)) {
  return {type:'object',properties,required,additionalProperties:false};
}
const LOCAL_CODES = ['INVALID_INPUT','TIMEOUT','TRANSPORT_UNAVAILABLE','REDIRECT_REFUSED','RESPONSE_LIMIT','UPSTREAM_HTTP_ERROR','UPSTREAM_INVALID_RESPONSE'];
function liteOutputSchema(name) {
  return {type:'object',anyOf:[
    LITE_ENVELOPES[name],
    closedObject({schema_version:{const:1},status:{const:'error'},error:closedObject({
      code:{enum:[...new Set([...HTTP_CODES.values()].flatMap(values=>[...values]))]},
    })}),
    closedObject({source:{const:CLIENT_NAME},status:{const:'error'},error:closedObject({
      code:{enum:LOCAL_CODES},http_status:{anyOf:[{const:0},{type:'integer',minimum:100,maximum:599}]},
    },['code'])}),
  ]};
}
const TOOLS = liteTools();
const TOOL_BY_NAME = new Map(TOOLS.map(t => [t.name,t]));
const exactKeys = (v,keys) => object(v) && Object.keys(v).length === keys.length && keys.every(k=>has(v,k));
const uint = n => Number.isSafeInteger(n) && n >= 0;
const unique = a => new Set(a).size === a.length;
function coreEnvelope(v,name) {
  if (!exactKeys(v,['schema_version','sdk_version','operation','status','network','result','evidence','warnings','usage','error'])
      || v.schema_version !== 1 || v.sdk_version !== SDK_VERSION
      || v.operation !== name || v.network !== NETWORK
      || !['ok','partial','error'].includes(v.status)) return false;
  const e=v.evidence, u=v.usage, w=v.warnings;
  if (!exactKeys(e,['rpc_methods','slots','commitment'])
      || !Array.isArray(e.rpc_methods) || e.rpc_methods.length > 8 || !e.rpc_methods.every(x=>RPC_METHODS.includes(x))
      || !Array.isArray(e.slots) || !e.slots.every(uint) || !unique(e.slots)
      || !['confirmed','finalized',null].includes(e.commitment)
      || !Array.isArray(w) || !w.every(x=>typeof x==='string') || !unique(w)
      || !exactKeys(u,['rpc_calls','elapsed_ms']) || !uint(u.rpc_calls) || u.rpc_calls > 8 || !uint(u.elapsed_ms)) return false;
  if (v.status === 'error') {
    const err=v.error;
    return v.result===null && exactKeys(err,['code','retryable','message','remediation'])
      && DOMAIN_CODES.includes(err.code) && typeof err.retryable==='boolean'
      && typeof err.message==='string' && typeof err.remediation==='string';
  }
  return object(v.result) && v.error === null;
}
function httpDenial(v,status) {
  return exactKeys(v,['schema_version','status','error']) && v.schema_version===1 && v.status==='error'
    && exactKeys(v.error,['code']) && HTTP_CODES.get(status)?.has(v.error.code)===true;
}

async function callTool(tool,args,request) {
  if (!validArgs(tool,args)) return toolError('INVALID_INPUT');
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let response;
  try {
    response = await request(`${GATEWAY}/v1/tools/${tool.name}`, {
      method:'POST', headers:{'content-type':'application/json','accept':'application/json','AISN-Client':CLIENT_NAME,'AISN-Client-Version':CLIENT_VERSION},
      body:JSON.stringify(args), redirect:'error', signal,
    });
  } catch {
    return toolError(signal.aborted ? 'TIMEOUT' : 'TRANSPORT_UNAVAILABLE');
  }
  if ((response.status >= 300 && response.status < 400) || response.redirected) {
    if (response.body) void response.body.cancel().catch(() => {});
    return toolError('REDIRECT_REFUSED');
  }
  let v;
  try { v = await readJson(response); }
  catch (error) {
    if (error instanceof ResponseFault && error.message === 'RESPONSE_LIMIT') return toolError('RESPONSE_LIMIT');
    if (!response.ok) return toolError('UPSTREAM_HTTP_ERROR',{http_status:response.status});
    if (signal.aborted) return toolError('TIMEOUT');
    return toolError('UPSTREAM_INVALID_RESPONSE');
  }
  if (response.status===200 && coreEnvelope(v,tool.name)) return toolResult(v);
  if (!response.ok && httpDenial(v,response.status)) return toolResult(v);
  // A parsed but non-conforming response is never passed through. Preserve HTTP
  // status for diagnostics without trusting unknown upstream fields or error codes.
  return toolError('UPSTREAM_INVALID_RESPONSE',response.status===200?{}:{http_status:response.status});
}

// Byte limit before decoding. Once a line is over limit, discard through its delimiter.
// Do not use readline: it would allocate a whole attacker-controlled line.
async function* frames(input) {
  const frame = Buffer.allocUnsafe(MAX_LINE_BYTES);
  let length = 0, oversized = false;
  for await (const chunk of input) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    for (let cursor = 0; cursor < bytes.length;) {
      const lf = bytes.indexOf(10,cursor);
      const stop = lf < 0 ? bytes.length : lf;
      if (!oversized) {
        const part = stop-cursor;
        if (part > MAX_LINE_BYTES-length) oversized = true;
        else { bytes.copy(frame,length,cursor,stop); length += part; }
      }
      if (lf < 0) break;
      // The buffer view is consumed before next iteration resumes.
      yield oversized ? null : frame.subarray(0,length);
      cursor = lf+1;
      length = 0;
      oversized = false;
    }
  }
  // An incomplete frame never dispatches a tool.
  if (length || oversized) yield null;
}
const JSONRPC = '2.0';
const rpcError = (id,code,message) => ({jsonrpc:JSONRPC,id,error:{code,message}});
const success = (id,result) => ({jsonrpc:JSONRPC,id,result});
const validId = id => typeof id === 'string' || Number.isSafeInteger(id);

export async function run({input=process.stdin,output=process.stdout,request=globalThis.fetch}={}) {
  let phase = 'waiting';
  async function send(response) {
    if (response === undefined) return;
    let line;
    try { line = JSON.stringify(response)+'\n'; }
    catch {
      line = JSON.stringify(rpcError(response.id ?? null,-32603,'Internal error'))+'\n';
    }
    await new Promise((resolve,reject) => output.write(line, err => err ? reject(err) : resolve()));
  }
  for await (const frame of frames(input)) {
    if (frame === null) { await send(rpcError(null,-32700,'Invalid or oversized frame')); continue; }
    let inputMessage;
    try { inputMessage = JSON.parse(utf8.decode(frame)); }
    catch { await send(rpcError(null,-32700,'Parse error')); continue; }
    if (!object(inputMessage) || inputMessage.jsonrpc !== JSONRPC || typeof inputMessage.method !== 'string'
       || (has(inputMessage,'id') && !validId(inputMessage.id))) {
      // Ignore well-formed responses; this server does not initiate any requests.
      if (object(inputMessage) && inputMessage.jsonrpc === JSONRPC && !has(inputMessage,'method')
          && validId(inputMessage.id) && (has(inputMessage,'result') !== has(inputMessage,'error'))) continue;
      await send(rpcError(null,-32600,'Invalid request'));
      continue;
    }
    const {id,method,params} = inputMessage;
    if (!has(inputMessage,'id')) {
      if (method === 'notifications/initialized' && phase === 'initializing'
          && (params === undefined || object(params))) phase = 'ready';
      continue;
    }
    if (params !== undefined && !object(params)) {
      await send(rpcError(id,-32602,'Invalid params'));
      continue;
    }
    if (method === 'ping') { await send(success(id,{})); continue; }
    if (method === 'initialize') {
      if (phase !== 'waiting') { await send(rpcError(id,-32600,'Already initialized')); continue; }
      if (!object(params) || typeof params.protocolVersion !== 'string' || !params.protocolVersion
          || !object(params.capabilities) || !object(params.clientInfo)
          || typeof params.clientInfo.name !== 'string' || typeof params.clientInfo.version !== 'string') {
        await send(rpcError(id,-32602,'Invalid initialize params'));
        continue;
      }
      const protocolVersion = VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : VERSIONS[0];
      phase = 'initializing';
      await send(success(id,{protocolVersion,capabilities:{tools:{}},serverInfo:{name:CLIENT_NAME,version:CLIENT_VERSION},instructions:INSTRUCTIONS}));
      continue;
    }
    if (phase !== 'ready') {
      await send(rpcError(id,-32002,'Server not initialized'));
      continue;
    }
    if (method === 'tools/list') {
      await send(params && has(params,'cursor') ? rpcError(id,-32602,'Unsupported cursor') : success(id,{tools:TOOLS}));
    } else if (method === 'tools/call') {
      if (!object(params) || typeof params.name !== 'string'
          || (has(params,'arguments') && !object(params.arguments))) {
        await send(rpcError(id,-32602,'Invalid tool call params'));
      } else if (!TOOL_BY_NAME.has(params.name)) {
        await send(rpcError(id,-32602,'Unknown tool'));
      } else {
        await send(success(id,await callTool(TOOL_BY_NAME.get(params.name),params.arguments,request)));
      }
    } else {
      await send(rpcError(id,-32601,'Method not found'));
    }
  }
}

const direct = process.argv[1] && (() => {
  try { return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; }
})();
if (direct) {
  process.stdout.on('error',() => { process.exitCode = 1; process.stdin.destroy(); });
  run().catch(() => {
    console.error('AISN Lite stdio stopped.');
    process.exitCode = 1;
    process.stdin.destroy();
  });
}
