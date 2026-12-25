// Applies to successful/partial results AFTER the canonical input/output shape gates.
// Compares request binding and reported observations, never independent chain evidence.
import {decode58} from '../sdk/dist/index.js';
const validId=(x,n)=>typeof x==='string' && x.length<=88 && decode58(x).length===n;
const same=(a,b)=>a.length===b.length&&a.every((v,i)=>v===b[i]);
const programs=['spl-token','spl-token-2022'];
const maxU64=(1n<<64n)-1n;
function portfolio(request,r,e,w){
 if(!same(e.rpc_methods,['getGenesisHash','getBalance','getTokenAccountsByOwner','getTokenAccountsByOwner'])||
   BigInt(r.sol_lamports)>maxU64||r.branches.length!==2)return false;
 const seen=new Set(),mints=new Map(),ws=new Set(),slots=[r.sol_slot];
 let written=0,omitted=false;
 for(let i=0;i<2;i++){
   const b=r.branches[i],program=programs[i];
   if(b.program!==program)return false;
   if(b.status==='unavailable'){
     if(b.returned_rows!==0||b.observed_rows!==null||b.undecoded_rows!==null||b.slot!==null)return false;
     ws.add('TOKEN_PROGRAM_UNAVAILABLE');continue;
   }
   if(b.slot===null||b.observed_rows===null||b.undecoded_rows===null||b.undecoded_rows>b.observed_rows)return false;
   if(!slots.includes(b.slot))slots.push(b.slot);
   const usable=b.observed_rows-b.undecoded_rows, keep=Math.min(usable,r.position_cap-written);
   if(b.returned_rows!==keep||written+keep>r.positions.length)return false;
   if(b.undecoded_rows)ws.add('TOKEN_ROWS_UNDECODED');
   if(keep<usable)omitted=true;
   for(const p of r.positions.slice(written,written+keep)){
     if(p.program!==program||seen.has(p.account)||!validId(p.account,32)||!validId(p.mint,32)||BigInt(p.raw_amount)>maxU64)return false;
     seen.add(p.account);
     if((p.program==='spl-token')!==(p.extension_status==='not_applicable'))return false;
     if(['unsupported','unconfirmed'].includes(p.extension_status))ws.add('TOKEN_EXTENSIONS_NOT_VERIFIED');
     const b=mints.get(p.mint)??{decimals:p.decimals,sum:0n,conflict:false};
     b.conflict||=b.decimals!==p.decimals;b.sum+=BigInt(p.raw_amount);mints.set(p.mint,b);
   }
   written+=keep;
 }
 if(slots.length>1)ws.add('NON_ATOMIC_SLOTS');
 if(written!==r.positions.length||!same(slots,e.slots)||r.truncated!==omitted)return false;
 if(omitted){
   if(r.totals_scope!=='withheld_on_truncation'||r.totals.length||r.conflicting_mints.length)return false;
   ws.add('PORTFOLIO_POSITIONS_TRUNCATED');
 }else{
   if(r.totals_scope!=='retained_positions_only')return false;
   let t=0,c=0;
   for(const [mint,b] of mints)if(b.conflict){
     if(r.conflicting_mints[c++]!==mint)return false;
     ws.add('MINT_DECIMALS_CONFLICT');
   }else{
     const total=r.totals[t++];if(!total||total.mint!==mint||total.decimals!==b.decimals||total.raw_amount!==b.sum.toString())return false;
   }
   if(t!==r.totals.length||c!==r.conflicting_mints.length)return false;
 }
 return ws.size===w.length&&new Set(w).size===w.length&&w.every(x=>ws.has(x));
}
function history(q,r,e,w){
 if(!same(e.rpc_methods,['getGenesisHash','getSignaturesForAddress'])||e.slots.length||r.limit!==(q.limit??10)||r.entries.length>r.limit)return false;
 const seen=new Set();let last=Infinity,unknown=false;
 for(const a of r.entries){
   if(!validId(a.signature,64)||seen.has(a.signature)||a.signature===q.before||a.signature===q.until||a.slot>last)return false;
   last=a.slot;seen.add(a.signature);
   if(a.execution_status==='unknown')unknown=true;
   if(a.transaction_error!==({success:null,failed:'TRANSACTION_ERROR',unknown:'UNRECOGNIZED_ERROR'})[a.execution_status])return false;
 }
 return r.next_before===(r.entries.length===r.limit?r.entries.at(-1).signature:null)&&
   (unknown?same(w,['HISTORY_UNRECOGNIZED_ERROR']):w.length===0);
}
export function portfolioMatches(name,request,result,evidence,warnings){
 try{return result.type===name&&validId(request.address,32)&&request.address===result.address&&evidence.commitment==='confirmed'&&
   (name==='portfolio'?portfolio(request,result,evidence,warnings):name==='history'&&history(request,result,evidence,warnings));}
 catch{return false;}
}
