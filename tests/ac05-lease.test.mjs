import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readdir,rmdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createLocalLeaseAuthority} from '../packages/sdk/local-connections.mjs';
import {makeProfile} from '../packages/local-connections/registry.mjs';

const genesis='5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d', pub='11111111111111111111111111111111';
const arg={schema_version:1,network:'solana-mainnet',target:pub};
function setup(extra={}){
 const x={t:500,approvals:0,reads:0,posts:0,changed:false,agentLog:[]};
 const value='test-'+randomBytes(24).toString('hex')+'%';
 x.p=makeProfile({alias:'fixture',auth:extra.auth??'bearer',origin:'https://rpc.invalid',path:'/rpc'});
 x.binding=x.p;x.subject={};x.session={};x.context={subject:x.subject,session:x.session};
 const {auth,opts,...other}=extra;
 const a=createLocalLeaseAuthority({binding:x.p,readBinding:()=>x.binding,readContext:()=>x.context,
   now:()=>x.t,env:{},confirmGrant:s=>{x.approvals++;x.summary=s;return extra.decide?extra.decide(s):s;},
   resolveBound:async()=>{x.reads++;if(extra.resolve)await extra.resolve(x);return x.p.auth==='query-url'?x.p.origin+x.p.path+'?api-key='+encodeURIComponent(value):value;},
   fetcher:async(url,init)=>{x.posts++;x.lastSignal=init.signal;
      const hdr=new Headers(init.headers);
      const placed=x.p.auth==='query-url'?new URL(url).searchParams.get('api-key'):x.p.auth==='bearer'?hdr.get('authorization')?.replace(/^Bearer /,''):hdr.get('x-api-key');
      assert.ok(placed===value,'fixture credential placement mismatch');assert.equal(init.redirect,'error');
      const q=JSON.parse(init.body);
      if(extra.reply)return extra.reply(q,x,value);
      return Response.json({jsonrpc:'2.0',id:q.id,result:q.method==='getGenesisHash'?genesis:{context:{slot:1},value:{owner:pub,lamports:42,space:0,executable:false,data:['','base64']}}});
   },...opts});
 const req={subject:x.subject,session:x.session,operations:['inspect'],purpose:'public-chain-read',ttlMs:1000,callLimit:3};
 return {a,x,req,value};
}
test('C01+C03/C06 no-TTY: approved scoped handle works without prompting or writing a profile',async()=>{
 for(const auth of ['bearer','x-api-key','query-url']){
   const {a,x,req,value}=setup({auth});
   const h=await a.issue(req);assert.equal(x.approvals,1);assert.equal(x.reads,0);assert.equal(x.posts,0);
   assert.equal(x.summary.origin,'https://rpc.invalid');assert.equal(x.summary.path,'/rpc');assert.equal(x.summary.mode,'SESSION');
   assert.equal(x.summary.ttlMs,1000);assert.equal(x.summary.callLimit,3);assert.equal(x.summary.auth,auth);assert.equal(x.summary.trust,'TRUSTED_OPERATOR');
   assert.ok(Object.isFrozen(x.summary)&&Object.isFrozen(x.summary.operations));
   const surface=a.open(h,x.context);assert.deepEqual(surface.tools().map(t=>t.name),['inspect']);
   const r=await surface.run('inspect',arg);assert.equal(r.result.lamports,'42');assert.equal(x.posts,2);assert.equal(x.reads,2);
   assert.equal(a.open(h,x.context),surface);assert.equal(x.approvals,1);
   const diag=[JSON.stringify(h),JSON.stringify(x.summary),JSON.stringify(req),JSON.stringify(surface.tools()),JSON.stringify(arg),JSON.stringify(r),JSON.stringify(a.status(h))].join(' ');
   assert.ok(!diag.includes(value)&&!diag.includes(encodeURIComponent(value))&&!diag.includes(Buffer.from(value).toString('base64')));
   assert.deepEqual(a.close(h),{application_grant_closed:true,provider_key_revoked:false,host_secret_deleted:false});
 }
});
test('C02/C03: missing operator grant / model self-assertion / aborted prompt / material change during approval',async()=>{
 for(const decide of [()=>true,s=>({...s}),()=>undefined,()=>{throw Error('interrupted');}]){
   const {a,x,req}=setup({decide});await assert.rejects(a.issue(req),/NOT_APPROVED/);assert.equal(x.reads+x.posts,0);
 }
 const {a,x,req}=setup({decide:s=>{x.binding={...x.p,version:'v2'};return s;}});
 await assert.rejects(a.issue(req),/BINDING_CHANGED/);assert.equal(x.reads+x.posts,0);
});
test('C04: advisory mode, selectors, scope expansion, wrong instance / identity cannot grant or spend',async()=>{
 const {a,x,req}=setup();const h=await a.issue(req),surface=a.open(h,x.context);
 for(const bad of [{mode:'PERSISTENT'},{ttlMs:0},{callLimit:65},{operations:['sendTransaction']},{operations:['simulate']},{trust:'ISOLATED_FROM_AGENT'}]){
   await assert.rejects(a.issue({...req,...bad}),/AC05_LEASE_/);
 }
 assert.throws(()=>a.open(structuredClone(h),x.context),/UNKNOWN_HANDLE/);
 assert.throws(()=>a.open(h,{subject:x.subject,session:{}}),/WRONG_CONTEXT/);
 const other=setup();assert.throws(()=>other.a.open(h,x.context),/UNKNOWN_HANDLE/);
 await assert.rejects(surface.run('discover',arg),/SCOPE/);
 x.context={subject:{},session:x.session};await assert.rejects(surface.run('inspect',arg),/WRONG_CONTEXT/);
 assert.equal(x.reads+x.posts,0);
 for(const env of [{AISN_CONNECTION_PROFILE:'fixture'},{AISN_MAINNET_RPC_URL:'https://legacy.invalid'}]){
   assert.throws(()=>setup({opts:{env}}),/AMBIGUOUS_CONFIGURATION/);
 }
 assert.throws(()=>setup({auth:'path-token'}),/UNSUPPORTED_PROFILE/);
 assert.throws(()=>makeProfile({alias:'fx',origin:'https://rpc.invalid',path:'/rpc/{key}'}),/INVALID_BINDING/);
 assert.throws(()=>makeProfile({alias:'fx',origin:'http://rpc.invalid',path:'/rpc'}),/INVALID_BINDING/);
});
test('C04/C05: disabled, removed or rebound lease cannot resolve; changes during asynchronous lookup cannot dispatch',async()=>{
 for(const change of [x=>{x.binding=null;},x=>{x.binding={...x.p,enabled:false};},x=>{x.binding=makeProfile({...x.p,entryId:undefined,credentialRef:undefined});},x=>{x.binding={...x.p,auth:'x-api-key'};},x=>{x.binding={...x.p,version:'v2'};},x=>{x.binding={...x.p,network:'solana-devnet'};},x=>{x.binding={...x.p,origin:'https://another.invalid'};}]){
   let o=setup(),h=await o.a.issue(o.req),s=o.a.open(h,o.x.context);change(o.x);
   await assert.rejects(s.run('inspect',arg));assert.equal(o.x.reads+o.x.posts,0);
   o=setup({resolve:change});h=await o.a.issue(o.req);s=o.a.open(h,o.x.context);
   await s.run('inspect',arg).catch(()=>{});assert.equal(o.x.reads,1);assert.equal(o.x.posts,0);
 }
});
test('C04: expiry is inclusive, TEMPORARY bounded, closed/clock rollback fail before resolver and before fetch',async()=>{
 for(const t of ['before','during','clock','close','real']){
   let h,a;const o=setup({resolve:async x=>{if(t==='during')x.t+=1000;if(t==='close')a.close(h);if(t==='real')await new Promise(r=>setTimeout(r,25));}});a=o.a;
   h=await a.issue({...o.req,ttlMs:t==='real'?10:1000,mode:'TEMPORARY'});const s=a.open(h,o.x.context);
   if(t==='before')o.x.t+=1000;if(t==='clock')o.x.t--;
   await assert.rejects(s.run('inspect',arg));assert.equal(o.x.posts,0);assert.equal(o.x.reads,['before','clock'].includes(t)?0:1);
   assert.notEqual(a.status(h).state,'OPEN');
 }
});
test('C04: finite budget counts attempted RPC dispatch, not operations; concurrent request cannot overspend',async()=>{
 const {a,x,req}=setup(),h=await a.issue({...req,callLimit:1}),s=a.open(h,x.context);
 const turns=await Promise.allSettled([s.run('inspect',arg),s.run('inspect',arg)]);
 assert.equal(x.posts,1);assert.equal(x.reads,1);assert.ok(turns.some(i=>i.status==='rejected'));
 assert.equal(a.status(h).remaining_calls,0);await assert.rejects(s.run('inspect',arg),/BUDGET/);assert.equal(x.posts,1);
});
test('C05: known bad network/args never dispatch, genesis mismatch, redirect & echoed strings never disclose or retry',async()=>{
 for(const mode of ['input','genesis','redirect','echo','base64','url','raw-error','missing']){
   const {a,x,req,value}=setup({resolve:()=>{if(mode==='missing')throw Error('unavailable');},reply:(q,x,v)=>{
     if(mode==='redirect')return new Response(null,{status:307,headers:{location:'https://away.invalid/'+v}});
     if(mode==='raw-error')throw Error(v);
     return Response.json({jsonrpc:'2.0',id:q.id,result:mode==='base64'?Buffer.from(v).toString('base64'):mode==='url'?encodeURIComponent(v):mode==='echo'?v:pub});
   }});
   const s=a.open(await a.issue(req),x.context);
   const out=await s.run('inspect',mode==='input'?{...arg,network:'solana-devnet'}:arg).catch(e=>e.message);
   assert.ok(!JSON.stringify(out).includes(value));assert.notEqual(out?.status,'ok');assert.equal(x.posts,mode==='input'||mode==='missing'?0:1);
 }
});
test('C04/C05: in-flight abort cannot unsend a dispatched RPC; result not released after close',async()=>{
 let started;const arrived=new Promise(r=>{started=r;});const {a,x,req}=setup({reply:(q,x)=>{started();return new Promise(r=>x.lastSignal.addEventListener('abort',()=>r(Response.json({jsonrpc:'2.0',id:q.id,result:genesis})),{once:true}));}});
 const h=await a.issue(req),s=a.open(h,x.context),turn=s.run('inspect',arg);await arrived;a.close(h);
 await assert.rejects(turn,/CLOSED/);assert.equal(x.posts,1);assert.equal(x.lastSignal.aborted,true);
});
test('C05: terminated disposable issuer leaves no grant file; fresh issuer cannot recover serialized handle',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'aisn-ac05-'));
 const lease=new URL('../packages/local-connections/lease.mjs',import.meta.url).href,reg=new URL('../packages/local-connections/registry.mjs',import.meta.url).href;
 const script=`import {createLocalLeaseAuthority as factory} from ${JSON.stringify(lease)};import {makeProfile} from ${JSON.stringify(reg)};
 const p=makeProfile({alias:'fixture',origin:'https://rpc.invalid',auth:'none'}),subject={},session={};
 const a=factory({binding:p,readBinding:()=>p,readContext:()=>({subject,session}),confirmGrant:s=>s,fetcher:()=>{throw Error()},env:{}});
 const h=await a.issue({subject,session,ttlMs:60000,callLimit:1,operations:['inspect'],purpose:'public-chain-read'});console.log(JSON.stringify(h));setInterval(()=>{},1000);`;
 try{
   for(const signal of ['SIGINT','SIGKILL']){
     const p=spawn(process.execPath,['--input-type=module','-e',script],{cwd:dir,env:{HOME:dir},stdio:['ignore','pipe','pipe']});
     const done=once(p,'exit'),[b]=await once(p.stdout,'data');p.kill(signal);const [code,sig]=await done;
     assert.equal(code,null);assert.equal(sig,signal);assert.equal(b.toString().trim(),'{}');
     const {a,x}=setup();assert.throws(()=>a.open(JSON.parse(b),x.context),/UNKNOWN_HANDLE/);assert.deepEqual(await readdir(dir),[]);
   }
 }finally{await rmdir(dir);}
});
test('C03: native-approval adapter declines unattended or model pipes without asking for secrets',async()=>{
 const {terminalLeaseApproval}=await import('../packages/sdk/local-connections.mjs');
 let writes=0;const ask=terminalLeaseApproval({input:{isTTY:false},output:{isTTY:true,write(){writes++;}}});
 const {a,x,req}=setup({opts:{confirmGrant:ask}});await assert.rejects(a.issue(req),/NOT_APPROVED/);
 assert.equal(writes+x.posts+x.reads,0);
});
test('C04: deadline checked after reading authoritative binding and before calling the external fetcher',async()=>{
 let t=1000,verifierDelay=false,armed=false,resolutions=0,dispatches=0;
 const p=makeProfile({alias:'fixture',auth:'bearer',origin:'https://rpc.invalid',path:'/rpc'}),subject={},session={};
 const a=createLocalLeaseAuthority({binding:p,env:{},now:()=>t,readContext:()=>({subject,session}),readBinding:()=>{
      if(armed&&verifierDelay)t+=2000;return p;},resolveBound:async()=>{resolutions++;verifierDelay=true;return 'synthetic-only';},
      confirmGrant:s=>s,fetcher:()=>{dispatches++;throw Error('must never send');}});
 const h=await a.issue({subject,session,ttlMs:1000,callLimit:3,operations:['inspect'],purpose:'public-chain-read'});
 const s=a.open(h,{subject,session});armed=true;await assert.rejects(s.run('inspect',arg));assert.equal(resolutions,1);assert.equal(dispatches,0);
});
test('C04: observed disable permanently revokes this application grant; later re-enable does not resurrect it',async()=>{
 const {a,x,req}=setup(),h=await a.issue(req),s=a.open(h,x.context);x.binding={...x.p,enabled:false};
 await assert.rejects(s.run('inspect',arg),/BINDING_CHANGED/);x.binding=x.p;
 await assert.rejects(s.run('inspect',arg),/BINDING_CHANGED/);assert.equal(x.reads+x.posts,0);
});
test('C01/C06: manifest matches version/limits; registered no-TTY read uses only bound synthetic env and does not alter registry',async()=>{
 const {createRegisteredLeaseAuthority,AC05_LEASE_CONTRACT}=await import('../packages/sdk/local-connections.mjs');
 const {addProfile,changeProfile}=await import('../packages/local-connections/registry.mjs');
 const fs=await import('node:fs/promises');
 const manifest=JSON.parse(await fs.readFile(new URL('../packages/local-connections/lease.v1.json',import.meta.url)));
 assert.equal(manifest.contract,AC05_LEASE_CONTRACT);assert.equal(manifest.rpc_dispatch_limit.maximum,64);
 const dir=await mkdtemp(join(tmpdir(),'aisn-ac05-store-')),env={AISN_CONNECTIONS_DIR:join(dir,'store')},subject={},session={};
 try{
   const p=await addProfile({alias:'fixture',auth:'bearer',origin:'https://rpc.invalid',path:'/rpc'},{env});
   const val=randomBytes(32).toString('hex');env[p.credentialRef]=val;
   const before=await fs.readFile(join(env.AISN_CONNECTIONS_DIR,'profiles.v1.json'),'utf8');
   let hits=0,questions=0;
   const a=await createRegisteredLeaseAuthority({profileAlias:p.alias,env,readContext:()=>({subject,session}),confirmGrant:s=>{questions++;return s;},
     fetcher:async(url,init)=>{hits++;assert.ok(init.headers.authorization==='Bearer '+val);assert.equal(url,p.origin+p.path);
       const q=JSON.parse(init.body);return Response.json({jsonrpc:'2.0',id:q.id,result:q.method==='getGenesisHash'?genesis:null});}});
   const req={subject,session,ttlMs:3000,callLimit:3,operations:['inspect'],purpose:'public-chain-read'};
   const h=await a.issue(req),s=a.open(h,{subject,session});await s.run('inspect',arg);assert.equal(hits,2);assert.equal(questions,1);
   const after=await fs.readFile(join(env.AISN_CONNECTIONS_DIR,'profiles.v1.json'),'utf8');assert.equal(after,before);
   assert.ok(!after.includes(val));assert.deepEqual(await readdir(env.AISN_CONNECTIONS_DIR),['profiles.v1.json']);
   await changeProfile('fixture','disable',{env});await assert.rejects(s.run('inspect',arg),/BINDING_CHANGED/);
   assert.equal(hits,2);assert.equal(env[p.credentialRef],val);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});
test('C01/C04: explicit simulation needs three independent permissions; no grant expands to transfer or simulated remote calls',async()=>{
 const p=makeProfile({alias:'fixture',scope:'read-simulate',auth:'none',origin:'https://rpc.invalid',path:'/rpc'}),subject={},session={};
 for(const [allow,ops,purpose,allowed] of [[false,['simulate'],'unsigned-simulation',false],[true,['simulate'],'public-chain-read',false],[true,['simulate'],'unsigned-simulation',true],[true,['inspect'],'public-chain-read',true]]){
   let hits=0;
   const a=createLocalLeaseAuthority({binding:p,env:{AISN_MAINNET_ALLOW_SIMULATE:allow?'1':'0'},readContext:()=>({subject,session}),readBinding:()=>p,confirmGrant:s=>s,fetcher:()=>{hits++;throw Error('unused');}});
   const req={subject,session,ttlMs:1000,callLimit:3,operations:ops,purpose};
   if(!allowed)await assert.rejects(a.issue(req),/INVALID_SCOPE/);
   else{const h=await a.issue(req),s=a.open(h,{subject,session});assert.deepEqual(s.tools().map(x=>x.name),ops);
      assert.equal(s.has('sendTransaction'),false);assert.equal(s.has('simulate'),ops.includes('simulate'));a.close(h);}
   assert.equal(hits,0);
 }
});
test('C05: synthetic tool consumer receives only public args, catalog and result; captured process and file surfaces contain no credential',async()=>{
 const {spawnSync}=await import('node:child_process'),{readFile,rm}=await import('node:fs/promises');
 const {a,x,req,value}=setup({auth:'query-url'}),h=await a.issue(req),s=a.open(h,x.context);
 const dir=await mkdtemp(join(tmpdir(),'aisn-ac05-consumer-'));
 try{
   const body=JSON.stringify({tools:s.tools(),arguments:arg,result:await s.run('inspect',arg)});
   const code="import {writeFileSync} from 'node:fs';let s='';for await(const t of process.stdin)s+=t;const record=JSON.stringify({input:JSON.parse(s),argv:process.argv,env:process.env});writeFileSync('report',record,{mode:0o600});process.stdout.write(record);process.stderr.write('fixture-only');";
   const child=spawnSync(process.execPath,['--input-type=module','-e',code],{cwd:dir,env:{HOME:dir},encoding:'utf8',input:body,timeout:5000});
   assert.equal(child.status,0);const log=await readFile(join(dir,'report'),'utf8');
   for(const v of [value,encodeURIComponent(value),Buffer.from(value).toString('base64')])for(const out of [child.stdout,child.stderr,log,body,code])assert.ok(!out.includes(v),'synthetic canary leaked to bounded consumer capture');
 }finally{a.close(h);await rm(dir,{recursive:true,force:true});}
});
test('C05: numeric credential cannot escape via an otherwise forwarded provider error code',async()=>{
 const {createConnectionTransport}=await import('../packages/local-connections/transport.mjs');
 const value=String(10000000+randomBytes(3).readUIntBE(0,3)),p=makeProfile({alias:'fx',origin:'https://rpc.invalid',auth:'x-api-key'});
 let hits=0;const guard={signal:new AbortController().signal,beforeResolve(){},beforeDispatch(){}};
 const route=createConnectionTransport({profile:p,leaseGuard:guard,resolveCredential:async()=>value,
   fetcher:async(url,init)=>{hits++;return Response.json({jsonrpc:'2.0',id:1,error:{code:Number(value),message:'fixture'}});}});
 const turn=route.run('inspect',()=>route.fetcher(route.rpcUrl,{method:'POST',headers:{'content-type':'application/json'},redirect:'error',signal:AbortSignal.timeout(2000),
   body:JSON.stringify({jsonrpc:'2.0',id:1,method:'getGenesisHash',params:[]})}));
 await assert.rejects(turn,e=>e.message==='LC01_TRANSPORT_UNAVAILABLE'&&!e.message.includes(value));assert.equal(hits,1);
});
