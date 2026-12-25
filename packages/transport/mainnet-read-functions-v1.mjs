// Pure opt-in presentation of *inputs* for strict function hosts; not a new
// MCP catalog, dispatcher, approval, credential resolver, or network router.
import { preflightMainnetRead } from '../sdk/dist/index.js';
import { parseInputJson } from '../sdk/dist/rpc-json.js';

export const PROFILE = 'aisn.mainnet.read.functions.v1';
const keys = Object.freeze({
  inspect: Object.freeze(['schema_version','network','target','target_type','detail']),
  discover: Object.freeze(['schema_version','network','target']),
});
const validName = name => typeof name === 'string' && Object.hasOwn(keys,name);
const reject = () => { throw new Error('INVALID_FUNCTION_ARGUMENTS'); };

export function listReadFunctionsV1() {
  return Object.keys(keys).map(name => ({
    type:'function', name, strict:true,
    description:name==='inspect'
      ?'Read a public Mainnet account or transaction through the separately approved local RPC. Partial is not proof of completeness.'
      :'Read loader and IDL evidence for one public Mainnet program through the separately approved local RPC; not a search.',
    parameters:{type:'object',additionalProperties:false,required:[...keys[name]],
      properties:{schema_version:{type:'integer',enum:[1]},network:{type:'string',enum:['solana-mainnet']},
        target:{type:'string',description:'Public Base58 address or (inspect only) signature. The runtime verifies decoded width.'},
        ...(name==='inspect'?{
          target_type:{anyOf:[{type:'string',enum:['auto','address','signature']},{type:'null'}]},
          detail:{anyOf:[{type:'string',enum:['compact']},{type:'null'}]},
        }:{})}},
  }));
}

// Input to this boundary is the full provider argument JSON, before ordinary
// JSON.parse would lose duplicate-key evidence. Preserve absence versus an
// explicit default; only the two unambiguously nonnullable optionals map null
// to omission. Canonical SDK preflight rechecks network, lexical target,
// decoded width, argument types and exact keys; no dispatch occurs here.
export function decodeReadFunctionV1(name,json) {
  if(!validName(name)||typeof json!=='string'||json.length>2048||Buffer.byteLength(json)>2048)reject();
  let obj;
  try { obj=parseInputJson(json); } catch { reject(); }
  if(!obj||typeof obj!=='object'||Array.isArray(obj)||Object.keys(obj).length!==keys[name].length||
    keys[name].some(k=>!Object.hasOwn(obj,k)))reject();
  if(name==='inspect')for(const k of ['target_type','detail'])if(obj[k]===null)delete obj[k];
  const checked=preflightMainnetRead(name,obj);
  if(!checked.ok)reject();
  return checked.request;
}

// Intended for already parsed trusted canonical inputs, not raw provider JSON.
export function encodeReadFunctionV1(name,canonical) {
  if(!validName(name))reject();
  const checked=preflightMainnetRead(name,canonical);
  if(!checked.ok)reject();
  return Object.fromEntries(keys[name].map(k=>[k,Object.hasOwn(checked.request,k)?checked.request[k]:null]));
}
