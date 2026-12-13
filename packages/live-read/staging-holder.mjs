// M09.3b: separate staging holder domain. Reuse M05 publication/key/path
// primitives, not the fixture holder's receipt semantics. Trusted host only.
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { isDeepStrictEqual as same } from 'node:util';
import { privateDirectory, privateFile } from '../broker/journal/storage-core.mjs';
import { digest, jsonBytes, internalJson, requireJournal as check } from '../broker/journal/primitives.mjs';
import { publishImmutable, publicKeyFrom } from '../broker/collector/fixture-holdout.mjs';
import { createStagingStart } from './durable-stage.mjs';

const FORMAT='AISN-M09-STAGING-HOLDOUT-v1';
export const hash=x=>typeof x==='string'&&/^[0-9a-f]{64}$(?![\s\S])/.test(x);
export const exact=(x,keys)=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
export function separateDirectories(...directories) {
  const paths=directories.map(privateDirectory);
  for(let i=0;i<paths.length;i++)for(let j=i+1;j<paths.length;j++)
    check(relative(paths[i],paths[j]).startsWith('..'+sep)&&relative(paths[j],paths[i]).startsWith('..'+sep),'UNSAFE_ROLE_PATH');
}
function manifest(config) {
  const start=createStagingStart(config.start);
  check(same(start,config.start),'START_MISMATCH');publicKeyFrom(config.public_key);
  if(start.ams_binding)check(start.ams_binding.witness_key_sha256===digest(Buffer.from(config.public_key,'base64')),'CHECKPOINT_KEY_INVALID');
  const identity={...start.registry,scope:start.scope,task_id:start.task_id,run_id:start.run_id,start_digest:digest(jsonBytes(start))};
  return {format:FORMAT,identity,public_key:config.public_key};
}
const anchorName=i=>String(i).padStart(4,'0')+'.anchor';
function load(directory,name) {
  const path=join(directory,name);check(privateFile(path,4096),'HOLDOUT_UNAVAILABLE');
  return internalJson(readFileSync(path),4096,'HOLDOUT_CORRUPT');
}
function validRow(row,identity,history) {
  const i=history.length;
  if(!exact(row,['head','kind'])||!exact(row.head,['identity','ordinal','root'])||!same(row.head.identity,identity)||row.head.ordinal!==i||!hash(row.head.root)||i>5)return false;
  if(i===0)return row.kind==='REGISTER';
  const prior=history.at(-1).kind;
  if(row.kind==='TERMINAL')return prior!=='TERMINAL';
  if(row.kind==='RESERVE')return (prior==='REGISTER'||prior==='HTTP')&&history.filter(r=>r.kind==='RESERVE').length<2;
  if(row.kind==='HTTP'||row.kind==='LOSS')return prior==='RESERVE';
  return false;
}
export function initializeStagingHolder(config) {
  const directory=privateDirectory(config.directory), expected=manifest(config);
  check(readdirSync(directory).length===0,'HOLDOUT_CONFLICT');
  publishImmutable(directory,'manifest.json',jsonBytes(expected));
}
export function readStagingHolder(config) {
  const directory=privateDirectory(config.directory),expected=manifest(config),files=readdirSync(directory);
  check(files.length<=8&&files.includes('manifest.json'),'HOLDOUT_UNAVAILABLE');
  check(same(load(directory,'manifest.json'),expected),'HOLDOUT_MISMATCH');
  const names=files.filter(n=>/^\d{4}\.anchor$(?![\s\S])/.test(n)).sort();
  check(files.length===1+names.length+(files.includes('latest.json')?1:0),'HOLDOUT_CORRUPT');
  const history=[];
  for(const name of names){
    check(name===anchorName(history.length),'HOLDOUT_CORRUPT');const row=load(directory,name);
    check(validRow(row,expected.identity,history),'HOLDOUT_CORRUPT');history.push(row);
  }
  const latest=files.includes('latest.json')?load(directory,'latest.json'):null;
  if(latest)check(exact(latest,['id','head'])&&hash(latest.id)&&history.at(-1)?.kind==='TERMINAL'&&same(latest.head,history.at(-1).head),'HOLDOUT_CORRUPT');
  return {manifest:expected,history,latest};
}
// One immutable file per ACK; existing M05 helper fsyncs both file and dir.
// A duplicate/out-of-order ACK never overwrites or silently adopts a record.
export function ackStagingHead(config,head,kind) {
  const state=readStagingHolder(config),row={head:structuredClone(head),kind};
  check(!state.latest&&validRow(row,state.manifest.identity,state.history),'HOLDOUT_CONFLICT');
  publishImmutable(config.directory,anchorName(state.history.length),jsonBytes(row));return true;
}
