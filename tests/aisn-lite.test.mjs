import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const path = (p) => fileURLToPath(new URL(p, import.meta.url));
const version = '2025-11-25';
const origin = 'https://aisn-remote-gateway.infactosnews.workers.dev';
const target = '11111111111111111111111111111111';
const base = { schema_version: 1, network: 'solana-devnet', target };
const frame = (id, method, params) => ({
  jsonrpc: '2.0',
  ...(id !== undefined ? { id } : {}),
  method,
  ...(params !== undefined ? { params } : {}),
});
const handshake = [
  frame(1, 'initialize', { protocolVersion: version, capabilities: {}, clientInfo: { name: 'aisn-lite-test', version: '1' } }),
  frame(undefined, 'notifications/initialized'),
];
const call = (id, name, args) => frame(id, 'tools/call', { name, arguments: args });

function run(frames, opts = {}) {
  const { scenario, real = false } = opts;
  const command = real ? [path('../clients/aisn-lite.mjs')] : [path('fixtures/aisn-lite-worker.mjs'), scenario ?? 'success'];
  const input = frames.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join('\n') + '\n';
  const child = spawnSync(process.execPath, command, {
    input, encoding: 'utf8', timeout: 8000, maxBuffer: 128 * 1024,
    env: { PATH: process.env.PATH ?? '' },
  });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
  assert.match(child.stdout, /\n$/);
  const stdout = child.stdout.trimEnd().split('\n').map(line => JSON.parse(line));
  for (const result of stdout) assert.equal(result.jsonrpc, '2.0');
  const stderr = child.stderr.trim();
  const calls = stderr ? stderr.split('\n').map(line => JSON.parse(line)) : [];
  return { stdout, calls, raw: child.stdout };
}

function get(rows, id) {
  const matching = rows.filter(r => r.id === id);
  assert.equal(matching.length, 1, `expected exactly one response for id ${id}`);
  return matching[0];
}

function toolPayload(rows, id, isError) {
  const response = get(rows, id);
  assert.ok(response.result, JSON.stringify(response));
  assert.equal(Boolean(response.result.isError), isError);
  const structured = response.result.structuredContent;
  assert.ok(structured && typeof structured === 'object', JSON.stringify(response));
  assert.equal(response.result.content[0].type, 'text');
  assert.deepEqual(JSON.parse(response.result.content[0].text), structured);
  return structured;
}

test('real entry: offline initialize, initialized, ping and tools/list with no network', () => {
  const { stdout, calls } = run([...handshake, frame(2, 'ping'), frame(3, 'tools/list')], { real: true });
  assert.deepEqual(stdout.map(r => r.id), [1, 2, 3]);
  assert.equal(get(stdout, 1).result.protocolVersion, version);
  assert.ok(get(stdout, 1).result.capabilities.tools);
  assert.equal(get(stdout, 1).result.serverInfo.version, '0.1.2');
  assert.match(get(stdout, 1).result.instructions, /partial.*never signs or sends transactions/);
  const generate = spawnSync(process.execPath,[path('../scripts/generate-lite-output-schema.mjs'),'--check'],{encoding:'utf8'});
  assert.equal(generate.status,0,generate.stderr);
  assert.deepEqual(get(stdout, 2).result, {});
  const tools = get(stdout, 3).result.tools;
  assert.deepEqual(tools.map(t => t.name).sort(), ['discover', 'inspect']);
  for (const { name, inputSchema, outputSchema } of tools) {
    assert.equal(outputSchema.type, 'object');
    assert.equal(outputSchema.anyOf[0].properties.operation.const, name);
    assert.deepEqual(outputSchema.anyOf.slice(1).map(x=>x.properties.status.const),['error','error']);
    assert.ok(Object.values(inputSchema.properties).every(property=>typeof property.description==='string'));
    const stripDescriptions = (k,v) => k === 'description' ? undefined : v;
    const pinned = JSON.parse(readFileSync(path(`../schema/${name}.input.json`), 'utf8'));
    for (const k of ['type', 'properties', 'required', 'additionalProperties']) {
      assert.equal(JSON.stringify(inputSchema[k],stripDescriptions), JSON.stringify(pinned[k],stripDescriptions), `${name} schema differs: ${k}`);
    }
  }
  assert.deepEqual(calls, []);
});

test('from catalog to useful inspect and discover: only two canonical Worker requests', () => {
  const inspect = { ...base, target_type: 'address', detail: 'compact' };
  const { stdout, calls } = run([...handshake, frame(9, 'tools/list'), call(10, 'inspect', inspect), call(11, 'discover', base)]);
  assert.deepEqual(stdout.map(r => r.id), [1, 9, 10, 11]);
  assert.equal(calls.length, 2);
  for (const [i, op, args] of [[0, 'inspect', inspect], [1, 'discover', base]]) {
    const observed = calls[i];
    assert.equal(observed.url, `${origin}/v1/tools/${op}`);
    assert.equal(observed.method, 'POST');
    assert.equal(observed.redirect, 'error');
    assert.equal(observed.hasSignal, true);
    assert.deepEqual(observed.input, args);
    const headers = new Headers(observed.headers);
    assert.match(headers.get('content-type'), /^application\/json\b/);
    assert.equal(headers.get('aisn-client'),get(stdout,1).result.serverInfo.name);
    assert.equal(headers.get('aisn-client-version'),get(stdout,1).result.serverInfo.version);
    assert.equal(headers.has('authorization'), false);
    assert.equal(headers.has('cookie'), false);
    assert.equal(headers.has('aisn-data-consent'), false);
  }
  const partial = toolPayload(stdout, 10, false);
  assert.equal(partial.status, 'partial');
  assert.deepEqual(partial.warnings, ['IDL_UNAVAILABLE']);
  assert.deepEqual(partial.evidence, { rpc_methods: ['getGenesisHash', 'getAccountInfo'], slots: [123], commitment: 'confirmed' });
  assert.deepEqual(partial.usage, { rpc_calls: 2, elapsed_ms: 17 });
  assert.equal(partial.result.address, target);
  assert.equal(toolPayload(stdout, 11, false).status, 'ok');
});

test('Worker quota (HTTP 429) is distinct, preserved, and never retried', () => {
  const { stdout, calls } = run([...handshake, call(2, 'inspect', base)], { scenario: 'quota' });
  assert.equal(calls.length, 1);
  assert.deepEqual(toolPayload(stdout, 2, true), {
    schema_version: 1, status: 'error', error: { code: 'QUOTA_EXHAUSTED' },
  });
});

test('no HTTP response stays distinct from 429, with no retry or local error leakage', () => {
  const { stdout, calls, raw } = run([...handshake, call(2, 'inspect', base)], { scenario: 'transport' });
  assert.equal(calls.length, 1);
  const res = toolPayload(stdout, 2, true);
  assert.equal(res.source, 'aisn-lite');
  assert.equal(res.status, 'error');
  assert.equal(res.error.code, 'TRANSPORT_UNAVAILABLE');
  assert.doesNotMatch(raw, /secret test sentinel|QUOTA_EXHAUSTED/);
});

test('HTTP 200 domain error remains a failed tool result with upstream evidence', () => {
  const { stdout, calls } = run([...handshake, call(2, 'discover', base)], { scenario: 'not-found' });
  assert.equal(calls.length, 1);
  const res = toolPayload(stdout, 2, true);
  assert.equal(res.error.code, 'NOT_FOUND');
  assert.equal(res.result, null);
  assert.equal(res.usage.rpc_calls, 2);
});

test('never follows redirects or leaks non-JSON upstream bodies', () => {
  for (const scenario of ['redirect', 'non-json']) {
    const { stdout, calls, raw } = run([...handshake, call(2, 'inspect', base)], { scenario });
    assert.equal(calls.length, 1);
    assert.equal(toolPayload(stdout, 2, true).source, 'aisn-lite');
    assert.doesNotMatch(raw, /untrusted test sentinel|example.invalid/);
  }
});

test('malformed input and attempts at non-read operations are refused before Worker invocation', () => {
  const { stdout, calls } = run([
    ...handshake,
    '{"jsonrpc":',
    call(2, 'inspect', { ...base, network: 'solana-mainnet' }),
    call(3, 'inspect', { ...base, target: 'https://example.invalid' }),
    call(4, 'discover', { ...base, detail: 'compact' }),
    call(5, 'inspect', { ...base, endpoint: 'https://example.invalid' }),
    call(6, 'prepare_feedback', {}),
    call(7, 'simulate', {}),
    call(8, 'inspect', { ...base, detail: 'full' }),
    call(9, 'inspect', { ...base, target: target + '\n' }),
    call(10, 'inspect', { ...base, schema_version: 2 }),
    frame(11, 'unknown/method'),
  ]);
  assert.deepEqual(calls, []);
  assert.equal(stdout.find(r => r.id === null)?.error?.code, -32700);
  for (const id of [2, 3, 4, 5, 8, 9, 10]) {
    assert.equal(toolPayload(stdout, id, true).error.code, 'INVALID_INPUT');
  }
  for (const id of [6, 7]) assert.equal(get(stdout, id).error.code, -32602);
  assert.equal(get(stdout, 11).error.code, -32601);
});

test('oversized stdio frame is dropped; oversized Worker body is bounded and not retried', () => {
  const { stdout, calls, raw } = run([
    ...handshake, 'x'.repeat(20 * 1024), call(2, 'inspect', base),
  ], { scenario: 'oversized' });
  assert.equal(stdout.find(r => r.id === null)?.error?.code, -32700);
  assert.equal(calls.length, 1);
  assert.equal(toolPayload(stdout, 2, true).error.code, 'RESPONSE_LIMIT');
  assert.ok(raw.length < 2048);
});

test('both initialize and initialized notification are required before a call', () => {
  const { stdout, calls } = run([
    call(10, 'inspect', base), handshake[0], call(11, 'inspect', base),
    handshake[1], call(12, 'inspect', base),
  ]);
  assert.equal(get(stdout, 10).error.code, -32002);
  assert.equal(get(stdout, 11).error.code, -32002);
  assert.equal(calls.length, 1);
  assert.equal(toolPayload(stdout, 12, false).status, 'partial');
});
