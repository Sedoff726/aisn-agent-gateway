// Node-only local configuration adapter. Existing imports remain compatible.
import { readFileSync } from 'node:fs';
import { createGatewayFromManifest } from './core.mjs';
export { operations, listTools, invoke, asMcpResult } from './core.mjs';

export function localGateway() {
  const manifest=JSON.parse(readFileSync(new URL('../../manifests/deployment.devnet.json',import.meta.url),'utf8'));
  return createGatewayFromManifest(manifest,process.env.AISN_RPC_URL?{rpcUrl:process.env.AISN_RPC_URL}:{});
}
