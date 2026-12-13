import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,mkdirSync,writeFileSync,chmodSync,rmSync,symlinkSync,linkSync,readFileSync,truncateSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createHash,generateKeyPairSync,sign} from "node:crypto";
import {measureArtifact,verifyArtifactAdmission,artifactSigningBytes} from "../../packages/evidence/artifact-admission.mjs";
const hash=b=>createHash("sha256").update(b).digest("hex");
const launch={profile:"T44A_LOCAL_FIXTURE_V1",runtime:"node",entrypoint:"src/engine.mjs"};
const pair=()=>generateKeyPairSync("ed25519");
function fixture(t){
 const root=mkdtempSync(join(tmpdir(),"aisn-artifact-")),src=join(root,"src");
 mkdirSync(src);for(const [p,b,m] of [["node","synthetic runtime",0o555],["src/engine.mjs","engine",0o444],
 ["src/dep.mjs","dependency",0o444],["config.json","{}",0o444]]){
  writeFileSync(join(root,p),b);chmodSync(join(root,p),m);
 }
 chmodSync(src,0o555);chmodSync(root,0o555);
 t.after(()=>{chmodSync(root,0o755);chmodSync(src,0o755);rmSync(root,{recursive:true,force:true});});
 const base={root,ownerUid:process.getuid(),expectedLaunch:launch};
 const keys=pair(),manifestBytes=measureArtifact(base);
 const opts={...base,manifestBytes,expectedManifestDigest:hash(manifestBytes),
 ownerPublicKey:keys.publicKey.export({format:"der",type:"spki"}).toString("base64"),
 signatureHex:sign(null,artifactSigningBytes(manifestBytes),keys.privateKey).toString("hex")};
 const mutate=(p,b)=>{const path=join(root,p);chmodSync(path,0o644);writeFileSync(path,b);chmodSync(path,p==="node"?0o555:0o444);};
 return {opts,root,src,keys,mutate};
}
const denied=(o,code)=>{const r=verifyArtifactAdmission(o);assert.equal(r.status,"DENIED");assert.equal(r.authority,"UNVERIFIED");if(code)assert.equal(r.code,code);};
test("exact owner-pinned manifest reproducible, never authority or runtime admission",t=>{
 const {opts}=fixture(t);assert.deepEqual(measureArtifact(opts),opts.manifestBytes);
 assert.deepEqual(verifyArtifactAdmission(opts),{status:"OFFLINE_ARTIFACT_PIN_MATCH",authority:"UNVERIFIED",
 manifestDigest:opts.expectedManifestDigest,runtimeAdmission:"NOT_RUN"});
});
test("manifest pin, owner key, signature and launch independently checked",t=>{
 const {opts}=fixture(t);
 denied({...opts,expectedManifestDigest:"0".repeat(64)},"MANIFEST_PIN_MISMATCH");
 denied({...opts,ownerPublicKey:pair().publicKey.export({format:"der",type:"spki"}).toString("base64")},"SIGNATURE_MISMATCH");
 denied({...opts,signatureHex:"0".repeat(128)},"SIGNATURE_MISMATCH");
 denied({...opts,expectedLaunch:{...launch,entrypoint:"src/dep.mjs"}},"ARTIFACT_MISMATCH");
 denied({...opts,expectedLaunch:{...launch,runtime:"../node"}},"INVALID_LAUNCH");
 denied({...opts,expectedLaunch:{...launch,args:["--eval","x"]}},"INVALID_LAUNCH");
 denied({...opts,ownerUid:opts.ownerUid+1},"OWNER_MISMATCH");
});
for(const p of ["node","src/engine.mjs","src/dep.mjs","config.json"])test("changed "+p+" denied",t=>{
 const {opts,mutate}=fixture(t);mutate(p,"replacement");denied(opts,"ARTIFACT_MISMATCH");
});
test("extra and missing entries, even empty directories",t=>{
 const {opts,root,src}=fixture(t);chmodSync(root,0o755);mkdirSync(join(root,"extra"),{mode:0o555});chmodSync(root,0o555);
 denied(opts,"ARTIFACT_MISMATCH");chmodSync(root,0o755);rmSync(join(root,"extra"),{recursive:true});chmodSync(root,0o555);
 chmodSync(src,0o755);rmSync(join(src,"dep.mjs"));chmodSync(src,0o555);denied(opts,"ARTIFACT_MISMATCH");
});
test("writable files and directories denied",t=>{
 const {opts,root,src}=fixture(t);chmodSync(src,0o755);denied(opts,"MODE_MISMATCH");chmodSync(src,0o555);
 chmodSync(join(root,"config.json"),0o644);denied(opts,"MODE_MISMATCH");
});
test("symlink and hardlink denied",t=>{
 const {opts,root,src}=fixture(t);chmodSync(src,0o755);symlinkSync("../config.json",join(src,"link"));chmodSync(src,0o555);
 denied(opts,"UNSUPPORTED_ENTRY");chmodSync(src,0o755);rmSync(join(src,"link"));linkSync(join(root,"config.json"),join(src,"link"));chmodSync(src,0o555);denied(opts,"UNSUPPORTED_ENTRY");
});
test("changed signed bytes rejected even with valid signer and new pin if noncanonical",t=>{
 const {opts,keys}=fixture(t),manifestBytes=Buffer.concat([opts.manifestBytes,Buffer.from(" ")]);
 denied({...opts,manifestBytes,expectedManifestDigest:hash(manifestBytes),signatureHex:sign(null,artifactSigningBytes(manifestBytes),keys.privateKey).toString("hex")},"ARTIFACT_MISMATCH");
});
test("size limit rejects sparse oversized file before reading",t=>{
 const {opts,root}=fixture(t);const p=join(root,"config.json");chmodSync(p,0o644);truncateSync(p,257*1024*1024);chmodSync(p,0o444);
 denied(opts,"BYTE_LIMIT");denied({...opts,manifestBytes:Buffer.alloc(2*1024*1024+1)},"MANIFEST_LIMIT");
});
test("file bytes untouched and invalid root rejected",t=>{
 const {opts,root}=fixture(t);const p=join(root,"config.json"),before=readFileSync(p);
 verifyArtifactAdmission(opts);assert.deepEqual(readFileSync(p),before);denied({...opts,root:root+"/.."},"INVALID_ROOT");
});
