// T4.4-prep: offline artifact pin check, NOT runtime attestation or authority.
import {createHash,createPublicKey,verify} from "node:crypto";
import {constants,openSync,closeSync,readSync,fstatSync,lstatSync,opendirSync,realpathSync} from "node:fs";
import {isAbsolute,join,normalize} from "node:path";
const DOMAIN=Buffer.from("AISN-T44A-ARTIFACT-MANIFEST-v1\0");
const MAX_ENTRIES=5000,MAX_BYTES=256*1024*1024,MAX_MANIFEST=2*1024*1024;
const hash=b=>createHash("sha256").update(b).digest("hex");
const need=(v,code)=>{if(!v)throw Object.assign(new Error(code),{admissionCode:code});};
const hex=(s,n)=>typeof s==="string"&&s.length===n&&/^[0-9a-f]+$/.test(s);
const rel=s=>typeof s==="string"&&s.length<=240&&s.split("/").length<=24&&
 s.split("/").every(p=>p!=="."&&p!==".."&&/^[A-Za-z0-9._-]{1,120}$/.test(p));
const exact=(x,keys)=>x!==null&&typeof x==="object"&&!Array.isArray(x)&&
 Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const stable=(a,b)=>["dev","ino","mode","uid","gid","nlink","size","mtimeNs","ctimeNs"].every(k=>a[k]===b[k]);
const stat=p=>lstatSync(p,{bigint:true});
function launchSpec(x){
 need(exact(x,["profile","runtime","entrypoint"])&&x.profile==="T44A_LOCAL_FIXTURE_V1"&&
 rel(x.runtime)&&rel(x.entrypoint)&&x.runtime!==x.entrypoint,"INVALID_LAUNCH");
 // Fixed prospective launcher semantics; this module does not launch anything.
 return {profile:x.profile,runtime:x.runtime,entrypoint:x.entrypoint,cwd:"/",env:{TZ:"UTC"}};
}
function checkedStat(s,uid,dir){
 need(s.uid===BigInt(uid),"OWNER_MISMATCH");
 need(dir?s.isDirectory():s.isFile()&&s.nlink===1n,"UNSUPPORTED_ENTRY");
 const mode=Number(s.mode&0o7777n);
 need(dir?mode===0o555:mode===0o444||mode===0o555,"MODE_MISMATCH");
 return mode;
}
// Trusted-side planning/measurement API. Inputs must be outside agent control.
// Requires a quiescent tree; does not establish immutable mount or race freedom.
export function measureArtifact({root,ownerUid,expectedLaunch}){
 need(typeof root==="string"&&root.length<=4096&&root!=="/"&&isAbsolute(root)&&normalize(root)===root&&
 realpathSync(root)===root,"INVALID_ROOT");
 need(Number.isSafeInteger(ownerUid)&&ownerUid>=0&&ownerUid<=4294967294,"INVALID_OWNER");
 const launch=launchSpec(expectedLaunch),entries=[];
 let total=0;
 const chunk=Buffer.alloc(64*1024);
 function walk(path,name){
  need(entries.length<MAX_ENTRIES,"ENTRY_LIMIT");
  const s=stat(path);
  if(s.isDirectory()){
   const mode=checkedStat(s,ownerUid,true);
   entries.push({path:name,kind:"directory",mode});
   const names=[],dir=opendirSync(path);
   try{for(let ent;(ent=dir.readSync())!==null;){
    need(names.length<MAX_ENTRIES-entries.length,"ENTRY_LIMIT");names.push(ent.name);
   }}finally{dir.closeSync();}
   names.sort();
   for(const child of names){
    const next=name?name+"/"+child:child;
    need(rel(next),"INVALID_PATH");
    walk(join(path,child),next);
   }
   need(stable(s,stat(path)),"TREE_CHANGED");
  }else{
   const mode=checkedStat(s,ownerUid,false);
   need(s.size>=0n&&s.size<=BigInt(MAX_BYTES-total),"BYTE_LIMIT");
   const size=Number(s.size);
   const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
   try{
    need(stable(s,fstatSync(fd,{bigint:true})),"TREE_CHANGED");
    const h=createHash("sha256");
    let offset=0;
    while(offset<size){
     const n=readSync(fd,chunk,0,Math.min(chunk.length,size-offset),null);
     need(n>0,"TREE_CHANGED");h.update(chunk.subarray(0,n));offset+=n;
    }
    need(readSync(fd,chunk,0,1,null)===0&&stable(s,fstatSync(fd,{bigint:true}))&&
     stable(s,stat(path)),"TREE_CHANGED");
    total+=size;
    entries.push({path:name,kind:"file",mode,size,digest:h.digest("hex")});
   }finally{closeSync(fd);}
  }
 }
 walk(root,"");
 need(entries.some(e=>e.path===launch.runtime&&e.kind==="file"&&e.mode===0o555)&&
  entries.some(e=>e.path===launch.entrypoint&&e.kind==="file"),"LAUNCH_FILE_MISSING");
 const bytes=Buffer.from(JSON.stringify({format:"AISN-T44A-ARTIFACT-v1",launch,entries}));
 need(bytes.length<=MAX_MANIFEST,"MANIFEST_LIMIT");
 return bytes;
}
export function artifactSigningBytes(bytes){
 need(bytes instanceof Uint8Array&&bytes.byteLength<=MAX_MANIFEST,"MANIFEST_LIMIT");
 return Buffer.concat([DOMAIN,Buffer.from(bytes)]);
}
function publicKey(pin){
 need(typeof pin==="string"&&pin.length<=128,"INVALID_OWNER_KEY");
 const der=Buffer.from(pin,"base64"),key=createPublicKey({key:der,format:"der",type:"spki"});
 need(der.toString("base64")===pin&&key.asymmetricKeyType==="ed25519"&&
 key.export({format:"der",type:"spki"}).equals(der),"INVALID_OWNER_KEY");
 return key;
}
// Independent owner key, manifest digest, launch parameters and OS UID are
// trusted configuration, never fields selected by the submitted manifest.
export function verifyArtifactAdmission({root,ownerUid,expectedLaunch,ownerPublicKey,
 expectedManifestDigest,manifestBytes,signatureHex}={}){
 try{
  need(manifestBytes instanceof Uint8Array&&manifestBytes.byteLength<=MAX_MANIFEST,"MANIFEST_LIMIT");
  const bytes=Buffer.from(manifestBytes);
  need(hex(expectedManifestDigest,64)&&hash(bytes)===expectedManifestDigest,"MANIFEST_PIN_MISMATCH");
  need(hex(signatureHex,128)&&verify(null,artifactSigningBytes(bytes),publicKey(ownerPublicKey),
   Buffer.from(signatureHex,"hex")),"SIGNATURE_MISMATCH");
  // No parser: the exact signed bytes must equal independently generated bytes.
  need(measureArtifact({root,ownerUid,expectedLaunch}).equals(bytes),"ARTIFACT_MISMATCH");
  return {status:"OFFLINE_ARTIFACT_PIN_MATCH",authority:"UNVERIFIED",manifestDigest:expectedManifestDigest,
   runtimeAdmission:"NOT_RUN"};
 }catch(e){return {status:"DENIED",authority:"UNVERIFIED",code:e.admissionCode??"MEASUREMENT_FAILED",
  runtimeAdmission:"NOT_RUN"};}
}
