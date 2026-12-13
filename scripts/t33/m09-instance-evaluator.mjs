// R05a fixed synthetic protocol peer, no private key, filesystem snapshot,
// provider, generic evaluation, result authority or execution admission.
import {fstatSync,readSync,writeSync,closeSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {assessInstanceEvidence,readInstanceFile} from '../../packages/live-read/instance-evidence.mjs';
import {internalJson} from '../../packages/broker/journal/primitives.mjs';
const MAX=24576, SNAP=16384;
const hash=b=>createHash('sha256').update(b).digest('hex');
const pin=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const need=x=>{if(!x)throw Error('INSTANCE_PROTOCOL');};
const encode=x=>Buffer.from(JSON.stringify(Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]]))));
const exact=(x,k)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===k.length&&k.every(n=>Object.hasOwn(x,n));
let fd;
try{
  const fixture=process.argv.length===4&&process.argv[2]==='--m09-fixture'&&process.getuid()!==0;
  const m09=process.argv.length===4&&process.argv[2]==='--m09'||fixture;
  const root=fixture?process.cwd():'/work/roles';
  need((m09||process.argv.length===3)&&/^\d{1,4}$/.test(process.argv.at(-1)));
  fd=Number(process.argv.at(-1));need(fd>=3&&fd<=1023&&fstatSync(fd).isSocket());
  function receive(){
    const b=Buffer.alloc(MAX+1),n=readSync(fd,b,0,b.length,null);
    need(n>0&&n<=MAX);
    const raw=b.subarray(0,n),row=JSON.parse(raw.toString('utf8'));
    need(encode(row).equals(raw));return row;
  }
  function send(row){const b=encode(row);need(b.length<=MAX&&writeSync(fd,b,0,b.length,null)===b.length);}
  if(m09)process.stdout.write(JSON.stringify({event:'INSTANCE_READY'})+'\n');
  const c=receive();
  need(exact(c,['event','session','nonce','start_sha256'])&&c.event==='CHALLENGE'&&[c.session,c.nonce,c.start_sha256].every(pin));
  send({...c,event:'REQUEST'});
  const g=receive();
  need(exact(g,['event','session','nonce','snapshot','snapshot_sha256'])&&g.event==='GRANT'&&g.session===c.session&&
    pin(g.nonce)&&g.nonce!==c.nonce&&pin(g.snapshot_sha256)&&typeof g.snapshot==='string'&&g.snapshot.length<=Math.ceil(SNAP/3)*4);
  const bytes=Buffer.from(g.snapshot,'base64');
  need(bytes.length>0&&bytes.length<=SNAP&&bytes.toString('base64')===g.snapshot&&hash(bytes)===g.snapshot_sha256);
  let assessment_sha256;
  if(m09){
    const descriptor=internalJson(bytes,SNAP);
    need(descriptor.start_sha256===c.start_sha256);
    const handoff=internalJson(readInstanceFile(root+'/eval-input/handoff.json',65536),65536);
    assessment_sha256=assessInstanceEvidence({descriptor,handoff,journalDirectory:root+'/eval-db',holderDirectory:root+'/eval-hold'}).assessment_sha256;
  }else assessment_sha256=hash(Buffer.concat([Buffer.from('AISN-R05A-FIXTURE\0'),bytes]));
  send({event:'ASSESS',session:c.session,nonce:g.nonce,assessment_sha256});
  if(m09){
    const recheck=receive();
    need(exact(recheck,['event','session','nonce'])&&recheck.event==='RECHECK'&&recheck.session===c.session&&pin(recheck.nonce));
    // Re-read and recompute from the exact granted snapshot before seal.
    const descriptor=internalJson(bytes,SNAP),handoff=internalJson(readInstanceFile(root+'/eval-input/handoff.json',65536),65536);
    need(assessInstanceEvidence({descriptor,handoff,journalDirectory:root+'/eval-db',holderDirectory:root+'/eval-hold'}).assessment_sha256===assessment_sha256);
    send({...recheck,event:'RECHECKED',assessment_sha256});
  }
  // Stay alive pending supervisor teardown. No seal token is delivered.
  const eof=Buffer.alloc(1);need(readSync(fd,eof,0,1,null)===0);
}catch{process.exitCode=2;}
finally{if(Number.isInteger(fd)&&fd>=3)try{closeSync(fd);}catch{}}
