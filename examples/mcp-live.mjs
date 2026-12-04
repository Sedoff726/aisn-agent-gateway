// Explicit operator-run live smoke; no signing or submission.
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

// The stdio client inherits a limited environment. Pass the configured proxy and CA settings explicitly.
const networkVariables = [
  'NODE_USE_ENV_PROXY', 'NODE_EXTRA_CA_CERTS',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY',
  'http_proxy', 'https_proxy', 'no_proxy',
];
const env = Object.fromEntries(networkVariables
  .filter(name => process.env[name] !== undefined)
  .map(name => [name, process.env[name]]));

const c=new Client({name:'aisn-live-smoke',version:'1.0.0'});
const transport=new StdioClientTransport({command:process.execPath,args:['packages/mcp/server.mjs'],env});
try{await c.connect(transport);const r=await c.callTool({name:'inspect',arguments:{schema_version:1,network:'solana-devnet',target:'11111111111111111111111111111111'}});console.log(JSON.stringify(r.structuredContent));if(r.isError||!r.structuredContent?.result?.executable)process.exitCode=1;}finally{await c.close();}
