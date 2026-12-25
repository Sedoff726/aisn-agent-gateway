// Mainnet Local: observations from a user-configured RPC, never a proof of ownership or completeness.
import type {Mn02Context,Mn02Helpers} from './mn02-types.js';

type D = Record<string,unknown>;
const MN_B_PROGRAMS = [
  ['spl-token','TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'],
  ['spl-token-2022','TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'],
] as const;
const MN_B_POSITIONS = 20;
type BProgram = typeof MN_B_PROGRAMS[number][0];
type Position = {account:string;mint:string;program:BProgram;raw_amount:string;decimals:number;extension_status:string};
function inputId(x:unknown,width:number,h:Mn02Helpers):string {
  if(typeof x!=='string'||x.length>88)return h.invalid('Invalid address or cursor.');
  try{if(h.decode58(x).length!==width)return h.invalid('Invalid address or cursor.');}
  catch{return h.invalid('Invalid address or cursor.');}
  return x;
}
export function preflightPortfolio(name:string,request:D,h:Mn02Helpers): D {
  if(name!=='portfolio'&&name!=='history')return h.invalid('Unsupported wallet observation.');
  const fields=['schema_version','network','address',...(name==='history'?['before','until','limit']:[])];
  if(Object.keys(request).some(k=>!fields.includes(k))||request.schema_version!==1||request.network!=='solana-mainnet')return h.invalid('Invalid Mainnet Local input.');
  const address=inputId(request.address,32,h);
  const out:D={schema_version:1,network:'solana-mainnet',address};
  if(name==='history'){
    const limit=Object.hasOwn(request,'limit')?request.limit:10;
    if(typeof limit!=='number'||!Number.isInteger(limit)||limit<1||limit>50)return h.invalid('History limit must be 1..50.');
    out.limit=limit;
    for(const k of ['before','until'])if(Object.hasOwn(request,k))out[k]=inputId(request[k],64,h);
    if(out.before!==undefined&&out.before===out.until)return h.invalid('Cursor bounds must differ.');
  }
  return out;
}
function tokenPosition(raw:unknown,program:BProgram,id:string,wallet:string,h:Mn02Context,seen:Set<string>):Position|null {
  const item=h.obj(raw),account=h.pubkey(item.pubkey),a=h.obj(item.account);
  if(seen.has(account)||a.owner!==id||a.executable!==false)return h.malformed();
  seen.add(account);
  if(Array.isArray(a.data)){ // jsonParsed may fall back to binary. Do NOT infer wallet, mint or amount.
    if(a.data.length!==2||a.data[1]!=='base64'||typeof a.data[0]!=='string'||!a.data[0].length||
      a.data[0].length%4!==0||!/^[A-Za-z0-9+/]*={0,2}$/.test(a.data[0]))return h.malformed();
    return null;
  }
  const d=h.obj(a.data),parsed=h.obj(d.parsed),i=h.obj(parsed.info),ta=h.obj(i.tokenAmount);
  if(d.program!==program||parsed.type!=='account'||i.owner!==wallet)return h.malformed();
  const mint=h.pubkey(i.mint),decimals=h.nat(ta.decimals);
  if(decimals>255||typeof ta.amount!=='string')return h.malformed(); // no uiAmount/floating point
  const raw_amount=h.amount(ta.amount);
  let extension_status='not_applicable';
  if(program==='spl-token-2022'){
    if(i.extensions===undefined){extension_status='unconfirmed';}
    else{
      const names=h.arr(i.extensions).map(v=>h.obj(v).extension);
      if(names.some(v=>typeof v!=='string'||!v.length))return h.malformed();
      extension_status=names.some(v=>v!=='immutableOwner')?'unsupported':'base_only';
    }
  }
  return {account,mint,program,raw_amount,decimals,extension_status};
}
function rollup(rows:Position[]){
  const buckets=new Map<string,{sum:bigint;decimals:number;conflict:boolean}>();
  for(const p of rows){
    const t=buckets.get(p.mint)??{sum:0n,decimals:p.decimals,conflict:false};
    t.sum+=BigInt(p.raw_amount);t.conflict||=t.decimals!==p.decimals;buckets.set(p.mint,t);
  }
  const totals=[],conflicting_mints=[];
  for(const [mint,b] of buckets){if(b.conflict)conflicting_mints.push(mint);else totals.push({mint,raw_amount:String(b.sum),decimals:b.decimals});}
  return {totals,conflicting_mints};
}
async function portfolio(d:D,h:Mn02Context):Promise<D>{
  const wallet=d.address as string;
  const balance=h.obj(await h.rpc('getBalance',[wallet,{commitment:'confirmed'}]));
  const sol_lamports=h.amount(balance.value),sol_slot=h.slot(h.obj(balance.context).slot);
  const branches:D[]=[],positions:Position[]=[],seen=new Set<string>();
  let truncated=false;
  for(const [program,id] of MN_B_PROGRAMS){
    let raw:unknown;
    try{raw=await h.rpc('getTokenAccountsByOwner',[wallet,{programId:id},{encoding:'jsonParsed',commitment:'confirmed'}]);}
    catch(e){
      // A transport failure can leave this provider branch unknown. Budget, oversize, deadline
      // and rate-limit failures are not swallowed; no retries, no next provider.
      if(!e||typeof e!=='object'||!('code' in e)||e.code!=='RPC_UNAVAILABLE'||
        !(e instanceof Error)||!['RPC rejected request.','RPC transport failed.'].includes(e.message)&&!/^RPC HTTP 5\d\d$/.test(e.message))throw e;
      h.warn('TOKEN_PROGRAM_UNAVAILABLE');
      branches.push({program,status:'unavailable',slot:null,observed_rows:null,undecoded_rows:null,returned_rows:0});continue;
    }
    const r=h.obj(raw),values=h.arr(r.value),slot=h.slot(h.obj(r.context).slot);
    let returned=0,undecoded=0;
    for(const row of values){
      const p=tokenPosition(row,program,id,wallet,h,seen);
      if(!p){undecoded++;continue;}
      if(positions.length===MN_B_POSITIONS){truncated=true;continue;}
      positions.push(p);returned++;
      if(p.extension_status==='unconfirmed'||p.extension_status==='unsupported')h.warn('TOKEN_EXTENSIONS_NOT_VERIFIED');
    }
    if(undecoded)h.warn('TOKEN_ROWS_UNDECODED');
    branches.push({program,status:'observed',slot,observed_rows:values.length,undecoded_rows:undecoded,returned_rows:returned});
  }
  if(truncated)h.warn('PORTFOLIO_POSITIONS_TRUNCATED');
  const sums=truncated?{totals:[],conflicting_mints:[]}:rollup(positions);
  if(sums.conflicting_mints.length)h.warn('MINT_DECIMALS_CONFLICT');
  return {type:'portfolio',address:wallet,scope:'observed_at_provider_only',zero_balances:'included',sol_lamports,sol_slot,
    position_cap:MN_B_POSITIONS,positions,branches,truncated,totals_scope:truncated?'withheld_on_truncation':'retained_positions_only',...sums};
}
async function history(d:D,h:Mn02Context):Promise<D>{
  const limit=d.limit as number;
  const opts:D={commitment:'confirmed',limit};
  for(const k of ['before','until'])if(d[k]!==undefined)opts[k]=d[k];
  const rows=h.arr(await h.rpc('getSignaturesForAddress',[d.address,opts]));
  if(rows.length>limit)return h.malformed();
  const seen=new Set<string>();let lastSlot=Infinity;
  const entries=rows.map(raw=>{
    const row=h.obj(raw),signature=row.signature;
    if(typeof signature!=='string'||signature.length>88)return h.malformed();
    try{if(h.decode58(signature).length!==64)return h.malformed();}catch{return h.malformed();}
    const slot=h.nat(row.slot);
    if(seen.has(signature)||signature===d.before||signature===d.until||slot>lastSlot)return h.malformed();seen.add(signature);lastSlot=slot;
    const block_time=row.blockTime??null;
    if(block_time!==null&&(typeof block_time!=='number'||!Number.isSafeInteger(block_time)))return h.malformed();
    if(!Object.hasOwn(row,'err'))return h.malformed();
    let execution_status:string,transaction_error:string|null;
    if(row.err===null){execution_status='success';transaction_error=null;}
    else{
      const e=row.err;
      if(!(typeof e==='string'&&e.length>0)&&!(e&&typeof e==='object'&&!Array.isArray(e)&&Object.keys(e).length===1))return h.malformed();
      try{h.txFailed(row);execution_status='failed';transaction_error='TRANSACTION_ERROR';}
      catch{h.warn('HISTORY_UNRECOGNIZED_ERROR');execution_status='unknown';transaction_error='UNRECOGNIZED_ERROR';}
    }
    const conf=row.confirmationStatus??null;
    if(conf!==null&&(typeof conf!=='string'||!['processed','confirmed','finalized'].includes(conf)))return h.malformed();
    return {signature,slot,block_time,confirmation_status:conf,execution_status,transaction_error};
  });
  // Signature slots are historical transaction slots, not query context slots.
  return {type:'history',address:d.address,limit,scope:'provider_retention_only',entries,next_before:entries.length===limit?entries[entries.length-1]!.signature:null};
}
export async function executePortfolio(name:string,request:D,ctx:Mn02Context):Promise<D>{
  if(name==='portfolio')return portfolio(request,ctx);
  if(name==='history')return history(request,ctx);
  return ctx.invalid('Unsupported wallet observation.');
}
