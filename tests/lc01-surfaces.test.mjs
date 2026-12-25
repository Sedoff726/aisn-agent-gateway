import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,copyFileSync,rmSync,mkdirSync,readFileSync,writeFileSync,readdirSync,lstatSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Client} from '@modelcontextprotocol/client';
import {StdioClientTransport} from '@modelcontextprotocol/client/stdio';

const root=fileURLToPath(new URL('../',import.meta.url));
const ah='LC01_TEST_ALPHA_7kk3dVPwVPUN', bq='LC01_TEST_BRAVO_vz2nvG8hKJ5E', rotated='LC01_TEST_ROTATED_6oHjLe37';
const a='https://alpha.invalid',b='https://bravo.invalid',path='/rpc';
const arg={schema_version:1,network:'solana-mainnet',target:'11111111111111111111111111111111'};
const opt=(alias,origin,auth,scope='read')=>['add','--alias',alias,'--adapter','solana-rpc-v1','--origin',origin,'--path',path,'--auth',auth,'--source','env','--scope',scope];
function setup(){
 const dir=mkdtempSync(join(tmpdir(),'aisn-lc01-surface-')),state=join(dir,'private'),sterile=join(dir,'standalone');mkdirSync(state,{mode:0o700});mkdirSync(sterile);
 const lite=join(sterile,'lite.mjs');copyFileSync(join(root,'clients/aisn-mainnet-local.mjs'),lite);const log=join(dir,'requests');writeFileSync(log,'');
 const ev={PATH:process.env.PATH??'',HOME:dir,AISN_CONNECTIONS_DIR:state};
 const sl=x=>{for(const t of [ah,bq,rotated,a,b])assert.ok(!x.includes(t),'transport or private setup detail in a public surface');};
 const preload=join(dir,'mock.mjs');
 writeFileSync(preload,`import {appendFileSync} from 'node:fs'; globalThis.fetch=async (u,o={})=>{const endpoint=String(u),h=new Headers(o.headers),req=JSON.parse(o.body),hr=h.get('x-api-key'), who=endpoint===${JSON.stringify(a+path)}&&(hr===${JSON.stringify(ah)}||hr===${JSON.stringify(rotated)})&&!h.has('authorization')?'header':endpoint===${JSON.stringify(b+path+'?api-key='+bq)}&&!hr&&!h.has('authorization')?'query':'UNEXPECTED';appendFileSync(${JSON.stringify(log)},JSON.stringify([who,req.method])+'\\n');if(who==='UNEXPECTED'||o.redirect!=='error'||o.method!=='POST')throw Error('test route mismatch');if(process.env.LC_TEST_REPLY==='echo')return Response.json({jsonrpc:'2.0',id:req.id,error:{code:-32000,message:endpoint+' '+(hr??'')}});if(process.env.LC_TEST_REPLY==='redirect')return new Response(null,{status:307,headers:{location:'https://reject.invalid/private'}});const key='11111111111111111111111111111111';const result=req.method==='getGenesisHash'?'5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d':req.method==='getAccountInfo'?{context:{slot:1},value:{owner:key,lamports:42,space:0,executable:false,data:['','base64']}}:null;return Response.json({jsonrpc:'2.0',id:req.id,result})}`);
 function cli(kind,args,{env={},input=''}={}){
   const rtl=kind==='lite'?lite:join(root,'aisn');
   const p=spawnSync(process.execPath,['--import',preload,rtl,...args],{env:{...ev,...env},input,cwd:sterile,encoding:'utf8',timeout:8000});
   assert.equal(p.signal,null);assert.ok(!p.error);return p;
 }
 const list=()=>readFileSync(log,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse),mg=(k,...args)=>cli(k,['connections',...args]);
 const confA=mg('full',...opt('alpha',a,'x-api-key'));assert.equal(confA.status,0,confA.stderr);
 const confB=mg('lite',...opt('bravo',b,'query-url'));assert.equal(confB.status,0,confB.stderr);
 const handle=alias=>{const r=mg('full','handle',alias);assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout).handle;};
 ev[handle('alpha')]=ah;ev[handle('bravo')]=b+path+'?api-key='+bq;
 const clean=()=>rmSync(dir,{recursive:true,force:true});
 return {dir,state,sterile,lite,ev,preload,list,cli,mg,clean,sl,handle};
}
async function native(h,kind,selector,fn,env={}){
 const c=kind==='lite'?[h.lite,...selector]:[join(root,'aisn'),...selector];
 const tx=new StdioClientTransport({command:process.execPath,args:['--import',h.preload,...c],cwd:h.sterile,env:{...h.ev,...env},stderr:'pipe'});
 const log=[];tx.stderr?.on('data',d=>log.push(d.toString()));const cl=new Client({name:'lc01-offline-native',version:'1'},{versionNegotiation:{mode:'legacy'}});
 try{await cl.connect(tx);return await fn(cl);}finally{await cl.close();h.sl(log.join(''));}
}
test('LC01 real Full CLI and sterile standalone: two operator-provisioned profiles, identical MCP result, no discovery RPC',async()=>{
 const h=setup();try{
 assert.equal(existsSync(join(h.sterile,'node_modules')),false);assert.equal(h.list().length,0);
 const admin=h.mg('lite','list');assert.equal(admin.status,0,admin.stderr);h.sl(admin.stdout+admin.stderr);
 for(const [alias,route] of [['alpha','header'],['bravo','query']]){
 const s=x=>({...x,usage:{...x.usage,elapsed_ms:0}});let first;
 for(const kind of ['full','lite']){
 const launch=kind==='lite'?['--network','solana-mainnet','--profile',alias]:['mainnet-local','--profile',alias,'mcp'];
 await native(h,kind,launch,async cl=>{
  const before=h.list().length,tools=await cl.listTools();assert.equal(h.list().length,before);h.sl(JSON.stringify(tools));
  assert.equal(tools.tools.length,7);assert.equal(tools.tools.some(t=>t.name==='connections'||t.name==='simulate'),false);
  const x=await cl.callTool({name:'inspect',arguments:arg});h.sl(JSON.stringify(x));assert.equal(x.isError,false,JSON.stringify(x));assert.equal(x.structuredContent.result.lamports,'42');
  const actual=s(x.structuredContent);if(first)assert.deepEqual(actual,first);else first=actual;
  assert.deepEqual(h.list().slice(before),[[route,'getGenesisHash'],[route,'getAccountInfo']]);
 });
 }
 const cli=h.cli('full',['mainnet-local','inspect','--stdin'],{env:{AISN_CONNECTION_PROFILE:alias},input:JSON.stringify(arg)});
 assert.equal(cli.status,0,cli.stderr);assert.deepEqual(s(JSON.parse(cli.stdout)),first);h.sl(cli.stdout+cli.stderr);
 }
 }finally{h.clean();}
});
test('LC01 explicit profile selection, opt-in/read restrictions, conflicts fail closed, no silent fallback',async()=>{
 const h=setup();try{
 for(const [which,argv,env] of [
 ['full',['mainnet-local','--profile','bravo','tools'],{AISN_MAINNET_RPC_URL:'https://legacy.invalid'}],
 ['lite',['--network','solana-devnet','--profile','alpha'],{}],
 ['lite',['--network','solana-mainnet','--profile','bravo'],{AISN_CONNECTION_PROFILE:'alpha'}],
 ['full',['mainnet-local','--profile','missing','tools'],{}],
 ['full',['mainnet-local','--profile','alpha','--profile','bravo','tools'],{}]
 ]){
 const f=h.cli(which,argv,{env});assert.notEqual(f.status,0);h.sl(f.stdout+f.stderr);
 }
 const x=h.cli('full',['mainnet-local','tools','--profile','alpha'],{env:{AISN_MAINNET_ALLOW_SIMULATE:'1'}});assert.equal(x.status,0,x.stderr);assert.equal(JSON.parse(x.stdout).length,7);
 const f=h.cli('full',['mainnet-local','--profile','alpha','inspect','--stdin'],{input:JSON.stringify({...arg,endpoint:'https://forbidden.invalid'})});
 assert.notEqual(f.status,0);assert.equal(h.list().length,0);h.sl(f.stdout+f.stderr);
 await native(h,'lite',['connections','use','bravo','--','mcp'],async cl=>{assert.equal((await cl.listTools()).tools.length,7);});assert.equal(h.list().length,0);
 }finally{h.clean();}
});
test('LC01 running MCP observes disable before next request; real provider redirects and echo never leak',async()=>{
 const h=setup();try{
 for(const mode of ['redirect','echo']){
 const n=h.list().length;const f=h.cli('full',['mainnet-local','--profile','alpha','inspect','--stdin'],{env:{LC_TEST_REPLY:mode},input:JSON.stringify(arg)});
 assert.notEqual(f.status,0);h.sl(f.stdout+f.stderr);assert.deepEqual(h.list().slice(n),[['header','getGenesisHash']]);
 }
 await native(h,'lite',['--network','solana-mainnet','--profile','bravo'],async cl=>{
 const before=h.list().length;assert.equal((await cl.listTools()).tools.length,7);
 const z=h.mg('full','disable','bravo');assert.equal(z.status,0,z.stderr);
 const blocked=await cl.callTool({name:'inspect',arguments:arg}).catch(e=>e);
 assert.ok(blocked instanceof Error||blocked.isError);assert.equal(h.list().length,before);
 });
 const none=h.cli('full',['mainnet-local','--profile','alpha','inspect','--stdin'],{env:{[h.handle('alpha')]:''},input:JSON.stringify(arg)});
 assert.notEqual(none.status,0);h.sl(none.stdout+none.stderr);
 const visit=dir=>readdirSync(dir).forEach(n=>{const p=join(dir,n);if(lstatSync(p).isDirectory())visit(p);else{const x=readFileSync(p,'utf8');for(const t of [ah,bq,rotated])assert.ok(!x.includes(t));}});visit(h.state);
 }finally{h.clean();}
});
test('LC01 operator probe, rotation, re-provision and removal are honored across real processes',async()=>{
 const h=setup();try{
   const before=h.list().length;assert.notEqual(h.mg('lite','test','alpha').status,0);assert.equal(h.list().length,before);
   const p=h.mg('full','test','alpha','--confirm-cost');assert.equal(p.status,0,p.stderr);assert.match(p.stderr,/may charge/);h.sl(p.stdout+p.stderr);
   assert.deepEqual(h.list().slice(before),[['header','getGenesisHash']]);
   const staleFirst=h.list().length;const rot=h.mg('lite','rotate','alpha');assert.equal(rot.status,0,rot.stderr);
   const bad=h.cli('full',['mainnet-local','--profile','alpha','inspect','--stdin'],{input:JSON.stringify(arg)});assert.notEqual(bad.status,0);
   assert.equal(h.list().length,staleFirst);const key=h.handle('alpha');h.ev[key]=rotated;
   const good=h.cli('full',['mainnet-local','--profile','alpha','inspect','--stdin'],{input:JSON.stringify(arg)});assert.equal(good.status,0,good.stderr);
   const prior=h.list().length; const rem=h.mg('full','remove','alpha');assert.equal(rem.status,0,rem.stderr);
   assert.notEqual(h.cli('lite',['--network','solana-mainnet','--profile','alpha']).status,0);
   assert.equal(h.list().length,prior);assert.equal(h.ev[key],rotated);h.sl(good.stdout+good.stderr+rem.stdout+rem.stderr);
 }finally{h.clean();}
});
test('LC01 subprocess MCP: explicit simulation opt-in, synthetic service not a Solana profile, no cross-scope or stale alias authority',async()=>{
 const h=setup();try{
   const sim=h.mg('full',...opt('simulator',a,'x-api-key','read-simulate'));assert.equal(sim.status,0,sim.stderr);
   const synthetic=h.mg('lite','add','--alias','other','--adapter','synthetic-read-v1','--scope','read','--origin','https://synthetic.invalid','--path','/status','--auth','none','--source','none');assert.equal(synthetic.status,0,synthetic.stderr);
   const no=h.cli('full',['mainnet-local','--profile','other','tools']);assert.equal(no.status,2);assert.equal(h.list().length,0);
   for(const flag of ['0','1']){
    const v=h.cli('full',['mainnet-local','--profile','simulator','tools'],{env:{AISN_MAINNET_ALLOW_SIMULATE:flag}});assert.equal(v.status,0,v.stderr);assert.equal(JSON.parse(v.stdout).length,flag==='0'?7:8);
   }
   const denied=h.cli('full',['mainnet-local','--profile','simulator','inspect','--stdin'],{input:JSON.stringify(arg)});
   assert.notEqual(denied.status,0);assert.equal(h.list().length,0);  // different scope/alias, no key borrowed
   await native(h,'lite',['--network','solana-mainnet','--profile','alpha'],async cl=>{
      const before=h.list().length;
      assert.equal(h.mg('full','remove','alpha').status,0);
      assert.equal(h.mg('lite',...opt('alpha',a,'x-api-key')).status,0);
      const old=await cl.callTool({name:'inspect',arguments:arg}).catch(e=>e);
      assert.ok(old instanceof Error||old.isError);assert.equal(h.list().length,before);
   });
 }finally{h.clean();}
});
test('LC01 private workspace SDK opt-in opens the same local operator route; importing the default SDK is unchanged',async()=>{
 const h=setup();try{
   const {openLocalSession,readProfile,resolveCredential,createConnectionTransport,testConnection}=await import('@aisn-local/sdk/local-connections');
   for(const fn of [openLocalSession,readProfile,resolveCredential,createConnectionTransport,testConnection])assert.equal(typeof fn,'function');
   const main=await import('@aisn-local/sdk');assert.equal(typeof main.Gateway,'function');assert.equal('resolveCredential' in main,false);
   const requestMethods=[];const surface=await openLocalSession({profileAlias:'alpha',env:h.ev,fetcher:async(url,init)=>{
     assert.equal(String(url),a+path);assert.equal(new Headers(init.headers).get('x-api-key'),ah);
     const r=JSON.parse(init.body);requestMethods.push(r.method);
     const value=r.method==='getGenesisHash'?'5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d':{context:{slot:1},value:null};
     return Response.json({jsonrpc:'2.0',id:r.id,result:value});
   }});
   assert.equal(surface.tools().length,7);assert.deepEqual(requestMethods,[]);const v=await surface.run('inspect',arg);
   assert.deepEqual(requestMethods,['getGenesisHash','getAccountInfo']);h.sl(JSON.stringify(v));assert.equal(v.usage.rpc_calls,2);
 }finally{h.clean();}
});
