import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { Writable,Readable } from 'node:stream';
import { addProfile,readProfile,changeProfile,resolveCredential,credentialName,listProfiles } from '../packages/local-connections/registry.mjs';
import { runConnections } from '../packages/local-connections/cli.mjs';
async function temp(t){
  const dir=await fs.mkdtemp(path.join(tmpdir(),'aisn-lc01-reg-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));return {AISN_CONNECTIONS_DIR:path.join(dir,'state')};
}
const base={alias:'one',adapter:'solana-rpc-v1',origin:'https://unit.example',path:'/rpc',auth:'x-api-key',source:'env',scope:'read'};
const key=()=>randomBytes(24).toString('hex');
function run(args,env,extra={}){
 let stdout='',stderr='';const w=write=>new Writable({write(s,e,cb){write(s.toString());cb();}});
 return runConnections(args,{env,input:Readable.from([]),output:w(s=>stdout+=s),err:w(s=>stderr+=s),...extra}).then(code=>({code,stdout,stderr}));
}
test('LC01 registry: atomic versioned lifecycle; no credentials on disk, in list, rotation or removal',async t=>{
 const env=await temp(t);assert.deepEqual(await listProfiles({env}),[]);
 await assert.rejects(fs.stat(env.AISN_CONNECTIONS_DIR),{code:'ENOENT'});
 const p=await addProfile(base,{env});const x=key(),y=key();
 assert.equal(p.credentialRef,credentialName(p));assert.equal((await listProfiles({env}))[0].status,'needs_credential');
 env[p.credentialRef]=x;assert.equal(await resolveCredential(p,{env}),x);
 const filename=path.join(env.AISN_CONNECTIONS_DIR,'profiles.v1.json');const raw=await fs.readFile(filename,'utf8');
 assert.equal((await fs.stat(filename)).mode&0o777,0o600);assert.equal((await fs.stat(env.AISN_CONNECTIONS_DIR)).mode&0o777,0o700);
 const listed=await run(['list'],env);assert.equal(listed.code,0);for(const s of [x,p.origin,p.credentialRef])assert.ok(!listed.stdout.includes(s));
 assert.ok(!raw.includes(x));assert.equal(JSON.parse(raw).profiles[0].version,'v1');
 const q=await changeProfile('one','rotate',{env});assert.notEqual(q.credentialRef,p.credentialRef);
 await assert.rejects(resolveCredential(p,{env}),/STALE_PROFILE/);await assert.rejects(resolveCredential(q,{env}),/CREDENTIAL_MISSING/);
 env[q.credentialRef]=y;assert.equal(await resolveCredential(q,{env}),y);
 await changeProfile('one','disable',{env});await assert.rejects(resolveCredential(q,{env}),/PROFILE_DISABLED/);
 assert.equal((await listProfiles({env}))[0].status,'disabled');
 await changeProfile('one','remove',{env});assert.equal(env[p.credentialRef],x);assert.equal(env[q.credentialRef],y);
 await assert.rejects(readProfile('one',{env}),/PROFILE_NOT_FOUND/);
 const restored=await addProfile(base,{env});assert.notEqual(restored.entryId,p.entryId);assert.notEqual(restored.credentialRef,p.credentialRef);await assert.rejects(resolveCredential(restored,{env}),/CREDENTIAL_MISSING/);await assert.rejects(resolveCredential(p,{env}),/STALE_PROFILE/);
});
test('LC01 registry: bind secrets to adapter, origin/path, scope, auth, alias, version; reject arbitrary host handles',async t=>{
 const env=await temp(t),p=await addProfile(base,{env});env[p.credentialRef]=key();
 for(const delta of [{alias:'alt'},{origin:'https://other.example'},{path:'/v1'},{scope:'read-simulate'},{auth:'bearer'}]){
  assert.notEqual(credentialName({...p,...delta}),p.credentialRef);
  await assert.rejects(resolveCredential({...p,...delta},{env}));
 }
 await assert.rejects(addProfile({...base,alias:'two',credentialRef:'HOME'},{env}),/BINDING/);
 await assert.rejects(addProfile({...base,alias:'two',origin:'https://unit.example/?key='+key()},{env}),/BINDING/);
 await assert.rejects(addProfile({...base,alias:'two',path:'/api/'+key()},{env}),/BINDING/);
 await assert.rejects(addProfile({...base,alias:'two',auth:'query-url',source:'plain'},{env}),/SOURCE/);
 await assert.rejects(addProfile({...base,alias:'two',adapter:'injected-plugin'},{env}),/UNSUPPORTED/);
 await assert.rejects(addProfile({...base,alias:'two',network:'devnet'},{env}),/UNSUPPORTED/);
});
test('LC01 registry: secret URL queried only from bounded host namespace; no secret URL in registry',async t=>{
 const env=await temp(t),p=await addProfile({...base,auth:'query-url'},{env}),x=key();const secret=p.origin+p.path+'?api-key='+x;
 env[p.credentialRef]=secret;assert.equal(await resolveCredential(p,{env}),secret);
 for(const wrong of [p.origin+'/other?api-key='+x,'https://other.example/rpc?api-key='+x,p.origin+'/rpc?key='+x,secret+'&other=1',secret+'#x',secret+'&api-key=x']){
   env[p.credentialRef]=wrong;await assert.rejects(resolveCredential(p,{env}),/CREDENTIAL_INVALID/);
 }
 assert.ok(!(await fs.readFile(path.join(env.AISN_CONNECTIONS_DIR,'profiles.v1.json'),'utf8')).includes(x));
});
test('LC01 registry: unsupported schema, symlinks, public permissions, and lock contention fail closed without rewriting state',async t=>{
 const env=await temp(t);await addProfile(base,{env});const d=env.AISN_CONNECTIONS_DIR,f=path.join(d,'profiles.v1.json');
 const bytes=await fs.readFile(f);
 await fs.writeFile(path.join(d,'.registry.lock'),'');await assert.rejects(changeProfile('one','remove',{env}),/WRITER_BUSY/);await fs.unlink(path.join(d,'.registry.lock'));
 assert.deepEqual(await fs.readFile(f),bytes);
 await fs.chmod(f,0o644);await assert.rejects(readProfile('one',{env}),/UNSAFE_REGISTRY/);await fs.chmod(f,0o600);
 await fs.writeFile(f,'{"version":99,"profiles":[]}');await assert.rejects(addProfile({...base,alias:'two'},{env}),/SCHEMA_UNSUPPORTED/);assert.equal(await fs.readFile(f,'utf8'),'{"version":99,"profiles":[]}');
 await fs.unlink(f);const tgt=path.join(d,'other');await fs.writeFile(tgt,bytes,{mode:0o600});await fs.symlink(tgt,f);
 await assert.rejects(readProfile('one',{env}),/LC01_/);await assert.rejects(addProfile(base,{env}),/LC01_/);assert.deepEqual(await fs.readFile(tgt),bytes);
 await fs.chmod(d,0o755);await assert.rejects(listProfiles({env}),/UNSAFE_STATE_DIR/);
});
test('LC01 operator CLI: explicit cost consent, sanitized errors, no IO on add/list/use/discovery or denied probe',async t=>{
 const env=await temp(t);const z=await run(['add','--alias','one','--origin',base.origin,'--path','/rpc','--auth','none'],env);assert.equal(z.code,0,z.stderr);
 let calls=0;const echo=key();const testConnection=async()=>{calls++;throw new Error('RPC '+echo);};
 for(const args of [['list'],['use','one']])assert.equal((await run(args,env,{testConnection})).code,0);
 const declined=await run(['test','one'],env,{testConnection});assert.equal(declined.code,1);assert.match(declined.stderr,/CONFIRM_COST_REQUIRED/);assert.equal(calls,0);
 const malformed=await run(['test','one','--confirm-cost',echo],env,{testConnection});assert.equal(malformed.code,1);assert.equal(calls,0);assert.ok(!malformed.stderr.includes(echo));
 const failed=await run(['test','one','--confirm-cost'],env,{testConnection});assert.equal(calls,1);assert.equal(failed.code,1);assert.ok(!(failed.stdout+failed.stderr).includes(echo));
 const opaque=await run(['test','one','--confirm-cost'],env,{testConnection:async()=>{throw new Error('LC01_ECHOED_KEY');}});assert.ok(!opaque.stderr.includes('LC01_ECHOED_KEY'));
 const passed=await run(['test','one','--confirm-cost'],env,{testConnection:async()=>({ok:true,status:'verified',code:'PROBE_MATCH',body:echo})});assert.equal(passed.code,0);assert.ok(!passed.stdout.includes(echo));
 assert.equal((await run(['test','one','--confirm-cost'],{...env,AISN_MAINNET_RPC_URL:'https://legacy.example'},{testConnection})).code,1);assert.equal(calls,1);
});
test('LC01 operator TTY masks endpoint and credential; invalid setup never contacts native store',async t=>{
  const {spawnSync}=await import('node:child_process');const {fileURLToPath}=await import('node:url');
  const js=fileURLToPath(new URL('../packages/local-connections/cli.mjs',import.meta.url));
  const env=await temp(t);
  const py=String.raw`
import os,pty,subprocess,sys,select,time
m,s=pty.openpty()
p=subprocess.Popen([sys.argv[1],'--input-type=module','-e',"import {runConnections} from "+repr(sys.argv[2])+"; process.exitCode=await runConnections(['add'])"],stdin=s,stdout=s,stderr=s,env={**os.environ,"AISN_CONNECTIONS_DIR":sys.argv[3]},close_fds=True)
os.close(s); data=b''; sent=0
# Invalid publicly-declared path fails in makeProfile before any credential-service client can launch.
params=[(b'Local profile alias:',b'bound'),(b'Service [',b''),(b'Network (',b''),(b'Permissions [',b''),(b'Public HTTPS origin',b'https://private-site.invalid'),(b'Public RPC path',b'/private-unapproved-path'),(b'Authentication [',b'bearer'),(b'Credential source [',b'secret-service'),(b'API credential (',os.urandom(18).hex().encode())]
try:
 end=time.monotonic()+10
 while time.monotonic()<end:
  if select.select([m],[],[],0.1)[0]:
   try:block=os.read(m,4096)
   except OSError:break
   if not block:break
   data+=block
  if sent<len(params) and params[sent][0] in data:
   os.write(m,params[sent][1]+b'\n');sent+=1
  if p.poll() is not None:break
 exitcode=p.wait(timeout=2)
 assert sent==len(params) and exitcode==1 and b'LC01_INVALID_BINDING' in data
 for i in [4,5,8]:assert params[i][1] not in data
finally:
 if p.poll() is None:p.kill();p.wait()
 os.close(m)
`;
  const r=spawnSync('python3',['-c',py,process.execPath,js,env.AISN_CONNECTIONS_DIR],{encoding:'utf8',timeout:15000});
  assert.equal(r.status,0,r.stderr);await assert.rejects(fs.stat(env.AISN_CONNECTIONS_DIR),{code:'ENOENT'});
});
test('LC01 native-store failure is explicit; never falls back to env or selects a network D-Bus endpoint',async t=>{
  const env=await temp(t);env.DBUS_SESSION_BUS_ADDRESS='tcp:host=invalid.test,port=1';
  const p=await addProfile({...base,source:'secret-service'},{env});env[p.credentialRef]=key();
  await assert.rejects(resolveCredential(p,{env}),/SECRET_SERVICE_UNAVAILABLE/);
  const x=key();await assert.rejects(addProfile({...base,source:'secret-service',alias:'other'},{env,secret:x}),/SECRET_SERVICE_UNAVAILABLE/);
  assert.deepEqual((await listProfiles({env})).map(p=>p.alias),['one']);
  assert.ok(!(await fs.readFile(path.join(env.AISN_CONNECTIONS_DIR,'profiles.v1.json'),'utf8')).includes(x));
});
