// Local operator plane. The agent never receives profiles, credential references or the resolver.
import { constants as F } from 'node:fs';
import * as fs from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { lookupAdapter } from './descriptors.mjs';
const deny = code => { throw new Error('LC01_' + code); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (value, key) => Object.hasOwn(value, key);
const closed = (v, keys) => object(v) && Object.keys(v).length === keys.length && keys.every(k => own(v,k));
const ALIAS=/^[a-z][a-z0-9-]{0,30}$/;
const VERSION=/^v[1-9][0-9]{0,7}$/;
const FILE='profiles.v1.json', LIMIT=65536, CAP=64;
function requireAlias(a) { if(typeof a !== 'string'||!ALIAS.test(a)) deny('INVALID_ALIAS'); return a; }
const FIELDS=['alias','adapter','network','scope','origin','path','auth'];
// Finite adapter/route vocabulary: do not accidentally persist an opaque key-bearing URL path.
const ROUTE=/^\/(?:rpc\/?|api\/?|api\/v[12]\/?|v[12]\/?|solana\/?|solana\/mainnet\/?|mainnet(?:-beta)?\/?|read\/?|status\/?|)?$/;
function base(p) {
  requireAlias(p.alias);
  const adapter=lookupAdapter(p.adapter);
  if(!adapter||p.network!==adapter.network||!adapter.scopes.includes(p.scope)||!adapter.auth.includes(p.auth))
    deny('UNSUPPORTED_PROFILE');
  let u; try{ u=new URL(p.origin); }catch{ deny('INVALID_ORIGIN'); }
  if(typeof p.origin!=='string'||p.origin.length>256||u.protocol!=='https:'||u.origin!==p.origin||
     u.username||u.password||u.search||u.hash||u.hostname.endsWith('.')||u.pathname!=='/'||
     typeof p.path!=='string'||!ROUTE.test(p.path)) deny('INVALID_BINDING');
}
export function credentialName(p, version=p.version??'v1') {
  base(p); if(typeof version!=='string'||!VERSION.test(version)) deny('INVALID_VERSION');
  if(typeof p.entryId!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(p.entryId))deny('INVALID_PROFILE');
  const hash=createHash('sha256').update(JSON.stringify([...FIELDS.map(k=>p[k]),p.entryId])).digest('hex').toUpperCase();
  return 'AISN_LC_'+hash+'_'+version.toUpperCase();
}
export function makeProfile(input) {
  const {alias,adapter='solana-rpc-v1',origin,path:route='/',auth='none',scope='read',
    source=auth==='none'?'none':'env',version='v1',enabled=true}=input;
  const network=input.network??lookupAdapter(adapter)?.network;
  const entryId=input.entryId??randomUUID();
  if(typeof entryId!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(entryId))deny('INVALID_PROFILE');
  const p={alias,adapter,network,scope,origin,path:route,auth,source,version,enabled,entryId};
  const ref = credentialName(p,version);
  if ((auth==='none' ? source!=='none' : !['env','secret-service'].includes(source))|| typeof enabled!=='boolean') deny('INVALID_SOURCE');
  p.credentialRef=auth==='none'?null:ref;
  if (input.credentialRef!==undefined && input.credentialRef!==p.credentialRef) deny('HANDLE_BINDING_MISMATCH');
  return Object.freeze(p);
}
const KEYS=[...FIELDS,'source','version','enabled','entryId','credentialRef'];
function checked(p) {if(!closed(p,KEYS)) deny('INVALID_PROFILE'); return makeProfile(p);}
function settings(env) {
  if(typeof process.getuid!=='function'||F.O_NOFOLLOW===undefined) deny('PLATFORM_UNSUPPORTED');
  const root=env.AISN_CONNECTIONS_DIR??path.join(homedir(),'.aisn-connections');
  if(typeof root!=='string'||!path.isAbsolute(root)||root!==path.resolve(root)||root==='/') deny('INVALID_STATE_DIR');
  return root;
}
async function inspectDir(root,create) {
  const parent=path.dirname(root), chain=[]; let a=parent;
  while(true){chain.unshift(a); const b=path.dirname(a); if(b===a) break; a=b;}
  for(const name of chain){
    const s=await fs.lstat(name);
    if(!s.isDirectory()||(s.uid!==0 && s.uid!==process.getuid())||
       ((s.mode&0o022)!==0 && !(s.uid===0 && (s.mode&0o1000)!==0))) deny('UNSAFE_PARENT');
  }
  if(create) try {await fs.mkdir(root,{mode:0o700});}catch(e){if(e.code!=='EEXIST') throw e;}
  let s;try{s=await fs.lstat(root);}catch(e){if(!create&&e.code==='ENOENT') return false; throw e;}
  if(!s.isDirectory()||s.uid!==process.getuid()||(s.mode & 0o077)!==0) deny('UNSAFE_STATE_DIR');
  return true;
}
async function load(root) {
  let h;
  try { h=await fs.open(path.join(root,FILE),F.O_RDONLY|F.O_NOFOLLOW|F.O_NONBLOCK); }
  catch(e){if(e.code==='ENOENT') return []; throw e;}
  try {
    const s=await h.stat();if(!s.isFile()||s.uid!==process.getuid()||(s.mode&0o077)!==0||s.nlink!==1||s.size>LIMIT) deny('UNSAFE_REGISTRY');
    let t;try{t=JSON.parse(await h.readFile('utf8'));}catch{deny('INVALID_REGISTRY');}
    if(!closed(t,['version','profiles'])||t.version!==1) deny('SCHEMA_UNSUPPORTED');
    if(!Array.isArray(t.profiles)||t.profiles.length>CAP) deny('INVALID_REGISTRY');
    const arr=t.profiles.map(checked);
    if(new Set(arr.map(p=>p.alias)).size!==arr.length) deny('INVALID_REGISTRY');
    return arr;
  }finally{await h.close();}
}
function safe(e){ if(e instanceof Error && /^LC01_[A-Z_]{1,60}$/.test(e.message))throw e;deny('STATE_UNAVAILABLE'); }
async function readAll(env) {try{const root=settings(env);return (await inspectDir(root,false))?await load(root):[];}catch(e){safe(e);}}
function find(ps,alias){const p=ps.find(p=>p.alias===requireAlias(alias)); if(!p)deny('PROFILE_NOT_FOUND');return p;}
export async function readProfile(alias,{env=process.env,includeDisabled=false}={}) {
  const p=find(await readAll(env),requireAlias(alias));
  if(!includeDisabled && !p.enabled)deny('PROFILE_DISABLED'); return p;
}
export async function listProfiles({env=process.env}={}) {
  return (await readAll(env)).map(p=>({alias:p.alias,adapter:p.adapter,network:p.network,
    status:!p.enabled?'disabled':p.source==='env'&&(!Object.hasOwn(env,p.credentialRef)||!env[p.credentialRef])?'needs_credential':'configured'}));
}
async function mutate(env,fn) {
  const root=settings(env); let lock,tmp,lockHandle;
  try{
    await inspectDir(root,true);
    const lp=path.join(root,'.registry.lock');
    try{lockHandle=await fs.open(lp,F.O_CREAT|F.O_EXCL|F.O_WRONLY|F.O_NOFOLLOW,0o600);lock=lp;}
    catch(e){if(e.code==='EEXIST')deny('WRITER_BUSY');throw e;}
    const ps=await load(root),result=await fn(ps);
    if(ps.length>CAP)deny('PROFILE_LIMIT');
    const body=JSON.stringify({version:1,profiles:ps})+'\n';
    if(Buffer.byteLength(body)>LIMIT)deny('PROFILE_LIMIT');
    const f=path.join(root,'.tmp-'+randomUUID());
    const h=await fs.open(f,F.O_CREAT|F.O_EXCL|F.O_WRONLY|F.O_NOFOLLOW,0o600);tmp=f;
    try{await h.writeFile(body);await h.sync();}finally{await h.close();}
    await fs.rename(tmp,path.join(root,FILE));tmp=null;
    const dh=await fs.open(root,F.O_RDONLY|F.O_DIRECTORY|F.O_NOFOLLOW);try{await dh.sync();}finally{await dh.close();}
    return result;
  }catch(e){safe(e);}finally{
    if(tmp)await fs.unlink(tmp).catch(()=>{});
    if(lockHandle)await lockHandle.close().catch(()=>{});
    if(lock)await fs.unlink(lock).catch(()=>{});
  }
}
export async function addProfile(input,{env=process.env,secret}={}) {
  const p=makeProfile({...input,entryId:randomUUID()});
  return mutate(env,async ps=>{
    if(ps.some(i=>i.alias===p.alias))deny('ALIAS_EXISTS');
    if(ps.length>=CAP)deny('PROFILE_LIMIT');
    if(secret!==undefined)await putSecret(p,secret,env);
    ps.push(p);return p;
  });
}
export async function changeProfile(alias,action,{env=process.env,version,source,secret}={}) {
  requireAlias(alias);
  return mutate(env,async ps=>{
    const p=find(ps,alias),i=ps.indexOf(p);
    if(action==='remove'){ps.splice(i,1);return null;}
    if(action==='disable'){ps[i]=makeProfile({...p,enabled:false});return ps[i];}
    if(action!=='rotate'||p.auth==='none')deny('INVALID_ROTATION');
    const nextVersion=version??('v'+(Number(p.version.slice(1))+1));
    if(!VERSION.test(nextVersion)||Number(nextVersion.slice(1))<=Number(p.version.slice(1)))deny('STALE_ROTATION');
    const q=makeProfile({...p,credentialRef:undefined,source:source??p.source,version:nextVersion});
    if(secret!==undefined)await putSecret(q,secret,env);
    ps[i]=q;return q;
  });
}
async function nativeSecret(op,p,env,secret) {
  if(process.platform!=='linux') deny('SECRET_SERVICE_UNAVAILABLE');
  const binary='/usr/bin/secret-tool';
  try {
    // Never honor a remote/custom bus address or D-Bus autolaunch. This MVP trusts
    // only the current Linux login's owner-only /run/user/<uid> bus.
    const uid=process.getuid(),runtime='/run/user/'+uid,bus=runtime+'/bus',addr='unix:path='+bus;
    if(env.DBUS_SESSION_BUS_ADDRESS!==undefined&&env.DBUS_SESSION_BUS_ADDRESS!==addr)deny('SECRET_SERVICE_UNAVAILABLE');
    if(env.XDG_RUNTIME_DIR!==undefined&&env.XDG_RUNTIME_DIR!==runtime)deny('SECRET_SERVICE_UNAVAILABLE');
    const rt=await fs.lstat(runtime),bs=await fs.lstat(bus);
    if(!rt.isDirectory()||rt.uid!==uid||(rt.mode&0o077)!==0||!bs.isSocket()||bs.uid!==uid)deny('SECRET_SERVICE_UNAVAILABLE');
    const s=await fs.lstat(binary);
    if(!s.isFile()||s.uid!==0||(s.mode&0o022)!==0)deny('SECRET_SERVICE_UNAVAILABLE');
    const args=op==='lookup'?['lookup']:['store','--label=AISN local connection'];
    args.push('app','aisn-lc01','handle',p.credentialRef);
    const options={encoding:'utf8',timeout:5000,maxBuffer:16384,env:{PATH:'/usr/bin:/bin',LANG:'C'}};
    options.env.DBUS_SESSION_BUS_ADDRESS=addr;options.env.XDG_RUNTIME_DIR=runtime;
    const out=await new Promise((ok,no)=>{
      const child=execFile(binary,args,options,(err,stdout)=>err?no(err):ok(stdout)); child.stdin.on('error',()=>{});
      child.stdin.end(secret);
    });
    return op==='lookup'?out.replace(/\n$/,''):null;
  }catch{deny('SECRET_SERVICE_UNAVAILABLE');}
}
function walletShaped(s){return /^(?:0x[0-9a-f]{64}|[1-9A-HJ-NP-Za-km-z]{86,88})$/i.test(s);}
function validSecret(p,s) {
  if(typeof s!=='string'||s.length<1||s.length>4096||/[\x00-\x20\x7f]/.test(s)||
    /PRIVATE KEY|^\[|^\{|^-----/i.test(s))deny('CREDENTIAL_INVALID');
  if(p.auth==='query-url'){
    let u;try{u=new URL(s);}catch{deny('CREDENTIAL_INVALID');}
    if(s!==u.href||!/^\?api-key=[^#&]+$/.test(u.search)||u.origin!==p.origin||u.pathname!==p.path||u.username||u.password||u.hash||!s.startsWith(p.origin+p.path+'?')||
       [...u.searchParams.keys()].join(',')!=='api-key'||!u.searchParams.get('api-key')||walletShaped(u.searchParams.get('api-key'))||!/^[!-~]{1,2048}$/.test(u.searchParams.get('api-key'))||
       /[\s\x00-\x1f\x7f]/.test(u.searchParams.get('api-key')))deny('CREDENTIAL_INVALID');
  } else if(s.length>2048||walletShaped(s)||!/^[A-Za-z0-9!#$%&'*+.^_`|~\/=:?-]+$/.test(s)||s.includes('://'))deny('CREDENTIAL_INVALID');
  return s;
}
// Pure validation only. Reused in the private session source without creating a registry entry.
export {validSecret as validateOperatorCredential};
async function putSecret(p,secret,env) {
  if(p.source!=='secret-service')deny('SECRET_SOURCE_NOT_WRITABLE');
  await nativeSecret('store',p,env,validSecret(p,secret));
}
export async function resolveCredential(profile,{env=process.env}={}) {
  const p=checked(profile),fresh=await readProfile(p.alias,{env});
  if(KEYS.some(k=>fresh[k]!==p[k]))deny('STALE_PROFILE');
  if(p.source==='none')return null;
  const s=p.source==='env'?(Object.hasOwn(env,p.credentialRef)?env[p.credentialRef]:undefined):await nativeSecret('lookup',p,env);
  if(!s)deny('CREDENTIAL_MISSING');return validSecret(p,s);
}
