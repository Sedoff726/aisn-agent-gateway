// Explicit operator-run live smoke; no signing or submission.
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
const c=new Client({name:'aisn-live-smoke',version:'1.0.0'});
const transport=new StdioClientTransport({command:process.execPath,args:['packages/mcp/server.mjs']});
try{await c.connect(transport);const r=await c.callTool({name:'inspect',arguments:{schema_version:1,network:'solana-devnet',target:'11111111111111111111111111111111'}});console.log(JSON.stringify(r.structuredContent));if(r.isError||!r.structuredContent?.result?.executable)process.exitCode=1;}finally{await c.close();}
