// Reviewed, statically linked public READ module. Not part of M09 or a dynamic
// module loader. Host must supply trusted operator configuration.
import { Gateway, MAINNET } from '../../sdk/dist/index.js';
const keys=new Set(['rpcUrl','fetcher','timeoutMs','maxCalls','retries','maxResponseBytes']);
export function createMainnetReadGateway(options={}){
 if(!options||typeof options!=='object'||Array.isArray(options)||Object.keys(options).some(k=>!keys.has(k)))throw Error('INVALID_MAINNET_PROFILE_OPTIONS');
 if(typeof options.rpcUrl!=='string'||!options.rpcUrl)throw Error('MAINNET_RPC_NOT_CONFIGURED');
 return new Gateway({...options,network:MAINNET});
}
