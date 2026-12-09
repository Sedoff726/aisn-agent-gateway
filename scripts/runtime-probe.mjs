import {readFileSync} from 'node:fs';
import {Agent, request} from 'node:https';
import {BlockList, isIP} from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import {pathToFileURL} from 'node:url';
import {GENESIS, RPC} from '../packages/funding/core.mjs';

export const NETWORK = 'solana-devnet';
export const PROGRAM = '9PBRJEZTS19UiU9XtgLfa4nmERPtBCHn98thUnxdBeQv';
export const LOADER = 'BPFLoaderUpgradeab1e11111111111111111111111';
export const RPC_METHODS = ['getGenesisHash', 'getAccountInfo'];
export const HEALTH = 'https://aisn-sponsor.infactosnews.workers.dev/health';
const DEPLOYMENT = new URL('../manifests/deployment.devnet.json', import.meta.url);
const PILOT = new URL('../manifests/funding.exp002.devnet.json', import.meta.url);
const HTTP_ALIASES = ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY'];
const HTTPS_ALIASES = HTTP_ALIASES.slice(1);
export const NODE_CA = ['NODE_EXTRA_CA_CERTS'];
export const PYTHON_CA = ['SSL_CERT_FILE', 'SSL_CERT_DIR'];
const NODE_PROXY_FLAG = 'NODE_USE_ENV_PROXY';
const PYTHON_PROXY_FLAG = 'AISN_PYTHON_USE_ENV_PROXY';
const NON_DEVNET = new Set(['api.testnet.solana.com', 'api.mainnet-beta.solana.com', 'api.mainnet.solana.com']);
const TLS_FAILURES = new Set([
  'CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID', 'CERT_REVOKED', 'DEPTH_ZERO_SELF_SIGNED_CERT',
  'ERR_TLS_CERT_ALTNAME_INVALID', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
]);
const ACTION_CODES = {
  review_runtime: ['EXECUTABLE_NOT_FOUND', 'PYTHON_ENVIRONMENT_NOT_READY', 'PYTHON_RUNTIME_UNSUPPORTED',
    'NODE_RUNTIME_UNSUPPORTED', 'PROXY_RUNTIME_UNSUPPORTED', 'PROCESS_ERROR', 'CA_RUNTIME_UNSUPPORTED'],
  review_proxy_configuration: ['PROXY_OPT_IN_REQUIRED', 'PROXY_CONFIG_MISSING', 'PROXY_CONFIG_INVALID',
    'PROXY_BYPASS_CONFLICT', 'PROXY_UNSUPPORTED'],
  review_authorized_network: ['NETWORK_TIMEOUT', 'CHILD_DEADLINE', 'NETWORK_ACCESS_DENIED', 'RPC_UNAVAILABLE',
    'PROXY_UNAVAILABLE', 'RPC_RATE_LIMIT', 'HEALTH_RATE_LIMIT', 'HEALTH_UNAVAILABLE'],
  review_tls_trust: ['CA_UNAVAILABLE', 'TLS_VERIFICATION_FAILED'],
  review_local_manifest: ['DEPLOYMENT_SCOPE_MISMATCH'],
  review_service_report: ['SPONSOR_DISABLED'],
};
const UNAVAILABLE = new Set([
  ...ACTION_CODES.review_runtime, ...ACTION_CODES.review_authorized_network, 'PROXY_OPT_IN_REQUIRED',
  'PROXY_CONFIG_MISSING', 'PROXY_UNSUPPORTED', 'CA_UNAVAILABLE', 'SPONSOR_DISABLED',
]);

class ProbeFault extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function need(value, code) {
  if (!value) throw new ProbeFault(code);
}

export function outcome(code = null) {
  if (code === null) return {state: 'pass', code, next_action: null};
  const action = Object.entries(ACTION_CODES).find(([, codes]) => codes.includes(code))?.[0];
  return {state: UNAVAILABLE.has(code) ? 'unavailable' : 'fail', code, next_action: action ?? 'review_diagnostic'};
}

const alias = (env, name) => env[name.toLowerCase()] ?? env[name];
const aliasConflict = (env, name) => env[name] !== undefined && env[name.toLowerCase()] !== undefined
  && env[name] !== env[name.toLowerCase()];
const bare = host => host.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
const ipFamily = host => isIP(host) === 6 ? 'ipv6' : 'ipv4';
const isDns = host => host.length <= 253
  && host.split('.').every(p => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(p));
const safeInteger = n => Number.isSafeInteger(n) && n >= 0;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function url(raw, code) {
  need(typeof raw === 'string' && !/[\u0000-\u0020\u007f\\#]/.test(raw), code);
  const authority = /^[a-z][a-z0-9+.-]*:\/\/([^/?]+)/i.exec(raw)?.[1];
  need(authority && !authority.endsWith(':'), code);
  try { return {parsed: new URL(raw), authority}; }
  catch { throw new ProbeFault(code); }
}

function rpcOrigin(raw) {
  const {parsed, authority} = url(raw || RPC, 'INVALID_RPC_URL');
  need(parsed.protocol === 'https:' && !parsed.port && !authority.includes('@'), 'INVALID_RPC_URL');
  need(!NON_DEVNET.has(bare(parsed.hostname)), 'NETWORK_FORBIDDEN');
  return parsed;
}

function httpProxy(raw) {
  const {parsed, authority} = url(raw, 'PROXY_CONFIG_INVALID');
  need(parsed.protocol === 'http:' && !authority.includes('@'), 'PROXY_UNSUPPORTED');
  need(/^http:\/\/[^/?]+\/?$/i.test(raw) && !authority.includes('%'), 'PROXY_CONFIG_INVALID');
  return parsed;
}

// Evaluate the operator's exclusions against the one intended destination before attaching a proxy agent.
function checkExclusions(host, exclusions) {
  const destination = bare(host);
  for (const token of (exclusions ?? '').split(',').map(value => value.trim()).filter(Boolean)) {
    need(token !== '*', 'PROXY_BYPASS_CONFLICT');
    const prefix = /^([^/]+)\/([0-9]{1,3})$/.exec(token);
    const [rangeStart, rangeEnd, ...remaining] = token.split('-');
    const range = remaining.length === 0 && isIP(rangeStart) && isIP(rangeEnd ?? '');
    if (prefix || range) {
      const start = prefix ? prefix[1] : rangeStart;
      const block = new BlockList();
      const family = ipFamily(start);
      try {
        need(isIP(start) && (!range || isIP(start) === isIP(rangeEnd)), 'PROXY_CONFIG_INVALID');
        if (range) block.addRange(start, rangeEnd, family);
        else block.addSubnet(start, Number(prefix[2]), family);
      } catch {
        throw new ProbeFault('PROXY_CONFIG_INVALID');
      }
      need(!isIP(destination) || !block.check(destination, ipFamily(destination)), 'PROXY_BYPASS_CONFLICT');
      continue;
    }
    const ip = isIP(token);
    const match = /^(?:\*?\.|)(\[[a-f0-9:.]+\]|[a-z0-9.-]+)(?::([0-9]{1,5}))?$/i.exec(token);
    need(ip || match, 'PROXY_CONFIG_INVALID');
    const entry = bare(ip ? token : match[1]);
    const port = !ip && match[2] !== undefined ? Number(match[2]) : 443;
    need((isIP(entry) || (isDns(entry) && !/^[0-9.]+$/.test(entry) && !match?.[1].startsWith('[')))
      && port > 0 && port <= 65535,
      'PROXY_CONFIG_INVALID');
    const literal = isIP(entry);
    const excluded = literal
      ? isIP(destination) && new URL('https://' + (literal === 6 ? '[' + entry + ']' : entry)).hostname === host
      : destination === entry || destination.endsWith('.' + entry);
    need(port !== 443 || !excluded, 'PROXY_BYPASS_CONFLICT');
  }
}

export function supportedNode(version) {
  const [major, minor] = version.split('.').map(Number);
  return (major === 22 && minor >= 16) || (major === 24 && minor >= 14);
}

function supportsNodeProxy(version) {
  const [major, minor] = version.split('.').map(Number);
  // The documented Agent proxyEnv option landed in 22.21 and 24.5.
  return (major === 22 && minor >= 21) || (major === 24 && minor >= 5);
}

export function observeTransport(kind, env, version) {
  const python = kind === 'python';
  const flag = env[python ? PYTHON_PROXY_FLAG : NODE_PROXY_FLAG];
  const optIn = flag === '1' ? 'enabled' : flag === '0' ? 'disabled' : flag === undefined ? 'unset' : 'invalid';
  const proxy = alias(env, 'HTTPS_PROXY');
  const proxyPresent = ['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY'].some(name => env[name] || env[name.toLowerCase()]);
  const aliases = python ? HTTPS_ALIASES : HTTP_ALIASES;
  const summary = {
    transport: optIn === 'invalid' ? 'unknown' : optIn === 'enabled' ? 'proxy' : 'direct',
    proxy_opt_in: optIn,
    proxy_present: proxyPresent,
    https_proxy_present: Boolean(proxy),
    no_proxy_present: Boolean(alias(env, 'NO_PROXY')),
    alias_conflict: aliases.some(name => aliasConflict(env, name)),
    ca_configured: (python ? PYTHON_CA : NODE_CA).some(name => Boolean(env[name])),
  };
  try {
    need(optIn !== 'invalid' && !summary.alias_conflict, 'PROXY_CONFIG_INVALID');
    need(!proxyPresent || optIn === 'enabled', 'PROXY_OPT_IN_REQUIRED');
    const target = kind === 'sponsor_health' ? new URL(HEALTH) : rpcOrigin(env.AISN_RPC_URL);
    if (optIn === 'enabled') {
      need(proxy, 'PROXY_CONFIG_MISSING');
      // The standalone Python client remains the authority for its own proxy URL and exclusion parser.
      if (!python) {
        need(supportsNodeProxy(version), 'PROXY_RUNTIME_UNSUPPORTED');
        httpProxy(proxy);
        checkExclusions(target.hostname, alias(env, 'NO_PROXY'));
      }
    }
    if (!python) need(supportedNode(version), 'NODE_RUNTIME_UNSUPPORTED');
    return {...summary, state: 'ready', code: null};
  } catch (error) {
    const code = error instanceof ProbeFault ? error.code : 'PROXY_CONFIG_INVALID';
    return {...summary, state: outcome(code).state, code};
  }
}

export function liveVariables(kind, settings, env) {
  const python = kind === 'python';
  const names = [...(python ? PYTHON_CA : NODE_CA), python ? PYTHON_PROXY_FLAG : NODE_PROXY_FLAG];
  if (kind !== 'sponsor_health') names.push('AISN_RPC_URL');
  if (settings.transport === 'proxy') names.push(...HTTPS_ALIASES.flatMap(name => [name, name.toLowerCase()]));
  return Object.fromEntries(names.filter(name => env[name] !== undefined).map(name => [name, env[name]]));
}

export function sponsorWindow(now = Date.now(), read = readFileSync) {
  let present = true;
  try {
    const spec = JSON.parse(read(PILOT, 'utf8'));
    if (spec?.schema === 'aisn-exp002-devnet-v1' && spec.genesis === GENESIS && safeInteger(spec.stopAt)
        && safeInteger(spec.stopAt * 1000) && safeInteger(now)) {
      return {manifest_present: true, admission_window: spec.stopAt === 0 ? 'no_deadline' : now < spec.stopAt * 1000 ? 'before_stop' : 'expired'};
    }
  } catch (error) {
    present = error?.code !== 'ENOENT';
  }
  return {manifest_present: present, admission_window: 'unknown'};
}

export function rpcEvidence(methods) {
  return {
    attempted: methods === null ? null : methods.length > 0,
    rpc_methods: methods ?? [],
    rpc_calls: methods === null ? null : methods.length,
    genesis_verified: methods?.length === 2,
    commitment: methods?.length === 2 ? 'finalized' : null,
  };
}

function healthReport(value) {
  need(object(value) && ['service', 'experiment', 'network'].every(key => typeof value[key] === 'string'),
    'HEALTH_SHAPE_UNSUPPORTED');
  need(value.service === 'AISN Sponsor' && value.experiment === 'EXP-002' && value.network === NETWORK,
    'HEALTH_SCOPE_MISMATCH');
  need(['online', 'disabled'].includes(value.status) && ['configured', 'disabled'].includes(value.funding),
    'HEALTH_SHAPE_UNSUPPORTED');
  return {status: value.status, funding: value.funding,
    journal_ready: value.journal_status === 'ready' ? true : null,
    service_reports_devnet: value.rpc_probe === 'devnet_verified' ? true : null};
}

function httpFailure(status, health) {
  if (status >= 300 && status < 400) return 'HTTP_REDIRECT';
  if (status === 401 || status === 403) return 'NETWORK_ACCESS_DENIED';
  if (status === 429) return health ? 'HEALTH_RATE_LIMIT' : 'RPC_RATE_LIMIT';
  return health ? 'HEALTH_HTTP_ERROR' : 'RPC_HTTP_ERROR';
}

async function requestJson(target, {method, payload, proxy, requestImpl, timeout, limit, health}) {
  // NO_PROXY was applied before this agent was created. Its only destination uses the approved HTTPS binding.
  const agent = new Agent(proxy ? {proxyEnv: {HTTPS_PROXY: proxy}} : {});
  const signal = AbortSignal.timeout(timeout);
  try {
    const response = await new Promise((resolve, reject) => {
      const headers = {'accept-encoding': 'identity'};
      if (payload !== undefined) headers['content-type'] = 'application/json';
      const req = requestImpl(target, {method, signal, agent, rejectUnauthorized: true, headers}, resolve);
      req.once('error', reject);
      req.end(payload);
    });
    need(response.statusCode === 200, httpFailure(response.statusCode, health));
    need((response.headers['content-encoding'] ?? 'identity').toLowerCase() === 'identity', 'MALFORMED_RESPONSE');
    const chunks = [];
    let size = 0;
    for await (const chunk of response) {
      size += chunk.length;
      need(size <= limit, 'RESPONSE_LIMIT');
      chunks.push(chunk);
    }
    try { return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(chunks))); }
    catch { throw new ProbeFault(health ? 'HEALTH_SHAPE_UNSUPPORTED' : 'MALFORMED_RESPONSE'); }
  } catch (error) {
    if (error instanceof ProbeFault) throw error;
    if (signal.aborted || error?.code === 'ETIMEDOUT') throw new ProbeFault('NETWORK_TIMEOUT');
    if (TLS_FAILURES.has(error?.code)) throw new ProbeFault('TLS_VERIFICATION_FAILED');
    throw new ProbeFault(proxy ? 'PROXY_UNAVAILABLE' : health ? 'HEALTH_UNAVAILABLE' : 'RPC_UNAVAILABLE');
  } finally {
    agent.destroy();
  }
}

export async function nodeProbe(kind, {
  env = process.env, version = process.versions.node, requestImpl = request, timeout = 8000,
  readJson = (target, options) => requestJson(target, {...options, requestImpl, timeout}),
  extraCerts = () => tls.getCACertificates?.('extra'),
} = {}) {
  const health = kind === 'sponsor_health';
  const methods = [];
  let healthAttempts = 0;
  let code = null;
  let report = null;
  const start = Date.now();
  try {
    need(kind === 'node' || health, 'INVALID_INPUT');
    const settings = observeTransport(kind, env, version);
    need(settings.state === 'ready', settings.code);
    if (settings.ca_configured) {
      const certs = extraCerts();
      need(Array.isArray(certs), 'CA_RUNTIME_UNSUPPORTED');
      need(certs.length > 0, 'CA_UNAVAILABLE');
    }
    const proxy = settings.transport === 'proxy' ? httpProxy(alias(env, 'HTTPS_PROXY')).href : undefined;
    if (health) {
      healthAttempts++;
      report = healthReport(await readJson(new URL(HEALTH), {method: 'GET', proxy, limit: 16 * 1024, health: true}));
      if (report.status === 'disabled' || report.funding === 'disabled') code = 'SPONSOR_DISABLED';
    } else {
      const endpoint = rpcOrigin(env.AISN_RPC_URL);
      let deployment;
      try { deployment = JSON.parse(readFileSync(DEPLOYMENT, 'utf8')); }
      catch { throw new ProbeFault('DEPLOYMENT_SCOPE_MISMATCH'); }
      need(deployment?.schema_version === 1 && deployment.network === NETWORK && deployment.status === 'deployed'
        && deployment.program_id === PROGRAM, 'DEPLOYMENT_SCOPE_MISMATCH');
      const rpc = async (method, params) => {
        need(method === RPC_METHODS[methods.length], 'RPC_BUDGET');
        methods.push(method);
        const id = methods.length;
        const payload = JSON.stringify({jsonrpc: '2.0', id, method, params});
        const reply = await readJson(endpoint, {method: 'POST', payload, proxy, limit: 64 * 1024, health: false});
        need(object(reply) && reply.jsonrpc === '2.0' && reply.id === id, 'MALFORMED_RESPONSE');
        need(!Object.hasOwn(reply, 'error'), 'RPC_ERROR');
        need(Object.hasOwn(reply, 'result'), 'MALFORMED_RESPONSE');
        return reply.result;
      };
      const genesis = await rpc('getGenesisHash', []);
      need(typeof genesis === 'string', 'MALFORMED_RESPONSE');
      need(genesis === GENESIS, 'NETWORK_MISMATCH');
      const res = await rpc('getAccountInfo', [PROGRAM, {
        commitment: 'finalized', encoding: 'base64', dataSlice: {offset: 0, length: 0},
      }]);
      need(object(res) && safeInteger(res.context?.slot) && Object.hasOwn(res, 'value'), 'MALFORMED_RESPONSE');
      need(res.value !== null, 'NOT_FOUND');
      need(object(res.value) && typeof res.value.executable === 'boolean' && typeof res.value.owner === 'string',
        'MALFORMED_RESPONSE');
      need(res.value.executable && res.value.owner === LOADER, 'PROGRAM_NOT_EXECUTABLE');
    }
  } catch (error) {
    code = error instanceof ProbeFault ? error.code : 'PROCESS_ERROR';
  }
  const evidence = health
    ? {attempted: healthAttempts === 1, http_requests: healthAttempts, health: report}
    : {...rpcEvidence(methods), program_executable: code === null};
  return {kind, ...outcome(code), ...evidence, elapsed_ms: Math.max(0, Date.now() - start)};
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [flag, kind] = process.argv.slice(2);
  const r = flag === '--live-read-only' && process.argv.length === 4 ? await nodeProbe(kind) : outcome('INVALID_INPUT');
  console.log(JSON.stringify(r));
  process.exitCode = r.state === 'pass' ? 0 : r.state === 'unavailable' ? 2 : 1;
}
