// M09.1: host-side protocol staging only. No global fetch, production entrypoint,
// authority grant, evidence signer, or fallback to the legacy Gateway.
import { createHash, randomUUID } from 'node:crypto';
import { decode58, encode58, GENESIS } from '#aisn/sdk';
import { parseProfileValue } from '#aisn/ams';
import { checkObjectBudget } from '#aisn/ams-object-boundary';

export const POLICY = Object.freeze({
  profile: 'pilot-devnet-system-account/0.1', module_id: 'solana.account.inspect',
  network: 'solana-devnet', commitment: 'confirmed',
  endpoint: 'https://api.devnet.solana.com', staging_endpoint: 'https://m09-staging.invalid/rpc',
  max_calls: 2, max_retries: 0, timeout_ms: 10_000, max_request_bytes: 512, max_response_bytes: 8192,
  live_execution: 'DISABLED_PENDING_QUALIFICATION',
});
const SYSTEM = '11111111111111111111111111111111';
const U64 = 18446744073709551615n;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const exact = (x, keys) => x !== null && typeof x === 'object' && !Array.isArray(x) &&
  Object.keys(x).length === keys.length && keys.every(k => Object.hasOwn(x, k));
class Rejected extends Error { constructor(code) { super(code); this.code = code; } }
const need = (condition, code = 'MALFORMED_RESPONSE') => { if (!condition) throw new Rejected(code); };
const failure = (code, dispatches = 0) => ({ status: 'DENIED', code, dispatches, authority: 'UNVERIFIED', live_execution: 'NOT_RUN' });

// Deliberately narrow RPC JSON grammar: bounded depth/nodes, unique decoded keys,
// exact integer tokens (no exponent, rounding, fraction or negative-zero).
// Solana u64 values, including rentEpoch, can exceed JS safe integer range.
export function parseRpc(bytes) {
  need(Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=POLICY.max_response_bytes, 'SIZE_LIMIT');
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  let position = 0, nodes = 0;
  const token = /[\x20\t\r\n]*("(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"|-?(?:0|[1-9][0-9]*)|true|false|null|[{}\[\]:,])/y;
  function next() {
    token.lastIndex = position;
    const m = token.exec(text);
    need(m); position = token.lastIndex; return m[1];
  }
  function value(t, depth) {
    need(++nodes <= 128 && depth <= 8, 'SIZE_LIMIT');
    if (t === '{') {
      need(depth<8,'SIZE_LIMIT');
      const object = Object.create(null);
      let key = next();
      if (key === '}') return object;
      for (;;) {
        need(key.startsWith('"')); key = JSON.parse(key); need(key.isWellFormed());
        need(!Object.hasOwn(object, key) && !['__proto__', 'constructor', 'prototype'].includes(key));
        need(next() === ':'); object[key] = value(next(), depth + 1);
        const sep = next(); if (sep === '}') return object; need(sep === ','); key = next();
      }
    }
    if (t === '[') {
      need(depth<8,'SIZE_LIMIT');
      const array = []; let item = next(); if (item === ']') return array;
      for (;;) { array.push(value(item, depth + 1)); const sep = next(); if (sep === ']') return array; need(sep === ','); item = next(); }
    }
    if (t.startsWith('"')) { const decoded=JSON.parse(t); need(decoded.isWellFormed()); return decoded; }
    if (t === 'true') return true; if (t === 'false') return false; if (t === 'null') return null;
    need(/^-?(?:0|[1-9][0-9]{0,19})$/.test(t) && t !== '-0'); return BigInt(t);
  }
  const parsed = value(next(), 0);
  need(/^[\x20\t\r\n]*$/.test(text.slice(position)));
  return parsed;
}
function inputValue(input) {
  need(!checkObjectBudget(input), 'INVALID_INPUT');
  const parsed = parseProfileValue(POLICY.profile, 'input', input);
  need(parsed.status === 'VALID', 'INVALID_INPUT');
  const raw = decode58(parsed.value.address);
  need(raw.length === 32 && encode58(raw) === parsed.value.address, 'INVALID_INPUT');
  return parsed.value;
}
function resultOf(bytes, id) {
  const response = parseRpc(bytes);
  need(response?.jsonrpc === '2.0' && response.id === BigInt(id), 'UNCORRELATED_RESPONSE');
  if (exact(response, ['jsonrpc', 'id', 'error'])) throw new Rejected('RPC_ERROR');
  need(exact(response, ['jsonrpc', 'id', 'result']));
  return response.result;
}
const uint = (x, max = U64) => typeof x === 'bigint' && x >= 0n && x <= max;
function accountResult(result, input) {
  need(exact(result, ['context', 'value']));
  const c = result.context;
  need((exact(c, ['slot']) || (exact(c, ['slot', 'apiVersion']) && typeof c.apiVersion === 'string' && c.apiVersion.length <= 64)) &&
    uint(c.slot, BigInt(Number.MAX_SAFE_INTEGER)));
  const a = result.value;
  need(a !== null, 'NOT_FOUND');
  need(exact(a, ['owner', 'executable', 'lamports', 'space', 'data', 'rentEpoch']));
  need(a.owner === SYSTEM && a.executable === false && a.space === 0n, 'UNSUPPORTED_ACCOUNT');
  need(uint(a.lamports) && uint(a.rentEpoch) && Array.isArray(a.data) && a.data.length === 2 && a.data[0] === '' && a.data[1] === 'base64');
  const parsed = parseProfileValue(POLICY.profile, 'output', { ...input, context_slot: Number(c.slot),
    lamports: String(a.lamports), owner: SYSTEM, executable: false, account_type: 'system_account' });
  need(parsed.status === 'VALID', 'RESULT_MISMATCH'); return parsed.value;
}

// This is the entire live admission surface for this candidate. No caller-supplied
// flag, capability, mock port or evidence object can enable production execution.
export function admitLiveRead() { return failure('LIVE_QUALIFICATION_REQUIRED'); }

// Trusted host/test seam, NOT an agent-facing API. In-memory one-use approval;
// durable replay prevention, independent capture and protected admission are M09 follow-ups.
// A transport can only receive the staging URL; actual public RPC is never selected here.
export function prepareStagedSystemRead({ approvedInput, exchange, timeoutMs = POLICY.timeout_ms } = {}) {
  let approved;
  try { approved = inputValue(approvedInput); } catch { return { run: async () => failure('INVALID_APPROVAL') }; }
  if (typeof exchange !== 'function' || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > POLICY.timeout_ms)
    return { run: async () => failure('INVALID_APPROVAL') };
  const approvalBytes = Buffer.from(JSON.stringify(approved));
  const approvalDigest = digest(approvalBytes), runId = randomUUID();
  let used = false;
  return Object.freeze({ async run(input) {
    if (used) return failure('APPROVAL_CONSUMED');
    used = true; // consume before await, including denied attempts
    let selected;
    try { selected = inputValue(input); } catch { return failure('INVALID_INPUT'); }
    if (selected.address !== approved.address || selected.network !== approved.network || selected.commitment !== approved.commitment)
      return failure('INPUT_MISMATCH');
    let dispatches = 0;
    const exchanges = [];
    const controller = new AbortController();
    const deadline = performance.now() + timeoutMs;
    const timedOut = () => controller.signal.aborted || performance.now() >= deadline;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let rejectTimeout;
    const expired = new Promise((_, reject) => { rejectTimeout = () => reject(new Rejected('RPC_TIMEOUT')); controller.signal.addEventListener('abort', rejectTimeout, { once: true }); });
    // The rejection is always observed, even if a synchronous validation failure precedes a race.
    expired.catch(() => {});
    const bounded = async promise => { const result = await Promise.race([promise, expired]); need(!timedOut(), 'RPC_TIMEOUT'); return result; };
    async function rpc(method, params) {
      need(!timedOut(), 'RPC_TIMEOUT'); need(dispatches < POLICY.max_calls, 'BUDGET_EXCEEDED');
      const id = dispatches + 1;
      const body = JSON.stringify({ jsonrpc: '2.0', id, method, params });
      const requestBytes = Buffer.from(body); need(requestBytes.length <= POLICY.max_request_bytes, 'SIZE_LIMIT');
      dispatches++;
      const response = await bounded(exchange(POLICY.staging_endpoint, { method: 'POST', redirect: 'error',
        credentials: 'omit', headers: { 'content-type': 'application/json' }, body, signal: controller.signal }));
      need(response instanceof Response, 'TRANSPORT_ERROR');
      if (response.status !== 200 || response.redirected || !response.body ||
          (response.url && response.url !== POLICY.staging_endpoint)) {
        void response.body?.cancel().catch(() => {});
        throw new Rejected(response.status === 429 ? 'RPC_RATE_LIMITED' : 'HTTP_REJECTED');
      }
      const contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
      const declared = response.headers.get('content-length');
      if (contentType !== 'application/json' || (declared !== null && (!/^\d{1,5}$/.test(declared) || Number(declared) > POLICY.max_response_bytes))) {
        void response.body.cancel().catch(() => {}); throw new Rejected('RESPONSE_POLICY');
      }
      const reader = response.body.getReader(), chunks = []; let size = 0;
      try {
        for (;;) {
          const { done, value } = await bounded(reader.read()); if (done) break;
          size += value.byteLength; need(size <= POLICY.max_response_bytes, 'SIZE_LIMIT');
          chunks.push(Buffer.from(value));
        }
      } catch (error) { void reader.cancel().catch(() => {}); throw error; }
      finally { reader.releaseLock(); }
      const bytes = Buffer.concat(chunks, size);
      need(declared === null || Number(declared) === size, 'RESPONSE_POLICY');
      const result = resultOf(bytes, id);
      exchanges.push({ id, method, http_status: 200, request_sha256: digest(requestBytes), response_sha256: digest(bytes), response_bytes: size });
      return result;
    }
    try {
      need(await rpc('getGenesisHash', []) === GENESIS, 'NETWORK_MISMATCH');
      const record = await rpc('getAccountInfo', [approved.address, { encoding: 'base64', commitment: 'confirmed', dataSlice: { offset: 0, length: 0 } }]);
      const value = accountResult(record, approved); need(!timedOut(), 'RPC_TIMEOUT');
      return { status: 'UNVERIFIED_RESULT', authority: 'UNVERIFIED', live_execution: 'NOT_RUN', dispatches,
        value, staging_trace: { run_id: runId, input_sha256: approvalDigest, exchanges } };
    } catch (e) {
      return failure(timedOut() ? 'RPC_TIMEOUT' : e instanceof Rejected ? e.code : 'TRANSPORT_ERROR', dispatches);
    } finally { clearTimeout(timer); controller.signal.removeEventListener('abort', rejectTimeout); controller.abort(); }
  } });
}
