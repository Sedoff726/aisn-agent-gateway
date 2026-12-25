// Fixed local operation profiles: no argument can add a method or change network.
export const MN02_METHODS=Object.freeze({
 inspect:Object.freeze(['getGenesisHash','getAccountInfo','getTransaction']),
 discover:Object.freeze(['getGenesisHash','getAccountInfo']),
 portfolio:Object.freeze(['getGenesisHash','getBalance','getTokenAccountsByOwner']),
 history:Object.freeze(['getGenesisHash','getSignaturesForAddress']),
 network_status:Object.freeze(['getGenesisHash','getEpochInfo','getHealth']),
 batch_read:Object.freeze(['getGenesisHash','getMultipleAccounts']),
 transaction_status:Object.freeze(['getGenesisHash','getSignatureStatuses']),
 simulate:Object.freeze(['getGenesisHash','simulateTransaction']),
});
export type MainnetLocalOp=keyof typeof MN02_METHODS;
export const MN02_CALLS:Readonly<Record<MainnetLocalOp,number>>=Object.freeze({
 inspect:4,discover:4,portfolio:4,history:2,network_status:3,batch_read:2,transaction_status:2,simulate:2,
});
export function isMainnetLocalOperation(x:unknown):x is MainnetLocalOp{
 return typeof x==='string'&&Object.hasOwn(MN02_METHODS,x);
}
