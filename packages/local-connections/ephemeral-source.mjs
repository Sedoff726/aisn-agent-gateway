// Private operator-process source. The WeakSet is the authority for this type;
// source:'ephemeral', a UUID, and a byte-for-byte JSON copy confer no capability.
import {randomUUID} from 'node:crypto';
import {credentialName,validateOperatorCredential} from './registry.mjs';
import {solanaDescriptor} from './descriptors.mjs';

const active=new WeakSet();
const fields=new Set(['alias','origin','path','auth','scope','adapter','network']);
const deny=()=>{throw new Error('AC05_EPHEMERAL_UNSUPPORTED_CONFIGURATION');};
const unavailable=()=>{throw new Error('AC05_EPHEMERAL_CREDENTIAL_UNAVAILABLE');};
export const isEphemeralBinding=b=>active.has(b);

export function createEphemeralSource(input){
  if(!input||![null,Object.prototype].includes(Object.getPrototypeOf(input)))deny();
  const cfg=Object.create(null);
  for(const name of Reflect.ownKeys(input)){
    const d=Object.getOwnPropertyDescriptor(input,name);
    if(!fields.has(name)||!Object.hasOwn(d,'value')||typeof d.value!=='string')deny();
    cfg[name]=d.value;
  }
  const {alias='temporary',origin,path='/',auth,scope='read',adapter=solanaDescriptor.id,
    network=solanaDescriptor.network}=cfg;
  if(adapter!==solanaDescriptor.id||network!==solanaDescriptor.network||!solanaDescriptor.auth.includes(auth)||
     !solanaDescriptor.scopes.includes(scope)||typeof origin!=='string')deny();
  const binding=Object.freeze({alias,adapter,network,scope,origin,path,auth,source:'ephemeral',version:'v1',
    enabled:true,entryId:randomUUID(),credentialRef:null});
  // Reuse LC01's finite PUBLIC route vocabulary / alias / HTTPS / version checks.
  // The returned persistent credential name is neither retained nor used for resolution.
  try{
    credentialName(binding);
    const {hostname}=new URL(origin);
    // URL also accepts braces and other literal punctuation in reg-names. Those
    // are not public DNS names; in particular a template is never an endpoint.
    if(!hostname.startsWith('[')&&!hostname.split('.').every(s=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s)))deny();
  }catch{deny();}
  active.add(binding);
  let credential=null;
  function close(){credential=null;active.delete(binding);}
  function provideSecret(key){
    if(!active.has(binding)||auth==='none'||credential!==null||typeof key!=='string'||
       key.length<1||key.length>2048||/[^!-~]/.test(key)||/^(?:\[|\{|-----)/.test(key)||key.includes('://')){
      close();unavailable();
    }
    if(auth==='query-url'){
      // Existing LC01 expects a complete URL in this auth mode. Construct it from
      // the approved public binding, never parse an operator token as a destination.
      const u=new URL(origin+path);u.searchParams.set('api-key',key);
      try{credential=validateOperatorCredential(binding,u.href);}catch{close();unavailable();}
    }else{
      try{credential=validateOperatorCredential(binding,key);}catch{close();unavailable();}
    }
  }
  function resolveBound(p){
    if(p!==binding||!active.has(binding)||(auth!=='none'&&credential===null))unavailable();
    return credential;
  }
  return Object.freeze({binding,provideSecret,resolveBound,readBinding:()=>active.has(binding)?binding:null,close});
}
