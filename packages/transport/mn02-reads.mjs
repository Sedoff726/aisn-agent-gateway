// Shape validation precedes this binding check. No RPC, signature verification, or claims of chain finality.
import {decode58} from '../sdk/dist/index.js';
const isId=(v,n)=>{try{return typeof v==='string'&&decode58(v).length===n;}catch{return false;}};
const u64=s=>typeof s==='string'&&/^(?:0|[1-9][0-9]{0,19})$/.test(s)&&BigInt(s)<=18446744073709551615n;
const eq=(a,b)=>Array.isArray(a)&&a.length===b.length&&a.every((v,i)=>v===b[i]);
const warningSet=(a,b)=>Array.isArray(a)&&a.length===b.size&&new Set(a).size===b.size&&a.every(w=>b.has(w));
const sameRows=(rows,list,key)=>{
 if(!Array.isArray(rows)||!Array.isArray(list)||rows.length!==list.length||!rows.length||rows.length>10)return false;
 const seen=new Map();
 return rows.every((r,i)=>{
  if(r.index!==i||r[key]!==list[i])return false;
  const summary=JSON.stringify(Object.keys(r).filter(k=>k!=='index').sort().map(k=>[k,r[k]]));
  if(seen.has(list[i])&&seen.get(list[i])!==summary)return false;
  seen.set(list[i],summary);return true;
 });
};
export function readsMatches(name,request,r,evidence,warnings){
 try{
  if(r.type!==name)return false;
  const expect=new Set();
  if(name==='network_status'){
   if(!eq(evidence.rpc_methods,['getGenesisHash','getEpochInfo','getHealth'])||
     !eq(evidence.slots,[r.epoch_slot])||evidence.commitment!=='confirmed'||r.slot_index>=r.slots_in_epoch||
     (Object.hasOwn(request,'min_context_slot')&&r.epoch_slot<request.min_context_slot)||!u64(r.block_height))return false;
   if(r.provider_health==='unknown')expect.add('PROVIDER_HEALTH_UNAVAILABLE');
   if(r.transaction_count===null)expect.add('TRANSACTION_COUNT_UNAVAILABLE');else if(!u64(r.transaction_count))return false;
  }else if(name==='batch_read'){
   if(!eq(evidence.rpc_methods,['getGenesisHash','getMultipleAccounts'])||!eq(evidence.slots,[r.context_slot])||
     evidence.commitment!=='confirmed'||!sameRows(r.accounts,request.addresses,'address'))return false;
   for(const a of r.accounts){
    if(!isId(a.address,32))return false;
    if(a.state==='present'){
     if(!isId(a.owner,32)||!u64(a.lamports))return false;
     if(a.data_length===null)expect.add('ACCOUNT_SPACE_UNAVAILABLE');else if(!u64(a.data_length))return false;
    }
   }
  }else if(name==='transaction_status'){
   if(!eq(evidence.rpc_methods,['getGenesisHash','getSignatureStatuses'])||!eq(evidence.slots,[r.context_slot])||
     evidence.commitment!==null||r.search_transaction_history!==(request.search_transaction_history===true)||
     !sameRows(r.statuses,request.signatures,'signature'))return false;
   for(const a of r.statuses){
    if(!isId(a.signature,64))return false;
    if(a.state==='not_observed')expect.add('SIGNATURE_STATUS_NOT_OBSERVED');
    else {
     if(a.slot>r.context_slot)expect.add('SIGNATURE_STATUS_SLOT_AFTER_CONTEXT');
     if(a.confirmation_status===null)expect.add('CONFIRMATION_STATUS_UNAVAILABLE');
     else if(a.confirmation_status==='finalized'&&a.confirmations!==null)return false;
    }
   }
  }else return false;
  return warningSet(warnings,expect);
 }catch{return false;}
}
