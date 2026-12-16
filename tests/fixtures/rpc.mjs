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
export const token=(type,info,owner=TOKEN)=>({owner,lamports:456,executable:false,data:{program:owner===TOKEN?'spl-token':'spl-token-2022',space:type==='mint'?82:type==='multisig'?355:165,parsed:{type,info}}});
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

// W13-03: isolate key source from unrelated instruction warnings.
export function r23bTxCases(){
  const make=(version,change)=>{const r=tx(version),m=r.transaction.message;m.instructions=[];r.meta.innerInstructions=[];change(m.accountKeys,r);return r;};
  const cases=[
    {label:'legacy explicit',value:make('legacy',()=>{}),status:'ok',sources:['transaction','transaction']},
    {label:'legacy absent',value:make('legacy',keys=>{delete keys[0].source;delete keys[1].source;}),status:'partial',sources:['transaction','transaction'],warning:'LEGACY_ACCOUNT_SOURCE_INFERRED'},
    {label:'v0 explicit',value:make(0,()=>{}),status:'ok',sources:['transaction','lookup_table']},
    {label:'v0 missing',value:make(0,keys=>{delete keys[1].source;}),status:'error'},
    {label:'legacy lookup',value:make('legacy',keys=>{keys[1].source='lookupTable';}),status:'error'},
    {label:'v0 lookup signer',value:make(0,keys=>{keys[0].source='lookupTable';}),status:'error'},
    {label:'v0 failed execution separate',value:make(0,(_keys,r)=>{r.meta.err='AccountInUse';}),status:'ok',sources:['transaction','lookup_table'],execution:'failed'}
  ];
  for(const version of ['legacy',0])for(const source of ['unknown','lookup_table','Transaction','',null,false,7,[],{}]){
    cases.push({label:'explicit '+JSON.stringify(source)+' in '+version,value:make(version,keys=>{keys[1].source=source;}),status:'error'});
  }
  return cases;
}
export function r23bAccountCases(){
  const parsed=(owner,program,type,space,info={},executable=false)=>({owner,lamports:10,executable,space,data:{program,space,parsed:{type,info}}});
  const cases=[
    {label:'empty binary system',value:system,status:'ok',type:'system_account'},
    {label:'empty compatible parsed system',value:parsed(address,'system','account',0),status:'ok',type:'system_account'},
    {label:'native nonce',value:parsed(address,'nonce','initialized',80),status:'ok',type:'system_account'},
    {label:'system token impersonation',value:parsed(address,'spl-token','mint',82,mint),status:'error'},
    {label:'system wrong parsed type',value:parsed(address,'system','mint',82,mint),status:'error'},
    {label:'system unknown parser',value:parsed(address,'unknown','account',0),status:'error'},
    {label:'system executable parsed',value:parsed(address,'system','account',0,{},true),status:'error'},
    {label:'unknown owner token parser',value:parsed(key,'spl-token','mint',82,mint),status:'error'},
    {label:'unknown owner system parser',value:parsed(key,'system','account',0),status:'error'},
    {label:'unknown owner loader parser',value:parsed(key,'bpf-upgradeable-loader','program',36,{},true),status:'error'},
    {label:'unknown owner unknown parser',value:parsed(key,'future-parser','account',1),status:'partial',type:'unknown_account'},
    {label:'legacy token wrong parser',value:parsed(TOKEN,'spl-token-2022','mint',82,mint),status:'error'},
    {label:'token22 wrong parser',value:parsed(TOKEN22,'spl-token','mint',82,mint),status:'error'},
    {label:'token executable',value:parsed(TOKEN,'spl-token','mint',82,mint,true),status:'error'},
    {label:'loader system parser',value:parsed(LOADER,'system','account',36,{},true),status:'error'},
    {label:'loader program zero',value:parsed(LOADER,'bpf-upgradeable-loader','program',0,{},true),status:'error'},
    {label:'loader program not executable',value:parsed(LOADER,'bpf-upgradeable-loader','program',36),status:'error'},
    {label:'loader non-program executable',value:parsed(LOADER,'bpf-upgradeable-loader','programData',45,{},true),status:'error'},
    {label:'loader programdata non-executable',value:parsed(LOADER,'bpf-upgradeable-loader','programData',1000),status:'partial',type:'unknown_account'}
  ];
  for(const [type,info,length,normalized] of [['mint',mint,82,'mint'],['account',tokenAccount,165,'token_account'],['multisig',multisig,355,'multisig']]){
    cases.push({label:'legacy token '+type,value:parsed(TOKEN,'spl-token',type,length,info),status:'ok',type:normalized});
    for(const space of [0,length-1,length+1])cases.push({label:'legacy '+type+' length '+space,value:parsed(TOKEN,'spl-token',type,space,info),status:'error'});
    const info22={...info,extensions:[]};
    cases.push({label:'token22 '+type,value:parsed(TOKEN22,'spl-token-2022',type,length,info22),status:'ok',type:normalized});
    for(const space of [0,length-1,...(type==='multisig'?[356]:[355])])cases.push({label:'token22 '+type+' length '+space,value:parsed(TOKEN22,'spl-token-2022',type,space,info22),status:'error'});
    if(type!=='multisig')cases.push({label:'token22 extended '+type,value:parsed(TOKEN22,'spl-token-2022',type,200,{...info,extensions:[{extension:type==='mint'?'mintCloseAuthority':'immutableOwner'}]}),status:type==='mint'?'partial':'ok',type:normalized});
  }
  cases.push({label:'token22 mint extension gap',value:parsed(TOKEN22,'spl-token-2022','mint',165,mint),status:'error'});
  return cases;
}
