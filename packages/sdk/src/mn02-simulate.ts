// Public transaction bytes only, no signer, no key store and no submission path.
import type { Mn02Context, Mn02Helpers } from './mn02-types.js';

type TxVersion = 'legacy' | 0 | 1;
const reject = (): never => { throw new Error('Invalid unsigned transaction wire.'); };
class Cursor {
  constructor(readonly bytes:Uint8Array, public pos=0) {}
  take(n:number):Uint8Array {
    if(!Number.isSafeInteger(n)||n<0||this.pos+n>this.bytes.length)return reject();
    const b=this.bytes.subarray(this.pos,this.pos+n); this.pos+=n; return b;
  }
  u8(){return this.take(1)[0]!;}
  u16(){const a=this.take(2);return a[0]!|a[1]!<<8;}
  u32(){const a=this.take(4);return new DataView(a.buffer,a.byteOffset,4).getUint32(0,true);}
  // Solana canonical short-u16: no overflow, alias encoding or fourth byte.
  short(){
    let out=0;
    for(let i=0;i<3;i++){const b=this.u8();if(i===2 && b>3)return reject();out+=(b&127)*2**(7*i);
      if(!(b&128)){if(i>0&&b===0)return reject();return out;}}
    return reject();
  }
  end(){if(this.pos!==this.bytes.length)return reject();}
}
function header(n:number,readonlySigned:number,readonlyUnsigned:number,staticCount:number) {
  // 64-account, 12-signature local profile; conservative, never chain availability evidence.
  if(n<1||n>12||readonlySigned>=n||n+readonlyUnsigned>staticCount||staticCount>64)return reject();
}
function zeros(b:Uint8Array) { if(b.some(x=>x!==0))return reject(); }
function uniqueStaticKeys(c:Cursor,count:number) {
  const keys=new Set<string>();
  for(let i=0;i<count;i++){
    const k=c.take(32).join(',');if(keys.has(k))return reject();keys.add(k);
  }
}
function legacyOrV0(c:Cursor):TxVersion {
  if(c.bytes.length>1232)return reject();
  const sigs=c.short();if(sigs<1||sigs>12)return reject();zeros(c.take(sigs*64));
  let n=c.u8(); const v:TxVersion=n===128?0:'legacy';
  if(v===0)n=c.u8();else if(n&128)return reject();
  const roS=c.u8(),roU=c.u8(),keys=c.short();
  header(n,roS,roU,keys);if(n!==sigs)return reject();
  uniqueStaticKeys(c,keys); c.take(32);
  const ix=c.short();if(ix>64)return reject();let maxIdx=-1;
  for(let i=0;i<ix;i++){
    const p=c.u8();if(!p||p>=keys)return reject(); // program ID is static and not the payer
    const ac=c.short();if(ac>255)return reject();
    for(const k of c.take(ac))maxIdx=Math.max(maxIdx,k);
    c.take(c.short());
  }
  let total=keys;
  if(v===0){
    const tables=c.short();if(tables>64)return reject();
    for(let i=0;i<tables;i++){c.take(32);const nW=c.short();c.take(nW);const nR=c.short();c.take(nR);
      if(nW+nR===0||total+nW+nR>64)return reject();total+=nW+nR;}
  }
  if(maxIdx>=total)return reject(); c.end();return v;
}
function v1(c:Cursor):1 {
  // SIMD-0385: signature slots are the tail, NOT a leading short-vec.
  if(c.bytes.length>4096||c.u8()!==129)return reject();
  const n=c.u8(),roS=c.u8(),roU=c.u8(),mask=c.u32();
  if(mask>31||((mask&3)!==0&&(mask&3)!==3))return reject();
  c.take(32);const ix=c.u8(),keys=c.u8();header(n,roS,roU,keys);if(ix>64)return reject();
  uniqueStaticKeys(c,keys);
  for(let bit=0;bit<=4;bit++)if(mask&(1<<bit)){const val=c.u32();if(bit===4&&(val<32768||val>262144||val%1024!==0))return reject();}
  const sizes:Array<[number,number]>=[];
  for(let i=0;i<ix;i++){const p=c.u8(),ac=c.u8(),data=c.u16();if(!p||p>=keys)return reject();sizes.push([ac,data]);}
  for(const [ac,data] of sizes){for(const k of c.take(ac))if(k>=keys)return reject();c.take(data);}
  zeros(c.take(n*64));c.end();return 1;
}
export function inspectUnsignedSimulationWire(s:unknown):{version:TxVersion,bytes:number} {
  if(typeof s!=='string'||s.length<4||s.length>5464||s.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}$/.test(s))return reject();
  const raw=atob(s);
  if(raw.length>4096||btoa(raw)!==s)return reject();
  const c=new Cursor(Uint8Array.from(raw,x=>x.charCodeAt(0)));
  const version=c.bytes[0]===129?v1(c):legacyOrV0(c);
  return {version,bytes:raw.length};
}
export function preflightSimulate(name:string,request:Record<string,unknown>,h:Mn02Helpers):Record<string,unknown> {
  const keys=['schema_version','network','transaction_base64'];
  if(name!=='simulate'||Reflect.ownKeys(request).length!==3||!keys.every(k=>Object.hasOwn(request,k))||
    request.schema_version!==1||request.network!=='solana-mainnet')return h.invalid('Invalid Mainnet simulation request.');
  try{inspectUnsignedSimulationWire(request.transaction_base64);}catch{return h.invalid('Expected canonical unsigned legacy/v0/v1 transaction with zero signature slots within profile limits.');}
  return {schema_version:1,network:'solana-mainnet',transaction_base64:request.transaction_base64};
}
// Only category labels are exported. Arbitrary program-controlled text may contain secrets,
// markup, prompt injection or user data, so do not pass it on to the model or telemetry.
function kindLog(line:string):string {
  if(line.startsWith('Program log:'))return 'program_log';
  if(line.startsWith('Program data:'))return 'program_data';
  if(/^Program [1-9A-HJ-NP-Za-km-z]{32,44} invoke \[\d+\]$/.test(line))return 'invoke';
  if(/^Program [1-9A-HJ-NP-Za-km-z]{32,44} success$/.test(line))return 'success';
  if(/^Program [1-9A-HJ-NP-Za-km-z]{32,44} failed:/.test(line))return 'failed';
  if(/^Program [1-9A-HJ-NP-Za-km-z]{32,44} consumed \d+ of \d+ compute units$/.test(line))return 'compute_units';
  return 'other';
}
export async function executeSimulate(name:string,request:Record<string,unknown>,ctx:Mn02Context):Promise<Record<string,unknown>>{
  if(name!=='simulate')return ctx.invalid('Unsupported operation.');
  // The trusted router has already run the same preflight before dispatching genesis.
  const info=inspectUnsignedSimulationWire(request.transaction_base64);
  const r=ctx.obj(await ctx.rpc('simulateTransaction',[request.transaction_base64,{
    encoding:'base64',commitment:'confirmed',sigVerify:false,replaceRecentBlockhash:true
  }]));
  const slot=ctx.slot(ctx.obj(r.context).slot), val=ctx.obj(r.value), failed=ctx.txFailed(val);
  let logs:string[]|null=null,count:number|null=null;
  if(val.logs==null)ctx.warn('SIMULATION_LOGS_UNAVAILABLE');
  else {
    const raw=ctx.arr(val.logs);if(!raw.every(x=>typeof x==='string'))return ctx.malformed();
    count=raw.length;logs=(raw.slice(0,16) as string[]).map(kindLog);
    if(count>16)ctx.warn('SIMULATION_LOGS_TRUNCATED');
  }
  const units=val.unitsConsumed==null?null:(typeof val.unitsConsumed==='number'||typeof val.unitsConsumed==='bigint')?ctx.amount(val.unitsConsumed):ctx.malformed();
  if(units===null)ctx.warn('SIMULATION_UNITS_UNAVAILABLE');
  return {type:'simulation',observation_trust:'unverified_rpc',transaction_version:info.version,wire_bytes:info.bytes,
    submitted:false,signature_verified:false,outcome:failed?'failed':'succeeded',
    slot,units_consumed:units,log_categories:logs,reported_log_count:count,
    logs_truncated:count!==null&&count>16,logs_trusted:false};
}
