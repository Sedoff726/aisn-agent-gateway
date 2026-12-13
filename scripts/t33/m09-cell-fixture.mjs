// Fixed synthetic fixture for the future privileged cell driver. No provider.
import { writeFileSync,chownSync,lstatSync } from 'node:fs';
import { build } from '../../tests/ams/m09-lab-fixture.mjs';
import { startM09FixtureEndpoint,startM09PairWire,compareM09FencedObservation,auditM09Fence,auditM09Finalized,auditM09Negative,auditM09FaultPrefix } from './m09-qualification-harness.mjs';
import { bindAmsStaging,prepareAmsRoleHandoff,verifyAmsRoleHandoff } from '../../packages/live-read/ams-staging-admission.mjs';
import { prepareProtectedAmsRuntime } from '../../packages/live-read/protected-runtime-plan.mjs';
import { assessInstanceEvidence } from '../../packages/live-read/instance-evidence.mjs';
import { reviewClosedM09 } from './m09-capsule-review.mjs';
import { internalJson,requireJournal as check } from '../../packages/broker/journal/primitives.mjs';
const emit=o=>process.stdout.write(JSON.stringify(o)+'\n');
async function input(){const chunks=[];let n=0;for await(const b of process.stdin){n+=b.length;check(n<=65536,'LIMIT');chunks.push(b);}return internalJson(Buffer.concat(chunks),65536);}
try{
  const paired=process.argv[2]==='--endpoint-pair';
  check(process.argv.length===(paired?4:3),'MODE');
  const modes=new Map([['--endpoint','normal'],['--endpoint-wrong-genesis','wrong-genesis'],
    ['--endpoint-wrong-owner','wrong-owner'],['--endpoint-duplicate-json','duplicate-json'],
    ['--endpoint-fault-stall','normal'],['--endpoint-fault-overflow','normal']]);
  if(paired||modes.has(process.argv[2])){
    const e=await startM09FixtureEndpoint(paired?'normal':modes.get(process.argv[2]));
    let wire;
    try{
      if(paired){wire=await startM09PairWire(process.argv[3]);wire.completion.then(emit);}
      emit({event:'READY',port:e.port});check(Object.keys(await input()).length===0,'ENDPOINT_CONTROL');
      const observed=await e.fence(),mode=process.argv[2];
      if(mode==='--endpoint-fault-overflow'){
        // Finite fixed payload, no dynamic sizing or arbitrary input.
        process.stdout.write(Buffer.alloc(32768,120));
      }
      if(mode==='--endpoint-fault-stall'||mode==='--endpoint-fault-overflow'){
        // Longer than the fixed 5s collector deadline, finite if unsupervised.
        await new Promise(resolve=>setTimeout(resolve,15000));
        process.exitCode=2;
      }else emit({event:'DONE',...observed});
    }
    finally{if(wire)await wire.close();await e.close();}
  }else if(process.argv[2]==='--issue'){
    // Trusted provisioning process only, not a workload role or real credential.
    const req=await input(),{port,role_uids}=req;check(process.getuid()===0&&Object.keys(req).sort().join(',')==='port,role_uids','ISSUER');
    const {config,witness}=build(port),a=bindAmsStaging({...config,run:true}),handoff=prepareAmsRoleHandoff(config);
    const p=prepareProtectedAmsRuntime({handoff,role_uids});
    check(a.status==='STAGING_BINDING_MATCH'&&p.status==='PLAN_ONLY','ISSUER');
    const d=lstatSync('/work/roles/keys');check(d.isDirectory()&&d.uid===role_uids.signer&&d.gid===role_uids.signer&&(d.mode&0o777)===0o700,'KEY_DIR');
    const key=witness.privateKey.export({type:'pkcs8',format:'der'}),path='/work/roles/keys/signer.pk8';
    try{writeFileSync(path,key,{mode:0o600,flag:'wx'});chownSync(path,role_uids.signer,role_uids.signer);}finally{key.fill(0);}
    emit({handoff,plan_sha256:p.plan_sha256,stage_sha256:p.plan.stage_sha256});
  }else if(process.argv[2]==='--negative-audit'){
    const {handoff,scenario,observed}=await input();
    check(process.getuid()===0,'AUDITOR');
    const a=verifyAmsRoleHandoff(handoff);check(a.status==='STAGING_BINDING_MATCH','AUDITOR');
    emit(auditM09Negative({scenario,observed,journal:{directory:'/work/audit-negative/db',start:a.stage,registry:a.registry},
      holder:{directory:'/work/audit-negative/holder',start:a.stage,public_key:a.witness_public_key}}));
  }else if(process.argv[2]==='--fault-prefix-audit'){
    const {handoff,scenario,head,prefix_result_sha256}=await input();
    check(process.getuid()===0,'AUDITOR');
    const a=verifyAmsRoleHandoff(handoff);check(a.status==='STAGING_BINDING_MATCH','AUDITOR');
    emit(auditM09FaultPrefix({scenario,head,prefix_result_sha256,journal:{directory:'/work/audit-fault/db',start:a.stage,registry:a.registry},
      holder:{directory:'/work/audit-fault/holder',start:a.stage,public_key:a.witness_public_key}}));
  }else if(process.argv[2]==='--fence'){
    const {handoff,head,result_sha256,observed}=await input();
    check(process.getuid()===0,'AUDITOR');
    const a=verifyAmsRoleHandoff(handoff);check(a.status==='STAGING_BINDING_MATCH','AUDITOR');
    const journal={directory:'/work/fence/db',start:a.stage,registry:a.registry};
    const holder={directory:'/work/fence/holder',start:a.stage,public_key:a.witness_public_key};
    emit(auditM09Fence({journal,holder,head,result_sha256,observed}));
  }else if(process.argv[2]==='--finalized'){
    const {handoff,head,fence,observed}=await input();
    check(process.getuid()===0,'AUDITOR');
    const a=verifyAmsRoleHandoff(handoff);check(a.status==='STAGING_BINDING_MATCH','AUDITOR');
    const journal={directory:'/work/finalized/db',start:a.stage,registry:a.registry};
    const holder={directory:'/work/finalized/holder',start:a.stage,public_key:a.witness_public_key};
    emit(auditM09Finalized({journal,holder,head,fence,observed}));
  }else if(process.argv[2]==='--instance-assessment'){
    const {descriptor,handoff}=await input();check(process.getuid()===0,'AUDITOR');
    const a=assessInstanceEvidence({descriptor,handoff,journalDirectory:'/work/finalized/db',holderDirectory:'/work/finalized/holder'});
    emit({event:'INSTANCE_ASSESSMENT',assessment_sha256:a.assessment_sha256});
  }else if(process.argv[2]==='--audit'){
    const req=await input();
    check(process.getuid()===0,'AUDITOR');
    emit(reviewClosedM09('/work/audit',req));
  }else throw Error('MODE');
}catch{process.exitCode=2;}
