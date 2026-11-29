import { encode58, GENESIS } from '../../packages/sdk/dist/index.js';
export const address = '11111111111111111111111111111111';
export const key = encode58(new Uint8Array(32).fill(7));
export const key2 = encode58(new Uint8Array(32).fill(8));
export const signature = encode58(new Uint8Array(64).fill(1));
export const TOKEN='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN22='TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const LOADER='BPFLoaderUpgradeab1e11111111111111111111111';
export const account=(value,slot=100)=>({context:{slot},value});
export const system={owner:address,lamports:123,executable:false,space:0,data:['','base64']};
export const token=(type,info,owner=TOKEN)=>({owner,lamports:456,executable:false,data:{program:owner===TOKEN?'spl-token':'spl-token-2022',space:type==='mint'?82:165,parsed:{type,info}}});
export const mint={supply:'18446744073709551615',decimals:9,mintAuthority:key,freezeAuthority:null,isInitialized:true};
export const tokenAccount={mint:key,owner:key2,tokenAmount:{amount:'9007199254740993',decimals:9},state:'initialized'};
export const multisig={numRequiredSigners:1,numValidSigners:2,signers:[key,key2],isInitialized:true};
export const binary=b=>[Buffer.from(b).toString('base64'),'base64'];
export const prog=(()=>{const b=Buffer.alloc(36);b.writeUInt32LE(2);b.fill(7,4);return {owner:LOADER,lamports:100,executable:true,space:36,data:binary(b)};})();
export const programdata=(tag=1)=>{const b=Buffer.alloc(45);b.writeUInt32LE(3);b.writeBigUInt64LE(90n,4);b[12]=tag;b.fill(8,13);return {owner:LOADER,lamports:100,executable:false,space:1000,data:binary(b)};};
export const tx=(version='legacy')=>({slot:100,version,transaction:{signatures:[signature],message:{accountKeys:[{pubkey:key,signer:true,writable:true,source:'transaction'},{pubkey:key2,signer:false,writable:true,source:version===0?'lookupTable':'transaction'}],instructions:[{programId:address,parsed:{type:'transfer',info:{}}},{programId:key2,data:'2'}]}},meta:{err:null,fee:5000,preBalances:[10000,5],postBalances:[4000,1005],innerInstructions:[{index:0,instructions:[{programId:key2,data:'3'}]}],preTokenBalances:[],postTokenBalances:[]}});
// Structurally serialized unsigned legacy/v0 messages; not sent to the network.
export const serialized=(v0=false)=>Buffer.concat([Buffer.from([1]),Buffer.alloc(64),...(v0?[Buffer.from([128])]:[]),Buffer.from([1,0,0,1]),Buffer.alloc(32,7),Buffer.alloc(32,8),Buffer.from(v0?[0,0]:[0])]).toString('base64');
export function mock(routes={}){const calls=[];const fetcher=async(url,init)=>{const p=JSON.parse(init.body);calls.push({url,...p,redirect:init.redirect});const handler=routes[p.method];const result=handler===undefined?(p.method==='getGenesisHash'?GENESIS:undefined):typeof handler==='function'?await handler(p,calls):handler;if(result instanceof Response)return result;if(result===undefined)throw Error('Unexpected mock method');return Response.json({jsonrpc:'2.0',id:p.id,result});};return {fetcher,calls};}
