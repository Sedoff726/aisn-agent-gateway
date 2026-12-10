import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {fileURLToPath} from 'node:url';
import {Readable} from 'node:stream';
import test from 'node:test';
import {parseArgs, runtimeCheck} from '../scripts/runtime-check.mjs';
import {
  HEALTH, LOADER, NETWORK, PROGRAM, RPC_METHODS, liveVariables, nodeProbe, observeTransport,
  outcome, rpcEvidence, sponsorWindow,
} from '../scripts/runtime-probe.mjs';
import {GENESIS} from '../packages/funding/core.mjs';

const NODE = '24.22.3';
const rpcUrl = 'https://rpc.fixture.test/v1?key=fixture-rpc-canary';
const proxyUrl = 'http://proxy.fixture.test:3128';
const activeProxy = {HTTPS_PROXY: proxyUrl, NODE_USE_ENV_PROXY: '1'};
const nodeEnv = {AISN_RPC_URL: rpcUrl};
const reply = (id, result) => ({jsonrpc: '2.0', id, result});
const genesis = reply(1, GENESIS);
const account = reply(2, {context: {slot: 10}, value: {owner: LOADER, executable: true}});
const scopedHealth = {service: 'AISN Sponsor', experiment: 'EXP-002', network: NETWORK};
const healthy = {...scopedHealth, status: 'online', funding: 'configured',
  journal_status: 'ready', rpc_probe: 'devnet_verified', control_wallet: 'fixture-private-canary'};
const canaryError = code => Object.assign(new Error('fixture-exception-canary'), {code});

function wire(values) {
  const calls = [];
  const requestImpl = (url, options, handleResponse) => {
    const req = new EventEmitter();
    req.end = payload => {
      const option = values[calls.length];
      calls.push({url: url.href, ...options, payload});
      queueMicrotask(() => {
        if (option instanceof Error || option === undefined) {
          req.emit('error', option ?? canaryError('ECONNREFUSED'));
          return;
        }
        const response = Readable.from(option.chunks ?? [Buffer.from(JSON.stringify(option.body))]);
        response.statusCode = option.status ?? 200;
        response.headers = option.headers ?? {};
        handleResponse(response);
      });
    };
    return req;
  };
  return {calls, requestImpl};
}

function completed(data, exit = 0, stderr = '') {
  return {state: 'completed', exit, stdout: JSON.stringify(data), stderr};
}

const envelope = (operation, properties = {}) => ({schema_version: 1, network: NETWORK, operation,
  status: 'ok', ...properties});
const toolNames = ['protocol_info', 'inspect', 'discover', 'simulate', 'build_self_test', 'verify_self_test', 'prepare_feedback'];
const pythonSuccess = envelope('probe', {client: 'aisn-python-read', error: null,
  evidence: {rpc_methods: RPC_METHODS, commitment: 'finalized'},
  result: {genesis_verified: true, program_executable: true, read_only: true, address: PROGRAM, owner: LOADER,
    executable: true, raw: 'fixture-python-canary'}});
const pythonError = (code, trace = []) => completed(envelope('probe', {client: 'aisn-python-read', status: 'error',
  result: null, error: {code, body: 'fixture-python-canary'}, evidence: {rpc_methods: trace, commitment: null}}), 1);
const nodeSuccess = completed({kind: 'node', ...outcome(), ...rpcEvidence(RPC_METHODS),
  program_executable: true, raw: 'fixture-node-canary'});
const sponsorSuccess = completed({kind: 'sponsor_health', ...outcome(), attempted: true,
  http_requests: 1, health: {status: 'online', funding: 'configured', journal_ready: true,
    service_reports_devnet: true, raw: 'fixture-sponsor-canary'}});

function fixture({python = completed(pythonSuccess), node = nodeSuccess, health = sponsorSuccess, offlineOverride} = {}) {
  const offline = [];
  const live = [];
  const child = (exe, args, options) => {
    const command = args.at(-1);
    if (args.includes('--live-read-only') || command === 'probe') {
      const kind = command === 'probe' ? 'python' : command;
      live.push({kind, exe, args, options});
      return {node, python, sponsor_health: health}[kind];
    }
    offline.push({exe, args, options});
    const override = offlineOverride?.(args);
    if (override) return override;
    if (args.includes('-I')) {
      if (command === 'environment') return completed(envelope('environment', {client: 'aisn-python-read',
        result: {python_version: '3.12.16', signing: false, submission: false, telemetry: 'off'},
        evidence: {rpc_methods: []}}));
      assert.equal(command, '0');
      return completed(envelope('inspect-account', {status: 'error', error: {code: 'INVALID_ADDRESS'},
        evidence: {rpc_methods: []}}), 1);
    }
    if (args[0] === '--test') return completed({});
    if (command === 'environment') return completed(envelope('environment',
      {result: {node_supported: true, gateway_built: true, telemetry: 'off'}}));
    if (command === 'protocol_info') return completed(envelope('protocol_info',
      {result: {self_test_available: true, signing: false, submission: false, telemetry: 'off'}, usage: {rpc_calls: 0}}));
    if (command === 'tools') return completed(toolNames.map(name=>({name,annotations:{readOnlyHint:true},
      inputSchema:{additionalProperties:false}})));
    assert.ok(['0', '--stdin'].includes(command), 'only fixed smoke commands can run');
    return completed(envelope('inspect',{status:'error',error:{code:command==='0'?'INVALID_INPUT':'NETWORK_FORBIDDEN'},
      usage:{rpc_calls:0}}),1);
  };
  return {child, offline, live};
}

const run = (options, f, env = {}, extra = {}) => runtimeCheck(options,
  {env, child: f.child, nodeVersion: NODE, resolve: () => true, ...extra});

test('default runtime check stays offline and projects redacted readiness', () => {
  const f = fixture();
  const env = {...nodeEnv, ...activeProxy, PATH: '/fixture/bin', NODE_EXTRA_CA_CERTS: '/fixture-private-canary',
    GITHUB_TOKEN: 'fixture-token-canary', PYTHONPATH: 'fixture-injection-canary'};
  const result = run({}, f, env);
  assert.equal(result.status, 'ok');
  assert.equal(Object.keys(result.checks).length, 8);
  assert.equal(f.offline.length, 8);
  assert.equal(f.live.length, 0);
  assert.ok(f.offline.every(({options}) => JSON.stringify(options.env) === JSON.stringify({PATH: '/fixture/bin'})));
  assert.ok(f.offline.every(({args})=>!args.some(arg=>/wallet|funding|sponsor|bootstrap|self-test/.test(arg))));
  assert.equal(result.live.node.state, 'not_requested');
  assert.equal(result.offline.network.state, 'not_tested');
  assert.equal(result.offline.network.node.ca_configured, true);
  assert.equal(result.offline.network.python.code, 'PROXY_OPT_IN_REQUIRED');
  assert.equal(result.offline.node.gateway_built, true);
  assert.equal(result.network_tested, false);
  assert.equal(result.live_writes, false);
  assert.equal(result.telemetry, 'off');
  assert.doesNotMatch(JSON.stringify(result), /fixture-|private-canary/);
});

test('offline missing optional checks and failed child JSON retain status rules', () => {
  const f = fixture({offlineOverride: args => args.includes('-I') ? {state:'unavailable',code:'EXECUTABLE_NOT_FOUND'} : null});
  const r = run({}, f, {}, {resolve:()=>{throw new Error('SDK unavailable');}});
  assert.equal(r.status, 'partial');
  assert.equal(r.checks.python_environment.state,'unavailable');
  assert.equal(r.checks.mcp_stdio.code,'MCP_SDK_NOT_INSTALLED');
  const bad = fixture({offlineOverride: args => args.at(-1)==='protocol_info'
    ? {state:'completed',exit:0,stdout:'fixture-canary-not-json',stderr:''}:null});
  const failed = run({}, bad);
  assert.equal(failed.status,'error');
  assert.equal(failed.checks.node_protocol.code,'INVALID_JSON');
  assert.doesNotMatch(JSON.stringify(failed), /fixture-canary/);
});

test('explicit route syntax rejects incomplete, duplicated and unknown options', () => {
  assert.deepEqual(parseArgs([]),{route:null,sponsorHealth:false});
  assert.deepEqual(parseArgs(['--live-read-only','--route','both','--sponsor-health']),{route:'both',sponsorHealth:true});
  for(const args of [['--route','node'],['--sponsor-health'],['--live-read-only'],['--live-read-only','--route'],
    ['--live-read-only','--route','browser'],['--live-read-only','--route','node','--route','python'],
    ['--live-read-only','--route','node','--live-read-only'],['--live-read-only','--route','node','--sponsor-health','--sponsor-health'],
    ['--live-read-only','--route','node','--endpoint','https://fixture.test']]){
    assert.equal(parseArgs(args),null);
  }
});

test('explicit Node, Python and both routes are independent and project only verified evidence', () => {
  for(const [route,wanted] of [['node',['node']],['python',['python']],['both',['node','python']]]){
    const f=fixture();
    const r=run({route},f,nodeEnv);
    assert.deepEqual(f.live.map(x=>x.kind),wanted);
    assert.equal(r.status,'ok');
    assert.equal(r.network_tested,true);
    for(const kind of wanted){
      assert.deepEqual(r.live[kind].rpc_methods,RPC_METHODS);
      assert.equal(r.live[kind].rpc_calls,2);
      assert.equal(r.live[kind].commitment,'finalized');
      assert.equal(r.live[kind].program_executable,true);
    }
    assert.doesNotMatch(JSON.stringify(r),/fixture-.*canary/);
  }
  const blockedNode=fixture();
  const r=run({route:'both'},blockedNode,{...activeProxy,AISN_PYTHON_USE_ENV_PROXY:'1'},{nodeVersion:'22.16.0'});
  assert.deepEqual(blockedNode.live.map(x=>x.kind),['python']);
  assert.equal(r.live.node.code,'PROXY_RUNTIME_UNSUPPORTED');
  assert.equal(r.live.python.state,'pass');
});

test('live children receive separate exact allowlists and Sponsor never inherits the RPC URL', () => {
  const f=fixture();
  const trust=fileURLToPath(import.meta.url);
  const env={PATH:'/fixture/bin',...activeProxy,...nodeEnv,https_proxy:proxyUrl,HTTP_PROXY:proxyUrl,
    NO_PROXY:'localhost',no_proxy:'localhost',NODE_EXTRA_CA_CERTS:'/fixture/node-ca',
    AISN_PYTHON_USE_ENV_PROXY:'1',SSL_CERT_FILE:trust,
    NODE_OPTIONS:'fixture-node-canary',PYTHONPATH:'fixture-python-canary',PYTHONHOME:'fixture-home-canary',
    GITHUB_TOKEN:'fixture-token-canary',CDP_API_KEY_SECRET:'fixture-cdp-canary',SSLKEYLOGFILE:'/fixture-keylog-canary',
    NODE_TLS_REJECT_UNAUTHORIZED:'0',ALL_PROXY:proxyUrl};
  const r=run({route:'both',sponsorHealth:true},f,env);
  assert.equal(r.status,'ok');
  assert.deepEqual(f.live.map(x=>x.kind),['node','python','sponsor_health']);
  const [node,python,sponsor]=f.live.map(x=>x.options.env);
  const proxies={HTTPS_PROXY:proxyUrl,https_proxy:proxyUrl,NO_PROXY:'localhost',no_proxy:'localhost'};
  assert.deepEqual(node,{PATH:'/fixture/bin',...proxies,AISN_RPC_URL:rpcUrl,NODE_EXTRA_CA_CERTS:'/fixture/node-ca',NODE_USE_ENV_PROXY:'1'});
  assert.deepEqual(python,{PATH:'/fixture/bin',...proxies,AISN_RPC_URL:rpcUrl,SSL_CERT_FILE:trust,AISN_PYTHON_USE_ENV_PROXY:'1'});
  assert.deepEqual(sponsor,{PATH:'/fixture/bin',...proxies,NODE_EXTRA_CA_CERTS:'/fixture/node-ca',NODE_USE_ENV_PROXY:'1'});
  assert.ok(f.live.every(x=>x.options.maxBuffer===16*1024&&x.options.timeout>0));
  assert.ok(f.live[1].args.includes('-I'));
  assert.doesNotMatch(JSON.stringify(r),/fixture-|node-ca/);
});

test('proxy and TLS configuration blockers prevent direct fallback and do not echo settings', () => {
  for(const [kind,env,version,expected] of [
    ['node',{HTTPS_PROXY:proxyUrl},NODE,'PROXY_OPT_IN_REQUIRED'],
    ['python',{HTTP_PROXY:proxyUrl},NODE,'PROXY_OPT_IN_REQUIRED'],
    ['node',{NODE_USE_ENV_PROXY:'1'},NODE,'PROXY_CONFIG_MISSING'],
    ['node',activeProxy,'22.16.0','PROXY_RUNTIME_UNSUPPORTED'],
    ['node',{...activeProxy,NODE_USE_ENV_PROXY:'fixture-invalid-canary'},NODE,'PROXY_CONFIG_INVALID'],
    ['node',{...activeProxy,https_proxy:'http://fixture-conflict.test'},NODE,'PROXY_CONFIG_INVALID'],
    ['node',{...activeProxy,HTTPS_PROXY:'http://user:fixture-canary@proxy.fixture.test'},NODE,'PROXY_UNSUPPORTED'],
    ['node',{...activeProxy,HTTPS_PROXY:'socks5://proxy.fixture.test'},NODE,'PROXY_UNSUPPORTED'],
    ['node',{...activeProxy,NO_PROXY:'fixture.test:443',...nodeEnv},NODE,'PROXY_BYPASS_CONFLICT'],
    ['node',{...activeProxy,NO_PROXY:'192.0.2.0/24',AISN_RPC_URL:'https://192.0.2.1'},NODE,'PROXY_BYPASS_CONFLICT'],
    ['node',{...activeProxy,NO_PROXY:'unverified*syntax'},NODE,'PROXY_CONFIG_INVALID'],
    ['python',{AISN_RPC_URL:'https://api.mainnet-beta.solana.com'},NODE,'NETWORK_FORBIDDEN'],
    ['python',{SSL_CERT_FILE:'/fixture-absent-ca-canary.pem'},NODE,'CA_UNAVAILABLE'],
  ]){
    const f=fixture();
    const r=run({route:kind},f,env,{nodeVersion:version});
    assert.equal(r.live[kind].code,expected);
    assert.equal(r.live[kind].attempted,false);
    assert.equal(r.network_tested,false);
    assert.equal(f.live.length,0);
    assert.doesNotMatch(JSON.stringify(r),/fixture-|absent-ca/);
  }
  const f=fixture();
  const r=run({},f,{...activeProxy,no_proxy:'localhost',NO_PROXY:'*'});
  assert.equal(r.status,'error');
  assert.equal(r.offline.network.node.alias_conflict,true);
  assert.equal(f.live.length,0);
  const settings=observeTransport('node',{...activeProxy,NO_PROXY:'localhost,::1,192.0.2.0/24,2001:db8::/32',
    ...nodeEnv},'22.21.0');
  assert.equal(settings.state,'ready');
  assert.equal(liveVariables('node',observeTransport('node',nodeEnv,NODE),nodeEnv).HTTPS_PROXY,undefined);
});

test('Python error envelopes preserve recognized codes without leaking body and reject false evidence', () => {
  for(const [code,trace,state] of [['PROXY_UNAVAILABLE',['getGenesisHash'],'unavailable'],
    ['TLS_VERIFICATION_FAILED',['getGenesisHash'],'fail'],['PROXY_BYPASS_CONFLICT',[],'fail']]){
    const f=fixture({python:pythonError(code,trace)});
    const r=run({route:'python'},f);
    assert.equal(r.live.python.code,code);
    assert.equal(r.live.python.state,state);
    assert.equal(r.network_tested,trace.length>0);
    assert.doesNotMatch(JSON.stringify(r),/fixture-python-canary/);
  }
  for(const bad of [
    completed({...pythonSuccess,network:'solana-mainnet'}),
    completed({...pythonSuccess,evidence:{rpc_methods:['getGenesisHash','getAccountInfo','getAccountInfo'],commitment:'finalized'}}),
    completed({...pythonSuccess,evidence:{...pythonSuccess.evidence,commitment:'confirmed'}}),
    completed({...pythonSuccess,result:{...pythonSuccess.result,program_executable:false}}),
    completed(pythonSuccess,1),
    pythonError('fixture-secret-canary'),
  ]){
    const r=run({route:'python'},fixture({python:bad}));
    assert.equal(r.live.python.code,'UNEXPECTED_RESPONSE');
    assert.equal(r.live.python.attempted,null);
    assert.equal(r.network_tested,false);
    assert.doesNotMatch(JSON.stringify(r),/fixture-.*canary/);
  }
});

test('deadline, output overflow and invalid child JSON preserve indeterminate attempts', () => {
  for(const [result,code] of [
    [{state:'fail',code:'TIMEOUT'},'CHILD_DEADLINE'],[{state:'fail',code:'OUTPUT_LIMIT'},'OUTPUT_LIMIT'],
    [{state:'completed',exit:0,stdout:'fixture-corrupt-canary',stderr:''},'INVALID_JSON'],
  ]){
    const r=run({route:'node'},fixture({node:result}));
    assert.equal(r.live.node.code,code);
    assert.equal(r.live.node.rpc_calls,null);
    assert.equal(r.live.node.attempted,null);
    assert.equal(r.network_tested,false);
    assert.doesNotMatch(JSON.stringify(r),/fixture-corrupt-canary/);
  }
});

test('Node wires exactly two HTTPS reads with checked TLS, fixed target and finalized data slice', async () => {
  const f=wire([{body:genesis},{body:account}]);
  const r=await nodeProbe('node',{env:nodeEnv,version:NODE,requestImpl:f.requestImpl});
  assert.equal(r.state,'pass');
  assert.deepEqual(r.rpc_methods,RPC_METHODS);
  assert.ok(f.calls.every(c=>c.method==='POST'&&c.url===rpcUrl&&c.rejectUnauthorized&&c.headers['accept-encoding']==='identity'));
  assert.deepEqual(f.calls.map(c=>JSON.parse(c.payload)),[
    {jsonrpc:'2.0',id:1,method:'getGenesisHash',params:[]},
    {jsonrpc:'2.0',id:2,method:'getAccountInfo',params:[PROGRAM,{commitment:'finalized',encoding:'base64',dataSlice:{offset:0,length:0}}]},
  ]);
  assert.doesNotMatch(JSON.stringify(r),/fixture-rpc-canary/);
});

test('wrong genesis stops at one RPC and bad account headers fail closed', async () => {
  for(const [responses,code,count] of [
    [[reply(1,'fixture-wrong-genesis')],'NETWORK_MISMATCH',1],
    [[genesis,reply(2,{context:{slot:1},value:null})],'NOT_FOUND',2],
    [[genesis,reply(2,{context:{slot:1},value:{owner:LOADER,executable:false}})],'PROGRAM_NOT_EXECUTABLE',2],
    [[genesis,reply(2,{context:{slot:1},value:{owner:'fixture-wrong-owner',executable:true}})],'PROGRAM_NOT_EXECUTABLE',2],
    [[genesis,reply(2,{context:{slot:'bad'},value:{}})],'MALFORMED_RESPONSE',2],
    [[{...genesis,error:{message:'fixture-error-canary'}}],'RPC_ERROR',1],
  ]){
    const f=wire(responses.map(body=>({body})));
    const r=await nodeProbe('node',{env:nodeEnv,version:NODE,requestImpl:f.requestImpl});
    assert.equal(r.code,code);
    assert.equal(r.rpc_calls,count);
    assert.equal(r.program_executable,false);
    assert.equal(f.calls.length,count);
    assert.doesNotMatch(JSON.stringify(r),/fixture-/);
  }
});

test('Node transport failures, redirects, rate limits and oversized bodies never retry', async () => {
  for(const [response,env,code] of [
    [{status:302,body:'fixture-redirect-canary',headers:{location:'https://other.fixture.test'}},nodeEnv,'HTTP_REDIRECT'],
    [{status:429,body:'fixture-rate-canary'},nodeEnv,'RPC_RATE_LIMIT'],
    [{status:403,body:'fixture-denied-canary'},nodeEnv,'NETWORK_ACCESS_DENIED'],
    [{chunks:[Buffer.alloc(64*1024),Buffer.from('x')]},nodeEnv,'RESPONSE_LIMIT'],
    [{chunks:[Buffer.from('fixture-not-json')]},nodeEnv,'MALFORMED_RESPONSE'],
    [canaryError('ETIMEDOUT'),nodeEnv,'NETWORK_TIMEOUT'],
    [canaryError('ECONNREFUSED'),nodeEnv,'RPC_UNAVAILABLE'],
    [canaryError('ECONNRESET'),{...nodeEnv,...activeProxy},'PROXY_UNAVAILABLE'],
    [canaryError('ERR_TLS_CERT_ALTNAME_INVALID'),{...nodeEnv,...activeProxy},'TLS_VERIFICATION_FAILED'],
  ]){
    const f=wire([response]);
    const r=await nodeProbe('node',{env,version:NODE,requestImpl:f.requestImpl});
    assert.equal(r.code,code);
    assert.equal(r.attempted,true);
    assert.equal(r.rpc_calls,1);
    assert.equal(f.calls.length,1);
    assert.doesNotMatch(JSON.stringify(r),/fixture-/);
  }
  const f=wire([]);
  const r=await nodeProbe('node',{env:{...nodeEnv,NODE_EXTRA_CA_CERTS:'/fixture-missing-ca'},version:NODE,
    extraCerts:()=>[],requestImpl:f.requestImpl});
  assert.equal(r.code,'CA_UNAVAILABLE');
  assert.equal(r.attempted,false);
  assert.equal(f.calls.length,0);
});

test('Sponsor GET is fixed, separate and bounded, with no admission conclusion', async () => {
  for(const [response,code] of [
    [{body:healthy},null],
    [{body:{...healthy,status:'disabled',funding:'disabled'}},'SPONSOR_DISABLED'],
    [{body:{...healthy,network:'solana-mainnet'}},'HEALTH_SCOPE_MISMATCH'],
    [{body:{...healthy,service:'fixture-wrong-service'}},'HEALTH_SCOPE_MISMATCH'],
    [{body:{...healthy,funding:'fixture-unknown-status'}},'HEALTH_SHAPE_UNSUPPORTED'],
    [{chunks:[Buffer.from('fixture-malformed-canary')]},'HEALTH_SHAPE_UNSUPPORTED'],
    [{chunks:[Buffer.alloc(16*1024+1)]},'RESPONSE_LIMIT'],
    [{status:307,headers:{location:rpcUrl},body:healthy},'HTTP_REDIRECT'],
    [canaryError('ETIMEDOUT'),'NETWORK_TIMEOUT'],
  ]){
    const f=wire([response]);
    const r=await nodeProbe('sponsor_health',{env:nodeEnv,version:NODE,requestImpl:f.requestImpl});
    assert.equal(r.code,code);
    assert.equal(r.http_requests,1);
    assert.equal(f.calls.length,1);
    assert.equal(f.calls[0].url,HEALTH);
    assert.equal(f.calls[0].method,'GET');
    assert.equal(f.calls[0].payload,undefined);
    assert.equal(f.calls[0].headers.authorization,undefined);
    assert.doesNotMatch(JSON.stringify(r),/fixture-|wallet|eligible|solvency/);
  }
  const read=()=>JSON.stringify({schema:'aisn-exp002-devnet-v1',genesis:GENESIS,stopAt:10});
  assert.equal(sponsorWindow(9999,read).admission_window,'before_stop');
  assert.equal(sponsorWindow(10000,read).admission_window,'expired');
  const permanent=()=>JSON.stringify({schema:'aisn-exp002-devnet-v1',genesis:GENESIS,stopAt:0});
  assert.equal(sponsorWindow(Date.UTC(2030,0,1),permanent).admission_window,'no_deadline');
  assert.equal(sponsorWindow(10000,()=>'{').admission_window,'unknown');
  assert.deepEqual(sponsorWindow(10000,()=>{throw canaryError('ENOENT');}),
    {manifest_present:false,admission_window:'unknown'});
  const f=fixture();
  const r=run({route:'python',sponsorHealth:true},f,{...activeProxy,AISN_PYTHON_USE_ENV_PROXY:'1'},
    {nodeVersion:'22.16.0',now:Date.UTC(2030,0,1)});
  assert.deepEqual(f.live.map(x=>x.kind),['python']);
  assert.equal(r.live.sponsor_health.code,'PROXY_RUNTIME_UNSUPPORTED');
  assert.equal(r.offline.sponsor.admission_window,'no_deadline');
});
