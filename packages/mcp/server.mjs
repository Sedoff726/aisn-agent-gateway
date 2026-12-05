import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { localGateway } from '../transport/tools.mjs';
import { createToolServer } from './factory.mjs';
async function main() { await serveStdio(()=>createToolServer(localGateway())); }
main().catch(()=>{console.error('AISN MCP startup failed. Check local configuration and dependencies.');process.exitCode=1;});
