// Explicit, separate operator-configured Mainnet READ profile. No default RPC,
// no Devnet fallback; no keys, signing, wallet creation or submission.
import { createMainnetReadGateway } from '../modules/mainnet-read/index.mjs';
export function localMainnetReadGateway({env=process.env,fetcher}={}){
 if(env.AISN_MAINNET_READ_ENABLED!=='1')throw new Error('MAINNET_READ_DISABLED');
 const rpcUrl=env.AISN_MAINNET_RPC_URL;
 if(typeof rpcUrl!=='string'||!rpcUrl)throw new Error('MAINNET_RPC_NOT_CONFIGURED');
 return createMainnetReadGateway({rpcUrl,...(fetcher?{fetcher}:{})});
}
