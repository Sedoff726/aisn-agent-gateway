import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {addProfile,changeProfile,makeProfile} from '../packages/local-connections/registry.mjs';
import {createRegisteredLeaseAuthority,createLocalLeaseAuthority} from '../packages/local-connections/lease.mjs';

const genesis='5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',address='11111111111111111111111111111111';
const input={schema_version:1,network:'solana-mainnet',target:address};
const profileInput={alias:'fixture',auth:'bearer',origin:'https://synthetic.invalid',path:'/rpc'};
const gate=()=>Promise.withResolvers();
const account={context:{slot:1},value:{owner:address,lamports:42,space:0,executable:false,data:['','base64']}};
const request=(ctx,more={})=>({...ctx,ttlMs:10000,callLimit:3,operations:['inspect'],purpose:'public-chain-read',...more});

for(const mode of ['disable-status','disable','remove','rotate','replace','read-failure','missing-credential','provider-error']){
 test('registry release boundary: '+mode, {timeout:5000}, async t=>{
   const dir=await mkdtemp(join(tmpdir(),'aisn-r1-')),env={AISN_CONNECTIONS_DIR:join(dir,'profiles')};
   const arrived=gate(),release=gate(),ctx={subject:{},session:{}};let count=0;
   let a,h;
   try{
     const p=await addProfile(profileInput,{env});env[p.credentialRef]='synthetic-local-only';
     a=await createRegisteredLeaseAuthority({env,profileAlias:p.alias,readContext:()=>ctx,confirmGrant:s=>s,fetcher:async(_,init)=>{
       const q=JSON.parse(init.body);count++;
       if(q.method==='getGenesisHash')return Response.json({jsonrpc:'2.0',id:q.id,result:genesis});
       arrived.resolve();await release.promise;
       return Response.json(mode==='provider-error'?{jsonrpc:'2.0',id:q.id,error:{code:-32010,message:'fixture-only-error'}}:{jsonrpc:'2.0',id:q.id,result:account});
     }});
     h=await a.issue(request(ctx));const surface=a.open(h,ctx),turn=surface.run('inspect',input).then(out=>({outcome:out?.result?.lamports==='42'?'ok':'returned'}),e=>({outcome:'denied',reason:e.message}));
     await arrived.promise;
     if(mode==='missing-credential')delete env[p.credentialRef];
     else if(mode==='read-failure')await writeFile(join(env.AISN_CONNECTIONS_DIR,'profiles.v1.json'),'broken fixture');
     else if(mode==='replace'){await changeProfile(p.alias,'remove',{env});await addProfile(profileInput,{env});}
     else await changeProfile(p.alias,['disable-status','provider-error'].includes(mode)?'disable':mode,{env});
     const observed=mode==='disable-status'?(await a.status(h)).state:null;
     release.resolve();const result=await turn;
     t.diagnostic(JSON.stringify({calls:count,afterChange:observed,outcome:result.outcome}));
     assert.equal(count,2);assert.equal(result.outcome,'denied');assert.match(result.reason,/^AC05_LEASE_(BINDING_CHANGED|SOURCE_UNAVAILABLE)$/);
     if(observed!==null)assert.notEqual(observed,'OPEN');
     const status=await a.status(h);assert.equal(status.remaining_calls,1);assert.notEqual(status.state,'OPEN');
     await assert.rejects(surface.run('inspect',input),/^Error: AC05_LEASE_/);assert.equal(count,2);
   }finally{release.resolve();if(h)a.close(h);await rm(dir,{recursive:true,force:true});}
 });
}

function fixture(hooks={}){
 const b=makeProfile(profileInput),ctx={subject:{},session:{}},f={b,ctx,snapshot:b,context:ctx,t:100,posts:0,lookups:0};
 const authority=createLocalLeaseAuthority({env:{},binding:b,readBinding:()=>b,now:()=>f.t,
   readContext:()=>f.context,confirmGrant:s=>s,readFreshBinding:async release=>{if(hooks.fresh)await hooks.fresh(f,release);return f.snapshot;},
   resolveBound:async()=>{f.lookups++;if(hooks.resolve)await hooks.resolve(f);return 'synthetic-only';},
   fetcher:async(_,init)=>{const q=JSON.parse(init.body);f.posts++;if(hooks.fetch)await hooks.fetch(f,q);
     return Response.json({jsonrpc:'2.0',id:q.id,result:q.method==='getGenesisHash'?genesis:account});}});
 return {f,authority,ctx};
}

for(const mode of ['close','expires','wrong-context','clock','entryId','version','auth','credentialRef','origin','path','scope','unreadable','deadline']){
 test('at final release: '+mode, {timeout:5000}, async t=>{
   const pending=gate(),release=gate();
   const {f,authority:a,ctx}=fixture({fresh:async(f,isFinal)=>{
     if(isFinal&&f.posts===2){pending.resolve();await release.promise;
       if(mode==='unreadable')throw Error('not-for-caller');}
   }});
   const h=await a.issue(request(ctx)),s=a.open(h,ctx),signal=a.closedSignal(h);
   try{
     const turn=s.run('inspect',input).then(()=>null,e=>e.message);await pending.promise;
     switch(mode){
       case 'close':a.close(h);break;
       case 'expires':f.t+=10000;break;
       case 'clock':f.t=NaN;break;
       case 'wrong-context':f.context={subject:ctx.subject,session:{}};break;
       case 'unreadable':case 'deadline':break;
       default:f.snapshot={...f.b,[mode]:'different'};
     }
     if(mode!=='deadline')release.resolve();
     const reason=await turn;assert.match(reason,/^AC05_LEASE_(CLOSED|EXPIRED|WRONG_CONTEXT|CLOCK|BINDING_CHANGED|SOURCE_UNAVAILABLE)$/);
     assert.equal(signal.aborted,true);assert.equal(f.posts,2);
     // A source that eventually returns an old valid value must not reopen.
     f.snapshot=f.b;f.context=ctx;f.t=100;release.resolve();
     const status=await a.freshStatus(h);assert.equal(status.state,reason.slice('AC05_LEASE_'.length));assert.equal(status.remaining_calls,1);
     await assert.rejects(s.run('inspect',input));assert.equal(f.posts,2);
     t.diagnostic('charged mock fetches=2; result/error payload released=0; terminal='+status.state);
   }finally{a.close(h);release.resolve();}
 });
}

for(const mode of ['during-resolve','after-resolve','competing-status']){
 test('before first dispatch: '+mode,{timeout:5000},async t=>{
   const pending=gate(),release=gate();
   const pause=async()=>{pending.resolve();await release.promise;};
   const {f,authority:a,ctx}=fixture({
     resolve:mode==='during-resolve'?pause:undefined,
     fresh:async(f,final)=>{if(!final&&f.lookups===1&&mode!=='during-resolve')await pause();}
   });
   const h=await a.issue(request(ctx)),surface=a.open(h,ctx);
   try{
     const turn=surface.run('inspect',input).then(()=>null,e=>e.message);
     await pending.promise;f.snapshot={...f.b,version:'v2'};
     if(mode==='competing-status'){assert.equal((await a.freshStatus(h)).state,'BINDING_CHANGED');f.snapshot=f.b;}
     release.resolve();assert.equal(await turn,'AC05_LEASE_BINDING_CHANGED');
     assert.equal(f.posts,0);assert.equal(f.lookups,1);assert.equal((await a.status(h)).remaining_calls,3);
     await assert.rejects(surface.run('inspect',input));assert.equal(f.posts,0);
     t.diagnostic('actual mock fetches=0; stale grant refused');
   }finally{release.resolve();a.close(h);}
 });
}

test('last charged dispatch may release once; concurrent calls cannot overspend or redeem another result',{timeout:5000},async t=>{
 const pending=gate(),release=gate(),{f,authority:a,ctx}=fixture({fetch:async(f,q)=>{if(q.method!=='getGenesisHash'){pending.resolve();await release.promise;}}});
 const h=await a.issue(request(ctx,{callLimit:2})),surface=a.open(h,ctx);
 try{
   const first=surface.run('inspect',input);await pending.promise;
   await assert.rejects(surface.run('inspect',input),/BUDGET/);
   assert.deepEqual(await a.status(h),{state:'BUDGET_EXHAUSTED',remaining_calls:0,provider_key_revoked:false});
   release.resolve();assert.equal((await first).result.lamports,'42');assert.equal(f.posts,2);
   await assert.rejects(surface.run('inspect',input),/BUDGET/);assert.equal(f.posts,2);
   t.diagnostic('2 calls charged exactly; only already-authorized two-dispatch operation completed');
 }finally{release.resolve();a.close(h);}
});
