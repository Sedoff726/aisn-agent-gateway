import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,mkdirSync,chmodSync,rmSync,readFileSync,writeFileSync,readdirSync,renameSync,symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { build } from './ams/m09-lab-fixture.mjs';
import { bindAmsStaging,prepareAmsRoleHandoff,signAmsStagingCheckpoint,publishAmsStagingCheckpoint } from '../packages/live-read/ams-staging-admission.mjs';
import { provisionStagingJournal,runDurableStagedRead,finalizeFencedStagedRead } from '../packages/live-read/durable-stage.mjs';
import { initializeStagingHolder,ackStagingHead } from '../packages/live-read/staging-holder.mjs';
import { prepareProtectedAmsRuntime } from '../packages/live-read/protected-runtime-plan.mjs';
import { digest,jsonBytes } from '../packages/broker/journal/primitives.mjs';
import { startM09FixtureEndpoint,auditM09Fence,auditM09Negative,auditM09FaultPrefix } from '../scripts/t33/m09-qualification-harness.mjs';
import { reviewClosedM09,reviewEvidenceCapsule,reviewFailureCapsule } from '../scripts/t33/m09-capsule-review.mjs';

const python=fileURLToPath(new URL('../scripts/t33/m09-evidence-capsule.py',import.meta.url));
const adapter=fileURLToPath(new URL('../scripts/t33/m09-runtime-adapter.py',import.meta.url));
const replay=fileURLToPath(new URL('../scripts/t33/m09-capsule-review.mjs',import.meta.url));
const custody=String.raw`
import json,os,pathlib,runpy,sys
e=runpy.run_path(sys.argv[1]);a=runpy.run_path(sys.argv[2]);r=json.load(sys.stdin);owner=os.getuid()
store=pathlib.Path(r['store']);run=r['run']
e['reserve'](store,run,owner,reference_pin='a'*64,runtime_pin='b'*64)
resource=None
if r.get('resource'):
    o=runpy.run_path(str(pathlib.Path(sys.argv[1]).with_name('m09-cell-observation.py')))
    q=r['resource'];review=r['review'];proof=r['proof']
    obs=o['compose'](q['before'],q['after'],run=run,reference_pin='a'*64,runtime_pin='b'*64,native_pin='c'*64,
        start_pin=q['stage_sha256'],plan_pin=review['plan_sha256'],fence_pin=proof['fence_sha256'],
        checkpoint=review['checkpoint_id'],result_pin=proof['result_sha256'])
    resource=o['compose_resource'](obs,q['probes'],q['restored'],run=run,ref='a'*64,runtime='b'*64,native='c'*64,host=q['host'],io_scope=q.get('io_scope'))
p=e['stage_success'](store,run,pathlib.Path(r['source']),r['review'],r['proof'],'a'*64,'b'*64,a['copy_closed_group'],owner=owner,resource=resource)
if resource:assert e['provisional_resource_pin'](store,run,owner)==resource['resource_sha256']
assert not (store/'pins'/(run+'.json')).exists()
assert e['read_provisional'](store,run,owner)==p
if resource:terminal_obs=resource['cell_observation_candidate']
else:
    o={'run':run,'reference_sha256':'a'*64,'runtime_sha256':'b'*64,'native_sha256':'c'*64,
       'checkpoint_id':r['proof']['checkpoint_id'],'result_sha256':r['proof']['result_sha256'],'fence_sha256':r['proof']['fence_sha256']}
    terminal_obs={'observation':o,'observation_sha256':e['digest'](o)}
p=e['finalize_success'](store,run,p,terminal_obs,'resource' if resource else 'normal',owner=owner)
ref=e['terminal_ref'](store,run,p,owner)
assert e['review_terminal'](store,run,ref['pin_sha256'],owner)['outcome']=='SUCCESS'
assert e['read_pin'](store,run,owner)==p
print(json.dumps(p))
`;
const dir=(root,name)=>{const p=join(root,name);mkdirSync(p,{mode:0o700});return p;};
for(const resourceMode of [false,true,"scope"])test('real fenced capsule survives removal of original workspace; '+(resourceMode==='scope'?'tmpfs scope replay':resourceMode?'low-cap resource replay':'independent pins and offline replay'),async t=>{
  const root=mkdtempSync(join(tmpdir(),'aisn-r04-'));chmodSync(root,0o700);
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const store=dir(root,'custody');for(const n of ['runs','pins','attempts','failure-pins'])dir(store,n);
  const source=dir(root,'source'),key=dir(root,'key'),database=dir(source,'db'),held=dir(source,'holder'),artifact=dir(source,'artifact');
  const endpoint=await startM09FixtureEndpoint();t.after(()=>endpoint.close());
  const {config,witness}=build(endpoint.port),a=bindAmsStaging({...config,run:true});
  assert.equal(a.status,'STAGING_BINDING_MATCH');
  const journal={directory:database,start:a.stage,registry:a.registry};
  const holder={directory:held,start:a.stage,public_key:a.witness_public_key};
  provisionStagingJournal(journal);initializeStagingHolder(holder);
  const ack=(h,k)=>ackStagingHead(holder,h,k);
  const prefix=await runDurableStagedRead({...journal,input:a.stage.input,port:a.stage.port,publishAnchor:ack,deferTerminal:true});
  assert.equal(prefix.capture_state,'PREFIX_COMMITTED');
  const observed={event:'DONE',...await endpoint.fence()};
  const receipt=auditM09Fence({journal,holder,head:prefix.head,result_sha256:digest(jsonBytes(prefix.value)),observed});
  const fence={head:prefix.head,result_sha256:receipt.result_sha256,fence_sha256:receipt.fence_sha256};
  await finalizeFencedStagedRead({...journal,...fence,publishAnchor:ack});
  const privateBytes=witness.privateKey.export({type:'pkcs8',format:'der'});
  try{writeFileSync(join(key,'signer.pk8'),privateBytes,{mode:0o600});}finally{privateBytes.fill(0);}
  const cfg={...config,journal,holder,directory:artifact,keyDirectory:key};
  const signed=signAmsStagingCheckpoint(cfg);assert.equal(signed.integrity,'SEALED');
  assert.equal(publishAmsStagingCheckpoint({...cfg,id:signed.id}).checkpoint_state,'CURRENT');
  const handoff=prepareAmsRoleHandoff(config),role_uids={capture:61001,holder:61002,signer:61003,reader:61004};
  const plan=prepareProtectedAmsRuntime({handoff,role_uids});
  const review={handoff,role_uids,plan_sha256:plan.plan_sha256,checkpoint_id:signed.id,observed,fence};
  const proof=reviewClosedM09(source,review),run='1'.repeat(32);
  let resource;
  if(resourceMode){
    const ns=['mnt','pid','net','ipc'],namespace=n=>Object.fromEntries(ns.map(k=>[k,k+':['+n+']']));
    const before={leaf:{device:1,inode:2},cell:{device:1,inode:3},namespaces:namespace(11),
      mounts:Object.fromEntries(['/','/usr','/runtime','/work','/proc'].map((k,i)=>[k,{id:i+20,parent:1,device:'0:20',
        type:k==='/proc'?'proc':['/','/work'].includes(k)?'tmpfs':'ext4',
        flags:[k==='/work'?'rw':'ro','nosuid','nodev',...(['/','/work','/proc'].includes(k)?['noexec']:[])].sort(),backing_sha256:'d'.repeat(64)}])),
      limits:{'cpu.max':'100000 100000','memory.max':'805306368','memory.swap.max':'0','memory.oom.group':'1','pids.max':'64'},
      work_capacity:{bytes:192*1024*1024,inodes:4096},route_sha256:'e'.repeat(64),population:{populated:0,pids_current:0},
      counters:{'cpu.stat':{usage_usec:0,user_usec:0,system_usec:0,nr_periods:0,nr_throttled:0,throttled_usec:0},
        'memory.events':{low:0,high:0,max:0,oom:0,oom_kill:0},'pids.events':{max:0}},memory_current:0,io_stat:{sha256:digest(Buffer.alloc(0)),bytes:0}};
    const restored=structuredClone(before),after=structuredClone(before);
    const low={'cpu.max':'25000 100000','memory.max':'67108864','memory.swap.max':'0','memory.oom.group':'1','pids.max':'1'};
    const specs=[['cpu','cpu.stat',['nr_throttled','throttled_usec','usage_usec'],'EXIT_0','CPU_DONE'],
      ['memory','memory.events',['max','oom','oom_kill'],'SIGKILL_9',''],['pids','pids.events',['max'],'EXIT_0','PID_DENIED']];
    const probes=specs.map(([kind,group,fields,exit,stdout])=>{
      for(const k of fields){restored.counters[group][k]=2;after.counters[group][k]=3;}
      return {kind,leaf:before.leaf,limits:low,before:Object.fromEntries(fields.map(k=>[k,0])),after:Object.fromEntries(fields.map(k=>[k,2])),
        exit,stdout,watchdog_timeout:false,pids_current:0};
    });
    resource={before,after,restored,probes,host:namespace(10),stage_sha256:plan.plan.stage_sha256};
    if(resourceMode==='scope')resource.io_scope={format:'AISN-M09-TMPFS-SCOPE-v1',leaf:before.leaf,mount:before.mounts['/work'],
      probes:[{kind:'byte',count:1048576,errno:'ENOSPC',before:{bytes:1048576,inodes:128,free_bytes:1048576,free_inodes:101},capacity:{bytes:1048576,inodes:128,free_bytes:0,free_inodes:100}},
        {kind:'inode',count:100,errno:'ENOSPC',before:{bytes:1048576,inodes:128,free_bytes:1048576,free_inodes:100},capacity:{bytes:1048576,inodes:128,free_bytes:1048576,free_inodes:0}}],
      io_max:{sha256:digest(Buffer.alloc(0)),bytes:0},block_device_enforcement:'NOT_RUN_NO_APPROVED_WRITABLE_BLOCK_TARGET'};
  }
  const p=spawnSync('python3',['-I','-S','-c',custody,python,adapter],{input:JSON.stringify({store,run,source,review,proof,resource}),encoding:'utf8',timeout:10000});
  assert.equal(p.status,0,p.stderr);
  const pin=JSON.parse(p.stdout),capsule=join(store,'runs',run);
  assert.deepEqual(pin,JSON.parse(readFileSync(join(store,'pins',run+'.json'))));
  assert.deepEqual(readdirSync(capsule).sort(),['artifact','db','holder','manifest.json',...(resourceMode?['resource.json']:[]),'review.json']);
  rmSync(source,{recursive:true});rmSync(key,{recursive:true});
  const args={directory:capsule,expected_manifest_sha256:pin.manifest_sha256,expected_checkpoint_id:pin.checkpoint_id};
  const child=spawnSync(process.execPath,[replay,'--review',capsule,pin.manifest_sha256,pin.checkpoint_id],{encoding:'utf8',timeout:10000});
  assert.equal(child.status,0,child.stderr);const out=JSON.parse(child.stdout);
  assert.equal(out.status,'REPLAY_MATCH');assert.equal(out.terminal_state,'NOT_VERIFIED');assert.equal(out.authority,'UNVERIFIED');assert.equal(out.result_sha256,proof.result_sha256);
  assert.equal(out.review_sha256,proof.review_sha256);assert.equal(out.fence_sha256,proof.fence_sha256);
  if(resourceMode){
    assert.equal(out.resource_state,'LOW_CAP_CUSTODY_MATCH');assert.equal(out.operational_limits_stress,'NOT_RUN');assert.equal(out.io_enforcement,'NOT_RUN');
    if(resourceMode==='scope')assert.equal(out.tmpfs_scope,'LOW_CAP_CUSTODY_MATCH');
    const fp=join(capsule,'resource.json'),mp=join(capsule,'manifest.json'),original=readFileSync(fp),mr=readFileSync(mp);
    for(const mutate of [d=>{d.probes[0].after.nr_throttled=0;},d=>{d.probes[1].exit='EXIT_0';},d=>{d.restored.limits['pids.max']='1';},d=>{d.io_enforcement='PASS';},...(resourceMode==='scope'?[d=>{d.io_scope.probes[0].capacity.free_bytes=1;},d=>{d.io_scope.block_device_enforcement='PASS';},d=>{d.io_scope.mount.id++;}]:[])]){
      const d=JSON.parse(original),m=JSON.parse(mr);mutate(d);
      delete d.resource_sha256;d.resource_sha256=cDigest(d);
      const n=jsonBytes(d);writeFileSync(fp,n);m.files['resource.json']={sha256:digest(n),bytes:n.length};
      const mm=jsonBytes(m);writeFileSync(mp,mm);
      assert.equal(reviewEvidenceCapsule(args).status,'DENIED');
      assert.equal(reviewEvidenceCapsule({...args,expected_manifest_sha256:digest(mm)}).status,'DENIED');
      writeFileSync(fp,original);writeFileSync(mp,mr);
    }
    assert.equal(reviewEvidenceCapsule(args).resource_state,'LOW_CAP_CUSTODY_MATCH');
  }else assert.equal(out.resource_state,undefined);
  assert.equal(reviewEvidenceCapsule({...args,expected_checkpoint_id:'f'.repeat(64)}).code,'CAPSULE_STALE');
  assert.equal(reviewEvidenceCapsule({...args,expected_manifest_sha256:'f'.repeat(64)}).code,'CAPSULE_CORRUPT');
  assert.equal(reviewEvidenceCapsule({...args,expected_manifest_sha256:undefined}).code,'EXPECTED_PIN_REQUIRED');
  const db=join(capsule,'db','broker.sqlite'),hidden=db+'.hidden',original=readFileSync(db);
  renameSync(db,hidden);assert.equal(reviewEvidenceCapsule(args).code,'CAPSULE_MISSING');renameSync(hidden,db);
  const mutated=Buffer.from(original);mutated[0]^=1;writeFileSync(db,mutated);assert.equal(reviewEvidenceCapsule(args).code,'CAPSULE_CORRUPT');
  writeFileSync(db,original);assert.equal(reviewEvidenceCapsule(args).status,'REPLAY_MATCH');
  const extra=join(capsule,'extra');writeFileSync(extra,'x',{mode:0o600});assert.equal(reviewEvidenceCapsule(args).code,'CAPSULE_CORRUPT');rmSync(extra);
  renameSync(db,hidden);symlinkSync(hidden,db);assert.equal(reviewEvidenceCapsule(args).code,'CAPSULE_CORRUPT');rmSync(db);renameSync(hidden,db);
  // Expiry only changes review admission, not authority or automatic deletion.
  const manifest=join(capsule,'manifest.json'),m=JSON.parse(readFileSync(manifest));
  m.created_at_ms=1;m.expires_at_ms=86400001;
  const raw=Buffer.from(JSON.stringify(m));writeFileSync(manifest,raw);
  assert.equal(reviewEvidenceCapsule({...args,expected_manifest_sha256:digest(raw)}).code,'CAPSULE_STALE');
});

const negativeCustody=String.raw`
import json,os,pathlib,runpy,sys
e=runpy.run_path(sys.argv[1]);a=runpy.run_path(sys.argv[2]);r=json.load(sys.stdin);owner=os.getuid()
store=pathlib.Path(r['store']);run=r['run']
e['reserve'](store,run,owner,reference_pin='a'*64,runtime_pin='b'*64)
if r.get('roles'):
    e['retain_prefix'](store,run,pathlib.Path(r['roles']),{'capture':owner,'holder':owner},r['handoff'],a['copy_closed_group'],owner=owner)
    if r.get('fault'):
        e['record_reason'](store,run,'fence_drain','FENCE_TIMEOUT' if r['fault']['scenario']=='fault-fence-stall' else 'ENDPOINT_UNAVAILABLE',owner)
    else:
        e['record_reason'](store,run,'capture_hold','PREFIX_PAIR_UNAVAILABLE' if r.get('negative',{}).get('scenario')=='wrong-genesis' else 'CAPTURE_INCOMPLETE',owner)
negative=r.get('negative')
if negative:
    o=runpy.run_path(str(pathlib.Path(sys.argv[1]).with_name('m09-cell-observation.py')))
    samples=r['samples']
    negative['cell_observation_candidate']=o['compose_negative'](*samples,run=run,reference_pin='a'*64,runtime_pin='b'*64,
        native_pin='c'*64,start_pin=negative['stage_sha256'],plan_pin=negative['plan_sha256'],scenario=negative['scenario'],audit=negative['audit'])
fault=r.get('fault')
if fault:
    o=runpy.run_path(str(pathlib.Path(sys.argv[1]).with_name('m09-cell-observation.py')))
    fault['cell_observation_candidate']=o['compose_fault'](*r['samples'],run=run,reference_pin='a'*64,runtime_pin='b'*64,
        native_pin='c'*64,start_pin=fault['stage_sha256'],plan_pin=fault['plan_sha256'],scenario=fault['scenario'],audit=fault['audit'])
p=e['publish_failure'](store,run,owner,negative=negative,fault=fault)
ref=e['terminal_ref'](store,run,p,owner)
meta=e['review_terminal'](store,run,ref['pin_sha256'],owner)
assert meta['outcome']=='FAILURE' and meta['scenario']==(negative or fault or {}).get('scenario','unknown')
print(json.dumps(p))
`;
test('negative prefix persists after wrong-genesis, no terminal or checkpoint; independent replay and tamper denial',async t=>{
  const root=mkdtempSync(join(tmpdir(),'aisn-r04b-'));chmodSync(root,0o700);t.after(()=>rmSync(root,{recursive:true,force:true}));
  const store=dir(root,'custody');for(const n of ['runs','pins','attempts','failure-pins'])dir(store,n);
  const roles=dir(root,'roles'),database=dir(roles,'capture-db'),held=dir(roles,'holder');
  const endpoint=await startM09FixtureEndpoint('wrong-genesis');t.after(()=>endpoint.close());
  const {config}=build(endpoint.port),a=bindAmsStaging({...config,run:true});
  const journal={directory:database,start:a.stage,registry:a.registry};
  const holder={directory:held,start:a.stage,public_key:a.witness_public_key};
  provisionStagingJournal(journal);initializeStagingHolder(holder);
  const prefix=await runDurableStagedRead({...journal,input:a.stage.input,port:a.stage.port,
    publishAnchor:(h,k)=>ackStagingHead(holder,h,k),deferTerminal:true});
  assert.notEqual(prefix.capture_state,'PREFIX_COMMITTED');await endpoint.fence();
  const handoff=prepareAmsRoleHandoff(config);
  const call=(run,extra={})=>{
    const p=spawnSync('python3',['-I','-S','-c',negativeCustody,python,adapter],{input:JSON.stringify({store,run,...extra}),encoding:'utf8',timeout:10000});
    assert.equal(p.status,0,p.stderr);return JSON.parse(p.stdout);
  };
  const id='2'.repeat(32),pin=call(id,{roles,handoff}),capsule=join(store,'attempts',id);
  assert.deepEqual(pin,JSON.parse(readFileSync(join(store,'failure-pins',id+'.json'))));
  assert.deepEqual(readdirSync(join(store,'pins')),[]);
  // A holder that missed the last ACK is a retained raw snapshot, not matched history.
  rmSync(join(held,'0002.anchor'));
  const divergentId='4'.repeat(32),divergentPin=call(divergentId,{roles,handoff});
  const divergent=reviewFailureCapsule({directory:join(store,'attempts',divergentId),expected_manifest_sha256:divergentPin.manifest_sha256});
  assert.equal(divergent.status,'FAILURE_REPLAY_MATCH');assert.equal(divergent.prefix_state,'UNVERIFIED');
  assert.equal(divergent.checkpoint_state,'UNKNOWN');assert.equal(divergent.prefix_head,null);
  rmSync(roles,{recursive:true});
  const args={directory:capsule,expected_manifest_sha256:pin.manifest_sha256};
  const out=reviewFailureCapsule(args);
  assert.equal(out.status,'FAILURE_REPLAY_MATCH');assert.equal(out.prefix_state,'PIN_HISTORY_MATCH');
  assert.equal(out.prefix_head.ordinal,2);assert.equal(out.checkpoint_state,'UNKNOWN');assert.equal(out.authority,'UNVERIFIED');
  assert.equal(out.failure_code,'CAPTURE_INCOMPLETE');assert.equal(out.checkpoint_id,undefined);
  const child=spawnSync(process.execPath,[replay,'--review-failure',capsule,pin.manifest_sha256],{encoding:'utf8',timeout:10000});
  assert.equal(child.status,0,child.stderr);assert.deepEqual(JSON.parse(child.stdout),out);
  assert.equal(reviewFailureCapsule({...args,expected_manifest_sha256:undefined}).code,'EXPECTED_PIN_REQUIRED');
  assert.equal(reviewFailureCapsule({...args,expected_manifest_sha256:'f'.repeat(64)}).code,'CAPSULE_CORRUPT');
  const db=join(capsule,'prefix','db','broker.sqlite'),b=readFileSync(db);
  renameSync(db,db+'.missing');assert.equal(reviewFailureCapsule(args).code,'CAPSULE_MISSING');renameSync(db+'.missing',db);
  const changed=Buffer.from(b);changed[0]^=1;writeFileSync(db,changed);
  assert.equal(reviewFailureCapsule(args).code,'CAPSULE_CORRUPT');writeFileSync(db,b);
  const id2='3'.repeat(32),pin2=call(id2),dir2=join(store,'attempts',id2);
  const absent=reviewFailureCapsule({directory:dir2,expected_manifest_sha256:pin2.manifest_sha256});
  assert.equal(absent.status,'FAILURE_REPLAY_MATCH');assert.equal(absent.prefix_state,'UNAVAILABLE');assert.equal(absent.failure_code,'OUTER_FAILURE');
  const manifest=join(capsule,'failure.json'),m=JSON.parse(readFileSync(manifest));
  m.created_at_ms=1;m.expires_at_ms=86400001;
  const raw=Buffer.from(JSON.stringify(m));writeFileSync(manifest,raw);
  assert.equal(reviewFailureCapsule({...args,expected_manifest_sha256:digest(raw)}).code,'CAPSULE_STALE');
});

const ordered=x=>Array.isArray(x)?x.map(ordered):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,ordered(x[k])])):x;
const cDigest=x=>digest(jsonBytes(ordered(x)));
for(const scenario of ['wrong-genesis','wrong-owner','duplicate-json','fault-endpoint-kill','fault-fence-stall','fault-fence-overflow']){
  const fault=scenario.startsWith('fault-');
  test('same-cell '+(fault?'fault':'negative')+' custody survives source deletion: '+scenario,async t=>{
    const root=mkdtempSync(join(tmpdir(),'aisn-r07c-'));chmodSync(root,0o700);t.after(()=>rmSync(root,{recursive:true,force:true}));
    const store=dir(root,'custody');for(const n of ['runs','pins','attempts','failure-pins'])dir(store,n);
    const roles=dir(root,'roles'),database=dir(roles,'capture-db'),held=dir(roles,'holder');
    const endpoint=await startM09FixtureEndpoint(fault?'normal':scenario);t.after(()=>endpoint.close());
    const {config}=build(endpoint.port),a=bindAmsStaging({...config,run:true});
    const journal={directory:database,start:a.stage,registry:a.registry},holder={directory:held,start:a.stage,public_key:a.witness_public_key};
    provisionStagingJournal(journal);initializeStagingHolder(holder);
    const prefix=await runDurableStagedRead({...journal,input:a.stage.input,port:a.stage.port,publishAnchor:(h,k)=>ackStagingHead(holder,h,k),deferTerminal:true});
    let observed,audit;
    if(fault){
      assert.equal(prefix.capture_state,'PREFIX_COMMITTED');await endpoint.close();
      const condition={'fault-endpoint-kill':'FORCED_KILL','fault-fence-stall':'DEADLINE','fault-fence-overflow':'STDOUT_LIMIT'}[scenario];
      audit={...auditM09FaultPrefix({scenario,journal,holder,head:prefix.head,prefix_result_sha256:digest(jsonBytes(prefix.value))}),
        fault:{condition,exit_signal:9,stdout_bytes:condition==='STDOUT_LIMIT'?16384:30,stderr_bytes:0,attempted_stdout_bytes:condition==='STDOUT_LIMIT'?16385:null}};
      // Synthetic process readback here; real process termination tested by Python driver suite.
    }else{
      assert.notEqual(prefix.capture_state,'PREFIX_COMMITTED');
      observed={event:'DONE',...await endpoint.fence()};audit=auditM09Negative({scenario,journal,holder,observed});
    }
    const handoff=prepareAmsRoleHandoff(config),role_uids={capture:61001,holder:61002,signer:61003,reader:61004};
    const plan=prepareProtectedAmsRuntime({handoff,role_uids}),ns=['mnt','pid','net','ipc'];
    const namespace=n=>Object.fromEntries(ns.map(k=>[k,k+':['+n+']']));
    const sample={leaf:{device:1,inode:2},cell:{device:1,inode:3},namespaces:namespace(11),
      mounts:Object.fromEntries(['/','/usr','/runtime','/work','/proc'].map((k,i)=>[k,{id:i+20,parent:1,device:'0:20',
        type:k==='/proc'?'proc':['/','/work'].includes(k)?'tmpfs':'ext4',
        flags:[k==='/work'?'rw':'ro','nosuid','nodev',...(['/','/work','/proc'].includes(k)?['noexec']:[])].sort(),backing_sha256:'d'.repeat(64)}])),
      limits:{'cpu.max':'100000 100000','memory.max':'805306368','memory.swap.max':'0','memory.oom.group':'1','pids.max':'64'},
      work_capacity:{bytes:192*1024*1024,inodes:4096},route_sha256:'e'.repeat(64),population:{populated:0,pids_current:0},
      counters:{'cpu.stat':{usage_usec:1,user_usec:0,system_usec:1,nr_periods:0,nr_throttled:0,throttled_usec:0},
        'memory.events':{low:0,high:0,max:0,oom:0,oom_kill:0},'pids.events':{max:0}},memory_current:0,io_stat:{sha256:digest(Buffer.alloc(0)),bytes:0}};
    const after=structuredClone(sample);after.counters['cpu.stat'].usage_usec=9;
    const run='5'.repeat(32),dossier={format:fault?'AISN-M09-FAULT-CUSTODY-v1':'AISN-M09-NEGATIVE-CUSTODY-v1',scenario,audit,
      ...(fault?{}:{observed_b64:Buffer.from(JSON.stringify(observed)+'\n').toString('base64')}),role_uids,plan_sha256:plan.plan_sha256,
      stage_sha256:plan.plan.stage_sha256,host_namespaces:namespace(10),cleanup:'COMPLETE',host_readback:'UNCHANGED'};
    const p=spawnSync('python3',['-I','-S','-c',negativeCustody,python,adapter],{input:JSON.stringify({store,run,roles,handoff,[fault?'fault':'negative']:dossier,samples:[sample,after]}),encoding:'utf8',timeout:10000});
    assert.equal(p.status,0,p.stderr);const pin=JSON.parse(p.stdout),capsule=join(store,'attempts',run);
    assert.deepEqual(readdirSync(join(store,'pins')),[]);assert.deepEqual(readdirSync(join(store,'runs',run)),[]);
    rmSync(roles,{recursive:true});
    const args={directory:capsule,expected_manifest_sha256:pin.manifest_sha256},out=reviewFailureCapsule(args);
    assert.equal(out.status,'FAILURE_REPLAY_MATCH',JSON.stringify(out));assert.equal(out[fault?'fault_state':'negative_state'],'CUSTODY_MATCH');
    assert.equal(out.scenario,scenario);if(fault){assert.equal(out.endpoint_capture,'UNAVAILABLE');assert.equal(out.fault_condition,audit.fault.condition);}else assert.equal(out.semantic_outcome,audit.semantic_outcome);assert.equal(out.authority,'UNVERIFIED');
    assert.equal(out.checkpoint_state,'UNKNOWN');assert.equal(out.checkpoint_id,undefined);
    const body=join(capsule,fault?'fault.json':'negative.json'),manifest=join(capsule,'failure.json'),raw=readFileSync(body),mRaw=readFileSync(manifest);
    const mutate=(f)=>{
      const d=JSON.parse(raw),m=JSON.parse(mRaw);f(d);
      const n=jsonBytes(d);writeFileSync(body,n);m[fault?'fault_sha256':'negative_sha256']=digest(n);
      const mr=jsonBytes(m);writeFileSync(manifest,mr);
      assert.equal(reviewFailureCapsule(args).status,'DENIED');
      assert.equal(reviewFailureCapsule({...args,expected_manifest_sha256:digest(mr)}).status,'DENIED');
      writeFileSync(body,raw);writeFileSync(manifest,mRaw);
    };
    if(fault){
      mutate(d=>{d.audit.fault.exit_signal=15;});
      mutate(d=>{d.audit.fault.condition='WRONG';});
      mutate(d=>{d.audit.prefix_result_sha256='0'.repeat(64);});
      mutate(d=>{d.audit.endpoint_capture='EXACT_BYTE_MATCH';});
    }else{
      mutate(d=>{d.audit.semantic_code='WRONG';});
      mutate(d=>{d.observed_b64=Buffer.from('{}\n').toString('base64');});
    }
    mutate(d=>{d.plan_sha256='0'.repeat(64);});
    mutate(d=>{d.cleanup='FAILED';});
    mutate(d=>{const r=d.cell_observation_candidate;r.observation.counter_delta['cpu.stat'].usage_usec=99;r.observation_sha256=cDigest(r.observation);});
    mutate(d=>{const r=d.cell_observation_candidate;r.observation.after.namespaces.net=d.host_namespaces.net;r.observation_sha256=cDigest(r.observation);});
    assert.equal(reviewFailureCapsule(args)[fault?'fault_state':'negative_state'],'CUSTODY_MATCH');
  });
}
