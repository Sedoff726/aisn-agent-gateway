import { decode58 as mnDecode58 } from '../sdk/dist/index.js';
// Closed schema vocabulary enforced by the generator. Caller supplies bounded JSON.
const mnObject=v=>v!==null && typeof v==='object' && !Array.isArray(v);
const typeOK = (v,t) => t==='object'?mnObject(v):t==='array'?Array.isArray(v):
  t==='null'?v===null:t==='integer'?Number.isSafeInteger(v):
  t==='number'?Number.isFinite(v):typeof v===t;
function accepts(s,v) {
  if (s===true || s===false) return s;
  if (Object.hasOwn(s,'const') && !Object.is(s.const,v)) return false;
  if (s.enum && !s.enum.includes(v)) return false;
  if (s.type && ![s.type].flat().some(t=>typeOK(v,t))) return false;
  if (typeof v==='string' && (v.length<(s.minLength??0) || v.length>(s.maxLength??Infinity)
    || (s.pattern && !new RegExp(s.pattern,'u').test(v)))) return false;
  if (typeof v==='number' && (v<(s.minimum??-Infinity) || v>(s.maximum??Infinity))) return false;
  if (Array.isArray(v) && (v.length<(s.minItems??0) || v.length>(s.maxItems??Infinity)
    || (s.uniqueItems && new Set(v.map(x=>JSON.stringify(x))).size!==v.length)
    || (s.prefixItems && !s.prefixItems.every((sub,i)=>i>=v.length || accepts(sub,v[i])))
    || (s.items && !v.slice(s.prefixItems?.length??0).every(x=>accepts(s.items,x))))) return false;
  if (mnObject(v)) {
    if (s.required && !s.required.every(k=>Object.hasOwn(v,k))) return false;
    for (const k of Object.keys(v)) {
      if (s.properties && Object.hasOwn(s.properties,k)) { if (!accepts(s.properties[k],v[k])) return false; }
      else if (s.additionalProperties===false) return false;
    }
  }
  if (s.allOf && !s.allOf.every(x=>accepts(x,v))) return false;
  if (s.anyOf && !s.anyOf.some(x=>accepts(x,v))) return false;
  if (s.oneOf && s.oneOf.filter(x=>accepts(x,v)).length!==1) return false;
  if (s.if) { const branch=accepts(s.if,v)?s.then:s.else; if (branch && !accepts(branch,v)) return false; }
  return true;
}
const MN_SYSTEM='11111111111111111111111111111111';
const MN_SPL='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const MN_SPL22='TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const MN_LOADERS=new Map([
  ['BPFLoaderUpgradeab1e11111111111111111111111','loader-v3'],
  ['BPFLoader1111111111111111111111111111111111','loader-v1'],
  ['BPFLoader2111111111111111111111111111111111','loader-v2'],
  ['NativeLoader1111111111111111111111111111111','native'],
  ['LoaderV411111111111111111111111111111111111','loader-v4'],
]);
function mnId(v,bytes=32){
  if(typeof v!=='string')return false;
  try{return mnDecode58(v).length===bytes;}catch{return false;}
}
const mnMaybeId=v=>v===null||mnId(v);
const mnHas=(v,k)=>Object.hasOwn(v,k);
const mnTokenOwner=o=>o===MN_SPL||o===MN_SPL22;
// Known fields belong to the SDK variant that actually emits them; unrelated
// future fields need not be discarded. Nothing here proves the provider's data.
const accountVariants=[
  [['program'],['loader','idl_status','upgrade_authority','upgrade_authority_status','programdata_address','deployment_slot']],
  [['mint'],['supply','mint_authority','freeze_authority']],
  [['token_account'],['amount','mint','token_owner','state','delegate','close_authority']],
  [['multisig'],['required_signers','valid_signers','signers']],
  [['mint','multisig'],['initialized']],
  [['mint','token_account'],['decimals']],
  [['mint','token_account','multisig','unsupported_token_structure'],['token_program']],
  [['mint','token_account','multisig'],['extensions']],
];
const mnAccountFields=['address','owner','lamports','executable','data_length',...accountVariants.flatMap(([,fields])=>fields)];
const mnTxFields=['transaction_config','signature','slot','version','block_time','accounts','instructions','inner_instructions',
  'fee_lamports','balance_changes','execution_status','transaction_error'];
function mnProgram(r,n,w){
  if(!w.includes('IDL_UNAVAILABLE') || r.loader!==(MN_LOADERS.get(r.owner)??'unknown'))return false;
  const unknownLoader=r.loader==='unknown'||r.loader==='loader-v4', v3=r.loader==='loader-v3';
  const pd=mnHas(r,'programdata_address'), deployed=mnHas(r,'deployment_slot'), state=r.upgrade_authority_status;
  if(w.includes('UNSUPPORTED_PROGRAM')!==unknownLoader || w.includes('PROGRAMDATA_UNAVAILABLE')!==(v3&&state==='unknown'))return false;
  if(!v3)return n===2 && !pd && !deployed && r.upgrade_authority===null && state===(unknownLoader?'unknown':'not_applicable');
  if(r.data_length!==36 || ![2,3].includes(n) || (pd&&!mnId(r.programdata_address)) || (n===3&&!pd))return false;
  // Malformed header: no pointer. Budget or unsuccessful reread: pointer may
  // be present even though no deployment slot or authority was recovered.
  if(state==='unknown')return !deployed && r.upgrade_authority===null;
  return n===3 && pd && deployed && (state==='present'?mnId(r.upgrade_authority):state==='revoked'&&r.upgrade_authority===null);
}
function mnAccount(r,n,w){
  if(mnTxFields.some(k=>mnHas(r,k))||!mnId(r.address)||!mnId(r.owner)||accountVariants.some(([types,fields])=>!types.includes(r.type)&&fields.some(k=>mnHas(r,k))))return false;
  if(r.type==='program')return r.executable&&mnProgram(r,n,w);
  if(r.executable)return false;
  if(r.type==='system_account')return n===2&&r.owner===MN_SYSTEM;
  if(r.type==='unknown_account')return n===2&&r.owner!==MN_SYSTEM&&!mnTokenOwner(r.owner)&&w.includes('UNSUPPORTED_ACCOUNT_TYPE');
  if(!mnTokenOwner(r.owner)||r.token_program!==(r.owner===MN_SPL?'spl-token':'spl-token-2022'))return false;
  if(n!==(r.data_length>16384?2:3))return false;
  if(r.type==='unsupported_token_structure')return w.includes('TOKEN_DECODER_UNAVAILABLE')||w.includes('UNSUPPORTED_ACCOUNT_TYPE');
  const size={mint:82,token_account:165,multisig:355}[r.type];
  if(n!==3 || (r.data_length!==size && !(r.owner===MN_SPL22&&r.type!=='multisig'&&r.data_length>=166&&r.data_length!==355)))return false;
  if(mnHas(r,'extensions')!==(r.owner===MN_SPL22))return false;
  if(r.owner===MN_SPL22){
    if(w.includes('TOKEN_2022_EXTENSIONS_NOT_CONFIRMED')!==(r.extensions===null))return false;
    const ex=r.extensions??[];
    if(ex.some(e=>(e.status==='supported')!==(e.name==='immutableOwner'))
      || w.includes('TOKEN_2022_EXTENSION_UNSUPPORTED')!==ex.some(e=>e.status==='unsupported')
      || (w.includes('EXTENSIONS_TRUNCATED')&&ex.length!==32))return false;
  }
  if(r.type==='mint')return mnMaybeId(r.mint_authority)&&mnMaybeId(r.freeze_authority);
  if(r.type==='token_account')return mnId(r.mint)&&mnId(r.token_owner)&&mnMaybeId(r.delegate)&&mnMaybeId(r.close_authority);
  return r.type==='multisig'&&r.required_signers<=r.valid_signers&&r.signers.length===r.valid_signers&&r.signers.every(s=>mnId(s));
}
function mnTx(r,w){
  const hasMeta=mnHas(r,'fee_lamports');
  if(mnHas(r,'transaction_config')!==(r.version===1))return false;
  if(r.version===1){
    const heap=r.transaction_config.heap_size,signers=r.accounts.filter(k=>k.signer).length;
    if((heap!==null&&heap%1024!==0)||!signers||signers>12||r.accounts.some((k,i)=>k.signer!==(i<signers))||
      new Set(r.accounts.map(k=>k.address)).size!==r.accounts.length)return false;
  }else if(w.includes('V1_CONFIG_EXTENSION_UNPROJECTED'))return false;
  if(mnAccountFields.some(k=>mnHas(r,k))||!mnId(r.signature,64)||hasMeta===w.includes('TRANSACTION_META_UNAVAILABLE'))return false;
  if(r.accounts.some(a=>!mnId(a.address)||(a.source==='lookup_table'&&(r.version!==0||a.signer))))return false;
  if(w.includes('LEGACY_ACCOUNT_SOURCE_INFERRED')&&(r.version!=='legacy'||!r.accounts.length))return false;
  let unsupported=false;
  const instruction=i=>{
    if(!mnId(i.program_id))return false;
    if(i.detail_status==='summary_only')return (i.program_id===MN_SYSTEM||mnTokenOwner(i.program_id))&&!mnHas(i,'discriminator');
    unsupported=true;return !mnHas(i,'parsed_type');
  };
  if(!r.instructions.every(instruction) || w.includes('INSTRUCTION_DETAILS_SUMMARY_ONLY')!==r.instructions.some(i=>i.detail_status==='summary_only'))return false;
  if(w.includes('INNER_INSTRUCTIONS_UNAVAILABLE')!==(hasMeta&&r.inner_instructions===null))return false;
  if(hasMeta){
    if((r.execution_status==='failed')!==(r.transaction_error==='TRANSACTION_ERROR') ||
      r.balance_changes.length!==r.accounts.length || !r.balance_changes.every((b,i)=>b.address===r.accounts[i].address))return false;
    // The SDK validates nonnegative inner indices but does not check bounds
    // against the outer array. Do not invent a ledger invariant.
    if(r.inner_instructions!==null&&!r.inner_instructions.every(g=>g.instructions.every(instruction)))return false;
  }else if(w.includes('TOKEN_BALANCE_CHANGES_NOT_IMPLEMENTED'))return false;
  return w.includes('UNSUPPORTED_INSTRUCTION')===unsupported;
}

// Pure validation of bounded JSON projections, NOT an independent RPC observation.
// Used with the canonical domain shape by Full and inlined unchanged into Lite.
// A domain response must pass shape AND the request-bound, ordered evidence check.
// HTTP gates have their own status/code allowlist and never enter this predicate.
export function mainnetDomainMatches(shape,op,target,v){
  if(!accepts(shape,v)) return false;
  const {rpc_methods:m,slots,commitment:c}=v.evidence;
  const n=m.length, bad=v.status==='error', r=v.result;
  if(v.operation!==op || v.network!=='solana-mainnet' || n!==v.usage.rpc_calls) return false;
  if(!n) return bad && c===null && !slots.length &&
    ['INVALID_INPUT','NETWORK_FORBIDDEN','TIMEOUT','INTERNAL_ERROR'].includes(v.error.code);
  if(!target || m[0]!=='getGenesisHash' || slots.length>n-1) return false;
  const tx=target.kind==='signature', method=tx?'getTransaction':'getAccountInfo';
  if(m.slice(1).some(x=>x!==method) || (tx && n>2)) return false;
  if(n===1) return bad && !slots.length && c===null &&
    ['NETWORK_MISMATCH','RPC_UNAVAILABLE','RPC_RATE_LIMIT','TIMEOUT','RESPONSE_LIMIT','INTERNAL_ERROR'].includes(v.error.code);
  if(c!=='confirmed') return false;
  if(bad) return !['INVALID_INPUT','NETWORK_FORBIDDEN','NETWORK_MISMATCH'].includes(v.error.code);
  if(!slots.length || (slots.length>1)!==v.warnings.includes('NON_ATOMIC_SLOTS') ||
      (v.status==='partial')!==(v.warnings.length>0)) return false;
  if(tx) return op==='inspect' && r.type==='transaction' && r.signature===target.value &&
    slots.length===1 && slots[0]===r.slot &&
    mnTx(r,v.warnings);
  return r.type!=='transaction' && r.address===target.value && (op!=='discover'||r.type==='program') &&
    mnAccount(r,n,v.warnings);
}
export {accepts as mainnetShapeAccepts};
