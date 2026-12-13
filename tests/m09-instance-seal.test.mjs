import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,chmodSync,rmSync,readFileSync,writeFileSync,readdirSync,copyFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {build} from './ams/m09-lab-fixture.mjs';
import {bindAmsStaging,prepareAmsRoleHandoff} from '../packages/live-read/ams-staging-admission.mjs';
import {provisionStagingJournal,runDurableStagedRead,finalizeFencedStagedRead} from '../packages/live-read/durable-stage.mjs';
import {initializeStagingHolder,ackStagingHead} from '../packages/live-read/staging-holder.mjs';
import {prepareProtectedAmsRuntime} from '../packages/live-read/protected-runtime-plan.mjs';
import {publishStagingLatest} from '../packages/live-read/staging-checkpoint.mjs';
import {reviewClosedM09} from '../scripts/t33/m09-capsule-review.mjs';
import {assessInstanceEvidence} from '../packages/live-read/instance-evidence.mjs';
import {digest,jsonBytes} from '../packages/broker/journal/primitives.mjs';
import {startM09FixtureEndpoint,auditM09Fence} from '../scripts/t33/m09-qualification-harness.mjs';
const path=s=>fileURLToPath(new URL('../'+s,import.meta.url));
const harness=String.raw`
import base64,hashlib,json,os,pathlib,runpy,subprocess,sys,time
D=runpy.run_path(sys.argv[1]);I=D['I'];A=D['A'];cfg=json.load(sys.stdin);root=pathlib.Path(cfg['root']);uid=os.getuid()
node,peer,sign=sys.argv[2:];descriptor=cfg['descriptor'];snap=I['encode'](descriptor)
pins={k:hashlib.sha256(k.encode()).hexdigest() for k in I['PINS']}
pins.update(start_sha256=descriptor['start_sha256'],snapshot_sha256=I['sha'](snap),
    assessment_sha256=cfg['assessment'],executable_sha256=I['sha'](pathlib.Path(node).read_bytes()))
a,b=I['channel']();fd=b.fileno();args=[node,peer,'--m09-fixture',str(fd)]
p=subprocess.Popen(args,cwd=root,pass_fds=(fd,),stdout=subprocess.PIPE,stderr=subprocess.PIPE,stdin=subprocess.DEVNULL,start_new_session=True);b.close()
end=time.monotonic()+25
io=D['BoundedCellIO'](p,16384)
def argv(args):return b'\0'.join(os.fsencode(x) for x in args)+b'\0'
def grant():
    assert not list((root/'eval-db').iterdir())
    for src,dst,lim,pin in [('source-db','eval-db',{'broker.sqlite':2*1024*1024},descriptor['db']),('source-holder','eval-hold',A['HISTORY'],descriptor['holder']),('input','eval-input',{'handoff.json':65536},{'handoff.json':descriptor['handoff_sha256']})]:
        assert A['copy_closed_group'](root/src,root/dst,uid,uid,lim)==pin
def seal(session,recheck):
    parent,child=I['channel']();q=None
    try:
        req=cfg['request']
        req['instance']={'fd':child.fileno(),'session':session.session,'descriptor':base64.b64encode(snap).decode(),'snapshot_sha256':pins['snapshot_sha256']}
        cmd=[node,sign,'--instance-sign']
        q=subprocess.Popen(cmd,pass_fds=(child.fileno(),),stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True)
        child.close();D['write_request'](q,json.dumps(req,separators=(',',':')).encode(),end)
        def checked():
            if cfg['mode']=='revoke':session.revoke()
            recheck()
        D['instance_seal_exchange'](parent,q,uid,os.getgid(),argv(cmd),session,checked,pins,end)
        raw,err=D['BoundedCellIO'](q,16384).finish(end)
        return D['S']['strict_row'](raw)
    finally:
        parent.close();child.close()
        if q is not None:D['stop_cell_child'](q)
try:
    assert io.read_ready(end)=={'event':'INSTANCE_READY'}
    session=I['InstanceSession'](a,p,expected_uid=uid,expected_gid=os.getgid(),expected_argv=argv(args),pins=pins,measure=lambda:dict(pins),ttl_ms=20000)
    try:
        out=session.run(snap,grant=grant,seal=seal)
        D['finish_instance_evaluator'](io,end)
        seal_result=out.pop('seal_result');print(json.dumps({'status':out['status'],'seal':seal_result,'receipt':out}))
    except (RuntimeError,OSError) as e:
        print(json.dumps({'status':'DENIED','reason':str(e)}))
finally:
    a.close();b.close();D['stop_cell_child'](p)
`;
function runPython(req){return new Promise((resolve,reject)=>{
  const p=spawn('python3',['-I','-S','-c',harness,path('scripts/t33/m09-cell-driver.py'),process.execPath,path('scripts/t33/m09-instance-evaluator.mjs'),path('packages/live-read/protected-role.mjs')],{stdio:['pipe','pipe','pipe']});
  let out='',err='';const timer=setTimeout(()=>p.kill(),30000);
  p.stdout.on('data',x=>out+=x);p.stderr.on('data',x=>err+=x);p.on('error',reject);p.on('close',code=>{clearTimeout(timer);if(code===0){try{resolve(JSON.parse(out));}catch(e){reject(e);}}else reject(Error(err));});
  p.stdin.end(JSON.stringify(req));
});}
const dir=(r,n)=>{const p=join(r,n);mkdirSync(p,{mode:0o700});return p;};
const files=p=>Object.fromEntries(readdirSync(p).sort().map(n=>[n,digest(readFileSync(join(p,n)))]));
function copy(src,dst){for(const n of readdirSync(src)){copyFileSync(join(src,n),join(dst,n));chmodSync(join(dst,n),0o600);}}
for(const mode of ['normal','revoke','tampered-signer'])test('instance-bound real closed assessment and separate signer: '+mode,async t=>{
  const root=mkdtempSync(join(tmpdir(),'aisn-r05b-'));chmodSync(root,0o700);t.after(()=>rmSync(root,{recursive:true,force:true}));
  const db=dir(root,'source-db'),held=dir(root,'source-holder'),keys=dir(root,'keys'),input=dir(root,'input');
  for(const n of ['eval-db','eval-hold','eval-input','sign-db','sign-hold','sign-out'])dir(root,n);
  const endpoint=await startM09FixtureEndpoint();t.after(()=>endpoint.close());
  const {config,witness}=build(endpoint.port),a=bindAmsStaging({...config,run:true});
  const journal={directory:db,start:a.stage,registry:a.registry},holder={directory:held,start:a.stage,public_key:a.witness_public_key};
  provisionStagingJournal(journal);initializeStagingHolder(holder);
  const ack=(h,k)=>ackStagingHead(holder,h,k);
  const prefix=await runDurableStagedRead({...journal,input:a.stage.input,port:a.stage.port,publishAnchor:ack,deferTerminal:true});
  const observed={event:'DONE',...await endpoint.fence()};
  const fenceProof=auditM09Fence({journal,holder,head:prefix.head,result_sha256:digest(jsonBytes(prefix.value)),observed});
  const terminal=await finalizeFencedStagedRead({...journal,head:prefix.head,result_sha256:fenceProof.result_sha256,fence_sha256:fenceProof.fence_sha256,publishAnchor:ack});
  const handoff=prepareAmsRoleHandoff(config);
  const descriptor={format:'AISN-M09-INSTANCE-SNAPSHOT-v1',start_sha256:digest(jsonBytes(a.stage)),handoff_sha256:digest(jsonBytes(handoff)),
    db:files(db),holder:files(held),head:terminal.head,result_sha256:fenceProof.result_sha256};
  const expected=assessInstanceEvidence({descriptor,handoff,journalDirectory:db,holderDirectory:held});
  writeFileSync(join(input,'handoff.json'),jsonBytes(handoff),{mode:0o600});
  copy(db,join(root,'sign-db'));copy(held,join(root,'sign-hold'));
  if(mode==='tampered-signer')writeFileSync(join(root,'sign-hold','0001.anchor'),'{}');
  const key=witness.privateKey.export({type:'pkcs8',format:'der'});
  try{writeFileSync(join(keys,'signer.pk8'),key,{mode:0o600});}finally{key.fill(0);}
  const role_uids={capture:61001,holder:61002,reader:61003,signer:process.getuid()};
  const plan=prepareProtectedAmsRuntime({handoff,role_uids});
  const request={format:'AISN-M09-LAB-ROLE-v1',phase:'sign',root,role_uids,plan_sha256:plan.plan_sha256,handoff};
  const result=await runPython({root,descriptor,assessment:expected.assessment_sha256,request,mode});
  if(mode==='normal'){
    assert.equal(result.status,'INSTANCE_CANDIDATE_MATCH',result.reason??'instance seal failed');assert.equal(result.seal.integrity,'SEALED');assert.equal(readdirSync(join(root,'sign-out')).length,1);
    const cp=result.seal.id;assert.equal(publishStagingLatest({journal,holder,directory:join(root,'sign-out'),id:cp}).checkpoint_state,'CURRENT');
    const reviewRoot=dir(root,'audit');
    copy(db,dir(reviewRoot,'db'));copy(held,dir(reviewRoot,'holder'));copy(join(root,'sign-out'),dir(reviewRoot,'artifact'));
    const req={handoff,role_uids,plan_sha256:plan.plan_sha256,checkpoint_id:cp,observed,
      fence:{head:prefix.head,result_sha256:fenceProof.result_sha256,fence_sha256:fenceProof.fence_sha256},instance:result.receipt};
    assert.equal(reviewClosedM09(reviewRoot,req).event,'AUDIT');
    assert.throws(()=>reviewClosedM09(reviewRoot,{...req,instance:{...req.instance,assessment_sha256:'f'.repeat(64)}}));
  }
  else{assert.equal(result.status,'DENIED');assert.deepEqual(readdirSync(join(root,'sign-out')),[]);}
});
