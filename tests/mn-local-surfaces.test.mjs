import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import {listMainnetReadTools} from '../packages/transport/mainnet-read-contract.mjs';
import {main} from '../packages/cli/mainnet-read.mjs';
import {MAINNET_GENESIS} from '../packages/sdk/dist/index.js';
import * as f from './fixtures/rpc.mjs';
const request={schema_version:1,network:'solana-mainnet',target:f.address};
const env={AISN_MAINNET_READ_ENABLED:'1',AISN_MAINNET_RPC_URL:'https://fixture.invalid/'};
const poison=`globalThis.fetch=async (url,init)=>{const p=JSON.parse(init.body);if(url!=='https://fixture.invalid/'||init.redirect!=='error')throw Error('wrong route');if(p.method!=='getGenesisHash'&&p.method!=='getAccountInfo')throw Error('unexpected RPC');return Response.json({jsonrpc:'2.0',id:p.id,result:p.method==='getGenesisHash'?${JSON.stringify(MAINNET_GENESIS)}:${JSON.stringify(f.account(f.system))}})}`;
const preload='data:text/javascript,'+encodeURIComponent(poison);
test('explicit mainnet CLI is fail closed, tools offline and no implicit env reuse',async()=>{
 const outputs=[],errs=[],fetcher=async()=>{throw Error('must not dispatch')};
 const options={env:{AISN_RPC_URL:'https://fixture.invalid/'},stdout:x=>outputs.push(x),stderr:x=>errs.push(x),fetcher};
 assert.equal(await main(['inspect',f.address],options),2);assert.deepEqual(errs,['MAINNET_READ_DISABLED']);
 assert.equal(await main(['tools'],options),0);assert.deepEqual(JSON.parse(outputs[0]),listMainnetReadTools({surface:'local'}));
 assert.equal(await main(['simulate','AA=='],{...options,env}),2);
});
test('actual root launcher Mainnet profile returns mock read envelope and does not change legacy command',()=>{
 const opts={env:{...process.env,...env},encoding:'utf8',timeout:5000};
 const proc=spawnSync(process.execPath,['--import',preload,'aisn','mainnet-read','inspect',f.address],opts);
 assert.equal(proc.status,0,proc.stderr);const r=JSON.parse(proc.stdout);assert.equal(r.network,'solana-mainnet');assert.equal(r.result.lamports,'123');assert.equal(r.usage.rpc_calls,2);
 const legacy=spawnSync(process.execPath,['aisn','tools'],opts);assert.equal(legacy.status,0,legacy.stderr);assert.deepEqual(JSON.parse(legacy.stdout).map(t=>t.name),['protocol_info','inspect','discover','simulate','build_self_test','verify_self_test','prepare_feedback']);
});
for(const era of ['legacy','modern'])test('Mainnet public local MCP '+era+' actual stdio mock read and no write operation',{timeout:15000},async()=>{
 const transport=new StdioClientTransport({command:process.execPath,args:['--import',preload,'packages/mcp/mainnet-read-server.mjs'],env:{...process.env,...env},stderr:'pipe'});
 const client=new Client({name:'mn-local-test',version:'1.0.0'},{versionNegotiation:{mode:era==='modern'?{pin:'2026-07-28'}:'legacy'}});
 try{
  await client.connect(transport);assert.equal(client.getProtocolEra(),era);
  const {tools}=await client.listTools();assert.deepEqual(tools.map(x=>x.name),['inspect','discover']);
  const e=await client.callTool({name:'inspect',arguments:request});assert.equal(e.structuredContent.network,'solana-mainnet');assert.equal(e.structuredContent.result.lamports,'123');assert.equal(e.structuredContent.usage.rpc_calls,2);
  assert.deepEqual(JSON.parse(e.content[0].text),e.structuredContent);
  // Server denies unknown operation; a wrong network is rejected either at schema
  // or domain boundary (no upstream is exercised for the rejected request).
  await assert.rejects(client.callTool({name:'simulate',arguments:{...request,transaction_base64:'AA=='}}));
  const bad=await client.callTool({name:'inspect',arguments:{...request,network:'solana-devnet'}}).catch(e=>e);
  if(bad instanceof Error)assert.ok(bad);else assert.equal(bad.isError,true);
 }finally{await client.close()}
});
