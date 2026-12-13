// M09.2 trusted host transport. Real loopback HTTP for offline tests; the public
// HTTPS connector is deliberately unreachable until a separately reviewed gate.
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { POLICY, admitLiveRead } from './system-account.mjs';

const liveOptions = Object.freeze({ hostname: 'api.devnet.solana.com', port: 443, path: '/',
  servername: 'api.devnet.solana.com', rejectUnauthorized: true, minVersion: 'TLSv1.2',
  method: 'POST', agent: false, maxHeaderSize: 4096 });
export const LIVE_TRANSPORT_POLICY = Object.freeze({ ...liveOptions, redirects: 0, retries: 0,
  endpoint: POLICY.endpoint, dispatch: 'DISABLED_PENDING_QUALIFICATION' });
function send(request, options, bytes, signal) {
  return new Promise(resolve => {
    let done = false, response, size = 0;
    const chunks = [];
    const finish = outcome => { if (!done) { done = true; signal.removeEventListener('abort', abort); resolve(outcome); } };
    const error = code => finish({ kind: 'LOSS', code });
    const abort = () => { error('RPC_TIMEOUT'); req?.destroy(); response?.destroy(); };
    let req;
    if (signal.aborted) { error('RPC_TIMEOUT'); return; }
    try {
      req = request({ ...options, signal, headers: { 'content-type': 'application/json', 'content-length': bytes.length,
        'accept': 'application/json', 'accept-encoding': 'identity' } }, res => {
        response = res;
        const status = res.statusCode;
        // No redirects, no decompression, no response-header passthrough to caller.
        const contentType = res.headers['content-type']?.split(';')[0].trim().toLowerCase();
        const declared = res.headers['content-length'];
        const encoding = res.headers['content-encoding'];
        if (encoding !== undefined && encoding !== 'identity' || declared !== undefined &&
            (!/^\d{1,5}$/.test(declared) || Number(declared) > POLICY.max_response_bytes)) {
          error('RESPONSE_POLICY'); res.destroy(); return;
        }
        res.on('data', chunk => {
          if (done) return;
          size += chunk.length;
          if (size > POLICY.max_response_bytes) { error('SIZE_LIMIT'); res.destroy(); return; }
          chunks.push(Buffer.from(chunk));
        });
        res.once('end', () => {
          if (!res.complete || declared !== undefined && Number(declared) !== size) { error('RPC_UNAVAILABLE'); return; }
          if (!Number.isInteger(status) || status < 200 || status > 599) { error('RESPONSE_POLICY'); return; }
          finish({ kind: 'HTTP', status, contentType: contentType === 'application/json' ? 'application/json' : 'other', bytes: Buffer.concat(chunks, size) });
        });
        res.once('error', () => error(signal.aborted ? 'RPC_TIMEOUT' : 'RPC_UNAVAILABLE'));
        res.once('close', () => { if (!res.complete) error(signal.aborted ? 'RPC_TIMEOUT' : 'RPC_UNAVAILABLE'); });
      });
      req.once('error', () => error(signal.aborted ? 'RPC_TIMEOUT' : 'RPC_UNAVAILABLE'));
      signal.addEventListener('abort', abort, { once: true });
      req.end(bytes);
    } catch { error('RPC_UNAVAILABLE'); req?.destroy(); }
  });
}
// Deliberately unreachable production implementation. No dynamic endpoint,
// proxy, custom CA, credential, trust override, or redirect configuration.
export async function dispatchPublicRead() {
  const admission = admitLiveRead();
  if (admission.status !== 'QUALIFIED') return admission;
  // No caller-supplied admission: this branch remains unreachable in M09.2.
  // A later reviewed patch must introduce a real host-authorized request binding.
  throw new Error('LIVE_QUALIFICATION_REQUIRED');
}
// Actual TLS implementation prepared for the subsequent reviewed connector.
// This function is not exported or invoked by the stage.
function sendQualifiedHttps(bytes, signal) { return send(httpsRequest, liveOptions, bytes, signal); }

export function sendLoopbackRead(port, bytes, signal) {
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !Buffer.isBuffer(bytes) ||
      bytes.length < 1 || bytes.length > POLICY.max_request_bytes || !(signal instanceof AbortSignal))
    throw new Error('INVALID_TRANSPORT_REQUEST');
  return send(httpRequest, { hostname:'127.0.0.1', family:4, port, path:'/rpc', method:'POST', agent:false, maxHeaderSize:4096 }, bytes, signal);
}
