// Explicit, local SDK profile. These are public cluster identifiers, not credentials.
// Never chooses an upstream, signs, simulates, submits, or caches an identity check.
export const MAINNET = 'solana-mainnet' as const;
export const MAINNET_GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d' as const;

export function isMainnetReadOperation(operation: unknown): operation is 'inspect'|'discover' {
  return operation === 'inspect' || operation === 'discover';
}

export function isMainnetReadMethod(method: string): boolean {
  return method === 'getGenesisHash' || method === 'getAccountInfo' || method === 'getTransaction';
}

/** This profile has no implicit public upstream, public query override, or Devnet program. */
export function configuredMainnetRpc(rpcUrl: unknown, programId: unknown): string {
  if (programId !== undefined || typeof rpcUrl !== 'string' || rpcUrl.trim() !== rpcUrl || !rpcUrl.startsWith('https://') || /[\s\\#]/.test(rpcUrl))
    throw new Error('Mainnet Read requires a separate explicit HTTPS RPC and no Devnet program ID.');
  let url: URL;
  try { url = new URL(rpcUrl); } catch { throw new Error('Invalid configured Mainnet Read RPC.'); }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || url.hash)
    throw new Error('Invalid configured Mainnet Read RPC.');
  return url.href;
}
