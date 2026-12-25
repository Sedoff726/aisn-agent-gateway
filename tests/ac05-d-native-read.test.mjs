import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {MAINNET_GENESIS,GENESIS,DEVNET} from '../packages/sdk/dist/index.js';
import {address,account,system} from './fixtures/rpc.mjs';
// No network: this preload replaces every fetch in the child with an allowlisted
// in-memory response. Emits method names only, never host/keys/arguments.
function preload(genesis){
  const js=`globalThis.fetch=async(url,init)=>{const p=JSON.parse(init.body);
    process.stderr.write('fixture:'+p.method+'\\n');
    if(init.method!=='POST'||init.redirect!=='error'||!['getGenesisHash','getAccountInfo'].includes(p.method))throw Error('fixture method rejected');
    return Response.json({jsonrpc:'2.0',id:p.id,result:p.method==='getGenesisHash'?${JSON.stringify(genesis)}:${JSON.stringify(account(system))}})}`;
  return 'data:text/javascript,'+encodeURIComponent(js);
}
test('AC05-D01 Full Devnet CLI: positive public account / invalid network, no wallet or RPC key',()=>{
  const base={schema_version:1,network:DEVNET,target:address};
  const go=data=>spawnSync(process.execPath,['--import',preload(GENESIS),'aisn','inspect','--stdin'],{
    input:JSON.stringify(data),timeout:5000,env:{PATH:process.env.PATH},encoding:'utf8'});
  const ok=go(base);assert.equal(ok.status,0,ok.stderr);
  assert.equal(JSON.parse(ok.stdout).result.lamports,'123');
  assert.equal(ok.stderr.trim(),'fixture:getGenesisHash\nfixture:getAccountInfo');
  const denied=go({...base,network:'solana-mainnet'});assert.equal(denied.status,1);
  assert.equal(JSON.parse(denied.stdout).usage.rpc_calls,0);assert.equal(denied.stderr,'');
});
test('AC05-D01 shipped one-file Mainnet Lite: actual legacy stdio inspect and no simulate in read profile', {timeout:12000}, async()=>{
  const child=spawn(process.execPath,['--import',preload(MAINNET_GENESIS),'clients/aisn-mainnet-local.mjs','--network','solana-mainnet'],{
    env:{PATH:process.env.PATH,AISN_MAINNET_RPC_URL:'https://synthetic.invalid/'},stdio:['pipe','pipe','pipe']});
  let err='';child.stderr.setEncoding('utf8');child.stderr.on('data',x=>{err+=x});
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const send=(method,params,id)=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',method,params,...(id===undefined?{}:{id})})+'\n');
  async function ask(id,method,params){
    send(method,params,id); const stop=new AbortController();
    try {const line=await Promise.race([lines.next(),delay(3000,null,{signal:stop.signal}).then(()=>{throw Error('No framed reply: '+method)})]);
      assert.equal(line.done,false,err);const r=JSON.parse(line.value);assert.equal(r.id,id);return r;}
    finally {stop.abort();}
  }
  try{
    assert.equal((await ask(1,'initialize',{protocolVersion:'2025-11-25',clientInfo:{name:'offline-test',version:'1'},capabilities:{}})).result.protocolVersion,'2025-11-25');
    send('notifications/initialized',{});
    const names=(await ask(2,'tools/list',{})).result.tools.map(t=>t.name);
    assert.equal(names.length,7);assert.equal(names.includes('simulate'),false);
    assert.equal(err,'');
    assert.ok((await ask(3,'tools/call',{name:'simulate',arguments:{}})).error);
    const out=(await ask(4,'tools/call',{name:'inspect',arguments:{network:'solana-mainnet',schema_version:1,target:address}})).result;
    assert.equal(out.isError,false);assert.equal(out.structuredContent.result.lamports,'123');
    assert.equal(out.structuredContent.usage.rpc_calls,2);
  }finally {const closed=once(child,'close');child.kill();await closed;}
  assert.equal(err.trim(),'fixture:getGenesisHash\nfixture:getAccountInfo');
});
