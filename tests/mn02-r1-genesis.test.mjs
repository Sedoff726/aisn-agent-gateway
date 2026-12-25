import {test} from 'node:test';
import assert from 'node:assert/strict';
import {copyFileSync,mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Client} from '@modelcontextprotocol/client';
import {StdioClientTransport} from '@modelcontextprotocol/client/stdio';
import {Gateway,MAINNET,MAINNET_GENESIS,GENESIS} from '../packages/sdk/dist/index.js';
import {isMainnetLocalDomainResponse} from '../packages/transport/mainnet-local-contract.mjs';
import {isMainnetReadDomainResponse} from '../packages/transport/mainnet-read-contract.mjs';
import {address,signature} from './fixtures/rpc.mjs';
import vectors from './fixtures/mn02-simulation-kit8.json' with {type:'json'};

const root=fileURLToPath(new URL('../',import.meta.url));
const Q=v=>({schema_version:1,network:MAINNET,...v});
const queries=Object.entries({
  inspect:Q({target:address}),discover:Q({target:address}),portfolio:Q({address}),history:Q({address}),
  network_status:Q({}),batch_read:Q({addresses:[address]}),transaction_status:Q({signatures:[signature]}),
  simulate:Q({transaction_base64:vectors.vectors[0].base64})
});
const endpoint='https://synthetic.invalid/only';
const profile={allowSimulation:true};
const rpcOk=(id,value)=>Response.json({jsonrpc:'2.0',id,result:value});
const gateway=(fetcher,opts)=>new Gateway({network:MAINNET,mainnetLocal:true,allowMainnetSimulation:true,rpcUrl:endpoint,fetcher,...opts});
function check(name,args,raw){
  const valid=(v)=>isMainnetLocalDomainResponse(name,args,v,profile);
  assert.equal(raw.status,'error');assert.equal(raw.usage.rpc_calls,1);
  assert.deepEqual(raw.evidence,{commitment:null,rpc_methods:['getGenesisHash'],slots:[]});
  assert.equal(valid(raw),true,name+' genuine');
  const wrongPhase=structuredClone(raw);wrongPhase.error.code='UNSUPPORTED_TX_VERSION';assert.equal(valid(wrongPhase),false);
  for(const commitment of [null,'confirmed','finalized']){
    const v=structuredClone(raw);v.evidence.commitment=commitment;
    assert.equal(valid(v),commitment===null,name+' '+commitment);
    if(name==='inspect'||name==='discover')assert.equal(isMainnetReadDomainResponse(name,args,v),commitment===null);
  }
}
test('MN02-R1 all eight: one genesis attempt, no business RPC or commitment for valid foreign, malformed, provider or local deadline failures',async()=>{
  for(const [name,args] of queries){
    const cases=[
      ['valid foreign','NETWORK_MISMATCH',id=>rpcOk(id,GENESIS),'RPC genesis hash does not match Mainnet.'],
      ['short base58','RPC_UNAVAILABLE',id=>rpcOk(id,'wrong'),'Malformed or unsafe RPC response.'],
      ['non-string','RPC_UNAVAILABLE',id=>rpcOk(id,null),'Malformed or unsafe RPC response.'],
      ['transport reject','RPC_UNAVAILABLE',()=>{throw Error('opaque provider internal detail');},'RPC transport failed.'],
      ['json-rpc reject','RPC_UNAVAILABLE',id=>Response.json({jsonrpc:'2.0',id,error:{code:-32603,message:'opaque provider internal detail'}}),'RPC rejected request.'],
      ['irrelevant version rejection','RPC_UNAVAILABLE',id=>Response.json({jsonrpc:'2.0',id,error:{code:-32015,message:'unsupported version'}}),'RPC rejected request.'],
      ['throttled','RPC_RATE_LIMIT',()=>new Response(null,{status:429}),'RPC HTTP 429'],
      ['oversize','RESPONSE_LIMIT',()=>new Response(new Uint8Array(2*1024*1024+1)),'RPC response exceeds 2 MiB.'],
      ['timeout','TIMEOUT',()=>new Promise(()=>{}),'Operation deadline exceeded.']
    ];
    for(const [label,code,next,message] of cases){
      const methods=[];const g=gateway(async(_url,init)=>{const {method,id}=JSON.parse(init.body);methods.push(method);return next(id);},label==='timeout'?{timeoutMs:75}:{});
      const v=await g.run(name,args);
      assert.deepEqual(methods,['getGenesisHash'],name+' '+label);
      assert.equal(v.error?.code,code,name+' '+label);assert.equal(v.error?.message,message);
      check(name,args,v);
    }
  }
});
test('MN02-R1 all eight: deterministic deadline after a successful genesis, before the next dispatch',async t=>{
  // Calibrate the last pre-dispatch deadline check on the real SDK's clock:
  // the next sample schedules the business timeout, then fetch() is called.
  // This drives the specific boundary without sleeping or testing private APIs.
  let polls=0, expire=Infinity;
  t.mock.method(performance,'now',()=>++polls>=expire?20000:0);
  for(const [name,args] of queries){
    const run=async cut=>{
      expire=cut;polls=0;let businessSample=null;const methods=[];
      const g=gateway((_url,init)=>{
        const {id,method}=JSON.parse(init.body);methods.push(method);
        if(method==='getGenesisHash')return rpcOk(id,MAINNET_GENESIS);
        businessSample=polls;return new Response(null,{status:400});
      });
      return {v:await g.run(name,args),businessSample,methods};
    };
    const calibration=await run(Infinity);assert.equal(calibration.methods.length,2);
    assert.ok(calibration.businessSample>3);
    const limited=await run(calibration.businessSample-1);
    assert.deepEqual(limited.methods,['getGenesisHash'],name);
    assert.equal(limited.v.error?.code,'TIMEOUT',name);
    check(name,args,limited.v);
  }
});
test('MN02-R1 Mainnet Read compatibility: a successful genesis followed by an exhausted one-call budget has no commitment',async()=>{
  for(const name of ['inspect','discover']){
    let calls=0;const g=new Gateway({network:MAINNET,rpcUrl:endpoint,maxCalls:1,
      fetcher:(_url,init)=>{calls++;return rpcOk(JSON.parse(init.body).id,MAINNET_GENESIS);}});
    const args=Q({target:address}),v=await g.run(name,args);
    assert.equal(v.error.code,'RPC_UNAVAILABLE');assert.equal(v.error.message,'RPC call budget exhausted.');
    assert.equal(calls,1);check(name,args,v);
  }
});
test('MN02-R1 all eight: actual Full MCP and sterile standalone Lite distinguish valid foreign genesis from malformed replies',async()=>{
  const tmp=mkdtempSync(join(tmpdir(),'aisn-r1-genesis-')),lite=join(tmp,'aisn-lite.mjs');
  copyFileSync(join(root,'clients/aisn-mainnet-local.mjs'),lite);
  try{
    for(const argv of [[join(root,'aisn'),'mainnet-local','mcp'],[lite,'--network',MAINNET]]){
      const logfile=join(tmp,argv.includes(lite)?'lite.log':'full.log');
      const preload='data:text/javascript,'+encodeURIComponent(`import{appendFileSync}from'node:fs';let i=0;globalThis.fetch=async(url,o)=>{const p=JSON.parse(o.body);appendFileSync(${JSON.stringify(logfile)},p.method+'\\n');if(url!==${JSON.stringify(endpoint)}||p.method!=='getGenesisHash')throw Error('unexpected dispatch');return Response.json({jsonrpc:'2.0',id:p.id,result:i++%2?'bad':${JSON.stringify(GENESIS)}});}`);
      const tr=new StdioClientTransport({command:process.execPath,args:['--import',preload,...argv],cwd:tmp,
        env:{PATH:process.env.PATH??'',AISN_MAINNET_RPC_URL:endpoint,AISN_MAINNET_ALLOW_SIMULATE:'1'},stderr:'pipe'});
      const client=new Client({name:'r1-genesis-synthetic',version:'1'});
      try{
        await client.connect(tr);
        assert.equal((await client.listTools()).tools.length,8);
        for(const [name,args] of queries)for(const expected of ['NETWORK_MISMATCH','RPC_UNAVAILABLE']){
          const out=await client.callTool({name,arguments:args});const v=out.structuredContent;
          assert.equal(out.isError,true);assert.equal(v.error.code,expected);assert.deepEqual(JSON.parse(out.content[0].text),v);
          check(name,args,v);
        }
        assert.deepEqual(readFileSync(logfile,'utf8').trim().split('\n'),Array(16).fill('getGenesisHash'));
      }finally{await client.close();}
    }
  }finally{rmSync(tmp,{recursive:true,force:true});}
});
