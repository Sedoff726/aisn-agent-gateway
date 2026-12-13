// Explicitly opted-in local aggregate counters. No transport, identity or module data.
import { constants as F, closeSync, fstatSync, fsyncSync, lstatSync, mkdirSync,
  openSync, readSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';

const FORMAT='AISN-MDK-LOCAL-USAGE-v1';
const EVENTS=['scaffold_created','local_run_completed'];
const MAX=1_000_000_000;
const LIMIT=512;
const fail=()=>{throw new Error('USAGE_STORE_UNAVAILABLE');};
const need=ok=>{if(!ok)fail();};
const canonical=counts=>JSON.stringify({format:FORMAT,scaffold_created:counts.scaffold_created,
  local_run_completed:counts.local_run_completed})+'\n';
const owner=()=>{need(typeof process.getuid==='function');return process.getuid();};
function absolute(path){
  need(typeof path==='string'&&path.length<=4096&&isAbsolute(path)&&resolve(path)===path&&path!=='/');
  return path;
}
function directory(path){
  path=absolute(path);
  const st=lstatSync(path);
  need(st.isDirectory()&&st.uid===owner()&&(st.mode&0o7777)===0o700&&realpathSync(path)===path);
  return path;
}
function readState(dir){
  const path=join(dir,'state.json'),before=lstatSync(path);
  const valid=st=>st.isFile()&&st.uid===owner()&&(st.mode&0o7777)===0o600&&st.nlink===1&&st.size<=LIMIT;
  need(valid(before));
  const fd=openSync(path,F.O_RDONLY|F.O_NOFOLLOW|F.O_NONBLOCK);
  try{
    const st=fstatSync(fd);
    need(valid(st)&&st.ino===before.ino&&st.dev===before.dev);
    const buf=Buffer.alloc(LIMIT+1);
    let n=0;
    while(n<buf.length){
      const size=readSync(fd,buf,n,buf.length-n,null);if(size===0)break;n+=size;
    }
    need(n>0&&n<=LIMIT);
    const raw=buf.subarray(0,n).toString('utf8'),value=JSON.parse(raw);
    need(value!==null&&typeof value==='object'&&value.format===FORMAT&&
      EVENTS.every(k=>Number.isSafeInteger(value[k])&&value[k]>=0&&value[k]<=MAX)&&canonical(value)===raw);
    return {scaffold_created:value.scaffold_created,local_run_completed:value.local_run_completed};
  }finally{closeSync(fd);}
}
function freshFile(path,bytes,onOpen=()=>{}){
  const fd=openSync(path,F.O_WRONLY|F.O_CREAT|F.O_EXCL|F.O_NOFOLLOW,0o600);
  try{onOpen();writeFileSync(fd,bytes);fsyncSync(fd);}finally{closeSync(fd);}
}
export function initializeUsageStore(path){
  path=absolute(path);
  need(realpathSync(resolve(path,'..'))===resolve(path,'..'));
  mkdirSync(path,{mode:0o700}); // exclusive; never reinitialize existing counters
  directory(path);
  freshFile(join(path,'state.json'),canonical({scaffold_created:0,local_run_completed:0}));
}
export function usageReport(path){
  const counts=readState(directory(path));
  return {format:FORMAT,measurement:'SELF_REPORTED_LOCAL_EVENTS',counts,
    unique_modules:'UNKNOWN',agent_authorship:'UNVERIFIED',authority:'UNVERIFIED'};
}
export function recordLocalUsage(path,event){
  // The recorder is not a trusted proof source. Only fixed event enums.
  need(EVENTS.includes(event));
  const dir=directory(path),lock=join(dir,'.lock');
  let fd;
  try{fd=openSync(lock,F.O_WRONLY|F.O_CREAT|F.O_EXCL|F.O_NOFOLLOW,0o600);}
  catch{fail();}
  let next;
  try{
    const counts=readState(dir);
    if(counts[event]>=MAX)return 'SATURATED';
    counts[event]++;
    const candidate=join(dir,'.next-'+randomBytes(16).toString('hex'));
    freshFile(candidate,canonical(counts),()=>{next=candidate;});
    renameSync(next,join(dir,'state.json'));next=undefined;
    return 'RECORDED';
  }finally{
    try{if(next)unlinkSync(next);}catch(error){if(error.code!=='ENOENT')throw error;}
    finally{try{closeSync(fd);}finally{unlinkSync(lock);}}
  }
}
// Optional instrumentation never changes a successful module operation into a failure.
// An I/O error is UNKNOWN rather than a retry: the update may already have committed.
export function maybeRecordLocalUsage(path,event){
  if(path===undefined)return {};
  try{return {usage_recording:recordLocalUsage(path,event)};}
  catch{return {usage_recording:'UNKNOWN'};}
}
