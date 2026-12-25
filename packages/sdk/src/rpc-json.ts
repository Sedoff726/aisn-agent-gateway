// Parse the wire representation before JS numeric normalization. Non-integral
// JSON number tokens are intentionally not usable as integer fields. Large
// integer tokens retain their exact value; amount() applies the u64 bound.
const NON_INTEGER = Symbol('non-integer RPC token');
const MAX_DEPTH = 64;
const MAX_NODES = 262144;

export function parseRpcJson(source: string): unknown {
 let pos=0, nodes=0;
 const fail=(): never=>{throw new SyntaxError('Malformed or unsafe RPC JSON');};
 const ws=()=>{while(pos<source.length && /[ \t\r\n]/.test(source[pos]!))pos++;};
 const number=/-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;
 const string=(): string=>{
  const begin=pos++;
  while(pos<source.length){
   const c=source[pos++];
   if(c==='\\'){pos++;continue;}
   if(c==='"'){
    const decoded: string=JSON.parse(source.slice(begin,pos));
    // Reject unpaired UTF-16 surrogates, including escaped ones.
    if(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(decoded))return fail();
    return decoded;
   }
  }
  return fail();
 };
 function value(depth:number):unknown{
  if(++nodes>MAX_NODES||depth>MAX_DEPTH)return fail();
  ws();const c=source[pos];
  if(c==='"')return string();
  if(c==='{'){
   pos++;const out:Record<string,unknown>=Object.create(null);ws();
   if(source[pos]==='}'){pos++;return out;}
   for(;;){
    ws();if(source[pos]!=='"')return fail();
    const k=string();if(Object.hasOwn(out,k))return fail();
    ws();if(source[pos++]!==':')return fail();
    out[k]=value(depth+1);ws();
    const sep=source[pos++];if(sep==='}')return out;if(sep!==',')return fail();
   }
  }
  if(c==='['){
   pos++;const out:unknown[]=[];ws();
   if(source[pos]===']'){pos++;return out;}
   for(;;){
    out.push(value(depth+1));ws();
    const sep=source[pos++];if(sep===']')return out;if(sep!==',')return fail();
   }
  }
  for(const [literal,v] of [['true',true],['false',false],['null',null]] as const){
   if(source.startsWith(literal,pos)){pos+=literal.length;return v;}
  }
  number.lastIndex=pos;const match=number.exec(source);if(!match)return fail();
  const raw=match[0];pos=number.lastIndex;
  if(raw==='-0'||/[.eE]/.test(raw)||raw.length>21)return NON_INTEGER;
  const exact=BigInt(raw);
  return exact>=BigInt(Number.MIN_SAFE_INTEGER)&&exact<=BigInt(Number.MAX_SAFE_INTEGER)?Number(exact):exact;
 }
 const result=value(0);ws();if(pos!==source.length)return fail();return result;
}

// Validate the raw input before ordinary JSON materialization can erase
// duplicate decoded names. Use the same syntax, depth, node and Unicode
// checks as RPC responses, but preserve ordinary JSON input value types
// (no RPC-only bigint or non-integer sentinel reaches the MCP SDK).
// Callers enforce a byte budget and strict UTF-8 before calling this.
export function parseInputJson(source:string):unknown {
 parseRpcJson(source);
 return JSON.parse(source);
}
