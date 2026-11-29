import { Server, ProtocolError, ProtocolErrorCode } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { operations, listTools, localGateway, invoke, asMcpResult } from '../transport/tools.mjs';
import { VERSION } from '../sdk/dist/index.js';
function createServer() {
  const gateway=localGateway();
  const server=new Server({name:'aisn-agent-gateway',version:VERSION},{capabilities:{tools:{}}});
  server.setRequestHandler('tools/list',async()=>({tools:listTools()}));
  let active=false;
  server.setRequestHandler('tools/call',async({params})=>{
    if(!operations.includes(params.name))throw new ProtocolError(ProtocolErrorCode.InvalidParams,'Unknown AISN tool');
    if(active)throw new ProtocolError(ProtocolErrorCode.InvalidRequest,'Another tool call is in progress; retry after it completes.');
    active=true;
    try{return asMcpResult(await invoke(gateway,params.name,params.arguments??{}));}finally{active=false;}
  });
  return server;
}
async function main() { await serveStdio(createServer); }
main().catch(()=>{console.error('AISN MCP startup failed. Check local configuration and dependencies.');process.exitCode=1;});
