import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,mkdirSync,chmodSync,writeFileSync,rmSync,lstatSync,readdirSync,readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {privateDirectory,privateFile} from "../../packages/broker/journal/storage-core.mjs";
import {spawnSync} from "node:child_process";
import {runFixtureRole,assertRoleEnvironment} from "../../scripts/t33/vig-session-role.mjs";
const uid=process.getuid();
function fixture(t){
 const root=mkdtempSync(join(tmpdir(),"aisn-vigc-protocol-"));
 const dir=p=>{mkdirSync(p,{mode:0o700});return p;};
 const tree=dir(join(root,"tree")),src=dir(join(tree,"src")),scripts=dir(join(src,"scripts")),entry=dir(join(scripts,"t33"));
 for(const [p,m] of [[join(tree,"node"),0o555],[join(entry,"vig-session-role.mjs"),0o444]]){
  writeFileSync(p,"synthetic");chmodSync(p,m);
 }
 for(const p of [entry,scripts,src,tree])chmodSync(p,0o555);
 t.after(()=>{for(const p of [tree,src,scripts,entry])chmodSync(p,0o755);rmSync(root,{recursive:true,force:true});});
 const owner=dir(join(root,"owner")),signer=dir(join(root,"signer")),reader=dir(join(root,"reader"));
 const source=dir(join(owner,"data")),sd=dir(join(signer,"data")),rd=dir(join(reader,"data"));
 const keyDir=dir(join(signer,"keys")),slot=dir(join(signer,"slot"));
 const ownerBundle=join(owner,"bundle.json"),signBundle=join(signer,"bundle.json"),readBundle=join(reader,"bundle.json");
 const result=join(signer,"result.json"),ownerResult=join(owner,"result.json"),readerResult=join(reader,"result.json");
 const run=(role,more={})=>{
  const rows=[];runFixtureRole({role,tree,uid,...more},{artifactOwnerUid:uid,output:(event,data)=>rows.push({event,...data})});
  assert.equal(rows.length,1);return rows[0];
 };
 const k=run("keygen",{keyDir}),candidateKey=k.publicKey;
 const approved=run("owner",{data:source,bundle:ownerBundle,candidateKey,sessionId:"ab".repeat(32)});
 const {bundleDigest,manifestDigest,ownerKey,approvalDigest}=approved,pins={bundleDigest,manifestDigest,ownerKey,approvalDigest,candidateKey};
 // Match supervisor semantics: explicit private directories and exact closed
 // bytes, not version-dependent recursive copy directory permissions.
 const copy=(a,b)=>{
  const stat=lstatSync(a);
  if(stat.isDirectory()){
   privateDirectory(a);mkdirSync(b,{mode:0o700});chmodSync(b,0o700);privateDirectory(b);
   for(const name of readdirSync(a).sort())copy(join(a,name),join(b,name));
  }else{
   assert.ok(privateFile(a,64*1024*1024));
   const bytes=readFileSync(a);writeFileSync(b,bytes,{mode:0o600,flag:"wx"});chmodSync(b,0o600);
   assert.ok(privateFile(b,64*1024*1024));assert.deepEqual(readFileSync(b),bytes);
  }
 };
 for(const d of [signBundle,readBundle])copy(ownerBundle,d);
 for(const n of ["journal","holder","checkpoint","lifecycle"])copy(join(source,n),join(sd,n));
 const signCfg={...pins,data:sd,bundle:signBundle,keyDir,slot,result};
 return {run,signCfg,pins,ownerBundle,source,sd,rd,readBundle,result,ownerResult,readerResult,copy};
}
test("VIG-C serialized fixture transfer, distinct role functions and independent reader",t=>{
 const x=fixture(t);
 assert.equal(x.run("verify",x.signCfg).manifestDigest,x.pins.manifestDigest);
 const s=x.run("sign",x.signCfg);assert.equal(s.badApprovalDenied,true);
 assert.equal(x.run("repeat",x.signCfg).denied,true);
 assert.deepEqual(readdirSync(join(x.source,"lifecycle")),["start.json"]);
 for(const p of [x.ownerResult,x.readerResult])x.copy(x.result,p);
 const pub=x.run("publish",{...x.pins,bundle:x.ownerBundle,data:x.source,result:x.ownerResult});
 assert.equal(pub.packetDigest,s.packetDigest);
 for(const n of ["journal","holder","checkpoint","lifecycle"])x.copy(join(x.source,n),join(x.rd,n));
 const r=x.run("read",{...x.pins,bundle:x.readBundle,data:x.rd,result:x.readerResult,registryPin:pub.registryPin});
 assert.equal(r.authority,"UNVERIFIED");assert.equal(r.verdict,"UNKNOWN");assert.equal(r.packetDigest,s.packetDigest);
 assert.equal(r.wrongBindingDenied,true);
});
test("VIG-C incorrect independent bundle pin blocks signer before consumption",t=>{
 const x=fixture(t),before=readFileSync(x.signCfg.bundle);
 assert.throws(()=>x.run("sign",{...x.signCfg,bundleDigest:"0".repeat(64)}));
 assert.deepEqual(readdirSync(x.signCfg.slot),[]);
 assert.deepEqual(readFileSync(x.signCfg.bundle),before);
});

test("VIG-C unsafe copied registry mode is denied with exact reason before signing",t=>{
 const x=fixture(t),directory=join(x.sd,"lifecycle");
 chmodSync(directory,0o755);
 assert.throws(()=>x.run("sign",x.signCfg),/UNSAFE_JOURNAL_PATH/);
 assert.deepEqual(readdirSync(x.signCfg.slot),[]);
 // Only the test repairs its deliberately altered fixture.
 chmodSync(directory,0o700);
 assert.equal(x.run("sign",x.signCfg).badApprovalDenied,true);
});

test("VIG-C exact environment check accepts special prototypes, rejects any extra or changed entry",()=>{
 const env=Object.assign(Object.create(null),{TZ:"UTC"});
 assert.doesNotThrow(()=>assertRoleEnvironment(env));
 for(const bad of [{},{TZ:"GMT"},{TZ:"UTC",AISN_TEST_EXTRA:"1"}])assert.throws(()=>assertRoleEnvironment(bad));
});
test("VIG-C actual child process.env passes only the exact launcher environment",()=>{
 const url=new URL("../../scripts/t33/vig-session-role.mjs",import.meta.url).href;
 const code=`import {assertRoleEnvironment} from ${JSON.stringify(url)}; assertRoleEnvironment();`;
 const run=env=>spawnSync(process.execPath,["--input-type=module","-e",code],{cwd:"/",env,encoding:"utf8",timeout:10000});
 const good=run({TZ:"UTC"});assert.equal(good.status,0,good.stderr);
 const bad=run({TZ:"UTC",AISN_TEST_EXTRA:"1"});assert.equal(bad.status,1,bad.stderr);
 assert.match(bad.stderr,/AssertionError/);
});
