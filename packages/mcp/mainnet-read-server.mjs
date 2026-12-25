// Separate local server for the explicitly enabled public read module.
// Default Devnet server is unchanged; network is never inferred or substituted.
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {Server,ProtocolError,ProtocolErrorCode} from '@modelcontextprotocol/server';
import {listMainnetReadTools} from '../transport/mainnet-read-contract.mjs';
import {asMcpResult} from '../transport/core.mjs';
import {localMainnetReadGateway} from '../transport/mainnet-read-local.mjs';
import {VERSION} from '../sdk/dist/index.js';
import {createStdioInputGuard} from './server.mjs';
export function createMainnetReadToolServer(gateway){
 const server=new Server({name:'aisn-mainnet-read',version:VERSION},{capabilities:{tools:{}},instructions:'Solana Mainnet public read only. Explicit network solana-mainnet. No wallet, signing or submission. Interpret partial and error with evidence; use only authorized public inputs.'});
 server.setRequestHandler('tools/list',async()=>({tools:listMainnetReadTools({surface:'local'})}));
 let active=false;
 server.setRequestHandler('tools/call',async({params})=>{
  if(!['inspect','discover'].includes(params.name))throw new ProtocolError(ProtocolErrorCode.InvalidParams,'Unknown Mainnet read tool');
  if(active)throw new ProtocolError(ProtocolErrorCode.InvalidRequest,'Another Mainnet read is in progress.');
  active=true;try{return asMcpResult(await gateway.run(params.name,params.arguments??{}))}finally{active=false}
 });
 return server;
}
async function main(){
 const gateway=localMainnetReadGateway(),{serveStdio,StdioServerTransport}=await import('@modelcontextprotocol/server/stdio');
 const guard=createStdioInputGuard(),transport=new StdioServerTransport(guard,process.stdout);
 const handle=await serveStdio(()=>createMainnetReadToolServer(gateway),{transport});
 let stopping=false;
 guard.on('error',()=>{
  if(stopping)return;stopping=true;process.exitCode=1;process.stdin.unpipe(guard);process.stdin.pause();process.stdin.destroy();
  const watchdog=setTimeout(()=>process.exit(1),1000);
  void Promise.resolve().then(()=>handle.close()).catch(()=>{}).finally(()=>{clearTimeout(watchdog);process.exit(1)});
 });
 process.stdin.on('error',()=>guard.destroy(new Error('Mainnet MCP input unavailable')));process.stdin.pipe(guard);
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)
 main().catch(()=>{console.error('Mainnet read MCP unavailable. Check opt-in and local provider configuration.');process.exitCode=1});
