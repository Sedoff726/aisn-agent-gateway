// Shared MCP registration; neither creates local configuration nor opens a transport.
import { Server, ProtocolError, ProtocolErrorCode } from '@modelcontextprotocol/server';
import { operations, instructions, listTools, invoke, asMcpResult } from '../transport/core.mjs';
import { VERSION } from '../sdk/dist/index.js';
export function createToolServer(gateway,{surface='local',describeTool=null,onList=null}={}) {
  if(!gateway||typeof gateway.run!=='function') throw new Error('Invalid gateway');
  // Validate the surface eagerly, even when a client calls a tool before listing.
  if(surface!=='local'&&surface!=='remote')throw new Error('Unknown tool catalog surface');
  if(describeTool!==null&&typeof describeTool!=='function')throw new Error('Invalid tool description adapter');
  if(onList!==null&&typeof onList!=='function')throw new Error('Invalid list observer');
  const server=new Server({name:'aisn-agent-gateway',version:VERSION},{capabilities:{tools:{}},instructions:instructions[surface]});
  server.setRequestHandler('tools/list',async()=>{const result={tools:listTools({surface}).map(t=>describeTool===null?t:{...t,description:describeTool(t.name,t.description)})};try{onList?.();}catch{/* observation must never change response */}return result;});
  let active=false;
  server.setRequestHandler('tools/call',async({params})=>{
    if(!operations.includes(params.name))throw new ProtocolError(ProtocolErrorCode.InvalidParams,'Unknown AISN tool');
    if(active)throw new ProtocolError(ProtocolErrorCode.InvalidRequest,'Another tool call is in progress; retry after it completes.');
    active=true;
    try{return asMcpResult(await invoke(gateway,params.name,params.arguments??{}));}finally{active=false;}
  });
  return server;
}
