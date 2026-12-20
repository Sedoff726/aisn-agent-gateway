import { run } from '../../clients/aisn-lite.mjs';

const origin = 'https://aisn-remote-gateway.infactosnews.workers.dev';
const routes = new Set(['/v1/tools/inspect', '/v1/tools/discover']);

const scenario = process.argv[2] ?? 'success';
const request = async (rawUrl, options) => {
  const url = new URL(rawUrl);
  const input = JSON.parse(options.body);
  const record = {
    url: String(rawUrl),
    method: options.method,
    redirect: options.redirect,
    hasSignal: options.signal instanceof AbortSignal,
    headers: [...new Headers(options.headers)],
    input,
  };
  process.stderr.write(JSON.stringify(record) + '\n');

  if (url.origin !== origin || !routes.has(url.pathname)) {
    throw new Error('test mock refuses any other destination');
  }
  if (scenario === 'transport') {
    throw new TypeError('secret test sentinel must not reach the caller');
  }
  const headers = { 'content-type': 'application/json' };
  if (scenario === 'quota') {
    return new Response(JSON.stringify({
      schema_version: 1, status: 'error', error: { code: 'QUOTA_EXHAUSTED' },
    }), { status: 429, headers });
  }
  if (scenario === 'oversized') {
    return new Response(JSON.stringify({ oversized: 'x'.repeat(65_536) }), { status: 200, headers });
  }
  if (scenario === 'non-json') {
    return new Response('<html>untrusted test sentinel</html>', {
      status: 200, headers: { 'content-type': 'text/html' },
    });
  }
  if (scenario === 'redirect') {
    return new Response('', { status: 302, headers: { location: 'https://example.invalid/' } });
  }
  const operation = url.pathname.split('/').at(-1);
  const partial = operation === 'inspect';
  const notFound = scenario === 'not-found';
  return new Response(JSON.stringify({
    schema_version: 1,
    sdk_version: '0.2.0-alpha',
    operation,
    status: notFound ? 'error' : partial ? 'partial' : 'ok',
    network: 'solana-devnet',
    result: notFound ? null : { address: input.target, executable: true },
    evidence: { rpc_methods: ['getGenesisHash', 'getAccountInfo'], slots: [123], commitment: 'confirmed' },
    warnings: partial && !notFound ? ['IDL_UNAVAILABLE'] : [],
    usage: { rpc_calls: 2, elapsed_ms: 17 },
    error: notFound ? {
      code: 'NOT_FOUND', retryable: false, message: 'Not found in fixture',
      remediation: 'Use a known fixture target',
    } : null,
  }), { status: 200, headers });
};

await run({ request });
