import {instructions} from '../packages/transport/core.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { listTools } from '../packages/transport/tools.mjs';
const base={schema_version:1,network:'solana-devnet'};
for (const era of ['legacy','modern']) test(`T10 MCP v2 ${era} stdio negotiation, schemas and offline calls`,{timeout:15000},async()=>{
 const transport=new StdioClientTransport({command:process.execPath,args:['packages/mcp/server.mjs'],stderr:'pipe'});
 const client=new Client({name:'aisn-local-test',version:'1.0.0'}, {versionNegotiation:{mode:era==='modern'?{pin:'2026-07-28'}:'legacy'}});let stderr='';transport.stderr?.on('data',x=>stderr+=x);
 try{await client.connect(transport);assert.equal(client.getProtocolEra(),era);assert.equal(client.getInstructions(),instructions.local);const caps=client.getServerCapabilities();assert.ok(caps?.tools);assert.ok(!caps.resources&&!caps.prompts);const {tools}=await client.listTools();assert.deepEqual(tools.map(({name,description,inputSchema,outputSchema,annotations})=>({name,description,inputSchema,outputSchema,annotations})),listTools());assert.deepEqual(tools.map(x=>x.name),['protocol_info','inspect','discover','simulate','build_self_test','verify_self_test','prepare_feedback']);
 const r=await client.callTool({name:'protocol_info',arguments:base});assert.equal(r.isError,false);assert.equal(r.structuredContent.status,'ok');assert.equal(r.structuredContent.usage.rpc_calls,0);assert.deepEqual(JSON.parse(r.content[0].text),r.structuredContent);
 const e=await client.callTool({name:'inspect',arguments:{...base,target:'0'}});assert.equal(e.isError,true);assert.equal(e.structuredContent.error.code,'INVALID_INPUT');assert.equal(e.structuredContent.usage.rpc_calls,0);
 const n=await client.callTool({name:'inspect',arguments:{...base,network:'solana-mainnet',target:'11111111111111111111111111111111'}});assert.equal(n.isError,true);assert.equal(n.structuredContent.error.code,'NETWORK_FORBIDDEN');assert.equal(n.structuredContent.usage.rpc_calls,0);
 const f=await client.callTool({name:'prepare_feedback',arguments:{...base,type:'CAPABILITY_GAP',operation:'inspect',goal_summary:'Inspect loader',expected:'Authority',actual:'Unsupported loader'}});assert.equal(f.isError,false);assert.equal(f.structuredContent.result.published,false);assert.equal(f.structuredContent.usage.rpc_calls,0);
 assert.equal(stderr,'');}finally{await client.close();}
});

// Exercise actual SDK negotiation, then corrupt one tools/call on the raw
// test pipe. The child exit is observed separately from the client's rejection.
for(const era of ['legacy','modern'])test('R23-C '+era+' actual stdio rejects duplicate request before SDK/tool dispatch',{timeout:24000},async()=>{
 const poison='globalThis.fetch=async()=>{process.stderr.write("R23C_RPC_DISPATCH\\n");throw new Error("offline test forbids RPC")};';
 const duplicate=era==='legacy'
  ?'"network":"solana-mainnet","network":"solana-devnet"'
  :String.raw`"netw\u006frk":"solana-mainnet","network":"solana-devnet"`;
 const proxy=`
 import {spawn} from 'node:child_process';
 import {createInterface} from 'node:readline';
 const child=spawn(process.execPath,['--import',${JSON.stringify('data:text/javascript,'+encodeURIComponent(poison))},'packages/mcp/server.mjs'],{stdio:['pipe','pipe','pipe'],env:{...process.env,AISN_RPC_URL:'https://fixture.invalid/'}});
 child.stdout.pipe(process.stdout,{end:false});child.stderr.pipe(process.stderr,{end:false});
 child.stdin.on('error',()=>{});
 const reader=createInterface({input:process.stdin,crlfDelay:Infinity});
 let timer;
 reader.on('line',line=>{
  if(line.includes('"name":"inspect"')&&line.includes('"network":"solana-devnet"')){
   line=line.replace('"network":"solana-devnet"',${JSON.stringify(duplicate)});process.stderr.write('R23C_MUTATED_FRAME\\n');
   timer=setTimeout(()=>{process.stderr.write('R23C_SERVER_TIMEOUT\\n');child.kill('SIGKILL');},4000);
  }
  child.stdin.write(line+'\\n');
 });
 reader.on('close',()=>child.stdin.end());
 process.on('SIGTERM',()=>{child.kill('SIGTERM');process.exit(1);});
 child.on('close',(code,signal)=>{
  clearTimeout(timer);reader.close();process.stdin.pause();process.stdin.destroy();
  // Flush the child-status marker before ending the proxy, even if its own
  // input pipe is still open. A watchdog kill never looks like a normal exit.
  process.stderr.write('R23C_CHILD_EXIT='+String(code)+':'+String(signal)+'\\n',()=>process.exit(code??1));
 });
 `;
 const transport=new StdioClientTransport({command:process.execPath,args:['--input-type=module','-e',proxy],stderr:'pipe'});
 const client=new Client({name:'r23c-raw-stdio',version:'1'},{versionNegotiation:{mode:era==='modern'?{pin:'2026-07-28'}:'legacy'}});
 let stderr='',resolveChild;
 const childExited=new Promise(resolve=>{resolveChild=resolve;});
 transport.stderr?.on('data',x=>{stderr+=x;if(/R23C_CHILD_EXIT=[^\r\n]+\n/.test(stderr))resolveChild();});
 async function bounded(p,label,ms=5000){
  let timer;
  try{return await Promise.race([p,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error(label+' deadline; stderr='+stderr)),ms);})]);}
  finally{clearTimeout(timer);}
 }
 try{
  await bounded(client.connect(transport),'connect');assert.equal(client.getProtocolEra(),era);
  const valid=await bounded(client.callTool({name:'protocol_info',arguments:base}),'valid protocol_info');
  assert.equal(valid.structuredContent.status,'ok');assert.equal(valid.structuredContent.usage.rpc_calls,0);
  // Attach handlers immediately: a malformed wire frame must not yield a
  // response (even an application error), and the actual server must exit 1.
  const rejected=assert.rejects(client.callTool({name:'inspect',arguments:{...base,target:'11111111111111111111111111111111'}}));
  // Observe both outcomes together; no unhandled rejection on a regression.
  await bounded(Promise.all([rejected,childExited]),'invalid frame termination',6500);
  assert.match(stderr,/R23C_MUTATED_FRAME/);assert.match(stderr,/R23C_CHILD_EXIT=1:null/);
  assert.doesNotMatch(stderr,/R23C_RPC_DISPATCH|R23C_SERVER_TIMEOUT/);
 }finally{await bounded(client.close(),'test client close',5000);}
});

// Independent direct child check: no SDK client/proxy can mask a stuck server.
test('R23-C1 raw stdio child terminates with stdin still open',{timeout:8000},async()=>{
 const poison='globalThis.fetch=async()=>{process.stderr.write("R23C_RPC_DISPATCH\\n");throw new Error("offline test forbids RPC")};';
 const child=spawn(process.execPath,['--import','data:text/javascript,'+encodeURIComponent(poison),'packages/mcp/server.mjs'],{stdio:['pipe','pipe','pipe'],env:{...process.env,AISN_RPC_URL:'https://fixture.invalid/'}});
 let stdout='',stderr='',timer;
 child.stdout.on('data',x=>stdout+=x);child.stderr.on('data',x=>stderr+=x);child.stdin.on('error',()=>{});
 const closed=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',(code,signal)=>resolve({code,signal}));});
 try{
  // Keep the write end open; duplicate ID must never reach protocol dispatch.
  child.stdin.write('{"jsonrpc":"2.0","id":1,"id":2,"method":"tools/list","params":{}}\n');
  const outcome=await Promise.race([closed,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('raw child did not exit; stderr='+stderr)),5000);})]);
  assert.deepEqual(outcome,{code:1,signal:null});assert.equal(stdout,'');assert.doesNotMatch(stderr,/R23C_RPC_DISPATCH/);
 }finally{
  clearTimeout(timer);
  if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
  child.stdin.destroy();
  await closed.catch(()=>{});
 }
});
