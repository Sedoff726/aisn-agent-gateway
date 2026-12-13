// Fixed closed M09 evidence descriptor. No key, dispatch or authority.
import {constants,openSync,closeSync,readSync,fstatSync,lstatSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {digest,jsonBytes,internalJson,requireJournal as check} from '../broker/journal/primitives.mjs';
import {privateDirectory} from '../broker/journal/storage-core.mjs';
import {verifyAmsRoleHandoff} from './ams-staging-admission.mjs';
import {prepareStagingAssessment} from './staging-checkpoint.mjs';
import {exact,hash} from './staging-holder.mjs';
const DB={'broker.sqlite':2*1024*1024},HOLD={'manifest.json':4096,...Object.fromEntries(Array.from({length:6},(_,n)=>[String(n).padStart(4,'0')+'.anchor',4096]))};
const ident=s=>[s.dev,s.ino,s.size,s.mode,s.uid,s.gid,s.nlink,s.mtimeNs,s.ctimeNs].map(String);
export function readInstanceFile(path,limit){
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const s=fstatSync(fd,{bigint:true});
    check(s.isFile()&&s.nlink===1n&&s.uid===BigInt(process.getuid())&&s.gid===BigInt(process.getgid())&&(s.mode&0o7777n)===0o600n&&s.size>0n&&s.size<=BigInt(limit),'INSTANCE_FILE');
    const buf=Buffer.alloc(Number(s.size)+1);let n=0;
    while(n<buf.length){const got=readSync(fd,buf,n,buf.length-n,null);if(!got)break;n+=got;}
    check(n===Number(s.size)&&same(ident(s),ident(fstatSync(fd,{bigint:true})))&&same(ident(s),ident(lstatSync(path,{bigint:true}))),'INSTANCE_DRIFT');
    return buf.subarray(0,n);
  }finally{closeSync(fd);}
}
function checkGroup(directory,pins,limits){
  privateDirectory(directory);check(exact(pins,Object.keys(limits))&&same(readdirSync(directory).sort(),Object.keys(limits).sort()),'INSTANCE_INVENTORY');
  for(const [name,max] of Object.entries(limits))check(hash(pins[name])&&digest(readInstanceFile(join(directory,name),max))===pins[name],'INSTANCE_SNAPSHOT_PIN');
}
export function assessInstanceEvidence({descriptor,handoff,journalDirectory,holderDirectory}){
  check(exact(descriptor,['format','start_sha256','handoff_sha256','db','holder','head','result_sha256'])&&descriptor.format==='AISN-M09-INSTANCE-SNAPSHOT-v1'&&hash(descriptor.start_sha256)&&hash(descriptor.result_sha256),'INSTANCE_DESCRIPTOR');
  check(digest(jsonBytes(handoff))===descriptor.handoff_sha256,'INSTANCE_HANDOFF');
  const a=verifyAmsRoleHandoff(handoff);check(a.status==='STAGING_BINDING_MATCH'&&digest(jsonBytes(a.stage))===descriptor.start_sha256,'INSTANCE_START');
  const verify=()=>{checkGroup(journalDirectory,descriptor.db,DB);checkGroup(holderDirectory,descriptor.holder,HOLD);};
  verify();
  const assessment=prepareStagingAssessment({journal:{directory:journalDirectory,start:a.stage,registry:a.registry},holder:{directory:holderDirectory,start:a.stage,public_key:a.witness_public_key}});
  check(same(assessment.statement.head,descriptor.head)&&assessment.statement.result_sha256===descriptor.result_sha256,'INSTANCE_ASSESSMENT');
  verify();return assessment;
}
