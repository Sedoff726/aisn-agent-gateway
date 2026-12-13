// Fetch-compatible intake and capability-key status only; no list, admin, GitHub or RPC.
import {MAX_BODY,normalizeSubmission,ContributionError} from './contract.mjs';
const response=(data,status)=>new Response(JSON.stringify(data),{status,headers:{
  'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'
}});
const fail=(code,status)=>response({schema_version:1,status:'error',error:{code}},status);
// Narrow Bridge transport JSON, NOT the deferred general AMS raw admission.
// Accept formatting/key order variants, but no ambiguous decoded keys,
// non-scalar Unicode or non-exact integer representation. The receipt binds
// normalizeSubmission(), never the raw HTTP/MCP envelope.
function parseContributionWire(text){
  const invalid=()=>{throw new ContributionError('INVALID_INPUT');};
  if(typeof text!=='string')invalid();
  let pos=0,nodes=0;
  const token=/[\x20\t\r\n]*("(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"|-?(?:0|[1-9][0-9]*)|true|false|null|[{}\[\]:,])/y;
  function next(){
    token.lastIndex=pos;const match=token.exec(text);
    if(!match)invalid();pos=token.lastIndex;return match[1];
  }
  function string(t){
    if(!t.startsWith('"'))invalid();
    const v=JSON.parse(t);if(!v.isWellFormed())invalid();return v;
  }
  function value(t,depth){
    if(++nodes>2048||depth>16)invalid();
    if(t==='{'){
      if(depth===16)invalid();
      const out={};let k=next();if(k==='}')return out;
      for(;;){
        k=string(k);
        if(Object.hasOwn(out,k)||['__proto__','prototype','constructor'].includes(k))invalid();
        if(next()!==':')invalid();
        out[k]=value(next(),depth+1);
        const sep=next();if(sep==='}')return out;if(sep!==',')invalid();k=next();
      }
    }
    if(t==='['){
      if(depth===16)invalid();
      const out=[];let item=next();if(item===']')return out;
      for(;;){out.push(value(item,depth+1));const sep=next();if(sep===']')return out;if(sep!==',')invalid();item=next();}
    }
    if(t.startsWith('"'))return string(t);
    if(t==='true')return true;if(t==='false')return false;if(t==='null')return null;
    if(!/^-?(?:0|[1-9][0-9]*)$/.test(t)||t==='-0')invalid();
    const n=Number(t);if(!Number.isSafeInteger(n))invalid();return n;
  }
  const parsed=value(next(),0);
  if(!/^[\x20\t\r\n]*$/.test(text.slice(pos)))invalid();
  return parsed;
}
export async function body(req, limit = MAX_BODY) {
  const declared=req.headers.get('content-length');
  if(declared!==null && (!/^\d{1,8}$/.test(declared)||Number(declared)>limit)) throw new ContributionError('BODY_LIMIT',413);
  if(!req.body) throw new ContributionError('INVALID_INPUT');
  const reader=req.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
  let size=0,text='',timer;
  const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>reject(new ContributionError('BODY_TIMEOUT',408)),5000);});
  try {
    while(true){
      const {done,value}=await Promise.race([reader.read(),deadline]);
      if(done)break;
      size+=value.byteLength;
      if(size>limit)throw new ContributionError('BODY_LIMIT',413);
      text+=decoder.decode(value,{stream:true});
    }
    if(declared!==null && size!==Number(declared))throw new ContributionError('INVALID_INPUT');
    return parseContributionWire(text+decoder.decode());
  } catch(e) {if(e instanceof ContributionError)throw e;throw new ContributionError('INVALID_INPUT');}
  finally{clearTimeout(timer);void reader.cancel().catch(()=>{});}
}
export function createContributionHandler({enabled=false,host,inbox,statusOptions}={}) {
  return async req=>{
    try{
      if(!enabled||!inbox||!host)return fail('INTAKE_DISABLED',503);
      const u=new URL(req.url);
      if(u.protocol!=='https:'||u.host!==host||u.username||u.password||u.search||u.hash||
        (req.headers.has('host')&&req.headers.get('host')!==host)||
        (req.headers.has('origin')&&req.headers.get('origin')!=='https://'+host))return fail('TARGET_FORBIDDEN',403);
      const token=req.headers.get('aisn-submission-key');
      if(u.pathname==='/v1/contributions/status'){
        if(req.method!=='GET')return fail('METHOD_NOT_ALLOWED',405);
        return response(await inbox.status(token,statusOptions),200);
      }
      if(u.pathname!=='/v1/contributions')return fail('NOT_FOUND',404);
      if(req.method!=='POST')return fail('METHOD_NOT_ALLOWED',405);
      if(req.headers.get('aisn-data-consent')!=='private-review-only')return fail('CONSENT_REQUIRED',403);
      if(!/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers.get('content-type')??'')||
        !/^(?:identity)?$/i.test(req.headers.get('content-encoding')??''))return fail('CONTENT_TYPE',415);
      const result=await inbox.submit(normalizeSubmission(await body(req)),token);
      return response(result,result.duplicate?200:201);
    }catch(e){return e instanceof ContributionError?fail(e.code,e.status):fail('INTAKE_UNAVAILABLE',503);}
  };
}
