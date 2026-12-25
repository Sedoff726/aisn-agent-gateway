import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,copyFileSync,rmSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Client} from '@modelcontextprotocol/client';
import {StdioClientTransport} from '@modelcontextprotocol/client/stdio';
import {MAINNET_GENESIS} from '../packages/sdk/dist/index.js';
import {LOCAL_RELEASE,FULL_LOCAL_RELEASE} from '../packages/transport/mainnet-local-version.mjs';
import {listMainnetLocalTools} from '../packages/transport/mainnet-local-contract.mjs';
import * as f from './fixtures/rpc.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const canary='SYNTHETIC_URL_QUERY_KEY__NEVER_RETURN';
const address=f.address, endpoint='https://owner.invalid/v1?key='+canary;
const env={PATH:process.env.PATH??'',AISN_MAINNET_RPC_URL:endpoint};
const args={schema_version:1,network:'solana-mainnet',target:address};
const slim=v=>({...v,usage:{...v.usage,elapsed_ms:0}});
function rig(){
  const dir=mkdtempSync(join(tmpdir(),'aisn-mn02-no-deps-')),lite=join(dir,'aisn-lite.mjs'),log=join(dir,'rpc.jsonl');
  copyFileSync(join(root,'clients/aisn-mainnet-local.mjs'),lite);writeFileSync(log,'');
  const preload='data:text/javascript,'+encodeURIComponent(`import{appendFileSync}from'node:fs';globalThis.fetch=async(url,init)=>{const p=JSON.parse(init.body);appendFileSync(${JSON.stringify(log)},JSON.stringify(p.method)+'\\n');if(url!==${JSON.stringify(endpoint)}||init.redirect!=='error'||init.method!=='POST')throw Error('wrong route');if(p.method!=='getGenesisHash'&&p.method!=='getAccountInfo')throw Error('unexpected RPC');return Response.json({jsonrpc:'2.0',id:p.id,result:p.method==='getGenesisHash'?${JSON.stringify(MAINNET_GENESIS)}:${JSON.stringify(f.account(f.system))}})}`);
  return {dir,lite,log,preload,trace:()=>readFileSync(log,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse),close:()=>rmSync(dir,{recursive:true,force:true})};
}
for(const era of ['legacy','modern'])test('MN02 sterile one-file and Full MCP '+era+' parity, no fallback, no credential echo',{timeout:20000},async()=>{
  const h=rig();
  try{
    let first;
    for(const kind of ['lite','full']){
      const argv=kind==='lite'?[h.lite,'--network','solana-mainnet']:[join(root,'aisn'),'mainnet-local','mcp'];
      const tx=new StdioClientTransport({command:process.execPath,args:['--import',h.preload,...argv],cwd:h.dir,env,stderr:'pipe'});
      const client=new Client({name:'mn02-synthetic',version:'1'},{versionNegotiation:{mode:era==='modern'?{pin:'2026-07-28'}:'legacy'}});
      const traceBefore=h.trace().length;
      try{
        await client.connect(tx);assert.equal(client.getProtocolEra(),era);
        assert.equal(client.getServerVersion().version,kind==='lite'?LOCAL_RELEASE:FULL_LOCAL_RELEASE);
        const tools=(await client.listTools()).tools;
        assert.deepEqual(tools,listMainnetLocalTools());assert.equal(tools.length,7);
        assert.equal(h.trace().length,traceBefore);
        const r=await client.callTool({name:'inspect',arguments:args});
        assert.equal(r.isError,false);assert.equal(r.structuredContent.result.lamports,'123');
        assert.deepEqual(JSON.parse(r.content[0].text),r.structuredContent);
        assert.doesNotMatch(JSON.stringify({tools,r}),new RegExp(canary));
        if(first)assert.deepEqual(slim(r.structuredContent),first);else first=slim(r.structuredContent);
        await assert.rejects(client.callTool({name:'simulate',arguments:{...args,transaction_base64:'AA=='}}));
        await assert.rejects(client.callTool({name:'sendTransaction',arguments:args}));
        const rejected=await client.callTool({name:'inspect',arguments:{...args,network:'solana-devnet',rpcUrl:'https://caller.invalid'}}).catch(e=>e);
        assert.ok(rejected instanceof Error || rejected.isError);
        assert.deepEqual(h.trace().slice(traceBefore),['getGenesisHash','getAccountInfo']);
      }finally{await client.close();}
    }
  }finally{h.close();}
});

test('MN02 native Full CLI trusted config, bounded strict JSON, opt-in and typed output',()=>{
  const h=rig();
  try{
    const invoke=(argv,options={})=>spawnSync(process.execPath,['--import',h.preload,join(root,'aisn'),'mainnet-local',...argv],{
      cwd:h.dir,env,encoding:'utf8',timeout:8000,maxBuffer:512*1024,...options});
    const ok=invoke(['inspect','--stdin'],{input:JSON.stringify(args)});
    assert.equal(ok.status,0,ok.stderr);assert.equal(JSON.parse(ok.stdout).result.lamports,'123');
    assert.doesNotMatch(ok.stdout+ok.stderr,new RegExp(canary));
    for(const x of ['{"network":"solana-mainnet","netw\\u006frk":"solana-devnet"}',' '.repeat(16385),'{}']){
      const bad=invoke(['inspect','--stdin'],{input:x});assert.notEqual(bad.status,0);
    }
    const denied=invoke(['simulate','--stdin'],{input:'{}'});assert.equal(denied.status,2);
    const list=invoke(['tools'],{env:{...env,AISN_MAINNET_ALLOW_SIMULATE:'1'}});assert.equal(list.status,0,list.stderr);
    assert.deepEqual(JSON.parse(list.stdout),listMainnetLocalTools({allowSimulation:true}));assert.equal(JSON.parse(list.stdout).length,8);
    for(const value of [undefined,'http://fixture.invalid','https://user:'+canary+'@owner.invalid','https://fixture.invalid#'+canary]){
      const e={...env};if(value===undefined)delete e.AISN_MAINNET_RPC_URL;else e.AISN_MAINNET_RPC_URL=value;
      const bad=invoke(['tools'],{env:e});assert.equal(bad.status,2);assert.doesNotMatch(bad.stdout+bad.stderr,new RegExp(canary));
    }
    assert.deepEqual(h.trace(),['getGenesisHash','getAccountInfo']);
  }finally{h.close();}
});

test('MN02 portable dual successor keeps explicit Devnet hosted 0.1.2 behavior; default cannot infer a cluster',()=>{
  const h=rig();try{
    const run=(argv,opts={})=>spawnSync(process.execPath,[h.lite,...argv],{cwd:h.dir,env:{PATH:env.PATH},encoding:'utf8',timeout:3000,...opts});
    assert.equal(run([]).status,2);assert.equal(run(['--network','mainnet']).status,2);
    const rows=[
      {id:1,method:'initialize',params:{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'devnet-compat',version:'1'}}},
      {method:'notifications/initialized'},{id:2,method:'tools/list'},
      {id:3,method:'tools/call',params:{name:'inspect',arguments:{schema_version:1,network:'solana-devnet',target:'11111111111111111111111111111111'}}}
    ].map(x=>JSON.stringify({jsonrpc:'2.0',...x})).join('\n')+'\n';
    const fixture=JSON.parse(readFileSync(join(root,'tests/fixtures/aisn-lite-T1_05_inspect.response.json'),'utf8'));
    const data='data:text/javascript,'+encodeURIComponent(`import{appendFileSync}from'node:fs';globalThis.fetch=async(url,o)=>{appendFileSync(${JSON.stringify(h.log)},JSON.stringify({url,method:o.method,headers:o.headers,body:JSON.parse(o.body),redirect:o.redirect})+'\\n');return Response.json(${JSON.stringify(fixture)})}`);
    const argsList=[[join(root,'clients/aisn-lite.mjs')],[h.lite,'--network','solana-devnet']];
    const replies=argsList.map(a=>{
      const x=spawnSync(process.execPath,['--import',data,...a],{cwd:h.dir,env:{PATH:env.PATH},encoding:'utf8',input:rows,timeout:3000});
      assert.equal(x.status,0,x.stderr);return x.stdout.trim().split('\n').map(JSON.parse);
    });
    const trace=h.trace();assert.equal(trace.length,2);
    for(const [i,v] of ['0.1.2',LOCAL_RELEASE].entries()){
      assert.equal(replies[i][0].result.serverInfo.version,v);assert.equal(trace[i].headers['AISN-Client-Version'],v);
      assert.equal(trace[i].headers['AISN-Client'],'aisn-lite');
      assert.equal(trace[i].url,'https://aisn-remote-gateway.infactosnews.workers.dev/v1/tools/inspect');
      assert.equal(trace[i].method,'POST');assert.equal(trace[i].redirect,'error');
      assert.deepEqual(replies[i][1].result.tools.map(t=>t.name),['inspect','discover']);
      assert.deepEqual(replies[i][2].result.structuredContent,fixture);
    }
    replies[0][0].result.serverInfo.version=LOCAL_RELEASE;trace[0].headers['AISN-Client-Version']=LOCAL_RELEASE;
    assert.deepEqual(replies[1],replies[0]);assert.deepEqual(trace[1],trace[0]);
  }finally{h.close();}
});
