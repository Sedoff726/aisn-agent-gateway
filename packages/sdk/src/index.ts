import {MAINNET, MAINNET_GENESIS, configuredMainnetRpc, isMainnetReadMethod, isMainnetReadOperation} from './mainnet-read.js';
export {MAINNET, MAINNET_GENESIS} from './mainnet-read.js';
import {MN02_METHODS,MN02_CALLS,isMainnetLocalOperation,type MainnetLocalOp} from './mn02-policy.js';
import type {Mn02Helpers,Mn02Context} from './mn02-types.js';
import {preflightPortfolio,executePortfolio} from './mn02-portfolio.js';
import {preflightReads,executeReads} from './mn02-reads.js';
import {preflightSimulate,executeSimulate} from './mn02-simulate.js';
export {MN02_METHODS,MN02_CALLS,isMainnetLocalOperation};
import {parseRpcJson} from './rpc-json.js';
import {prepareFeedback} from './feedback.js';
import {PUBLIC_DISCOVERY} from './discovery.generated.js';
export const VERSION = PUBLIC_DISCOVERY.source.version;
export const DEVNET = 'solana-devnet';
export const GENESIS = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
const DEFAULT_RPC = 'https://api.devnet.solana.com';
const SYSTEM = '11111111111111111111111111111111';
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const TOKEN22 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const UPGRADABLE = 'BPFLoaderUpgradeab1e11111111111111111111111';
const LOADERS: Record<string,string> = { [UPGRADABLE]: 'loader-v3', 'BPFLoader1111111111111111111111111111111111':'loader-v1', 'BPFLoader2111111111111111111111111111111111':'loader-v2', 'NativeLoader1111111111111111111111111111111':'native', 'LoaderV411111111111111111111111111111111111':'loader-v4' };
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
type Dict = Record<string,unknown>;
type Operation = (typeof PUBLIC_DISCOVERY.tools)[number]['name']|MainnetLocalOp;
const DISCOVERY_REFERENCE = {
 discovery_version: PUBLIC_DISCOVERY.discovery_version,
 capabilities_manifest: PUBLIC_DISCOVERY.capabilities_manifest,
 detail: 'reference',
} as const;
export type ProtocolDiscovery = typeof DISCOVERY_REFERENCE | (Omit<typeof PUBLIC_DISCOVERY, 'self_test_deployment'> & {
 detail: 'full';
 self_test_deployment: typeof PUBLIC_DISCOVERY.self_test_deployment & {configuration: 'configured'|'unconfigured'};
});
type Code = 'INVALID_INPUT'|'NETWORK_FORBIDDEN'|'NETWORK_MISMATCH'|'RPC_UNAVAILABLE'|'RPC_RATE_LIMIT'|'TIMEOUT'|'NOT_FOUND'|'UNSUPPORTED_ACCOUNT_TYPE'|'UNSUPPORTED_TX_VERSION'|'RESPONSE_LIMIT'|'UNSUPPORTED_PROGRAM'|'INTERNAL_ERROR'|'DEPLOYMENT_NOT_CONFIGURED'|'SELF_TEST_NOT_VERIFIED';
class Fault extends Error { constructor(public readonly code: Code, message: string, public readonly retryable=false) { super(message); } }
const invalid = (msg: string): never => {throw new Fault('INVALID_INPUT',msg);};
const malformed = (): never => {throw new Fault('RPC_UNAVAILABLE','Malformed or unsafe RPC response.');};
function obj(x:unknown): Dict { if (!x || typeof x !== 'object' || Array.isArray(x)) return malformed(); return x as Dict; }
function arr(x:unknown): unknown[] { if (!Array.isArray(x)) return malformed(); return x; }
function nat(x:unknown): number { if (typeof x !== 'number' || !Number.isSafeInteger(x) || x<0) return malformed(); return x; }
function amount(x:unknown):string { if(typeof x==='number') return String(nat(x)); if(typeof x==='bigint' && x>=0n && x<=18446744073709551615n) return String(x); if(typeof x==='string' && /^(0|[1-9][0-9]{0,19})$/.test(x) && BigInt(x)<=18446744073709551615n) return x; return malformed(); }
// A missing or unfamiliar error shape is not evidence that execution failed.
const TX_ERRORS=new Set(['AccountInUse','AccountLoadedTwice','AccountNotFound','ProgramAccountNotFound','InsufficientFundsForFee','InvalidAccountForFee','AlreadyProcessed','BlockhashNotFound','CallChainTooDeep','MissingSignatureForFee','InvalidAccountIndex','SignatureFailure','InvalidProgramForExecution','SanitizeFailure','ClusterMaintenance','AccountBorrowOutstanding','WouldExceedMaxBlockCostLimit','UnsupportedVersion','InvalidWritableAccount','WouldExceedMaxAccountCostLimit','WouldExceedAccountDataBlockLimit','TooManyAccountLocks','AddressLookupTableNotFound','InvalidAddressLookupTableOwner','InvalidAddressLookupTableData','InvalidAddressLookupTableIndex','InvalidRentPayingAccount','WouldExceedMaxVoteCostLimit','WouldExceedAccountDataTotalLimit','MaxLoadedAccountsDataSizeExceeded','InvalidLoadedAccountsDataSizeLimit','ResanitizationNeeded','UnbalancedTransaction','ProgramCacheHitMaxLimit','CommitCancelled']);
const IX_ERRORS=new Set(['GenericError','InvalidArgument','InvalidInstructionData','InvalidAccountData','AccountDataTooSmall','InsufficientFunds','IncorrectProgramId','MissingRequiredSignature','AccountAlreadyInitialized','UninitializedAccount','UnbalancedInstruction','ModifiedProgramId','ExternalAccountLamportSpend','ExternalAccountDataModified','ReadonlyLamportChange','ReadonlyDataModified','DuplicateAccountIndex','ExecutableModified','RentEpochModified','NotEnoughAccountKeys','AccountDataSizeChanged','AccountNotExecutable','AccountBorrowFailed','AccountBorrowOutstanding','DuplicateAccountOutOfSync','InvalidError','ExecutableDataModified','ExecutableLamportChange','ExecutableAccountNotRentExempt','UnsupportedProgramId','CallDepth','MissingAccount','ReentrancyNotAllowed','MaxSeedLengthExceeded','InvalidSeeds','InvalidRealloc','ComputationalBudgetExceeded','PrivilegeEscalation','ProgramEnvironmentSetupFailure','ProgramFailedToComplete','ProgramFailedToCompile','Immutable','IncorrectAuthority','BorshIoError','AccountNotRentExempt','InvalidAccountOwner','ArithmeticOverflow','UnsupportedSysvar','IllegalOwner','MaxAccountsDataAllocationsExceeded','MaxAccountsExceeded','MaxInstructionTraceLengthExceeded','BuiltinProgramsMustConsumeComputeUnits','Custom']);
function txFailed(parent:Dict):boolean{
 if(!Object.hasOwn(parent,'err'))return malformed();
 const e=parent.err;
 if(e===null)return false;
 if(typeof e==='string'&&TX_ERRORS.has(e))return true;
 const o=obj(e);const keys=Object.keys(o);if(keys.length!==1)return malformed();
 const tag=keys[0]!,v=o[tag];
 if(tag==='InstructionError'){
  const a=arr(v);if(a.length!==2||nat(a[0])>255)return malformed();
  const detail=a[1];
  if(typeof detail==='string'&&IX_ERRORS.has(detail))return true;
  const d=obj(detail);const ks=Object.keys(d);
  if(ks.length===1&&ks[0]==='Custom'&&nat(d.Custom)<=4294967295)return true;
  if(ks.length===1&&ks[0]==='BorshIoError'&&typeof d.BorshIoError==='string')return true;
 }else if(tag==='DuplicateInstruction'&&nat(v)<=255)return true;
 else if(tag==='InsufficientFundsForRent'||tag==='ProgramExecutionTemporarilyRestricted'){
  const d=obj(v);if(Object.keys(d).length===1&&Object.hasOwn(d,'account_index')&&nat(d.account_index)<=255)return true;
 }
 return malformed();
}
function bool(x:unknown):boolean { if(typeof x!=='boolean') return malformed(); return x; }
export function decode58(s:string): Uint8Array { if (s.length===0 || s.length>88) return invalid('Invalid base58 length.'); let n=0n; for(const c of s){const d=ALPHABET.indexOf(c);if(d<0)return invalid('Invalid base58 character.');n=n*58n+BigInt(d);} const b:number[]=[];while(n){b.unshift(Number(n&255n));n>>=8n;} const zeros=s.match(/^1*/)?.[0].length??0; return Uint8Array.from([...new Array<number>(zeros).fill(0),...b]); }
export function encode58(b:Uint8Array):string { let n=0n;for(const v of b)n=n*256n+BigInt(v);let s='';while(n){s=ALPHABET[Number(n%58n)]+s;n/=58n;}let z=0;while(z<b.length&&b[z]===0)z++;return '1'.repeat(z)+s; }
function pubkey(x:unknown):string { if(typeof x!=='string')return malformed(); try{if(decode58(x).length!==32)return malformed();}catch{return malformed();}return x; }
function authority(x:unknown):string|null {return x===null?null:pubkey(x);}
function text(x:unknown, max=160):string { if(typeof x!=='string')return malformed(); return x.replace(/[\x00-\x1f\x7f]/g,' ').slice(0,max); }
function bytes64(x:unknown):Uint8Array { if(typeof x!=='string'||! /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(x))return invalid('Invalid base64.'); try { const s=atob(x);if(btoa(s)!==x)return invalid('Noncanonical base64.');return Uint8Array.from(s,c=>c.charCodeAt(0));}catch{return invalid('Invalid base64.');} }
function rawAccount(d:unknown):Uint8Array { const a=arr(d);if(a.length!==2||a[1]!=='base64')return malformed();try{return bytes64(a[0]);}catch{return malformed();} }
function input(x:unknown, allowed:string[], network:typeof DEVNET|typeof MAINNET=DEVNET):Dict {if(!x||typeof x!=='object'||Array.isArray(x))return invalid('Expected an object.'); const d=x as Dict; if(Object.keys(d).some(k=>!allowed.includes(k)))return invalid('Unknown input field.'); if(d.schema_version!==1)return invalid('schema_version must be 1.'); if(d.network!==network||(network===MAINNET&&!Object.hasOwn(d,'network')))throw new Fault('NETWORK_FORBIDDEN',network===DEVNET?'Only solana-devnet is supported.':'This read profile requires explicit solana-mainnet.');return d;}
function target(x:unknown, type:unknown='auto'): {value:string;kind:'address'|'signature'} {if(typeof x!=='string')return invalid('Expected base58 target.');if(!['auto','address','signature'].includes(String(type)))return invalid('Invalid target_type.');const size=decode58(x).length;const kind=size===32?'address':size===64?'signature':null;if(!kind||(type!=='auto'&&type!==kind))return invalid('Target length/type mismatch.');return {value:x,kind};}
type MainnetReadOp = 'inspect'|'discover';
type ReadTarget = ReturnType<typeof target>;
type MainnetPreflightFailure = Readonly<{
 ok:false; code:'INVALID_INPUT'|'NETWORK_FORBIDDEN'; message:string;
}>;
type MainnetPreflight = MainnetPreflightFailure | Readonly<{
 ok:true; request:Readonly<Dict>; target:Readonly<ReadTarget>;
}>;
const READ_KEYS = {
 inspect:['schema_version','network','target','target_type','detail'],
 discover:['schema_version','network','target'],
} as const;

// Side-effect free for parsed JSON, including null-prototype objects. Snapshot
// only own data fields (never read a getter or coerce an object to a string).
// Admission callers must retain this snapshot, not mutable raw arguments.
export function preflightMainnetRead(operation:unknown, raw:unknown):MainnetPreflight {
 try {
  if(!isMainnetReadOperation(operation))
   throw new Fault('NETWORK_FORBIDDEN','Only inspect and discover are available in the Mainnet Read profile.');
  if(raw===null||typeof raw!=='object'||Array.isArray(raw))return invalid('Expected an object.');
  const proto=Object.getPrototypeOf(raw);
  if(proto!==null&&proto!==Object.prototype)return invalid('Expected an ordinary JSON object.');
  const keys=Reflect.ownKeys(raw), allowed:readonly string[]=READ_KEYS[operation];
  if(keys.length>allowed.length)return invalid('Unknown input field.');
  const d=Object.create(null) as Dict;
  for(const k of keys){
   if(typeof k!=='string'||!allowed.includes(k))return invalid('Unknown input field.');
   const prop=Object.getOwnPropertyDescriptor(raw,k);
   if(!prop?.enumerable||!Object.hasOwn(prop,'value'))return invalid('Expected an own JSON data property.');
   d[k]=prop.value;
  }
  if(d.network!==MAINNET)throw new Fault('NETWORK_FORBIDDEN','This read profile requires explicit solana-mainnet.');
  if(d.schema_version!==1)return invalid('schema_version must be 1.');
  if(Object.hasOwn(d,'detail')&&d.detail!=='compact')return invalid('Only compact detail is supported.');
  if(Object.hasOwn(d,'target_type')&&typeof d.target_type!=='string')return invalid('Invalid target_type.');
  const checked=target(d.target,operation==='discover'?'address':d.target_type);
  return Object.freeze({ok:true,request:Object.freeze(d),target:Object.freeze(checked)});
 }catch(e){
  const fault=e instanceof Fault&&(e.code==='INVALID_INPUT'||e.code==='NETWORK_FORBIDDEN')?e:null;
  return Object.freeze({ok:false,code:fault?.code==='NETWORK_FORBIDDEN'?'NETWORK_FORBIDDEN':'INVALID_INPUT',
   message:fault?.message??'Expected a readable JSON object.'});
 }
}
const mn02Helpers:Mn02Helpers=Object.freeze({decode58,invalid,malformed,obj,arr,nat,amount,pubkey,txFailed,text});
type MainnetLocalPreflight=MainnetPreflightFailure|Readonly<{ok:true;request:Readonly<Dict>}>;
function localSnapshot(raw:unknown):Dict {
 if(raw===null||typeof raw!=='object'||Array.isArray(raw))return invalid('Expected an ordinary JSON object.');
 const proto=Object.getPrototypeOf(raw);
 if(proto!==null&&proto!==Object.prototype)return invalid('Expected an ordinary JSON object.');
 const keys=Reflect.ownKeys(raw);if(keys.length>12)return invalid('Too many input fields.');
 const d=Object.create(null) as Dict;
 for(const k of keys){
  if(typeof k!=='string')return invalid('Expected JSON field.');
  const prop=Object.getOwnPropertyDescriptor(raw,k);
  if(!prop?.enumerable||!Object.hasOwn(prop,'value'))return invalid('Expected own JSON data property.');
  const v:unknown=prop.value;
  if(Array.isArray(v)){
   if(Object.getPrototypeOf(v)!==Array.prototype||v.length>50||Reflect.ownKeys(v).length!==v.length+1)return invalid('Malformed bounded array.');
   const list:unknown[]=[];
   for(let i=0;i<v.length;i++){
    const a=Object.getOwnPropertyDescriptor(v,String(i));
    if(!a?.enumerable||!Object.hasOwn(a,'value')||typeof a.value!=='string'||a.value.length>88)return invalid('Expected array of public identifiers.');
    list.push(a.value);
   }
   d[k]=Object.freeze(list);
  }else if(v===null||typeof v==='boolean'||typeof v==='number'||typeof v==='string'){
   if(typeof v==='number'&&!Number.isSafeInteger(v)||typeof v==='string'&&v.length>5464)return invalid('Invalid bounded scalar.');
   d[k]=v;
  }else return invalid('Expected JSON scalar or identifier array.');
 }
 return d;
}
export function preflightMainnetLocal(operation:unknown,raw:unknown,allowSimulation=false):MainnetLocalPreflight{
 try{
  if(!isMainnetLocalOperation(operation)||operation==='simulate'&&allowSimulation!==true)throw new Fault('NETWORK_FORBIDDEN','Operation not enabled in the local Mainnet profile.');
  if(operation==='inspect'||operation==='discover')return preflightMainnetRead(operation,raw);
  const d=localSnapshot(raw);
  if(d.network!==MAINNET)throw new Fault('NETWORK_FORBIDDEN','Explicit solana-mainnet is required.');
  if(d.schema_version!==1)return invalid('schema_version must be 1.');
  const checked=operation==='portfolio'||operation==='history'?preflightPortfolio(operation,d,mn02Helpers):
   operation==='simulate'?preflightSimulate(operation,d,mn02Helpers):preflightReads(operation,d,mn02Helpers);
  return Object.freeze({ok:true,request:Object.freeze(checked)});
 }catch(e){const fault=e instanceof Fault&&(e.code==='INVALID_INPUT'||e.code==='NETWORK_FORBIDDEN')?e:null;
  return Object.freeze({ok:false,code:fault?.code==='NETWORK_FORBIDDEN'?'NETWORK_FORBIDDEN':'INVALID_INPUT',message:fault?.message??'Invalid local Mainnet request.'});}
}
const sizeOf=(x:unknown)=>new TextEncoder().encode(JSON.stringify(x)).length;
const METHODS = ['getGenesisHash','getAccountInfo','getTransaction','simulateTransaction','getLatestBlockhash'] as const;
type Method=typeof METHODS[number];
export interface Options { network?:typeof DEVNET|typeof MAINNET; programId?:string; rpcUrl?:string; fetcher?:typeof fetch; mainnetLocal?:boolean; allowMainnetSimulation?:boolean; timeoutMs?:number; maxCalls?:number; retries?:number; maxResponseBytes?:number }
export interface Envelope {schema_version:1;sdk_version:string;operation:Operation;status:'ok'|'partial'|'error';network:string;result:Dict|null;evidence:{rpc_methods:string[];slots:number[];commitment:'confirmed'|'finalized'|null};warnings:string[];usage:{rpc_calls:number;elapsed_ms:number};error:{code:Code;retryable:boolean;message:string;remediation:string}|null;}
function publicError(f:Fault): NonNullable<Envelope['error']> {
 return {code:f.code,retryable:f.retryable,message:f.message,remediation:f.retryable?'Retry later within operator budget.':'Check input, local configuration or supported capabilities.'};
}
/** A known read operation rejected before admission, without starting an RPC session. */
export function mainnetPreflightErrorEnvelope(operation:MainnetReadOp,rejection:MainnetPreflightFailure):Envelope {
 return {schema_version:1,sdk_version:VERSION,operation,status:'error',network:MAINNET,result:null,
  evidence:{rpc_methods:[],slots:[],commitment:null},warnings:[],usage:{rpc_calls:0,elapsed_ms:0},
  error:publicError(new Fault(rejection.code,rejection.message))};
}
function limit(x:number|undefined, fallback:number, cap:number):number {if(x===undefined)return fallback;if(!Number.isInteger(x)||x<1||x>cap)throw new Error('Invalid local configuration limit');return x;}
class Session {
 readonly start=performance.now();calls=0;methods:string[]=[];slots:number[]=[];warnings:string[]=[];seq=0;
 constructor(readonly url:string,readonly fetcher:typeof fetch,readonly timeout:number,readonly maxCalls:number,readonly retries:number,readonly network:typeof DEVNET|typeof MAINNET,readonly mainnetLocal=false,readonly allowed?:readonly string[]){}
 warn(s:string){if(!this.warnings.includes(s))this.warnings.push(s);}
 remain(){return this.timeout-(performance.now()-this.start);}
 slot(s:unknown){const v=nat(s);if(!this.slots.includes(v))this.slots.push(v);if(this.slots.length>1)this.warn('NON_ATOMIC_SLOTS');return v;}
 async rpc(method:string,params:unknown[]=[]):Promise<unknown>{
 if(this.mainnetLocal?(!this.allowed?.includes(method)||sizeOf(params)>8192):(!METHODS.includes(method as Method)||(this.network===MAINNET&&!isMainnetReadMethod(method))))throw new Fault('NETWORK_FORBIDDEN','RPC method not allowed.');
 for(let attempt=0;;attempt++){
 if(this.remain()<=0)throw new Fault('TIMEOUT','Operation deadline exceeded.',true);
 if(this.calls>=this.maxCalls)throw new Fault('RPC_UNAVAILABLE','RPC call budget exhausted.');
 this.calls++;this.methods.push(method);const id=++this.seq;const ac=new AbortController();let fault:Fault;let wait=100;
 const expired=()=>new Fault('TIMEOUT','Operation deadline exceeded.',true);
 const checkDeadline=()=>{if(ac.signal.aborted||this.remain()<=0){ac.abort();throw expired();}};
 // Race the entire asynchronous response path, not merely cooperative abort.
 // A transport that ignores abort may continue externally; no late result is
 // accepted and no retry is initiated after this session deadline.
 let timer:ReturnType<typeof setTimeout>;
 const deadline=new Promise<never>((_,reject)=>{timer=setTimeout(()=>{ac.abort();reject(expired());},Math.max(1,Math.ceil(this.remain())));});
 const bounded=async<T>(p:Promise<T>):Promise<T>=>{const v=await Promise.race([p,deadline]);checkDeadline();return v;};
 const cancel=(fn:()=>Promise<unknown>|undefined)=>{try{void fn()?.catch(()=>{});}catch{/* best effort only */}};
 try{
 const pending=Promise.resolve(this.fetcher(this.url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id,method,params}),redirect:'error',signal:ac.signal}));
 // Dispose a response whose headers arrive after the caller has timed out.
 void pending.then(res=>{if(ac.signal.aborted||this.remain()<=0)cancel(()=>res.body?.cancel());},()=>{});
 const res=await bounded(pending);
 if(!res.ok){cancel(()=>res.body?.cancel());const h=res.headers.get('retry-after');if(h){const n=Number(h);wait=Number.isFinite(n)?Math.max(0,n*1000):Math.max(0,Date.parse(h)-Date.now());if(!Number.isFinite(wait))wait=100;}throw new Fault(res.status===429?'RPC_RATE_LIMIT':'RPC_UNAVAILABLE','RPC HTTP '+res.status,res.status===429||res.status===503);}
 if(!res.body)return malformed();const reader=res.body.getReader();let count=0;const dec=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});let body='';let complete=false;
 try{await bounded((async()=>{
  for(;;){const {done,value}=await reader.read();checkDeadline();if(done){complete=true;break;}count+=value.byteLength;if(count>2*1024*1024)throw new Fault('RESPONSE_LIMIT','RPC response exceeds 2 MiB.');try{body+=dec.decode(value,{stream:true});}catch(e){if(this.mainnetLocal)return malformed();throw e;}}
  try{body+=dec.decode();}catch(e){if(this.mainnetLocal)return malformed();throw e;}
 })());}
 finally{if(!complete)cancel(()=>reader.cancel());reader.releaseLock();}
 let decoded:unknown;try{decoded=parseRpcJson(body);}catch{return malformed();}
 checkDeadline();const r=obj(decoded);if(r.jsonrpc!=='2.0'||r.id!==id)return malformed();if('error'in r){if('result'in r)return malformed();const e=obj(r.error);if(this.mainnetLocal&&(typeof e.code!=='number'||!Number.isSafeInteger(e.code)||typeof e.message!=='string'))return malformed();if(e.code===-32015&&!(this.network===MAINNET&&method==='getGenesisHash'))throw new Fault('UNSUPPORTED_TX_VERSION','RPC cannot decode transaction version.');throw new Fault('RPC_UNAVAILABLE','RPC rejected request.',false);}if(!('result'in r))return malformed();return r.result;
 }catch(e){if(ac.signal.aborted||this.remain()<=0){ac.abort();fault=expired();}else fault=e instanceof Fault?e:new Fault('RPC_UNAVAILABLE','RPC transport failed.',true);}finally{clearTimeout(timer!);}
 if(!fault.retryable||attempt>=this.retries||this.calls>=this.maxCalls||wait>=this.remain())throw fault;await new Promise<void>(r=>setTimeout(r,wait));
 }}
 async check(){
  const hash=await this.rpc('getGenesisHash');
  // A malformed Mainnet reply identifies no network. Only a complete 32-byte
  // base58 hash can be evidence for a different cluster. Leave Devnet intact.
  if(this.network===MAINNET)pubkey(hash);
  if(hash!==(this.network===MAINNET?MAINNET_GENESIS:GENESIS))throw new Fault('NETWORK_MISMATCH',this.network===MAINNET?'RPC genesis hash does not match Mainnet.':'RPC genesis hash does not match Devnet.');
 }
 async account(address:string, encoding='jsonParsed',slice?:Dict){const r=obj(await this.rpc('getAccountInfo',[address,{encoding,commitment:'confirmed',...(slice?{dataSlice:slice}:{})}]));this.slot(obj(r.context).slot);return r.value===null?null:obj(r.value);}
}
function tokenInfo(a:Dict,s:Session):Dict {
 if(Array.isArray(a.data)){s.warn('TOKEN_DECODER_UNAVAILABLE');return {type:'unsupported_token_structure'};}
 const d=obj(a.data); if(d.program!==(a.owner===TOKEN?'spl-token':'spl-token-2022'))return malformed();const p=obj(d.parsed);const i=obj(p.info);let result:Dict;
 switch(p.type){
 case 'mint': {const decimals=nat(i.decimals);if(decimals>255)return malformed();result={type:'mint',supply:amount(i.supply),decimals,mint_authority:authority(i.mintAuthority),freeze_authority:authority(i.freezeAuthority),initialized:bool(i.isInitialized)};break;}
 case 'account': {const ta=obj(i.tokenAmount);const decimals=nat(ta.decimals);if(decimals>255)return malformed();result={type:'token_account',mint:pubkey(i.mint),token_owner:pubkey(i.owner),amount:amount(ta.amount),decimals,state:text(i.state,32),delegate:i.delegate===undefined?null:authority(i.delegate),close_authority:i.closeAuthority===undefined?null:authority(i.closeAuthority)};break;}
 case 'multisig':{const signers=arr(i.signers).map(pubkey);const m=nat(i.numRequiredSigners),n=nat(i.numValidSigners);if(n>11||m>n||signers.length!==n)return malformed();result={type:'multisig',required_signers:m,valid_signers:n,signers,initialized:bool(i.isInitialized)};break;}
 default:s.warn('UNSUPPORTED_ACCOUNT_TYPE');return {type:'unsupported_token_structure'};
 }
 if(a.owner===TOKEN22){const ex=i.extensions;if(!Array.isArray(ex)){s.warn('TOKEN_2022_EXTENSIONS_NOT_CONFIRMED');result.extensions=null;}else result.extensions=ex.slice(0,32).map(x=>{const ext=obj(x);const name=text(ext.extension,64);if(name==='immutableOwner')return {name,status:'supported'};s.warn('TOKEN_2022_EXTENSION_UNSUPPORTED');return {name,status:'unsupported'};});if(Array.isArray(ex)&&ex.length>32)s.warn('EXTENSIONS_TRUNCATED');}
 return result;
}
async function programInfo(address:string,a:Dict,s:Session):Promise<Dict>{const owner=pubkey(a.owner);const loader=LOADERS[owner]??'unknown';const r:Dict={type:'program',loader,idl_status:'unavailable',upgrade_authority:null,upgrade_authority_status:'unknown'};s.warn('IDL_UNAVAILABLE');if(loader==='unknown'||loader==='loader-v4'){s.warn('UNSUPPORTED_PROGRAM');return r;}if(loader!=='loader-v3'){r.upgrade_authority_status='not_applicable';return r;}
 try{const pa=Array.isArray(a.data)?a:await s.account(address,'base64',{offset:0,length:36});if(!pa||pa.owner!==UPGRADABLE||pa.executable!==true)return malformed();const b=rawAccount(pa.data);if(b.length!==36||new DataView(b.buffer,b.byteOffset,b.byteLength).getUint32(0,true)!==2)return malformed();const pd=encode58(b.slice(4,36));r.programdata_address=pd;const data=await s.account(pd,'base64',{offset:0,length:45});if(!data||data.owner!==UPGRADABLE||data.executable!==false)return malformed();const d=rawAccount(data.data);if(d.length!==45)return malformed();const view=new DataView(d.buffer,d.byteOffset,d.byteLength);if(view.getUint32(0,true)!==3||(d[12]!==0&&d[12]!==1))return malformed();r.deployment_slot=view.getBigUint64(4,true).toString();r.upgrade_authority=d[12]===1?encode58(d.slice(13,45)):null;r.upgrade_authority_status=d[12]===1?'present':'revoked';}catch(e){if(e instanceof Fault&&e.code==='TIMEOUT')throw e;s.warn('PROGRAMDATA_UNAVAILABLE');if(e instanceof Fault)s.warn(e.code);}return r;
}
// The full jsonParsed RPC response has one of two supported wire shapes.
 // Parsed length remains provider metadata, not independently decoded bytes.
function fullAccountLength(a:Dict):number {
 if(Array.isArray(a.data)){const length=rawAccount(a.data).length;if(a.space!==undefined&&nat(a.space)!==length)return malformed();return length;}
 const data=obj(a.data),parsed=obj(data.parsed);
 if(typeof data.program!=='string'||!data.program.trim()||typeof parsed.type!=='string'||!parsed.type.trim())return malformed();
 obj(parsed.info);
 const length=nat(data.space);
 if(a.space!==undefined&&nat(a.space)!==length)return malformed();
 // These are consistency checks on provider metadata, not decoded bytes.
 // Known parsers may not describe an account owned by a different program.
 const owner=pubkey(a.owner), executable=bool(a.executable), program=data.program, type=parsed.type;
 const parserOwner=program==='system'||program==='nonce'?SYSTEM:program==='spl-token'?TOKEN:program==='spl-token-2022'?TOKEN22:program==='bpf-upgradeable-loader'?UPGRADABLE:null;
 if(parserOwner!==null&&parserOwner!==owner)return malformed();
 if(owner===SYSTEM){
  // Keep the existing system/account compatibility shape; native nonce parser
  // is also valid. Neither form proves the provider's claimed data length.
  if(executable||!((program==='system'&&type==='account')||(program==='nonce'&&type==='initialized'&&length>0)))return malformed();
 }else if(owner===TOKEN||owner===TOKEN22){
  if(executable||parserOwner!==owner||length===0)return malformed();
  // SPL Token base layouts are fixed. Token-2022 extension data begins
  // after the 165-byte account base and an account type byte. Multisig is fixed.
  const base=type==='mint'?82:type==='account'?165:type==='multisig'?355:null;
  if(base!==null&&length!==base&&(owner!==TOKEN22||type==='multisig'||length<166||length===355))return malformed();
 }else if(owner===UPGRADABLE){
  if(parserOwner!==owner||(type==='program')!==executable||(executable&&length!==36))return malformed();
 }
 return length;
}
// Mainnet reads start with at most 36 account-data bytes (including a loader-v3
// program's ProgramData pointer). The RPC-reported total space is not decoded
// length evidence. Only a small, recognized SPL account warrants a parsed reread.
async function readMainnetAccount(address:string,s:Session):Promise<{account:Dict;length:number}>{
 const header=await s.account(address,'base64',{offset:0,length:36});
 if(!header)throw new Fault('NOT_FOUND','Account not found at requested commitment.');
 const length=nat(header.space), owner=pubkey(header.owner), executable=bool(header.executable);
 amount(header.lamports);
 if(rawAccount(header.data).length!==Math.min(length,36))return malformed();
 if(executable&&owner===UPGRADABLE&&length!==36)return malformed();
 if(executable||(owner!==TOKEN&&owner!==TOKEN22)||length>16*1024)return {account:header,length};
 const detail=await s.account(address);
 if(!detail||detail.owner!==owner||bool(detail.executable)!==false||fullAccountLength(detail)!==length)return malformed();
 // Use the entire detail row (including lamports) from one observation.
 return {account:detail,length};
}
async function inspectAddress(address:string,s:Session):Promise<Dict>{
 const bounded=s.network===MAINNET?await readMainnetAccount(address,s):null;
 const a=bounded?bounded.account:await s.account(address);
 if(!a)throw new Fault('NOT_FOUND','Account not found at requested commitment.');
 const owner=pubkey(a.owner),executable=bool(a.executable);
 const length=bounded?bounded.length:fullAccountLength(a);
 const base:Dict={address,owner,lamports:amount(a.lamports),executable,data_length:length};if(executable)return {...base,...await programInfo(address,a,s)};if(owner===TOKEN||owner===TOKEN22)return {...base,...tokenInfo(a,s),token_program:owner===TOKEN?'spl-token':'spl-token-2022'};if(owner===SYSTEM)return {...base,type:'system_account'};s.warn('UNSUPPORTED_ACCOUNT_TYPE');return {...base,type:'unknown_account'};}
function instruction(x:unknown,s:Session):Dict{const i=obj(x);const p=pubkey(i.programId);if(i.parsed&&[SYSTEM,TOKEN,TOKEN22].includes(p)){const parsed=obj(i.parsed);return {program_id:p,parsed_type:text(parsed.type,64),detail_status:'summary_only'};}s.warn('UNSUPPORTED_INSTRUCTION');let discriminator:string|null=null;if(typeof i.data==='string'&&i.data.length<=88){try{discriminator=Array.from(decode58(i.data).slice(0,8),v=>v.toString(16).padStart(2,'0')).join('');}catch{/* no raw data */}}return {program_id:p,discriminator,detail_status:'unsupported'};}
function accountSource(k:Dict,version:'legacy'|0|1,s:Session):'transaction'|'lookup_table' {
 if(!Object.hasOwn(k,'source')&&version==='legacy'){s.warn('LEGACY_ACCOUNT_SOURCE_INFERRED');return 'transaction';}
 if(k.source==='transaction')return 'transaction';
 if(k.source==='lookupTable'&&version===0&&k.signer===false)return 'lookup_table';
 return malformed();
}
// Agave jsonParsed UiTransactionConfig: never infer a total fee from instructions.
function localV1Config(message:Dict,s:Session):Dict {
 const f=obj(message.transactionConfig), keys=['priorityFee','computeUnitLimit','loadedAccountsDataSizeLimit','heapSize'];
 if(!keys.every(k=>Object.hasOwn(f,k)))return malformed();
 if(Object.keys(f).some(k=>!keys.includes(k)))s.warn('V1_CONFIG_EXTENSION_UNPROJECTED');
 const u32=(v:unknown):number|null=>{if(v===null)return null;const n=nat(v);return n<=0xffffffff?n:malformed();};
 const priority=f.priorityFee;
 if(priority!==null&&typeof priority!=='number'&&typeof priority!=='bigint')return malformed();
 const heap=u32(f.heapSize);
 if(heap!==null&&(heap<32768||heap>262144||heap%1024!==0))return malformed();
 return {priority_fee_lamports:priority===null?null:amount(priority),compute_unit_limit:u32(f.computeUnitLimit),
  loaded_accounts_data_size_limit:u32(f.loadedAccountsDataSizeLimit),heap_size:heap};
}
async function inspectTx(signature:string,s:Session):Promise<Dict>{const localV1=s.network===MAINNET&&s.mainnetLocal;const raw=await s.rpc('getTransaction',[signature,{encoding:'jsonParsed',commitment:'confirmed',maxSupportedTransactionVersion:localV1?1:0}]);if(raw===null)throw new Fault('NOT_FOUND',s.network===MAINNET?'Transaction unavailable from this RPC at the requested commitment; non-execution is not established.':'Transaction unavailable at requested commitment.');const r=obj(raw);const slot=s.slot(r.slot);const version=r.version;if(version!=='legacy'&&version!==0&&!(localV1&&version===1))throw new Fault('UNSUPPORTED_TX_VERSION','Unsupported transaction version.');const tx=obj(r.transaction);const signatures=arr(tx.signatures);if(signatures[0]!==signature)return malformed();const msg=obj(tx.message);
 if(localV1 && Object.hasOwn(msg,'transactionConfig')!==(version===1))return malformed();
 if(version===1 && Object.hasOwn(msg,'addressTableLookups') && arr(msg.addressTableLookups).length!==0)return malformed();
const keys=arr(msg.accountKeys).map(x=>{const k=obj(x);return {address:pubkey(k.pubkey),signer:bool(k.signer),writable:bool(k.writable),source:accountSource(k,version,s)};});const rawInstructions=arr(msg.instructions);
 if(version===1 && (keys.length<1||keys.length>64||new Set(keys.map(k=>k.address)).size!==keys.length||
   signatures.length<1||signatures.length>12||signatures.length!==keys.filter(k=>k.signer).length||
   keys.some((k,i)=>k.signer!==(i<signatures.length))||
   signatures.some(x=>{try{return typeof x!=='string'||decode58(x).length!==64;}catch{return true;}})||
   rawInstructions.length>64))return malformed();
 const instructions=rawInstructions.map(i=>instruction(i,s));if(instructions.some(i=>i.detail_status==='summary_only'))s.warn('INSTRUCTION_DETAILS_SUMMARY_ONLY');const base:Dict={type:'transaction',signature,slot,version:r.version,accounts:keys,instructions};if(s.network===MAINNET)base.block_time=r.blockTime==null?null:nat(r.blockTime);
 if(version===1)base.transaction_config=localV1Config(msg,s);
 if(r.meta===null){s.warn('TRANSACTION_META_UNAVAILABLE');return base;}const meta=obj(r.meta),failed=txFailed(meta);
 if(version===1&&Object.hasOwn(meta,'loadedAddresses')){
  const loaded=obj(meta.loadedAddresses);if(arr(loaded.readonly).length||arr(loaded.writable).length)return malformed();
 }
 const pre=arr(meta.preBalances),post=arr(meta.postBalances);if(pre.length!==keys.length||post.length!==keys.length)return malformed();const balances=keys.map((k,i)=>({address:k.address,delta_lamports:(BigInt(amount(post[i]))-BigInt(amount(pre[i]))).toString()}));const inner=meta.innerInstructions===null||meta.innerInstructions===undefined?null:arr(meta.innerInstructions).map(x=>{const o=obj(x);return {index:nat(o.index),instructions:arr(o.instructions).map(i=>instruction(i,s))};});if(inner===null)s.warn('INNER_INSTRUCTIONS_UNAVAILABLE');if((Array.isArray(meta.preTokenBalances)&&meta.preTokenBalances.length)||(Array.isArray(meta.postTokenBalances)&&meta.postTokenBalances.length))s.warn('TOKEN_BALANCE_CHANGES_NOT_IMPLEMENTED');return {...base,execution_status:failed?'failed':'success',transaction_error:failed?'TRANSACTION_ERROR':null,fee_lamports:amount(meta.fee),balance_changes:balances,inner_instructions:inner};}
function validateTx(x:unknown):string{if(typeof x!=='string'||x.length>1644)return invalid('Expected bounded serialized base64 transaction.');const b=bytes64(x);if(b.length<1||b.length>1232)return invalid('Invalid transaction size.');let n=0,p=0,shift=0;for(;;){const v=b[p++];if(v===undefined||p>3)return invalid('Invalid signature vector.');n|=(v&127)<<shift;if(!(v&128)){if(p>1&&(v&127)===0)return invalid('Noncanonical signature vector.');break;}shift+=7;}if(n>19)return invalid('Too many signatures.');const m=p+n*64;const first=b[m];if(first===undefined)return invalid('Missing transaction message.');if((first&128)!==0&&first!==128)throw new Fault('UNSUPPORTED_TX_VERSION','Only legacy/v0 simulation is supported.');const header=m+((first&128)!==0?1:0);if(b.length<header+36||b[header]!==n)return invalid('Invalid transaction message header.');return x;}

// Canonical EXP-001 legacy wire format: one fee payer/signer, one program, one instruction.
function hex(b:Uint8Array):string{return Array.from(b,v=>v.toString(16).padStart(2,'0')).join('');}
function concat(...parts:Uint8Array[]):Uint8Array{const out=new Uint8Array(parts.reduce((n,p)=>n+p.length,0));let i=0;for(const p of parts){out.set(p,i);i+=p.length;}return out;}
function byte(...v:number[]):Uint8Array{return Uint8Array.from(v);}
function b64(b:Uint8Array):string{return btoa(Array.from(b,v=>String.fromCharCode(v)).join(''));}
const failProof=():never=>{throw new Fault('SELF_TEST_NOT_VERIFIED','Transaction does not match the supported canonical successful self-test.');};
async function buildSelfTest(payer:string,program:string,s:Session):Promise<Dict>{
 if(payer===program)return invalid('Fee payer cannot equal program ID.');
 const a=await s.account(program);if(!a||a.executable!==true)throw new Fault('UNSUPPORTED_PROGRAM','Configured program is not executable.');
 const raw=obj(await s.rpc('getLatestBlockhash',[{commitment:'confirmed'}]));s.slot(obj(raw.context).slot);const v=obj(raw.value),blockhash=pubkey(v.blockhash),height=nat(v.lastValidBlockHeight);
 const challenge=crypto.getRandomValues(new Uint8Array(16));
 const data=concat(byte(0,1),challenge);
 const message=concat(byte(1,0,1,2),decode58(payer),decode58(program),decode58(blockhash),byte(1,1,1,0,18),data);
 return {type:'unsigned_self_test',program_id:program,fee_payer:payer,signer:payer,version:1,challenge:hex(challenge),blockhash,last_valid_block_height:String(height),message_base64:b64(message),transaction_base64:b64(concat(byte(1),new Uint8Array(64),message)),signed:false,submitted:false,public_event_on_submission:true};
}
async function verifySelfTest(signature:string,program:string,s:Session,expectedSigner?:string,expectedChallenge?:string):Promise<Dict>{
 const raw=await s.rpc('getTransaction',[signature,{encoding:'jsonParsed',commitment:'finalized',maxSupportedTransactionVersion:0}]);
 if(raw===null)throw new Fault('NOT_FOUND','Transaction not available at finalized commitment.');
 const r=obj(raw);s.slot(r.slot);if(r.version!=='legacy')return failProof();
 const t=obj(r.transaction),signatures=arr(t.signatures),msg=obj(t.message),keys=arr(msg.accountKeys),ixs=arr(msg.instructions);
 if(signatures.length!==1||signatures[0]!==signature||keys.length!==2||ixs.length!==1)return failProof();
 const payer=obj(keys[0]),prg=obj(keys[1]),ix=obj(ixs[0]);const signer=pubkey(payer.pubkey);
 if([payer,prg].some(k=>Object.hasOwn(k,'source')&&k.source!=='transaction'))return failProof();
 if(signer===program||payer.signer!==true||payer.writable!==true||prg.pubkey!==program||prg.signer!==false||prg.writable!==false||ix.programId!==program)return failProof();
 const accounts=arr(ix.accounts);if(accounts.length!==1||accounts[0]!==signer||typeof ix.data!=='string')return failProof();
 const data=decode58(ix.data);if(data.length!==18||data[0]!==0||data[1]!==1)return failProof();const challenge=hex(data.slice(2));
 if((expectedSigner!==undefined&&expectedSigner!==signer)||(expectedChallenge!==undefined&&expectedChallenge!==challenge))return failProof();
 const meta=obj(r.meta);if(meta.err!==null||!Array.isArray(meta.innerInstructions)||meta.innerInstructions.length!==0)return failProof();
 const logs=arr(meta.logMessages),event=`Program log: AISN_SELF_TEST_V1 signer=${signer} version=1 challenge=${challenge}`;
 // No other invocation may precede, follow, or enclose the event. Reject truncated/extra logs.
 if(logs.length!==4||logs[0]!==`Program ${program} invoke [1]`||logs[1]!==event||typeof logs[2]!=='string'||!new RegExp(`^Program ${program} consumed [0-9]+ of [0-9]+ compute units$`).test(logs[2])||logs[3]!==`Program ${program} success`)return failProof();
 const pre=arr(meta.preBalances),post=arr(meta.postBalances),fee=amount(meta.fee);if(pre.length!==2||post.length!==2||BigInt(amount(pre[0]))-BigInt(amount(post[0]))!==BigInt(fee)||amount(pre[1])!==amount(post[1]))return failProof();
 return {type:'verified_self_test',signature,program_id:program,signer,version:1,challenge,instruction_index:0,fee_lamports:fee,slot:r.slot,finalized:true,verification:'canonical_rpc_evidence',agent_identity_verified:false};
}

export class Gateway {
 private readonly network:typeof DEVNET|typeof MAINNET;private readonly programId:string|null;private readonly url:string;private readonly fetcher:typeof fetch;private readonly timeout:number;private readonly mainnetLocal:boolean;private readonly allowMainnetSimulation:boolean;private readonly maxCalls:number;private readonly retries:number;private readonly output:number;private readonly historyOutput:number;
 constructor(options:Options={}){
  this.network=options.network===undefined?DEVNET:options.network;
  this.mainnetLocal=options.mainnetLocal===true;
  this.allowMainnetSimulation=options.allowMainnetSimulation===true;
  if((options.mainnetLocal!==undefined&&typeof options.mainnetLocal!=='boolean')||(options.allowMainnetSimulation!==undefined&&typeof options.allowMainnetSimulation!=='boolean')||(this.mainnetLocal&&this.network!==MAINNET)||(this.allowMainnetSimulation&&!this.mainnetLocal))throw new Error('Invalid local Mainnet effect profile.');
  if(this.network!==DEVNET&&this.network!==MAINNET)throw new Error('Unsupported SDK network profile.');
  const rpc=this.network===MAINNET?configuredMainnetRpc(options.rpcUrl,options.programId):(options.rpcUrl??DEFAULT_RPC);
  if(this.network===MAINNET&&options.retries!==undefined&&options.retries!==0)throw new Error('Mainnet Read does not replay failed RPC attempts.');
  this.programId=options.programId??null;if(this.programId!==null&&(decode58(this.programId).length!==32||this.programId===SYSTEM))throw new Error('Invalid configured program ID');const u=new URL(rpc);if(u.protocol!=='https:'||u.username||u.password||u.hash)throw new Error('Trusted local RPC config must be HTTPS, without URL credentials or fragment.');this.url=u.href;this.fetcher=options.fetcher??fetch;this.timeout=limit(options.timeoutMs,15000,30000);this.maxCalls=limit(options.maxCalls,4,this.network===MAINNET?4:8);this.retries=this.network===MAINNET||options.retries===0?0:limit(options.retries,1,2);this.output=limit(options.maxResponseBytes,8192,32768);this.historyOutput=options.maxResponseBytes===undefined?16384:this.output;if(this.output<1024)throw new Error('Output budget too small.');}
 async run(operation:Operation,request:unknown):Promise<Envelope>{const localOp=this.mainnetLocal&&isMainnetLocalOperation(operation)?operation:null;const s=new Session(this.url,this.fetcher,this.timeout,localOp?Math.min(this.maxCalls,MN02_CALLS[localOp]):this.maxCalls,this.retries,this.network,this.mainnetLocal,localOp?MN02_METHODS[localOp]:undefined);let result:Dict|null=null;let error:Envelope['error']=null;let commitment:Envelope['evidence']['commitment']=null;try{
 const localPre=this.mainnetLocal?preflightMainnetLocal(operation,request,this.allowMainnetSimulation):null;
 if(localPre&&!localPre.ok)throw new Fault(localPre.code,localPre.message);
 const pre=this.network===MAINNET&&(!this.mainnetLocal||operation==='inspect'||operation==='discover')?preflightMainnetRead(operation,request):null;
 if(pre&&!pre.ok)throw new Fault(pre.code,pre.message);
 if(localOp&&localPre?.ok&&operation!=='inspect'&&operation!=='discover'){
  if(this.maxCalls<MN02_CALLS[localOp])throw new Fault('INVALID_INPUT','Configured operation RPC budget is too small.');
  const ctx:Mn02Context={...mn02Helpers,rpc:(m,p)=>s.rpc(m,p),slot:x=>s.slot(x),warn:w=>s.warn(w)};
  await s.check();commitment=operation==='transaction_status'?null:'confirmed';
  const d=localPre.request as Dict;
  result=operation==='portfolio'||operation==='history'?await executePortfolio(operation,d,ctx):
   operation==='simulate'?await executeSimulate(operation,d,ctx):await executeReads(operation,d,ctx);
 }
 else if(operation==='protocol_info'){
  input(request,['schema_version','network']);
  const configured=this.programId!==null;
  const metadata=structuredClone(PUBLIC_DISCOVERY);
  const discovery:ProtocolDiscovery={
   ...metadata,detail:'full',
   self_test_deployment:{...metadata.self_test_deployment,configuration:configured?'configured':'unconfigured'},
  };
  result={
   version:VERSION,program_id:this.programId,capabilities:PUBLIC_DISCOVERY.tools.map(tool=>tool.name),
   phase:'WP06',phase_semantics:PUBLIC_DISCOVERY.phase_semantics,self_test_available:configured,
   mainnet_execution:false,signing:false,submission:false,telemetry:'off',discovery,
  };
 }
 else if(operation==='prepare_feedback'){const d=input(request,['schema_version','network','sdk_version','type','operation','goal_summary','expected','actual','error_code','repro','suggested_capability','agent_model','public_posting_consent']);result=prepareFeedback(d,VERSION,invalid);}
 else if(operation==='inspect'||operation==='discover'){let t:ReadTarget;
 if(pre?.ok)t=pre.target;
 else {const d=input(request,operation==='inspect'?['schema_version','network','target','target_type','detail']:['schema_version','network','target'],this.network);if(d.detail!==undefined&&d.detail!=='compact')return invalid('Only compact detail is supported.');t=target(d.target,operation==='discover'?'address':d.target_type);}
 await s.check();commitment='confirmed';result=t.kind==='address'?await inspectAddress(t.value,s):await inspectTx(t.value,s);if(operation==='discover'&&result.type!=='program')throw new Fault('UNSUPPORTED_PROGRAM','Target is not an executable program.');}
 else if(operation==='simulate'){const d=input(request,['schema_version','network','transaction_base64']);const tx=validateTx(d.transaction_base64);await s.check();commitment='confirmed';const r=obj(await s.rpc('simulateTransaction',[tx,{encoding:'base64',commitment:'confirmed',sigVerify:false,replaceRecentBlockhash:true}]));s.slot(obj(r.context).slot);const v=obj(r.value),failed=txFailed(v);const logs=v.logs===null?null:arr(v.logs).slice(0,20).map(x=>text(x,200));if(Array.isArray(v.logs)&& (v.logs.length>20||v.logs.some(x=>typeof x==='string'&&x.length>200)))s.warn('LOGS_TRUNCATED');s.warn('SIMULATION_NOT_SIGNATURE_VERIFIED');result={type:'simulation',execution_status:failed?'failed':'success',transaction_error:failed?'SIMULATION_ERROR':null,compute_units:v.unitsConsumed===undefined||v.unitsConsumed===null?null:nat(v.unitsConsumed),logs,logs_trust:'untrusted_rpc_data',signature_verified:false,blockhash_replaced:true,submitted:false};}
 else if(operation==='build_self_test'||operation==='verify_self_test'){
 const d=input(request,operation==='build_self_test'?['schema_version','network','fee_payer']:['schema_version','network','signature','expected_signer','expected_challenge']);
 const t=target(operation==='build_self_test'?d.fee_payer:d.signature,operation==='build_self_test'?'address':'signature');
 const signer=d.expected_signer===undefined?undefined:target(d.expected_signer,'address').value;
 const challenge=d.expected_challenge;if(challenge!==undefined&&(typeof challenge!=='string'||!/^[0-9a-f]{32}$/.test(challenge)))return invalid('Expected lowercase 16-byte hex challenge.');
 if(!this.programId)throw new Fault('DEPLOYMENT_NOT_CONFIGURED','No verified Devnet deployment configured.');
 if(operation==='build_self_test'&&t.value===this.programId)return invalid('Fee payer cannot equal program ID.');
 await s.check();commitment=operation==='build_self_test'?'confirmed':'finalized';
 result=operation==='build_self_test'?await buildSelfTest(t.value,this.programId,s):await verifySelfTest(t.value,this.programId,s,signer,challenge as string|undefined);
 }
 else return invalid('Unsupported operation.');
 if(s.calls>0&&s.remain()<=0)throw new Fault('TIMEOUT','Operation deadline exceeded.',true);
 }catch(e){const f=e instanceof Fault?e:new Fault('INTERNAL_ERROR','Unexpected local failure.');result=null;error=publicError(f);}
 // getGenesisHash carries no commitment. A passed identity check alone is not
 // a business-method dispatch (its deadline or RPC budget can expire first).
 if(this.network===MAINNET&&s.calls<=1)commitment=null;
 const make=():Envelope=>({schema_version:1,sdk_version:VERSION,operation,status:error?'error':s.warnings.length?'partial':'ok',network:this.network,result,evidence:{rpc_methods:s.methods,slots:s.slots,commitment},warnings:s.warnings,usage:{rpc_calls:s.calls,elapsed_ms:Math.round(performance.now()-s.start)},error});
 let out=make();
 // Keep legacy protocol_info callers usable even at the minimum response budget.
 if(sizeOf(out)>this.output&&operation==='protocol_info'&&result){
  result={...result,discovery:{...DISCOVERY_REFERENCE}};
  out=make();
 }
 // The complete 50-row local history projection needs more than 8 KiB. An explicit
 // trusted budget always wins; neither other operations nor upstream caps change.
 const outputBudget=localOp==='history'?this.historyOutput:this.output;
 if(sizeOf(out)>outputBudget){s.warnings.length=0;result=null;error={code:'RESPONSE_LIMIT',retryable:false,message:'Normalized output exceeds configured byte limit.',remediation:'Use a smaller target or supported compact fixture.'};out=make();}
 return out;
 }
}
