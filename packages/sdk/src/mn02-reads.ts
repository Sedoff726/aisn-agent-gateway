import type {Mn02Context,Mn02Helpers} from './mn02-types.js';

type Row = Record<string,unknown>;
const maxItems=10; // Two RPCs including genesis, one context, no implicit per-key calls.
const allowed: Record<string,readonly string[]>={
 network_status:['min_context_slot'],batch_read:['addresses'],transaction_status:['signatures','search_transaction_history'],
};
const has=(x:Row,k:string)=>Object.hasOwn(x,k);
const safeNat=(x:unknown):x is number=>typeof x==='number' && Number.isSafeInteger(x) && x>=0;
const idList=(x:unknown,width:number,h:Mn02Helpers):readonly string[]=>{
 if(!Array.isArray(x)||x.length<1||x.length>maxItems)return h.invalid('Expected 1..10 identifiers.');
 const out:string[]=[];
 for(let i=0;i<x.length;i++){
  const v=x[i]; if(typeof v!=='string'||v.length>(width===32?44:88)||h.decode58(v).length!==width)
   return h.invalid('Identifier has the wrong Base58 width.');
  out.push(v);
 }
 return Object.freeze(out);
};
export function preflightReads(name:string,r:Row,h:Mn02Helpers):Row{
 if(!Object.hasOwn(allowed,name)||r.schema_version!==1||r.network!=='solana-mainnet'||
    Object.keys(r).some(k=>!['network','schema_version',...allowed[name]!].includes(k)))
   return h.invalid('Invalid read profile request.');
 const base={network:'solana-mainnet',schema_version:1};
 if(name==='network_status'){
  if(has(r,'min_context_slot')&&!safeNat(r.min_context_slot))return h.invalid('Invalid minimum context slot.');
  return has(r,'min_context_slot')?{...base,min_context_slot:r.min_context_slot}:base;
 }
 if(name==='batch_read')return {...base,addresses:idList(r.addresses,32,h)};
 if(has(r,'search_transaction_history')&&typeof r.search_transaction_history!=='boolean')return h.invalid('History-search flag must be boolean.');
 return {...base,signatures:idList(r.signatures,64,h),search_transaction_history:r.search_transaction_history??false};
}
const rawU64=(v:unknown,c:Mn02Context)=>typeof v==='number'||typeof v==='bigint'?c.amount(v):c.malformed();
const getBool=(v:unknown,c:Mn02Context)=>typeof v==='boolean'?v:c.malformed();
// Exact comparison of a legacy status mirror within already byte/depth-bounded JSON.
function equivalent(a:unknown,b:unknown):boolean{
 if(a===b)return true;
 if(a===null||b===null||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return false;
 const x=a as Row,y=b as Row,keys=Object.keys(x);
 return keys.length===Object.keys(y).length&&keys.every(k=>has(y,k)&&equivalent(x[k],y[k]));
}
function rejectInconsistentDuplicates(rows:Row[],ids:readonly string[],c:Mn02Context){
 const seen=new Map<string,string>();
 for(let i=0;i<rows.length;i++){
  const {index:_,...row}=rows[i]!;const wire=JSON.stringify(row), id=ids[i]!;
  if(seen.has(id)&&seen.get(id)!==wire)c.malformed();
  seen.set(id,wire);
 }
}
export async function executeReads(name:string,r:Row,c:Mn02Context):Promise<Row>{
 if(name==='network_status'){
  const config:Row={commitment:'confirmed'};if(has(r,'min_context_slot'))config.minContextSlot=r.min_context_slot;
  const e=c.obj(await c.rpc('getEpochInfo',[config]));
  const slot=c.nat(e.absoluteSlot), epoch=c.nat(e.epoch), ix=c.nat(e.slotIndex), slots=c.nat(e.slotsInEpoch);
  if(slots===0||ix>=slots||(has(r,'min_context_slot')&&slot<(r.min_context_slot as number)))return c.malformed();
  const height=rawU64(e.blockHeight,c), count=e.transactionCount==null?null:rawU64(e.transactionCount,c);
  c.slot(slot);if(count===null)c.warn('TRANSACTION_COUNT_UNAVAILABLE');
  let returned:unknown,unavailable=false;
  try{returned=await c.rpc('getHealth',[]);}catch(err){
   // Preserve malformed response, local admission/budget and timeout/rate-limit
   // faults. Only a dispatched RPC rejection/transport failure can yield a
   // useful epoch snapshot with health unobserved (not 'unhealthy').
   const e=err as {code?:unknown;message?:unknown};
   if(e?.code!=='RPC_UNAVAILABLE'||typeof e.message!=='string'||
     !(e.message==='RPC rejected request.'||e.message==='RPC transport failed.'||/^RPC HTTP [45][0-9]{2}$/.test(e.message)))throw err;
   unavailable=true;c.warn('PROVIDER_HEALTH_UNAVAILABLE');
  }
  if(!unavailable&&returned!=='ok')return c.malformed();
  return {type:'network_status',epoch_slot:slot,epoch,slot_index:ix,slots_in_epoch:slots,block_height:height,
   transaction_count:count,provider_health:unavailable?'unknown':'ok',health_slot:null,health_timestamp:null};
 }
 if(name==='batch_read'){
  const addresses=r.addresses as string[];
  const x=c.obj(await c.rpc('getMultipleAccounts',[addresses,{commitment:'confirmed',encoding:'base64',dataSlice:{offset:0,length:0}}]));
  const slot=c.nat(c.obj(x.context).slot), values=c.arr(x.value);if(values.length!==addresses.length)return c.malformed();c.slot(slot);
  const rows=values.map((v,index):Row=>{
   const base={index,address:addresses[index]!};
   if(v===null)return {...base,state:'not_found_at_context'};
   const item=c.obj(v);if(!Array.isArray(item.data)||item.data.length!==2||item.data[0]!==''||item.data[1]!=='base64')return c.malformed();
   const owner=c.pubkey(item.owner), executable=getBool(item.executable,c),lamports=rawU64(item.lamports,c);
   const length=item.space==null?null:rawU64(item.space,c);if(length===null)c.warn('ACCOUNT_SPACE_UNAVAILABLE');
   return {...base,state:'present',owner,executable,lamports,data_length:length};
  });
  rejectInconsistentDuplicates(rows,addresses,c);
  return {type:'batch_read',context_slot:slot,accounts:rows};
 }
 if(name!=='transaction_status')return c.invalid('Unknown read operation.');
 const signatures=r.signatures as string[], history=r.search_transaction_history===true;
 // Do not request or imply confirmed commitment: older providers ignore that field.
 const x=c.obj(await c.rpc('getSignatureStatuses',[signatures,{searchTransactionHistory:history}]));
 const slot=c.nat(c.obj(x.context).slot),values=c.arr(x.value);if(values.length!==signatures.length)return c.malformed();c.slot(slot);
 const rows=values.map((v,index):Row=>{
  const base={index,signature:signatures[index]!};
  if(v===null){c.warn('SIGNATURE_STATUS_NOT_OBSERVED');return {...base,state:'not_observed'};}
  const item=c.obj(v),txSlot=c.nat(item.slot), conf=item.confirmations===null?null:c.nat(item.confirmations);
  const status=item.confirmationStatus??null;
  if(status!==null&&(status!=='processed'&&status!=='confirmed'&&status!=='finalized'))return c.malformed();
  if(status==='finalized'&&conf!==null)return c.malformed();
  if(status===null)c.warn('CONFIRMATION_STATUS_UNAVAILABLE');
  // The RPC labels the response with its bank slot; status cache/history may
  // be observed later. Preserve both slots without certifying a snapshot.
  if(txSlot>slot)c.warn('SIGNATURE_STATUS_SLOT_AFTER_CONTEXT');
  const failed=c.txFailed(item);
  if(has(item,'status')){
   const mirror=c.obj(item.status), tag=failed?'Err':'Ok';
   if(Object.keys(mirror).length!==1||!has(mirror,tag)||!equivalent(mirror[tag],item.err))return c.malformed();
  }
  return {...base,state:'observed',slot:txSlot,confirmations:conf,confirmation_status:status,outcome:failed?'rpc_reported_error':'rpc_reported_success'};
 });
 rejectInconsistentDuplicates(rows,signatures,c);
 return {type:'transaction_status',context_slot:slot,search_transaction_history:history,statuses:rows};
}
