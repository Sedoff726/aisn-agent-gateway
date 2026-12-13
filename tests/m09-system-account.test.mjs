import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { GENESIS } from '#aisn/sdk';
import { admitLiveRead, prepareStagedSystemRead, POLICY } from '../packages/live-read/system-account.mjs';
const address = '11111111111111111111111111111112';
const input = { address, network: 'solana-devnet', commitment: 'confirmed' };
const envelope = (id, result) => ({ jsonrpc: '2.0', id, result });
const account = { owner: '11111111111111111111111111111111', executable: false, lamports: 42, data: ['', 'base64'], space: 0, rentEpoch: 0 };
const record = (a = account) => ({ context: { slot: 765, apiVersion: '2.3.0' }, value: a });
const raw = x => typeof x === 'string' ? x : JSON.stringify(x);
const reply = (x, options = {}) => new Response(raw(x), { headers: { 'content-type': 'application/json' }, ...options });
const hash = x => createHash('sha256').update(x).digest('hex');
function harness(second = reply(envelope(2, record())), first = reply(envelope(1, GENESIS)), overrides = {}) {
  const requests = [];
  const runner = prepareStagedSystemRead({ approvedInput: input, exchange: async (url, init) => {
    requests.push({ url, ...init }); return requests.length === 1 ? first : second;
  }, ...overrides });
  return { runner, requests };
}
function denial(result, code, count) {
  assert.deepEqual(result, { status: 'DENIED', code, dispatches: count, authority: 'UNVERIFIED', live_execution: 'NOT_RUN' });
}

test('live gate ignores every caller grant; no network dispatch or mutable policy', () => {
  denial(admitLiveRead({ qualified: true, authority: 'VERIFIED', live_execution: 'ENABLED', exchange: () => assert.fail() }), 'LIVE_QUALIFICATION_REQUIRED', 0);
  assert.throws(() => { POLICY.endpoint = 'https://other.invalid'; });
});
test('exact staged request and response commitments, system account and no global fetch', async () => {
  const a = raw(envelope(1, GENESIS)), b = raw(envelope(2, record()));
  const { runner, requests } = harness(reply(b), reply(a));
  const result = await runner.run(input);
  assert.equal(result.status, 'UNVERIFIED_RESULT'); assert.equal(result.authority, 'UNVERIFIED'); assert.equal(result.live_execution, 'NOT_RUN');
  assert.equal(result.dispatches, 2);
  assert.deepEqual(result.value, { ...input, context_slot: 765, lamports: '42', owner: account.owner, executable: false, account_type: 'system_account' });
  assert.equal(result.staging_trace.input_sha256, hash(JSON.stringify(result.value && { address, network: input.network, commitment: input.commitment })));
  const expected = [JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getGenesisHash', params: [] }),
    JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'getAccountInfo', params: [address, { encoding: 'base64', commitment: 'confirmed', dataSlice: { offset: 0, length: 0 } }] })];
  requests.forEach((request, i) => {
    assert.equal(request.url, POLICY.staging_endpoint); assert.equal(request.method, 'POST'); assert.equal(request.redirect, 'error');
    assert.equal(request.credentials, 'omit'); assert.deepEqual(request.headers, { 'content-type': 'application/json' }); assert.equal(request.body, expected[i]);
    assert.deepEqual(result.staging_trace.exchanges[i], { id: i + 1, method: JSON.parse(expected[i]).method, http_status: 200,
      request_sha256: hash(expected[i]), response_sha256: hash([a, b][i]), response_bytes: Buffer.byteLength([a, b][i]) });
  });
  denial(await runner.run(input), 'APPROVAL_CONSUMED', 0);
});
test('lossless u64 amounts and rentEpoch', async () => {
  const text = raw(envelope(2, record())).replace('"lamports":42', '"lamports":18446744073709551615').replace('"rentEpoch":0', '"rentEpoch":18446744073709551615');
  const { runner } = harness(reply(' \n' + text + '\t'));
  assert.equal((await runner.run(input)).value.lamports, '18446744073709551615');
});
for (const [label, invalid] of Object.entries({ endpoint: { ...input, endpoint: 'https://evil.invalid' }, mainnet: { ...input, network: 'mainnet' },
  malformed: { ...input, address: '1'.repeat(44) }, commitment: { ...input, commitment: 'finalized' }, getter: { ...input, get address() { throw Error('getter called'); } } })) {
  test(`invalid input ${label} denied before exchange`, async () => {
    const { runner, requests } = harness(); denial(await runner.run(invalid), 'INVALID_INPUT', 0); assert.equal(requests.length, 0);
    denial(await runner.run(input), 'APPROVAL_CONSUMED', 0);
  });
}
test('approval is exact, cloned and consumed even on mismatch', async () => {
  const approved = { ...input }; const { runner, requests } = harness(undefined, undefined, { approvedInput: approved });
  approved.address = '11111111111111111111111111111113';
  denial(await runner.run(approved), 'INPUT_MISMATCH', 0); assert.equal(requests.length, 0);
  denial(await runner.run(input), 'APPROVAL_CONSUMED', 0);
});
test('invalid approval and timeout policy', async () => {
  for (const overrides of [{ approvedInput: { ...input, network: 'other' } }, { timeoutMs: 10001 }, { timeoutMs: 0 }, { exchange: null }]) {
    const { runner, requests } = harness(undefined, undefined, overrides); denial(await runner.run(input), 'INVALID_APPROVAL', 0); assert.equal(requests.length, 0);
  }
});
test('parallel duplicate run cannot dispatch', async () => {
  const { runner, requests } = harness(); const first = runner.run(input);
  denial(await runner.run(input), 'APPROVAL_CONSUMED', 0); assert.equal((await first).status, 'UNVERIFIED_RESULT'); assert.equal(requests.length, 2);
});
for (const [name, first, code] of [
  ['wrong genesis', () => reply(envelope(1, 'mainnet')), 'NETWORK_MISMATCH'],
  ['wrong id', () => reply(envelope(2, GENESIS)), 'UNCORRELATED_RESPONSE'],
  ['wrong protocol', () => reply({ ...envelope(1, GENESIS), jsonrpc: '1.0' }), 'UNCORRELATED_RESPONSE'],
  ['duplicate key', () => reply(`{"jsonrpc":"2.0","id":1,"\\u0069d":1,"result":"${GENESIS}"}`), 'MALFORMED_RESPONSE'],
  ['RPC error', () => reply({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'untrusted' } }), 'RPC_ERROR'],
  ['mixed result/error', () => reply({ ...envelope(1, GENESIS), error: {} }), 'MALFORMED_RESPONSE'],
  ['429 no retry', () => reply({}, { status: 429 }), 'RPC_RATE_LIMITED'],
  ['503 no retry', () => reply({}, { status: 503 }), 'HTTP_REJECTED'],
  ['redirect', () => reply({}, { status: 302, headers: { location: 'https://evil.invalid' } }), 'HTTP_REJECTED'],
  ['non JSON content', () => reply({}, { headers: { 'content-type': 'text/html' } }), 'RESPONSE_POLICY'],
  ['huge content length', () => reply({}, { headers: { 'content-type': 'application/json', 'content-length': '8193' } }), 'RESPONSE_POLICY'],
  ['stream overflow', () => reply('x'.repeat(8193)), 'SIZE_LIMIT'],
  ['content length mismatch', () => reply(envelope(1, GENESIS), { headers: { 'content-type': 'application/json', 'content-length': '1' } }), 'RESPONSE_POLICY'],
  ['nesting budget', () => reply('['.repeat(10) + '0' + ']'.repeat(10)), 'SIZE_LIMIT'],
  ['node budget', () => reply(Array(130).fill(1)), 'SIZE_LIMIT'],
  ['prototype key', () => reply('{"__proto__":{}}'), 'MALFORMED_RESPONSE'],
]) test(`genesis: ${name}`, async () => {
  const { runner, requests } = harness(undefined, first()); denial(await runner.run(input), code, 1); assert.equal(requests.length, 1);
});
for (const [name, second, code] of [
  ['absent', () => reply(envelope(2, record(null))), 'NOT_FOUND'],
  ['owner mismatch', () => reply(envelope(2, record({ ...account, owner: address }))), 'UNSUPPORTED_ACCOUNT'],
  ['executable', () => reply(envelope(2, record({ ...account, executable: true }))), 'UNSUPPORTED_ACCOUNT'],
  ['nonzero data space', () => reply(envelope(2, record({ ...account, space: 80 }))), 'UNSUPPORTED_ACCOUNT'],
  ['nonempty slice', () => reply(envelope(2, record({ ...account, data: ['AA==', 'base64'] }))), 'MALFORMED_RESPONSE'],
  ['u64 overflow', () => reply(raw(envelope(2, record())).replace('"lamports":42', '"lamports":18446744073709551616')), 'MALFORMED_RESPONSE'],
  ['fraction', () => reply(raw(envelope(2, record())).replace('"lamports":42', '"lamports":42.1')), 'MALFORMED_RESPONSE'],
  ['exponent', () => reply(raw(envelope(2, record())).replace('"lamports":42', '"lamports":42e0')), 'MALFORMED_RESPONSE'],
  ['negative zero', () => reply(raw(envelope(2, record())).replace('"lamports":42', '"lamports":-0')), 'MALFORMED_RESPONSE'],
  ['string amount', () => reply(envelope(2, record({ ...account, lamports: '42' }))), 'MALFORMED_RESPONSE'],
  ['slot overflow', () => reply(raw(envelope(2, record())).replace('"slot":765', '"slot":9007199254740993')), 'MALFORMED_RESPONSE'],
  ['wrong id', () => reply(envelope(1, record())), 'UNCORRELATED_RESPONSE'],
  ['unpaired high surrogate apiVersion', () => reply(envelope(2,{...record(),context:{slot:765,apiVersion:'\uD800'}})), 'MALFORMED_RESPONSE'],
  ['unpaired low surrogate apiVersion', () => reply(envelope(2,{...record(),context:{slot:765,apiVersion:'\uDC00'}})), 'MALFORMED_RESPONSE'],
]) test(`account: ${name}`, async () => {
  const { runner, requests } = harness(second()); denial(await runner.run(input), code, 2); assert.equal(requests.length, 2);
});
test('transport exception is redacted', async () => {
  const { runner } = harness(undefined, undefined, { exchange: () => { throw Error('secret'); } }); denial(await runner.run(input), 'TRANSPORT_ERROR', 1);
});
test('hard deadline even when port never settles', async () => {
  let signal; const { runner } = harness(undefined, undefined, { timeoutMs: 25, exchange: (_, init) => { signal = init.signal; return new Promise(() => {}); } });
  denial(await runner.run(input), 'RPC_TIMEOUT', 1); assert.equal(signal.aborted, true);
});
test('hard deadline on stalled response body', async () => {
  const first = new Response(new ReadableStream({ start() {} }), { headers: { 'content-type': 'application/json' } });
  const { runner } = harness(undefined, first, { timeoutMs: 25 }); denial(await runner.run(input), 'RPC_TIMEOUT', 1);
});

test('R11 optional apiVersion with paired surrogate is valid and discarded from the projection',async()=>{
  const {runner}=harness(reply(envelope(2,{...record(),context:{slot:765,apiVersion:'v😀'}})));
  const r=await runner.run(input);assert.equal(r.status,'UNVERIFIED_RESULT');assert.equal(Object.hasOwn(r.value,'apiVersion'),false);
});
