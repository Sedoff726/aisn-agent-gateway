// Reviewed, immutable contracts, available before building the SDK. No dynamic plugins.
import {syntheticAdapter} from './synthetic-adapter.mjs';
export const solanaDescriptor=Object.freeze({
  id:'solana-rpc-v1',version:1,network:'solana-mainnet',protocol:'json-rpc/2',
  scopes:Object.freeze(['read','read-simulate']),auth:Object.freeze(['none','bearer','x-api-key','query-url']),
  probe:'getGenesisHash',
});
const catalog=Object.freeze({[solanaDescriptor.id]:solanaDescriptor,[syntheticAdapter.id]:syntheticAdapter});
export const lookupAdapter=id=>typeof id==='string'&&Object.hasOwn(catalog,id)?catalog[id]:undefined;
