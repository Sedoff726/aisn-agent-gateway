import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,copyFileSync,rmSync,readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Client} from '@modelcontextprotocol/client';
import {StdioClientTransport} from '@modelcontextprotocol/client/stdio';

const root=fileURLToPath(new URL('../',import.meta.url));
const key='SYNTHETIC_LC01_R1_NATIVE_CANARY_6pJ3';
const args={schema_version:1,network:'solana-mainnet',address:'1'.repeat(32)};
const methods=['getGenesisHash','getBalance','getTokenAccountsByOwner','getTokenAccountsByOwner'];
const clean=v=>({...v,usage:{...v.usage,elapsed_ms:0}});
test('LC01-R1 native Full and dependency-free Lite: recover first token branch only on valid provider failure',async()=>{
 const home=mkdtempSync(join(tmpdir(),'lc01-r1-native-'));
 try{
 const sterile=join(home,'standalone');mkdirSync(sterile);
 const lite=join(sterile,'lite.mjs');copyFileSync(join(root,'clients/aisn-mainnet-local.mjs'),lite);
 const trace=join(home,'trace'),pre=join(home,'mock.mjs');
 writeFileSync(pre,`import {appendFileSync} from 'node:fs';let seq=0;globalThis.fetch=async(url,o)=>{
 const q=JSON.parse(o.body);if(url!=='https://r1-native.invalid/rpc'||o.redirect!=='error'||new Headers(o.headers).get('x-api-key')!==process.env.TEST_CANARY)throw Error('wrong fixture route');
 appendFileSync(process.env.TEST_TRACE,q.method+'\\n');seq++;const ans=result=>Response.json({jsonrpc:'2.0',id:q.id,result});
 if(q.method==='getGenesisHash')return ans('5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d');
 if(q.method==='getBalance')return ans({context:{slot:110},value:42});
 if(q.method!=='getTokenAccountsByOwner')throw Error('mock policy');
 if(seq===3){if(process.env.TEST_MODE==='503')return new Response('private mock body',{status:503});
 if(process.env.TEST_MODE==='json')return Response.json({jsonrpc:'2.0',id:q.id,error:{code:-32000,message:process.env.TEST_CANARY}});
 if(process.env.TEST_MODE==='redirect')return new Response(null,{status:307,headers:{location:'https://reject.invalid'}});}
 return ans({context:{slot:110},value:[]});
 };`);
 const env={PATH:process.env.PATH??'',HOME:home,AISN_CONNECTIONS_DIR:join(home,'state'),TEST_TRACE:trace,TEST_CANARY:key};
 const admin=(...args)=>{const p=spawnSync(process.execPath,['--import',pre,lite,'connections',...args],{env,cwd:sterile,encoding:'utf8',timeout:8000});assert.equal(p.status,0,p.stderr);assert.ok(!p.stdout.includes(key));return JSON.parse(p.stdout)};
 admin('add','--alias','r1','--adapter','solana-rpc-v1','--origin','https://r1-native.invalid','--path','/rpc','--scope','read','--auth','x-api-key','--source','env');
 env[admin('handle','r1').handle]=key;
 for(const mode of ['503','json','redirect']){
  let reference;
  for(const kind of ['full','lite']){
   writeFileSync(trace,'');
   const selector=kind==='full'?[join(root,'aisn'),'mainnet-local','--profile','r1','mcp']:[lite,'--network','solana-mainnet','--profile','r1'];
   const tx=new StdioClientTransport({command:process.execPath,args:['--import',pre,...selector],cwd:sterile,env:{...env,TEST_MODE:mode},stderr:'pipe'});
   let stderr='';tx.stderr?.on('data',d=>stderr+=d);
   const cl=new Client({name:'lc01-r1-native',version:'1'},{versionNegotiation:{mode:'legacy'}});
   try{
    await cl.connect(tx);assert.equal((await cl.listTools()).tools.length,7);assert.equal(readFileSync(trace,'utf8'),'');
    const result=await cl.callTool({name:'portfolio',arguments:args});const b=result.structuredContent;
    assert.ok(!JSON.stringify(result).includes(key));assert.equal(b.status,'partial');
    const seen=readFileSync(trace,'utf8').trim().split('\n');assert.deepEqual(seen,mode==='redirect'?methods.slice(0,3):methods);
    assert.equal(b.result.branches[0].status,'unavailable');
    assert.equal(b.result.branches[1].status,mode==='redirect'?'unavailable':'observed');
    if(reference)assert.deepEqual(clean(b),reference);else reference=clean(b);
   }finally{await cl.close();assert.ok(!stderr.includes(key))}
  }
 }
 }finally{rmSync(home,{recursive:true,force:true})}
});
