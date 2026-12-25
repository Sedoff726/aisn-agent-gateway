import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {Gateway,DEVNET} from '../packages/sdk/dist/index.js';
import {listTools,invoke,asMcpResult,localGateway} from '../packages/transport/tools.mjs';
import {mock,account,system,address} from './fixtures/rpc.mjs';
const base={schema_version:1,network:DEVNET};
const cli=(args,input)=>spawnSync(process.execPath,['packages/cli/index.mjs',...args],{encoding:'utf8',input,timeout:5000});
test('T11 tool discovery exposes exactly seven shared schemas and no write routes',()=>{const tools=listTools();assert.deepEqual(tools.map(t=>t.name),['protocol_info','inspect','discover','simulate','build_self_test','verify_self_test','prepare_feedback']);for(const t of tools){assert.equal(t.inputSchema.additionalProperties,false);assert.equal(t.annotations.readOnlyHint,true);}});
test('T11 offline CLI protocol_info matches SDK',async()=>{const r=cli(['protocol_info']);assert.equal(r.status,0);assert.equal(r.stderr,'');const a=JSON.parse(r.stdout),b=await invoke(localGateway(),'protocol_info',base);assert.deepEqual({...a,usage:{...a.usage,elapsed_ms:0}},{...b,usage:{...b.usage,elapsed_ms:0}});});
test('T11 CLI invalid JSON and invalid address are JSON errors with zero RPC',()=>{for(const r of [cli(['inspect','0']),cli(['inspect','--stdin'],'{'),cli(['inspect','--stdin'],JSON.stringify({...base,target:address,extra:true}))]){assert.equal(r.status,1);const out=JSON.parse(r.stdout);assert.equal(out.error.code,'INVALID_INPUT');assert.equal(out.usage.rpc_calls,0);}});
test('T11 MCP adapter keeps evidence and partial/error semantics',async()=>{const m=mock({getAccountInfo:account(system)});const g=new Gateway({fetcher:m.fetcher});const out=await invoke(g,'inspect',{...base,target:address});assert.equal(out.status,'ok');const res=asMcpResult(out);assert.deepEqual(JSON.parse(res.content[0].text),res.structuredContent);assert.equal(res.isError,false);const e=asMcpResult(await invoke(g,'inspect',{...base,target:'0'}));assert.equal(e.isError,true);assert.equal(e.structuredContent.usage.rpc_calls,0);});

test('R23-C shared raw JSON rejects duplicates, decoded duplicates, deep or malformed input',async()=>{
 const {parseInputJson}=await import('../packages/sdk/dist/rpc-json.js');
 for(const raw of [
  '{"network":"solana-mainnet","network":"solana-devnet"}',
  '{"network":"solana-devnet","network":"solana-mainnet"}',
  '{"network":"solana-devnet","network":"solana-devnet"}',
  String.raw`{"netw\u006frk":"solana-mainnet","network":"solana-devnet"}`,
  String.raw`{"network":"solana-devnet","netw\u006frk":"solana-mainnet"}`,
  '{"x":[{"a":1,"a":2}]}','{"x":1,}', '{"x":1}{"x":2}',String.raw`{"x":"\ud800"}`,
  '{"x":'+'['.repeat(65)+'0'+']'.repeat(65)+'}', '\ufeff{"x":1}'
 ]) assert.throws(()=>parseInputJson(raw),SyntaxError,raw.slice(0,100));
 const safe=String.raw`{"netw\u006frk":"solana-devnet","x":[{"a":1},{"a":2}],"__proto__":{"marker":1},"decimal":1.25}`;
 const parsed=parseInputJson(safe);
 assert.deepEqual(parsed,JSON.parse(safe));assert.equal(Object.getPrototypeOf(parsed),Object.prototype);
 assert.ok(Object.hasOwn(parsed,'__proto__'));assert.equal({}.marker,undefined);
});
test('R23-C CLI raw duplicate, invalid UTF-8 and depth fail before RPC; valid read remains',()=>{
 const hook='globalThis.fetch=async (url,init)=>{process.stderr.write("MOCK_RPC\\n");const q=JSON.parse(init.body);return Response.json({jsonrpc:"2.0",id:q.id,result:q.method==="getGenesisHash"?"EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG":{context:{slot:1},value:'+JSON.stringify(system)+'}})}';
 const call=input=>spawnSync(process.execPath,['--import','data:text/javascript,'+encodeURIComponent(hook),'packages/cli/index.mjs','inspect','--stdin'],{encoding:'utf8',input,timeout:5000,env:{...process.env,AISN_RPC_URL:'https://fixture.invalid/'}});
 const suffix=',"target":'+JSON.stringify(address)+'}';
 for(const raw of [
  '{"schema_version":1,"network":"solana-mainnet","network":"solana-devnet"'+suffix,
  '{"schema_version":1,"network":"solana-devnet","network":"solana-mainnet"'+suffix,
  String.raw`{"schema_version":1,"netw\u006frk":"solana-mainnet","network":"solana-devnet"`+suffix,
  '{"schema_version":1,"schema_version":1,"network":"solana-devnet"'+suffix,
  '{"schema_version":1,"network":"solana-devnet","target":"'+address+'","nested":[{"k":1,"k":2}]}',
  '{"schema_version":1,"network":"solana-devnet","target":"'+address+'","nested":'+'['.repeat(65)+'0'+']'.repeat(65)+'}',
  Buffer.from([255]),'\ufeff'+JSON.stringify({...base,target:address})
 ]){
  const res=call(raw);assert.equal(res.status,1,res.stderr);assert.equal(res.stderr,'');
  const out=JSON.parse(res.stdout);assert.equal(out.error.code,'INVALID_INPUT');assert.equal(out.usage.rpc_calls,0);
 }
 const res=call(String.raw`{"schema_version":1,"netw\u006frk":"solana-devnet"`+suffix);
 assert.equal(res.status,0,res.stderr);assert.equal(JSON.parse(res.stdout).status,'ok');assert.equal(JSON.parse(res.stdout).usage.rpc_calls,2);
 assert.equal(res.stderr,'MOCK_RPC\nMOCK_RPC\n');
});
test('R23-C stdio framing gate byte bounds, split UTF-8, strict duplicates and incomplete frames',async()=>{
 const {createStdioInputGuard}=await import('../packages/mcp/server.mjs');
 const {Readable,Writable}=await import('node:stream');
 const {pipeline}=await import('node:stream/promises');
 const through=async(chunks,invalid=false)=>{
  const emitted=[],p=pipeline(Readable.from(chunks),createStdioInputGuard(),new Writable({write(buf,_enc,cb){emitted.push(Buffer.from(buf));cb();}}));
  if(invalid){await assert.rejects(p,/Invalid or oversized MCP JSON frame/);assert.equal(Buffer.concat(emitted).length,0);}
  else{await p;assert.deepEqual(Buffer.concat(emitted),Buffer.concat(chunks));}
 };
 const safe=Buffer.from('{"id":1,"text":"😀"}\r\n{"id":2}\n');
 await through([...safe].map(b=>Buffer.from([b])));
 const prefix='{"data":"',suffix='"}',atLimit=prefix+'x'.repeat(65536-prefix.length-suffix.length)+suffix;
 assert.equal(Buffer.byteLength(atLimit),65536);await through([Buffer.from(atLimit),Buffer.from('\n')]);
 for(const bytes of [
  Buffer.from('{"id":1,"id":2}\n{"id":3}\n'),Buffer.from(String.raw`{"params":{"netw\u006frk":"bad","network":"good"}}`+'\n'),
  Buffer.from('{"a":[{"x":1,"x":1}]}\n'),Buffer.from('{"a":1}'),Buffer.from('[1,2]\n'),
  Buffer.from('{"x":'+'['.repeat(65)+'0'+']'.repeat(65)+'}\n'),
  Buffer.from('\ufeff{"id":1}\n'),Buffer.from([123,34,120,34,58,34,255,34,125,10]),Buffer.from(atLimit+' \n')
 ])await through([bytes],true);
});
