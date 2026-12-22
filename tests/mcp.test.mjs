import {instructions} from '../packages/transport/core.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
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
