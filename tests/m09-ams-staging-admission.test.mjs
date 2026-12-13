import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync,spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { mkdtempSync,mkdirSync,chmodSync,rmSync,writeFileSync,readFileSync,readdirSync,copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,dirname } from 'node:path';
import { GENESIS } from '#aisn/sdk';
import { digest,jsonBytes } from '../packages/broker/journal/primitives.mjs';
import { bindAmsStaging,prepareAmsRoleHandoff,verifyAmsRoleHandoff,runAmsStagedRead,signAmsStagingCheckpoint,publishAmsStagingCheckpoint,resolveAmsStagingCheckpoint } from '../packages/live-read/ams-staging-admission.mjs';
import { createStagingStart,provisionStagingJournal,runDurableStagedRead } from '../packages/live-read/durable-stage.mjs';
import { initializeStagingHolder } from '../packages/live-read/staging-holder.mjs';
import { createStagingHolderPublisher,signStagingIndependently,publishStagingIndependently } from '../packages/live-read/staging-roles.mjs';
import { prepareProtectedAmsRuntime,admitProtectedAmsRuntime } from '../packages/live-read/protected-runtime-plan.mjs';
import { build,key,pin,id } from './ams/m09-lab-fixture.mjs';
const deny=r=>{assert.equal(r.status,'DENIED',JSON.stringify(r));assert.equal(r.authority,'UNVERIFIED');assert.equal(r.verdict,'UNKNOWN');assert.equal(r.live_execution,'NOT_RUN');assert.equal(Object.hasOwn(r,'stage'),false);};
test('real signed START exact byte references map to deterministic stage identity',()=>{
  const {config}=build(),r=bindAmsStaging({...config,run:true});assert.equal(r.status,'STAGING_BINDING_MATCH',JSON.stringify(r));assert.equal(r.authority,'UNVERIFIED');
  assert.equal(r.stage.ams_binding.start_sha256,config.trusted.startRef.content_digest);assert.equal(r.stage.ams_binding.contract_sha256,config.trusted.contractRef.content_digest);
  assert.equal(r.stage.ams_binding.witness_key_sha256,digest(Buffer.from(config.reviewed.witness_public_key,'base64')));assert.equal(r.stage.run_id,config.assertion.binding.run_id);
  assert.deepEqual(bindAmsStaging(config),r);assert.equal(r.stage.expires_at_ms-r.stage.issued_at_ms,10000);
});
test('wrong signed or resolved bytes or registrar key denied',()=>{const x=build();x.store.set(id(x.config.trusted.startRef),Buffer.from('{}'));deny(bindAmsStaging(x.config));const y=build();y.config.trusted.registrarKey=pin(key());deny(bindAmsStaging(y.config));});
test('missing or repointed exact reference denied',()=>{const x=build();x.store.delete(id(x.config.trusted.contractRef));deny(bindAmsStaging(x.config));const y=build();y.config.trusted.startRef.opaque_id='other';deny(bindAmsStaging(y.config));});
test('caller input and started binding substitution denied',()=>{const x=build();deny(bindAmsStaging({...x.config,assertion:{...x.config.assertion,input:{...x.config.assertion.input,address:'11111111111111111111111111111113'}}}));deny(bindAmsStaging({...x.config,assertion:{...x.config.assertion,binding:{...x.config.assertion.binding,nonce:'bb'.repeat(16)}}}));});
test('host destination port substitution denied even with valid START',()=>{const {config}=build();deny(bindAmsStaging({...config,port:config.port+1}));});
test('wrong module, verifier, and authority pins denied',()=>{const {config}=build();for(const reviewed of [{...config.reviewed,module_digest:'0'.repeat(64)},{...config.reviewed,verifier:{...config.reviewed.verifier,verifier_digest:'0'.repeat(64)}},{...config.reviewed,registrar:{...config.reviewed.registrar,key_id:'other'}}])deny(bindAmsStaging({...config,reviewed}));});
test('registrar and checkpoint witness same key denied',()=>{const {config}=build();deny(bindAmsStaging({...config,reviewed:{...config.reviewed,witness_public_key:config.trusted.registrarKey}}));});
test('expired signed START cannot admit new work, historical mapping remains reproducible',()=>{const {config}=build(23456,{expired:true});deny(bindAmsStaging({...config,run:true}));assert.equal(bindAmsStaging(config).status,'STAGING_BINDING_MATCH');});
for(const [name,mutate] of [
 ['retry',c=>{c.budget.operations[0].max_attempts_per_call=2;c.budget.operations[0].max_retries_per_call=1;c.budget.operations[0].retry_on=['RPC_TIMEOUT'];}],
 ['total budget',c=>{c.budget.hard_max_dispatch_attempts=4;}],['RPC budget',c=>{c.budget.hard_max_rpc_dispatch_attempts=3;}],
 ['payload budget',c=>{c.budget.max_payload_bytes=4096;}],['wrong source',c=>{c.safety.sources=['other'];c.safety.operations.forEach(o=>o.source_id='other');c.coverage.scopes[0].source_id='other';}],
 ['unknown destination',c=>{c.safety.destinations.push('other');c.safety.operations[0].destination_id='other';}],
 ['partial coverage',c=>{c.coverage.mode='REQUIRED_EFFECTS';}],['delivery requirement',c=>{c.result_policy.claim_required=true;c.result_policy.agent_delivery_required=true;}],
 ['legacy module',(c,m)=>{c.module.module_version='0.1.0';m.module.module_version='0.1.0';}],
 ['long elapsed',c=>{c.budget.max_elapsed_ms=11000;}],
])test(`validly signed but unsupported ${name} is denied`,()=>{const {config}=build(23456,{mutate});deny(bindAmsStaging(config));});
async function setup(t){
  const root=mkdtempSync(join(tmpdir(),'aisn-m094a-'));chmodSync(root,0o700);const dirs=['journal','holder','artifact','key'].map(n=>{const p=join(root,n);mkdirSync(p,{mode:0o700});return p;});
  let calls=0;const server=createServer((req,res)=>{req.resume();req.once('end',()=>{const result=++calls===1?GENESIS:{context:{slot:123},value:{owner:'11111111111111111111111111111111',executable:false,lamports:42,space:0,rentEpoch:0,data:['','base64']}};res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id:calls,result}));});});
  t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));rmSync(root,{recursive:true,force:true});});await new Promise((ok,no)=>{server.once('error',no);server.listen(0,'127.0.0.1',ok);});
  const {config,witness}=build(server.address().port),a=bindAmsStaging({...config,run:true});assert.equal(a.status,'STAGING_BINDING_MATCH',JSON.stringify(a));
  const journal={directory:dirs[0],registry:a.registry,start:a.stage},holder={directory:dirs[1],start:a.stage,public_key:a.witness_public_key};
  provisionStagingJournal(journal);initializeStagingHolder(holder);writeFileSync(join(dirs[3],'signer.pk8'),witness.privateKey.export({type:'pkcs8',format:'der'}),{mode:0o600});
  return {config:{...config,journal,holder,directory:dirs[2],keyDirectory:dirs[3]},calls:()=>calls};
}
test('AMS bound execution, separate signed checkpoint, publish and readback use original START',async t=>{
  const x=await setup(t);const r=await runAmsStagedRead(x.config);assert.equal(r.status,'UNVERIFIED_RESULT',JSON.stringify(r));assert.equal(x.calls(),2);assert.equal(r.authority,'UNVERIFIED');
  const s=signAmsStagingCheckpoint(x.config);assert.equal(s.integrity,'SEALED',JSON.stringify(s));const p=publishAmsStagingCheckpoint({...x.config,id:s.id});assert.equal(p.checkpoint_state,'CURRENT',JSON.stringify(p));
  const out=resolveAmsStagingCheckpoint({...x.config,expectedId:s.id});assert.equal(out.checkpoint_state,'CURRENT');assert.equal(out.result_sha256,digest(jsonBytes(r.value)));assert.equal(out.authority,'UNVERIFIED');
  assert.equal((await runAmsStagedRead(x.config)).code,'DUPLICATE_ID');assert.equal(x.calls(),2);
});
test('holder key or stage substitution denied before dispatch',async t=>{const x=await setup(t);for(const cfg of [{...x.config,holder:{...x.config.holder,public_key:pin(key())}},{...x.config,journal:{...x.config.journal,start:{...x.config.journal.start,ams_binding:{...x.config.journal.start.ams_binding,start_sha256:'0'.repeat(64)}}}}])deny(await runAmsStagedRead(cfg));assert.equal(x.calls(),0);});
test('alternate signed START with same AMS run identity cannot consume it twice',async t=>{const x=await setup(t);const r=await runAmsStagedRead(x.config);assert.equal(r.status,'UNVERIFIED_RESULT');const original=x.config.journal.start;const alternative=createStagingStart({...original,ams_binding:{...original.ams_binding,start_sha256:'0'.repeat(64)}});const replay=await runDurableStagedRead({...x.config.journal,start:alternative,input:original.input,port:original.port,publishAnchor:createStagingHolderPublisher(x.config.holder)});assert.equal(replay.code,'DUPLICATE_ID');assert.equal(x.calls(),2);});
test('unbound historical checkpoint cannot pass AMS resolver and altered refs cannot sign',async t=>{const x=await setup(t);const stage=x.config.journal.start;const unbound=createStagingStart({...stage,ams_binding:undefined});deny(resolveAmsStagingCheckpoint({...x.config,journal:{...x.config.journal,start:unbound},expectedId:'a'.repeat(64)}));deny(signAmsStagingCheckpoint({...x.config,trusted:{...x.config.trusted,registrarKey:pin(key())}}));assert.equal(x.calls(),0);});
test('handoff collects exact original record bytes once and independently reconstructs START',()=>{
  const {config}=build();let reads=0;
  const h=prepareAmsRoleHandoff({...config,resolve:r=>{reads++;return config.resolve(r);}});
  assert.equal(reads,4);assert.deepEqual(verifyAmsRoleHandoff(h),bindAmsStaging(config));
  assert.equal(reads,4);assert.equal(h.records.length,4);
  assert.equal(JSON.stringify(h).includes('privateKey'),false);
});
test('handoff rejects swapped, modified, missing and noncanonical record bytes',()=>{
  const {config}=build(),original=prepareAmsRoleHandoff(config);
  for(const mutate of [h=>h.records.reverse(),h=>h.records[0]=Buffer.from('{}').toString('base64'),
    h=>h.records.pop(),h=>h.records[0]+='\n',h=>h.records[0]='A'.repeat(65536),
    h=>h.trusted.registrarKey=pin(key()),h=>h.port++,h=>h.assertion.binding.nonce='cd'.repeat(16)]){
    const h=structuredClone(original);mutate(h);deny(verifyAmsRoleHandoff(h));
  }
});
test('protected plan commits the admitted START, exact route and unique unprivileged role identities',()=>{
  const {config}=build(),handoff=prepareAmsRoleHandoff(config),role_uids={capture:61001,holder:61002,signer:61003,reader:61004};
  const r=prepareProtectedAmsRuntime({handoff,role_uids});
  assert.equal(r.status,'PLAN_ONLY');assert.equal(r.runtime_admission,'DENIED');assert.equal(r.coverage,'UNPROVEN');
  assert.equal(r.plan.stage_sha256,digest(jsonBytes(bindAmsStaging(config).stage)));
  assert.equal(r.plan_sha256,digest(jsonBytes(r.plan)));assert.deepEqual(r.plan.route,{host:'127.0.0.1',port:config.port,path:'/rpc',method:'POST'});
  assert.equal(r.plan.roles.filter(r=>r.credential==='WITNESS_PRIVATE_ONLY').length,1);
  assert.equal(r.plan.roles.filter(r=>r.network==='LOOPBACK_RPC_ONLY').length,1);
  assert.ok(r.plan.required_gates.every(g=>g.status==='NOT_RUN'));assert.equal(r.protected_qualification,'NOT_RUN');
  assert.notEqual(prepareProtectedAmsRuntime({handoff,role_uids:{...role_uids,reader:61005}}).plan_sha256,r.plan_sha256);
});
test('protected launch denied for duplicate/root/invalid UIDs, or spoofed qualification',()=>{
  const {config}=build(),handoff=prepareAmsRoleHandoff(config),role_uids={capture:61001,holder:61002,signer:61003,reader:61004};
  for(const v of [0,61001,-1,'61004',4294967295,1.5]){
    const r=prepareProtectedAmsRuntime({handoff,role_uids:{...role_uids,reader:v}});assert.equal(r.status,'DENIED');assert.equal(r.plan,undefined);
  }
  assert.equal(prepareProtectedAmsRuntime({handoff,role_uids:{...role_uids,other:61005}}).status,'DENIED');
  assert.equal(admitProtectedAmsRuntime({handoff,role_uids,qualification:'PASS',authority:'VERIFIED',coverage:'FULL_SAFETY'}).runtime_admission,'DENIED');
});
test('bound holder refuses raw ACK before any RPC',async t=>{
  const x=await setup(t),{journal,holder}=x.config;
  const r=await runDurableStagedRead({...journal,input:journal.start.input,port:journal.start.port,publishAnchor:createStagingHolderPublisher(holder)});
  assert.equal(r.code,'CAPTURE_INCOMPLETE');assert.equal(x.calls(),0);
  assert.deepEqual(readdirSync(holder.directory),['manifest.json']);
});
test('bound subprocess signer and holder reject missing, tampered and cross-role handoff',async t=>{
  const x=await setup(t),cfg=x.config;
  assert.equal((await runAmsStagedRead(cfg)).status,'UNVERIFIED_RESULT');
  const h=prepareAmsRoleHandoff(cfg),bad=structuredClone(h);bad.records[0]=Buffer.from('{}').toString('base64');
  const args={journal:cfg.journal,holder:cfg.holder,directory:cfg.directory,keyDirectory:cfg.keyDirectory};
  for(const handoff of [undefined,bad,prepareAmsRoleHandoff(build(cfg.port).config)]){
    const s=signStagingIndependently({...args,handoff});assert.equal(s.code,'ROLE_UNAVAILABLE');assert.deepEqual(readdirSync(cfg.directory),[]);
  }
  const child=spawnSync(process.execPath,[fileURLToPath(new URL('../packages/live-read/staging-role-entry.mjs',import.meta.url)),'sign'],
    {input:JSON.stringify({...args,handoff:{role:'publish',reference:h}}),encoding:'utf8',timeout:6000});
  assert.equal(child.status,2);assert.equal(child.stdout,'');assert.deepEqual(readdirSync(cfg.directory),[]);
  const s=signAmsStagingCheckpoint(cfg);assert.equal(s.integrity,'SEALED');
  for(const handoff of [undefined,bad]){
    const p=publishStagingIndependently({...args,id:s.id,handoff});assert.equal(p.code,'ROLE_UNAVAILABLE');
    assert.ok(!readdirSync(cfg.holder.directory).includes('latest.json'));
  }
  assert.equal(publishAmsStagingCheckpoint({...cfg,id:s.id}).checkpoint_state,'CURRENT');
});
const protectedEntry=fileURLToPath(new URL('../packages/live-read/protected-role.mjs',import.meta.url));
function labRequest(cfg,root,phase,id){
  const role={capture:'capture',hold:'holder',capture_prefix:'capture',hold_prefix:'holder',finalize:'capture',hold_finalize:'holder',sign:'signer',publish:'holder',read:'reader'}[phase];
  const uid=process.getuid(),role_uids={capture:61001,holder:61002,signer:61003,reader:61004};
  // Individual unprivileged role test: the other identities are reservations
  // only. Never claim these tests ran under a single cross-UID plan.
  role_uids[role]=uid;
  const handoff=prepareAmsRoleHandoff(cfg),p=prepareProtectedAmsRuntime({handoff,role_uids});
  assert.equal(p.status,'PLAN_ONLY');
  return {format:'AISN-M09-LAB-ROLE-v1',phase,root,role_uids,plan_sha256:p.plan_sha256,handoff,...(id?{id}:{})};
}
const labRun=req=>spawnSync(process.execPath,[protectedEntry],{input:JSON.stringify(req),encoding:'utf8',timeout:6000});
function labResult(r,req){
  assert.equal(r.status,0,r.stderr);const out=JSON.parse(r.stdout);
  assert.equal(out.status,'LAB_ROLE_COMPLETE');assert.equal(out.authority,'UNVERIFIED');assert.equal(out.protected_qualification,'NOT_RUN');
  assert.equal(out.plan_sha256,req.plan_sha256);assert.equal(out.uid,process.getuid());return out;
}
function labDir(root,n){const p=join(root,n);mkdirSync(p,{mode:0o700});return p;}
function labCopy(src,dst){for(const name of readdirSync(src)){copyFileSync(join(src,name),join(dst,name));chmodSync(join(dst,name),0o600);}}
test('fixed signer, holder and reader role entry independently rebinds plan and resolves private copies',async t=>{
  const x=await setup(t),cfg=x.config,root=dirname(cfg.journal.directory);
  assert.equal((await runAmsStagedRead(cfg)).status,'UNVERIFIED_RESULT');
  for(const [src,dest] of [[cfg.journal.directory,'sign-db'],[cfg.holder.directory,'sign-hold'],[cfg.keyDirectory,'keys']])labCopy(src,labDir(root,dest));
  const outDir=labDir(root,'sign-out'),req=labRequest(cfg,root,'sign');
  for(const altered of [{...req,plan_sha256:'0'.repeat(64)},{...req,role_uids:{...req.role_uids,signer:61005}},{...req,extra:true}]){
    const r=labRun(altered);assert.equal(r.status,2);assert.equal(r.stdout,'');assert.deepEqual(readdirSync(outDir),[]);
  }
  const signed=labResult(labRun(req),req);assert.equal(signed.integrity,'SEALED');assert.ok(!readdirSync(cfg.holder.directory).includes('latest.json'));
  labCopy(cfg.journal.directory,labDir(root,'hold-db'));labCopy(outDir,labDir(root,'hold-artifact'));
  const pubReq=labRequest(cfg,root,'publish',signed.id),pub=labResult(labRun(pubReq),pubReq);assert.equal(pub.checkpoint_state,'CURRENT');
  labCopy(cfg.journal.directory,labDir(root,'read-db'));labCopy(cfg.holder.directory,labDir(root,'read-hold'));labCopy(join(root,'hold-artifact'),labDir(root,'read-artifact'));
  const readReq=labRequest(cfg,root,'read',signed.id),read=labResult(labRun(readReq),readReq);
  assert.equal(read.checkpoint_state,'CURRENT');assert.equal(read.result_sha256,signed.result_sha256);
  assert.equal(labRun({...readReq,id:'a'.repeat(64)}).status,2);
});
test('role identity is checked against actual UID, even with consistently recomputed plan pin',async t=>{
  const {config:cfg}=await setup(t),req=labRequest(cfg,dirname(cfg.journal.directory),'sign');
  req.role_uids.signer=61005;req.plan_sha256=prepareProtectedAmsRuntime(req).plan_sha256;
  const r=labRun(req);assert.equal(r.status,2);assert.equal(r.stdout,'');
});
// Unprivileged test peer uses real anonymous pipes, never a protected launcher.
const pipePeer=String.raw`
import json,os,subprocess,sys,select
cfg=json.loads(sys.stdin.read())
req=cfg['request']; mode=req['phase']; ar,aw=os.pipe(); rr,rw=os.pipe()
writer=mode in ('capture','capture_prefix','finalize')
ins,outs=(ar,rw) if writer else (rr,aw)
req['pipe']={'inputFd':ins,'outputFd':outs}
p=subprocess.Popen([sys.argv[1],sys.argv[2]],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,pass_fds=(ins,outs))
os.close(ins);os.close(outs)
try:
 p.stdin.write(json.dumps(req,separators=(',',':'),ensure_ascii=False).encode());p.stdin.close()
 count=0;rows=[]
 if writer:
  with os.fdopen(rr,'rb') as inp,os.fdopen(aw,'wb') as out:
   while True:
    if not select.select([inp],[],[],8)[0]:raise RuntimeError('pipe timeout')
    line=inp.readline(8192)
    if not line:break
    rows.append(json.loads(line));count+=1
    out.write(b'NACK\n' if cfg.get('nack') else b'ACK\n');out.flush()
 else:
  with os.fdopen(rw,'wb') as out,os.fdopen(ar,'rb') as inp:
   for row in cfg['rows']:
    out.write(json.dumps(row,separators=(',',':')).encode()+b'\n');out.flush()
    if not select.select([inp],[],[],8)[0] or inp.readline(16)!=b'ACK\n':raise RuntimeError('missing ACK')
    count+=1
 p.wait(timeout=8)
 print(json.dumps({'status':p.returncode,'stdout':p.stdout.read().decode(),'count':count,'rows':rows}))
finally:
 if p.poll() is None:p.kill();p.wait(timeout=5)
`;
function runPipePeer(request,extras={}){
  return new Promise((ok,no)=>{
    const p=spawn('python3',['-I','-S','-c',pipePeer,process.execPath,protectedEntry],{stdio:['pipe','pipe','pipe']});
    let stdout='',stderr='';const timer=setTimeout(()=>p.kill(),18000);
    p.stdout.on('data',b=>stdout+=b);p.stderr.on('data',b=>stderr+=b);
    p.on('error',e=>{clearTimeout(timer);no(e);});p.on('close',code=>{clearTimeout(timer);if(code===0){try{ok(JSON.parse(stdout));}catch(e){no(e);}}else no(Error(stderr));});
    p.stdin.end(JSON.stringify({request,...extras}));
  });
}
test('capture role uses anonymous ACK pipe, receives exactly two loopback RPC replies',async t=>{
  const x=await setup(t),cfg=x.config,root=dirname(cfg.journal.directory);labDir(root,'capture-db');
  const req=labRequest(cfg,root,'capture'),r=await runPipePeer(req);
  const out=labResult(r,req);assert.equal(out.capture_state,'STAGING_COMMITTED');assert.equal(r.count,6);assert.equal(x.calls(),2);
});
test('denied ACK in capture role stops before RPC',async t=>{
  const x=await setup(t),cfg=x.config,root=dirname(cfg.journal.directory);labDir(root,'capture-db');
  const r=await runPipePeer(labRequest(cfg,root,'capture'),{nack:true});assert.equal(r.status,2);assert.equal(r.count,1);assert.equal(x.calls(),0);
});
test('holder role validates exactly six original anchor records over inherited pipe',async t=>{
  const x=await setup(t),cfg=x.config;assert.equal((await runAmsStagedRead(cfg)).status,'UNVERIFIED_RESULT');
  const rows=readdirSync(cfg.holder.directory).filter(n=>n.endsWith('.anchor')).sort().map(n=>JSON.parse(readFileSync(join(cfg.holder.directory,n))));
  const root=labDir(dirname(cfg.journal.directory),'holder-role');labDir(root,'holder');
  const req=labRequest(cfg,root,'hold'),r=await runPipePeer(req,{rows});
  const out=labResult(r,req);assert.equal(out.count,6);assert.deepEqual(out.head,rows.at(-1).head);
});

test('split protected roles leave no terminal until independent fence, then ACK exactly once',async t=>{
  const {auditM09Fence,auditM09Finalized}=await import('../scripts/t33/m09-qualification-harness.mjs');
  const {readStagedArtifact}=await import('../packages/live-read/durable-stage.mjs');
  const {readStagingHolder}=await import('../packages/live-read/staging-holder.mjs');
  const x=await setup(t),cfg=x.config,root=dirname(cfg.journal.directory);
  const cdir=labDir(root,'capture-db'),hdir=labDir(root,'split-holder'),holderDir=labDir(hdir,'holder');
  const cap=labRequest(cfg,root,'capture_prefix'),cr=await runPipePeer(cap),prefix=labResult(cr,cap);
  assert.equal(cr.count,5);assert.equal(prefix.head.ordinal,4);assert.equal(prefix.capture_state,'PREFIX_COMMITTED');
  const h=labRequest(cfg,hdir,'hold_prefix'),hr=await runPipePeer(h,{rows:cr.rows});
  assert.equal(labResult(hr,h).count,5);
  const earlyRoot=labDir(root,'early-holder'),earlyDir=labDir(earlyRoot,'holder');
  const early=labRequest(cfg,earlyRoot,'hold_prefix');
  await assert.rejects(runPipePeer(early,{rows:[...cr.rows,{kind:'TERMINAL',head:{...prefix.head,ordinal:5,root:'1'.repeat(64)}}]}));
  assert.equal(readdirSync(earlyDir).includes('0005.anchor'),false);

  const journal={...cfg.journal,directory:cdir},holder={...cfg.holder,directory:holderDir};
  const state=readStagingHolder(holder),snapshot=readStagedArtifact({...journal,expected:prefix.head,expectedHistory:state.history});
  assert.equal(snapshot.terminal,null);
  // Synthetic independently supplied observations for role protocol testing;
  // the real closed endpoint comparison is exercised by the offline harness.
  const observed={event:'DONE',attempts:2,accepted:2,denied:0,pending_at_fence:false,
    exchanges:[0,1].map(i=>({id:i+1,request_sha256:digest(snapshot.artifacts[i*2].bytes),response_sha256:digest(snapshot.artifacts[i*2+1].bytes)}))};
  const receipt=auditM09Fence({journal,holder,head:prefix.head,result_sha256:prefix.result_sha256,observed});
  const fence={head:prefix.head,result_sha256:prefix.result_sha256,fence_sha256:receipt.fence_sha256};
  const req={...labRequest(cfg,root,'finalize'),fence};
  const bad=await runPipePeer({...req,fence:{...fence,result_sha256:'0'.repeat(64)}});
  assert.equal(bad.status,2);assert.equal(bad.count,0);
  assert.equal(readStagedArtifact({...journal,expected:prefix.head}).terminal,null);
  const fr=await runPipePeer(req),final=labResult(fr,req);
  assert.equal(fr.count,1);assert.equal(final.head.ordinal,5);
  const fh={...labRequest(cfg,hdir,'hold_finalize'),fence};
  assert.equal(labResult(await runPipePeer(fh,{rows:fr.rows}),fh).count,1);
  auditM09Finalized({journal,holder,head:final.head,fence,observed});
  assert.throws(()=>auditM09Finalized({journal,holder,head:final.head,fence:{...fence,fence_sha256:'0'.repeat(64)},observed}));
  assert.equal((await runPipePeer(req)).status,2);
  assert.equal(x.calls(),2);
});

test('split finalizer lost terminal ACK cannot be retried or signed',async t=>{
  const {auditM09Fence}=await import('../scripts/t33/m09-qualification-harness.mjs');
  const {readStagedArtifact}=await import('../packages/live-read/durable-stage.mjs');
  const {readStagingHolder}=await import('../packages/live-read/staging-holder.mjs');
  const x=await setup(t),cfg=x.config,root=dirname(cfg.journal.directory);
  const cdir=labDir(root,'capture-db'),hdir=labDir(root,'lost-holder'),holderDir=labDir(hdir,'holder');
  const cap=labRequest(cfg,root,'capture_prefix'),cr=await runPipePeer(cap),prefix=labResult(cr,cap);
  const h=labRequest(cfg,hdir,'hold_prefix');labResult(await runPipePeer(h,{rows:cr.rows}),h);
  const journal={...cfg.journal,directory:cdir},holder={...cfg.holder,directory:holderDir};
  const snapshot=readStagedArtifact({...journal,expected:prefix.head,expectedHistory:readStagingHolder(holder).history});
  const observed={event:'DONE',attempts:2,accepted:2,denied:0,pending_at_fence:false,
    exchanges:[0,1].map(i=>({id:i+1,request_sha256:digest(snapshot.artifacts[i*2].bytes),response_sha256:digest(snapshot.artifacts[i*2+1].bytes)}))};
  const receipt=auditM09Fence({journal,holder,head:prefix.head,result_sha256:prefix.result_sha256,observed});
  const req={...labRequest(cfg,root,'finalize'),fence:{head:prefix.head,result_sha256:prefix.result_sha256,fence_sha256:receipt.fence_sha256}};
  const fr=await runPipePeer(req,{nack:true});
  assert.equal(fr.status,2);assert.equal(fr.count,1);
  assert.equal(readStagedArtifact({...journal,expected:fr.rows[0].head}).terminal.fence_sha256,receipt.fence_sha256);
  assert.equal(readStagingHolder(holder).history.length,5);
  assert.notEqual(signAmsStagingCheckpoint({...cfg,journal,holder}).integrity,'SEALED');
  assert.equal((await runPipePeer(req)).status,2);assert.equal(x.calls(),2);
});

test('qualification review independently re-resolves exact checkpoint, never grants admission',async t=>{
  const {prepareQualificationReview,decideLiveQualification}=await import('../packages/live-read/qualification-review.mjs');
  const x=await setup(t),cfg=x.config;
  assert.equal((await runAmsStagedRead(cfg)).status,'UNVERIFIED_RESULT');
  const s=signAmsStagingCheckpoint(cfg);assert.equal(s.integrity,'SEALED');
  assert.equal(publishAmsStagingCheckpoint({...cfg,id:s.id}).checkpoint_state,'CURRENT');
  const handoff=prepareAmsRoleHandoff(cfg),role_uids={capture:61001,holder:61002,signer:61003,reader:61004};
  const p=prepareProtectedAmsRuntime({handoff,role_uids});
  const args={handoff,role_uids,expected_plan_sha256:p.plan_sha256,expected_checkpoint_id:s.id,journal:cfg.journal,holder:cfg.holder,directory:cfg.directory};
  const r=prepareQualificationReview(args);
  assert.equal(r.status,'REVIEW_READY_UNQUALIFIED');assert.equal(r.runtime_admission,'DENIED');
  assert.equal(r.review_sha256,digest(jsonBytes(r.report)));assert.equal(r.report.checkpoint_id,s.id);
  assert.ok(r.report.required_gates.every(g=>g.status==='NOT_RUN'));
  for(const a of [{...args,expected_plan_sha256:'a'.repeat(64)},{...args,expected_checkpoint_id:'f'.repeat(64)},{...args,qualification:'PASS'}]){
    assert.equal(prepareQualificationReview(a).status,'DENIED');
  }
  assert.equal(decideLiveQualification({...r,protected_qualification:'PASS',authority:'VERIFIED'}).runtime_admission,'DENIED');
  writeFileSync(join(cfg.directory,s.id+'.checkpoint'),Buffer.from('{}'),{mode:0o600});
  assert.equal(prepareQualificationReview(args).status,'DENIED');
});

test('signed renamed required effect graph cannot be silently assessed under fixed M09 IDs',()=>{
  const {config}=build(23456,{mutate:body=>{
    const old='network_checked',replacement='renamed_network';
    for(const e of body.effects.effects){
      if(e.effect_id===old)e.effect_id=replacement;
      e.prerequisites=e.prerequisites.map(x=>x===old?replacement:x);
    }
    body.coverage.required_obligations=body.coverage.required_obligations.map(x=>x===old?replacement:x);
  }});
  deny(bindAmsStaging(config));
});
